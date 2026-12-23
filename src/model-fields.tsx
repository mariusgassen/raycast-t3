import { Form } from "@raycast/api";
import type { InteractionMode, Model, ModelOption, RuntimeMode, SettingChoices, SettingsSetup } from "./t3";

/** T3's own labels. */
const ACCESS: Record<RuntimeMode, { readonly title: string; readonly info: string }> = {
  "approval-required": { title: "Supervised", info: "Ask before commands and file changes." },
  "auto-accept-edits": { title: "Auto-accept edits", info: "Auto-approve edits, ask before other actions." },
  auto: { title: "Auto", info: "Supported providers approve routine actions; others still ask." },
  "full-access": { title: "Full access", info: "Allow commands and edits without prompts." },
};

interface ModelFieldsProps {
  readonly models: readonly Model[];
  /** Undefined while the current model is not on offer. */
  readonly setup: Omit<SettingsSetup, "selection"> | undefined;
  readonly choices: SettingChoices;
  readonly onChoose: (change: SettingChoices) => void;
}

/** Model, its own options, mode and access: the same for new and existing threads. */
export function ModelFields({ models, setup, choices, onChoose }: ModelFieldsProps) {
  // Raycast also reports values a form sets itself, which must not count as a choice.
  const choose = <T,>(shown: T, next: T, change: SettingChoices) => {
    if (next !== shown) onChoose(change);
  };
  const providers = [...new Set(models.map(({ provider }) => provider))];
  const modelKey = setup?.model.key ?? "";
  return (
    <>
      <Form.Dropdown
        id="model"
        title="Model"
        value={modelKey}
        onChange={(next) => choose(modelKey, next, { modelKey: next || undefined, options: {} })}
      >
        {!setup && <Form.Dropdown.Item value="" title="Not available, choose another" />}
        {providers.map((provider) => (
          <Form.Dropdown.Section key={provider} title={provider}>
            {models
              .filter((model) => model.provider === provider)
              .map(({ key, name }) => (
                <Form.Dropdown.Item key={key} value={key} title={name} />
              ))}
          </Form.Dropdown.Section>
        ))}
      </Form.Dropdown>
      {setup?.model.options.map((option) => (
        <OptionField
          key={`${modelKey}:${option.id}`}
          id={`option:${modelKey}:${option.id}`}
          option={option}
          value={setup.values[option.id]}
          onChange={(value) =>
            choose(setup.values[option.id], value, { options: { ...choices.options, [option.id]: value } })
          }
        />
      ))}
      {setup?.model.canPlan && (
        <Form.Dropdown
          id="mode"
          title="Mode"
          value={setup.interactionMode}
          onChange={(next) => choose<string>(setup.interactionMode, next, { interactionMode: next as InteractionMode })}
        >
          <Form.Dropdown.Item value="default" title="Build" />
          <Form.Dropdown.Item value="plan" title="Plan" />
        </Form.Dropdown>
      )}
      {setup && (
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
      )}
    </>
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
