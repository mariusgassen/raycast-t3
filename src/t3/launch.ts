import { randomUUID } from "node:crypto";
import { visibleText } from "./approval";
import { asArray, asRecord, asString, type JsonRecord } from "./json";

export type RuntimeMode = "approval-required" | "auto-accept-edits" | "auto" | "full-access";
export type InteractionMode = "default" | "plan";
export type Workspace = "local" | "worktree";
type OptionValue = string | boolean;

/** From the most careful to the freest, as in T3. */
const RUNTIME_MODES: readonly RuntimeMode[] = ["approval-required", "auto-accept-edits", "auto", "full-access"];
const INTERACTION_MODES: readonly InteractionMode[] = ["default", "plan"];
const WORKSPACES: readonly Workspace[] = ["local", "worktree"];

export interface ModelSelection {
  readonly instanceId: string;
  readonly model: string;
  readonly options: Readonly<Record<string, OptionValue>>;
}

export interface Project {
  readonly id: string;
  readonly title: string;
  readonly folder: string | undefined;
  readonly model: ModelSelection | undefined;
  readonly workspace: Workspace | undefined;
  readonly isArchived: boolean;
}

/** Something to set for a model, such as its reasoning. Without choices it is a checkbox. */
export interface ModelOption {
  readonly id: string;
  readonly label: string;
  readonly choices: readonly { readonly value: string; readonly label: string }[] | undefined;
  readonly initial: OptionValue | undefined;
}

export interface Model {
  /** Unique across providers. */
  readonly key: string;
  readonly instanceId: string;
  readonly id: string;
  readonly name: string;
  readonly provider: string;
  readonly isDefault: boolean;
  readonly options: readonly ModelOption[];
  readonly runtimeModes: readonly RuntimeMode[];
  readonly canPlan: boolean;
}

interface Defaults {
  readonly model?: ModelSelection | undefined;
  readonly runtimeMode?: RuntimeMode | undefined;
  readonly workspace?: Workspace | undefined;
  readonly startFromOrigin?: boolean | undefined;
}

/** What a server offers for new threads. */
export interface LaunchOptions {
  readonly models: readonly Model[];
  readonly defaults: Defaults;
  readonly projectDefaults: ReadonlyMap<string, Defaults>;
}

/** What the user picked. Everything else follows the defaults. */
export interface LaunchChoices {
  readonly modelKey?: string | undefined;
  readonly options?: Readonly<Record<string, OptionValue>>;
  readonly runtimeMode?: RuntimeMode | undefined;
  readonly interactionMode?: InteractionMode | undefined;
  readonly workspace?: Workspace | undefined;
  /** The branch a worktree starts from. Without one, T3 takes the project's default branch. */
  readonly branch?: string | undefined;
}

export interface LaunchSetup {
  readonly model: Model;
  /** The value of each of the model's options. Undefined leaves it to the provider. */
  readonly values: Readonly<Record<string, OptionValue | undefined>>;
  readonly selection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: InteractionMode;
  readonly workspace: Workspace;
  readonly branch: string | undefined;
  readonly startFromOrigin: boolean;
}

/** What the next turn of an existing thread runs with. */
export interface ThreadSettings {
  readonly selection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: InteractionMode;
}

export type SettingChoices = Pick<LaunchChoices, "modelKey" | "options" | "runtimeMode" | "interactionMode">;

export interface SettingsSetup extends ThreadSettings {
  readonly model: Model;
  readonly values: LaunchSetup["values"];
}

/** T3 Code runs a command ID once, so sending the same launch again cannot start a second thread. */
export interface Launch {
  readonly threadId: string;
  readonly messageId: string;
  readonly commandId: string;
  readonly projectId: string;
  readonly text: string;
  readonly setup: Omit<LaunchSetup, "model" | "values">;
}

export interface Branches {
  readonly isRepository: boolean;
  readonly names: readonly string[];
}

const oneOf = <T extends string>(known: readonly T[], value: unknown) => known.find((candidate) => candidate === value);
const isOptionValue = (value: unknown): value is OptionValue => typeof value === "boolean" || !!asString(value);

