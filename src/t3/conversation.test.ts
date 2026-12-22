import { describe, expect, it } from "vitest";
import {
  applyThreadItem,
  readConversation,
  readHistoryPage,
  turnsOf,
  withOlder,
  type Conversation,
  type StepVisibility,
} from "./conversation";

const event = (type: string, payload: object, sequence = 11) => ({ kind: "event", sequence, event: { type, payload } });
const said = (id: string, text: string, runId = "run-1") => ({
  id: `item-${id}`,
  type: "assistant_message",
  messageId: id,
  text,
  runId,
});
const mine = { id: "item-me", type: "user_message", messageId: "me", text: "Hello", runId: "run-1" };
const read = (projection: object) => readConversation({ snapshotSequence: 10, projection });
const apply = (conversation: Conversation, ...items: unknown[]) =>
  items.reduce<Conversation>((current, item) => {
    const next = applyThreadItem(current, item);
    if (!next) throw new Error("The thread has to be read again.");
    return next;
  }, conversation);

describe("turnsOf", () => {
  it("starts a new turn at each message, also at one that joined a running turn", () => {
    const conversation = read({
      messages: [{ id: "me", role: "user", text: "Hello" }],
      runs: [{ id: "run-1", status: "running", userMessageId: "first" }],
      turnItems: [
        said("a", "Before"),
        mine,
        { id: "c", type: "command_execution", input: "npm\ntest" },
        said("b", "Hi"),
      ],
    });
    expect(turnsOf(conversation)).toEqual([
      { id: "item-a", runId: "run-1", status: "unknown", entries: [{ id: "item-a", kind: "text", text: "Before" }] },
      {
        id: "me",
        runId: "run-1",
        status: "working",
        message: { text: "Hello", isByUser: true },
        entries: [
          { id: "c", kind: "step", text: "Ran npm test" },
          { id: "item-b", kind: "text", text: "Hi" },
        ],
      },
    ]);
  });

  it("puts queued messages last, and keeps their turn apart once it runs", () => {
    let conversation = read({
      messages: [{ id: "me", role: "user", text: "Hello" }],
      runs: [
        { id: "run-1", status: "running", userMessageId: "first" },
        { id: "run-2", status: "queued", userMessageId: "me" },
      ],
      turnItems: [said("a", "One"), { ...mine, runId: "run-2" }, said("b", "Two")],
    });
    expect(turnsOf(conversation)).toMatchObject([
      { status: "working", entries: [{ text: "One" }, { text: "Two" }] },
      { id: "me", status: "queued", message: { text: "Hello" }, entries: [] },
    ]);
    conversation = apply(
      conversation,
      event("run.updated", { id: "run-2", status: "completed", userMessageId: "me" }),
      event("turn-item.updated", said("c", "Three", "run-2")),
    );
    expect(turnsOf(conversation)).toMatchObject([
      { entries: [{ text: "One" }, { text: "Two" }] },
      { id: "me", status: "done", entries: [{ text: "Three" }] },
    ]);
  });

  it("shows a queued message that is not in the timeline yet", () => {
    const conversation = read({
      messages: [{ id: "me", role: "user", text: "Hello" }],
      runs: [{ id: "run-2", status: "queued", userMessageId: "me" }],
    });
    expect(turnsOf(conversation)).toMatchObject([{ id: "me", status: "queued", message: { text: "Hello" } }]);
  });

  it("takes the visible timeline over the raw items, and marks what the user did not write", () => {
    const conversation = read({
      turnItems: [said("undone", "Undone"), said("a", "Kept")],
      visibleTurnItems: [{ item: { ...mine, createdBy: "agent" } }, { item: said("a", "Kept") }],
    });
    expect(turnsOf(conversation)).toMatchObject([{ message: { isByUser: false }, entries: [{ text: "Kept" }] }]);
  });

  it("says when a message was sent and when the agent last did something", () => {
    const at = (minute: number) => `2026-12-22T10:0${minute}:00.000Z`;
    const conversation = read({
      messages: [{ id: "me", role: "user", text: "Hello", createdAt: at(1) }],
      turnItems: [
        { ...mine, startedAt: at(2) },
        { ...said("a", "One"), startedAt: at(3), completedAt: at(5), updatedAt: at(6) },
        { ...said("b", "Two"), startedAt: at(4), completedAt: null, updatedAt: at(4) },
        { ...mine, id: "item-old", messageId: "old", startedAt: at(7) },
        { ...said("c", "Three"), updatedAt: "damaged" },
      ],
    });
    const [first, second] = turnsOf(conversation);
    expect(first).toMatchObject({ message: { sentAt: Date.parse(at(1)) }, respondedAt: Date.parse(at(5)) });
    expect(second?.message?.sentAt).toBe(Date.parse(at(7)));
    expect(second?.respondedAt).toBeUndefined();
  });

  it("shows errors, such as an answer that was not delivered", () => {
    const failure = { id: "f", type: "error", failure: { message: "Not confirmed." }, runId: "run-1" };
    expect(turnsOf(read({ turnItems: [mine, failure] }))[0]?.entries).toEqual([
      { id: "f", kind: "error", text: "Not confirmed." },
    ]);
  });

  it("puts older pages first", () => {
    const loaded = readConversation({
      snapshotSequence: 10,
      historyCursor: "c1",
      projection: { visibleTurnItems: [{ item: said("b", "New") }] },
    });
    expect(loaded.olderCursor).toBe("c1");
    const page = readHistoryPage({ items: [{ item: mine }, { item: said("a", "Old") }], nextCursor: null });
    const all = withOlder(page, loaded);
    expect(all).toMatchObject({ sequence: 10, olderCursor: undefined });
    expect(turnsOf(all)).toMatchObject([{ id: "me", entries: [{ text: "Old" }, { text: "New" }] }]);
  });

  it("reads nothing from damaged data", () => {
    expect(turnsOf(readConversation(null))).toEqual([]);
    expect(turnsOf(read({ messages: "x", turnItems: [null, 1, { id: "new", type: "new_kind" }] }))).toEqual([]);
  });
});

