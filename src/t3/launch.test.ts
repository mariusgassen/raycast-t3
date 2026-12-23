import { describe, expect, it } from "vitest";
import {
  decodeBranches,
  decodeLaunchOptions,
  decodeModelSelection,
  decodeProject,
  launchPayload,
  prepareLaunch,
  provisionalTitle,
  reasoningOf,
  resolveLaunch,
  decodeThreadSettings,
  resolveSettings,
  type LaunchChoices,
  type LaunchSetup,
  type Project,
  type ThreadSettings,
} from "./launch";

const effort = {
  id: "effort",
  label: "Reasoning",
  type: "select",
  options: [{ id: "low", label: "Low" }, { id: "medium", label: "Medium", isDefault: true }, { id: "ultrathink" }],
  promptInjectedValues: ["ultrathink"],
};
const model = (slug: string, fields: object = {}, ...optionDescriptors: object[]) => ({
  slug,
  name: `Model ${slug}`,
  isCustom: false,
  capabilities: { optionDescriptors },
  ...fields,
});
const provider = (instanceId: string, fields: object, ...models: object[]) => ({
  instanceId,
  displayName: instanceId.toUpperCase(),
  enabled: true,
  installed: true,
  auth: { status: "authenticated" },
  models,
  ...fields,
});
const config = (settings: object = {}) => ({
  providers: [
    provider("a", {}, model("one"), model("two", { isDefault: true }, effort, { id: "fast", type: "boolean" })),
    provider(
      "b",
      { supportedRuntimeModes: ["auto", "approval-required", "something_new"], showInteractionModeToggle: false },
      model("two"),
    ),
  ],
  settings,
});
const project = (fields: object = {}) => decodeProject({ id: "p", title: "P", ...fields }) as Project;
const resolve = (settings: object, choices: LaunchChoices = {}, fields: object = {}, context: object = {}) =>
  resolveLaunch(decodeLaunchOptions(config(settings)), project(fields), choices, context) as LaunchSetup;
const chosen = ({ selection }: LaunchSetup) => [selection.instanceId, selection.model, selection.options];

describe("decodeLaunchOptions", () => {
  it("offers only what can run and is not hidden, in the user's order", () => {
    const { models } = decodeLaunchOptions({
      providers: [
        provider("a", {}, model("one"), model("two"), model("three"), model("own", { isCustom: true })),
        provider("off", { enabled: false }, model("x")),
        provider("missing", { installed: false }, model("x")),
        provider("gone", { availability: "unavailable" }, model("x")),
        provider("signed-out", { auth: { status: "unauthenticated" } }, model("x")),
      ],
      settings: { providerModelPreferences: { a: { hiddenModels: ["two", "own"], modelOrder: ["three"] } } },
    });
    expect(models.map(({ id }) => id)).toEqual(["three", "one", "own"]);
  });

  it("reads a model's options and leaves out what cannot be chosen or sent", () => {
    const descriptors = [
      effort,
      { id: "fast", label: "Fast", type: "boolean" },
      { id: "single", type: "select", options: [{ id: "only" }] },
      { id: "new", type: "something_new" },
      null,
    ];
    const { models } = decodeLaunchOptions({ providers: [provider("a", {}, model("m", {}, ...(descriptors as [])))] });
    expect(models[0]?.options).toEqual([
      {
        id: "effort",
        label: "Reasoning",
        choices: [
          { value: "low", label: "Low" },
          { value: "medium", label: "Medium" },
        ],
        initial: "medium",
      },
      { id: "fast", label: "Fast", choices: undefined, initial: false },
    ]);
  });

  it("reads nothing from damaged data", () => {
    for (const value of [null, { providers: "x" }, { providers: [null, { models: [1] }], settings: [] }]) {
      const options = decodeLaunchOptions(value);
      expect(options.models).toEqual([]);
      expect(resolveLaunch(options, project(), {})).toBeUndefined();
    }
  });
});

describe("resolveLaunch", () => {
  const selection = (instanceId: string, id: string, options?: object) => ({ instanceId, model: id, options });

  it("takes the project's model, then the server's, the last used one, and the provider's default", () => {
    const lastUsed = decodeModelSelection(selection("a", "one"));
    const server = { defaultModelSelection: selection("b", "two") };
    const override = { ...server, projectSettingsOverrides: { p: { defaultModelSelection: selection("a", "two") } } };
    expect(chosen(resolve({}))).toEqual(["a", "two", {}]);
    expect(chosen(resolve({}, {}, {}, { lastUsed }))).toEqual(["a", "one", {}]);
    expect(chosen(resolve(server, {}, {}, { lastUsed }))).toEqual(["b", "two", {}]);
    expect(chosen(resolve(server, {}, { defaultModelSelection: selection("a", "one") }))).toEqual(["a", "one", {}]);
    expect(chosen(resolve(override))).toEqual(["a", "two", {}]);
    // One that cannot run is passed over.
    expect(chosen(resolve({ defaultModelSelection: selection("gone", "x") }))).toEqual(["a", "two", {}]);
  });

  it("sends only options that were set, by the user or by the default", () => {
    const stored = { defaultModelSelection: selection("a", "two", [{ id: "effort", value: "low" }]) };
    expect(resolve({}).values).toEqual({ effort: "medium", fast: false });
    expect(chosen(resolve(stored))).toEqual(["a", "two", { effort: "low" }]);
    expect(chosen(resolve(stored, { options: { effort: "medium", fast: true } }))).toEqual([
      "a",
      "two",
      { effort: "medium", fast: true },
    ]);
    const unknown = { defaultModelSelection: selection("a", "two", { effort: "ultrathink", other: true }) };
    expect(chosen(resolve(unknown))).toEqual(["a", "two", {}]);
  });

  it("keeps access within what the provider supports, and falls back to the most careful mode", () => {
    const onB = { modelKey: JSON.stringify(["b", "two"]) };
    expect(resolve({}).runtimeMode).toBe("full-access");
    expect(resolve({ defaultRuntimeMode: "auto-accept-edits" }).runtimeMode).toBe("auto-accept-edits");
    expect(resolve({ defaultRuntimeMode: "full-access" }, onB).runtimeMode).toBe("approval-required");
    expect(resolve({}, { ...onB, runtimeMode: "auto", interactionMode: "plan" })).toMatchObject({
      runtimeMode: "auto",
      interactionMode: "default",
    });
    expect(resolve({}, { interactionMode: "plan" }).interactionMode).toBe("plan");
  });

  it("offers a worktree only in a repository", () => {
    const settings = { defaultThreadEnvMode: "worktree", newWorktreesStartFromOrigin: false };
    expect(resolve({}).workspace).toBe("local");
    expect(resolve(settings, { branch: "dev" })).toMatchObject({ workspace: "worktree", branch: "dev" });
    expect(resolve(settings, { branch: "dev" }, {}, { isRepository: false })).toMatchObject({
      workspace: "local",
      branch: undefined,
    });
    expect(resolve(settings, {}, { defaultThreadEnvMode: "local" }).workspace).toBe("local");
    expect(resolve(settings).startFromOrigin).toBe(false);
  });
});

