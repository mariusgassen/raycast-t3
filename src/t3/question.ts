import { visibleText, type RequestStatus } from "./approval";
import { asArray, asNumber, asRecord, asString, type JsonRecord } from "./json";
import type { RequestRef } from "./threads";

export interface QuestionOption {
  readonly label: string;
  readonly description?: string;
  readonly preview?: string;
  /** What T3 expects back, exactly as it was sent. Never shown. */
  readonly value: string;
}

export interface Question {
  readonly id: string;
  readonly header?: string;
  readonly text: string;
  readonly options: readonly QuestionOption[];
  readonly isMulti: boolean;
  readonly minSelections: number;
  readonly isRequired: boolean;
  readonly isOptional: boolean;
  readonly allowsOwnAnswer: boolean;
  readonly suggestion?: string;
}

export interface QuestionRequest extends RequestRef {
  readonly status: RequestStatus;
  /** Empty when `blocked` is set. */
  readonly questions: readonly Question[];
  /** The agent does not wait inside its turn, so the question can be dismissed. */
  readonly canDismiss: boolean;
  /** Why this request cannot be answered from here. */
  readonly blocked?: string;
  /** What T3 Code recorded, once answered. */
  readonly answers?: Answers;
}

export type Answers = Readonly<Record<string, string | readonly string[]>>;

/** What the form holds for one question. `selected` are positions in `options`. */
export interface AnswerDraft {
  readonly selected: readonly number[];
  readonly isOwn: boolean;
  readonly own: string;
}

const STATUSES: readonly string[] = ["pending", "resolved", "expired", "cancelled"];
const MAX_TEXT_LENGTH = 100_000;

function decodeOption(value: unknown): QuestionOption | undefined {
  const option = asRecord(value);
  const label = asString(option?.label);
  if (!option || !label || (option.value !== undefined && typeof option.value !== "string")) return undefined;
  const description = asString(option.description);
  const preview = asString(option.preview);
  return {
    label: visibleText(label),
    value: option.value ?? label.trim(),
    ...(description && description !== label && { description: visibleText(description) }),
    ...(preview && { preview: visibleText(preview) }),
  };
}

function decodeQuestion(value: unknown): Question | undefined {
  const question = asRecord(value);
  const id = asString(question?.id);
  const text = asString(question?.question);
  if (!question || !id || !text || !Array.isArray(question.options)) return undefined;
  const options = question.options.map(decodeOption);
  // Leaving out an option this client cannot read would hide a choice.
  if (options.includes(undefined)) return undefined;
  const isMulti = question.multiSelect === true;
  const isRequired = question.required === true;
  const minSelections = asNumber(question.minSelections);
  // As in T3, text cannot stand in for a required number of choices.
  const allowsOwnAnswer =
    question.allowCustomAnswer !== false && !(isMulti && isRequired && minSelections !== undefined);
  if (options.length === 0 && !allowsOwnAnswer) return undefined;
  const header = asString(question.header);
  return {
    id,
    text: visibleText(text),
    options: options.filter((option) => option !== undefined),
    isMulti,
    isRequired,
    isOptional: question.required === false,
    minSelections: minSelections ?? 1,
    allowsOwnAnswer,
    ...(header && header.trim() !== text.trim() && { header: visibleText(header) }),
    ...(allowsOwnAnswer && typeof question.initialAnswer === "string" && { suggestion: question.initialAnswer }),
  };
}

function decodeAnswers(value: unknown): Answers | undefined {
  const answers = asRecord(value);
  if (!answers) return undefined;
  return Object.fromEntries(
    Object.entries(answers).flatMap(([id, answer]) =>
      typeof answer === "string" || (Array.isArray(answer) && answer.every((entry) => typeof entry === "string"))
        ? [[id, answer]]
        : [],
    ),
  );
}

const lengthOf = ({ text, header = "", options }: Question) =>
  options.reduce(
    (length, { label, description = "", preview = "" }) => length + label.length + description.length + preview.length,
    text.length + header.length,
  );

