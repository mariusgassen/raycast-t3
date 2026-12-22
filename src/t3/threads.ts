import { asArray, asNumber, asRecord, asString, asTime, type JsonRecord } from "./json";

interface ThreadShell {
  readonly id: string;
  readonly projectId: string | undefined;
  readonly title: string;
  readonly status: string | undefined;
  /** Null when no run is active. Undefined on servers that do not send it. */
  readonly activity: string | null | undefined;
  readonly parentId: string | undefined;
  readonly isSubagent: boolean;
  readonly isSideChat: boolean;
  readonly isWorkflowStep: boolean;
  readonly request: { readonly id: string; readonly kind: string; readonly createdAt: number } | undefined;
  readonly guestMessages: number;
  readonly backgroundTasks: number;
  readonly needsUserAction: boolean;
  readonly isWaitingOnThread: boolean;
  readonly isUsageLimited: boolean;
  readonly isQuiet: boolean;
  readonly completedAt: number | undefined;
  readonly visitedAt: number | undefined;
  readonly activeAt: number;
  readonly isSettled: boolean;
  readonly settledAt: number | undefined;
  readonly snoozedAt: number | undefined;
  readonly snoozedUntil: number | undefined;
}

export interface ThreadList {
  readonly threads: ReadonlyMap<string, ThreadShell>;
  readonly projects: ReadonlyMap<string, string>;
}

export type ThreadStatus =
  "approval" | "input" | "request" | "setting-up" | "working" | "waiting" | "failed" | "limited" | "done" | "ready";

export type ThreadSection = "needs-you" | "active" | "working" | "settled";

export interface RequestRef {
  readonly threadId: string;
  readonly threadTitle: string;
  readonly requestId: string;
}

export interface ThreadRow {
  readonly id: string;
  readonly title: string;
  readonly project: string;
  readonly section: ThreadSection;
  readonly status: ThreadStatus;
  readonly activeAt: number;
  /** The approval to open. It can belong to a subagent of this thread. */
  readonly approval: RequestRef | undefined;
  /** The question to answer. It can belong to a subagent of this thread. */
  readonly question: RequestRef | undefined;
}

export const EMPTY_THREAD_LIST: ThreadList = { threads: new Map(), projects: new Map() };

function decodeThread(value: unknown): ThreadShell | undefined {
  const thread = asRecord(value);
  const id = asString(thread?.id);
  if (!thread || !id || thread.archivedAt || thread.deletedAt) return undefined;
  const lineage = asRecord(thread.lineage);
  const request = asRecord(thread.pendingRuntimeRequest);
  const requestId = asString(request?.id);
  const tasks = asArray(thread.pendingBackgroundTasks);
  const completedAt = asTime(thread.latestRunCompletedAt);
  const createdAt = asTime(request?.createdAt);
  const activity = [completedAt, createdAt, asTime(thread.latestRunRequestedAt), asTime(thread.latestUserMessageAt)];
  return {
    id,
    projectId: asString(thread.projectId),
    title: asString(thread.title) ?? "Untitled thread",
    status: asString(thread.status),
    activity: thread.activityRunStatus === null ? null : asString(thread.activityRunStatus),
    parentId: asString(lineage?.parentThreadId),
    isSubagent: lineage?.relationshipToParent === "subagent",
    isSideChat: lineage?.sideChat === true,
    isWorkflowStep: lineage?.workflowStep === true,
    request: requestId
      ? { id: requestId, kind: asString(request?.kind) ?? "unknown", createdAt: createdAt ?? 0 }
      : undefined,
    guestMessages: asNumber(thread.pendingGuestMessageCount) ?? 0,
    backgroundTasks: tasks.length,
    needsUserAction: tasks.some((task) => asRecord(task)?.needsUserAction === true),
    isWaitingOnThread: thread.blockedOnThreadWait === true,
    isUsageLimited: thread.lastErrorClass === "usage_limit",
    isQuiet: thread.latestRunQuiet === true,
    completedAt,
    visitedAt: asTime(thread.lastVisitedAt),
    // `updatedAt` also moves on metadata writes, so it only fills in for a thread without activity.
    activeAt: Math.max(0, ...activity.filter((time) => time !== undefined)) || (asTime(thread.updatedAt) ?? 0),
    isSettled: thread.settledOverride === "settled",
    settledAt: asTime(thread.settledAt),
    snoozedAt: asTime(thread.snoozedAt),
    snoozedUntil: asTime(thread.snoozedUntil),
  };
}

