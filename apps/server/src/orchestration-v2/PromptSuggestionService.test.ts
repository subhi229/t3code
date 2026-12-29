import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { TextGenerationError } from "@t3tools/contracts/git";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import {
  makeMessage,
  makeProviderThread,
  makeRun,
  messageUpdatedEvent,
  providerThreadUpdatedEvent,
  runEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EventSink from "./EventSink.ts";
import * as PromptSuggestionService from "./PromptSuggestionService.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as ThreadViewers from "./ThreadViewers.ts";

const threadModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.1-codex" };
const suggestionModel = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-haiku-5-5",
};

const adapter = {
  instanceId: threadModel.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("provider execution is disabled in prompt suggestion tests"),
} as ProviderAdapter.ProviderAdapter["Service"];

type SettingsOverrides = NonNullable<Parameters<typeof ServerSettings.layerTest>[0]>;

/** Answers with the next reply and records what each paid request sent. */
function makeHarness(
  reply: (request: number) => Effect.Effect<string, TextGenerationError>,
  settings: SettingsOverrides = {},
) {
  const requests: Array<{ readonly prompt: string; readonly model: string }> = [];
  const textGeneration = TextGenerationOperations.fromRunner("Test", (request) =>
    Effect.suspend(() => {
      requests.push({ prompt: request.prompt, model: request.modelSelection.model });
      return reply(requests.length);
    }).pipe(
      Effect.flatMap((text) => TextGenerationOperations.decodeJsonReply(request, "Test", text)),
    ),
  );
  const serverSettings = {
    promptSuggestionsEnabled: true,
    promptSuggestionModelSelection: suggestionModel,
    ...settings,
  };
  const layer = Layer.mergeAll(
    ProviderReplayHarness.layerWithRegistry(
      { name: "prompt-suggestion" },
      ProviderAdapterRegistry.layerFromAdapters([adapter]),
      {
        databaseLayer: SqlitePersistence.layerMemory,
        runEffectWorker: false,
        textGeneration,
        settings: serverSettings,
      },
    ),
    ServerSettings.layerTest(serverSettings),
    ThreadViewers.layer,
    Layer.effect(
      ServerConfig.ServerConfig,
      ProviderReplayHarness.makeReplayServerConfig("prompt-suggestion"),
    ).pipe(Layer.provideMerge(NodeServices.layer)),
  );
  return { layer, requests };
}

const suggests = (suggestion: string) => () => Effect.succeed(JSON.stringify({ suggestion }));

