import { LocalStorage } from "@raycast/api";
import type { AnswerDraft, Launch, LaunchChoices, ModelSelection, PullRequestRef, Reply } from "./t3";

/** Text that was not confirmed as sent. `reply` is set once it may have left this Mac. */
export interface ReplyDraft {
  readonly text: string;
  readonly reply?: Reply;
}

/** A new thread that was not started yet. `launch` is set once it may have left this Mac. */
export interface LaunchDraft {
  readonly text: string;
  readonly projectId?: string | undefined;
  readonly choices: LaunchChoices;
  readonly launch?: Launch | undefined;
}

/** A comment or review that was not sent. */
export interface PullRequestDraft {
  readonly text: string;
}

/** What the last new thread used. */
export interface LastLaunch {
  readonly projectId: string;
  readonly selection: ModelSelection;
}

type Stored = ReplyDraft | QuestionDraft | LaunchDraft | LastLaunch | PullRequestDraft;

export type QuestionDraft = readonly (readonly [questionId: string, draft: AnswerDraft])[];

const prefix = (environmentId: string) => `draft:${environmentId}:`;
export const replyDraftKey = (environmentId: string, threadId: string) => `${prefix(environmentId)}reply:${threadId}`;
export const questionDraftKey = (environmentId: string, requestId: string) =>
  `${prefix(environmentId)}question:${requestId}`;

export const pullRequestDraftKey = (environmentId: string, { host, repository, number }: PullRequestRef) =>
  `${prefix(environmentId)}pull-request:${host ?? ""}/${repository}#${number}`;
export const launchDraftKey = (environmentId: string) => `${prefix(environmentId)}new-thread`;
/** Kept with the drafts, so that it goes when the server is disconnected. */
export const lastLaunchKey = (environmentId: string) => `${prefix(environmentId)}last-launch`;

export async function loadDraft<T extends Stored>(key: string): Promise<T | undefined> {
  const stored = await LocalStorage.getItem<string>(key);
  try {
    return stored ? (JSON.parse(stored) as T) : undefined;
  } catch {
    return undefined;
  }
}

export const saveDraft = (key: string, draft: Stored) => LocalStorage.setItem(key, JSON.stringify(draft));

export const removeDraft = (key: string) => LocalStorage.removeItem(key);

/** Deletes what was typed for a server that is no longer connected. */
export async function removeDrafts(environmentId: string) {
  for (const key of Object.keys(await LocalStorage.allItems())) {
    if (key.startsWith(prefix(environmentId))) await LocalStorage.removeItem(key);
  }
}
