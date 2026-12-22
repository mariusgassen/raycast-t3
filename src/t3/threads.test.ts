import { describe, expect, it } from "vitest";
import {
  applyShellItem,
  EMPTY_THREAD_LIST,
  rowsInSections,
  threadRows,
  withOlderSettled,
  type ThreadList,
} from "./threads";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 12, minute)).toISOString();
const NOW = Date.parse(at(59));

const thread = (id: string, fields: object = {}) => ({
  id,
  projectId: "p",
  title: `Thread ${id}`,
  status: "idle",
  activityRunStatus: null,
  latestRunRequestedAt: at(1),
  ...fields,
});
const asking = (kind: string, minute = 1) => ({
  status: "waiting",
  activityRunStatus: "waiting",
  pendingRuntimeRequest: { id: `request-${kind}`, kind, createdAt: at(minute) },
});
const childOf = (parentThreadId: string, fields: object = {}) => ({
  lineage: { parentThreadId, relationshipToParent: "subagent" },
  ...fields,
});
const listOf = (...threads: unknown[]): ThreadList =>
  applyShellItem(EMPTY_THREAD_LIST, {
    kind: "snapshot",
    snapshot: { threads, projects: [{ id: "p", title: "Project" }] },
  });
const summary = (list: ThreadList) => threadRows(list, NOW).map(({ id, section, status }) => [id, section, status]);

