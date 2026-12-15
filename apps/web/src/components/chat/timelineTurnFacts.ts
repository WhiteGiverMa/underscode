import * as DateTime from "effect/DateTime";
import { msg } from "gt-react";
import {
  createSubagentWakeMatcher,
  isLiveSubagentTurnItem,
  waitingOnSubagentsLabel,
} from "@t3tools/client-runtime/state/subagentRuntime";
import {
  IDLE_COMPACTING_LABELS,
  IDLE_COMPACTION_TITLES,
  resolveUserMessagePresentation,
} from "@t3tools/client-runtime/user-message";
import {
  contextCompactionTokenCounts,
  workEntriesViewedImages,
  workEntryHiddenByToolCallVisibility,
} from "@t3tools/client-runtime/work-log/presentation";
import {
  worktreeSetupAgentStarted,
  worktreeSetupSettledTurn,
} from "@t3tools/client-runtime/worktree-setup";
import {
  idleCompactionOf,
  isCompactionCommandMessage,
  isOrchestrationV2WorkActive,
  type MessageId,
  type OrchestrationV2IdleCompaction,
  type OrchestrationV2ProjectedTurnItem,
  type RunAttemptId,
  type RunId,
  type RuntimeRequestId,
  type UsageSessionRequest,
} from "@t3tools/contracts";
import type { ToolCallVisibility } from "@t3tools/contracts/settings";
import { claudeResumeCompactionAge } from "@t3tools/shared/claudeCompaction";
import { mSource } from "gt-react";
import type { MessageResolver } from "../../i18n/messages";
import {
  deriveRevertTurnCountByUserMessageId,
  timelineEntryIsPersistentResourceCard,
  workEntryDisplayIndicatesToolFailure,
  workEntryIndicatesToolNeutralStatus,
  workLogEntryIsToolLike,
  type TimelineEntry,
  type WorkLogEntry,
} from "../../session-logic";
import type { ChatMessage } from "../../types";
import {
  checkpointTokenCounts,
  deriveCompactionPlan,
  injectInferredCompactionRows,
} from "./compactionCheckpoints";
import type {
  MessagesTimelineRow,
  MessagesTimelineRowsInput,
  TimelineLatestRun,
} from "./MessagesTimeline.logic";
import {
  attemptGroupDisclosureId,
  isTimelineDisclosureOpen,
  workGroupDisclosureId,
} from "./timelineDisclosureStore";
import type { TimelineRequestHopReply } from "./TimelineRequestHop.logic";
import {
  attachTurnUsageLedgerToRows,
  sortFiniteSessionRequests,
  TURN_USAGE_START_SLACK_MS,
  TURN_USAGE_END_SLACK_MS,
  type NormalizedUsageMetrics,
  type PrecomputedUsageLedgerBounds,
} from "./timelineUsageLedger";
import {
  collectSuppressedAppOwnedDelegateWorkEntryIds,
  deriveSteerDetachedAssistantEntryIds,
  deriveTerminalAssistantReplyIds,
  isTimelineEntryRequiredVisible,
  isTimelineSteerEntry,
  type TimelineDetailPolicy,
} from "./transcriptPolicy";

export const SEQUENTIAL_TOOL_HOP_GAP_MS = 450;
export const WORKTREE_SETUP_ROW_ID = "worktree-setup-row";
export const LIVE_ACTIVITY_ROW_ID = "live-activity-row";

export interface SemanticSupersededAttemptFold {
  readonly deferredWorkItemIds: ReadonlyArray<string>;
  readonly runId: RunId;
  readonly attemptId: RunAttemptId;
  readonly anchorEntryId: string;
  readonly createdAt: string;
  readonly hiddenEntryIds: ReadonlySet<string>;
}

export interface SemanticCompactionState {
  readonly checkpoints: ReturnType<typeof deriveCompactionPlan>;
  readonly compactionRuns: ReadonlyMap<RunId, OrchestrationV2IdleCompaction | undefined>;
  readonly compactedRunIds: ReadonlySet<RunId>;
  readonly resumeCompactionAgeByEntryId: ReadonlyMap<string, string>;
  readonly activeCompactionEntry: Extract<TimelineEntry, { kind: "work" }> | undefined;
  readonly activeRunIsCompaction: boolean;
  readonly compactionRunFinished: boolean;
  readonly compactionOnlyRunFinished: boolean;
  readonly runningCompactionRunId: RunId | null;
  readonly compactsOnReturn: boolean;
  readonly resumeCompactionEntry: Extract<TimelineEntry, { kind: "work" }> | undefined;
  readonly activeCompactionRunId: RunId | null;
  readonly hasActiveCompaction: boolean;
  readonly workingRowSuppressed: boolean;
}

interface DeferredWorkRange {
  readonly sourceItemId: string;
  readonly firstOrdinal: number;
  readonly lastOrdinal: number;
}

export interface TimelineTurnFacts {
  readonly agents: ReturnType<typeof deriveTurnAgents>;
  readonly input: MessagesTimelineRowsInput;
  readonly visibleEntries: ReadonlyArray<TimelineEntry>;
  readonly unsettledRunId: RunId | null;
  readonly runlessWorkActive: boolean;
  readonly activeTurnHeaderIndex: number;
  readonly activeVisualResponseRunIds: ReadonlySet<RunId>;
  readonly terminalAssistantEntryIds: ReadonlySet<string>;
  readonly terminalAssistantMessageIds: ReadonlySet<MessageId>;
  readonly steerDetachedEntryIds: ReadonlySet<string>;
  readonly inFlightSteerAnswerIds: ReadonlySet<string>;
  readonly retainedAssistantReplyIds: ReadonlySet<string>;
  readonly failedRunIds: ReadonlySet<RunId>;
  readonly embeddedResultRunIds: ReadonlySet<RunId>;
  readonly revertTurnCountByUserMessageId: ReadonlyMap<MessageId, number>;
  readonly supersededFoldsByAnchorEntryId: ReadonlyMap<string, SemanticSupersededAttemptFold>;
  readonly collapsedSupersededEntryIds: ReadonlySet<string>;
  readonly expandedSupersededAttemptIds: ReadonlySet<RunAttemptId>;
  readonly supersededWorkItemIds: ReadonlySet<string>;
  readonly deferredWorkByRunId: ReadonlyMap<RunId, readonly DeferredWorkRange[]>;
  readonly compactionState: SemanticCompactionState;
  readonly waitingOnSubagentsCount: number;
  readonly usageBounds: PrecomputedUsageLedgerBounds;
  readonly sortedLlmRequests: ReadonlyArray<UsageSessionRequest>;
}

const dateTimeMsCache = new WeakMap<object, number>();
const workEntryStartedMsCache = new WeakMap<WorkLogEntry, number | null>();
const workEntryCompletedMsCache = new WeakMap<WorkLogEntry, number | null>();
const replyStartedMsCache = new WeakMap<TimelineRequestHopReply, number | null>();
const replyCompletedMsCache = new WeakMap<TimelineRequestHopReply, number | null>();

export function parseIsoMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export function dateTimeMs(dt: DateTime.DateTime | null | undefined): number | null {
  if (!dt) return null;
  const cached = dateTimeMsCache.get(dt);
  if (cached !== undefined) return cached;
  const ms = DateTime.toEpochMillis(dt);
  if (!Number.isFinite(ms)) return null;
  dateTimeMsCache.set(dt, ms);
  return ms;
}

export function workEntryStartedMs(entry: WorkLogEntry): number | null {
  const cached = workEntryStartedMsCache.get(entry);
  if (cached !== undefined) return cached;
  const ms = dateTimeMs(entry.projectedItem?.item.startedAt) ?? parseIsoMs(entry.createdAt);
  workEntryStartedMsCache.set(entry, ms);
  return ms;
}

export function workEntryCompletedMs(entry: WorkLogEntry): number | null {
  const cached = workEntryCompletedMsCache.get(entry);
  if (cached !== undefined) return cached;
  const item = entry.projectedItem?.item;
  const ms = item?.completedAt
    ? dateTimeMs(item.completedAt)
    : entry.toolLifecycleStatus === "inProgress"
      ? null
      : (dateTimeMs(item?.updatedAt) ?? parseIsoMs(entry.createdAt));
  workEntryCompletedMsCache.set(entry, ms);
  return ms;
}

export function replyStartedMs(reply: TimelineRequestHopReply): number | null {
  const cached = replyStartedMsCache.get(reply);
  if (cached !== undefined) return cached;
  const ms = dateTimeMs(reply.projectedItem?.item.startedAt) ?? parseIsoMs(reply.message.createdAt);
  replyStartedMsCache.set(reply, ms);
  return ms;
}

export function replyCompletedMs(reply: TimelineRequestHopReply): number | null {
  const cached = replyCompletedMsCache.get(reply);
  if (cached !== undefined) return cached;
  const ms = reply.message.streaming
    ? null
    : (dateTimeMs(reply.projectedItem?.item.completedAt) ??
      parseIsoMs(reply.message.updatedAt) ??
      parseIsoMs(reply.message.createdAt));
  replyCompletedMsCache.set(reply, ms);
  return ms;
}