describe("launching", () => {
  it("keeps the IDs only while nothing changed, also after it was stored", () => {
    const first = prepareLaunch("p", "Hi", resolve({}, { options: { effort: "low" } }));
    const stored = JSON.parse(JSON.stringify(first));
    expect(prepareLaunch("p", "Hi", resolve({}, { options: { effort: "low" } }), stored)).toBe(stored);
    for (const other of [
      prepareLaunch("p", "Hi!", resolve({}, { options: { effort: "low" } }), stored),
      prepareLaunch("q", "Hi", resolve({}, { options: { effort: "low" } }), stored),
      prepareLaunch("p", "Hi", resolve({}), stored),
    ]) {
      expect(other.commandId).not.toBe(first.commandId);
      expect(other.threadId).not.toBe(first.threadId);
    }
  });

  it("writes what T3 expects", () => {
    const setup = resolve({}, { options: { effort: "low" }, workspace: "worktree", branch: "dev" });
    expect(launchPayload(prepareLaunch("p", "Fix\n it", setup))).toMatchObject({
      projectId: "p",
      title: "Fix it",
      generateTitle: true,
      modelSelection: { instanceId: "a", model: "two", options: [{ id: "effort", value: "low" }] },
      runtimeMode: "full-access",
      interactionMode: "default",
      workspaceStrategy: { type: "worktree", baseRef: "dev", startFromOrigin: true },
      initialMessage: { text: "Fix\n it", attachments: [] },
    });
    const plain = launchPayload(prepareLaunch("p", "Hi", resolve({})));
    expect(plain.workspaceStrategy).toEqual({ type: "root" });
    expect(plain.modelSelection).toEqual({ instanceId: "a", model: "two" });
    expect(provisionalTitle("x".repeat(60))).toBe(`${"x".repeat(50)}...`);
  });

  it("reads branches and the reasoning of a thread", () => {
    expect(decodeBranches({ isRepo: true, refs: [{ name: "main" }, {}, null] })).toEqual({
      isRepository: true,
      names: ["main"],
    });
    expect(decodeBranches({ isRepo: false })).toEqual({ isRepository: false, names: [] });
    const options = [{ id: "reasoningEffort", value: "high" }];
    expect(reasoningOf({ instanceId: "a", model: "m", options: { reasoningEffort: "high" } })).toBe("high");
    expect(decodeModelSelection({ instanceId: "a", model: "m", options })?.options).toEqual({
      reasoningEffort: "high",
    });
  });
});

describe("resolveSettings", () => {
  const { models } = decodeLaunchOptions(config());
  const current: ThreadSettings = {
    selection: { instanceId: "a", model: "two", options: { effort: "low", other: "kept" } },
    runtimeMode: "full-access",
    interactionMode: "plan",
  };
  const keyOf = (instanceId: string, id: string) =>
    models.find((entry) => entry.instanceId === instanceId && entry.id === id)?.key;

  it("keeps what the user did not pick, also options it does not know", () => {
    expect(resolveSettings(models, current, {})).toMatchObject(current);
    expect(resolveSettings(models, current, { options: { effort: "medium" } })?.selection.options).toEqual({
      effort: "medium",
      other: "kept",
    });
  });

  it("starts another model without the old options and never raises its access", () => {
    const next = resolveSettings(models, current, { modelKey: keyOf("b", "two") });
    expect(next?.selection).toEqual({ instanceId: "b", model: "two", options: {} });
    expect(next?.runtimeMode).toBe("approval-required");
    expect(next?.interactionMode).toBe("default");
  });

  it("shows no other model in place of one that is gone", () => {
    const gone = { ...current, selection: { ...current.selection, model: "gone" } };
    expect(resolveSettings(models, gone, {})).toBeUndefined();
    expect(resolveSettings(models, gone, { modelKey: keyOf("a", "one") })?.model.id).toBe("one");
  });

  it("reads settings only when it knows all of them", () => {
    const wire = {
      modelSelection: { instanceId: "a", model: "two", options: [{ id: "effort", value: "low" }] },
      runtimeMode: "auto",
      interactionMode: "default",
    };
    expect(decodeThreadSettings(wire)).toMatchObject({
      runtimeMode: "auto",
      selection: { options: { effort: "low" } },
    });
    expect(decodeThreadSettings({ ...wire, runtimeMode: "something_new" })).toBeUndefined();
  });
});