/** Reads one question request from a thread's bounded snapshot. */
export function decodeQuestionRequest(ref: RequestRef, snapshot: unknown): QuestionRequest {
  const projection = asRecord(asRecord(snapshot)?.projection);
  const request = asArray(projection?.runtimeRequests)
    .map(asRecord)
    .find((candidate) => candidate?.id === ref.requestId);
  const item: JsonRecord | undefined = [
    ...asArray(projection?.turnItems),
    ...asArray(projection?.visibleTurnItems).map((row) => asRecord(row)?.item),
  ]
    .map(asRecord)
    .findLast((candidate) => candidate?.type === "user_input_request" && candidate.requestId === ref.requestId);

  const status = asString(request?.status);
  const capability = asRecord(request?.responseCapability)?.type;
  const decoded = asArray(item?.questions).map(decodeQuestion);
  const questions = decoded.filter((question) => question !== undefined);
  const answers = decodeAnswers(request?.answers);

  let blocked: string | undefined;
  if (capability !== "live" && capability !== "message") {
    blocked = "The provider process for this request is no longer available. Interrupt or restart the run to continue.";
  } else if (
    questions.length === 0 ||
    questions.length !== decoded.length ||
    new Set(questions.map(({ id }) => id)).size !== questions.length
  ) {
    blocked = "T3 Code did not send these questions in a form this extension can read.";
  } else if (questions.reduce((length, question) => length + lengthOf(question), 0) > MAX_TEXT_LENGTH) {
    blocked = "These questions are too long to show in full.";
  }

  return {
    ...ref,
    status: status && STATUSES.includes(status) ? (status as RequestStatus) : "missing",
    questions: blocked ? [] : questions,
    canDismiss: capability === "message",
    ...(blocked && { blocked }),
    ...(answers && { answers }),
  };
}

export const emptyDraft = ({ options, suggestion }: Question): AnswerDraft => ({
  selected: [],
  isOwn: suggestion !== undefined || options.length === 0,
  own: suggestion ?? "",
});

type Resolved = { readonly answer: string | readonly string[] } | { readonly error: string } | undefined;

/** The answer to one question by T3's rules. Undefined leaves an optional question out. */
function resolveAnswer(question: Question, { selected, isOwn, own }: AnswerDraft): Resolved {
  if (isOwn && question.allowsOwnAnswer) {
    if (question.suggestion !== undefined ? own : own.trim()) {
      return { answer: question.suggestion !== undefined ? own : own.trim() };
    }
    if (question.options.length > 0) return { error: "Write an answer or choose an option" };
    return question.isOptional ? { answer: "" } : { error: "Write an answer" };
  }
  const values = [...new Set(selected.flatMap((index) => question.options[index]?.value ?? []))];
  if (!question.isMulti) {
    const [answer] = values;
    if (answer !== undefined) return { answer };
    return question.isOptional ? undefined : { error: "Choose an answer" };
  }
  // Choosing nothing answers "none of these", unless T3 asks for a choice.
  if (values.length === 0 && !question.isRequired) return { answer: [] };
  return values.length >= question.minSelections
    ? { answer: values }
    : { error: `Choose at least ${question.minSelections}` };
}

/** The answers to send, or what is missing, by question ID. */
export function buildAnswers(
  questions: readonly Question[],
  drafts: ReadonlyMap<string, AnswerDraft>,
): { readonly answers: Answers } | { readonly errors: ReadonlyMap<string, string> } {
  const resolved = questions.map((question) => ({
    id: question.id,
    result: resolveAnswer(question, drafts.get(question.id) ?? emptyDraft(question)),
  }));
  const errors = new Map(
    resolved.flatMap(({ id, result }) => (result && "error" in result ? [[id, result.error] as const] : [])),
  );
  if (errors.size > 0) return { errors };
  return {
    answers: Object.fromEntries(
      resolved.flatMap(({ id, result }) => (result && "answer" in result ? [[id, result.answer] as const] : [])),
    ),
  };
}

export function sameAnswers(a: Answers | undefined, b: Answers): boolean {
  const sorted = (answers: Answers) => JSON.stringify(Object.entries(answers).sort(([x], [y]) => (x < y ? -1 : 1)));
  return a !== undefined && sorted(a) === sorted(b);
}
