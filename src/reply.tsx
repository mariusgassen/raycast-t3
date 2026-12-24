import { Action, ActionPanel, Form, getPreferenceValues, Icon, Keyboard, showToast, Toast } from "@raycast/api";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { loadDraft, removeDraft, replyDraftKey, saveDraft, type ReplyDraft } from "./drafts";
import { mustWait, prepareReply, replyModes, toT3Error, type ReplyMode } from "./t3";
import { OpenThreadActions } from "./t3-app";
import { RequestActions, type ThreadProps } from "./thread-actions";

export const SEND: Record<ReplyMode, { readonly title: string; readonly icon: Icon }> = {
  auto: { title: "Send", icon: Icon.Airplane },
  queue: { title: "Send After This Turn", icon: Icon.Clock },
};
export const SECOND_SEND_SHORTCUT: Keyboard.Shortcut = { modifiers: ["cmd", "shift"], key: "return" };

/** What a view starts with when it takes over from another one. */
export interface ReplyStart {
  readonly text?: string;
  /** The saved draft that `text` already accounts for. */
  readonly draft?: string | undefined;
}

/**
 * The text of a message and what sending it needs. Text is saved until T3 Code confirms it, together
 * with its IDs, so that sending it again from any view cannot deliver it twice.
 */
export function useReply({ client, row, pairing }: ThreadProps, isOneLine: boolean, start: ReplyStart = {}) {
  const threadId = row.id;
  const draftKey = replyDraftKey(pairing.environmentId, threadId);
  const [text, setText] = useState(start.text ?? "");
  const [draft, setDraft] = useState(start.draft);
  const [isSending, setIsSending] = useState(false);
  const isBusy = useRef(false);
  const startDraft = start.draft;

  useEffect(() => {
    let isCurrent = true;
    const restore = async () => {
      const saved = await loadDraft<ReplyDraft>(draftKey);
      if (!saved) return;
      if (saved.reply && (await client.hasArrived(saved.reply).catch(() => false))) {
        await removeDraft(draftKey);
        return;
      }
      if (!isCurrent || isBusy.current || saved.text === startDraft) return;
      if (isOneLine && saved.text.includes("\n")) return;
      setDraft(saved.text);
      setText((typed) =>
        typed && typed !== saved.text ? `${saved.text}${isOneLine ? " " : "\n\n"}${typed}` : saved.text,
      );
    };
    void restore();
    return () => void (isCurrent = false);
  }, [client, draftKey, isOneLine, startDraft]);

  /** Returns whether T3 Code has the message. */
  async function send(mode: ReplyMode): Promise<boolean> {
    if (isBusy.current || !text.trim()) return false;
    isBusy.current = true;
    setIsSending(true);
    const toast = await showToast({ style: Toast.Style.Animated, title: "Sending…" });
    try {
      const saved = await loadDraft<ReplyDraft>(draftKey);
      if (saved && saved.text !== text && saved.text !== draft) {
        toast.style = Toast.Style.Failure;
        toast.title = "This thread has unsent text";
        toast.message = "Press ⌘R to see it together with this message.";
        return false;
      }
      const reply = prepareReply(threadId, text, saved?.reply);
      await saveDraft(draftKey, { text, reply });
      setDraft(text);
      try {
        if ((await client.send(reply, mode)) === "accepted") {
          await removeDraft(draftKey);
          toast.style = Toast.Style.Success;
          toast.title = "Message sent";
          // Keeps what was typed while this message was on its way.
          setText((current) => (current === text ? "" : current));
          return true;
        }
      } catch (cause) {
        const { code } = toT3Error(cause);
        // T3 Code remembers a refused command, so another try needs new IDs.
        if (code === "rejected" || code === "missing-scope") await saveDraft(draftKey, { text });
        throw cause;
      }
      toast.style = Toast.Style.Failure;
      toast.title = "Unknown if your message arrived";
      toast.message = "Your text is still here. Sending it again cannot deliver it twice.";
    } catch (cause) {
      toast.style = Toast.Style.Failure;
      toast.title = "Not sent";
      toast.message = toT3Error(cause).message;
    } finally {
      isBusy.current = false;
      setIsSending(false);
    }
    return false;
  }

  return { text, setText, draft, isSending, send };
}

export interface ReplyFormProps extends ThreadProps {
  readonly start: ReplyStart;
  readonly onSent: () => void;
}

/** For messages of several lines. Opens from the conversation and returns to it. */
export function ReplyForm({ start, onSent, ...props }: ReplyFormProps) {
  const { client, pairing } = props;
  const { phase, rows } = useSyncExternalStore(client.subscribe, client.getState);
  const row = rows.find(({ id }) => id === props.row.id) ?? props.row;
  const { text, setText, isSending, send } = useReply({ ...props, row }, false, start);
  const [error, setError] = useState<string>();

  async function submit(mode: ReplyMode) {
    if (!text.trim()) return setError("Write a message first");
    if (await send(mode)) onSent();
  }

  const isWaiting = mustWait(row);
  const modes = replyModes(row, getPreferenceValues<Preferences>().followUpBehavior);
  const notes = [
    phase !== "live" && "Not connected to T3 Code. You can send once the connection is back.",
    !client.canRespond && "This connection cannot send messages. Pair again with the command shown there.",
    isWaiting &&
      "This thread waits for your answer. A message does not answer it: the request stays open and the message waits for the turn to end.",
    !isWaiting &&
      row.isRunning &&
      `The agent is working. Your message ${modes[0] === "queue" ? "waits for the turn to end" : "joins the running turn"}.`,
  ].filter(Boolean);

  return (
    <Form
      navigationTitle="Write Message"
      isLoading={isSending || phase !== "live"}
      actions={
        <ActionPanel>
          {modes.map(
            (mode, index) =>
              mode && (
                <Action.SubmitForm
                  key={mode}
                  {...SEND[mode]}
                  shortcut={index > 0 ? SECOND_SEND_SHORTCUT : undefined}
                  onSubmit={() => submit(mode)}
                />
              ),
          )}
          <RequestActions {...props} row={row} />
          <OpenThreadActions pairing={pairing} threadId={row.id} />
        </ActionPanel>
      }
    >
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
