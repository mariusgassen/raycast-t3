import { describe, expect, it } from "vitest";
import { combinedState, decodePullRequests, modelName } from "./pull-request";

const link = (number: number, snapshot: object | null, fields: object = {}) => ({
  number,
  snapshot,
  source: "agent",
  linkedAt: `2026-01-01T00:00:${String(number).padStart(2, "0")}.000Z`,
  ...fields,
});

describe("decodePullRequests", () => {
  it("puts open ones first, newest link first, and leaves out removed ones", () => {
    const pullRequests = [
      link(1, { state: "open", title: "One", isDraft: false, checksState: "failing" }),
      link(2, { state: "merged", title: "Two" }),
      link(3, { state: "open", isDraft: true }),
      link(4, null),
      link(5, { state: "open" }, { source: "stack-dismissed" }),
      link(6, { state: "something_new", checksState: "something_new" }),
    ];
    expect(decodePullRequests({ pullRequests })).toEqual([
      { number: 6 },
      { number: 4 },
      { number: 3, state: "draft" },
      { number: 1, state: "open", title: "One", checks: "failing" },
      { number: 2, state: "merged", title: "Two" },
    ]);
  });

  it("says how T3 finds each one", () => {
    const pullRequests = [
      link(1, null, { host: "github.com", repository: "o/r", url: "https://github.com/o/r/pull/1" }),
      link(2, null, { repository: "o/r", url: "file:///etc/passwd" }),
    ];
    expect(decodePullRequests({ projectId: "p", pullRequests })).toEqual([
      { number: 2, ref: { projectId: "p", repository: "o/r", number: 2 } },
      {
        number: 1,
        ref: { projectId: "p", host: "github.com", repository: "o/r", number: 1 },
        url: "https://github.com/o/r/pull/1",
      },
    ]);
  });

  it("reads the single link of older servers, and nothing from damaged data", () => {
    const linkedPullRequest = { number: 7, url: "https://example.com/7" };
    expect(decodePullRequests({ linkedPullRequest })).toEqual([{ number: 7, url: "https://example.com/7" }]);
    expect(decodePullRequests({ linkedPullRequest, pullRequests: [] })).toEqual([]);
    expect(decodePullRequests({ pullRequests: [null, 1, { number: "x" }] })).toEqual([]);
    expect(decodePullRequests({ pullRequests: "x" })).toEqual([]);
  });
});

describe("combinedState", () => {
  const of = (...states: ("open" | "draft" | "closed" | "merged" | undefined)[]) =>
    combinedState(states.map((state, number) => (state ? { number, state } : { number })));

  it("follows T3's rule", () => {
    expect(of("draft", "draft")).toBe("draft");
    expect(of("draft", "merged")).toBe("open");
    expect(of("merged", "merged")).toBe("merged");
    expect(of("merged", "closed")).toBe("closed");
    expect(of(undefined)).toBeUndefined();
  });
});

describe("modelName", () => {
  it("names known models and keeps other IDs", () => {
    expect(modelName("claude-opus-5-6")).toBe("Opus 5.6");
    expect(modelName("anthropic/claude-sonnet-5")).toBe("Sonnet 5");
    expect(modelName("gpt-5.4-codex")).toBe("GPT-5.4-Codex");
    expect(modelName("gemini-3-pro")).toBe("Gemini 3 Pro");
    expect(modelName("my-own-model")).toBe("my-own-model");
  });
});
