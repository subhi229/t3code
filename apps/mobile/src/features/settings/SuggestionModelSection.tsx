import { useNavigation } from "@react-navigation/native";
import { promptSuggestionModelSeed } from "@t3tools/client-runtime/prompt-suggestion-model";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { ListRow } from "../../components/ui/ListRow";
import { buildModelOptions } from "../../lib/modelOptions";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import type { ScopedMobileSettingsTarget } from "./settings-scoped-server";
import { useSuggestionModel } from "./suggestionModel";

/** Off means each thread's own provider suggests, not the text generation model. */
export function SuggestionModelSection(props: {
  readonly targets: readonly ScopedMobileSettingsTarget[];
  readonly disabled: boolean;
  readonly managedReason: string | undefined;
  readonly write: (patch: ServerSettingsPatch) => void;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { config, enabled, model } = useSuggestionModel(props.targets);
  const seed = config && promptSuggestionModelSeed(config);
  const option = buildModelOptions(config, model, undefined, null).find(
    ({ selection }) =>
      selection.instanceId === model?.instanceId && selection.model === model.model,
  );
  const unavailable =
    model !== null &&
    config !== null &&
    !config.providers.some(({ instanceId }) => instanceId === model.instanceId);
  return (
    <SettingsSection
      footer={props.managedReason}
      problem={
        unavailable ? gt`The chosen model is unavailable, so nothing is suggested.` : undefined
      }
    >
      <SettingsSwitchRow
        icon="robot"
        label={gt`Suggestion model`}
        subtitle={
          enabled === false
            ? gt`Each thread's own provider suggests the next prompt. Turn this on to use one model for every thread, such as a cheaper one.`
            : gt`This model suggests the next prompt in every thread, instead of the thread's own provider. It receives the end of your last message and of the reply. Each suggestion counts toward its usage.`
        }
        value={enabled}
        disabled={props.disabled || (enabled !== true && seed === null)}
        onValueChange={(value) =>
          props.write({ promptSuggestionModelSelection: value ? seed : null })
        }
      />
      {enabled === true ? (
        <ListRow
          leading={
            <View className="size-6 items-center justify-center">
              {option ? <ProviderIcon provider={option.providerDriver} size={20} /> : null}
            </View>
          }
          label={gt`Model`}
          description={
            model === null
              ? gt({ context: "values differ across targets" })`Mixed`
              : (option?.label ?? model.model)
          }
          disabled={props.disabled || !config?.providers.length}
          onPress={() => navigation.navigate("SettingsSuggestionModel")}
        />
      ) : null}
    </SettingsSection>
  );
}
