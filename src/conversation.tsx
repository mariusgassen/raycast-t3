import {
  Action,
  ActionPanel,
  Color,
  Detail,
  getPreferenceValues,
  Icon,
  Keyboard,
  List,
  showToast,
  Toast,
  useNavigation,
  type Image,
} from "@raycast/api";
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { formatted, plain } from "./markdown";
import { ReplyForm, SECOND_SEND_SHORTCUT, SEND, useReply } from "./reply";
import {
  mustWait,
  replyModes,
  toT3Error,
  turnsOf,
  visibleText,
  withOlder,
  type Conversation,
  type T3Client,
  type Turn,
  type TurnStatus,
} from "./t3";
import { OpenThreadActions } from "./t3-app";
import { PullRequestAction, RequestActions, SettingsAction, StopAction, type ThreadProps } from "./thread-actions";
import { shortTitle, timeText } from "./text";

/** Agents write faster than a view should redraw. */
const REDRAW_EVERY_MS = 250;
const MAX_SHOWN_LENGTH = 60_000;
/** Beside the list a long message of the user would push the response out of view. */
const MAX_QUOTE_LENGTH = 600;
const RULE = "\n\n---\n\n";
/** The row of the newest response keeps this ID, so that it stays selected when a new turn begins. */
const LATEST = "latest";

const STATUS: Record<TurnStatus, { readonly title: string; readonly icon: Image.ImageLike }> = {
  queued: { title: "Queued", icon: Icon.Clock },
  starting: { title: "Starting…", icon: { source: Icon.CircleProgress, tintColor: Color.Blue } },
  working: { title: "Working…", icon: { source: Icon.CircleProgress, tintColor: Color.Blue } },
  waiting: { title: "Waiting", icon: Icon.Clock },
  done: { title: "Done", icon: Icon.CheckCircle },
  failed: { title: "Failed", icon: { source: Icon.Warning, tintColor: Color.Red } },
  stopped: { title: "Stopped", icon: Icon.Stop },
  unknown: { title: "", icon: Icon.SpeechBubble },
};
/** Which half of a turn to show. Without one, both. */
type Part = "message" | "response" | undefined;

const ACTIVE = new Set<TurnStatus>(["queued", "starting", "working"]);

function useConversation(client: T3Client, threadId: string) {
  const [conversation, setConversation] = useState<Conversation>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let latest: Conversation | undefined;
    let timer: NodeJS.Timeout | undefined;
    const stop = client.follow(
      threadId,
      (next) => {
        latest = next;
        timer ??= setTimeout(() => {
          timer = undefined;
          setConversation(latest);
          setError(undefined);
        }, REDRAW_EVERY_MS);
      },
      ({ message }) => setError(message),
    );
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [client, threadId]);
  return { conversation, error };
}

interface Props extends ThreadProps {
  /** The thread to show. For a subagent of `row` it can only be read. */
  readonly threadId: string;
}

