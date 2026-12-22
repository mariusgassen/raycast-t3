import { LocalStorage } from "@raycast/api";
import type { AnswerDraft, Reply } from "./t3";

/** Text that was not confirmed as sent. `reply` is set once it may have left this Mac. */
export interface ReplyDraft {
  readonly text: string;
  readonly reply?: Reply;
}

export type QuestionDraft = readonly (readonly [questionId: string, draft: AnswerDraft])[];

const prefix = (environmentId: string) => `draft:${environmentId}:`;
export const replyDraftKey = (environmentId: string, threadId: string) => `${prefix(environmentId)}reply:${threadId}`;
export const questionDraftKey = (environmentId: string, requestId: string) =>
  `${prefix(environmentId)}question:${requestId}`;

export async function loadDraft<T extends ReplyDraft | QuestionDraft>(key: string): Promise<T | undefined> {
  const stored = await LocalStorage.getItem<string>(key);
  try {
    return stored ? (JSON.parse(stored) as T) : undefined;
  } catch {
    return undefined;
  }
}

export const saveDraft = (key: string, draft: ReplyDraft | QuestionDraft) =>
  LocalStorage.setItem(key, JSON.stringify(draft));

export const removeDraft = (key: string) => LocalStorage.removeItem(key);

/** Deletes what was typed for a server that is no longer connected. */
export async function removeDrafts(environmentId: string) {
  for (const key of Object.keys(await LocalStorage.allItems())) {
    if (key.startsWith(prefix(environmentId))) await LocalStorage.removeItem(key);
  }
}