describe("threadRows", () => {
  it("puts threads that need the user first, then active ones, then working ones, newest first", () => {
    const list = listOf(
      thread("old", { latestRunRequestedAt: at(2) }),
      thread("new", { latestRunRequestedAt: at(9) }),
      thread("run", { status: "running", activityRunStatus: "running", latestRunRequestedAt: at(50) }),
      thread("question", asking("user_input", 3)),
      thread("approval", asking("command", 4)),
    );
    expect(summary(list)).toEqual([
      ["approval", "needs-you", "approval"],
      ["question", "needs-you", "input"],
      ["new", "active", "ready"],
      ["old", "active", "ready"],
      ["run", "working", "working"],
    ]);
    const [first, second] = threadRows(list, NOW);
    expect(first?.approval).toEqual({
      threadId: "approval",
      threadTitle: "Thread approval",
      requestId: "request-command",
    });
    expect(first?.project).toBe("Project");
    expect(second?.approval).toBeUndefined();
  });

  it("treats an unknown request kind as an approval, so that it is not missed", () => {
    expect(summary(listOf(thread("a", asking("something_new"))))).toEqual([["a", "needs-you", "approval"]]);
  });

  it("labels finished threads by T3's rules", () => {
    const finished = { latestRunCompletedAt: at(5), lastVisitedAt: at(4) };
    const list = listOf(
      thread("done", { ...finished, status: "completed" }),
      thread("failed", { ...finished, status: "failed" }),
      thread("limited", { ...finished, status: "failed", lastErrorClass: "usage_limit" }),
      thread("seen", { ...finished, status: "failed", lastVisitedAt: at(6) }),
      thread("quiet", { ...finished, status: "completed", latestRunQuiet: true }),
      thread("stopped", { ...finished, status: "interrupted" }),
    );
    expect(Object.fromEntries(threadRows(list, NOW).map(({ id, status }) => [id, status]))).toEqual({
      done: "done",
      failed: "failed",
      limited: "limited",
      seen: "ready",
      quiet: "ready",
      stopped: "ready",
    });
  });

  it("puts snoozed threads after the others and settled ones last, and hides archived ones", () => {
    const snoozed = { snoozedAt: at(5), snoozedUntil: at(120) };
    const list = listOf(
      thread("settled-first", { settledOverride: "settled", settledAt: at(8), latestRunCompletedAt: at(7) }),
      thread("settled-last", { settledOverride: "settled", settledAt: at(9), latestRunCompletedAt: at(1) }),
      thread("settled-snoozed", { ...snoozed, settledOverride: "settled" }),
      thread("settled-approval", { settledOverride: "settled", ...asking("command") }),
      thread("snoozed", snoozed),
      thread("snoozed-question", { ...snoozed, ...asking("user_input", 2) }),
      thread("woken-question", { ...snoozed, ...asking("user_input", 8) }),
      thread("snooze-over", { snoozedAt: at(5), snoozedUntil: at(6) }),
      thread("archived", { archivedAt: at(1), ...asking("command") }),
    );
    expect(threadRows(list, NOW).map(({ id, section }) => [id, section])).toEqual([
      ["woken-question", "needs-you"],
      ["settled-approval", "needs-you"],
      ["snooze-over", "active"],
      ["snoozed-question", "snoozed"],
      ["settled-snoozed", "snoozed"],
      ["snoozed", "snoozed"],
      ["settled-last", "settled"],
      ["settled-first", "settled"],
    ]);
  });

  it("lists pinned threads in T3's order, also while they work, and snoozed ones by when they return", () => {
    const pinned = { pinnedAt: at(1) };
    const list = listOf(
      thread("active"),
      thread("new-pin", { ...pinned, createdAt: at(3) }),
      thread("newer-pin", { ...pinned, createdAt: at(4), status: "running", activityRunStatus: "running" }),
      thread("second", { ...pinned, pinOrderKey: "b", createdAt: at(9) }),
      thread("first", { ...pinned, pinOrderKey: "a", createdAt: at(1) }),
      thread("asks", { ...pinned, ...asking("command") }),
      thread("later", { snoozedAt: at(5), snoozedUntil: at(200), latestRunRequestedAt: at(50) }),
      thread("sooner", { ...pinned, snoozedAt: at(5), snoozedUntil: at(100) }),
    );
    expect(threadRows(list, NOW).map(({ id, section }) => [id, section])).toEqual([
      ["asks", "needs-you"],
      ["first", "pinned"],
      ["second", "pinned"],
      ["newer-pin", "pinned"],
      ["new-pin", "pinned"],
      ["active", "active"],
      ["sooner", "snoozed"],
      ["later", "snoozed"],
    ]);
  });

  it("tells the model and the pull requests of a thread", () => {
    const list = listOf(
      thread("a", {
        modelSelection: { instanceId: "claude", model: "claude-opus-5-6", options: [{ id: "effort", value: "high" }] },
        pullRequests: [{ number: 4, source: "agent", snapshot: { state: "merged", title: "Fix" } }],
      }),
      thread("b", { modelSelection: "damaged", latestRunRequestedAt: at(0) }),
    );
    expect(threadRows(list, NOW)).toMatchObject([
      { model: "Opus 5.6", reasoning: "high", pullRequests: [{ number: 4, state: "merged", title: "Fix" }] },
      { model: undefined, pullRequests: [] },
    ]);
  });

  it("shows the sections the user wants, and always what needs the user", () => {
    const running = { status: "running", activityRunStatus: "running" };
    const rows = threadRows(
      listOf(
        thread("old", { latestRunRequestedAt: at(2) }),
        thread("new", { latestRunRequestedAt: at(9) }),
        thread("run", { ...running, latestRunRequestedAt: at(5) }),
        thread("pin", { ...running, pinnedAt: at(1) }),
        thread("snoozed", { snoozedAt: at(5), snoozedUntil: at(100) }),
        thread("settled", { settledOverride: "settled" }),
        thread("asks", { settledOverride: "settled", ...asking("command") }),
      ),
      NOW,
    );
    expect(rowsInSections(rows, { working: true, snoozed: true, settled: true })).toEqual(rows);
    const few = rowsInSections(rows, { working: false, snoozed: false, settled: false });
    expect(few.map(({ id, section, status }) => [id, section, status])).toEqual([
      ["asks", "needs-you", "approval"],
      ["pin", "pinned", "working"],
      ["new", "active", "ready"],
      ["run", "active", "working"],
      ["old", "active", "ready"],
    ]);
  });

  it("offers to settle only what neither runs nor asks", () => {
    const list = listOf(
      thread("ready"),
      thread("asks", asking("user_input")),
      thread("runs", { status: "running", activityRunStatus: "running" }),
      thread("background", { pendingBackgroundTasks: [{}] }),
      thread("settled", { settledOverride: "settled" }),
    );
    expect(
      threadRows(list, NOW)
        .filter(({ canSettle }) => canSettle)
        .map(({ id }) => id),
    ).toEqual(["ready"]);
  });

  it("adds older settled threads page by page, without replacing newer news", () => {
    const settled = (id: string, minute: number) =>
      thread(id, { settledOverride: "settled", settledAt: at(minute), title: `Page ${id}` });
    const snapshot = (count: number) =>
      applyShellItem(EMPTY_THREAD_LIST, {
        kind: "snapshot",
        snapshot: { threads: [thread("a")], olderSettled: { before: at(9), counts: [{ projectId: "p", count }] } },
      });
    expect(snapshot(0).olderSettled).toBeUndefined();
    const first = withOlderSettled(snapshot(3), { threads: [settled("a", 8), settled("b", 7)] }, 2);
    expect(first.olderSettled).toEqual({ settledAt: at(7), threadId: "b" });
    expect(threadRows(first, NOW).map(({ title }) => title)).toEqual(["Thread a", "Page b"]);
    expect(withOlderSettled(first, { threads: [settled("c", 6)] }, 2).olderSettled).toBeUndefined();
    expect(withOlderSettled(first, "damaged", 2).threads.size).toBe(2);
  });

  it("shows a subagent's approval on the thread that started it, through every level", () => {
    const list = listOf(
      thread("parent", { status: "running", activityRunStatus: "running" }),
      thread("child", childOf("parent", { status: "running", activityRunStatus: "running" })),
      thread("grandchild", childOf("child", asking("command", 7))),
    );
    const rows = threadRows(list, NOW);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "parent", status: "approval", approval: { threadId: "grandchild" } });
  });

  it("leaves a subagent's question to a working parent, but not to an idle one", () => {
    const child = thread("child", childOf("parent", asking("user_input")));
    expect(summary(listOf(thread("parent", { activityRunStatus: "running" }), child))).toEqual([
      ["parent", "working", "working"],
    ]);
    expect(summary(listOf(thread("parent"), child))).toEqual([["parent", "needs-you", "input"]]);
    expect(threadRows(listOf(thread("parent"), child))[0]?.question).toMatchObject({ threadId: "child" });
  });

  it("ignores what a finished subagent once asked, and shows an asking one whose parent is absent", () => {
    const finished = thread("child", childOf("parent", { ...asking("command"), activityRunStatus: null }));
    expect(summary(listOf(thread("parent"), finished))).toEqual([["parent", "active", "ready"]]);
    expect(summary(listOf(thread("child", childOf("gone", asking("command")))))).toEqual([
      ["child", "needs-you", "approval"],
    ]);
  });

  it("survives threads that name each other as parent", () => {
    const list = listOf(thread("a", childOf("b", asking("command"))), thread("b", childOf("a", asking("command"))));
    expect(() => threadRows(list, NOW)).not.toThrow();
  });
});