function addProject(projects: Map<string, string>, value: unknown) {
  const project = asRecord(value);
  const id = asString(project?.id);
  if (id) projects.set(id, asString(project?.title) ?? "Untitled project");
}

function applySnapshot(list: ThreadList, item: JsonRecord): ThreadList {
  const snapshot = asRecord(item.snapshot);
  if (!snapshot) return list;
  // T3 reuses this kind to refresh project details. Those have no threads and must not clear the list.
  const isProjectRefresh = item.resolvedRepositoryIdentityRoots !== undefined;
  const projects = new Map(isProjectRefresh ? list.projects : []);
  for (const project of asArray(snapshot.projects)) addProject(projects, project);
  if (isProjectRefresh) return { ...list, projects };
  const threads = new Map<string, ThreadShell>();
  for (const value of asArray(snapshot.threads)) {
    const thread = decodeThread(value);
    if (thread) threads.set(thread.id, thread);
  }
  return { threads, projects };
}

/** Applies one item of `orchestration.subscribeShell`. Kinds this client does not know change nothing. */
export function applyShellItem(list: ThreadList, value: unknown): ThreadList {
  const item = asRecord(value);
  switch (item?.kind) {
    case "snapshot":
      return applySnapshot(list, item);
    case "project.updated": {
      const projects = new Map(list.projects);
      addProject(projects, item.project);
      return { ...list, projects };
    }
    case "project.removed": {
      const projects = new Map(list.projects);
      projects.delete(String(item.projectId));
      return { ...list, projects };
    }
    case "thread.updated": {
      const id = asString(asRecord(item.thread)?.id);
      if (!id) return list;
      const threads = new Map(list.threads);
      const thread = item.location === "archive" ? undefined : decodeThread(item.thread);
      if (thread) threads.set(id, thread);
      else threads.delete(id);
      return { ...list, threads };
    }
    case "thread.removed": {
      if (item.location === "archive") return list;
      const threads = new Map(list.threads);
      threads.delete(String(item.threadId));
      return { ...list, threads };
    }
    default:
      return list;
  }
}

const LIVE_STATUSES = new Set(["preparing", "starting", "running", "waiting"]);
const isLive = ({ activity, status = "" }: ThreadShell) =>
  activity === undefined ? LIVE_STATUSES.has(status) : activity !== null;

const asksApproval = ({ request }: ThreadShell) =>
  request !== undefined && request.kind !== "user_input" && request.kind !== "auth_refresh";
const asksQuestion = ({ request }: ThreadShell) => request?.kind === "user_input";
const asksInput = (thread: ThreadShell) => asksQuestion(thread) || thread.needsUserAction;
const requestOf = (thread: ThreadShell | undefined): RequestRef | undefined =>
  thread?.request && { threadId: thread.id, threadTitle: thread.title, requestId: thread.request.id };

interface Ask {
  readonly approvalFrom?: ThreadShell;
  readonly input?: boolean;
  readonly questionFrom?: ThreadShell;
}

/** What each thread's live subagents and side chats ask, passed up to the thread the list shows. */
function asksOfChildren(threads: ThreadList["threads"]): Map<string, Ask> {
  const asks = new Map<string, Ask>();
  for (const child of threads.values()) {
    if (!child.isSideChat && !(child.isSubagent && isLive(child))) continue;
    const isApproval = asksApproval(child);
    if (!isApproval && !asksInput(child)) continue;
    const seen = new Set([child.id]);
    for (let next: ThreadShell | undefined = child; next && (next.isSubagent || next.isSideChat);) {
      const parent: ThreadShell | undefined = next.parentId ? threads.get(next.parentId) : undefined;
      if (!parent || seen.has(parent.id)) break;
      // A working parent can answer its subagent's question itself.
      if (!isApproval && !child.isSideChat && isLive(parent)) break;
      seen.add(parent.id);
      const ask = asks.get(parent.id);
      const questionFrom = ask?.questionFrom ?? (asksQuestion(child) ? child : undefined);
      asks.set(
        parent.id,
        isApproval
          ? { ...ask, approvalFrom: ask?.approvalFrom ?? child }
          : { ...ask, input: true, ...(questionFrom && { questionFrom }) },
      );
      next = parent;
    }
  }
  return asks;
}

