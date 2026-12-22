import { Action, ActionPanel, Alert, confirmAlert, Detail, Form, Icon, Keyboard, showToast, Toast } from "@raycast/api";
import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  loadDraft,
  questionDraftKey,
  removeDraft,
  replyDraftKey,
  saveDraft,
  type QuestionDraft,
  type ReplyDraft,
} from "./drafts";
import { ConversationView } from "./conversation";
import { codeBlock, plain } from "./markdown";
import {
  buildAnswers,
  emptyDraft,
  sameAnswers,
  toT3Error,
  type AnswerDraft,
  type AnswerOutcome,
  type Answers,
  type Question,
  type QuestionRequest,
  type RequestRef,
} from "./t3";
import { OpenThreadActions } from "./t3-app";
import { shortTitle } from "./text";
import { ConversationAction, type ThreadProps } from "./thread-actions";

const OWN = "own";
const NONE = "none";

const CLOSED: Record<string, { title: string; text: string }> = {
  resolved: { title: "This question was already answered", text: "Nothing more to do here." },
  expired: { title: "This question has expired", text: "The agent no longer waits for an answer." },
  cancelled: { title: "This question was closed", text: "The agent no longer waits for an answer." },
  missing: { title: "This question is gone", text: "T3 Code no longer lists it." },
};

interface Props extends ThreadProps {
  readonly question: RequestRef;
}