export function decodeModelSelection(value: unknown): ModelSelection | undefined {
  const selection = asRecord(value);
  const instanceId = asString(selection?.instanceId);
  const model = asString(selection?.model);
  if (!instanceId || !model) return undefined;
  // T3 stores options as a list and still reads an older form, an object.
  const pairs = Array.isArray(selection?.options)
    ? selection.options.map((option) => [asString(asRecord(option)?.id), asRecord(option)?.value] as const)
    : Object.entries(asRecord(selection?.options) ?? {});
  const options = pairs.flatMap(([id, option]) => (id && isOptionValue(option) ? [[id, option] as const] : []));
  return { instanceId, model, options: Object.fromEntries(options) };
}

/** Undefined if any part is missing or unknown, because a form would then show something wrong. */
export function decodeThreadSettings(thread: JsonRecord): ThreadSettings | undefined {
  const selection = decodeModelSelection(thread.modelSelection);
  const runtimeMode = oneOf(RUNTIME_MODES, thread.runtimeMode);
  const interactionMode = oneOf(INTERACTION_MODES, thread.interactionMode);
  return selection && runtimeMode && interactionMode ? { selection, runtimeMode, interactionMode } : undefined;
}

/** Each provider has its own name for this. */
const REASONING = ["effort", "reasoningEffort", "thought_level", "variant"];

export function reasoningOf({ options }: ModelSelection): string | undefined {
  const value = REASONING.map((id) => options[id]).find((option) => typeof option === "string");
  return typeof value === "string" ? visibleText(value) : undefined;
}

export function decodeProject(value: unknown): Project | undefined {
  const project = asRecord(value);
  const id = asString(project?.id);
  if (!project || !id) return undefined;
  return {
    id,
    title: asString(project.title) ?? "Untitled project",
    folder: asString(project.workspaceRoot),
    model: decodeModelSelection(project.defaultModelSelection),
    workspace: oneOf(WORKSPACES, project.defaultThreadEnvMode),
    isArchived: !!project.archivedAt || !!project.deletedAt,
  };
}

function decodeOption(value: unknown): ModelOption | undefined {
  const option = asRecord(value);
  const id = asString(option?.id);
  if (!option || !id) return undefined;
  const label = visibleText(asString(option.label) ?? id);
  if (option.type === "boolean") return { id, label, choices: undefined, initial: option.currentValue === true };
  if (option.type !== "select") return undefined;
  // T3's apps write these into the prompt instead of sending them, which this client does not do.
  const injected = new Set(asArray(option.promptInjectedValues));
  const records = asArray(option.options)
    .map(asRecord)
    .filter((choice) => choice !== undefined);
  const choices = records.flatMap((choice) => {
    const value = asString(choice.id);
    return value && !injected.has(value) ? [{ value, label: visibleText(asString(choice.label) ?? value) }] : [];
  });
  if (choices.length < 2) return undefined;
  const initial = asString(option.currentValue) ?? asString(records.find(({ isDefault }) => isDefault === true)?.id);
  return { id, label, choices, initial: choices.find((choice) => choice.value === initial)?.value };
}

function decodeModels(provider: JsonRecord, preferences: JsonRecord | undefined): Model[] {
  const instanceId = asString(provider.instanceId);
  const canRun =
    provider.enabled === true &&
    provider.installed === true &&
    provider.availability !== "unavailable" &&
    asRecord(provider.auth)?.status !== "unauthenticated";
  if (!instanceId || !canRun) return [];
  const supported = asArray(provider.supportedRuntimeModes);
  const runtimeModes = RUNTIME_MODES.filter((mode) => supported.includes(mode));
  const hidden = new Set(asArray(preferences?.hiddenModels));
  const order = asArray(preferences?.modelOrder);
  const rank = ({ id }: Model) => (order.includes(id) ? order.indexOf(id) : order.length);
  return asArray(provider.models)
    .flatMap((value): Model | [] => {
      const model = asRecord(value);
      const id = asString(model?.slug);
      if (!model || !id || (hidden.has(id) && model.isCustom !== true)) return [];
      return {
        key: JSON.stringify([instanceId, id]),
        instanceId,
        id,
        name: visibleText(asString(model.name) ?? id),
        provider: visibleText(asString(provider.displayName) ?? instanceId),
        isDefault: model.isDefault === true,
        options: asArray(asRecord(model.capabilities)?.optionDescriptors).flatMap(
          (option) => decodeOption(option) ?? [],
        ),
        // A provider that names none supports them all.
        runtimeModes: runtimeModes.length > 0 ? runtimeModes : RUNTIME_MODES,
        canPlan: provider.showInteractionModeToggle !== false,
      };
    })
    .sort((a, b) => rank(a) - rank(b));
}