function timelineEntryIsCompaction(entry: TimelineEntry): boolean {
  return entry.kind === "work" && entry.entry.sourceActivityKind === "context-compaction";
}

export function timelineEntryRunId(entry: TimelineEntry): RunId | null {
  if (entry.kind === "message") {
    return entry.message.role === "assistant" ? (entry.message.runId ?? null) : null;
  }
  if (entry.kind === "proposed-plan") {
    return entry.proposedPlan.runId;
  }
  if (entry.kind === "html-render" || entry.kind === "mcp-app" || entry.kind === "sent-message") {
    return entry.runId;
  }
  return entry.kind === "work" ? (entry.entry.runId ?? null) : null;
}

export function timelineEntryStartsResponse(entry: TimelineEntry): boolean {
  return (
    (entry.kind === "message" && entry.message.role === "user" && !isTimelineSteerEntry(entry)) ||
    (entry.kind === "work" && entry.entry.itemType === "notification")
  );
}

export function timelineEntryHistoryOrdinal(entry: TimelineEntry | undefined): number | undefined {
  if (entry?.kind === "work")
    return entry.entry.projectedItem?.item.ordinal ?? entry.historyOrdinal;
  if (entry?.kind === "message" || entry?.kind === "event") {
    return entry.projectedItem?.item.ordinal ?? entry.historyOrdinal;
  }
  return entry?.historyOrdinal;
}

export function workGroupId(timelineEntryId: string): string {
  return `work-group:${timelineEntryId}`;
}

/** A server fold can span several UI groups. Its cursor includes both endpoints. */
export function deferredWorkItemIds(
  facts: TimelineTurnFacts,
  runId: RunId | null,
  entries: ReadonlyArray<
    { readonly entry: WorkLogEntry } | { readonly projectedItem?: OrchestrationV2ProjectedTurnItem }
  >,
): string[] | undefined {
  const ranges = runId === null ? undefined : facts.deferredWorkByRunId.get(runId);
  let first = Infinity;
  let last = -Infinity;
  let direct: string[] | undefined;
  for (const entry of entries) {
    const projected = "entry" in entry ? entry.entry.projectedItem : entry.projectedItem;
    if (!projected) continue;
    if (projected.item.deferredWork && !facts.supersededWorkItemIds.has(projected.sourceItemId)) {
      (direct ??= []).push(projected.sourceItemId);
    }
    if (ranges && projected.item.runId === runId) {
      first = Math.min(first, projected.item.ordinal);
      last = Math.max(last, projected.item.ordinal);
    }
  }
  if (!ranges && !direct) return undefined;
  const ids = new Set<string>();
  for (const range of ranges ?? []) {
    if (first <= range.lastOrdinal && last >= range.firstOrdinal) ids.add(range.sourceItemId);
  }
  for (const id of direct ?? []) ids.add(id);
  return ids.size ? [...ids] : undefined;
}

export interface TimelineRowPredicateInput {
  readonly isWorking: boolean;
  readonly runlessWorkActive: boolean;
  readonly unsettledRunId: RunId | null;
  readonly activeVisualResponseRunIds: ReadonlySet<RunId>;
  readonly detailPolicy: TimelineDetailPolicy | undefined;
  readonly toolCallVisibility: ToolCallVisibility | undefined;
  readonly pendingApprovalRequestIds: ReadonlySet<RuntimeRequestId> | undefined;
}

export interface TimelineRowPredicates {
  readonly runIdIsActiveResponse: (runId: RunId | null | undefined) => boolean;
  readonly workEntryIsInActiveRun: (entry: WorkLogEntry) => boolean;
  readonly isHiddenDeferredTurnAnchor: (entry: WorkLogEntry) => boolean;
  readonly isPendingApproval: (entry: WorkLogEntry) => boolean;
}

/**
 * The run and visibility questions both shells ask per entry, shared so the flat
 * rows and the semantic projection cannot drift apart.
 */
export function createTimelineRowPredicates(
  input: TimelineRowPredicateInput,
): TimelineRowPredicates {
  const { isWorking, runlessWorkActive, unsettledRunId, activeVisualResponseRunIds } = input;
  const { detailPolicy, toolCallVisibility, pendingApprovalRequestIds } = input;
  return {
    runIdIsActiveResponse: (runId) =>
      runId == null ? runlessWorkActive : activeVisualResponseRunIds.has(runId),
    workEntryIsInActiveRun: (entry) =>
      isWorking &&
      entry.toolLifecycleStatus === "inProgress" &&
      (entry.runId == null ? runlessWorkActive : entry.runId === unsettledRunId),
    isHiddenDeferredTurnAnchor: (entry) =>
      detailPolicy === undefined &&
      toolCallVisibility !== undefined &&
      toolCallVisibility !== "showAll" &&
      toolCallVisibility !== "zen" &&
      workEntryHiddenByToolCallVisibility(entry, toolCallVisibility),
    isPendingApproval: (entry) => {
      const item = entry.projectedItem?.item;
      return (
        item?.type === "approval_request" && pendingApprovalRequestIds?.has(item.requestId) === true
      );
    },
  };
}

export function viewedImagesRows(
  groupId: string,
  createdAt: string,
  groupedEntries: ReadonlyArray<WorkLogEntry>,
): Array<Extract<MessagesTimelineRow, { kind: "viewed-images" }>> {
  const images = workEntriesViewedImages(groupedEntries);
  return images.length === 0
    ? []
    : [{ kind: "viewed-images", id: `${groupId}:viewed-images`, createdAt, images }];
}

export function workEntryIsVisibleInGroup(
  entry: WorkLogEntry,
  expandedToolGroupEntry = false,
): boolean {
  if (entry.itemType === "reasoning") {
    return Boolean(
      entry.detail?.trim() ||
      (entry.projectedItem?.item.type === "reasoning" &&
        entry.projectedItem.item.textOmitted === true),
    );
  }
  return (
    (expandedToolGroupEntry &&
      (entry.toolLifecycleStatus === "inProgress" ||
        entry.sourceActivityKind === "task.progress")) ||
    entry.toolLifecycleStatus === "stopped" ||
    !workEntryIndicatesToolNeutralStatus(entry)
  );
}

// After send, the previous turn stays active until the server creates its replacement.
export function deriveUnsettledRunId(
  latestRun: TimelineLatestRun | null,
  runningRunId: RunId | null = null,
): RunId | null {
  if (runningRunId !== null) return runningRunId;
  if (!latestRun) {
    return null;
  }
  const isSettled =
    latestRun.completedAt !== null &&
    latestRun.status !== "running" &&
    latestRun.status !== "starting" &&
    latestRun.status !== "waiting";
  return isSettled ? null : latestRun.runId;
}

export function isAttemptGroupExpanded(
  attemptId: RunAttemptId,
  input: MessagesTimelineRowsInput,
): boolean {
  if (input.expandedAttemptIds?.has(attemptId) === true) return true;
  return isTimelineDisclosureOpen(
    input.disclosureState,
    attemptGroupDisclosureId(attemptId),
    false,
  );
}

export function isHopEligibleWorkEntry(
  entry: WorkLogEntry,
  pendingApprovalRequestIds: ReadonlySet<RuntimeRequestId> | undefined,
): boolean {
  const item = entry.projectedItem?.item ?? entry.structuredPayload;
  if (
    item?.type === "approval_request" &&
    pendingApprovalRequestIds?.has(item.requestId) === true
  ) {
    return false;
  }
  if (
    entry.questionAnswer !== undefined ||
    entry.itemType === "user_input_request" ||
    entry.sourceActivityKind === "context-compaction" ||
    (entry.itemType === "error" && entry.toolLifecycleStatus === "failed") ||
    entry.tone === "error" ||
    entry.sourceActivityKind === "runtime.error"
  ) {
    return false;
  }
  // Subagent lifecycle items and runtime notifications/notices are not LLM request hops;
  // keep them on the canvas instead of creating phantom request cards.
  if (
    item?.type === "notification" ||
    entry.itemType === "notification" ||
    item?.type === "system_notice" ||
    entry.itemType === "system_notice" ||
    item?.type === "subagent" ||
    entry.itemType === "subagent" ||
    item?.type === "thread_created" ||
    entry.itemType === "thread_created"
  ) {
    return false;
  }
  return true;
}

export function lastResponseBoundaryIndex(timelineEntries: ReadonlyArray<TimelineEntry>): number {
  return timelineEntries.findLastIndex(timelineEntryStartsResponse);
}

function isBlankSettledReply(message: ChatMessage): boolean {
  return (
    message.role === "assistant" &&
    !message.streaming &&
    (message.attachments?.length ?? 0) === 0 &&
    !/\S/.test(message.text)
  );
}

const supersededReasoningEntries = new WeakMap<TimelineEntry, TimelineEntry>();

function settleSupersededReasoningEntry(entry: Extract<TimelineEntry, { kind: "work" }>) {
  if (entry.entry.itemType !== "reasoning" || entry.entry.toolLifecycleStatus !== "inProgress") {
    return entry;
  }
  let settled = supersededReasoningEntries.get(entry);
  if (!settled) {
    settled = { ...entry, entry: { ...entry.entry, toolLifecycleStatus: "completed" } };
    supersededReasoningEntries.set(entry, settled);
  }
  return settled as Extract<TimelineEntry, { kind: "work" }>;
}