function statusOf(thread: ThreadShell, ask: Ask): ThreadStatus {
  if (asksApproval(thread) || ask.approvalFrom) return "approval";
  if (asksInput(thread) || ask.input) return "input";
  if (thread.guestMessages > 0) return "request";
  if (isLive(thread) || thread.status === "queued") {
    if (thread.isWaitingOnThread) return "waiting";
    return thread.activity === "preparing" ? "setting-up" : "working";
  }
  if (thread.backgroundTasks > 0) return "waiting";
  const isUnseen = (thread.completedAt ?? 0) > (thread.visitedAt ?? 0);
  if (thread.status === "failed" && isUnseen) return thread.isUsageLimited ? "limited" : "failed";
  if (thread.status === "completed" && isUnseen && thread.visitedAt !== undefined && !thread.isQuiet) return "done";
  return "ready";
}

const SECTION_OF: Record<ThreadStatus, ThreadSection> = {
  approval: "needs-you",
  input: "needs-you",
  request: "needs-you",
  "setting-up": "working",
  working: "working",
  waiting: "working",
  failed: "active",
  limited: "active",
  done: "active",
  ready: "active",
};
const SECTION_ORDER: readonly ThreadSection[] = ["needs-you", "active", "working", "settled"];

function isHidden(thread: ThreadShell, status: ThreadStatus, now: number): boolean {
  if (status === "approval") return false;
  if (thread.snoozedUntil === undefined || thread.snoozedUntil <= now) return false;
  // Snoozing an open question means "ask me later". Anything newer wakes the thread.
  if (thread.request) return thread.request.createdAt <= (thread.snoozedAt ?? 0);
  if (status === "input" || status === "request") return false;
  return !(thread.status === "failed" && (thread.completedAt ?? 0) > (thread.snoozedAt ?? 0));
}

/** The rows of the list: threads that need the user, then T3's own order of sections. Newest first in each. */
export function threadRows({ threads, projects }: ThreadList, now = Date.now()): ThreadRow[] {
  const asks = asksOfChildren(threads);
  const rows: ThreadRow[] = [];
  for (const thread of threads.values()) {
    const isNested = thread.isSubagent || thread.isSideChat || thread.isWorkflowStep;
    const isReachable = thread.parentId !== undefined && threads.has(thread.parentId) && !thread.isWorkflowStep;
    // A nested thread shows under its parent. One that asks for approval without a parent here stays visible.
    if (isNested && (isReachable || !asksApproval(thread) || !isLive(thread))) continue;
    const ask = asks.get(thread.id) ?? {};
    const status = statusOf(thread, ask);
    if (isHidden(thread, status, now)) continue;
    const asker = asksApproval(thread) ? thread : ask.approvalFrom;
    const isSettled = thread.isSettled && status !== "approval";
    const activeAt = Math.max(thread.activeAt, asker?.request?.createdAt ?? 0);
    rows.push({
      id: thread.id,
      title: thread.title,
      project: (thread.projectId && projects.get(thread.projectId)) || "No project",
      section: isSettled ? "settled" : SECTION_OF[status],
      status,
      activeAt: isSettled ? (thread.settledAt ?? activeAt) : activeAt,
      approval: requestOf(asker),
      question: requestOf(asksQuestion(thread) ? thread : ask.questionFrom),
    });
  }
  return rows.sort(
    (a, b) =>
      SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section) ||
      b.activeAt - a.activeAt ||
      a.id.localeCompare(b.id),
  );
}