/** A whole thread, newest first, with the search bar as the place to write. */
export function ConversationView({ threadId, ...props }: Props) {
  const { client, pairing } = props;
  const { phase, rows } = useSyncExternalStore(client.subscribe, client.getState);
  const row = rows.find(({ id }) => id === props.row.id) ?? props.row;
  const { pop } = useNavigation();
  const { conversation, error } = useConversation(client, threadId);
  const { text, setText, draft, isSending, send } = useReply({ ...props, row }, true);
  const [older, setOlder] = useState<{ readonly start: string; readonly page: Conversation }>();
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);

  const { separateResponses, toolCallVisibility, followUpBehavior, timestampFormat } =
    getPreferenceValues<Preferences>();

  // After a long break the loaded part starts elsewhere, and older pages would leave a gap.
  const all = useMemo(
    () =>
      conversation && older && older.start === conversation.olderCursor
        ? withOlder(older.page, conversation)
        : conversation,
    [conversation, older],
  );
  const turns = useMemo(() => (all ? turnsOf(all, toolCallVisibility) : []), [all, toolCallVisibility]);
  const queued = turns.filter(({ status }) => status === "queued");
  const started = turns.filter(({ status }) => status !== "queued").reverse();
  const [latest] = started;
  // Messages that joined the running turn belong to the same round.
  const isInLatestRound = (turn: Turn) => turn === latest || (!!turn.runId && turn.runId === latest?.runId);
  const latestRound = started.filter(isInLatestRound);
  const earlier = started.filter((turn) => !isInLatestRound(turn));
  const canWrite = threadId === row.id;
  const isWaiting = mustWait(row);

  async function loadOlder() {
    const start = conversation?.olderCursor;
    const cursor = all?.olderCursor;
    if (!start || !cursor || !all || isLoadingOlder) return;
    setIsLoadingOlder(true);
    try {
      const page = await client.loadOlder(threadId, cursor);
      setOlder({ start, page: older?.start === start ? withOlder(page, older.page) : page });
    } catch (cause) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Could not load older messages",
        message: toT3Error(cause).message,
      });
    } finally {
      setIsLoadingOlder(false);
    }
  }

  const actionsFor = (fullWidth?: ReactNode) => (
    <ActionPanel>
      {canWrite && text.trim() && (
        <>
          {replyModes(row, followUpBehavior).map(
            (mode, index) =>
              mode && (
                <Action
                  key={mode}
                  {...SEND[mode]}
                  shortcut={index > 0 ? SECOND_SEND_SHORTCUT : undefined}
                  onAction={() => send(mode)}
                />
              ),
          )}
        </>
      )}
      <RequestActions {...props} row={row} />
      {fullWidth}
      {canWrite && (
        <Action.Push
          title="Write Longer Message"
          icon={Icon.Pencil}
          shortcut={Keyboard.Shortcut.Common.Refresh}
          target={
            <ReplyForm
              {...props}
              row={row}
              start={{ text, draft }}
              onSent={() => {
                setText("");
                pop();
              }}
            />
          }
        />
      )}
      {all?.olderCursor && (
        <Action
          title="Load Older Messages"
          icon={Icon.ArrowUp}
          shortcut={{ modifiers: ["cmd"], key: "l" }}
          onAction={loadOlder}
        />
      )}
      {canWrite && (
        <>
          <PullRequestAction {...props} row={row} />
          <SettingsAction {...props} row={row} />
          <StopAction {...props} row={row} />
        </>
      )}
      <OpenThreadActions pairing={pairing} threadId={threadId} />
    </ActionPanel>
  );
  const itemOf = (turn: Turn, id = turn.id, part?: Part) => {
    const { message, entries } = turn;
    // The status is about the response, so a row with only the message has none.
    const status = part === "message" ? "unknown" : turn.status;
    const icon = part !== "message" ? STATUS[status].icon : message?.isByUser ? Icon.Person : Icon.Gear;
    const activeAt = part === "message" ? message?.sentAt : (turn.respondedAt ?? (part ? undefined : message?.sentAt));
    const lastText = entries.findLast(({ kind }) => kind === "text")?.text ?? "";
    return (
      <List.Item
        key={id}
        id={id}
        title={
          firstLine((part !== "response" && message?.text) || visibleText(lastText)) || STATUS[status].title || "Agent"
        }
        icon={
          latest && isInLatestRound(turn) && (status === "done" || status === "unknown")
            ? { source: icon as Icon, tintColor: latest.status === "done" ? Color.Green : Color.Blue }
            : icon
        }
        accessories={activeAt ? [{ date: new Date(activeAt), tooltip: timeText(activeAt, timestampFormat) }] : []}
        detail={<List.Item.Detail markdown={markdownOf(turn, part, part ? Infinity : MAX_QUOTE_LENGTH)} />}
        actions={actionsFor(
          <Action.Push
            title="Show Full Width"
            icon={Icon.Maximize}
            shortcut={Keyboard.Shortcut.Common.ToggleQuickLook}
            target={
              <FullWidth
                client={client}
                threadId={threadId}
                title={row.title}
                turn={turn}
                part={part}
                isLatest={id === LATEST}
              />
            }
          />,
        )}
      />
    );
  };
  /** Newest first, so a response stands above its message. */
  const itemsOf = (turn: Turn) => {
    const isLatest = turn === latest;
    if (!separateResponses) return itemOf(turn, isLatest ? LATEST : turn.id);
    return [
      (isLatest || turn.entries.length > 0) && itemOf(turn, isLatest ? LATEST : `response:${turn.id}`, "response"),
      turn.message && itemOf(turn, turn.id, "message"),
    ];
  };

  return (
    <List
      isShowingDetail
      filtering={false}
      navigationTitle={phase === "live" ? shortTitle(row.title) : "Reconnecting…"}
      isLoading={!conversation || isSending || isLoadingOlder || turns.some(({ status }) => ACTIVE.has(status))}
      searchText={canWrite ? text : ""}
      onSearchTextChange={(next) => canWrite && setText(next)}
      searchBarPlaceholder={canWrite ? "Write a message, then press ↵" : "This subagent's thread can only be read here"}
    >
      <List.EmptyView
        icon={error ? Icon.Warning : Icon.SpeechBubble}
        title={error ? "Could not read the thread" : conversation ? "No messages yet" : "Loading…"}
        description={error}
        actions={actionsFor()}
      />
      {isWaiting && turns.length > 0 && (
        <List.Item
          id="request"
          title={row.approval ? "Approval needed" : "The agent has a question"}
          icon={{ source: Icon.ExclamationMark, tintColor: row.approval ? Color.Orange : Color.Purple }}
          detail={
            <List.Item.Detail
              markdown={[
                "### The agent waits for you\n\nPress ↵ with an empty text field to open the request. A message does not answer it.",
                latest && markdownOf(latest, undefined, MAX_QUOTE_LENGTH),
              ]
                .filter(Boolean)
                .join(RULE)}
            />
          }
          actions={actionsFor()}
        />
      )}
      <List.Section title="Queued">{queued.map((turn) => itemOf(turn))}</List.Section>
      <List.Section title="Latest Round" subtitle={latest && STATUS[latest.status].title}>
        {latestRound.flatMap(itemsOf)}
      </List.Section>
      <List.Section title="Earlier">{earlier.flatMap(itemsOf)}</List.Section>
    </List>
  );
}

