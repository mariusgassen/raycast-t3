import { visibleText } from "./approval";
import { asArray, asNumber, asRecord, asString, asTime, type JsonRecord } from "./json";

interface Message {
  readonly role: string;
  readonly text: string;
  readonly isStreaming: boolean;
  readonly createdAt: number | undefined;
}

interface Item {
  readonly id: string;
  readonly type: string;
  readonly runId: string | undefined;
  readonly messageId: string | undefined;
  readonly text: string;
  /** Finished without an error, as far as T3 says. */
  readonly isSuccessful: boolean;
  /** The provider marked this text as the answer, not as a note along the way. */
  readonly isFinalAnswer: boolean;
  /** Sent on the side, so it does not end a response. */
  readonly isAsync: boolean;
  readonly isByUser: boolean;
  readonly startedAt: number | undefined;
  /** When it ended, or last changed if it has not. */
  readonly updatedAt: number | undefined;
}

interface Run {
  readonly status: string;
  readonly messageId: string | undefined;
}

/** What this client keeps of one thread while it is open. Maps keep T3's order. */
export interface Conversation {
  readonly sequence: number;
  /** Where older history starts. Undefined when there is none. */
  readonly olderCursor: string | undefined;
  readonly messages: ReadonlyMap<string, Message>;
  readonly items: ReadonlyMap<string, Item>;
  readonly runs: ReadonlyMap<string, Run>;
}

export type TurnStatus = "queued" | "starting" | "working" | "waiting" | "done" | "failed" | "stopped" | "unknown";

export interface TurnEntry {
  readonly id: string;
  /** `text` is Markdown from the agent. A step is a tool call, in one line. */
  readonly kind: "text" | "step" | "error";
  readonly text: string;
}

/** One message and what the agent did after it. */
export interface Turn {
  readonly id: string;
  /** Messages that joined a running turn share its run. */
  readonly runId?: string;
  /** Absent when it is older than what was loaded, or when the agent started by itself. */
  readonly message?: { readonly text: string; readonly isByUser: boolean; readonly sentAt?: number };
  /** When the agent last did something here, in epoch milliseconds. */
  readonly respondedAt?: number;
  readonly status: TurnStatus;
  readonly entries: readonly TurnEntry[];
}

/** T3's `toolCallVisibility`. `zen` leaves only final answers. */
export type StepVisibility = "showAll" | "hideSuccessful" | "hideAll" | "zen";

const RUN_STATUSES: Record<string, TurnStatus> = {
  queued: "queued",
  preparing: "starting",
  starting: "starting",
  running: "working",
  waiting: "waiting",
  completed: "done",
  failed: "failed",
  interrupted: "stopped",
  cancelled: "stopped",
  rolled_back: "stopped",
};

const STEPS: Record<string, string> = {
  reasoning: "Thinking",
  todo_list: "Updated the plan",
  file_change: "Changed",
  command_execution: "Ran",
  file_search: "Searched files",
  web_search: "Searched the web",
  dynamic_tool: "Used",
  subagent: "Started a subagent",
  compaction: "Compacted the context",
  approval_request: "Asked for an approval",
  user_input_request: "Asked a question",
};
/** T3 hides only these. Thoughts, plans, subagents and requests stay, except in `zen`. */
const HIDEABLE_STEPS = new Set(["command_execution", "file_change", "file_search", "web_search", "dynamic_tool"]);
const MAX_STEP_LENGTH = 100;

function stepText(type: string, item: JsonRecord): string {
  const detail =
    type === "command_execution"
      ? asString(item.input)
      : type === "file_change"
        ? asString(item.fileName)
        : type === "dynamic_tool"
          ? (asString(item.toolName) ?? "a tool")
          : undefined;
  const text = visibleText([STEPS[type], detail].filter(Boolean).join(" ").replace(/\s+/g, " "));
  const characters = Array.from(text);
  return characters.length > MAX_STEP_LENGTH ? `${characters.slice(0, MAX_STEP_LENGTH).join("")}…` : text;
}

/** A command can complete and still fail. Its exit code outranks what T3 read from the output. */
function reportsFailure(item: JsonRecord): boolean {
  const exitCode = asNumber(item.exitCode);
  return exitCode !== undefined ? exitCode !== 0 : item.outputIndicatesFailure === true;
}

