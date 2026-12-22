import { Action, ActionPanel, Form, Icon, showToast, Toast } from "@raycast/api";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { loadDraft, removeDraft, replyDraftKey, saveDraft, type ReplyDraft } from "./drafts";
import { LiveView } from "./live";
import { lastAgentText, prepareReply, toT3Error, type Reply, type ReplyMode } from "./t3";
import { OpenThreadActions } from "./t3-app";
import { RequestActions, type ThreadProps } from "./thread-actions";

const MAX_CONTEXT_LENGTH = 1_500;

function shorten(text: string): string {
  const characters = Array.from(text.trim());
  return characters.length > MAX_CONTEXT_LENGTH ? `…${characters.slice(-MAX_CONTEXT_LENGTH).join("")}` : text.trim();
}

export function ReplyForm(props: ThreadProps) {
  const { client, pairing } = props;
  const { phase, rows } = useSyncExternalStore(client.subscribe, client.getState);
  const row = rows.find(({ id }) => id === props.row.id) ?? props.row;
  const draftKey = replyDraftKey(pairing.environmentId, row.id);
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const [agentText, setAgentText] = useState<string>();
  const [isSending, setIsSending] = useState(false);
  const [sent, setSent] = useState<Reply>();
  /** A reply that may have arrived. Its IDs keep the same text from arriving twice. */
  const previous = useRef<Reply>(undefined);
  const isBusy = useRef(false);

  useEffect(() => {
    let isCurrent = true;
    const restore = async () => {
      const draft = await loadDraft<ReplyDraft>(draftKey);
      if (!draft || !isCurrent) return;
      if (draft.reply && (await client.hasArrived(draft.reply).catch(() => false))) {
        await removeDraft(draftKey);
        return;
      }
      if (!isCurrent || isBusy.current) return;
      previous.current = draft.reply;
      setText((typed) => typed || draft.text);
    };
    void restore();
    client.loadConversation(props.row.id).then(
      (conversation) => isCurrent && setAgentText(lastAgentText(conversation)),
      // Only context is missing then, and sending still works.
      () => {},
    );
    return () => void (isCurrent = false);
  }, [client, draftKey, props.row.id]);

  async function send(mode: ReplyMode) {
    if (isBusy.current) return;
    if (!text.trim()) return setError("Write a message first");
    isBusy.current = true;
    setIsSending(true);
    const toast = await showToast({ style: Toast.Style.Animated, title: "Sending…" });
    const reply = prepareReply(row.id, text, previous.current);
    try {
      await saveDraft(draftKey, { text, reply });
      previous.current = reply;
      if ((await client.send(reply, mode)) === "accepted") {
        await removeDraft(draftKey);
        toast.style = Toast.Style.Success;
        toast.title = "Message sent";
        setSent(reply);
        return;
      }
      toast.style = Toast.Style.Failure;
      toast.title = "Unknown if your message arrived";
      toast.message = "Your text is still here. Sending it again cannot deliver it twice.";
    } catch (cause) {
      const { code, message } = toT3Error(cause);
      if (code === "rejected" || code === "missing-scope") {
        // T3 Code remembers a refused command, so another try needs new IDs.
        previous.current = undefined;
        await saveDraft(draftKey, { text });
      }
      toast.style = Toast.Style.Failure;
      toast.title = "Not sent";
      toast.message = message;
    } finally {
      isBusy.current = false;
      setIsSending(false);
    }
  }

  if (sent) return <LiveView {...props} threadId={sent.threadId} anchor={{ messageId: sent.messageId }} />;

  const isWaiting = row.approval !== undefined || row.question !== undefined;
  const isRunning = row.section === "working";
  const notes = [
    phase !== "live" && "Not connected to T3 Code. You can send once the connection is back.",
    !client.canRespond && "This connection cannot send messages. Pair again with the command shown there.",
    isWaiting &&
      "This thread waits for your answer. A message does not answer it: the request stays open and the message waits for the turn to end.",
    !isWaiting && isRunning && "The agent is working. Your message joins the running turn.",
  ].filter(Boolean);

  return (
    <Form
      navigationTitle={`Reply to ${row.title}`}
      isLoading={isSending || phase !== "live"}
      actions={
        <ActionPanel>
          {!isWaiting && <Action.SubmitForm title="Send" icon={Icon.Airplane} onSubmit={() => send("auto")} />}
          {(isWaiting || isRunning) && (
            <Action.SubmitForm
              title="Send After This Turn"
              icon={Icon.Clock}
              shortcut={isWaiting ? undefined : { modifiers: ["cmd", "shift"], key: "return" }}
              onSubmit={() => send("queue")}
            />
          )}
          <RequestActions {...props} row={row} />
          <OpenThreadActions pairing={pairing} threadId={row.id} />
        </ActionPanel>
      }
    >
      {agentText && <Form.Description title="Agent" text={shorten(agentText)} />}
      <Form.TextArea
        id="message"
        title="Message"
        placeholder="Reply to the agent"
        autoFocus
        value={text}
        error={error}
        onChange={(next) => {
          setText(next);
          setError(undefined);
        }}
      />
      {notes.length > 0 && <Form.Description text={notes.join("\n\n")} />}
    </Form>
  );
}