describe("turnsOf with hidden steps", () => {
  const step = (id: string, fields: object = {}) => ({
    id,
    type: "command_execution",
    input: id,
    runId: "run-1",
    status: "completed",
    ...fields,
  });
  const shown = (visibility: StepVisibility, runStatus: string, ...turnItems: object[]) =>
    turnsOf(read({ runs: [{ id: "run-1", status: runStatus }], turnItems }), visibility).map(({ entries }) =>
      entries.map(({ id }) => id),
    );

  it("hides only what succeeded, and keeps what T3 always shows", () => {
    const items = [
      mine,
      step("ok", { exitCode: 0, outputIndicatesFailure: true }),
      step("exit", { exitCode: 1 }),
      step("output", { outputIndicatesFailure: true }),
      step("runs", { status: "running" }),
      step("failed", { type: "dynamic_tool", status: "failed" }),
      step("stopped", { type: "file_change", status: "interrupted" }),
      step("found", { type: "file_search" }),
      step("new", { status: "something_new" }),
      step("unknown", { status: undefined }),
      step("thought", { type: "reasoning" }),
      { id: "error", type: "error", runId: "run-1" },
      said("a", "Done"),
    ];
    const kept = ["exit", "output", "runs", "failed", "stopped", "new", "unknown", "thought", "error", "item-a"];
    expect(shown("hideSuccessful", "completed", ...items)).toEqual([kept]);
    expect(shown("hideAll", "completed", ...items)).toEqual([["thought", "error", "item-a"]]);
    expect(shown("showAll", "completed", ...items)[0]).toHaveLength(12);
  });

  it("leaves only the final answer, once the run has ended", () => {
    const items = [
      mine,
      said("note", "Let me look"),
      step("c"),
      said("answer", "Fixed"),
      { ...said("aside", "By the way"), delivery: "async" },
      { id: "error", type: "error", runId: "run-1" },
    ];
    expect(shown("zen", "running", ...items)).toEqual([["error"]]);
    expect(shown("zen", "completed", ...items)).toEqual([["item-answer", "error"]]);
    const marked = { ...said("answer", "Fix"), phase: "final_answer" };
    expect(shown("zen", "running", mine, said("note", "Let me look"), marked)).toEqual([["item-answer"]]);
  });

  it("does not take a note before a message that joined the run for an answer", () => {
    const joined = { ...mine, id: "item-joined", messageId: "joined" };
    expect(shown("zen", "completed", mine, said("note", "Looking"), joined, said("answer", "Fixed"))).toEqual([
      [],
      ["item-answer"],
    ]);
  });

  it("drops a turn without a message when nothing is left, but not while it runs", () => {
    expect(shown("hideAll", "completed", step("c"))).toEqual([]);
    expect(shown("hideAll", "running", step("c"))).toEqual([[]]);
    expect(shown("hideAll", "completed", mine, step("c"))).toEqual([[]]);
  });
});

describe("applyThreadItem", () => {
  const start = read({
    messages: [{ id: "a", role: "assistant", text: "Hel", streaming: true }],
    turnItems: [mine, said("a", ""), { id: "p", type: "proposed_plan", markdown: "1." }],
  });
  const delta = (fields: object) => ({ kind: "text-delta", sequence: 12, target: "message", id: "a", ...fields });

  it("adds text in place and ends the stream", () => {
    const next = apply(start, delta({ offset: 3, chunk: "lo" }), delta({ offset: 5, chunk: "!", done: true }));
    expect(next.messages.get("a")).toEqual({ role: "assistant", text: "Hello!", isStreaming: false });
    expect(next.sequence).toBe(12);
    expect(turnsOf(next)[0]?.entries[0]).toMatchObject({ text: "Hello!" });
  });

  it("adds to a plan and leaves out reasoning", () => {
    const plan = delta({ target: "plan", id: "plan", mirrorItemId: "p", offset: 2, chunk: " Go" });
    const reasoning = delta({ target: "turn-item", id: "thought", offset: 9, chunk: "Hm" });
    expect(apply(start, plan, reasoning).items.get("p")?.text).toBe("1. Go");
  });

  it("asks for a new snapshot when text is missing", () => {
    expect(applyThreadItem(start, delta({ offset: 4, chunk: "o" }))).toBeUndefined();
    expect(applyThreadItem(start, delta({ id: "new", offset: 0, chunk: "o" }))).toBeUndefined();
  });

  it("replaces everything with a snapshot and ignores what it does not know", () => {
    const snapshot = { kind: "snapshot", snapshotSequence: 20, projection: { messages: [] } };
    expect(apply(start, snapshot)).toMatchObject({ sequence: 20, messages: new Map() });
    for (const item of [null, {}, { kind: "synchronized" }]) expect(applyThreadItem(start, item)).toBe(start);
    expect(apply(start, event("new.event", {})).messages).toBe(start.messages);
  });
});
