import { useAtomValue } from "@effect/atom-react";
import {
  createPromptSuggestionModelConfigAtom,
  promptSuggestionModelChoice,
} from "@t3tools/client-runtime/prompt-suggestion-model";

import { serverEnvironment } from "../../state/server";
import type { ScopedMobileSettingsTarget } from "./settings-scoped-server";
import { textGeneratorModels } from "./textGenerators";

const suggestionModelConfigAtom = createPromptSuggestionModelConfigAtom({
  configValueAtom: serverEnvironment.configValueAtom,
  generatorModels: textGeneratorModels,
});

/** What the environments have picked, and the models that work on all of them. */
export function useSuggestionModel(targets: readonly ScopedMobileSettingsTarget[]) {
  const config = useAtomValue(
    suggestionModelConfigAtom(
      JSON.stringify(targets.map(({ environment }) => environment.environmentId)),
    ),
  );
  return { config, ...promptSuggestionModelChoice(targets.map(({ settings }) => settings)) };
}