function createThread(name: string) {
  return Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const threadId = ThreadId.make(name);
    yield* threads.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${name}:create`),
      threadId,
      projectId: ProjectId.make("project:prompt-suggestion"),
      title: "Thread",
      modelSelection: threadModel,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    return threadId;
  });
}

const openThread = (threadId: ThreadId) =>
  Effect.flatMap(ThreadViewers.ThreadViewers, (viewers) => viewers.view(threadId));

/** Records a run with one exchange, as a provider turn would. */
function recordRun(input: {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly ordinal?: number;
  readonly user?: string;
  readonly assistant?: string;
  readonly run?: Partial<OrchestrationV2Run>;
  readonly userMessage?: Partial<OrchestrationV2ConversationMessage>;
}) {
  return Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const ordinal = input.ordinal ?? 1;
    const providerThreadId = ProviderThreadId.make(`${input.threadId}:provider`);
    const run = makeRun(input.threadId, input.runId, DateTime.add(now, { seconds: ordinal }), {
      ordinal,
      modelSelection: threadModel,
      providerThreadId,
      userMessageId: MessageId.make(`${input.runId}:user`),
      ...input.run,
    });
    const message = (
      role: "user" | "assistant",
      text: string,
      overrides: Partial<OrchestrationV2ConversationMessage> = {},
    ) =>
      messageUpdatedEvent(
        `${input.runId}:${role}`,
        makeMessage(input.threadId, MessageId.make(`${input.runId}:${role}`), now, {
          runId: input.runId,
          role,
          text,
          ...overrides,
        }),
      );
    yield* eventSink.write({
      events: [
        providerThreadUpdatedEvent(
          `${input.runId}:provider-thread`,
          makeProviderThread(input.threadId, providerThreadId, now, {
            driver: adapter.driver,
            nativeThreadRef: { driver: adapter.driver, nativeId: "native", strength: "strong" },
            lastRunOrdinal: ordinal,
          }),
        ),
        runEvent(`${input.runId}:created`, "run.created", { ...run, status: "running" }),
        message("user", input.user ?? "add a toggle", input.userMessage),
        message("assistant", input.assistant ?? "Done. The tests still need a run."),
        runEvent(`${input.runId}:completed`, "run.updated", run),
      ],
    });
    return run;
  });
}

const announceAgain = (run: OrchestrationV2Run, eventId: string) =>
  Effect.flatMap(EventSink.EventSinkV2, (eventSink) =>
    eventSink.write({ events: [runEvent(eventId, "run.updated", run)] }),
  );

const shownSuggestion = (threadId: ThreadId) =>
  Effect.flatMap(ProviderSessionManager.ProviderSessionManagerV2, (sessions) =>
    sessions.subscribePromptSuggestion(threadId).pipe(
      Stream.filter((suggestion) => suggestion !== null),
      Stream.runHead,
      Effect.flatMap(Effect.fromOption),
    ),
  );

/** The request runs in a forked fiber, which starts once this one yields. */
const settle = Effect.yieldNow;

const currentSuggestion = (threadId: ThreadId) =>
  Effect.flatMap(ProviderSessionManager.ProviderSessionManagerV2, (sessions) =>
    sessions
      .subscribePromptSuggestion(threadId)
      .pipe(Stream.runHead, Effect.flatMap(Effect.fromOption)),
  );

describe("PromptSuggestionService", () => {
  it.effect("asks the chosen model once per reply, with only the end of the last exchange", () => {
    const harness = makeHarness(suggests("Run the tests"));
    return Effect.gen(function* () {
      const service = yield* PromptSuggestionService.make;
      yield* service.start();
      // Lets the listener subscribe; it starts at the latest event.
      yield* Effect.yieldNow;
      const threadId = yield* createThread("thread:open");
      yield* openThread(threadId);
      const runId = RunId.make("run:open");
      const run = yield* recordRun({
        threadId,
        runId,
        user: `OLD-USER${"u".repeat(1_500)}`,
        assistant: `OLD-REPLY${"r".repeat(4_000)}`,
      });

      assert.deepStrictEqual(yield* shownSuggestion(threadId), { runId, text: "Run the tests" });
      // Checkpoint capture announces a completed run again.
      yield* announceAgain(run, "run:open:again");
      yield* service.onRunCompleted(threadId, runId);
      yield* settle;

      assert.deepStrictEqual(
        harness.requests.map((request) => request.model),
        [suggestionModel.model],
      );
      const prompt = harness.requests[0]!.prompt;
      assert.include(prompt, "u".repeat(1_500));
      assert.include(prompt, "r".repeat(4_000));
      assert.notInclude(prompt, "OLD-USER");
      assert.notInclude(prompt, "OLD-REPLY");
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });

  it.effect.each<{
    readonly name: string;
    readonly open?: false;
    readonly settings?: SettingsOverrides;
    readonly run?: Partial<OrchestrationV2Run>;
    readonly userMessage?: Partial<OrchestrationV2ConversationMessage>;
    readonly queued?: true;
  }>([
    { name: "the thread is not open", open: false },
    {
      name: "the thread's own provider suggests",
      settings: { promptSuggestionModelSelection: null },
    },
    { name: "suggestions are off", settings: { promptSuggestionsEnabled: false } },
    {
      name: "the chosen provider is off for the project",
      settings: {
        projectSettingsOverrides: {
          [ProjectId.make("project:prompt-suggestion")]: {
            providerInstances: { [suggestionModel.instanceId]: { enabled: false } },
          },
        },
      },
    },
    { name: "the run failed", run: { status: "failed" } },
    {
      name: "no person sent the message",
      userMessage: { createdBy: "agent", creationSource: "provider" },
    },
    { name: "a follow-up is about to run", queued: true },
  ])("sends nothing when $name", ({ open, settings, run, userMessage, queued }) => {
    const harness = makeHarness(suggests("Run the tests"), settings);
    return Effect.gen(function* () {
      const service = yield* PromptSuggestionService.make;
      const threadId = yield* createThread("thread:quiet");
      if (open !== false) yield* openThread(threadId);
      const runId = RunId.make("run:quiet");
      yield* recordRun({
        threadId,
        runId,
        ...(run === undefined ? {} : { run }),
        ...(userMessage === undefined ? {} : { userMessage }),
      });
      if (queued) {
        const eventSink = yield* EventSink.EventSinkV2;
        const next = makeRun(threadId, RunId.make("run:queued"), yield* DateTime.now, {
          ordinal: 2,
          status: "queued",
        });
        yield* eventSink.write({ events: [runEvent("run:queued:created", "run.created", next)] });
      }

      yield* service.onRunCompleted(threadId, runId);
      yield* settle;

      assert.deepStrictEqual(harness.requests, []);
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });

  it.effect("a failed request shows nothing and is not retried on another model", () => {
    const asked = Deferred.makeUnsafe<void>();
    const harness = makeHarness((request) =>
      request === 1
        ? Deferred.succeed(asked, undefined).pipe(
            Effect.andThen(
              Effect.fail(
                new TextGenerationError({ operation: "generatePromptSuggestion", detail: "quota" }),
              ),
            ),
          )
        : Effect.succeed(JSON.stringify({ suggestion: "Run the tests" })),
    );
    return Effect.gen(function* () {
      const service = yield* PromptSuggestionService.make;
      const threadId = yield* createThread("thread:failed");
      yield* openThread(threadId);
      const first = RunId.make("run:failed:1");
      yield* recordRun({ threadId, runId: first });
      yield* service.onRunCompleted(threadId, first);
      yield* Deferred.await(asked);
      assert.isNull(yield* currentSuggestion(threadId));
      assert.lengthOf(harness.requests, 1);

      // The next reply gets a fresh attempt.
      const second = RunId.make("run:failed:2");
      yield* recordRun({ threadId, runId: second, ordinal: 2 });
      yield* service.onRunCompleted(threadId, second);
      assert.strictEqual((yield* shownSuggestion(threadId)).runId, second);
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });

  it.effect("a late update for an older reply does not cancel the newer request", () => {
    const asked = Deferred.makeUnsafe<void>();
    const answer = Deferred.makeUnsafe<void>();
    const harness = makeHarness(() =>
      Deferred.succeed(asked, undefined).pipe(
        Effect.andThen(Deferred.await(answer)),
        Effect.as(JSON.stringify({ suggestion: "Second" })),
      ),
    );
    return Effect.gen(function* () {
      const service = yield* PromptSuggestionService.make;
      const threadId = yield* createThread("thread:late");
      yield* openThread(threadId);
      const first = RunId.make("run:late:1");
      const second = RunId.make("run:late:2");
      yield* recordRun({ threadId, runId: first });
      yield* recordRun({ threadId, runId: second, ordinal: 2 });
      yield* service.onRunCompleted(threadId, second);
      yield* Deferred.await(asked);

      yield* service.onRunCompleted(threadId, first);
      yield* settle;
      yield* Deferred.succeed(answer, undefined);

      assert.deepStrictEqual(yield* shownSuggestion(threadId), { runId: second, text: "Second" });
      assert.lengthOf(harness.requests, 1);
    }).pipe(Effect.scoped, Effect.provide(harness.layer));
  });
});
