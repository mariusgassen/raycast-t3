import { visibleText } from "./approval";
import { asArray, asNumber, asRecord, asString, asTime, type JsonRecord } from "./json";
import { webAddress, type PullRequestRef, type PullRequestState } from "./pull-request";

const MERGE_METHODS = ["squash", "merge", "rebase", "fast-forward"] as const;
const UPDATE_METHODS = ["merge", "rebase"] as const;
const VERDICTS = ["approve", "request-changes"] as const;
const REVIEW_DECISIONS = ["approved", "changes-requested", "review-required"] as const;
/** In the order the user should see them. */
const CHECK_STATUSES = [
  "failure",
  "cancelled",
  "action-required",
  "pending",
  "success",
  "neutral",
  "skipped",
  "unknown",
] as const;

export type MergeMethod = (typeof MERGE_METHODS)[number];
export type UpdateMethod = (typeof UPDATE_METHODS)[number];
export type ReviewVerdict = (typeof VERDICTS)[number];
export type CheckStatus = (typeof CHECK_STATUSES)[number];

export interface PullRequestCheck {
  readonly name: string;
  readonly status: CheckStatus;
  readonly isRequired: boolean;
  readonly url?: string;
}

export type Stack = "none" | "member" | "unknown";

/** What the host and the user's rights allow right now. T3 Code checks each of them again. */
export interface PullRequestOffers {
  readonly merge: readonly MergeMethod[];
  readonly enableAutoMerge: readonly MergeMethod[];
  readonly disableAutoMerge: boolean;
  readonly update: readonly UpdateMethod[];
  readonly ready: boolean;
  readonly draft: boolean;
  readonly close: boolean;
  readonly reopen: boolean;
  readonly comment: boolean;
  readonly review: readonly ReviewVerdict[];
}

export interface PullRequestDetail {
  readonly ref: PullRequestRef;
  readonly title: string;
  readonly body: string;
  readonly url?: string;
  readonly author?: string;
  readonly state: PullRequestState;
  readonly headBranch: string;
  readonly baseBranch: string;
  /** The newest commit the user was shown. */
  readonly headSha?: string;
  readonly additions: number;
  readonly deletions: number;
  readonly changedFiles: number;
  /** Those that need attention first. */
  readonly checks: readonly PullRequestCheck[];
  readonly reviewDecision?: (typeof REVIEW_DECISIONS)[number];
  readonly hasConflicts: boolean;
  /** Commits on the base branch that are missing here. 0 if the host only says that some are. */
  readonly behindBy?: number;
  readonly isAutoMerging: boolean;
  readonly isQueued: boolean;
  /** A stack merges as a whole, which this extension does not do. `unknown` if T3 could not tell. */
  readonly stack: Stack;
  readonly offers: PullRequestOffers;
}

export interface PullRequestComment {
  readonly id: string;
  readonly author: string;
  readonly text: string;
  readonly sentAt?: number;
  readonly verdict?: "approved" | "changes-requested" | "dismissed";
  /** The file and line of a comment on the code. */
  readonly place?: string;
}

export interface PullRequestComments {
  /** Newest first. */
  readonly comments: readonly PullRequestComment[];
  readonly isCut: boolean;
}

export type PullRequestChange =
  | { readonly action: "merge" | "enable-auto-merge"; readonly mergeMethod: MergeMethod }
  | { readonly action: "update-branch"; readonly updateMethod: UpdateMethod }
  | { readonly action: "disable-auto-merge" | "ready" | "draft" | "close" | "reopen" };

const known = <T extends string>(all: readonly T[], value: unknown): T | undefined =>
  all.find((entry) => entry === value);

function decodeCheck(value: unknown): PullRequestCheck | undefined {
  const check = asRecord(value);
  const name = asString(check?.name);
  // A placeholder stands for checks that T3 could not read.
  if (!name || check?.placeholder === true) return undefined;
  const url = webAddress(check?.url);
  return {
    name: visibleText(name),
    status: known(CHECK_STATUSES, check?.status) ?? "unknown",
    isRequired: check?.required === true,
    ...(url && { url }),
  };
}

/** Whether this host has stacks, so that T3 has to be asked about this pull request. */
export const mayBeInStack = (value: unknown): boolean => {
  const capabilities = asRecord(asRecord(value)?.capabilities);
  return capabilities?.stacks === true && capabilities.stackActions === true;
};