const decodeDefaults = (settings: JsonRecord | undefined): Defaults => ({
  model: decodeModelSelection(settings?.defaultModelSelection),
  runtimeMode: oneOf(RUNTIME_MODES, settings?.defaultRuntimeMode),
  workspace: oneOf(WORKSPACES, settings?.defaultThreadEnvMode),
  startFromOrigin:
    typeof settings?.newWorktreesStartFromOrigin === "boolean" ? settings.newWorktreesStartFromOrigin : undefined,
});

/** Reads `server.getConfig`. Of its many fields, only what a new thread needs is kept. */
export function decodeLaunchOptions(value: unknown): LaunchOptions {
  const config = asRecord(value);
  const settings = asRecord(config?.settings);
  const preferences = asRecord(settings?.providerModelPreferences);
  const overrides = Object.entries(asRecord(settings?.projectSettingsOverrides) ?? {});
  return {
    models: asArray(config?.providers).flatMap((value) => {
      const provider = asRecord(value);
      return provider ? decodeModels(provider, asRecord(preferences?.[String(provider.instanceId)])) : [];
    }),
    defaults: decodeDefaults(settings),
    projectDefaults: new Map(overrides.map(([id, project]) => [id, decodeDefaults(asRecord(project))])),
  };
}

/** Reads `vcs.listRefs`. */
export function decodeBranches(value: unknown): Branches {
  const result = asRecord(value);
  const names = asArray(result?.refs).flatMap((ref) => asString(asRecord(ref)?.name) ?? []);
  return { isRepository: result?.isRepo !== false, names };
}

const findModel = (models: readonly Model[], selection: ModelSelection | undefined) =>
  selection && models.find(({ instanceId, id }) => instanceId === selection.instanceId && id === selection.model);

/** `values` is what a form shows, `options` only what somebody set. */
function resolveOptions(model: Model, explicit: Readonly<Record<string, OptionValue>>) {
  const values: Record<string, OptionValue | undefined> = {};
  const options: Record<string, OptionValue> = {};
  for (const { id, choices: known, initial } of model.options) {
    const value = explicit[id];
    const isValid = known ? known.some((choice) => choice.value === value) : typeof value === "boolean";
    values[id] = isValid ? value : initial;
    // T3's name for "send no variant".
    if (isValid && value !== undefined && value !== "t3:default") options[id] = value;
  }
  return { values, options };
}

/** As in T3, a mode the provider does not know becomes its most careful one. */
const supportedMode = ({ runtimeModes }: Model, wanted: RuntimeMode): RuntimeMode =>
  runtimeModes.includes(wanted) ? wanted : (runtimeModes[0] ?? "approval-required");

/** Undefined while the picked model, or else the thread's own, is not on offer. */
export function resolveSettings(
  models: readonly Model[],
  current: ThreadSettings,
  choices: SettingChoices,
): SettingsSetup | undefined {
  const own = findModel(models, current.selection);
  const model = choices.modelKey ? models.find(({ key }) => key === choices.modelKey) : own;
  if (!model) return undefined;
  const stored = model === own ? current.selection.options : {};
  const { values, options } = resolveOptions(model, { ...stored, ...choices.options });
  const known = new Set(model.options.map(({ id }) => id));
  // What this form cannot show stays as it is.
  const unknown = Object.entries(stored).filter(([id]) => !known.has(id));
  return {
    model,
    values,
    selection: {
      instanceId: model.instanceId,
      model: model.id,
      options: { ...Object.fromEntries(unknown), ...options },
    },
    runtimeMode: supportedMode(model, choices.runtimeMode ?? current.runtimeMode),
    interactionMode: model.canPlan ? (choices.interactionMode ?? current.interactionMode) : "default",
  };
}

const sameSelection = (a: ModelSelection, b: ModelSelection) => {
  const ids = Object.keys(a.options);
  return (
    a.instanceId === b.instanceId &&
    a.model === b.model &&
    ids.length === Object.keys(b.options).length &&
    ids.every((id) => a.options[id] === b.options[id])
  );
};

const selectionPayload = ({ instanceId, model, options }: ModelSelection) => {
  const list = Object.entries(options).map(([id, value]) => ({ id, value }));
  return { instanceId, model, ...(list.length > 0 && { options: list }) };
};