function decodeItem(value: unknown): Item | undefined {
  const item = asRecord(value);
  const id = asString(item?.id);
  const type = asString(item?.type);
  if (!item || !id || !type) return undefined;
  const text =
    type === "error"
      ? visibleText(asString(asRecord(item.failure)?.message) ?? "The agent reported an error.")
      : type === "assistant_message" || type === "user_message"
        ? (asString(item.text) ?? "")
        : type === "proposed_plan"
          ? (asString(item.markdown) ?? "")
          : STEPS[type]
            ? stepText(type, item)
            : "";
  return {
    id,
    type,
    text,
    runId: asString(item.runId),
    messageId: asString(item.messageId),
    isSuccessful: item.status === "completed" && !reportsFailure(item),
    isFinalAnswer: item.phase === "final_answer",
    isAsync: item.delivery === "async",
    isByUser: item.createdBy !== "agent" && item.createdBy !== "system",
    startedAt: asTime(item.startedAt),
    updatedAt: asTime(item.completedAt) ?? asTime(item.updatedAt),
  };
}

function withMessage(messages: Conversation["messages"], value: unknown): Conversation["messages"] {
  const message = asRecord(value);
  const id = asString(message?.id);
  if (!message || !id) return messages;
  return new Map(messages).set(id, {
    role: asString(message.role) ?? "",
    text: asString(message.text) ?? "",
    isStreaming: message.streaming === true,
    createdAt: asTime(message.createdAt),
  });
}

function withItem(items: Conversation["items"], value: unknown): Conversation["items"] {
  const item = decodeItem(value);
  return item ? new Map(items).set(item.id, item) : items;
}

function withRun(runs: Conversation["runs"], value: unknown): Conversation["runs"] {
  const run = asRecord(value);
  const id = asString(run?.id);
  if (!run || !id) return runs;
  return new Map(runs).set(id, { status: asString(run.status) ?? "", messageId: asString(run.userMessageId) });
}

/** Reads a snapshot, from HTTP or from the stream. */
export function readConversation(value: unknown): Conversation {
  const snapshot = asRecord(value);
  const projection = asRecord(snapshot?.projection);
  // The visible items are the timeline in order, also in a forked thread. The others can be undone.
  const visible = asArray(projection?.visibleTurnItems).map((row) => asRecord(row)?.item);
  const items = visible.length > 0 ? visible : asArray(projection?.turnItems);
  return {
    sequence: asNumber(snapshot?.snapshotSequence) ?? 0,
    olderCursor: asString(snapshot?.historyCursor),
    messages: asArray(projection?.messages).reduce<Conversation["messages"]>(withMessage, new Map()),
    items: items.reduce<Conversation["items"]>(withItem, new Map()),
    runs: asArray(projection?.runs).reduce<Conversation["runs"]>(withRun, new Map()),
  };
}

/** Reads one page of older history. */
export function readHistoryPage(value: unknown): Conversation {
  const page = asRecord(value);
  return readConversation({
    historyCursor: page?.nextCursor,
    projection: { messages: page?.messages, visibleTurnItems: page?.items },
  });
}

/** Puts older history before what is loaded. What is loaded is newer, so it wins. */
export const withOlder = (older: Conversation, loaded: Conversation): Conversation => ({
  sequence: loaded.sequence,
  olderCursor: older.olderCursor,
  messages: new Map([...older.messages, ...loaded.messages]),
  items: new Map([...older.items, ...loaded.items]),
  runs: loaded.runs,
});

/**
 * Applies one item of `orchestration.subscribeThread`. Returns undefined when a piece of text is
 * missing, so that the thread has to be read again.
 */
export function applyThreadItem(conversation: Conversation, value: unknown): Conversation | undefined {
  const item = asRecord(value);
  if (item?.kind === "snapshot") return readConversation(item);
  const sequence = asNumber(item?.sequence);
  if (!item || sequence === undefined) return conversation;
  const next = { ...conversation, sequence: Math.max(sequence, conversation.sequence) };

  if (item.kind === "text-delta") {
    const id = asString(item.id) ?? "";
    const chunk = typeof item.chunk === "string" ? item.chunk : "";
    if (item.target === "message") {
      const message = conversation.messages.get(id);
      if (!message || message.text.length !== item.offset) return undefined;
      const updated = { ...message, text: message.text + chunk, isStreaming: item.done !== true };
      return { ...next, messages: new Map(conversation.messages).set(id, updated) };
    }
    // Reasoning is not shown, and the text of an answer comes from its message.
    const planItemId = item.target === "plan" ? asString(item.mirrorItemId) : id;
    const plan = planItemId ? conversation.items.get(planItemId) : undefined;
    if (!plan || plan.type !== "proposed_plan") return next;
    if (plan.text.length !== item.offset) return undefined;
    return { ...next, items: new Map(conversation.items).set(plan.id, { ...plan, text: plan.text + chunk }) };
  }

  const event = asRecord(item.event);
  switch (event?.type) {
    case "message.updated":
      return { ...next, messages: withMessage(conversation.messages, event.payload) };
    case "turn-item.updated":
      return { ...next, items: withItem(conversation.items, event.payload) };
    case "run.created":
    case "run.updated":
      return { ...next, runs: withRun(conversation.runs, event.payload) };
    default:
      return next;
  }
}

