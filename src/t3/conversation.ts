import { visibleText } from "./approval";
import { asArray, asNumber, asRecord, asString, type JsonRecord } from "./json";

interface Message {
  readonly role: string;
  readonly text: string;
  readonly isStreaming: boolean;
}

interface Item {
  readonly id: string;
  readonly type: string;
  readonly runId: string | undefined;
  readonly messageId: string | undefined;
  readonly requestId: string | undefined;
  readonly text: string;
}

interface Run {
  readonly status: string;
  readonly messageId: string | undefined;
}

/** What this client keeps of one thread while a live view is open. Maps keep T3's order. */
export interface Conversation {
  readonly sequence: number;
  readonly messages: ReadonlyMap<string, Message>;
  readonly items: ReadonlyMap<string, Item>;
  readonly runs: ReadonlyMap<string, Run>;
}

/** Finds the user's own words in a thread: a message sent, or a question answered. */
export interface Anchor {
  readonly messageId?: string;
  readonly requestId?: string;
}

export type ResponseStatus = "queued" | "starting" | "working" | "waiting" | "done" | "failed" | "stopped" | "unknown";

export interface ResponseEntry {
  readonly id: string;
  /** `text` is Markdown from the agent. A step is a tool call, in one line. */
  readonly kind: "text" | "step" | "error";
  readonly text: string;
  readonly isStreaming?: boolean;
}

export interface AgentResponse {
  readonly status: ResponseStatus;
  /** The message joined a turn that was already running. */
  readonly hasJoined: boolean;
  readonly isUndelivered: boolean;
  readonly message: string;
  readonly entries: readonly ResponseEntry[];
}

const RUN_STATUSES: Record<string, ResponseStatus> = {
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
const MAX_STEP_LENGTH = 100;

const deliveryFailureId = (requestId: string) => `turn-item:runtime-request-delivery-failure:${requestId}`;
/** The ID T3 Code gives the message it makes of an answer. */
const answerMessageId = (requestId: string) => `async-answer:${requestId}`;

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
    requestId: asString(item.requestId),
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
  const visible = asArray(projection?.visibleTurnItems).map((row) => asRecord(row)?.item);
  return {
    sequence: asNumber(snapshot?.snapshotSequence) ?? 0,
    messages: asArray(projection?.messages).reduce<Conversation["messages"]>(withMessage, new Map()),
    items: [...asArray(projection?.turnItems), ...visible].reduce<Conversation["items"]>(withItem, new Map()),
    runs: asArray(projection?.runs).reduce<Conversation["runs"]>(withRun, new Map()),
  };
}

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

/** The agent's most recent words, to show what a reply is about. */
export function lastAgentText({ messages }: Conversation): string | undefined {
  const last = [...messages.values()].findLast(({ role, text }) => role === "assistant" && text.trim());
  return last && visibleText(last.text);
}

/** What the agent did after the user's words. Undefined while T3 Code does not show them. */
export function responseTo(
  { messages, items, runs }: Conversation,
  { messageId, requestId }: Anchor,
): AgentResponse | undefined {
  const ownId = messageId ?? (requestId && answerMessageId(requestId)) ?? "";
  const list = [...items.values()];
  const ownRun = [...runs].find(([, run]) => run.messageId === ownId);
  const index = Math.max(
    list.findLastIndex((item) => item.type === "user_message" && item.messageId === ownId),
    requestId ? list.findLastIndex((item) => item.type === "user_input_request" && item.requestId === requestId) : -1,
  );
  const anchor = list[index];
  const message = messages.get(ownId);
  if (!ownRun && !anchor && !message) return undefined;

  const runId = ownRun?.[0] ?? anchor?.runId;
  const run = ownRun?.[1] ?? (runId ? runs.get(runId) : undefined);
  // A queued message can stand in the middle of the turn before it, so its own run decides.
  const following = ownRun
    ? list.filter((item) => item.runId === runId && item.messageId !== ownId)
    : anchor
      ? list.slice(index + 1)
      : [];

  const entries = following.flatMap((item): ResponseEntry[] => {
    const { id, type } = item;
    if (type === "error") return [{ id, kind: "error", text: item.text }];
    if (type === "assistant_message") {
      const source = item.messageId ? messages.get(item.messageId) : undefined;
      const text = source?.text || item.text;
      return text ? [{ id, kind: "text", text, isStreaming: source?.isStreaming ?? false }] : [];
    }
    if (type === "proposed_plan") return item.text ? [{ id, kind: "text", text: item.text }] : [];
    return STEPS[type] && item.text ? [{ id, kind: "step", text: item.text }] : [];
  });
  return {
    status: (run && RUN_STATUSES[run.status]) ?? "unknown",
    hasJoined: !ownRun && messageId !== undefined,
    isUndelivered: requestId !== undefined && items.has(deliveryFailureId(requestId)),
    message: visibleText(message?.text ?? (anchor?.type === "user_message" ? anchor.text : "")),
    entries,
  };
}
