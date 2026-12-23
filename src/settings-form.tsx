import { Action, ActionPanel, Form, Icon, showToast, Toast, useNavigation } from "@raycast/api";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ModelFields } from "./model-fields";
import {
  mustWait,
  resolveSettings,
  settingCommands,
  toT3Error,
  type LaunchOptions,
  type SettingChoices,
  type T3Client,
  type ThreadRow,
} from "./t3";

interface Props {
  readonly client: T3Client;
  readonly row: ThreadRow;
}

/** Changes what an existing thread runs with. Nothing is sent before the user saves. */
export function SettingsForm({ client, row: initialRow }: Props) {
  const { phase, rows, error: connectionError } = useSyncExternalStore(client.subscribe, client.getState);
  const row = rows.find(({ id }) => id === initialRow.id) ?? initialRow;
  const { pop } = useNavigation();
  const [choices, setChoices] = useState<SettingChoices>({});
  const [options, setOptions] = useState<LaunchOptions>();
  const [loadError, setLoadError] = useState<string>();
  const [isSaving, setIsSaving] = useState(false);
  const isBusy = useRef(false);
  const isLive = phase === "live";
  const current = row.settings;

  useEffect(() => {
    if (!isLive || options) return;
    client.loadLaunchOptions().then(setOptions, (cause) => setLoadError(toT3Error(cause).message));
  }, [client, isLive, options]);

  // Another provider replaces the session, which would end what runs or lose an open question.
  const isBound = row.canStop || mustWait(row);
  const models = options?.models.filter(({ instanceId }) => !isBound || instanceId === current?.selection.instanceId);
  const setup = current && models && resolveSettings(models, current, choices);

  async function save() {
    if (isBusy.current) return;
    if (!current || !setup) {
      await showToast({ style: Toast.Style.Failure, title: "Choose a model first" });
      return;
    }
    if (settingCommands(current, setup).length === 0) return pop();
    isBusy.current = true;
    setIsSaving(true);
    const toast = await showToast({ style: Toast.Style.Animated, title: "Saving…" });
    try {
      await client.changeSettings(row.id, current, setup);
      toast.style = Toast.Style.Success;
      toast.title = "Thread changed";
      pop();
    } catch (cause) {
      toast.style = Toast.Style.Failure;
      toast.title = "Not everything was saved";
      toast.message = toT3Error(cause).message;
    } finally {
      isBusy.current = false;
      setIsSaving(false);
    }
  }

  const notes = [
    !isLive && (connectionError?.message ?? "Connecting to T3 Code…"),
    !client.canRespond && "This connection can only read threads. Pair again to change them.",
    loadError,
    isBound &&
      "The agent is not done. Some changes only count from the next turn, and another provider can be chosen once it is done.",
  ].filter(Boolean);

  return (
    <Form
      navigationTitle={row.title}
      isLoading={isSaving || !isLive || (!options && !loadError)}
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Save" icon={Icon.Check} onSubmit={save} />
        </ActionPanel>
      }
    >
      {models && (
        <ModelFields
          models={models}
          setup={setup}
          choices={choices}
          onChoose={(change) => setChoices((before) => ({ ...before, ...change }))}
        />
      )}
      {notes.length > 0 && <Form.Description text={notes.join("\n\n")} />}
    </Form>
  );
}
