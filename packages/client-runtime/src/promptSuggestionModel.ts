import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER,
  type ModelCapabilities,
} from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  isProviderTextGenerationCapable,
  type ServerConfig,
  type ServerProvider,
} from "@t3tools/contracts/server";
import {
  type ServerSettings,
  type TextGeneratorConfig,
  type TextGeneratorModel,
  textGeneratorForSelection,
} from "@t3tools/contracts/settings";
import { findProviderModel, isProviderRunnable } from "@t3tools/shared/listedModels";
import * as Equal from "effect/Equal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import {
  type createTextGeneratorModelAtoms,
  textGeneratorBrand,
  textGeneratorDisplayName,
  textGeneratorLogo,
  textGeneratorModelsKey,
  textGeneratorProvider,
} from "./textGenerators.ts";

type GeneratorModels = AsyncResult.AsyncResult<ReadonlyArray<TextGeneratorModel>, unknown>;

const enabledTextGenerators = ({ textGenerators }: Pick<ServerSettings, "textGenerators">) =>
  Object.entries(textGenerators).flatMap(([id, config]) =>
    config.enabled ? [{ id: ProviderInstanceId.make(id), config }] : [],
  );

/** Phones draw a service with its provider's logo. */
function phoneDriver(config: TextGeneratorConfig) {
  const logo = textGeneratorLogo(config);
  return logo === null ? textGeneratorBrand(config) : ProviderDriverKind.make(logo);
}

/** A suggestion has no prompt of the user's to put an effort such as ultrathink in. */
function withoutPromptEfforts(capabilities: ModelCapabilities | null): ModelCapabilities | null {
  if (!capabilities?.optionDescriptors) return capabilities;
  return {
    ...capabilities,
    optionDescriptors: capabilities.optionDescriptors.map((descriptor) => {
      if (descriptor.type !== "select" || !descriptor.promptInjectedValues) return descriptor;
      const { promptInjectedValues, ...rest } = descriptor;
      return {
        ...rest,
        options: descriptor.options.filter(({ id }) => !promptInjectedValues.includes(id)),
      };
    }),
  };
}

/** The providers that can write a suggestion. A text generator replaces one with its id. */
const suggestingProviders = (config: ServerConfig) =>
  config.providers.filter(
    (provider) =>
      isProviderTextGenerationCapable(provider) &&
      isProviderRunnable(config, null, provider) &&
      textGeneratorForSelection(config.settings, provider.instanceId) === undefined,
  );

const suggestingModels = ({ models }: ServerProvider) =>
  models.filter((model) => model.supportsTextGeneration !== false);

/**
 * The first environment's config with only what can write a suggestion on every one of them, its
 * text generators among the providers, so a phone's model picker lists it like a thread's models.
 * `generatorModels` holds that environment's lists, in `textGenerators` order.
 */