interface FullWidthProps {
  readonly client: T3Client;
  readonly threadId: string;
  readonly title: string;
  readonly turn: Turn;
  readonly part: Part;
  readonly isLatest: boolean;
}

function FullWidth({ client, threadId, title, turn, part, isLatest }: FullWidthProps) {
  const { conversation } = useConversation(client, threadId);
  const turns = conversation ? turnsOf(conversation, getPreferenceValues<Preferences>().toolCallVisibility) : [];
  const current =
    (isLatest ? turns.findLast(({ status }) => status !== "queued") : turns.find(({ id }) => id === turn.id)) ?? turn;
  return (
    <Detail
      navigationTitle={shortTitle(title)}
      isLoading={part !== "message" && ACTIVE.has(current.status)}
      markdown={markdownOf(current, part)}
    />
  );
}

/** One line for the list, without the signs that format Markdown. */
const firstLine = (text: string) =>
  text
    .split("\n")
    .map((line) => line.replace(/[*_`#>|~]+/g, "").trim())
    .find((line) => /[\p{L}\p{N}]/u.test(line)) ?? "";

/** The user's words as a quote, then the agent's below a line. Raycast has no way to place text left or right. */
function markdownOf({ message, status, entries, respondedAt }: Turn, part: Part, maxQuoteLength = Infinity): string {
  const { timestampFormat } = getPreferenceValues<Preferences>();
  const parts: string[] = [];
  if (message && part !== "response") {
    const isCut = message.text.length > maxQuoteLength;
    const text = isCut ? `${message.text.slice(0, maxQuoteLength)}…` : message.text;
    const quote = plain(text)
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n");
    const author = message.isByUser ? "You" : "Not from you (agent or T3 Code)";
    const title = [author, message.sentAt && timeText(message.sentAt, timestampFormat)].filter(Boolean).join(" · ");
    parts.push([`### ${title}`, quote, isCut && "*Press ⌘Y for the whole message.*"].filter(Boolean).join("\n\n"));
  }
  if (part === "message") return parts.join(RULE);
  const heading = [
    "Agent",
    respondedAt && timeText(respondedAt, timestampFormat),
    status !== "done" && STATUS[status].title,
  ]
    .filter(Boolean)
    .join(" · ");
  parts.push([`### ${heading}`, responseOf(entries)].filter(Boolean).join("\n\n"));
  return parts.join(RULE);
}

function responseOf(entries: Turn["entries"]): string {
  const blocks: string[] = [];
  let steps: string[] = [];
  const endSteps = () => {
    const last = steps.at(-1);
    if (last) blocks.push(`*${steps.length > 1 ? `${steps.length} steps · ` : ""}${plain(last)}*`);
    steps = [];
  };
  for (const { kind, text } of entries) {
    if (kind === "step") {
      steps.push(text);
      continue;
    }
    endSteps();
    blocks.push(kind === "error" ? `**Error:** ${plain(text)}` : formatted(visibleText(text.replace(/\r\n/g, "\n"))));
  }
  endSteps();

  let length = 0;
  const cut = blocks.findLastIndex((block) => (length += block.length) > MAX_SHOWN_LENGTH) + 1;
  return [
    cut > 0 && "*Earlier text is in T3 Code.*",
    // The newest block stays, even if it is long by itself.
    ...blocks.slice(Math.min(cut, Math.max(0, blocks.length - 1))),
  ]
    .filter(Boolean)
    .join("\n\n");
}