/** T3's rules for what its web app offers. */
function offersOf(detail: JsonRecord, state: PullRequestState | undefined, stack: Stack): PullRequestOffers {
  const capabilities = asRecord(detail.capabilities);
  const permissions = asRecord(detail.viewerPermissions);
  const both = (field: string, a = capabilities, b = permissions) => {
    const allowed = asArray(b?.[field]);
    return asArray(a?.[field]).filter((entry) => allowed.includes(entry));
  };
  const actions = both("actions");
  const can = (action: string) => actions.includes(action);
  const verdicts = both("verdicts", asRecord(capabilities?.review));
  const allowedByRepository = asRecord(detail.mergeCapabilities);
  const offered = asArray(capabilities?.mergeMethods);
  const methods = MERGE_METHODS.filter((method) => offered.includes(method) && allowedByRepository?.[method] === true);
  const isOpen = state === "open" || state === "draft";
  const isAutoMerging = detail.autoMergeEnabled === true;
  // Without the newest commit's ID, T3 could not refuse commits the user has not seen.
  const isMergeable =
    state === "open" && stack === "none" && detail.mergeability !== "conflicting" && !!asString(detail.headSha);
  const isBehind = isOpen && detail.baseComparison === "behind" && detail.mergeability === "mergeable";
  return {
    merge: isMergeable && !asRecord(detail.mergeQueue) && can("merge") ? methods : [],
    enableAutoMerge:
      isMergeable && detail.autoMergeEnabled === false && !asRecord(detail.mergeQueue) && can("enable-auto-merge")
        ? methods
        : [],
    disableAutoMerge: isOpen && isAutoMerging && stack === "none" && can("disable-auto-merge"),
    update:
      isBehind && can("update-branch") ? UPDATE_METHODS.filter((method) => both("updateMethods").includes(method)) : [],
    ready: state === "draft" && can("ready"),
    draft: state === "open" && can("draft"),
    close: isOpen && can("close"),
    reopen: state === "closed" && can("reopen"),
    comment: capabilities?.comment === true && permissions?.comment === true,
    review: isOpen ? VERDICTS.filter((verdict) => verdicts.includes(verdict)) : [],
  };
}

export function decodePullRequestDetail(
  ref: PullRequestRef,
  value: unknown,
  stack: Stack,
): PullRequestDetail | undefined {
  const detail = asRecord(value);
  const title = asString(detail?.title);
  const stated = known(["open", "closed", "merged"] as const, detail?.state);
  if (!detail || !title || !stated || detail.number !== ref.number) return undefined;
  const state = stated === "open" && detail.isDraft === true ? "draft" : stated;
  const [url, author, headSha] = [
    webAddress(detail.url),
    asString(asRecord(detail.author)?.login),
    asString(detail.headSha),
  ];
  const reviewDecision = known(REVIEW_DECISIONS, detail.reviewDecision);
  return {
    ref,
    title: visibleText(title),
    body: asString(detail.body) ?? "",
    ...(url && { url }),
    ...(author && { author: visibleText(author) }),
    state,
    headBranch: visibleText(asString(detail.headBranch) ?? ""),
    baseBranch: visibleText(asString(detail.baseBranch) ?? ""),
    ...(headSha && { headSha }),
    additions: asNumber(detail.additions) ?? 0,
    deletions: asNumber(detail.deletions) ?? 0,
    changedFiles: asNumber(detail.changedFiles) ?? 0,
    checks: asArray(detail.checks)
      .flatMap((check) => decodeCheck(check) ?? [])
      .sort((a, b) => CHECK_STATUSES.indexOf(a.status) - CHECK_STATUSES.indexOf(b.status)),
    ...(reviewDecision && { reviewDecision }),
    hasConflicts: detail.mergeability === "conflicting",
    ...(detail.baseComparison === "behind" && { behindBy: asNumber(detail.behindBy) ?? 0 }),
    isAutoMerging: detail.autoMergeEnabled === true,
    isQueued: asRecord(detail.mergeQueue) !== undefined,
    stack,
    offers: offersOf(detail, state, stack),
  };
}

function decodeComment(value: unknown, place?: string): PullRequestComment | undefined {
  const comment = asRecord(value);
  const id = asString(comment?.id);
  if (!id) return undefined;
  const reviewState = asString(comment?.reviewState)?.toLowerCase().replaceAll("_", "-");
  const verdict = known(["approved", "changes-requested", "dismissed"] as const, reviewState);
  const text = asString(comment?.body) ?? "";
  // A review that only holds comments on the code has no text of its own.
  if (!text.trim() && !verdict) return undefined;
  const sentAt = asTime(comment?.createdAt);
  return {
    id,
    author: visibleText(asString(asRecord(comment?.author)?.login) ?? "Unknown"),
    text,
    ...(sentAt !== undefined && { sentAt }),
    ...(verdict && { verdict }),
    ...(place && { place }),
  };
}

/** The conversation and what is still open on the code. */
export function decodePullRequestComments(value: unknown): PullRequestComments {
  const activity = asRecord(value);
  const threads = [...asArray(activity?.reviewThreads), ...asArray(activity?.overviewThreads)].map(asRecord);
  // Comments on the code are listed with their threads, which know whether they are resolved.
  const general = asArray(activity?.comments).filter((comment) => asRecord(comment)?.kind !== "review-comment");
  const onCode = threads
    .filter((thread) => thread?.isResolved !== true)
    .flatMap((thread) => {
      const path = asString(thread?.path);
      const line = asNumber(thread?.line);
      const place = path && visibleText(line === undefined ? path : `${path}:${line}`);
      return asArray(thread?.comments).flatMap((comment) => decodeComment(comment, place) ?? []);
    });
  return {
    comments: [...general.flatMap((comment) => decodeComment(comment) ?? []), ...onCode].sort(
      (a, b) => (b.sentAt ?? 0) - (a.sentAt ?? 0),
    ),
    isCut: activity?.commentsTruncated === true || activity?.reviewThreadsTruncated === true,
  };
}