function timelineEntryFailedItem(entry: TimelineEntry) {
  const item =
    entry.kind === "event"
      ? entry.projectedItem.item
      : entry.kind === "work"
        ? entry.entry.projectedItem?.item
        : null;
  return item?.type === "error" && item.status === "failed" && item.parentItemId === null
    ? item
    : null;
}

function failedTimelineRunIds(
  entries: ReadonlyArray<TimelineEntry>,
  latestRun: TimelineLatestRun | null,
): ReadonlySet<RunId> {
  const failed = new Set<RunId>();
  if (latestRun?.status === "failed") failed.add(latestRun.runId);
  for (const entry of entries) {
    const runId = timelineEntryFailedItem(entry)?.runId;
    if (runId) failed.add(runId);
  }
  return failed;
}

// Children can outlive their launching turn; keep cards visible while the footer counts them.
function liveSubagentCardEntryIds(entries: ReadonlyArray<TimelineEntry>): ReadonlySet<string> {
  const visible = new Set<string>();
  let batch: Array<Extract<TimelineEntry, { kind: "event" }>> = [];
  const flush = () => {
    if (batch.length === 0) return;
    if (batch.some((entry) => isLiveSubagentTurnItem(entry.projectedItem.item))) {
      for (const entry of batch) visible.add(entry.id);
    }
    batch = [];
  };
  for (const entry of entries) {
    if (entry.kind !== "event" || entry.projectedItem.item.type !== "subagent") {
      flush();
      continue;
    }
    const item = entry.projectedItem.item;
    const previous = batch.at(-1)?.projectedItem.item;
    if (
      previous !== undefined &&
      (previous.runId !== item.runId || previous.providerTurnId !== item.providerTurnId)
    ) {
      flush();
    }
    batch.push(entry);
  }
  flush();
  return visible;
}

// Only an explicit final phase proves a reply cut short by steering was an answer.
function retainedAssistantReplyEntryIds(
  timelineEntries: ReadonlyArray<TimelineEntry>,
): ReadonlySet<string> {
  const replyEntryIds = new Set<string>();
  const lastOutputByAttemptId = new Map<RunAttemptId, TimelineEntry>();
  for (const entry of timelineEntries) {
    if (
      entry.kind === "message" &&
      entry.projectedItem?.item.type === "assistant_message" &&
      entry.projectedItem.item.phase === "final_answer"
    ) {
      replyEntryIds.add(entry.id);
    }

    if (
      entry.attempt?.status !== "superseded" ||
      (entry.kind === "message" && entry.message.role === "user") ||
      (entry.kind === "work" &&
        (entry.entry.itemType === "system_notice" || entry.entry.itemType === "notification")) ||
      (entry.kind !== "message" && entry.kind !== "work")
    ) {
      continue;
    }
    const previous = lastOutputByAttemptId.get(entry.attempt.id);
    const deferredEnd =
      previous?.kind === "work"
        ? previous.entry.projectedItem?.item.deferredWork?.lastOrdinal
        : undefined;
    const ordinal =
      entry.kind === "work"
        ? entry.entry.projectedItem?.item.ordinal
        : entry.kind === "message"
          ? entry.projectedItem?.item.ordinal
          : undefined;
    if (deferredEnd !== undefined && ordinal !== undefined && deferredEnd > ordinal) continue;
    lastOutputByAttemptId.set(entry.attempt.id, entry);
  }
  for (const entry of lastOutputByAttemptId.values()) {
    const item = entry.kind === "message" ? entry.projectedItem?.item : undefined;
    const supersededAt = entry.attempt?.completedAt ?? null;
    if (
      entry.kind === "message" &&
      !entry.message.streaming &&
      item?.type === "assistant_message" &&
      item.phase === undefined &&
      item.status === "completed" &&
      item.completedAt !== null &&
      supersededAt !== null &&
      DateTime.isLessThan(item.completedAt, supersededAt)
    ) {
      replyEntryIds.add(entry.id);
    }
  }
  return replyEntryIds;
}

function deriveSupersededAttemptFolds(
  timelineEntries: ReadonlyArray<TimelineEntry>,
  unfoldedRunIds: ReadonlySet<RunId>,
  liveSubagentEntryIds: ReadonlySet<string>,
  retainedReplyEntryIds: ReadonlySet<string>,
): ReadonlyMap<string, SemanticSupersededAttemptFold> {
  const retainedAttemptIds = new Set(
    timelineEntries.flatMap((entry) =>
      entry.attempt !== undefined && retainedReplyEntryIds.has(entry.id) ? [entry.attempt.id] : [],
    ),
  );
  const entriesByAttemptId = new Map<RunAttemptId, TimelineEntry[]>();
  for (const entry of timelineEntries) {
    if (
      entry.attempt?.status !== "superseded" ||
      retainedAttemptIds.has(entry.attempt.id) ||
      unfoldedRunIds.has(entry.attempt.runId) ||
      (entry.kind === "message" && isTimelineEntryRequiredVisible(entry)) ||
      (entry.kind === "event" && entry.projectedItem.item.type === "handoff") ||
      entry.kind === "html-render" ||
      entry.kind === "mcp-app" ||
      entry.kind === "sent-message" ||
      timelineEntryIsPersistentResourceCard(entry) ||
      liveSubagentEntryIds.has(entry.id) ||
      (entry.kind === "work" && entry.entry.itemType === "system_notice")
    ) {
      continue;
    }
    const entries = entriesByAttemptId.get(entry.attempt.id) ?? [];
    entries.push(entry);
    entriesByAttemptId.set(entry.attempt.id, entries);
  }

  const foldsByAnchorEntryId = new Map<string, SemanticSupersededAttemptFold>();
  for (const entries of entriesByAttemptId.values()) {
    // Entries are appended only after the attempt check above, so both are present.
    const firstEntry = entries[0]!;
    const attempt = firstEntry.attempt!;
    foldsByAnchorEntryId.set(firstEntry.id, {
      deferredWorkItemIds: entries.flatMap((entry) =>
        entry.kind === "work" && entry.entry.projectedItem?.item.deferredWork
          ? [String(entry.entry.projectedItem.sourceItemId)]
          : [],
      ),
      runId: attempt.runId,
      attemptId: attempt.id,
      anchorEntryId: firstEntry.id,
      createdAt: firstEntry.createdAt,
      hiddenEntryIds: new Set(entries.map((entry) => entry.id)),
    });
  }
  return foldsByAnchorEntryId;
}

function deriveActiveVisualResponseRunIds(input: {
  readonly timelineEntries: ReadonlyArray<TimelineEntry>;
  readonly unsettledRunId: RunId | null;
  readonly isWorking: boolean;
}): ReadonlySet<RunId> {
  const runIds = new Set<RunId>();
  if (input.unsettledRunId === null) {
    return runIds;
  }
  runIds.add(input.unsettledRunId);
  if (!input.isWorking) {
    return runIds;
  }
  const latestResponseBoundaryIndex = lastResponseBoundaryIndex(input.timelineEntries);
  for (
    let index = latestResponseBoundaryIndex + 1;
    index < input.timelineEntries.length;
    index += 1
  ) {
    const runId = timelineEntryRunId(input.timelineEntries[index]!);
    if (runId !== null) {
      runIds.add(runId);
    }
  }
  return runIds;
}

function deriveInFlightSteerAnswerIds(entries: ReadonlyArray<TimelineEntry>): ReadonlySet<string> {
  const ids = new Set<string>();
  let awaitingReply = false;
  let candidate: string | null = null;
  for (const entry of entries) {
    if (entry.kind === "work" && entry.entry.itemType === "reasoning") continue;
    const reply = entry.kind === "message" && entry.message.role === "assistant" ? entry : null;
    if (candidate !== null && reply !== null) ids.add(candidate);
    candidate = null;
    if (isTimelineSteerEntry(entry)) {
      awaitingReply = true;
    } else if (entry.kind === "message" && entry.message.role === "user") {
      awaitingReply = false;
    } else if (reply !== null && awaitingReply) {
      candidate = reply.message.id;
      awaitingReply = false;
    }
  }
  return ids;
}

const INLINE_AGENT_LIMIT = 3;

type TurnAgents = {
  readonly ids: string[];
  readonly running: string[];
  readonly settled: string[];
  readonly wakeEntries: Set<string>;
  live: number;
};

type AgentDisclosure = NonNullable<
  Extract<MessagesTimelineRow, { kind: "event" }>["agentDisclosure"]
>;
type WorkingAgents = Extract<MessagesTimelineRow, { kind: "working" }>["agents"];