/** The commands that lead from one to the other, in T3's order. */
export function settingCommands(current: ThreadSettings, next: ThreadSettings): JsonRecord[] {
  const { selection, runtimeMode, interactionMode } = next;
  return [
    ...(sameSelection(current.selection, selection)
      ? []
      : [{ type: "thread.model-selection.set", modelSelection: selectionPayload(selection) }]),
    ...(current.runtimeMode === runtimeMode ? [] : [{ type: "thread.runtime-mode.set", runtimeMode }]),
    ...(current.interactionMode === interactionMode ? [] : [{ type: "thread.interaction-mode.set", interactionMode }]),
  ];
}

/**
 * Fills what the user did not pick, in T3's order: the project's setting, the server's, the last
 * used model, then the provider's own. Undefined when no model can run.
 */
export function resolveLaunch(
  { models, defaults, projectDefaults }: LaunchOptions,
  project: Project,
  choices: LaunchChoices,
  context: { readonly lastUsed?: ModelSelection | undefined; readonly isRepository?: boolean | undefined } = {},
): LaunchSetup | undefined {
  const own = projectDefaults.get(project.id);
  const find = (selection: ModelSelection | undefined) => findModel(models, selection);
  const preferred = [own?.model, project.model, defaults.model, context.lastUsed].filter((selection) =>
    find(selection),
  );
  const model =
    models.find(({ key }) => key === choices.modelKey) ??
    find(preferred[0]) ??
    models.find(({ isDefault }) => isDefault) ??
    models[0];
  if (!model) return undefined;

  const stored = preferred.find((selection) => find(selection) === model)?.options ?? {};
  const { values, options } = resolveOptions(model, { ...stored, ...choices.options });

  const wantedMode = choices.runtimeMode ?? own?.runtimeMode ?? defaults.runtimeMode ?? "full-access";
  const wantedWorkspace = choices.workspace ?? own?.workspace ?? project.workspace ?? defaults.workspace ?? "local";
  const workspace = context.isRepository === false ? "local" : wantedWorkspace;
  return {
    model,
    values,
    selection: { instanceId: model.instanceId, model: model.id, options },
    runtimeMode: supportedMode(model, wantedMode),
    interactionMode: model.canPlan ? (choices.interactionMode ?? "default") : "default",
    workspace,
    branch: workspace === "worktree" ? choices.branch : undefined,
    startFromOrigin: own?.startFromOrigin ?? defaults.startFromOrigin ?? true,
  };
}

/** Keeps the IDs of a launch that may have arrived, as long as nothing about it changed. */
export function prepareLaunch(projectId: string, text: string, full: LaunchSetup, previous?: Launch): Launch {
  const { selection, runtimeMode, interactionMode, workspace, branch, startFromOrigin } = full;
  const setup = { selection, runtimeMode, interactionMode, workspace, ...(branch && { branch }), startFromOrigin };
  const content = { projectId, text, setup } as Pick<Launch, "projectId" | "text" | "setup">;
  if (previous) {
    const before = { projectId: previous.projectId, text: previous.text, setup: previous.setup };
    if (JSON.stringify(before) === JSON.stringify(content)) return previous;
  }
  return { threadId: randomUUID(), messageId: randomUUID(), commandId: randomUUID(), ...content };
}

const MAX_TITLE_LENGTH = 50;

/** A title until T3 has written a better one. */
export function provisionalTitle(text: string): string {
  const characters = Array.from(text.replace(/\s+/g, " ").trim());
  if (characters.length === 0) return "New thread";
  return characters.length > MAX_TITLE_LENGTH
    ? `${characters.slice(0, MAX_TITLE_LENGTH).join("")}...`
    : characters.join("");
}

/** The payload of `orchestration.launchThread`. */
export function launchPayload({ threadId, messageId, commandId, projectId, text, setup }: Launch): JsonRecord {
  const { selection, runtimeMode, interactionMode, workspace, branch, startFromOrigin } = setup;
  return {
    commandId,
    // T3 has no value for other clients. The user chose this one for messages.
    creationSource: "web",
    threadId,
    projectId,
    title: provisionalTitle(text),
    generateTitle: true,
    modelSelection: selectionPayload(selection),
    runtimeMode,
    interactionMode,
    workspaceStrategy:
      workspace === "worktree"
        ? { type: "worktree", ...(branch && { baseRef: branch }), startFromOrigin }
        : { type: "root" },
    initialMessage: { messageId, text, attachments: [] },
  };
}
