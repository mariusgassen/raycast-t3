import { describe, expect, it } from "vitest";
import { applyThreadItem, lastAgentText, readConversation, responseTo, type Conversation } from "./conversation";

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

describe("responseTo", () => {
  it("shows what comes after a message that joined a running turn", () => {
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
    expect(responseTo(conversation, { messageId: "me" })).toEqual({
      status: "working",
      hasJoined: true,
      isUndelivered: false,
      message: "Hello",
      entries: [
        { id: "c", kind: "step", text: "Ran npm test" },
        { id: "item-b", kind: "text", text: "Hi", isStreaming: false },
      ],
    });
  });

  it("keeps a queued message apart from the turn before it", () => {
    let conversation = read({
      runs: [
        { id: "run-1", status: "running", userMessageId: "first" },
        { id: "run-2", status: "queued", userMessageId: "me" },
      ],
      turnItems: [{ ...mine, runId: "run-2" }, said("a", "Still the first turn")],
    });
    expect(responseTo(conversation, { messageId: "me" })).toMatchObject({ status: "queued", entries: [] });
    conversation = apply(
      conversation,
      event("run.updated", { id: "run-2", status: "completed", userMessageId: "me" }),
      event("turn-item.updated", said("b", "Second", "run-2")),
    );
    expect(responseTo(conversation, { messageId: "me" })).toMatchObject({
      status: "done",
      hasJoined: false,
      entries: [{ text: "Second" }],
    });
  });

  it("starts at an answered question, with or without a message for it", () => {
    const asked = { id: "ask", type: "user_input_request", requestId: "r", runId: "run-1" };
    const runs = [{ id: "run-1", status: "running" }];
    const without = read({ runs, turnItems: [said("a", "Before"), asked, said("b", "After")] });
    expect(responseTo(without, { requestId: "r" })?.entries).toMatchObject([{ text: "After" }]);
    const answer = { ...mine, messageId: "async-answer:r", text: "Which?\nRed" };
    const withMessage = read({ runs, turnItems: [asked, said("a", "Between"), answer, said("b", "After")] });
    expect(responseTo(withMessage, { requestId: "r" })).toMatchObject({
      message: "Which?\nRed",
      entries: [{ text: "After" }],
    });
  });

  it("shows errors, and that an answer was not delivered", () => {
    const failure = {
      id: "turn-item:runtime-request-delivery-failure:r",
      type: "error",
      failure: { message: "Not confirmed." },
    };
    const conversation = read({ turnItems: [{ id: "ask", type: "user_input_request", requestId: "r" }, failure] });
    expect(responseTo(conversation, { requestId: "r" })).toMatchObject({
      isUndelivered: true,
      entries: [{ kind: "error", text: "Not confirmed." }],
    });
  });

  it("knows nothing about a message that is not there", () => {
    expect(responseTo(readConversation(null), { messageId: "me" })).toBeUndefined();
    expect(responseTo(read({ messages: "x", turnItems: [null, 1] }), { requestId: "r" })).toBeUndefined();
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
    expect(responseTo(next, { messageId: "me" })?.entries[0]).toMatchObject({ text: "Hello!" });
    expect(lastAgentText(next)).toBe("Hello!");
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