function deriveTurnAgents(
  entries: ReadonlyArray<TimelineEntry>,
  input: MessagesTimelineRowsInput,
  unsettledRunId: RunId | null,
  runlessWorkActive: boolean,
  failedRunIds: ReadonlySet<RunId>,
  superseded: Set<string>,
) {
  const hidden = new Set<string>();
  const disclosures = new Map<string, AgentDisclosure>();
  let working: WorkingAgents;
  if (
    !entries.some((entry) => entry.kind === "event" && entry.projectedItem.item.type === "subagent")
  ) {
    return { hidden, disclosures, working };
  }
  const groups = new Map<string, TurnAgents>();
  const wakes = createSubagentWakeMatcher();
  const wakeTargets = new Map<RunId, RunId>();
  const answers = new Map<RunId, string>();
  let previous: RunId | null = null;
  let runlessKey = "runless";
  const separate = new Set(failedRunIds);
  if (unsettledRunId !== null) separate.add(unsettledRunId);
  if (input.latestRun && input.latestRun.status !== "completed")
    separate.add(input.latestRun.runId);
  for (const entry of entries) {
    if (entry.kind === "message" && entry.message.streaming && entry.message.runId) {
      separate.add(entry.message.runId);
    }
    if (entry.kind === "event") {
      const item = entry.projectedItem.item;
      if (item.type === "run_interrupt_result" && item.runId) separate.add(item.runId);
    }
  }
  for (const entry of entries) {
    if (entry.kind === "message" && entry.message.role === "user") {
      // A new instruction, including a steer, ends the adjacent wake chain.
      previous = null;
      runlessKey = `runless:${entry.id}`;
      continue;
    }
    const item = entry.kind === "event" ? entry.projectedItem.item : undefined;
    const ownRun = item?.runId ?? timelineEntryRunId(entry);
    if (entry.kind === "work" && entry.entry.itemType === "notification") {
      const notice = entry.entry.projectedItem?.item;
      if (
        previous &&
        ownRun &&
        ownRun !== previous &&
        groups.has(previous) &&
        !separate.has(previous) &&
        !separate.has(ownRun) &&
        notice?.type === "notification" &&
        notice.outcome === "completed" &&
        wakes.matches(notice, previous)
      ) {
        wakeTargets.set(ownRun, previous);
        if (notice.source.kind === "delegated_task")
          groups.get(previous)!.wakeEntries.add(entry.id);
      }
    }
    const run: RunId | null = ownRun === null ? null : (wakeTargets.get(ownRun) ?? ownRun);
    if (run) previous = run;
    if (entry.kind === "message" && run && entry.message.role === "assistant") {
      const prior = answers.get(run);
      if (run !== ownRun && prior && !entry.message.streaming) {
        groups.get(run)?.wakeEntries.add(prior);
      }
      if (!isTimelineEntryRequiredVisible(entry)) answers.set(run, entry.id);
    }
    if (item?.type !== "subagent") continue;
    const key = run ?? runlessKey;
    if (run && item.status === "completed") wakes.record(item, run);
    let group = groups.get(key);
    if (!group) {
      group = { ids: [], running: [], settled: [], wakeEntries: new Set(), live: 0 };
      groups.set(key, group);
    }
    const live = isLiveSubagentTurnItem(item);
    if (live) group.live++;
    const required =
      item.status === "failed" ||
      item.status === "waiting" ||
      (item.childThreadId && input.subagentRequests?.has(item.childThreadId));
    if (required) superseded.delete(entry.id);
    if (superseded.has(entry.id)) continue;
    group.ids.push(entry.id);
    if (!required) (live ? group.running : group.settled).push(entry.id);
  }

  for (const [key, group] of groups) {
    if (!group.ids.length) continue;
    const active =
      input.isWorking && (key === unsettledRunId || (runlessWorkActive && key === runlessKey));
    const groupId = `collapsed-work:${key}`;
    const collapsed =
      active &&
      !isTimelineDisclosureOpen(input.disclosureState, workGroupDisclosureId(groupId), true);
    if (active) working = { running: group.live, groupId, expanded: !collapsed };
    if (collapsed) {
      // Closing the running turn hides ordinary work, but leaves requests and errors actionable.
      let currentRunless = "runless";
      for (const entry of entries) {
        if (entry.kind === "message" && entry.message.role === "user") {
          currentRunless = `runless:${entry.id}`;
        }
        if (entry.kind !== "work" || (timelineEntryRunId(entry) ?? currentRunless) !== key)
          continue;
        if (
          isHopEligibleWorkEntry(entry.entry, input.pendingApprovalRequestIds) &&
          !isTimelineEntryRequiredVisible(entry, {
            pendingApprovalRequestIds: input.pendingApprovalRequestIds,
          }) &&
          !workEntryDisplayIndicatesToolFailure(entry.entry) &&
          !timelineEntryIsPersistentResourceCard(entry)
        )
          hidden.add(entry.id);
      }
    }
    const listId = `agents:${key}`;
    const expanded = isTimelineDisclosureOpen(
      input.disclosureState,
      workGroupDisclosureId(listId),
      false,
    );
    const ordinary = [...group.running, ...group.settled];
    const count = Math.max(0, ordinary.length - INLINE_AGENT_LIMIT) + group.wakeEntries.size;
    if (collapsed || !expanded) {
      for (const id of ordinary.slice(collapsed ? 0 : INLINE_AGENT_LIMIT)) hidden.add(id);
      for (const id of group.wakeEntries) hidden.add(id);
    }
    if (!collapsed && count > 0) {
      const last = group.ids.findLast((id) => !hidden.has(id));
      if (last) disclosures.set(last, { groupId: listId, count, expanded });
    }
  }
  return { hidden, disclosures, working };
}

function runningSubagentsAtRunTail(
  entries: ReadonlyArray<TimelineEntry>,
  runId: RunId,
  suppressedDelegateIds: ReadonlySet<string>,
): number {
  let running = 0;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (
      entry.kind === "message" &&
      entry.message.role === "assistant" &&
      !entry.message.streaming &&
      entry.message.runId === runId
    ) {
      continue;
    }
    if (entry.kind === "work" && suppressedDelegateIds.has(entry.entry.id)) continue;
    if (entry.kind !== "event") break;
    const { item } = entry.projectedItem;
    if (item.type !== "subagent" || item.runId !== runId) break;
    if (isLiveSubagentTurnItem(item)) running += 1;
  }
  return running;
}

const entryMinTimestampMsCache = new WeakMap<TimelineEntry, number | null>();
const entryMaxTimestampMsCache = new WeakMap<TimelineEntry, number | null>();

function entryMinTimestampMs(entry: TimelineEntry): number | null {
  const cached = entryMinTimestampMsCache.get(entry);
  if (cached !== undefined) return cached;
  let minMs = parseIsoMs(entry.createdAt);
  const considerDateTime = (dt: unknown) => {
    if (!DateTime.isDateTime(dt)) return;
    const ms = dateTimeMs(dt);
    if (ms !== null && (minMs === null || ms < minMs)) minMs = ms;
  };
  const projected = entry.kind === "work" ? entry.entry.projectedItem : entry.projectedItem;
  considerDateTime(projected?.item.startedAt);
  entryMinTimestampMsCache.set(entry, minMs);
  return minMs;
}

function entryMaxTimestampMs(entry: TimelineEntry): number | null {
  const cached = entryMaxTimestampMsCache.get(entry);
  if (cached !== undefined) return cached;
  let maxMs = parseIsoMs(entry.createdAt);
  const considerIso = (iso: string | null | undefined) => {
    const ms = parseIsoMs(iso);
    if (ms !== null && (maxMs === null || ms > maxMs)) maxMs = ms;
  };
  const considerDateTime = (dt: unknown) => {
    if (!DateTime.isDateTime(dt)) return;
    const ms = dateTimeMs(dt);
    if (ms !== null && (maxMs === null || ms > maxMs)) maxMs = ms;
  };
  if (entry.kind === "message") considerIso(entry.message.updatedAt);
  const projected = entry.kind === "work" ? entry.entry.projectedItem : entry.projectedItem;
  considerDateTime(projected?.item.completedAt);
  considerDateTime(projected?.item.updatedAt);
  entryMaxTimestampMsCache.set(entry, maxMs);
  return maxMs;
}

export function compactionTitleForEntry(
  compactionState: SemanticCompactionState,
  runId: RunId | null | undefined,
  entryId: string,
  resolve: MessageResolver,
): string | undefined {
  if (runId == null) return undefined;
  const reason = compactionState.compactionRuns.get(runId);
  if (reason !== undefined) return resolve(IDLE_COMPACTION_TITLES[reason]);
  const age = compactionState.resumeCompactionAgeByEntryId.get(entryId);
  return age ? resolve(msg`Context compacted after ${{ age }} idle`) : undefined;
}

