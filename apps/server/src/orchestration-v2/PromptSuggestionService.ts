import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { resolveTextGenerationSelectionEnabled } from "@t3tools/contracts/settings";
import {
  canSuggestPrompt,
  makeLatestPromptSampler,
  offerablePromptSuggestion,
} from "@t3tools/provider-core/server/promptSuggestion";
import { latestExecutedRun } from "@t3tools/shared/orchestrationV2ThreadError";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadViewers from "./ThreadViewers.ts";

const MAX_REMEMBERED_THREADS = 256;

/**
 * Predicts the next prompt with the model chosen in settings, in place of the thread's own
 * provider. Every prediction is a paid request, so a completed run gets at most one, and only
 * while someone has the thread open.
 */
export const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const viewers = yield* ThreadViewers.ThreadViewers;
  const sampleLatest = makeLatestPromptSampler(
    yield* Effect.scope,
    "orchestration-v2.prompt-suggestion-failed",
  );
  // An empty folder keeps project instructions out; a fixed one gives the CLIs a single history entry.
  const cwd = path.join(config.providerStatusCacheDir, "prompt-suggestion");
  const askedRuns = new Map<ThreadId, RunId>();

  const claim = (threadId: ThreadId, runId: RunId) => {
    askedRuns.delete(threadId);
    askedRuns.set(threadId, runId);
    for (const oldest of askedRuns.keys()) {
      if (askedRuns.size <= MAX_REMEMBERED_THREADS) break;
      askedRuns.delete(oldest);
    }
  };

  /** The finished exchange to predict from, or null when no person is about to answer it. */
  const readExchange = Effect.fn("PromptSuggestionService.readExchange")(function* (
    threadId: ThreadId,
    runId: RunId,
  ) {
    const { thread, runs, messages } = yield* projections.getThreadRecords(
      threadId,
      ["runs", "messages"],
      {
        runStatuses: ["queued"],
        includeLatestExecutedRun: true,
        messageRunIds: [runId],
        messageRoles: ["user", "assistant"],
      },
    );
    const run = latestExecutedRun(runs);
    if (run?.id !== runId || run.status !== "completed") return null;
    // The user already sent the next message; it starts as soon as this run settles.
    if (runs.some((queued) => queued.status === "queued" && queued.queueHeld !== true)) return null;
    const message = messages.findLast((candidate) => candidate.role === "user");
    const reply = messages.findLast((candidate) => candidate.role === "assistant");
    if (message === undefined || reply === undefined || reply.streaming) return null;
    const turn = {
      appThread: thread,
      message: { ...message, messageId: message.id },
      ...(run.restartContinuationOfRunId === undefined
        ? {}
        : { restartContinuationOfRunId: run.restartContinuationOfRunId }),
    };
    return canSuggestPrompt(turn) ? { turn, reply: reply.text } : null;
  });

  const onRunCompleted = Effect.fn("PromptSuggestionService.onRunCompleted")(
    function* (threadId: ThreadId, runId: RunId) {
      if (!viewers.isViewed(threadId) || askedRuns.get(threadId) === runId) return;
      const settings = yield* serverSettings.getSettings;
      const modelSelection = settings.promptSuggestionModelSelection;
      if (!settings.promptSuggestionsEnabled || modelSelection === null) return;
      const exchange = yield* readExchange(threadId, runId);
      if (exchange === null) return;
      const { turn, reply } = exchange;
      const { projectId } = turn.appThread;
      if (!resolveTextGenerationSelectionEnabled(settings, projectId, modelSelection.instanceId)) {
        return;
      }
      yield* fileSystem.makeDirectory(cwd, { recursive: true });
      claim(threadId, runId);
      yield* sampleLatest(
        threadId,
        Effect.gen(function* () {
          const { suggestion } = yield* textGeneration.generatePromptSuggestion({
            cwd,
            message: turn.message.text,
            reply,
            modelSelection,
            projectId,
          });
          const text = offerablePromptSuggestion(turn, suggestion);
          if (text !== null) yield* sessions.publishPromptSuggestion(threadId, { runId, text });
        }),
      );
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("prompt suggestion skipped", { threadId, cause }),
        ),
      ),
  );

  const start = Effect.fn("PromptSuggestionService.start")(function* () {
    yield* forkParked(
      Stream.runForEach(orchestrator.streamReactorEvents("lifecycle"), (event) =>
        event.type === "run.updated" && event.payload.status === "completed"
          ? onRunCompleted(event.threadId, event.payload.id)
          : Effect.void,
      ),
    );
  });

  return { onRunCompleted, start };
});
