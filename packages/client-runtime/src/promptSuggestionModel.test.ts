import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it } from "vite-plus/test";

import {
  promptSuggestionModelChoice,
  promptSuggestionModelConfig,
  promptSuggestionModelSeed,
} from "./promptSuggestionModel.ts";

const codex = ProviderInstanceId.make("codex");
const claude = ProviderInstanceId.make("claudeAgent");
const ollama = ProviderInstanceId.make("ollama");

const provider = (
  instanceId: ProviderInstanceId,
  models: ReadonlyArray<Record<string, unknown>>,
  extra: Record<string, unknown> = {},
) => ({
  instanceId,
  driver: instanceId,
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  models: models.map((model) => ({ isCustom: false, capabilities: null, ...model })),
  ...extra,
});

const config = (
  providers: ReadonlyArray<ReturnType<typeof provider>>,
  settings: Record<string, unknown> = {},
) =>
  ({ providers, settings: { ...DEFAULT_SERVER_SETTINGS, ...settings } }) as unknown as ServerConfig;

const localModels = (baseUrl: string) => ({
  textGenerators: {
    [ollama]: { kind: "openaiCompatible", baseUrl, apiKey: "", enabled: true, label: "Ollama" },
  },
});

const listed = (result: ServerConfig | null) =>
  result?.providers.map(({ instanceId, models }) => [instanceId, models.map(({ slug }) => slug)]);

describe("promptSuggestionModelConfig", () => {
  it("offers only models that can write text on every selected environment", () => {
    const laptop = config([
      provider(codex, [
        { slug: "small" },
        { slug: "laptop-only" },
        { slug: "chat-only", supportsTextGeneration: false },
      ]),
      provider(claude, [{ slug: "haiku" }]),
    ]);
    const desktop = config([
      provider(codex, [{ slug: "small" }, { slug: "chat-only" }]),
      provider(claude, [{ slug: "haiku" }], { auth: { status: "unauthenticated" } }),
    ]);

    expect(listed(promptSuggestionModelConfig([laptop], []))).toEqual([
      [codex, ["small", "laptop-only"]],
      [claude, ["haiku"]],
    ]);
    expect(listed(promptSuggestionModelConfig([laptop, desktop], []))).toEqual([
      [codex, ["small"]],
    ]);
  });

  it("lists a text generator only where every environment reaches the same service", () => {
    const local = config([], localModels("http://localhost:11434/v1"));
    const other = config([], localModels("http://localhost:1234/v1"));
    const models = [AsyncResult.success([{ id: "qwen", name: "Qwen" }])];

    const offered = promptSuggestionModelConfig([local, local], models);
    expect(listed(offered)).toEqual([[ollama, ["qwen"]]]);
    // The phone pickers drop providers that the settings leave off.
    expect(offered?.settings.providerInstances[ollama]?.enabled).toBe(true);
    expect(listed(promptSuggestionModelConfig([local, other], models))).toEqual([]);
  });

  it("still names a text generator it cannot offer", () => {
    const { textGenerators } = localModels("http://localhost:11434/v1");
    const off = config([], {
      textGenerators: { [ollama]: { ...textGenerators[ollama], enabled: false } },
    });

    const offered = promptSuggestionModelConfig([off], []);
    expect(listed(offered)).toEqual([]);
    expect(offered?.settings.providerInstances[ollama]).toEqual({
      driver: "ollama",
      displayName: "Ollama",
      enabled: false,
    });
  });
});

describe("promptSuggestionModelSeed", () => {
  const seed = (providers: ReturnType<typeof provider>[], chosen: ModelSelection) => {
    const offered = promptSuggestionModelConfig(
      [config(providers, { textGenerationModelSelection: chosen })],
      [],
    );
    return offered && promptSuggestionModelSeed(offered);
  };

  it("starts from the text generation model, else a provider's cheap model", () => {
    const providers = [
      provider(claude, [
        { slug: "claude-opus-5-6", isDefault: true },
        { slug: "claude-haiku-5-5" },
      ]),
    ];
    const opus = { instanceId: claude, model: "claude-opus-5-6" };

    expect(seed(providers, opus)).toEqual(opus);
    expect(seed(providers, { instanceId: codex, model: "missing" })).toEqual({
      instanceId: claude,
      model: "claude-haiku-5-5",
    });
    expect(seed([], opus)).toBeNull();
  });
});

describe("promptSuggestionModelChoice", () => {
  it("tells one shared model from different ones", () => {
    const haiku = () => ({
      promptSuggestionModelSelection: { instanceId: claude, model: "haiku" },
    });
    const small = { promptSuggestionModelSelection: { instanceId: codex, model: "small" } };
    const off = { promptSuggestionModelSelection: null };

    expect(promptSuggestionModelChoice([haiku(), haiku()])).toEqual({
      enabled: true,
      model: { instanceId: claude, model: "haiku" },
    });
    expect(promptSuggestionModelChoice([haiku(), small])).toEqual({ enabled: true, model: null });
    expect(promptSuggestionModelChoice([haiku(), off])).toEqual({ enabled: null, model: null });
    expect(promptSuggestionModelChoice([off, off])).toEqual({ enabled: false, model: null });
  });
});