describe("applyShellItem", () => {
  const list = listOf(thread("a"), thread("b"));
  const ids = (next: ThreadList) => [...next.threads.keys()];

  it("does not clear the threads when a snapshot only refreshes projects", () => {
    const next = applyShellItem(list, {
      kind: "snapshot",
      resolvedRepositoryIdentityRoots: ["/repo"],
      snapshot: { threads: [], projects: [{ id: "p", title: "Renamed" }] },
    });
    expect(ids(next)).toEqual(["a", "b"]);
    expect(next.projects.get("p")?.title).toBe("Renamed");
  });

  it("applies updates and removals", () => {
    const updated = applyShellItem(list, { kind: "thread.updated", location: "active", thread: thread("c") });
    expect(ids(updated)).toEqual(["a", "b", "c"]);
    expect(ids(applyShellItem(updated, { kind: "thread.removed", location: "active", threadId: "a" }))).toEqual([
      "b",
      "c",
    ]);
    expect(ids(applyShellItem(updated, { kind: "thread.removed", location: "archive", threadId: "a" }))).toHaveLength(
      3,
    );
    expect(ids(applyShellItem(updated, { kind: "thread.updated", location: "archive", thread: thread("a") }))).toEqual([
      "b",
      "c",
    ]);
  });

  it("ignores unknown kinds and malformed values", () => {
    for (const item of [null, "x", 3, [], {}, { kind: "new.kind" }, { kind: "snapshot" }, { kind: "thread.updated" }]) {
      expect(applyShellItem(list, item)).toBe(list);
    }
    const odd = listOf(
      null,
      { title: "no id" },
      { id: "x", title: 5, status: {}, lineage: [], pendingRuntimeRequest: 1 },
    );
    expect(threadRows(odd, NOW)).toMatchObject([
      { id: "x", title: "Untitled thread", status: "ready", project: "No project" },
    ]);
  });
});
