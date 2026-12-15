import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  type OrchestrationV2TurnItem,
  NodeId,
  PlanId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  ThreadId,
  type OrchestrationV2PlanArtifact,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";

const threadId = ThreadId.make("thread:ingest-plan");
const instanceId = ProviderInstanceId.make("acp");
const originRunId = RunId.make("run:ingest-plan:origin");
const laterRunId = RunId.make("run:ingest-plan:later");

const plan: OrchestrationV2PlanArtifact = {
  id: PlanId.make("plan:ingest-plan"),
  threadId,
  runId: originRunId,
  nodeId: NodeId.make("node:ingest-plan"),
  status: "active",
  kind: "todo_list",
  steps: [{ id: "1", text: "Count to three", status: "running" }],
};

const layer = (() => {
  const database = SqlitePersistence.layerMemory;
  const stores = Layer.merge(
    EventStore.layer,
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer)),
  ).pipe(Layer.provide(database));
  const git = GitVcsDriver.layer.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "ingest-plan-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return ProviderEventIngestor.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        stores,
        EventSink.layer.pipe(Layer.provide(Layer.mergeAll(stores, database))),
        IdAllocator.layer,
        ThreadCommandExecutor.layer,
        ProviderInstanceRegistry.layerEmpty,
      ).pipe(Layer.provideMerge(git)),
    ),
  );
})();

const reportedBy = (runId: RunId) =>
  Effect.gen(function* () {
    const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
    const [event] = yield* ingestor.normalize({
      providerSessionId: ProviderSessionId.make("provider-session:ingest-plan"),
      providerInstanceId: instanceId,
      threadId,
      runId,
      event: { type: "plan.updated", driver: ProviderDriverKind.make("acp"), plan },
    });
    assert(event?.type === "plan.updated" && event.payload.kind === "todo_list");
    assert.equal(event.payload.runId, originRunId);
    return event.payload.reportedByRunId;
  });

const createThread = Effect.gen(function* () {
  const now = yield* DateTime.now;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  yield* eventSink.write({
    events: [
      {
        id: yield* idAllocator.allocate.event({ threadId }),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project:ingest-plan"),
          title: "Plan",
          providerInstanceId: instanceId,
          modelSelection: { instanceId, model: "test" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          branchPullRequest: null,
          activeOrderKey: null,
          activeProviderThreadId: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      },
    ],
  });
});

describe("ProviderEventIngestor updates", () => {
  it.effect("keeps epoch-scoped replies distinct around an at-prompt-start steer", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      yield* createThread;
      const driver = ProviderDriverKind.make("acp");
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: instanceId,
        threadId,
      });
      const runId = RunId.make("run:steer-reply-epoch");
      const steerMessageId = MessageId.make("message:steer-reply-epoch");
      const baseFields = {
        threadId,
        runId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        parentItemId: null,
        status: "completed" as const,
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      };
      const mkReply = (
        nativeId: string,
        text: string,
        ordinal: number,
      ): OrchestrationV2TurnItem => ({
        ...baseFields,
        id: idAllocator.derive.turnItemFromProviderItem({
          driver,
          nativeItemId: nativeId,
        }),
        nativeItemRef: { driver, nativeId, strength: "weak" },
        ordinal,
        type: "assistant_message",
        messageId: MessageId.make(`message:${nativeId}`),
        text,
        streaming: false,
        phase: "final_answer",
      });
      const first = mkReply("native-turn:1:assistant:message:reply-1", "First reply.", 0);
      const second = mkReply("native-turn:1:assistant:message:reply-1:steer:1", "Second reply.", 2);
      const steer: OrchestrationV2TurnItem = {
        ...baseFields,
        id: idAllocator.derive.userTurnItem({ messageId: steerMessageId }),
        nativeItemRef: null,
        ordinal: 1,
        type: "user_message",
        createdBy: "user",
        creationSource: "web",
        messageId: steerMessageId,
        inputIntent: "steer",
        text: "Steer",
        attachments: [],
      };
      const ingest = (event: ProviderAdapter.ProviderAdapterEvent) =>
        ingestor.ingestNormalized({
          providerSessionId,
          providerInstanceId: instanceId,
          threadId,
          event,
        });
      yield* ingest({ type: "turn_item.updated", driver, turnItem: first });
      yield* ingest({ type: "turn_item.updated", driver, turnItem: steer });
      yield* ingest({
        type: "steer.updated",
        driver,
        threadId,
        runId,
        messageId: steerMessageId,
        status: "pending",
      });
      yield* ingest({
        type: "steer.updated",
        driver,
        threadId,
        runId,
        messageId: steerMessageId,
        status: "completed",
        atPromptStart: true,
      });
      yield* ingest({ type: "turn_item.updated", driver, turnItem: second });

      const items = [...(yield* projectionStore.getThreadSnapshot(threadId)).projection.turnItems]
        .filter((i) => i.id === first.id || i.id === steer.id || i.id === second.id)
        .toSorted((a, b) => a.ordinal - b.ordinal);
      assert.deepEqual(
        items.map((i) => i.id),
        [first.id, steer.id, second.id],
      );
    }).pipe(Effect.provide(layer)),
  );

  it.effect("records the run that reported each todo list update", () =>
    Effect.gen(function* () {
      yield* createThread;
      assert.equal(yield* reportedBy(laterRunId), laterRunId);
      assert.equal(yield* reportedBy(originRunId), originRunId);
    }).pipe(Effect.provide(layer)),
  );
});
