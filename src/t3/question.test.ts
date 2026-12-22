import { describe, expect, it } from "vitest";
import { buildAnswers, decodeQuestionRequest, emptyDraft, sameAnswers, type AnswerDraft } from "./question";

const REF = { threadId: "t", threadTitle: "Thread", requestId: "r" };
const options = [
  { label: "Red", description: "Warm", value: "r " },
  { label: " Blue ", description: " Blue ", preview: "x\u200B" },
];
const decode = (fields: object | object[] = {}, request: object = {}) =>
  decodeQuestionRequest(REF, {
    projection: {
      runtimeRequests: [
        { id: "r", kind: "user_input", status: "pending", responseCapability: { type: "live" }, ...request },
      ],
      turnItems: [
        { type: "new_kind" },
        {
          type: "user_input_request",
          requestId: "r",
          questions: (Array.isArray(fields) ? fields : [fields]).map((entry, index) => ({
            id: `q${index}`,
            header: "Colour",
            question: "Which?",
            options,
            somethingNew: 1,
            ...entry,
          })),
        },
      ],
    },
  });

describe("decodeQuestionRequest", () => {
  it("reads questions and options, and names hidden characters", () => {
    const request = decode();
    expect(request).toMatchObject({ status: "pending", canDismiss: false });
    expect(request.blocked).toBeUndefined();
    expect(request.questions).toEqual([
      {
        id: "q0",
        header: "Colour",
        text: "Which?",
        options: [
          { label: "Red", description: "Warm", value: "r " },
          { label: " Blue ", preview: "x⟨U+200B⟩", value: "Blue" },
        ],
        isMulti: false,
        minSelections: 1,
        isRequired: false,
        isOptional: false,
        allowsOwnAnswer: true,
      },
    ]);
  });

  it("can dismiss only a question that is answered by message", () => {
    expect(decode({}, { responseCapability: { type: "message" } }).canDismiss).toBe(true);
  });

  it.each([
    ["the provider is gone", {}, { responseCapability: { type: "not_resumable" } }],
    ["the way to answer is unknown", {}, { responseCapability: { type: "telepathy" } }],
    ["there is no question", [], {}],
    ["one question cannot be read", [{}, { question: 1 }], {}],
    ["an option cannot be read", { options: [{ label: "A" }, { label: 2 }] }, {}],
    ["two questions share an ID", [{ id: "q" }, { id: "q" }], {}],
    ["nothing could be answered", { options: [], allowCustomAnswer: false }, {}],
    ["the text is too long", { question: "x".repeat(100_001) }, {}],
  ])("cannot be answered when %s", (_, fields, request) => {
    expect(decode(fields, request)).toMatchObject({ questions: [], blocked: expect.any(String) });
  });

  it("reports closed and missing requests", () => {
    expect(decode({}, { status: "resolved", answers: { q0: "r ", other: 1 } })).toMatchObject({
      status: "resolved",
      answers: { q0: "r " },
    });
    expect(decodeQuestionRequest(REF, undefined).status).toBe("missing");
  });
});

describe("buildAnswers", () => {
  const build = (fields: object, draft?: Partial<AnswerDraft>) => {
    const [question] = decode(fields).questions;
    if (!question) throw new Error("The question was not read.");
    const result = buildAnswers([question], new Map(draft && [["q0", { ...emptyDraft(question), ...draft }]]));
    return "answers" in result ? result.answers.q0 : { error: result.errors.get("q0") };
  };
  const missing = { error: expect.any(String) };

  it.each([
    ["one choice, by its exact value", {}, { selected: [0] }, "r "],
    ["one choice, by its label", {}, { selected: [1] }, "Blue"],
    ["no choice", {}, undefined, missing],
    ["no choice when optional", { required: false }, undefined, undefined],
    ["own text, trimmed", {}, { isOwn: true, own: " Green " }, "Green"],
    ["own text without content", { required: false }, { isOwn: true, own: " " }, missing],
    ["own text where T3 allows none", { allowCustomAnswer: false }, { isOwn: true, own: "x" }, missing],
    ["several choices", { multiSelect: true }, { selected: [0, 1] }, ["r ", "Blue"]],
    ["none of several", { multiSelect: true }, undefined, []],
    ["none of several when required", { multiSelect: true, required: true }, undefined, missing],
    ["too few", { multiSelect: true, minSelections: 2 }, { selected: [0] }, missing],
    [
      "text instead of required choices",
      { multiSelect: true, required: true, minSelections: 1 },
      { isOwn: true, own: "x" },
      missing,
    ],
    ["only text", { options: [] }, { own: "Hi" }, "Hi"],
    ["only text, missing", { options: [] }, undefined, missing],
    ["only text, optional", { options: [], required: false }, undefined, ""],
    ["T3's suggestion, unchanged", { options: [], initialAnswer: " a " }, undefined, " a "],
  ])("handles %s", (_, fields, draft, expected) => {
    expect(build(fields, draft)).toEqual(expected);
  });

  it("names every question that still needs an answer", () => {
    const result = buildAnswers(decode([{}, { required: false }, {}]).questions, new Map());
    expect("errors" in result && [...result.errors.keys()]).toEqual(["q0", "q2"]);
  });

  it("compares answers without regard to their order", () => {
    expect(sameAnswers({ a: "1", b: ["2"] }, { b: ["2"], a: "1" })).toBe(true);
    expect(sameAnswers({ a: "1" }, { a: "2" })).toBe(false);
    expect(sameAnswers(undefined, {})).toBe(false);
  });
});
