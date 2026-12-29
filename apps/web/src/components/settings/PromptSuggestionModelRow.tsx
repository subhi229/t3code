import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { T, useGT } from "gt-react";

import {
  getTextGenerationModelOptionsByInstance,
  resolveAppModelSelectionState,
} from "../../modelSelection";
import { useEnvironmentProvidersIgnoringCheckedAt } from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { useTextGenerationTargets } from "../../textGenerators";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME, SettingsRow } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { separateModelSeed, useScopedModelDisabledReason } from "./useScopedModelAvailability";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

/** Unlike the other separate models, off means each thread's own provider, not the text generation model. */
export function PromptSuggestionModelRow() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const { environment, targets: scopeTargets, target } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const environmentId = environment?.environmentId ?? null;
  const environmentProviders =
    (environment?.serverConfig
      ? providersByEnvironment.get(environment.environmentId)
      : undefined) ?? EMPTY_SERVER_PROVIDERS;
  const { providers, entries } = useTextGenerationTargets({
    environmentId,
    settings,
    providers: environmentProviders.filter((provider) => provider.supportsTextGeneration !== false),
    projectId: null,
    selections: [settings.promptSuggestionModelSelection, settings.textGenerationModelSelection],
  });
  const chosen = settings.promptSuggestionModelSelection;
  const selection = chosen ?? resolveAppModelSelectionState(settings, providers);
  const hasProvider = entries.some((entry) => entry.enabled && entry.isAvailable);
  const chosenEntry = entries.find(
    (entry) => entry.instanceId === selection.instanceId && entry.enabled && entry.isAvailable,
  );
  const modelDisabledReason = useScopedModelDisabledReason(
    "promptSuggestionModelSelection",
    settings,
    entries,
  );
  const setModel = (next: ModelSelection) => {
    const reason = modelDisabledReason(next.instanceId, next.model);
    if (reason) {
      toastManager.add({
        type: "error",
        title: gt`Suggestion model not saved`,
        description: reason,
      });
      return;
    }
    updateSettings({ promptSuggestionModelSelection: next });
  };
  return (
    <SettingsRow
      serverScoped
      settingKeys={["promptSuggestionModelSelection"]}
      {...setting("prompt-suggestion-model")}
      description={
        chosen === null
          ? gt`Each thread's own provider suggests the next prompt. Turn this on to use one model for every thread, such as a cheaper one.`
          : gt`This model suggests the next prompt in every thread, instead of the thread's own provider. It receives the end of your last message and of the reply. Each suggestion counts toward its usage.`
      }
      status={
        chosen !== null && !chosenEntry ? (
          <T>The chosen model is unavailable, so nothing is suggested.</T>
        ) : null
      }
      control={
        <div className="flex min-w-0 flex-wrap items-center gap-2 @min-[32rem]/settings-row:justify-end">
          {chosen !== null && hasProvider ? (
            <ProviderModelPicker
              environmentId={environmentId}
              activeInstanceId={selection.instanceId}
              model={selection.model}
              lockedProvider={null}
              instanceEntries={entries}
              modelOptionsByInstance={getTextGenerationModelOptionsByInstance(
                settings,
                providers,
                selection.instanceId,
                selection.model,
              )}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              settingLabel={gt`Suggestion model`}
              getModelDisabledReason={modelDisabledReason}
              onInstanceModelChange={(instanceId, model) =>
                setModel(pickModelSelection(selection, instanceId, model))
              }
            />
          ) : null}
          {chosen !== null && chosenEntry ? (
            <TraitsPicker
              provider={chosenEntry.driverKind}
              models={chosenEntry.models}
              model={selection.model}
              modelOptions={selection.options ?? []}
              allowPromptInjectedEffort={false}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              onModelOptionsChange={(options) =>
                setModel(createModelSelection(selection.instanceId, selection.model, options))
              }
            />
          ) : null}
          <Switch
            checked={chosen !== null}
            disabled={chosen === null && !hasProvider}
            onCheckedChange={(checked) =>
              updateSettings({
                promptSuggestionModelSelection: checked
                  ? separateModelSeed({
                      key: "promptSuggestionModelSelection",
                      targets: scopeTargets,
                      source: target,
                      settings,
                      providers,
                      entries,
                      preferred: selection,
                    })
                  : null,
              })
            }
            aria-label={gt`Use one suggestion model for every thread`}
          />
        </div>
      }
    />
  );
}