export function promptSuggestionModelConfig(
  configs: ReadonlyArray<ServerConfig>,
  generatorModels: ReadonlyArray<GeneratorModels>,
): ServerConfig | null {
  const [first, ...others] = configs;
  if (first === undefined) return null;
  const otherProviders = others.map(suggestingProviders);
  const providers = suggestingProviders(first).flatMap((provider): ServerProvider[] => {
    const elsewhere = otherProviders.map((candidates) =>
      candidates.find(
        ({ instanceId, driver }) =>
          instanceId === provider.instanceId && driver === provider.driver,
      ),
    );
    const models = suggestingModels(provider).filter(({ slug }) =>
      elsewhere.every((other) => {
        const model = other && findProviderModel(other, slug);
        return model !== undefined && model.supportsTextGeneration !== false;
      }),
    );
    return models.length === 0
      ? []
      : [
          {
            ...provider,
            models: models.map((model) => ({
              ...model,
              capabilities: withoutPromptEfforts(model.capabilities),
            })),
          },
        ];
  });
  const { promptSuggestionModelSelection, textGenerationModelSelection } = first.settings;
  const generators = enabledTextGenerators(first.settings).flatMap(({ id, config }, index) => {
    const everywhere = others.every(({ settings }) => {
      const other = textGeneratorForSelection(settings, id);
      return other?.enabled && other.kind === config.kind && other.baseUrl === config.baseUrl;
    });
    if (!everywhere) return [];
    const generator = textGeneratorProvider(
      id,
      config,
      generatorModels[index] ?? AsyncResult.initial(),
      [promptSuggestionModelSelection, textGenerationModelSelection],
    );
    return [{ ...generator, driver: phoneDriver(config) }];
  });
  // The policy has been applied, and it doesn't know a text generator's driver.
  const { managedPolicy: _applied, ...config } = first;
  return {
    ...config,
    providers: [...providers, ...generators],
    settings: {
      ...first.settings,
      providerInstances: {
        ...first.settings.providerInstances,
        // Also names a chosen one that is off or missing elsewhere, which isn't offered.
        ...Object.fromEntries(
          Object.entries(first.settings.textGenerators).map(([id, generator]) => [
            id,
            {
              driver: phoneDriver(generator),
              displayName: textGeneratorDisplayName(generator),
              enabled: generator.enabled,
            },
          ]),
        ),
      },
    },
  };
}

/** `promptSuggestionModelConfig` for a JSON array of environment ids. */
export function createPromptSuggestionModelConfigAtom(options: {
  readonly configValueAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerConfig | null>;
  readonly generatorModels: Pick<
    ReturnType<typeof createTextGeneratorModelAtoms<unknown>>,
    "modelsAtom"
  >;
}) {
  return Atom.family((environmentIds: string) =>
    Atom.make((get) => {
      const ids = JSON.parse(environmentIds) as ReadonlyArray<EnvironmentId>;
      const configs = ids.map((id) => get(options.configValueAtom(id)));
      const [environmentId] = ids;
      const [first] = configs;
      if (environmentId === undefined || !first || !configs.every((config) => config !== null)) {
        return null;
      }
      return promptSuggestionModelConfig(
        configs,
        enabledTextGenerators(first.settings).map(({ id, config }) =>
          get(
            options.generatorModels.modelsAtom(textGeneratorModelsKey(environmentId, id, config)),
          ),
        ),
      );
    }).pipe(Atom.withLabel(`prompt-suggestion-models:${environmentIds}`)),
  );
}

/**
 * The model that turning the setting on starts from: the text generation model when it is offered,
 * else the first provider's cheap model.
 */
export function promptSuggestionModelSeed({
  providers,
  settings,
}: Pick<ServerConfig, "providers" | "settings">): ModelSelection | null {
  const preferred = settings.textGenerationModelSelection;
  const chosen = providers.find(({ instanceId }) => instanceId === preferred.instanceId);
  if (chosen && findProviderModel(chosen, preferred.model)) return preferred;
  for (const provider of chosen ? [chosen, ...providers] : providers) {
    const cheap = DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[provider.driver];
    const model =
      (cheap === undefined ? undefined : findProviderModel(provider, cheap)) ??
      provider.models.find(({ isDefault }) => isDefault) ??
      provider.models[0];
    if (model) return { instanceId: provider.instanceId, model: model.slug };
  }
  return null;
}

/** What the environments share: `enabled` is null when they differ, and so is `model`. */
export function promptSuggestionModelChoice(
  settings: ReadonlyArray<Pick<ServerSettings, "promptSuggestionModelSelection">>,
): { readonly enabled: boolean | null; readonly model: ModelSelection | null } {
  const models = settings.map(
    ({ promptSuggestionModelSelection }) => promptSuggestionModelSelection,
  );
  const model = models[0] ?? null;
  const enabled = model !== null;
  return {
    enabled: models.every((other) => (other !== null) === enabled) ? enabled : null,
    model: models.every((other) => Equal.equals(other, model)) ? model : null,
  };
}