export const hasMessage = ({ messages, runs }: Conversation, messageId: string) =>
  messages.has(messageId) || [...runs.values()].some((run) => run.messageId === messageId);

function entryOf({ messages }: Conversation, { id, type, text, messageId }: Item): TurnEntry | undefined {
  if (type === "error") return { id, kind: "error", text };
  if (type === "assistant_message") {
    const current = (messageId && messages.get(messageId)?.text) || text;
    return current ? { id, kind: "text", text: current } : undefined;
  }
  if (type === "proposed_plan") return text ? { id, kind: "text", text } : undefined;
  return STEPS[type] && text ? { id, kind: "step", text } : undefined;
}

interface Group {
  readonly id: string;
  readonly runId?: string;
  readonly message?: Turn["message"];
  respondedAt?: number;
  readonly parts: { readonly item: Item; readonly entry: TurnEntry }[];
}

const ACTIVE_RUNS = new Set<TurnStatus>(["starting", "working", "waiting"]);

/** What to show of a response. `isEnd` says that its last text is the answer of a finished run. */
function shownEntries({ parts }: Group, visibility: StepVisibility, isEnd: boolean): TurnEntry[] {
  const isShown = ({ item, entry }: Group["parts"][number]) => {
    if (visibility === "zen") {
      if (entry.kind === "error" || item.type === "compaction" || item.type === "proposed_plan") return true;
      return entry.kind === "text" && (item.isFinalAnswer || (isEnd && item === answer));
    }
    if (visibility === "showAll" || !HIDEABLE_STEPS.has(item.type)) return true;
    return visibility === "hideSuccessful" && !item.isSuccessful;
  };
  const answer = parts.findLast(({ item }) => item.type === "assistant_message" && !item.isAsync)?.item;
  return parts.filter(isShown).map(({ entry }) => entry);
}

/** The thread as messages and the agent's responses, oldest first. Queued messages come last. */
export function turnsOf(conversation: Conversation, visibility: StepVisibility = "showAll"): readonly Turn[] {
  const { items, runs, messages } = conversation;
  const groups: Group[] = [];
  // Items of one run can stand between those of another, so each run has its own latest group.
  const latestOfRun = new Map<string, Group>();
  const queued = new Set([...runs.values()].flatMap((run) => (run.status === "queued" ? (run.messageId ?? []) : [])));
  const start = (group: Group) => {
    groups.push(group);
    if (group.runId) latestOfRun.set(group.runId, group);
    return group;
  };

  const messageOf = (id: string | undefined, item?: Item): Turn["message"] => {
    const message = id ? messages.get(id) : undefined;
    const sentAt = message?.createdAt ?? item?.startedAt ?? item?.updatedAt;
    const text = visibleText(message?.text || (item?.text ?? ""));
    return { text, isByUser: item?.isByUser ?? true, ...(sentAt !== undefined && { sentAt }) };
  };

  for (const item of items.values()) {
    const run = item.runId ? { runId: item.runId } : {};
    if (item.type === "user_message") {
      if (item.messageId && queued.has(item.messageId)) continue;
      start({ id: item.messageId ?? item.id, ...run, message: messageOf(item.messageId, item), parts: [] });
      continue;
    }
    const entry = entryOf(conversation, item);
    if (!entry) continue;
    const known = item.runId ? latestOfRun.get(item.runId) : groups.at(-1);
    const group = known ?? start({ id: item.id, ...run, parts: [] });
    group.parts.push({ item, entry });
    const respondedAt = Math.max(group.respondedAt ?? 0, item.updatedAt ?? 0);
    if (respondedAt > 0) group.respondedAt = respondedAt;
  }

  const turns = groups.flatMap((group): Turn | [] => {
    const { id, runId, message, respondedAt } = group;
    const isLatestOfRun = runId !== undefined && latestOfRun.get(runId)?.id === id;
    const status = (isLatestOfRun && RUN_STATUSES[runs.get(runId)?.status ?? ""]) || "unknown";
    const isEnd = (runId === undefined || isLatestOfRun) && !ACTIVE_RUNS.has(status);
    const entries = shownEntries(group, visibility, isEnd);
    // Nothing is left of it. While the agent works, its status still counts.
    if (!message && entries.length === 0 && (status === "done" || status === "unknown")) return [];
    return {
      id,
      status,
      entries,
      ...(runId && { runId }),
      ...(message && { message }),
      ...(respondedAt && { respondedAt }),
    };
  });
  for (const id of queued) {
    const item = [...items.values()].find(({ messageId }) => messageId === id);
    turns.push({ id, status: "queued", entries: [], message: messageOf(id, item) });
  }
  return turns;
}
