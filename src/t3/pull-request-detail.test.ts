import { describe, expect, it } from "vitest";
import { decodePullRequestComments, decodePullRequestDetail } from "./pull-request-detail";

const REF = { projectId: "p", host: "github.com", repository: "o/r", number: 7 };
const ALL = ["merge", "ready", "draft", "close", "reopen", "update-branch", "enable-auto-merge", "disable-auto-merge"];
const VALUE = {
  number: 7,
  title: "Title",
  body: "Body",
  url: "https://github.com/o/r/pull/7",
  author: { login: "someone" },
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  headBranch: "feat/x",
  baseBranch: "main",
  headSha: "abc",
  additions: 3,
  deletions: 1,
  changedFiles: 2,
  checks: [],
  autoMergeEnabled: false,
  capabilities: {
    comment: true,
    actions: ALL,
    mergeMethods: ["merge", "squash", "rebase", "new-method"],
    updateMethods: ["merge", "rebase"],
    review: { verdicts: ["comment", "approve", "request-changes"] },
  },
  viewerPermissions: {
    comment: true,
    actions: ALL,
    updateMethods: ["merge"],
    verdicts: ["comment", "approve", "request-changes"],
  },
  mergeCapabilities: { merge: false, squash: true, rebase: true },
};
const decode = (fields: object = {}, stack: "none" | "member" | "unknown" = "none") =>
  decodePullRequestDetail(REF, { ...VALUE, ...fields }, stack);
const offers = (...args: Parameters<typeof decode>) => decode(...args)?.offers;

describe("decodePullRequestDetail", () => {
  it("offers what the host, the repository and the user's rights allow", () => {
    expect(offers()).toEqual({
      merge: ["squash", "rebase"],
      enableAutoMerge: ["squash", "rebase"],
      disableAutoMerge: false,
      update: [],
      ready: false,
      draft: true,
      close: true,
      reopen: false,
      comment: true,
      review: ["approve", "request-changes"],
    });
    const viewerPermissions = { comment: false, actions: ["close"], verdicts: ["comment"] };
    expect(offers({ viewerPermissions })).toMatchObject({
      merge: [],
      enableAutoMerge: [],
      draft: false,
      close: true,
      comment: false,
      review: [],
    });
  });

  it.each([
    ["a conflict", { mergeability: "conflicting" }, "none"],
    ["a draft", { isDraft: true }, "none"],
    ["a closed one", { state: "closed" }, "none"],
    ["a merged one", { state: "merged" }, "none"],
    ["a merge queue", { mergeQueue: { state: "queued", position: 1 } }, "none"],
    ["an unknown newest commit", { headSha: undefined }, "none"],
    ["a stack", {}, "member"],
    ["a stack that could not be read", {}, "unknown"],
  ] as const)("offers no merge with %s", (_, fields, stack) => {
    expect(offers(fields, stack)).toMatchObject({ merge: [], enableAutoMerge: [] });
  });

  it("offers the way back", () => {
    expect(offers({ isDraft: true })).toMatchObject({ ready: true, draft: false });
    expect(offers({ state: "closed" })).toMatchObject({ reopen: true, close: false, review: [] });
    expect(offers({ autoMergeEnabled: true })).toMatchObject({ disableAutoMerge: true, enableAutoMerge: [] });
    // Hosts that do not report auto-merge.
    expect(offers({ autoMergeEnabled: undefined })).toMatchObject({ disableAutoMerge: false, enableAutoMerge: [] });
  });

  it("offers to update a branch that is behind", () => {
    expect(decode({ baseComparison: "behind", behindBy: 2 })).toMatchObject({
      behindBy: 2,
      offers: { update: ["merge"] },
    });
    expect(offers({ baseComparison: "behind", mergeability: "conflicting" })?.update).toEqual([]);
  });

  it("puts checks that need attention first, and keeps only safe addresses", () => {
    const checks = [
      { name: "a", status: "success", url: "javascript:alert(1)" },
      { name: "b", status: "new-status", url: "https://user:pass@example.com" },
      { name: "c", status: "pending", required: true, url: null },
      { name: "d", status: "failure", url: "https://example.com/d" },
      { name: "e", status: "failure", placeholder: true },
      null,
    ];
    expect(decode({ checks })?.checks).toEqual([
      { name: "d", status: "failure", isRequired: false, url: "https://example.com/d" },
      { name: "c", status: "pending", isRequired: true },
      { name: "a", status: "success", isRequired: false },
      { name: "b", status: "unknown", isRequired: false },
    ]);
  });

  it("refuses another pull request and damaged data, and offers nothing without rights", () => {
    expect(decode({ number: 8 })).toBeUndefined();
    expect(decode({ state: "new-state" })).toBeUndefined();
    expect(decodePullRequestDetail(REF, null, "none")).toBeUndefined();
    const none = offers({ capabilities: "x", viewerPermissions: null, mergeCapabilities: [] });
    expect(
      Object.values(none ?? {})
        .flat()
        .some(Boolean),
    ).toBe(false);
  });
});

describe("decodePullRequestComments", () => {
  const comment = (id: string, second: number, fields: object = {}) => ({
    id,
    kind: "issue-comment",
    author: { login: "someone" },
    body: id,
    createdAt: `2026-01-01T00:00:0${second}.000Z`,
    ...fields,
  });

  it("lists comments, reviews and open threads, newest first", () => {
    const { comments, isCut } = decodePullRequestComments({
      comments: [
        comment("first", 1),
        comment("approval", 2, { kind: "review", body: "", reviewState: "APPROVED" }),
        comment("empty review", 3, { kind: "review", body: "", reviewState: "COMMENTED" }),
        comment("on code", 5, { kind: "review-comment", path: "a.ts" }),
      ],
      commentsTruncated: true,
      reviewThreads: [
        { path: "a.ts", line: 4, isResolved: false, comments: [comment("on code", 5)] },
        { path: "b.ts", line: null, isResolved: true, comments: [comment("resolved", 6)] },
      ],
    });
    expect(comments.map(({ id, place, verdict }) => [id, place, verdict])).toEqual([
      ["on code", "a.ts:4", undefined],
      ["approval", undefined, "approved"],
      ["first", undefined, undefined],
    ]);
    expect(isCut).toBe(true);
  });

  it("reads nothing from damaged data", () => {
    expect(decodePullRequestComments("x")).toEqual({ comments: [], isCut: false });
  });
});