export function buildContextCompactionRowFromWorkEntry(
  timelineEntry: Extract<TimelineEntry, { kind: "work" }>,
  active: boolean,
  compactionState: SemanticCompactionState,
  resolve: MessageResolver,
  locale?: string,
): Extract<MessagesTimelineRow, { kind: "context-compaction" }> | null {
  if (
    active &&
    compactionState.activeCompactionRunId !== null &&
    timelineEntry.entry.runId === compactionState.activeCompactionRunId
  ) {
    return null;
  }
  const compaction =
    timelineEntry.entry.structuredPayload ?? timelineEntry.entry.projectedItem?.item;
  const compactionRunId = timelineEntry.entry.runId;
  const title = compactionTitleForEntry(
    compactionState,
    compactionRunId,
    timelineEntry.id,
    resolve,
  );
  const reason =
    compactionRunId == null ? undefined : compactionState.compactionRuns.get(compactionRunId);
  const failed = compaction?.type === "compaction" && compaction.status === "failed";
  const failure = failed ? compaction.summary?.trim() || undefined : undefined;
  const compacted =
    !(active && reason) &&
    compaction?.type === "compaction" &&
    compaction.status !== "failed" &&
    compaction.status !== "cancelled" &&
    compaction.status !== "interrupted" &&
    !isOrchestrationV2WorkActive(compaction.status);
  const checkpoint =
    compacted && (compaction.beforeTokenCount == null || compaction.afterTokenCount == null)
      ? compactionState.checkpoints.native.get(timelineEntry.id)
      : undefined;
  return {
    kind: "context-compaction",
    id: timelineEntry.id,
    historyEndOrdinal: timelineEntryHistoryOrdinal(timelineEntry),
    ...(title ? { title } : {}),
    ...(compacted ? { compacted: true } : {}),
    ...(failed ? { failed: true } : {}),
    ...(failure ? { failure } : {}),
    createdAt: timelineEntry.createdAt,
    label:
      active && reason
        ? resolve(IDLE_COMPACTING_LABELS[reason])
        : (checkpoint?.label ?? timelineEntry.entry.label),
    tokenCounts: checkpoint
      ? checkpointTokenCounts(checkpoint, locale)
      : compaction?.type === "compaction"
        ? contextCompactionTokenCounts(compaction, locale)
        : null,
    active,
  };
}

export function buildPendingCompactionCommandRow(
  timelineEntry: Extract<TimelineEntry, { kind: "message" }>,
  compactionRunId: RunId,
  compactionState: SemanticCompactionState,
  resolve: MessageResolver,
): Extract<MessagesTimelineRow, { kind: "context-compaction" }> | null {
  if (
    compactionState.compactedRunIds.has(compactionRunId) ||
    compactionRunId === compactionState.activeCompactionRunId
  ) {
    return null;
  }
  const pending = compactionRunId === compactionState.runningCompactionRunId;
  const reason = compactionState.compactionRuns.get(compactionRunId);
  return {
    kind: "context-compaction",
    id: `compaction:${compactionRunId}`,
    historyEndOrdinal: timelineEntryHistoryOrdinal(timelineEntry),
    createdAt: timelineEntry.createdAt,
    label: pending
      ? reason
        ? resolve(IDLE_COMPACTING_LABELS[reason])
        : resolve(msg("Compacting context"))
      : resolve(msg("Context compaction")),
    tokenCounts: null,
    active: pending,
  };
}

export function buildWorkingIndicatorRow(
  input: MessagesTimelineRowsInput,
  compactionState: SemanticCompactionState,
): Extract<MessagesTimelineRow, { kind: "working" }> | null {
  if (compactionState.workingRowSuppressed) return null;
  return {
    kind: "working",
    id: "working-indicator-row",
    createdAt:
      (compactionState.compactsOnReturn
        ? undefined
        : compactionState.resumeCompactionEntry?.entry.createdAt) ??
      input.activeTurnStartedAt ??
      null,
    ...(compactionState.activeCompactionRunId !== null ? { compacting: true as const } : {}),
  };
}

export function resolveWorktreeSetupFlags(input: MessagesTimelineRowsInput): {
  readonly setupHandedOff: boolean;
  readonly setupOwnsWorkingSlot: boolean;
} {
  const setupHandedOff =
    input.worktreeSetup !== null &&
    input.worktreeSetup !== undefined &&
    worktreeSetupAgentStarted(input.worktreeSetup) &&
    input.latestRun?.startedAt != null;
  const setupOwnsWorkingSlot =
    !setupHandedOff &&
    (input.worktreeSetup?.phase === "running" || input.worktreeSetup?.phase === "done");
  return { setupHandedOff, setupOwnsWorkingSlot };
}

export function injectWorktreeSetupRows(
  rows: MessagesTimelineRow[],
  options: {
    readonly input: MessagesTimelineRowsInput;
    readonly activeTurnHeaderIndex: number;
    readonly visibleEntriesLength: number;
    readonly compactionState: SemanticCompactionState;
  },
): {
  readonly setupHandedOff: boolean;
  readonly setupOwnsWorkingSlot: boolean;
  readonly hasWorktreeSetupRow: boolean;
} {
  const { input, activeTurnHeaderIndex, visibleEntriesLength, compactionState } = options;
  const { setupHandedOff, setupOwnsWorkingSlot } = resolveWorktreeSetupFlags(input);
  const workingRowCarriesSetup =
    rows.some((row) => row.kind === "working") ||
    (input.isWorking &&
      !compactionState.workingRowSuppressed &&
      activeTurnHeaderIndex === visibleEntriesLength);
  let hasWorktreeSetupRow = false;
  if (
    input.worktreeSetup &&
    (!setupHandedOff || input.worktreeSetup.phase !== "running" || !workingRowCarriesSetup)
  ) {
    hasWorktreeSetupRow = true;
    const setupRow = {
      kind: "worktree-setup",
      id: WORKTREE_SETUP_ROW_ID,
      createdAt: input.worktreeSetup.startedAt,
      snapshot: input.worktreeSetup,
      embedded: setupHandedOff,
    } as const;
    const userRows = rows.flatMap((row, index) =>
      row.kind === "message" && row.message.role === "user"
        ? [{ index, sentAt: row.createdAt }]
        : [],
    );
    const firstUserRowIndex = userRows[0]?.index ?? -1;
    const workingRowIndex = setupOwnsWorkingSlot
      ? rows.findIndex((row) => row.kind === "working")
      : -1;
    const lateTurn = setupHandedOff
      ? worktreeSetupSettledTurn(
          input.worktreeSetup,
          userRows.map((row) => row.sentAt),
        )
      : -1;
    if (lateTurn > 0) {
      rows.splice(userRows[lateTurn + 1]?.index ?? rows.length, 0, setupRow);
    } else if (workingRowIndex >= 0) {
      rows.splice(workingRowIndex + 1, 0, setupRow);
    } else {
      const insertAt = firstUserRowIndex >= 0 ? firstUserRowIndex + 1 : rows.length;
      rows.splice(
        insertAt,
        0,
        ...(setupOwnsWorkingSlot
          ? [
              {
                kind: "working",
                id: "working-indicator-row",
                createdAt: input.worktreeSetup.startedAt,
              } as const,
              setupRow,
            ]
          : [setupRow]),
      );
    }
  }
  return { setupHandedOff, setupOwnsWorkingSlot, hasWorktreeSetupRow };
}

export function buildWaitingOnSubagentsThinkingRow(
  projection: TimelineTurnFacts,
  resolve: MessageResolver,
): Extract<MessagesTimelineRow, { kind: "thinking" }> {
  return {
    kind: "thinking",
    id: LIVE_ACTIVITY_ROW_ID,
    createdAt: projection.input.activeTurnStartedAt ?? null,
    ...(projection.waitingOnSubagentsCount > 0
      ? { label: waitingOnSubagentsLabel(projection.waitingOnSubagentsCount, resolve) }
      : {}),
  };
}

// Session usage covers the entire provider thread. A page on either side of a gap
// can start mid-turn, so neither request matching nor cliff detection may bridge it.
export function visibleSessionRequestSegments(
  entries: ReadonlyArray<TimelineEntry | OrchestrationV2ProjectedTurnItem>,
  requests: MessagesTimelineRowsInput["sessionRequests"],
  gaps: MessagesTimelineRowsInput["historyGaps"],
  providerThreadId: MessagesTimelineRowsInput["sessionProviderThreadId"],
): UsageSessionRequest[][] {
  if (!requests?.length || !entries.length) return [];
  const windows: Array<{ start: number; end: number }> = [];
  let current: { start: number; end: number } | undefined;
  const seams = gaps ?? [];
  let gapIndex = 0;
  for (const entry of entries) {
    const projected =
      "item" in entry
        ? entry
        : entry.kind === "work"
          ? entry.entry.projectedItem
          : entry.projectedItem;
    const ordinal =
      projected?.item.ordinal ?? ("historyOrdinal" in entry ? entry.historyOrdinal : undefined);
    const id = projected?.sourceItemId ?? ("item" in entry ? entry.sourceItemId : entry.id);
    while (gapIndex < seams.length) {
      const seam = seams[gapIndex]!;
      if (seam.seamItemId !== id && (ordinal === undefined || ordinal < seam.ordinal)) break;
      current = undefined;
      gapIndex++;
    }
    const owner = projected?.item.providerThreadId;
    if (providerThreadId && owner && providerThreadId !== owner) {
      current = undefined;
      continue;
    }
    // Both the sidebar's projected items and the timeline's transformed entries use
    // the provider's original bounds. Only complete outer turn edges allow clock skew.
    const item = projected?.item;
    let start =
      dateTimeMs(item?.startedAt ?? item?.updatedAt) ??
      ("kind" in entry ? entryMinTimestampMs(entry) : null);
    let end =
      dateTimeMs(item?.completedAt ?? item?.updatedAt) ??
      ("kind" in entry ? entryMaxTimestampMs(entry) : null);
    if (start === null || end === null) continue;
    const message = "kind" in entry && entry.kind === "message" ? entry.message : undefined;
    if (
      entry === entries[0] &&
      gapIndex === 0 &&
      (item?.type === "user_message" || message?.role === "user")
    ) {
      start -= TURN_USAGE_START_SLACK_MS;
    }
    if (
      entry === entries.at(-1) &&
      gapIndex === seams.length &&
      (item?.type === "assistant_message"
        ? !item.streaming
        : message?.role === "assistant" && !message.streaming)
    ) {
      end += TURN_USAGE_END_SLACK_MS;
    }
    if (!current) {
      current = { start, end };
      windows.push(current);
    } else {
      current.start = Math.min(current.start, start);
      current.end = Math.max(current.end, end);
    }
  }
  const sorted = sortFiniteSessionRequests(requests);
  let cursor = 0;
  const segments: UsageSessionRequest[][] = [];
  for (const window of windows.sort((a, b) => a.start - b.start)) {
    while (cursor < sorted.length && sorted[cursor]!.timestampMs < window.start) cursor++;
    const from = cursor;
    while (cursor < sorted.length && sorted[cursor]!.timestampMs <= window.end) cursor++;
    if (cursor > from) segments.push(sorted.slice(from, cursor));
  }
  return segments;
}

