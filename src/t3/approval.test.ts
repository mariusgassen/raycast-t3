import { describe, expect, it } from "vitest";
import { decodeApproval, visibleText } from "./approval";

const REF = { threadId: "t", threadTitle: "Thread", requestId: "r" };
const live = { id: "r", kind: "command", status: "pending", responseCapability: { type: "live" }, addedLater: true };
const item = {
  type: "approval_request",
  requestId: "r",
  requestKind: "command",
  prompt: "rm -rf dist",
  reason: "Clean",
};
const decode = (itemFields: object | null = {}, requestFields: object = {}) =>
  decodeApproval(REF, {
    projection: {
      runtimeRequests: [
        { id: "other", status: "resolved" },
        { ...live, ...requestFields },
      ],
      turnItems: [{ type: "new_kind" }, null, ...(itemFields ? [{ ...item, ...itemFields }] : [])],
    },
  });

describe("decodeApproval", () => {
  it("reads the command, the reason and T3's default options", () => {
    const approval = decode();
    expect(approval).toMatchObject({
      status: "pending",
      kind: "command",
      details: [{ text: "rm -rf dist" }],
      reason: "Clean",
    });
    expect(approval.options.map(({ decision }) => decision)).toEqual(["accept", "acceptForSession", "decline"]);
    expect(approval.blocked).toBeUndefined();
  });

  it("finds the item in the visible turn items too", () => {
    const projection = { runtimeRequests: [live], turnItems: [], visibleTurnItems: [{ item }] };
    expect(decodeApproval(REF, { projection }).details).toEqual([{ label: "", text: "rm -rf dist" }]);
  });

  it("keeps the server's options and warnings, without unknown or project-wide ones", () => {
    const { options } = decode({
      options: [
        { decision: "accept", label: "Yes", warning: "Careful" },
        { decision: "acceptAlways", label: "Always", scope: "project" },
        { decision: "launch", label: "Launch" },
        { decision: "decline", label: "No" },
      ],
    });
    expect(options).toEqual([
      { decision: "accept", label: "Yes", warning: "Careful" },
      { decision: "decline", label: "No" },
    ]);
  });

  it("drops an option whose warning it cannot read", () => {
    const options = [{ decision: "accept", label: "Yes", warning: { text: "Careful" } }];
    expect(decode({ options })).toMatchObject({ options: [], blocked: expect.any(String) });
  });

  it.each([
    ["the item is missing", null, {}],
    ["the text is missing", { prompt: undefined }, {}],
    ["the text is blank", { prompt: "  " }, {}],
    ["the text is too long", { prompt: "x".repeat(100_001) }, {}],
    ["the provider is gone", {}, { responseCapability: { type: "not_resumable" } }],
    ["a hook cannot be read", { pushHooks: { branch: "main", files: [], commands: [{ name: "x" }] } }, {}],
  ])("offers no answer when %s", (_, itemFields, requestFields) => {
    expect(decode(itemFields, requestFields)).toMatchObject({ options: [], blocked: expect.any(String) });
  });

  it("shows every part of a push hook request", () => {
    const pushHooks = { branch: "main", files: [".husky/pre-push"], commands: [{ name: "test", command: "npm test" }] };
    expect(decode({ pushHooks }).details).toEqual([
      { label: "Branch", text: "main" },
      { label: "Hook file", text: ".husky/pre-push" },
      { label: "Configured hook: test", text: "npm test" },
    ]);
  });

  it("reports closed and missing requests", () => {
    expect(decode({}, { status: "resolved", decision: "decline" })).toMatchObject({
      status: "resolved",
      decision: "decline",
    });
    expect(decode({}, { status: "expired" }).status).toBe("expired");
    for (const snapshot of [undefined, {}, { projection: { runtimeRequests: "x" } }]) {
      expect(decodeApproval(REF, snapshot)).toMatchObject({ status: "missing", options: [] });
    }
  });
});

describe("visibleText", () => {
  it("names characters that a screen would hide", () => {
    expect(visibleText("ls\u202Etxt\u200B\r\u001B[2K")).toBe("ls⟨U+202E⟩txt⟨U+200B⟩⟨U+000D⟩⟨U+001B⟩[2K");
  });

  it("keeps lines, tabs and emoji, but not joiners outside emoji", () => {
    expect(visibleText("a\n\tb 👩‍💻 ❤️ ü 日本")).toBe("a\n\tb 👩‍💻 ❤️ ü 日本");
    expect(visibleText("r\u200Dm x\uFE0F")).toBe("r⟨U+200D⟩m x⟨U+FE0F⟩");
  });
});