export function QuestionForm({ question: ref, ...props }: Props) {
  const { client, row, pairing } = props;
  const { threadId, requestId } = ref;
  const { phase, rows } = useSyncExternalStore(client.subscribe, client.getState);
  const [request, setRequest] = useState<QuestionRequest>();
  const [loadError, setLoadError] = useState<string>();
  const [drafts, setDrafts] = useState<ReadonlyMap<string, AnswerDraft>>(new Map());
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(new Map());
  const [isSending, setIsSending] = useState(false);
  const [result, setResult] = useState<"answered" | "dismissed">();
  const [isKept, setIsKept] = useState(false);
  const isBusy = useRef(false);
  const sent = useRef<Answers>(undefined);
  const draftKey = questionDraftKey(pairing.environmentId, requestId);
  const replyKey = replyDraftKey(pairing.environmentId, row.id);

  const load = useCallback(async () => {
    try {
      const next = await client.loadQuestions(ref);
      // After a lost reply this shows that the answer did arrive.
      if (sent.current && sameAnswers(next.answers, sent.current)) {
        setResult("answered");
        await removeDraft(draftKey);
      }
      setRequest(next);
      setLoadError(undefined);
    } catch (error) {
      setLoadError(toT3Error(error).message);
    }
    // `ref` is a new object on every update of the list, but names the same request.
  }, [client, threadId, requestId, draftKey]);

  // Also reads the question again when it leaves the list, because it was answered elsewhere or expired.
  const isListed = rows.some((candidate) => candidate.question?.requestId === requestId);
  useEffect(() => void load(), [load, isListed]);

  useEffect(() => {
    void loadDraft<QuestionDraft>(draftKey).then(
      (stored) => stored && setDrafts((typed) => new Map([...stored, ...typed])),
    );
  }, [draftKey]);

  const isClosed = request !== undefined && request.status !== "pending" && !isSending && !result;
  useEffect(() => {
    if (!isClosed) return;
    const texts = request.questions.flatMap((question) => {
      const { isOwn, own } = drafts.get(question.id) ?? emptyDraft(question);
      return isOwn && own.trim() && own !== question.suggestion ? [own.trim()] : [];
    });
    const keep = async () => {
      if (texts.length > 0) {
        const { text = "" } = (await loadDraft<ReplyDraft>(replyKey)) ?? {};
        await saveDraft(replyKey, { text: [text.trimEnd(), ...texts].filter(Boolean).join("\n\n") });
        setIsKept(true);
      }
      await removeDraft(draftKey);
    };
    void keep();
    // Runs once, when the question closes. Nothing can be typed after that.
  }, [isClosed]);

  function change(question: Question, next: Partial<AnswerDraft>) {
    setDrafts((current) =>
      new Map(current).set(question.id, { ...(current.get(question.id) ?? emptyDraft(question)), ...next }),
    );
    setErrors((current) => new Map([...current].filter(([id]) => id !== question.id)));
  }

  /** Runs one command for this request and says what became of it. */
  async function run(kind: "answered" | "dismissed", send: () => Promise<AnswerOutcome>) {
    if (isBusy.current) return;
    isBusy.current = true;
    setIsSending(true);
    const toast = await showToast({
      style: Toast.Style.Animated,
      title: kind === "answered" ? "Sending your answer…" : "Dismissing…",
    });
    try {
      const outcome = await send();
      if (outcome.kind === "recorded") {
        toast.style = Toast.Style.Success;
        toast.title = kind === "answered" ? "Answer recorded" : "Question dismissed";
        setResult(kind);
        await removeDraft(draftKey);
        return;
      }
      toast.style = Toast.Style.Failure;
      if (outcome.request) setRequest(outcome.request);
      if (outcome.kind === "closed") toast.title = CLOSED[outcome.request.status]?.title ?? "This question is closed";
      else {
        const isOpen = outcome.request?.status === "pending";
        toast.title = isOpen ? "Your answer did not arrive" : "Unknown if your answer arrived";
        toast.message = "The connection was lost. Nothing is sent again by itself.";
      }
    } catch (error) {
      toast.style = Toast.Style.Failure;
      toast.title = "Not sent";
      toast.message = toT3Error(error).message;
      await load();
    } finally {
      isBusy.current = false;
      setIsSending(false);
    }
  }

  async function submit(shown: QuestionRequest) {
    const built = buildAnswers(shown.questions, drafts);
    if ("errors" in built) return setErrors(built.errors);
    await saveDraft(draftKey, [...drafts]);
    sent.current = built.answers;
    await run("answered", () => client.answer(shown, built.answers));
  }

  async function dismiss(shown: QuestionRequest) {
    const isConfirmed = await confirmAlert({
      title: "Dismiss without answering?",
      message: "The agent gets no answer to these questions.",
      primaryAction: { title: "Dismiss", style: Alert.ActionStyle.Destructive },
    });
    if (isConfirmed) await run("dismissed", () => client.dismiss(shown));
  }

  if (result === "answered") return <ConversationView {...props} threadId={threadId} />;

  const openActions = <OpenThreadActions pairing={pairing} threadId={row.id} />;
  const refresh = <Action title="Refresh" icon={Icon.ArrowClockwise} onAction={load} />;

  if (!request || isClosed || result || request.blocked) {
    const closed = request && CLOSED[request.status];
    const canDismiss = request?.status === "pending" && !result && request.canDismiss;
    return (
      <Detail
        navigationTitle={shortTitle(row.title)}
        isLoading={!request && !loadError}
        markdown={[
          result
            ? "# Question dismissed"
            : closed
              ? `# ${closed.title}\n\n${closed.text}`
              : request?.blocked
                ? `# Cannot be answered here\n\n${request.blocked}`
                : loadError && `# Could not load this question\n\n${plain(loadError)}`,
          isKept && "**What you wrote is kept.** Press ⌘R to send it as a message.",
        ]
          .filter(Boolean)
          .join("\n\n")}
        actions={
          <ActionPanel>
            {isKept && <ConversationAction {...props} />}
            {openActions}
            {!isKept && <ConversationAction {...props} />}
            {canDismiss && request && <DismissAction onAction={() => dismiss(request)} />}
            {!result && refresh}
          </ActionPanel>
        }
      />
    );
  }

  const hasPreviews = request.questions.some(({ options }) => options.some(({ preview }) => preview));
  const notes = [
    threadId !== row.id && `Asked by the subagent “${ref.threadTitle}”.`,
    phase !== "live" && "Not connected to T3 Code. You can answer once the connection is back.",
    !client.canRespond && "This connection cannot answer questions. Pair again with the command shown there.",
    loadError,
  ].filter(Boolean);

  return (
    <Form
      navigationTitle={shortTitle(row.title)}
      isLoading={isSending || phase !== "live"}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title={request.questions.length > 1 ? "Submit Answers" : "Submit Answer"}
            icon={Icon.Airplane}
            onSubmit={() => submit(request)}
          />
          {hasPreviews && (
            <Action.Push
              title="Show Previews"
              icon={Icon.Eye}
              shortcut={Keyboard.Shortcut.Common.ToggleQuickLook}
              target={<Previews questions={request.questions} />}
            />
          )}
          {openActions}
          <ConversationAction {...props} />
          {request.canDismiss && <DismissAction onAction={() => dismiss(request)} />}
          {refresh}
        </ActionPanel>
      }
    >
      {notes.length > 0 && <Form.Description text={notes.join("\n\n")} />}
      {request.questions.map((question, index) => (
        <Fragment key={question.id}>
          {index > 0 && <Form.Separator />}
          <QuestionFields
            question={question}
            name={String(index)}
            draft={drafts.get(question.id) ?? emptyDraft(question)}
            error={errors.get(question.id)}
            onChange={(next) => change(question, next)}
          />
        </Fragment>
      ))}
    </Form>
  );
}