export function deriveTimelineTurnFacts(
  input: MessagesTimelineRowsInput,
  resolve: MessageResolver = mSource,
): TimelineTurnFacts {
  const rawEntries = input.timelineEntries;
  const suppressedDelegateIds = collectSuppressedAppOwnedDelegateWorkEntryIds(rawEntries);
  const answeredRunIds = new Set<RunId>();
  const promptStartMsList: number[] = [];
  const minStartMsByRunId = new Map<RunId, number>();
  const maxEndMsByRunId = new Map<RunId, number>();
  const deferredWorkByRunId = new Map<RunId, DeferredWorkRange[]>();

  for (const entry of rawEntries) {
    if (entry.kind === "work" && entry.attempt?.status !== "superseded") {
      const projected = entry.entry.projectedItem;
      if (projected?.item.deferredWork && projected.item.runId !== null) {
        const { runId, ordinal, deferredWork } = projected.item;
        const ranges = deferredWorkByRunId.get(runId) ?? [];
        ranges.push({
          sourceItemId: projected.sourceItemId,
          firstOrdinal: ordinal,
          lastOrdinal: deferredWork.lastOrdinal,
        });
        deferredWorkByRunId.set(runId, ranges);
      }
    }
    if (entry.kind === "message") {
      if (entry.message.role === "user" && !isTimelineSteerEntry(entry)) {
        const ms = parseIsoMs(entry.createdAt);
        if (ms !== null) promptStartMsList.push(ms);
      } else if (
        entry.message.role === "assistant" &&
        entry.message.runId != null &&
        !isBlankSettledReply(entry.message)
      ) {
        answeredRunIds.add(entry.message.runId);
      }
    }
    const runId = timelineEntryRunId(entry);
    if (runId !== null) {
      const startMs = entryMinTimestampMs(entry);
      if (startMs !== null) {
        const prevMin = minStartMsByRunId.get(runId);
        if (prevMin === undefined || startMs < prevMin) minStartMsByRunId.set(runId, startMs);
      }
      const endMs = entryMaxTimestampMs(entry);
      if (endMs !== null) {
        const prevMax = maxEndMsByRunId.get(runId);
        if (prevMax === undefined || endMs > prevMax) maxEndMsByRunId.set(runId, endMs);
      }
    }
  }

  const cleanedEntries: TimelineEntry[] = [];
  for (const entry of rawEntries) {
    if (
      entry.kind === "work" &&
      suppressedDelegateIds.has(entry.entry.id) &&
      !entry.entry.projectedItem?.item.deferredWork
    ) {
      continue;
    }
    if (
      entry.kind === "message" &&
      entry.message.runId != null &&
      answeredRunIds.has(entry.message.runId) &&
      isBlankSettledReply(entry.message)
    ) {
      continue;
    }
    cleanedEntries.push(entry);
  }

  const lastCleanIndex = cleanedEntries.length - 1;
  const visibleEntries: TimelineEntry[] = new Array(cleanedEntries.length);
  for (let i = 0; i < cleanedEntries.length; i += 1) {
    const entry = cleanedEntries[i]!;
    visibleEntries[i] =
      entry.kind === "work" && i < lastCleanIndex ? settleSupersededReasoningEntry(entry) : entry;
  }

  const unsettledRunId = deriveUnsettledRunId(input.latestRun ?? null, input.runningRunId ?? null);
  const runlessWorkActive = input.isWorking && input.runlessWorkActive === true;
  const terminalReplies = deriveTerminalAssistantReplyIds(visibleEntries, {
    unsettledRunId,
    isWorking: input.isWorking,
    turnEnded: input.latestRun?.turnEnded === true,
    runlessWorkActive,
  });
  const retainedAssistantReplyIds = retainedAssistantReplyEntryIds(visibleEntries);
  const inFlightSteerAnswerIds = deriveInFlightSteerAnswerIds(visibleEntries);
  const steerDetachedEntryIds = deriveSteerDetachedAssistantEntryIds(visibleEntries);

  const embeddedResultRunIds = new Set<RunId>();
  const compactionRuns = new Map<RunId, OrchestrationV2IdleCompaction | undefined>();
  const compactedRunIds = new Set<RunId>();
  const pendingResumeCompactionAgeByRunId = new Map<RunId, string>();
  const resumeCompactionAgeByEntryId = new Map<string, string>();

  for (const entry of visibleEntries) {
    if ((entry.kind === "html-render" || entry.kind === "mcp-app") && entry.runId !== null) {
      embeddedResultRunIds.add(entry.runId);
    }
    if (
      entry.kind === "message" &&
      entry.message.runId !== null &&
      isCompactionCommandMessage(entry.message)
    ) {
      compactionRuns.set(entry.message.runId, idleCompactionOf(entry.message));
    } else if (entry.kind === "work" && entry.entry.runId) {
      if (timelineEntryIsCompaction(entry)) {
        compactedRunIds.add(entry.entry.runId);
        const age = pendingResumeCompactionAgeByRunId.get(entry.entry.runId);
        if (age !== undefined) {
          resumeCompactionAgeByEntryId.set(entry.id, age);
          pendingResumeCompactionAgeByRunId.delete(entry.entry.runId);
        }
      }
      const age = entry.entry.questionAnswer
        ? claudeResumeCompactionAge(entry.entry.questionAnswer)
        : null;
      if (age !== null) pendingResumeCompactionAgeByRunId.set(entry.entry.runId, age);
    }
  }

  const activeVisualResponseRunIds = deriveActiveVisualResponseRunIds({
    timelineEntries: visibleEntries,
    unsettledRunId,
    isWorking: input.isWorking,
  });
  const { workEntryIsInActiveRun, isPendingApproval } = createTimelineRowPredicates({
    isWorking: input.isWorking,
    runlessWorkActive,
    unsettledRunId,
    activeVisualResponseRunIds,
    detailPolicy: input.detailPolicy,
    toolCallVisibility: input.toolCallVisibility,
    pendingApprovalRequestIds: input.pendingApprovalRequestIds,
  });

  const activeTurnHeaderIndex = input.isWorking
    ? lastResponseBoundaryIndex(visibleEntries) + 1
    : visibleEntries.length;

  const activeCompactionEntry = visibleEntries.find(
    (entry): entry is Extract<TimelineEntry, { kind: "work" }> =>
      timelineEntryIsCompaction(entry) &&
      entry.kind === "work" &&
      workEntryIsInActiveRun(entry.entry),
  );
  const activeRunIsCompaction =
    input.isWorking && unsettledRunId !== null && compactionRuns.has(unsettledRunId);
  const compactionRunFinished =
    activeRunIsCompaction &&
    compactedRunIds.has(unsettledRunId) &&
    activeCompactionEntry === undefined;
  const compactionOnlyRunFinished =
    compactionRunFinished &&
    !visibleEntries.some(
      (entry) =>
        timelineEntryRunId(entry) === unsettledRunId &&
        !timelineEntryIsCompaction(entry) &&
        !(entry.kind === "message" && isCompactionCommandMessage(entry.message)),
    );
  const runningCompactionRunId =
    activeRunIsCompaction && !compactionRunFinished ? unsettledRunId : null;
  const compactsOnReturn =
    runningCompactionRunId !== null && compactionRuns.get(runningCompactionRunId) === "onReturn";
  const resumeCompactionEntry =
    activeCompactionEntry?.entry.runId != null &&
    resumeCompactionAgeByEntryId.has(activeCompactionEntry.id)
      ? activeCompactionEntry
      : undefined;
  const activeCompactionRunId = compactsOnReturn
    ? runningCompactionRunId
    : (resumeCompactionEntry?.entry.runId ?? null);
  const endedRunId = input.latestRun?.turnEnded === true ? input.latestRun.runId : null;
  const zenAnswerLanded =
    input.toolCallVisibility === "zen" &&
    endedRunId !== null &&
    visibleEntries.findLastIndex((entry) => timelineEntryRunId(entry) === endedRunId) >=
      activeTurnHeaderIndex;
  const workingRowSuppressed =
    compactionOnlyRunFinished ||
    zenAnswerLanded ||
    (runningCompactionRunId !== null && activeCompactionRunId === null);
  const hasActiveCompaction =
    activeCompactionEntry !== undefined || (activeRunIsCompaction && !compactionRunFinished);

  const segments = visibleSessionRequestSegments(
    rawEntries,
    input.sessionRequests,
    input.historyGaps,
    input.sessionProviderThreadId,
  );
  const compactionState: SemanticCompactionState = {
    checkpoints: deriveCompactionPlan(rawEntries, input.sessionRequests, resolve, segments),
    compactionRuns,
    compactedRunIds,
    resumeCompactionAgeByEntryId,
    activeCompactionEntry,
    activeRunIsCompaction,
    compactionRunFinished,
    compactionOnlyRunFinished,
    runningCompactionRunId,
    compactsOnReturn,
    resumeCompactionEntry,
    activeCompactionRunId,
    hasActiveCompaction,
    workingRowSuppressed,
  };

  const failedRunIds = failedTimelineRunIds(visibleEntries, input.latestRun ?? null);
  const liveSubagentEntryIds = liveSubagentCardEntryIds(visibleEntries);
  const supersededFoldsByAnchorEntryId = deriveSupersededAttemptFolds(
    visibleEntries,
    failedRunIds,
    liveSubagentEntryIds,
    retainedAssistantReplyIds,
  );
  const supersededWorkItemIds = new Set(
    [...supersededFoldsByAnchorEntryId.values()].flatMap((fold) => fold.deferredWorkItemIds),
  );
  const collapsedSupersededEntryIds = new Set<string>();
  const expandedSupersededAttemptIds = new Set<RunAttemptId>();
  for (const fold of supersededFoldsByAnchorEntryId.values()) {
    if (isAttemptGroupExpanded(fold.attemptId, input)) {
      expandedSupersededAttemptIds.add(fold.attemptId);
    } else {
      for (const entryId of fold.hiddenEntryIds) {
        collapsedSupersededEntryIds.add(entryId);
      }
    }
  }
  if (input.pendingApprovalRequestIds?.size) {
    for (const entry of visibleEntries) {
      if (entry.kind === "work" && isPendingApproval(entry.entry)) {
        collapsedSupersededEntryIds.delete(entry.id);
      }
    }
  }

  const agents = deriveTurnAgents(
    visibleEntries,
    input,
    unsettledRunId,
    runlessWorkActive,
    failedRunIds,
    collapsedSupersededEntryIds,
  );
  const revertTurnCountByUserMessageId = input.supportsConversationRollback
    ? deriveRevertTurnCountByUserMessageId({
        timelineEntries: rawEntries,
        checkpoints: input.turnDiffSummaries,
        historyGaps: input.historyGaps,
        threadStartCheckpointAvailable: input.threadStartCheckpointAvailable === true,
        unsettledRunId,
        availableRevertTurnCounts: input.availableRevertTurnCounts,
      })
    : new Map<MessageId, number>();

  const waitingOnSubagentsCount =
    unsettledRunId === null
      ? 0
      : runningSubagentsAtRunTail(rawEntries, unsettledRunId, suppressedDelegateIds);

  const sortedLlmRequests = segments.flatMap((segment) =>
    segment.filter((request) => request.model !== "Tools/summaries"),
  );

  return {
    input,
    visibleEntries,
    unsettledRunId,
    runlessWorkActive,
    activeTurnHeaderIndex,
    activeVisualResponseRunIds,
    terminalAssistantEntryIds: terminalReplies.entryIds,
    terminalAssistantMessageIds: terminalReplies.messageIds,
    steerDetachedEntryIds,
    inFlightSteerAnswerIds,
    retainedAssistantReplyIds,
    failedRunIds,
    embeddedResultRunIds,
    revertTurnCountByUserMessageId,
    supersededFoldsByAnchorEntryId,
    collapsedSupersededEntryIds,
    expandedSupersededAttemptIds,
    supersededWorkItemIds,
    deferredWorkByRunId,
    compactionState,
    agents,
    waitingOnSubagentsCount,
    usageBounds: {
      promptStartMsList,
      minStartMsByRunId,
      maxEndMsByRunId,
    },
    sortedLlmRequests,
  };
}

