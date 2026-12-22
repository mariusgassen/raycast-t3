import { Action, ActionPanel, Detail, Form, Icon, showToast, Toast } from "@raycast/api";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ConversationView } from "./conversation";
import {
  lastLaunchKey,
  launchDraftKey,
  loadDraft,
  removeDraft,
  saveDraft,
  type LastLaunch,
  type LaunchDraft,
} from "./drafts";
import {
  prepareLaunch,
  provisionalTitle,
  resolveLaunch,
  toT3Error,
  type Branches,
  type InteractionMode,
  type Launch,
  type LaunchChoices,
  type LaunchOptions,
  type ModelOption,
  type Pairing,
  type RuntimeMode,
  type T3Client,
  type ThreadRow,
  type Workspace,
} from "./t3";

/** T3's own labels. */
const ACCESS: Record<RuntimeMode, { readonly title: string; readonly info: string }> = {
  "approval-required": { title: "Supervised", info: "Ask before commands and file changes." },
  "auto-accept-edits": { title: "Auto-accept edits", info: "Auto-approve edits, ask before other actions." },
  auto: { title: "Auto", info: "Supported providers approve routine actions; others still ask." },
  "full-access": { title: "Full access", info: "Allow commands and edits without prompts." },
};
const DEFAULT_BRANCH = "";

interface Props {
  readonly client: T3Client;
  readonly pairing: Pairing;
}

/** Loads the saved draft first, so that it cannot replace what is being typed. */
export function NewThreadForm(props: Props) {
  const { environmentId } = props.pairing;
  const [saved, setSaved] = useState<{ readonly draft?: LaunchDraft; readonly last?: LastLaunch }>();
  const [started, setStarted] = useState<Launch>();

  useEffect(() => {
    let isCurrent = true;
    const load = async () => {
      const draft = await loadDraft<LaunchDraft>(launchDraftKey(environmentId));
      const last = await loadDraft<LastLaunch>(lastLaunchKey(environmentId));
      if (isCurrent) setSaved({ ...(draft && { draft }), ...(last && { last }) });
    };
    void load();
    return () => void (isCurrent = false);
  }, [environmentId]);

  if (started) return <Started {...props} launch={started} />;
  if (!saved) return <Detail isLoading />;
  return <LaunchForm {...props} {...saved} onStarted={setStarted} />;
}

/** The new thread, also before it stands in the list. */
function Started({ client, pairing, launch }: Props & { launch: Launch }) {
  const { projects } = useSyncExternalStore(client.subscribe, client.getState);
  const row: ThreadRow = {
    id: launch.threadId,
    title: provisionalTitle(launch.text),
    project: projects.find(({ id }) => id === launch.projectId)?.title ?? "",
    model: undefined,
    reasoning: undefined,
    pullRequests: [],
    section: "working",
    status: "setting-up",
    isRunning: true,
    canSettle: false,
    activeAt: 0,
    snoozedUntil: undefined,
    approval: undefined,
    question: undefined,
  };
  return <ConversationView client={client} pairing={pairing} row={row} threadId={launch.threadId} />;
}

interface LaunchFormProps extends Props {
  readonly draft?: LaunchDraft;
  readonly last?: LastLaunch;
  readonly onStarted: (launch: Launch) => void;
}

