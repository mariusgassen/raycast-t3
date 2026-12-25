import { Action, ActionPanel, Form, Icon, showToast, Toast, useNavigation } from "@raycast/api";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { loadDraft, pullRequestDraftKey, removeDraft, saveDraft, type PullRequestDraft } from "./drafts";
import { toT3Error, visibleText, type Pairing, type PullRequestDetail, type ReviewVerdict, type T3Client } from "./t3";

type Kind = "comment" | ReviewVerdict;

const KINDS: Record<Kind, { readonly title: string; readonly done: string }> = {
  comment: { title: "Comment", done: "Comment sent" },
  approve: { title: "Approve", done: "Pull request approved" },
  "request-changes": { title: "Request Changes", done: "Changes requested" },
};

interface Props {
  readonly client: T3Client;
  readonly pairing: Pairing;
  /** What the user saw. A review counts for its newest commit. */
  readonly detail: PullRequestDetail;
  readonly kind: Kind;
  readonly onSent: () => void;
}

/** Loads the saved text first, so that it cannot replace what is being typed. */
export function PullRequestForm(props: Props) {
  const draftKey = pullRequestDraftKey(props.pairing.environmentId, props.detail.ref);
  const [saved, setSaved] = useState<{ readonly text: string }>();
  useEffect(() => {
    let isCurrent = true;
    loadDraft<PullRequestDraft>(draftKey)
      .catch(() => undefined)
      .then((draft) => isCurrent && setSaved({ text: draft?.text ?? "" }));
    return () => void (isCurrent = false);
  }, [draftKey]);
  return saved ? <WriteForm {...props} draftKey={draftKey} savedText={saved.text} /> : <Form isLoading />;
}

function WriteForm({
  client,
  detail,
  kind: initialKind,
  onSent,
  draftKey,
  savedText,
}: Props & { readonly draftKey: string; readonly savedText: string }) {
  const { phase } = useSyncExternalStore(client.subscribe, client.getState);
  const { pop } = useNavigation();
  const [kind, setKind] = useState(initialKind);
  const [text, setText] = useState(savedText);
  const [error, setError] = useState<string>();
  const [isSending, setIsSending] = useState(false);
  const isBusy = useRef(false);
  const latestText = useRef(savedText);
  const { offers, ref } = detail;
  const kinds: readonly Kind[] = [...(offers.comment ? (["comment"] as const) : []), ...offers.review];

  function change(next: string) {
    latestText.current = next;
    setText(next);
    setError(undefined);
    // Nothing else keeps the text if the window closes. A failure only means that it is not kept.
    (next ? saveDraft(draftKey, { text: next }) : removeDraft(draftKey)).catch(() => {});
  }

  async function submit() {
    if (isBusy.current) return;
    if (kind !== "approve" && !text.trim()) return setError("Write something first");
    isBusy.current = true;
    setIsSending(true);
    const toast = await showToast({ style: Toast.Style.Animated, title: "Sending…" });
    try {
      const outcome =
        kind === "comment"
          ? await client.commentOnPullRequest(detail, text)
          : await client.reviewPullRequest(detail, kind, text);
      if (outcome === "accepted") {
        toast.style = Toast.Style.Success;
        toast.title = KINDS[kind].done;
        // Keeps what was typed while this was on its way.
        if (latestText.current === text) await removeDraft(draftKey).catch(() => {});
        onSent();
        pop();
        return;
      }
      toast.style = Toast.Style.Failure;
      toast.title = "Unknown if it arrived";
      toast.message = "Your text is still here. Look at the pull request first, or it could appear twice.";
      onSent();
    } catch (cause) {
      toast.style = Toast.Style.Failure;
      toast.title = "Not sent";
      toast.message = visibleText(toT3Error(cause).message);
    } finally {
      isBusy.current = false;
      setIsSending(false);
    }
  }

  return (
    <Form
      navigationTitle={`Pull Request #${ref.number}`}
      isLoading={isSending || phase !== "live"}
      actions={
        <ActionPanel>
          <Action.SubmitForm title={KINDS[kind].title} icon={Icon.Airplane} onSubmit={submit} />
        </ActionPanel>
      }
    >
      <Form.Description title="Pull Request" text={detail.title} />
      <Form.Dropdown id="kind" title="Send As" value={kind} onChange={(next) => setKind(next as Kind)}>
        {kinds.map((entry) => (
          <Form.Dropdown.Item key={entry} value={entry} title={KINDS[entry].title} />
        ))}
      </Form.Dropdown>
      <Form.TextArea
        id="text"
        title="Text"
        placeholder={kind === "approve" ? "Optional" : "Everyone who can see the pull request can read this"}
        autoFocus
        value={text}
        error={error}
        onChange={change}
      />
      {phase !== "live" && (
        <Form.Description text="Not connected to T3 Code. You can send once the connection is back." />
      )}
    </Form>
  );
}