function messageIsSteer(message: ChatMessage): boolean {
  return message.inputIntent === "steer" || message.inputIntent === "promoted_queued_to_steer";
}

export function timelineRowIsOwnUserMessage(
  row: MessagesTimelineRow | undefined,
): row is Extract<MessagesTimelineRow, { kind: "message" }> {
  return (
    row?.kind === "message" &&
    row.message.role === "user" &&
    resolveUserMessagePresentation(row.message).attribution === null
  );
}

export function timelineRowIsWorkLog(row: MessagesTimelineRow | undefined): boolean {
  return (
    row !== undefined &&
    (row.kind === "work" ||
      row.kind === "work-toggle" ||
      row.kind === "work-live" ||
      row.kind === "thinking" ||
      (row.kind === "event" &&
        (row.projectedItem.item.type === "run_interrupt_result" ||
          row.projectedItem.item.type === "subagent")))
  );
}

function rowStandaloneThreadCreatedItem(
  row: MessagesTimelineRow,
): OrchestrationV2ProjectedTurnItem | undefined {
  if (row.kind === "event" && row.projectedItem.item.type === "thread_created") {
    return row.projectedItem;
  }
  if (
    row.kind === "work" &&
    !row.isExpandedToolGroup &&
    row.groupedEntries.length === 1 &&
    row.groupedEntries[0]?.projectedItem?.item.type === "thread_created"
  ) {
    return row.groupedEntries[0].projectedItem;
  }
  return undefined;
}

export function attachCreatedThreadSummaries(
  rows: MessagesTimelineRow[],
  timelineEntries: ReadonlyArray<TimelineEntry>,
  deduplicateVisibleBeforeTerminal = false,
): MessagesTimelineRow[] {
  const terminalIndexes = new Map<RunId, number>();
  const createdByRun = new Map<RunId, Array<Extract<MessagesTimelineRow, { kind: "event" }>>>();
  const visibleCreatedEntryIds = new Set<string>();
  for (const [index, row] of rows.entries()) {
    if (row.kind === "message" && row.showAssistantMeta && row.message.runId) {
      terminalIndexes.set(row.message.runId, index);
    }
  }
  for (const entry of timelineEntries) {
    const projectedItem =
      entry.kind === "work"
        ? entry.entry.projectedItem
        : entry.kind === "event"
          ? entry.projectedItem
          : undefined;
    if (projectedItem?.item.type === "thread_created" && projectedItem.item.runId) {
      const runId = projectedItem.item.runId;
      const entries = createdByRun.get(runId) ?? [];
      entries.push({ kind: "event", id: entry.id, createdAt: entry.createdAt, projectedItem });
      createdByRun.set(runId, entries);
    }
  }
  if (deduplicateVisibleBeforeTerminal) {
    for (const [index, row] of rows.entries()) {
      const standaloneCreated = rowStandaloneThreadCreatedItem(row);
      if (standaloneCreated) {
        const runId = standaloneCreated.item.runId;
        const terminalIndex = runId === null ? undefined : terminalIndexes.get(runId);
        if (terminalIndex === undefined || index < terminalIndex) {
          visibleCreatedEntryIds.add(row.id);
        }
        continue;
      }
      if (
        row.kind === "work" ||
        row.kind === "work-live" ||
        row.kind === "work-toggle" ||
        row.kind === "thinking"
      ) {
        for (const entry of row.groupedEntries ?? []) {
          if (entry.projectedItem?.item.type !== "thread_created") continue;
          const runId = entry.projectedItem.item.runId;
          const terminalIndex = runId === null ? undefined : terminalIndexes.get(runId);
          if (
            (row.kind === "work" || row.expanded === true) &&
            (terminalIndex === undefined || index < terminalIndex)
          ) {
            visibleCreatedEntryIds.add(entry.id);
          }
        }
      }
    }
  }
  return rows.flatMap((row, index): MessagesTimelineRow[] => {
    const standaloneCreated = rowStandaloneThreadCreatedItem(row);
    if (standaloneCreated) {
      const runId = standaloneCreated.item.runId;
      const terminalIndex = runId === null ? undefined : terminalIndexes.get(runId);
      if (terminalIndex !== undefined && index > terminalIndex) {
        return [];
      }
    }
    if (row.kind === "message" && row.showAssistantMeta && row.message.runId) {
      const summaries = (createdByRun.get(row.message.runId) ?? []).filter(
        (entry) => !deduplicateVisibleBeforeTerminal || !visibleCreatedEntryIds.has(entry.id),
      );
      return [
        row,
        ...summaries.map((entry) => ({
          ...entry,
          id: `summary:${entry.id}`,
          resourceSummary: true,
        })),
      ];
    }
    return [row];
  });
}