function LaunchForm({ client, pairing, draft, last, onStarted }: LaunchFormProps) {
  const { phase, projects, error: connectionError } = useSyncExternalStore(client.subscribe, client.getState);
  const [text, setText] = useState(draft?.text ?? "");
  const [projectId, setProjectId] = useState(draft?.projectId);
  const [choices, setChoices] = useState<LaunchChoices>(draft?.choices ?? {});
  const [options, setOptions] = useState<LaunchOptions>();
  const [branches, setBranches] = useState<Branches & { readonly folder: string }>();
  const [loadError, setLoadError] = useState<string>();
  const [textError, setTextError] = useState<string>();
  const [isStarting, setIsStarting] = useState(false);
  const isBusy = useRef(false);
  const launch = useRef(draft?.launch);
  // One after the other, so that an older text cannot overwrite a newer one.
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const latest = useRef({ text, choices });
  latest.current = { text, choices };
  const isLive = phase === "live";

  const project =
    projects.find(({ id }) => id === projectId) ?? projects.find(({ id }) => id === last?.projectId) ?? projects[0];
  const folder = project?.folder;
  const repository = branches?.folder === folder ? branches : undefined;
  const setup =
    options &&
    project &&
    resolveLaunch(options, project, choices, { lastUsed: last?.selection, isRepository: repository?.isRepository });

  const draftKey = launchDraftKey(pairing.environmentId);
  const store = (change: () => Promise<unknown>) => (saving.current = saving.current.catch(() => {}).then(change));
  const save = () => store(() => saveDraft(draftKey, { text, projectId, choices, launch: launch.current }));
  useEffect(() => {
    if (!isBusy.current) void save().catch(() => {});
  }, [text, projectId, choices]);

  useEffect(() => {
    if (!isLive || options) return;
    client.loadLaunchOptions().then(setOptions, (cause) => setLoadError(toT3Error(cause).message));
  }, [client, isLive, options]);

  useEffect(() => {
    if (!isLive || !folder) return;
    let isCurrent = true;
    // Without an answer both workspaces stay on offer, and T3 checks the choice itself.
    client.loadBranches(folder).then(
      (next) => isCurrent && setBranches({ ...next, folder }),
      () => {},
    );
    return () => void (isCurrent = false);
  }, [client, isLive, folder]);

  // Raycast also reports values this form sets itself, which must not count as a choice.
  const choose = <T,>(shown: T, next: T, change: LaunchChoices) => {
    if (next !== shown) setChoices((current) => ({ ...current, ...change }));
  };

  async function start() {
    if (isBusy.current) return;
    if (!text.trim()) return setTextError("Write a message first");
    if (!project || !setup) {
      await showToast({ style: Toast.Style.Failure, title: "Not ready yet", message: "Your text is kept." });
      return;
    }
    isBusy.current = true;
    setIsStarting(true);
    const toast = await showToast({ style: Toast.Style.Animated, title: "Starting…" });
    try {
      const next = prepareLaunch(project.id, text, setup, launch.current);
      launch.current = next;
      await save();
      if ((await client.launch(next)) === "accepted") {
        // Keeps what was typed while the thread was starting.
        const rest = latest.current.text === text ? undefined : { ...latest.current, projectId: project.id };
        await store(() => (rest ? saveDraft(draftKey, rest) : removeDraft(draftKey)));
        await saveDraft(lastLaunchKey(pairing.environmentId), { projectId: project.id, selection: setup.selection });
        toast.style = Toast.Style.Success;
        toast.title = "Thread started";
        onStarted(next);
        return;
      }
      toast.style = Toast.Style.Failure;
      toast.title = "Unknown if the thread started";
      toast.message = "Your text is still here. Unchanged, it cannot start a second thread.";
    } catch (cause) {
      const error = toT3Error(cause);
      // T3 Code remembers a refused command, so another try needs new IDs.
      if (error.code === "rejected" || error.code === "missing-scope") {
        launch.current = undefined;
        await save().catch(() => {});
      }
      toast.style = Toast.Style.Failure;
      toast.title = "Not started";
      toast.message = error.message;
    } finally {
      isBusy.current = false;
      setIsStarting(false);
    }
  }

  const providers = [...new Set(options?.models.map(({ provider }) => provider))];
  const notes = [
    !isLive && (connectionError?.message ?? "Connecting to T3 Code…"),
    !client.canRespond && "This connection cannot start threads. Open Threads and choose Change Server to pair again.",
    loadError,
    options?.models.length === 0 && "No provider is ready. Set one up in T3 Code.",
  ].filter(Boolean);

  return (
    <Form
      navigationTitle="New Thread"
      isLoading={isStarting || !isLive || (!options && !loadError)}
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Start Thread" icon={Icon.Airplane} onSubmit={start} />
        </ActionPanel>
      }
    >
      <Form.TextArea
        id="message"
        title="Message"
        placeholder="What should the agent do?"
        autoFocus
        value={text}
        error={textError}
        onChange={(next) => {
          setText(next);
          setTextError(undefined);
        }}
      />
      {project && (
        <Form.Dropdown
          id="project"
          title="Project"
          value={project.id}
          onChange={(next) => {
            if (next === project.id) return;
            setProjectId(next);
            // Another project has its own branches and its own default.
            setChoices((current) => ({ ...current, branch: undefined, workspace: undefined }));
          }}
        >
          {projects.map(({ id, title }) => (
            <Form.Dropdown.Item key={id} value={id} title={title} icon={Icon.Folder} />
          ))}
        </Form.Dropdown>
      )}
      {setup && options && (
        <>
          <Form.Dropdown
            id="model"
            title="Model"
            value={setup.model.key}
            onChange={(modelKey) => choose(setup.model.key, modelKey, { modelKey, options: {} })}
          >
            {providers.map((provider) => (
              <Form.Dropdown.Section key={provider} title={provider}>
                {options.models
                  .filter((model) => model.provider === provider)
                  .map(({ key, name }) => (
                    <Form.Dropdown.Item key={key} value={key} title={name} />
                  ))}
              </Form.Dropdown.Section>
            ))}
          </Form.Dropdown>
          {setup.model.options.map((option) => (
            <OptionField
              key={`${setup.model.key}:${option.id}`}
              id={`option:${setup.model.key}:${option.id}`}
              option={option}
              value={setup.values[option.id]}
              onChange={(value) =>
                choose(setup.values[option.id], value, { options: { ...choices.options, [option.id]: value } })
              }
            />
          ))}
          {setup.model.canPlan && (
            <Form.Dropdown
              id="mode"
              title="Mode"
              value={setup.interactionMode}
              onChange={(next) =>
                choose<string>(setup.interactionMode, next, { interactionMode: next as InteractionMode })
              }
            >
              <Form.Dropdown.Item value="default" title="Build" />
              <Form.Dropdown.Item value="plan" title="Plan" />
            </Form.Dropdown>
          )}
          <Form.Dropdown
            id="access"
            title="Access"
            info={setup.model.runtimeModes.map((mode) => `${ACCESS[mode].title}: ${ACCESS[mode].info}`).join("\n")}
            value={setup.runtimeMode}
            onChange={(next) => choose<string>(setup.runtimeMode, next, { runtimeMode: next as RuntimeMode })}
          >
            {setup.model.runtimeModes.map((mode) => (
              <Form.Dropdown.Item key={mode} value={mode} title={ACCESS[mode].title} />
            ))}
          </Form.Dropdown>
          {repository?.isRepository !== false && (
            <Form.Dropdown
              id="workspace"
              title="Workspace"
              value={setup.workspace}
              onChange={(next) => choose<string>(setup.workspace, next, { workspace: next as Workspace })}
            >
              <Form.Dropdown.Item value="local" title="Current checkout" />
              <Form.Dropdown.Item value="worktree" title="New worktree" />
            </Form.Dropdown>
          )}
          {setup.workspace === "worktree" && repository && (
            <Form.Dropdown
              id="branch"
              title="Start From"
              value={setup.branch ?? DEFAULT_BRANCH}
              onChange={(next) => choose(setup.branch ?? DEFAULT_BRANCH, next, { branch: next || undefined })}
            >
              <Form.Dropdown.Item value={DEFAULT_BRANCH} title="Default branch" />
              {[...new Set([...(setup.branch ? [setup.branch] : []), ...repository.names])].map((name) => (
                <Form.Dropdown.Item key={name} value={name} title={name} />
              ))}
            </Form.Dropdown>
          )}
        </>
      )}
      {notes.length > 0 && <Form.Description text={notes.join("\n\n")} />}
    </Form>
  );
}

interface OptionFieldProps {
  readonly id: string;
  readonly option: ModelOption;
  readonly value: string | boolean | undefined;
  readonly onChange: (value: string | boolean) => void;
}

function OptionField({ id, option, value, onChange }: OptionFieldProps) {
  if (!option.choices) return <Form.Checkbox id={id} label={option.label} value={value === true} onChange={onChange} />;
  return (
    <Form.Dropdown
      id={id}
      title={option.label}
      value={typeof value === "string" ? value : ""}
      onChange={(next) => next && onChange(next)}
    >
      {value === undefined && <Form.Dropdown.Item value="" title="Default" />}
      {option.choices.map((choice) => (
        <Form.Dropdown.Item key={choice.value} value={choice.value} title={choice.label} />
      ))}
    </Form.Dropdown>
  );
}