function DismissAction({ onAction }: { onAction: () => void }) {
  return (
    <Action
      title="Dismiss Without Answering"
      icon={Icon.XMarkCircle}
      style={Action.Style.Destructive}
      onAction={onAction}
    />
  );
}

interface FieldsProps {
  readonly question: Question;
  readonly name: string;
  readonly draft: AnswerDraft;
  readonly error: string | undefined;
  readonly onChange: (next: Partial<AnswerDraft>) => void;
}

function QuestionFields({ question, name, draft, error, onChange }: FieldsProps) {
  const { options, isMulti, isOptional, isRequired, minSelections, allowsOwnAnswer } = question;
  const { selected, isOwn, own } = draft;
  const hasOptions = options.length > 0;
  const described = options.filter(({ description }) => description);
  const hint = isMulti
    ? minSelections > 1
      ? `Select at least ${minSelections}.`
      : `Select all that apply.${isRequired ? "" : " Leave all empty for none."}`
    : "";

  const toggle = (index: number, isChecked: boolean) =>
    onChange({
      isOwn: false,
      selected: isChecked ? [...selected, index].sort((a, b) => a - b) : selected.filter((other) => other !== index),
    });
  // Raycast also reports the values this form sets itself, which must not count as a choice.
  const choose = (value: string) => {
    if (value === OWN) return !isOwn && onChange({ isOwn: true, selected: [] });
    const next = value === NONE ? [] : [Number(value)];
    if (isOwn || next[0] !== selected[0]) onChange({ isOwn: false, selected: next });
  };

  return (
    <>
      <Form.Description
        title={question.header ?? "Question"}
        text={[
          question.text,
          described.map(({ label, description }) => `• ${label}: ${description}`).join("\n"),
          [hint, isOptional && "Optional."].filter(Boolean).join(" "),
        ]
          .filter(Boolean)
          .join("\n\n")}
      />
      {hasOptions && !isMulti && (
        <Form.Dropdown
          id={`${name}-choice`}
          title="Answer"
          error={isOwn ? undefined : error}
          value={isOwn ? OWN : String(selected[0] ?? NONE)}
          onChange={choose}
        >
          <Form.Dropdown.Item value={NONE} title={isOptional ? "No answer" : "Choose an answer"} />
          {options.map(({ label }, index) => (
            <Form.Dropdown.Item key={index} value={String(index)} title={label} />
          ))}
          {allowsOwnAnswer && <Form.Dropdown.Item value={OWN} title="Write my own answer" icon={Icon.Pencil} />}
        </Form.Dropdown>
      )}
      {isMulti &&
        options.map(({ label }, index) => (
          <Form.Checkbox
            key={index}
            id={`${name}-option-${index}`}
            title={index === 0 ? "Answer" : undefined}
            label={label}
            error={index === 0 && !isOwn ? error : undefined}
            value={!isOwn && selected.includes(index)}
            onChange={(isChecked) => {
              if (isChecked !== (!isOwn && selected.includes(index))) toggle(index, isChecked);
            }}
          />
        ))}
      {isMulti && hasOptions && allowsOwnAnswer && (
        <Form.Checkbox
          id={`${name}-own`}
          label="Write my own answer"
          value={isOwn}
          onChange={(isChecked) => {
            if (isChecked !== isOwn) onChange({ isOwn: isChecked, selected: [] });
          }}
        />
      )}
      {isOwn && allowsOwnAnswer && (
        <Form.TextArea
          id={`${name}-text`}
          title={hasOptions ? "Own Answer" : "Answer"}
          placeholder="Type your answer"
          error={error}
          value={own}
          onChange={(next) => next !== own && onChange({ own: next })}
        />
      )}
    </>
  );
}

function Previews({ questions }: { questions: readonly Question[] }) {
  return (
    <Detail
      navigationTitle="Previews"
      markdown={questions
        .flatMap(({ text, options }) => {
          const previews = options.flatMap(({ label, preview }) =>
            preview ? [`**${plain(label)}**\n\n${codeBlock(preview)}`] : [],
          );
          return previews.length > 0 ? [`## ${plain(text.replace(/\s+/g, " "))}`, ...previews] : [];
        })
        .join("\n\n")}
    />
  );
}