export function attachTrailingToolGroupsToAssistant(
  rows: ReadonlyArray<MessagesTimelineRow>,
): MessagesTimelineRow[] {
  const messageRowsWithoutMeta = new Set<string>();
  const metaRowsAfterIndex = new Map<
    number,
    Extract<MessagesTimelineRow, { kind: "assistant-meta" }>
  >();

  for (const [messageIndex, row] of rows.entries()) {
    const runId = row.kind === "message" ? (row.message.runId ?? null) : null;
    if (
      row.kind !== "message" ||
      row.message.role !== "assistant" ||
      !row.showAssistantMeta ||
      runId === null
    ) {
      continue;
    }

    let lastTrailingWorkIndex = -1;
    let hasTrailingToolGroup = false;
    for (let index = messageIndex + 1; index < rows.length; index += 1) {
      const candidate = rows[index];
      if (!candidate || candidate.kind === "message") {
        break;
      }
      if (candidate.kind === "work-toggle" && candidate.runId === runId) {
        hasTrailingToolGroup = true;
        lastTrailingWorkIndex = index;
        continue;
      }
      if (
        candidate.kind === "event" &&
        (candidate.resourceSummary ||
          candidate.projectedItem.item.type === "run_interrupt_result") &&
        candidate.projectedItem.item.runId === runId
      ) {
        hasTrailingToolGroup = true;
        lastTrailingWorkIndex = index;
        continue;
      }
      if (
        candidate.kind === "work" &&
        candidate.groupedEntries.some((entry) => entry.runId === runId)
      ) {
        if (
          !candidate.isExpandedToolGroup &&
          candidate.groupedEntries.some(
            (entry) =>
              workLogEntryIsToolLike(entry) ||
              (entry.projectedItem?.item.type === "error" &&
                entry.projectedItem.item.status === "failed"),
          )
        ) {
          hasTrailingToolGroup = true;
        }
        if (hasTrailingToolGroup) {
          lastTrailingWorkIndex = index;
        }
      }
    }

    if (lastTrailingWorkIndex < 0) {
      continue;
    }

    messageRowsWithoutMeta.add(row.id);
    metaRowsAfterIndex.set(lastTrailingWorkIndex, {
      kind: "assistant-meta",
      id: `assistant-meta:${row.message.id}`,
      ...(row.projectedItem === undefined ? {} : { projectedItem: row.projectedItem }),
      createdAt: rows[lastTrailingWorkIndex]?.createdAt ?? row.message.updatedAt,
      message: row.message,
      showAssistantCopyButton: row.showAssistantCopyButton,
      assistantCopyStreaming: row.assistantCopyStreaming,
    });
  }

  const result: MessagesTimelineRow[] = [];
  for (const [index, row] of rows.entries()) {
    if (row.kind === "message" && messageRowsWithoutMeta.has(row.id)) {
      result.push({
        ...row,
        showAssistantMeta: false,
        showAssistantCopyButton: false,
        assistantMetaBelow: true,
      });
    } else {
      result.push(row);
    }
    const metaRow = metaRowsAfterIndex.get(index);
    if (metaRow) {
      result.push(metaRow);
    }
  }
  return result;
}

function groupInlineAgents(rows: MessagesTimelineRow[]): MessagesTimelineRow[] {
  let result: MessagesTimelineRow[] | undefined;
  for (let index = 0; index < rows.length; index++) {
    const first = rows[index]!;
    if (first.kind !== "event" || first.projectedItem.item.type !== "subagent") {
      result?.push(first);
      continue;
    }
    let grouped: OrchestrationV2ProjectedTurnItem[] | undefined;
    let last = first;
    for (;;) {
      const next = rows[index + 1];
      if (
        next?.kind !== "event" ||
        next.projectedItem.item.type !== "subagent" ||
        first.projectedItem.item.runId !== next.projectedItem.item.runId ||
        first.projectedItem.item.providerTurnId !== next.projectedItem.item.providerTurnId
      )
        break;
      result ??= rows.slice(0, index);
      grouped ??= [first.projectedItem];
      grouped.push(next.projectedItem);
      last = next;
      index++;
    }
    result?.push(
      grouped ? { ...first, agentDisclosure: last.agentDisclosure, subagents: grouped } : first,
    );
  }
  return result ?? rows;
}

export function normalizeTimelineRowAdjacency(input: MessagesTimelineRow[]): MessagesTimelineRow[] {
  const rows = groupInlineAgents(input);
  return rows.map((row, index) => {
    if (timelineRowIsWorkLog(row) && timelineRowIsWorkLog(rows[index + 1])) {
      return row.continuesWorkLog === true ? row : { ...row, continuesWorkLog: true };
    }
    if (!timelineRowIsOwnUserMessage(row)) return row;
    const previous = rows[index - 1];
    const groupedWithNext = timelineRowIsOwnUserMessage(rows[index + 1]);
    const groupedWithPrevious = timelineRowIsOwnUserMessage(previous);
    const continuesSteer =
      groupedWithPrevious && messageIsSteer(row.message) && messageIsSteer(previous.message);
    if (
      Boolean(row.groupedWithNext) === groupedWithNext &&
      Boolean(row.groupedWithPrevious) === groupedWithPrevious &&
      Boolean(row.continuesSteer) === continuesSteer
    ) {
      return row;
    }
    return { ...row, groupedWithNext, groupedWithPrevious, continuesSteer };
  });
}

function isPendingSteerRow(
  row: MessagesTimelineRow,
): row is Extract<MessagesTimelineRow, { kind: "message" }> {
  return (
    row.kind === "message" &&
    row.message.role === "user" &&
    messageIsSteer(row.message) &&
    row.projectedItem?.item.status === "pending"
  );
}

function isBlockingInteractionTailRow(
  row: MessagesTimelineRow,
  pendingApprovalRequestIds?: ReadonlySet<RuntimeRequestId>,
): boolean {
  if (row.kind !== "work") return false;
  return row.groupedEntries.some((entry) => {
    const item = entry.projectedItem?.item ?? entry.structuredPayload;
    if (item?.type === "approval_request") {
      return pendingApprovalRequestIds
        ? pendingApprovalRequestIds.has(item.requestId)
        : entry.toolLifecycleStatus !== "completed";
    }
    if (item?.type === "user_input_request") {
      return entry.questionAnswer === undefined && entry.toolLifecycleStatus !== "completed";
    }
    return false;
  });
}

export function pinPendingSteerRowsToBottom(
  rows: MessagesTimelineRow[],
  pendingApprovalRequestIds?: ReadonlySet<RuntimeRequestId>,
): MessagesTimelineRow[] {
  const pinned: MessagesTimelineRow[] = [];
  const rest: MessagesTimelineRow[] = [];
  for (const row of rows) {
    if (isPendingSteerRow(row)) {
      pinned.push(row);
    } else {
      rest.push(row);
    }
  }
  if (pinned.length === 0) return rows;

  let blockingTailStart = rest.length;
  while (
    blockingTailStart > 0 &&
    isBlockingInteractionTailRow(rest[blockingTailStart - 1]!, pendingApprovalRequestIds)
  ) {
    blockingTailStart -= 1;
  }
  const reordered = [
    ...rest.slice(0, blockingTailStart),
    ...pinned,
    ...rest.slice(blockingTailStart),
  ];

  return reordered.map((row, index) => {
    if (!timelineRowIsOwnUserMessage(row)) return row;
    const previous = reordered[index - 1];
    const groupedWithNext = timelineRowIsOwnUserMessage(reordered[index + 1]);
    const groupedWithPrevious = timelineRowIsOwnUserMessage(previous);
    const continuesSteer =
      groupedWithPrevious && messageIsSteer(row.message) && messageIsSteer(previous.message);
    if (
      Boolean(row.groupedWithNext) === groupedWithNext &&
      Boolean(row.groupedWithPrevious) === groupedWithPrevious &&
      Boolean(row.continuesSteer) === continuesSteer
    ) {
      return row;
    }
    const {
      groupedWithNext: _prevNext,
      groupedWithPrevious: _prevPrev,
      continuesSteer: _prevSteer,
      ...restRow
    } = row;
    return {
      ...restRow,
      ...(groupedWithNext ? { groupedWithNext: true } : {}),
      ...(groupedWithPrevious ? { groupedWithPrevious: true } : {}),
      ...(continuesSteer ? { continuesSteer: true } : {}),
    };
  });
}

export function finalizeProjectedTimelineRows(
  rows: MessagesTimelineRow[],
  facts: TimelineTurnFacts,
  resolve: MessageResolver,
  usageByReply?: ReadonlyMap<ChatMessage, NormalizedUsageMetrics>,
): MessagesTimelineRow[] {
  const withUsage = attachTurnUsageLedgerToRows(rows, facts.input.sessionRequests, {
    precomputedBounds: facts.usageBounds,
    sortedLlmRequests: facts.sortedLlmRequests,
    usageByReply,
  });
  const withCompactions = injectInferredCompactionRows(
    withUsage,
    facts.input.timelineEntries,
    facts.input.sessionRequests,
    resolve,
    facts.compactionState.checkpoints.inferred,
  );
  return pinPendingSteerRowsToBottom(withCompactions, facts.input.pendingApprovalRequestIds);
}
