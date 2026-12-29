import { useAtomValue } from "@effect/atom-react";
import {
  createPromptSuggestionModelConfigAtom,
  promptSuggestionModelChoice,
  promptSuggestionModelSeed,
} from "@t3tools/client-runtime/prompt-suggestion-model";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import { msg } from "gt-i18n";

import { useMessages } from "../../i18n/messages.ts";
import { serverEnvironment } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { openModelPickerForDraft } from "../modelPicker/ModelPicker.tsx";
import { buildModelOptions, findModelOption } from "../modelPicker/modelOptions.ts";
import { ToggleRow, ValueRow } from "./controls.tsx";
import type { SettingsTarget } from "./EnvironmentPicker.tsx";
import type { ScopedMobileSettingsTarget } from "./scopedServerSettings.ts";
import { textGeneratorModels } from "./textGenerators.ts";

const suggestionModelConfigAtom = createPromptSuggestionModelConfigAtom({
  configValueAtom: serverEnvironment.configValueAtom,
  generatorModels: textGeneratorModels,
});

/** Off means each thread's own provider suggests, not the text generation model. */
export function SuggestionModelSection(props: {
  readonly targets: ReadonlyArray<ScopedMobileSettingsTarget<SettingsTarget>>;
  readonly disabled: boolean;
  readonly managedReason: string | undefined;
  readonly write: (patch: ServerSettingsPatch) => void;
}) {
  const m = useMessages();
  const environmentIds = props.targets.map(({ environment }) => environment.environmentId);
  const configAtom = suggestionModelConfigAtom(JSON.stringify(environmentIds));
  const config = useAtomValue(configAtom);
  const { enabled, model } = promptSuggestionModelChoice(
    props.targets.map(({ settings }) => settings),
  );
  const [environmentId] = environmentIds;
  const seed = config && promptSuggestionModelSeed(config);
  const option = findModelOption(config, buildModelOptions(config, model, null), model);
  const unavailable =
    model !== null &&
    config !== null &&
    !config.providers.some(({ instanceId }) => instanceId === model.instanceId);
  return (
    <GroupedSection
      {...(props.managedReason === undefined ? {} : { footer: props.managedReason })}
      problem={
        unavailable
          ? m(msg("The chosen model is unavailable, so nothing is suggested."))
          : undefined
      }
    >
      <ToggleRow
        title={m(msg("Suggestion model"))}
        description={
          enabled === false
            ? m(
                msg(
                  "Each thread's own provider suggests the next prompt. Turn this on to use one model for every thread, such as a cheaper one.",
                ),
              )
            : m(
                msg(
                  "This model suggests the next prompt in every thread, instead of the thread's own provider. It receives the end of your last message and of the reply. Each suggestion counts toward its usage.",
                ),
              )
        }
        value={enabled}
        disabled={props.disabled || (enabled !== true && seed === null)}
        onChange={(value) => props.write({ promptSuggestionModelSelection: value ? seed : null })}
      />
      {enabled === true && environmentId !== undefined ? (
        <ValueRow
          label={m(msg("Model"))}
          value={
            model === null
              ? m(msg({ context: "values differ across targets" })`Mixed`)
              : (option?.label ?? model.model)
          }
          chevron="right"
          disabled={props.disabled || !config?.providers.length}
          onPress={() =>
            openModelPickerForDraft({
              environmentId,
              configAtom,
              projectId: null,
              selection: model,
              runtimeMode: null,
              onSelectModel: (selection) =>
                props.write({ promptSuggestionModelSelection: selection }),
            })
          }
        />
      ) : null}
    </GroupedSection>
  );
}
