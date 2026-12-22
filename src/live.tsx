import { ActionPanel, Detail } from "@raycast/api";
import { useEffect, useState, useSyncExternalStore } from "react";
import { formatted, plain } from "./markdown";
import { STATUS_TAGS } from "./status";
import { responseTo, visibleText, type AgentResponse, type Anchor, type Conversation, type ResponseStatus } from "./t3";
import { OpenThreadActions } from "./t3-app";
import { ReplyAction, RequestActions, type ThreadProps } from "./thread-actions";

/** Agents write faster than a view should redraw. */
const REDRAW_EVERY_MS = 250;
const MAX_SHOWN_LENGTH = 60_000;

const HEADINGS: Record<ResponseStatus, string> = {
  queued: "Queued",
  starting: "Starting…",
  working: "Working…",
  waiting: "Waiting",
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
  unknown: "Sent",
};
const ENDED = new Set<ResponseStatus>(["done", "failed", "stopped"]);

interface Props extends ThreadProps {
  /** The thread with the user's words, which can be a subagent of `row`. */
  readonly threadId: string;
  readonly anchor: Anchor;
}

/** What the agent does with a message or an answer, as it happens. */
export function LiveView({ threadId, anchor, ...props }: Props) {
  const { client, pairing } = props;
  const { phase, rows } = useSyncExternalStore(client.subscribe, client.getState);
  const row = rows.find(({ id }) => id === props.row.id) ?? props.row;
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

  const response = conversation && responseTo(conversation, anchor);
  const needsUser = row.approval !== undefined || row.question !== undefined;
  const tag = STATUS_TAGS[row.status];

  return (
    <Detail
      navigationTitle={row.title}
      isLoading={!response || !ENDED.has(response.status)}
      markdown={[
        response ? describe(response, anchor, needsUser) : `# ${anchor.requestId ? "Answer recorded" : "Sent"}`,
        phase !== "live" && "**Not connected to T3 Code.** This view continues once the connection is back.",
        phase === "live" && error && `**Could not read the thread.** ${plain(error)}`,
        `---\n${plain(row.title)} · ${plain(row.project)}${tag ? ` · **${tag.value}**` : ""}`,
      ]
        .filter(Boolean)
        .join("\n\n")}
      actions={
        <ActionPanel>
          <RequestActions {...props} row={row} />
          <ReplyAction {...props} row={row} />
          <OpenThreadActions pairing={pairing} threadId={row.id} />
        </ActionPanel>
      }
    />
  );
}

function headingOf({ status, isUndelivered, hasJoined, entries }: AgentResponse, anchor: Anchor, needsUser: boolean) {
  if (isUndelivered) return "Answer delivery not confirmed";
  if (ENDED.has(status)) return HEADINGS[status];
  if (needsUser) return "The agent needs you";
  if (entries.length === 0 && status !== "queued") {
    if (anchor.requestId) return "Answer recorded. Waiting for the agent…";
    if (hasJoined) return "Added to the running turn";
  }
  return HEADINGS[status];
}

function describe(response: AgentResponse, anchor: Anchor, needsUser: boolean): string {
  const blocks: string[] = [];
  let steps: string[] = [];
  const endSteps = () => {
    const last = steps.at(-1);
    if (last) blocks.push(`*${plain(last)}${steps.length > 1 ? ` · ${steps.length} steps` : ""}*`);
    steps = [];
  };
  for (const { kind, text } of response.entries) {
    if (kind === "step") steps.push(text);
    else {
      endSteps();
      blocks.push(kind === "error" ? `**Error:** ${plain(text)}` : formatted(visibleText(text.replace(/\r\n/g, "\n"))));
    }
  }
  endSteps();

  let length = 0;
  const shown = blocks.findLastIndex((block) => (length += block.length) > MAX_SHOWN_LENGTH) + 1;
  return [
    `# ${headingOf(response, anchor, needsUser)}`,
    response.status === "queued" && "Your message starts after the current turn.",
    response.message && `**You**\n\n${plain(response.message)}`,
    // At least the newest block stays, even if it is long by itself.
    blocks.length > 0 && "**Agent**",
    shown > 0 && "*Earlier text is in T3 Code.*",
    ...blocks.slice(Math.min(shown, blocks.length - 1)),
  ]
    .filter(Boolean)
    .join("\n\n");
}
