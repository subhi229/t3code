import { useNavigation } from "@react-navigation/native";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { useState } from "react";

import { buildModelOptions, groupByProvider } from "../../lib/modelOptions";
import { ThreadSettingsPickerScreen } from "../threads/ThreadSettingsSheet";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import {
  planMobileScopedSettingsPatch,
  resolveMobileSettingsTargets,
} from "./settings-scoped-server";
import { useSuggestionModel } from "./suggestionModel";
import { useSettingsWriter } from "./useSettingsWriter";

export function SettingsSuggestionModelRouteScreen() {
  const navigation = useNavigation();
  const targets = resolveMobileSettingsTargets(
    useSettingsEnvironmentFilter().selectedTargets,
    null,
  );
  const writeSettings = useSettingsWriter();
  const { config, model } = useSuggestionModel(targets);
  // Shown until the sheet closes, so a second change builds on one still being saved.
  const [picked, setPicked] = useState<ModelSelection | null>(null);
  const selected = picked ?? model;
  const options = buildModelOptions(config, selected, undefined, null, true).filter(
    ({ isHidden, selection }) =>
      !isHidden ||
      (selection.instanceId === selected?.instanceId && selection.model === selected.model),
  );
  const pick = (next: ModelSelection) => {
    setPicked(next);
    void writeSettings(
      targets,
      planMobileScopedSettingsPatch(targets, false, { promptSuggestionModelSelection: next }),
    );
  };
  return (
    <ThreadSettingsPickerScreen
      environmentId={targets[0]?.environment.environmentId ?? null}
      projectId={null}
      cwd={null}
      providerGroups={groupByProvider(options)}
      selectedModel={selected}
      prompt=""
      onPromptChange={() => {}}
      onSelectModel={(option) => pick(option.selection)}
      onUpdateOptionSelections={(selections) => {
        if (selected) pick({ ...selected, options: selections });
      }}
      runtimeMode={null}
      onClose={() => navigation.goBack()}
    />
  );
}
