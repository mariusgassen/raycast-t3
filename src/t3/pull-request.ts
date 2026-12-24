import { visibleText } from "./approval";
import { asArray, asNumber, asRecord, asString, asTime } from "./json";

export type PullRequestState = "open" | "draft" | "closed" | "merged";

export interface PullRequest {
  readonly number: number;
  /** Absent until T3 has asked the host about it. */
  readonly state?: PullRequestState;
  readonly title?: string;
  readonly checks?: "passing" | "failing" | "pending";
}

const STATES = ["open", "closed", "merged"] as const;
const CHECKS = ["passing", "failing", "pending"] as const;

const isOpen = ({ state }: PullRequest) => state === undefined || state === "open" || state === "draft";

function decodePullRequest(value: unknown): PullRequest | undefined {
  const link = asRecord(value);
  const number = asNumber(link?.number);
  // T3 keeps a link that the user removed, so that it does not come back.
  if (number === undefined || link?.source === "stack-dismissed") return undefined;
  const snapshot = asRecord(link?.snapshot);
  const state = STATES.find((known) => known === snapshot?.state);
  const title = asString(snapshot?.title);
  const checks = CHECKS.find((known) => known === snapshot?.checksState);
  return {
    number,
    ...(state && { state: state === "open" && snapshot?.isDraft === true ? "draft" : state }),
    ...(title && { title: visibleText(title) }),
    ...(checks && { checks }),
  };
}

/** A thread's pull requests, open ones first, then the last linked. */
export function decodePullRequests(thread: Record<string, unknown>): readonly PullRequest[] {
  const linkedAt = (value: unknown) => asTime(asRecord(value)?.linkedAt) ?? 0;
  const linked = [...asArray(thread.pullRequests)]
    .sort((a, b) => linkedAt(b) - linkedAt(a))
    .flatMap((value) => decodePullRequest(value) ?? []);
  // Older servers name one link. An empty list from newer ones means that it was removed.
  const single = Array.isArray(thread.pullRequests) ? undefined : decodePullRequest(thread.linkedPullRequest);
  const all = single ? [single] : linked;
  return [...all.filter(isOpen), ...all.filter((pullRequest) => !isOpen(pullRequest))];
}

/** T3's rule for one badge that stands for several pull requests. */
export function combinedState(pullRequests: readonly PullRequest[]): PullRequestState | undefined {
  if (pullRequests.every(({ state }) => state === undefined)) return undefined;
  if (pullRequests.every(({ state }) => state === "draft")) return "draft";
  if (pullRequests.some(isOpen)) return "open";
  return pullRequests.every(({ state }) => state === "merged") ? "merged" : "closed";
}

/** A model's name from its ID, as T3 writes it, without the maker's name. IDs it does not know stay as they are. */
export function modelName(id: string): string {
  const name = id.slice(id.lastIndexOf("/") + 1);
  if (/^gpt-\d/i.test(name)) {
    return name.replace(/^gpt/i, "GPT").replace(/-([a-z])/g, (_, letter: string) => `-${letter.toUpperCase()}`);
  }
  if (!/^(claude-(opus|sonnet|haiku|fable)|gemini|grok|composer)-\d/i.test(name)) return visibleText(name);
  return visibleText(name)
    .replace(/^(claude-[a-z]+-\d+)-(\d{1,2})(?=-|\[|$)/i, "$1.$2")
    .replace(/^claude-/i, "")
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}
