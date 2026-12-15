import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  MessageId,
  PlanId,
  RunId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2ThreadProjection,
  type UsageSessionRequest,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import type { TimelineRequestHopRowData } from "./components/chat/TimelineRequestHop.logic";
import type { MessagesTimelineRowsInput } from "./components/chat/MessagesTimeline.logic";
import type { TimelineWorkEntry } from "./components/chat/timelineRowContext";
import {
  deriveTimelineEntriesFromVisibleTurnItems,
  type TimelineEntry,
  type WorkLogEntry,
} from "./session-logic";
import type { ChatMessage, Thread } from "./types";

const DEFAULT_TIMESTAMP = "2026-01-01T00:00:00.000Z";
const DEFAULT_BACKGROUND_ITEM_TIMESTAMP = "2026-11-09T00:00:00Z";

export type ThreadFixtureOverrides = Partial<Thread> & {
  readonly messages?: ReadonlyArray<ChatMessage>;
  readonly proposedPlans?: ReadonlyArray<unknown>;
};

export function makeThreadProjectionFixture(): OrchestrationV2ThreadProjection {
  const now = DateTime.makeUnsafe(DEFAULT_TIMESTAMP);
  const id = ThreadId.make("thread-test");
  const providerInstanceId = ProviderInstanceId.make("codex");
  return {
    thread: {
      id,
      projectId: ProjectId.make("project-test"),
      title: "Thread",
      providerInstanceId,
      modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { rootThreadId: id, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "web",
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: now,
  };
}

export function makeThreadFixture(overrides: ThreadFixtureOverrides = {}): Thread {
  const environmentId = overrides.environmentId ?? EnvironmentId.make("environment-test");
  const id = overrides.id ?? ThreadId.make("thread-test");
  const projectId = overrides.projectId ?? ProjectId.make("project-test");
  const providerInstanceId =
    overrides.providerInstanceId ??
    overrides.modelSelection?.instanceId ??
    ProviderInstanceId.make("codex");
  const modelSelection = overrides.modelSelection ?? {
    instanceId: providerInstanceId,
    model: "gpt-5.4",
  };
  const createdAt = DateTime.makeUnsafe(DEFAULT_TIMESTAMP);
  const updatedAt = DateTime.makeUnsafe(DEFAULT_TIMESTAMP);
  const archivedAt =
    overrides.archivedAt === null || overrides.archivedAt === undefined
      ? null
      : DateTime.makeUnsafe(overrides.archivedAt);
  const deletedAt =
    overrides.deletedAt === null || overrides.deletedAt === undefined
      ? null
      : DateTime.makeUnsafe(overrides.deletedAt);
  const shell = presentThreadShell(environmentId, {
    id,
    projectId,
    title: overrides.title ?? "Thread",
    providerInstanceId,
    modelSelection,
    runtimeMode: overrides.runtimeMode ?? "full-access",
    interactionMode: overrides.interactionMode ?? "default",
    branch: overrides.branch ?? null,
    worktreePath: overrides.worktreePath ?? null,
    activeProviderThreadId: overrides.activeProviderThreadId ?? null,
    lineage: overrides.lineage ?? {
      rootThreadId: id,
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: overrides.forkedFrom ?? null,
    createdBy: "user",
    creationSource: "web",
    latestRunId: overrides.latestRun?.runId ?? null,
    activeRunId: overrides.runtime?.activeRunId ?? null,
    status: overrides.runtime?.status ?? "idle",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt:
      overrides.latestUserMessageAt === null || overrides.latestUserMessageAt === undefined
        ? null
        : DateTime.makeUnsafe(overrides.latestUserMessageAt),
    hasActionableProposedPlan: overrides.hasActionableProposedPlan ?? false,
    itemCount: overrides.itemCount ?? 0,
    visibleItemCount: overrides.visibleItemCount ?? 0,
    createdAt,
    updatedAt,
    archivedAt,
    settledOverride: overrides.settledOverride ?? null,
    settledAt:
      overrides.settledAt === null || overrides.settledAt === undefined
        ? null
        : DateTime.makeUnsafe(overrides.settledAt),
    deletedAt,
  });

  return { ...shell, ...overrides };
}

export function makeStreamingTimelineFixture(text = "") {
  const threadId = ThreadId.make("streaming-thread");
  const runId = RunId.make("live-run");
  const historyRunId = RunId.make("history-run");
  const time = (second: number) => new Date(Date.UTC(2026, 8, 4, 0, 0, second)).toISOString();
  const base = (id: string, run: typeof runId, second: number) => ({
    id: TurnItemId.make(id),
    threadId,
    runId: run,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: second,
    status: "completed" as const,
    title: null,
    startedAt: DateTime.makeUnsafe(time(second)),
    completedAt: DateTime.makeUnsafe(time(second)),
    updatedAt: DateTime.makeUnsafe(time(second)),
  });
  const items: OrchestrationV2TurnItem[] = [
    {
      ...base("history-user-item", historyRunId, 0),
      type: "user_message",
      messageId: MessageId.make("history-user"),
      text: "Inspect",
      attachments: [],
      inputIntent: "turn_start",
      createdBy: "user",
      creationSource: "web",
    },
    {
      ...base("history-work", historyRunId, 1),
      type: "command_execution",
      status: "failed",
      input: "vp test",
      output: "Test failed",
      exitCode: 1,
    },
    {
      ...base("history-assistant-item", historyRunId, 3),
      type: "assistant_message",
      messageId: MessageId.make("history-assistant"),
      text: "Done",
      streaming: false,
      updatedAt: DateTime.makeUnsafe(time(4)),
    },
    {
      ...base("live-user-item", runId, 5),
      type: "user_message",
      messageId: MessageId.make("live-user"),
      text: "Continue",
      attachments: [],
      inputIntent: "turn_start",
      createdBy: "user",
      creationSource: "web",
    },
    {
      ...base("live-work", runId, 6),
      type: "dynamic_tool",
      toolName: "read_file",
      input: { path: "/repo/src/index.ts" },
      output: "Contents",
    },
    {
      ...base("live-assistant-item", runId, 7),
      type: "assistant_message",
      messageId: MessageId.make("live-assistant"),
      text,
      streaming: true,
      status: "running",
      completedAt: null,
    },
  ];
  const visibleTurnItems: OrchestrationV2ProjectedTurnItem[] = items.map((item, position) => ({
    position,
    visibility: "local",
    sourceThreadId: threadId,
    sourceItemId: item.id,
    item,
  }));
  return { threadId, runId, historyRunId, visibleTurnItems, time, base };
}

/** The streaming fixture, ending in streaming thinking or a streaming plan instead of assistant text. */
export function makeStreamingWorkTimelineFixture(kind: "reasoning" | "proposed_plan") {
  const fixture = makeStreamingTimelineFixture();
  const live = {
    ...fixture.base("live-streaming", fixture.runId, 7),
    status: "running" as const,
    completedAt: null,
  };
  const streamingItem: OrchestrationV2TurnItem =
    kind === "proposed_plan"
      ? {
          ...live,
          type: "proposed_plan",
          planId: PlanId.make("live-plan"),
          markdown: "",
          streaming: true,
        }
      : { ...live, type: "reasoning", text: "", streaming: true };
  const visibleTurnItems = fixture.visibleTurnItems.map((row) =>
    row.item.id === "live-assistant-item"
      ? { ...row, sourceItemId: streamingItem.id, item: streamingItem }
      : row,
  );
  return { ...fixture, visibleTurnItems, streamingItemId: streamingItem.id };
}

/** One coalesced provider flush: only the streamed text and `updatedAt` change. */
export function withStreamedText(
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  itemId: string,
  text: string,
  updatedAt: string,
): OrchestrationV2ProjectedTurnItem[] {
  return rows.map((row) => {
    if (row.item.id !== itemId) return row;
    const updated = DateTime.makeUnsafe(updatedAt);
    return {
      ...row,
      item:
        row.item.type === "proposed_plan"
          ? { ...row.item, markdown: text, updatedAt: updated }
          : row.item.type === "reasoning"
            ? { ...row.item, text, updatedAt: updated }
            : row.item,
    };
  });
}

export type ProjectedTurnItemSeed = Partial<OrchestrationV2ProjectedTurnItem["item"]> & {
  readonly id: TurnItemId;
  readonly type: OrchestrationV2TurnItem["type"];
};

export interface ProjectedTurnItemOptions {
  readonly source: OrchestrationV2ProjectedTurnItem;
  readonly runId: RunId;
  readonly ordinal: number;
  readonly item: ProjectedTurnItemSeed;
  /** Defaults to the source row's thread, which is where every fixture row comes from. */
  readonly threadId?: ThreadId;
  /** Off for tests whose assistant items intentionally carry no derived message id. */
  readonly deriveAssistantMessageId?: boolean;
}

/** One row of a synthesized turn, shaped exactly like a decoded projection row. */
export function makeProjectedTurnItem(
  options: ProjectedTurnItemOptions,
): OrchestrationV2ProjectedTurnItem {
  const { source, item } = options;
  return {
    ...source,
    position: options.ordinal,
    sourceItemId: item.id,
    item: {
      ...source.item,
      threadId: options.threadId ?? source.item.threadId,
      runId: options.runId,
      ordinal: options.ordinal,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      status: "completed",
      ...(options.deriveAssistantMessageId !== false && item.type === "assistant_message"
        ? { messageId: MessageId.make(`msg-${item.id}`) }
        : {}),
      ...item,
    },
  } as OrchestrationV2ProjectedTurnItem;
}

/** Binds the shared source/run once so call sites keep their `(ordinal, item)` shape. */
export function projectedTurnItemFactory(
  options: Omit<ProjectedTurnItemOptions, "ordinal" | "item">,
): (ordinal: number, item: ProjectedTurnItemSeed) => OrchestrationV2ProjectedTurnItem {
  return (ordinal, item) => makeProjectedTurnItem({ ...options, ordinal, item });
}

export function makeTimelineMessageEntry(options: {
  readonly id: string;
  readonly role: ChatMessage["role"];
  readonly text?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly runId?: RunId | null;
  readonly streaming?: boolean;
  /** Entry id when it differs from the message id. */
  readonly entryId?: string;
  readonly message?: Partial<ChatMessage>;
}): Extract<TimelineEntry, { kind: "message" }> {
  const createdAt = options.createdAt ?? DEFAULT_TIMESTAMP;
  return {
    kind: "message",
    id: options.entryId ?? options.id,
    createdAt,
    message: {
      id: MessageId.make(options.id),
      role: options.role,
      text: options.text ?? options.id,
      runId: options.runId ?? null,
      createdAt,
      updatedAt: options.updatedAt ?? createdAt,
      streaming: options.streaming ?? false,
      ...options.message,
    },
  };
}

export function makeTimelineWorkEntry(options: {
  readonly id: string;
  readonly tone?: WorkLogEntry["tone"];
  readonly createdAt?: string;
  readonly label?: string;
  readonly entry?: object;
}): Extract<TimelineEntry, { kind: "work" }> {
  const createdAt = options.createdAt ?? DEFAULT_TIMESTAMP;
  return {
    kind: "work",
    id: options.id,
    createdAt,
    entry: {
      id: options.id,
      createdAt,
      ...(options.label === undefined ? {} : { label: options.label }),
      ...(options.tone === undefined ? {} : { tone: options.tone }),
      ...options.entry,
    } as WorkLogEntry,
  };
}

/** A running background turn item with every base field filled, for `backgroundWorkNowItem`. */
export function makeV2TurnItem<T extends OrchestrationV2TurnItem["type"]>(
  type: T,
  fields: Partial<Extract<OrchestrationV2TurnItem, { type: T }>> & {
    readonly id: TurnItemId;
    readonly threadId: ThreadId;
    readonly updatedAt?: DateTime.Utc;
  },
): OrchestrationV2TurnItem {
  return {
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "running",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe(DEFAULT_BACKGROUND_ITEM_TIMESTAMP),
    ...fields,
    type,
  } as OrchestrationV2TurnItem;
}

export function makeUsageSessionRequest(options: {
  readonly timestampMs: number;
  readonly model?: string;
  readonly totals: Partial<UsageSessionRequest["totals"]>;
  readonly cacheReadReported?: boolean;
  readonly costUsd?: number | null;
  readonly partialCost?: boolean;
}): UsageSessionRequest {
  return {
    timestampMs: options.timestampMs,
    model: options.model ?? "claude-opus-4-6",
    totals: {
      uncachedInputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      ...options.totals,
    },
    cacheReadReported: options.cacheReadReported ?? true,
    costUsd: options.costUsd === undefined ? null : options.costUsd,
    partialCost: options.partialCost ?? false,
  };
}

/** The three-request multi-hop usage prefix both policy-row tables assert against. */
export function multiHopUsageRequests(
  at: (second: number, millisecond?: number) => string,
): UsageSessionRequest[] {
  return [
    makeUsageSessionRequest({
      timestampMs: Date.parse(at(1, 300)),
      totals: {
        uncachedInputTokens: 500,
        cachedInputTokens: 0,
        cacheCreationTokens: 12_000,
        outputTokens: 400,
        reasoningTokens: 150,
      },
      costUsd: 0.024,
    }),
    makeUsageSessionRequest({
      timestampMs: Date.parse(at(3, 300)),
      totals: {
        uncachedInputTokens: 300,
        cachedInputTokens: 12_000,
        cacheCreationTokens: 0,
        outputTokens: 300,
        reasoningTokens: 100,
      },
      costUsd: 0.019,
    }),
    makeUsageSessionRequest({
      timestampMs: Date.parse(at(5, 300)),
      totals: {
        uncachedInputTokens: 400,
        cachedInputTokens: 12_000,
        cacheCreationTokens: 0,
        outputTokens: 300,
        reasoningTokens: 90,
      },
      costUsd: 0.021,
    }),
  ];
}

export function makeRequestHopRow(
  overrides: Partial<TimelineRequestHopRowData> = {},
): TimelineRequestHopRowData {
  return {
    kind: "request-hop",
    id: "request-hop:hop-1",
    createdAt: DEFAULT_TIMESTAMP,
    runId: null,
    blocks: [],
    thought: null,
    tools: [],
    replyPlacement: "canvas",
    disclosureEligible: true,
    running: false,
    startedAtMs: Date.parse(DEFAULT_TIMESTAMP),
    inferenceDurationSec: null,
    usage: null,
    ...overrides,
  };
}

/** One coalesced provider flush for every streaming assistant row, not a single item id. */
export function withStreamedAssistantText(
  rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  text: string,
  updatedAt = "2026-09-04T00:00:08.000Z",
): OrchestrationV2ProjectedTurnItem[] {
  return rows.map((row) =>
    row.item.type === "assistant_message" && row.item.streaming
      ? { ...row, item: { ...row.item, text, updatedAt: DateTime.makeUnsafe(updatedAt) } }
      : row,
  );
}

/** The common projection call: no optimistic messages, only visible turn items. */
export function entriesFromVisibleTurnItems(
  visibleTurnItems: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
): TimelineEntry[] {
  return deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems,
    optimisticMessages: [],
  });
}

export function makeMessagesTimelineRowsInput(
  timelineEntries: ReadonlyArray<TimelineEntry>,
  overrides: Partial<MessagesTimelineRowsInput> = {},
): MessagesTimelineRowsInput {
  return {
    timelineEntries,
    isWorking: false,
    turnDiffSummaries: [],
    supportsConversationRollback: false,
    ...overrides,
  };
}

export function makeToolEntry(overrides: Record<string, unknown> = {}): TimelineWorkEntry {
  return {
    id: "tool-1",
    createdAt: "2026-04-01T10:00:00.000Z",
    label: "Tool",
    tone: "tool",
    itemType: "dynamic_tool",
    toolLifecycleStatus: "completed",
    ...overrides,
  } as TimelineWorkEntry;
}
