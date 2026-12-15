import * as Equal from "effect/Equal";
import { mSource, msg } from "gt-react";
import { historyGapSeamsByRow } from "@t3tools/client-runtime/state/threads";
import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import {
  summarizeToolGroup,
  toolGroupAction,
  toolGroupSummaryKind,
  type ToolGroupSummaryKind,
} from "@t3tools/client-runtime/work-log/presentation";
import {
  isCompactionCommandMessage,
  RunId,
  type OrchestrationV2ProjectedTurnItem,
  type ProviderTurnId,
  type RunAttemptId,
  type UsageSessionRequest,
} from "@t3tools/contracts";
import { claudeResumeCompactionAge } from "@t3tools/shared/claudeCompaction";
import { collectToolFilePaths, isJavaScriptReplTool } from "@t3tools/shared/toolActivity";
import { formatWorkspaceRelativePath } from "../../filePathDisplay";
import type { MessageResolver } from "../../i18n/messages";
import type { WorkLogEntry } from "../../session-logic";
import type { ChatMessage } from "../../types";
import { workEntryDisplayLabel, type MessagesTimelineRow } from "./MessagesTimeline.logic";
import {
  attachCreatedThreadSummaries,
  attachTrailingToolGroupsToAssistant,
  buildContextCompactionRowFromWorkEntry,
  buildPendingCompactionCommandRow,
  buildWaitingOnSubagentsThinkingRow,
  buildWorkingIndicatorRow,
  createTimelineRowPredicates,
  dateTimeMs,
  deferredWorkItemIds,
  finalizeProjectedTimelineRows,
  injectWorktreeSetupRows,
  isHopEligibleWorkEntry,
  normalizeTimelineRowAdjacency,
  parseIsoMs,
  replyCompletedMs,
  replyStartedMs,
  resolveWorktreeSetupFlags,
  SEQUENTIAL_TOOL_HOP_GAP_MS,
  timelineEntryHistoryOrdinal,
  viewedImagesRows,
  workEntryCompletedMs,
  workEntryIsVisibleInGroup,
  workEntryStartedMs,
  workGroupId,
  type TimelineTurnFacts,
} from "./timelineTurnFacts";
import { isTimelineDisclosureOpen, requestTurnGroupDisclosureId } from "./timelineDisclosureStore";
import {
  aggregateTurnGroupUsageMetrics,
  buildNormalizedUsageMetrics,
  formatHopDurationSec,
  formatHopTokens,
  formatHopTps,
  formatHopUsd,
  MAX_REASONABLE_INFERENCE_DURATION_SEC,
  TURN_USAGE_START_SLACK_MS,
  TURN_USAGE_END_SLACK_MS,
  type NormalizedUsageMetrics,
} from "./timelineUsageLedger";
import {
  resolveTimelineDetailPolicy,
  isCommentaryGrouped,
  isProcessContentDefaultCollapsed,
  isProcessGrouped,
  isTimelineEntryRequiredVisible,
  isTimelineSteerEntry,
  resolveTimelineEntryPolicy,
  type TimelineDetailPolicy,
} from "./transcriptPolicy";

export { formatHopDurationSec, formatHopTokens, formatHopTps, formatHopUsd };

export interface TimelineRequestHopUsage {
  readonly model: string;
  readonly exactRequestCount?: number | undefined;
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly cacheMiss: boolean;
  readonly costUsd: number | null;
  readonly partialCost: boolean;
}

export interface TimelineRequestHopReply {
  readonly id: string;
  readonly message: ChatMessage;
  readonly flatTurnUsage?: NormalizedUsageMetrics;
  readonly projectedItem?: OrchestrationV2ProjectedTurnItem;
  readonly showAssistantMeta: boolean;
  readonly suppressEmptyResponse?: boolean;
  readonly showAssistantCopyButton: boolean;
  readonly assistantCopyStreaming: boolean;
}

export interface TimelineRequestHopThought {
  readonly id: string;
  readonly entries: ReadonlyArray<WorkLogEntry>;
  readonly heading: string | null;
  readonly previewLine: string;
  readonly body: string;
  readonly streaming: boolean;
  readonly estimatedTokens: number;
}

interface TimelineRequestHopPolicyBlock {
  readonly policy: { readonly grouped: boolean; readonly collapsed: boolean };
}

export type TimelineRequestHopBodyBlock =
  | ({
      readonly kind: "reasoning";
    } & TimelineRequestHopThought &
      TimelineRequestHopPolicyBlock)
  | ({
      readonly kind: "tool-group";
      readonly id: string;
      readonly entries: ReadonlyArray<WorkLogEntry>;
      readonly summary: string;
      readonly summaryKind: ToolGroupSummaryKind;
    } & TimelineRequestHopPolicyBlock);

export interface TimelineRequestHopRowData {
  readonly kind: "request-hop";
  readonly deferredWorkItemIds?: ReadonlyArray<string> | undefined;
  readonly id: string;
  readonly createdAt: string;
  readonly runId: RunId | null;
  readonly historyEndOrdinal?: number | undefined;
  readonly blocks: ReadonlyArray<TimelineRequestHopBodyBlock>;
  readonly thought: TimelineRequestHopThought | null;
  readonly tools: ReadonlyArray<WorkLogEntry>;
  readonly reply?: TimelineRequestHopReply;
  readonly replyPlacement: "canvas";
  readonly disclosureEligible: boolean;
  readonly defaultExpanded?: boolean | undefined;
  readonly running: boolean;
  readonly startedAtMs: number | null;
  readonly inferenceDurationSec: number | null;
  readonly usage: TimelineRequestHopUsage | null;
}

export type TimelineRequestTurnGroupItem =
  | { readonly kind: "hop"; readonly hop: TimelineRequestHopRowData }
  | { readonly kind: "commentary"; readonly id: string; readonly reply: TimelineRequestHopReply };

export interface TimelineRequestTurnGroupRowData {
  readonly kind: "request-turn-group";
  readonly deferredWorkItemIds?: ReadonlyArray<string> | undefined;
  readonly id: string;
  readonly createdAt: string;
  readonly runId: RunId | null;
  readonly historyEndOrdinal?: number | undefined;
  readonly hops: ReadonlyArray<TimelineRequestHopRowData>;
  readonly items?: ReadonlyArray<TimelineRequestTurnGroupItem> | undefined;
  readonly totalDurationSec: number | null;
  readonly exactRequestCount?: number | null | undefined;
  readonly requestCount: number;
  readonly stepCount: number;
  readonly totalOutputTokens: number;
  readonly totalCostUsd: number | null;
  readonly partialCost: boolean;
  readonly hasCacheMiss: boolean;
  readonly revealNonce?: number | undefined;
}

const HEADING_THOUGHT_RE = /^\s*\*\*([^*\r\n]+)\*\*[ \t]*(?:\r?\n([\s\S]*))?$/;
const GENERIC_THOUGHT_TITLES = new Set(["thinking", "thought", "reasoning", "思考", "思考过程"]);
const MAX_REASONABLE_HOP_DURATION_SEC = MAX_REASONABLE_INFERENCE_DURATION_SEC;
const MAX_REQUEST_TIMESTAMP_SLACK_MS = 120_000;
const CONTINUOUS_STREAM_SLACK_SEC = 5;

function findLastIndexAtOrBefore<T>(
  items: ReadonlyArray<T>,
  target: number,
  value: (item: T) => number | null,
): number {
  let low = 0;
  let high = items.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    const candidate = value(items[middle]!);
    if (candidate !== null && candidate <= target) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
}

function isAscending<T>(items: ReadonlyArray<T>, value: (item: T) => number | null): boolean {
  let previous: number | null = null;
  for (const item of items) {
    const next = value(item);
    if (next === null) continue;
    if (previous !== null && next < previous) return false;
    previous = next;
  }
  return true;
}

interface TimedUsageSpanCandidate {
  readonly span: CapsuleRequestSpan;
  readonly unfilteredBounds: ReturnType<typeof computeHopOwnBounds>;
}

function usageSpanStartMs(candidate: TimedUsageSpanCandidate): number | null {
  return (
    candidate.unfilteredBounds.startMs ??
    candidate.unfilteredBounds.endMs ??
    candidate.span.causalStartMs
  );
}

function usageSpanEndMs(candidate: TimedUsageSpanCandidate): number | null {
  const startMs = usageSpanStartMs(candidate);
  const endMs = candidate.unfilteredBounds.endMs ?? startMs;
  if (startMs === null) return endMs;
  if (endMs === null) return startMs;
  return Math.max(startMs, endMs);
}

function requestToSpanDistanceMs(
  request: UsageSessionRequest,
  candidate: TimedUsageSpanCandidate,
): number {
  const ts = request.timestampMs;
  const startMs = usageSpanStartMs(candidate);
  if (!Number.isFinite(ts) || startMs === null) return 0;
  const endMs = usageSpanEndMs(candidate) ?? startMs;
  if (ts < startMs) return startMs - ts;
  if (ts > endMs) return ts - endMs;
  return 0;
}

/**
 * Order-preserving min-distance alignment when `requests.length < spans.length`
 * (e.g. one LLM request split across detached canvas commentary, or live/partial usage sync).
 * Ties prefer earlier spans so untimed synthetic fixtures keep prefix order.
 */
function alignSparseRequestsToSpans<TSpan extends TimedUsageSpanCandidate>(
  requests: ReadonlyArray<UsageSessionRequest>,
  spans: ReadonlyArray<TSpan>,
): ReadonlyArray<TSpan> {
  const reqCount = requests.length;
  const spanCount = spans.length;
  if (reqCount === 0 || spanCount === 0) return [];
  if (reqCount >= spanCount) return spans.slice(0, reqCount);

  const bestCost: Float64Array[] = Array.from({ length: reqCount }, () =>
    new Float64Array(spanCount).fill(Number.POSITIVE_INFINITY),
  );
  const chosenSpan: Int32Array[] = Array.from({ length: reqCount }, () =>
    new Int32Array(spanCount).fill(-1),
  );

  for (let spanIdx = 0; spanIdx <= spanCount - reqCount; spanIdx += 1) {
    const dist = requestToSpanDistanceMs(requests[0]!, spans[spanIdx]!);
    const prevBest = spanIdx > 0 ? bestCost[0]![spanIdx - 1]! : Number.POSITIVE_INFINITY;
    if (dist < prevBest) {
      bestCost[0]![spanIdx] = dist;
      chosenSpan[0]![spanIdx] = spanIdx;
    } else {
      bestCost[0]![spanIdx] = prevBest;
      chosenSpan[0]![spanIdx] = chosenSpan[0]![spanIdx - 1]!;
    }
  }

  for (let reqIdx = 1; reqIdx < reqCount; reqIdx += 1) {
    const maxSpanIdx = spanCount - (reqCount - reqIdx);
    for (let spanIdx = reqIdx; spanIdx <= maxSpanIdx; spanIdx += 1) {
      const matchCost =
        bestCost[reqIdx - 1]![spanIdx - 1]! +
        requestToSpanDistanceMs(requests[reqIdx]!, spans[spanIdx]!);
      const prevBest =
        spanIdx > reqIdx ? bestCost[reqIdx]![spanIdx - 1]! : Number.POSITIVE_INFINITY;
      if (matchCost < prevBest) {
        bestCost[reqIdx]![spanIdx] = matchCost;
        chosenSpan[reqIdx]![spanIdx] = spanIdx;
      } else {
        bestCost[reqIdx]![spanIdx] = prevBest;
        chosenSpan[reqIdx]![spanIdx] = chosenSpan[reqIdx]![spanIdx - 1]!;
      }
    }
  }

  const matched: TSpan[] = Array.from({ length: reqCount });
  let cursor = spanCount - 1;
  for (let reqIdx = reqCount - 1; reqIdx >= 0; reqIdx -= 1) {
    const picked = chosenSpan[reqIdx]![cursor]!;
    matched[reqIdx] = spans[picked]!;
    cursor = picked - 1;
  }
  return matched;
}

export function stripInlineMarkdown(line: string): string {
  return line
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]*(?:#{1,6}|[-*+]|\d+\.)[ \t]+/, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`+|~~/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function firstNonEmptyStrippedLine(text: string): string {
  let start = 0;
  while (start <= text.length) {
    const newline = text.indexOf("\n", start);
    const end = newline === -1 ? text.length : newline;
    const line = stripInlineMarkdown(text.slice(start, end).replace(/\r$/, ""));
    if (line.length > 0) return line;
    if (newline === -1) break;
    start = newline + 1;
  }
  return "";
}

export function estimateStreamingTokens(text: string): number {
  return text.length > 0 ? Math.max(1, Math.round(text.length / 3.6)) : 0;
}

export function buildRequestHopThought(
  entries: ReadonlyArray<WorkLogEntry>,
): TimelineRequestHopThought | null {
  if (entries.length === 0) return null;
  const raw = entries
    .map((entry) => entry.detail?.trim() ?? "")
    .filter((part) => part.length > 0)
    .join("\n\n");
  const explicitTitleRaw =
    entries
      .map((entry) => entry.projectedItem?.item.title?.trim() ?? "")
      .find((title) => title.length > 0 && !GENERIC_THOUGHT_TITLES.has(title.toLowerCase())) ??
    null;
  const streaming = entries.some((entry) => entry.toolLifecycleStatus === "inProgress");
  if (raw.length === 0 && explicitTitleRaw === null && !streaming) return null;

  const headingMatch = HEADING_THOUGHT_RE.exec(raw);
  const inlineHeading = headingMatch?.[1] ? stripInlineMarkdown(headingMatch[1]) : null;
  const heading =
    inlineHeading && inlineHeading.length > 0
      ? inlineHeading
      : explicitTitleRaw
        ? stripInlineMarkdown(explicitTitleRaw)
        : null;
  const body = inlineHeading !== null ? (headingMatch?.[2] ?? "").trim() : raw;
  return {
    id: entries[0]!.id,
    heading: heading && heading.length > 0 ? heading : null,
    body,
    previewLine: firstNonEmptyStrippedLine(raw),
    streaming,
    estimatedTokens: estimateStreamingTokens(raw),
    entries,
  };
}

export function requestHopToolTarget(
  entry: WorkLogEntry,
  workspaceRoot: string | undefined,
  resolve: MessageResolver = mSource,
): string {
  const command = entry.command?.trim();
  if (command) return commandDisplayText(command);

  const item = entry.projectedItem?.item ?? entry.structuredPayload;
  if (item?.type === "file_change") {
    const primary = formatWorkspaceRelativePath(item.fileName, workspaceRoot);
    const extraCount = Math.max(0, (entry.changedFiles?.length ?? 1) - 1);
    return extraCount > 0 ? `${primary} (+${extraCount})` : primary;
  }

  if (item?.type === "dynamic_tool" && isJavaScriptReplTool(item.toolName)) {
    const inputRecord =
      typeof item.input === "object" && item.input !== null
        ? (item.input as Record<string, unknown>)
        : null;
    const code = typeof inputRecord?.["code"] === "string" ? inputRecord["code"].trim() : "";
    if (code.length > 0) return code.replace(/\s+/g, " ");
  }

  const action = toolGroupAction(entry);
  if (action === "read" || action === "edit") {
    const rawPaths =
      (entry.changedFiles?.length ?? 0) > 0
        ? entry.changedFiles!
        : item?.type === "dynamic_tool"
          ? collectToolFilePaths({ input: item.input })
          : entry.toolData !== null &&
              typeof entry.toolData === "object" &&
              !Array.isArray(entry.toolData)
            ? collectToolFilePaths(entry.toolData as Record<string, unknown>)
            : [];
    if (rawPaths.length > 0) {
      const formatted = [
        ...new Set(
          rawPaths.map((filePath) => formatWorkspaceRelativePath(filePath, workspaceRoot)),
        ),
      ];
      if (formatted.length <= 2) return formatted.join(", ");
      return `${formatted[0]} (+${formatted.length - 1})`;
    }
  }

  if (item?.type === "file_search" && item.pattern?.trim()) {
    return item.pattern.trim();
  }
  if (item?.type === "web_search" && item.patterns?.length) {
    const joined = item.patterns
      .map((pattern) => pattern.trim())
      .filter(Boolean)
      .join(", ");
    if (joined.length > 0) return joined;
  }

  return workEntryDisplayLabel(entry, workspaceRoot, resolve);
}

export function requestHopToolDiffCounts(
  entry: WorkLogEntry,
): { readonly additions: number; readonly deletions: number } | null {
  const item = entry.projectedItem?.item ?? entry.structuredPayload;
  if (item?.type !== "file_change") return null;
  if (item.additions !== undefined || item.deletions !== undefined) {
    return {
      additions: item.additions ?? 0,
      deletions: item.deletions ?? 0,
    };
  }
  if (item.diffStr) {
    let additions = 0;
    let deletions = 0;
    for (const line of item.diffStr.split(/\r?\n/)) {
      if (line.startsWith("+") && !line.startsWith("+++")) additions += 1;
      else if (line.startsWith("-") && !line.startsWith("---")) deletions += 1;
    }
    if (additions > 0 || deletions > 0) return { additions, deletions };
  }
  return null;
}

interface HopBoundsSubject {
  readonly thoughts: ReadonlyArray<WorkLogEntry>;
  readonly tools: ReadonlyArray<WorkLogEntry>;
  readonly pairedReply?: TimelineRequestHopReply;
}

function computeHopOwnBounds(hop: HopBoundsSubject): {
  readonly startMs: number | null;
  readonly endMs: number | null;
  readonly maxContinuousMs: number;
} {
  let startMs: number | null = null;
  let endMs: number | null = null;
  let maxContinuousMs = 0;
  const takeStart = (ms: number | null) => {
    if (ms !== null && (startMs === null || ms < startMs)) startMs = ms;
  };
  const takeEnd = (ms: number | null) => {
    if (ms !== null && (endMs === null || ms > endMs)) endMs = ms;
  };
  const takeContinuous = (started: number | null, completed: number | null) => {
    if (started !== null && completed !== null) {
      maxContinuousMs = Math.max(maxContinuousMs, completed - started);
    }
  };
  const takeEntry = (entry: WorkLogEntry) => {
    const started = workEntryStartedMs(entry);
    const completed = workEntryCompletedMs(entry);
    takeStart(started ?? completed);
    takeEnd(completed ?? started);
    takeContinuous(
      dateTimeMs(entry.projectedItem?.item.startedAt),
      dateTimeMs(entry.projectedItem?.item.completedAt),
    );
  };
  for (const thought of hop.thoughts) takeEntry(thought);
  for (const tool of hop.tools) takeEntry(tool);
  if (hop.pairedReply) {
    const started = replyStartedMs(hop.pairedReply);
    const completed = replyCompletedMs(hop.pairedReply);
    takeStart(started ?? completed);
    takeEnd(completed ?? started);
    takeContinuous(
      dateTimeMs(hop.pairedReply.projectedItem?.item.startedAt),
      dateTimeMs(hop.pairedReply.projectedItem?.item.completedAt),
    );
  }
  return { startMs, endMs, maxContinuousMs };
}

function computeHopInferenceDurationSec(
  pairedRequests: ReadonlyArray<UsageSessionRequest>,
  prevHopEndMs: number | null,
  nextHopStartMs: number | null,
  own: ReturnType<typeof computeHopOwnBounds>,
): number | null {
  let startMs = own.startMs;
  let endMs = own.endMs;

  for (const req of pairedRequests) {
    const ts = req.timestampMs;
    if (!Number.isFinite(ts)) continue;
    if (prevHopEndMs !== null && ts < prevHopEndMs) continue;
    if (nextHopStartMs !== null && ts > nextHopStartMs) continue;
    if (
      own.startMs !== null &&
      ts < own.startMs &&
      own.startMs - ts > MAX_REQUEST_TIMESTAMP_SLACK_MS
    ) {
      continue;
    }
    const anchorEnd = own.endMs ?? own.startMs;
    if (anchorEnd !== null && ts > anchorEnd && ts - anchorEnd > MAX_REQUEST_TIMESTAMP_SLACK_MS) {
      continue;
    }
    if (startMs === null || ts < startMs) startMs = ts;
    if (endMs === null || ts > endMs) endMs = ts;
  }

  if (startMs === null || endMs === null || endMs <= startMs) {
    return null;
  }
  const durationSec = (endMs - startMs) / 1_000;
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return null;
  }
  const minContinuousMs = Math.max(0, (durationSec - CONTINUOUS_STREAM_SLACK_SEC) * 1_000);
  if (durationSec > MAX_REASONABLE_HOP_DURATION_SEC && own.maxContinuousMs < minContinuousMs) {
    return null;
  }
  return durationSec;
}

interface CapsuleAtomPolicy {
  readonly grouped: boolean;
  readonly collapsed: boolean;
}

type CapsuleSpanAtom =
  | {
      readonly kind: "thinking";
      readonly id: string;
      readonly entry: WorkLogEntry;
      readonly policy: CapsuleAtomPolicy;
    }
  | {
      readonly kind: "tool";
      readonly id: string;
      readonly entry: WorkLogEntry;
      readonly policy: CapsuleAtomPolicy;
      readonly pinnedBySafetyInvariant: boolean;
    };

interface CapsulePairedReply {
  readonly entryId: string;
  readonly createdAt: string;
  readonly reply: TimelineRequestHopReply;
  readonly canvasMessageRow: Extract<MessagesTimelineRow, { kind: "message" }>;
  readonly groupedCommentary: boolean;
}

interface CapsuleRequestSpan {
  readonly turnKey: string;
  readonly segmentRunId: RunId;
  readonly requestOrdinal: number;
  readonly runId: RunId | null;
  providerTurnId: ProviderTurnId | null;
  attemptId: RunAttemptId | null;
  createdAt: string;
  historyEndOrdinal: number | undefined;
  causalStartMs: number | null;
  readonly placeholder: boolean;
  readonly thoughts: WorkLogEntry[];
  readonly tools: WorkLogEntry[];
  readonly atoms: CapsuleSpanAtom[];
  pairedReply?: CapsulePairedReply;
}

interface SpanToolStats {
  hasInProgressTool: boolean;
  latestToolStartMs: number | null;
  latestToolEndMs: number | null;
}

interface CapsuleTimelineTurn {
  readonly turnKey: string;
  readonly startMs: number | null;
  readonly spans: CapsuleRequestSpan[];
}

type CapsuleStreamNode =
  | { readonly kind: "row"; readonly row: MessagesTimelineRow }
  | { readonly kind: "span"; readonly span: CapsuleRequestSpan };

function deriveCapsuleSpans(
  facts: TimelineTurnFacts,
  detailPolicy: TimelineDetailPolicy,
  resolve: MessageResolver,
): {
  readonly turns: ReadonlyArray<CapsuleTimelineTurn>;
  readonly stream: ReadonlyArray<CapsuleStreamNode>;
} {
  const {
    input,
    visibleEntries,
    unsettledRunId,
    runlessWorkActive,
    activeTurnHeaderIndex,
    activeVisualResponseRunIds,
    terminalAssistantEntryIds,
    steerDetachedEntryIds,
    embeddedResultRunIds,
    revertTurnCountByUserMessageId,
    supersededFoldsByAnchorEntryId,
    collapsedSupersededEntryIds,
    expandedSupersededAttemptIds,
    compactionState,
  } = facts;
  const { runIdIsActiveResponse, workEntryIsInActiveRun, isHiddenDeferredTurnAnchor } =
    createTimelineRowPredicates({
      isWorking: input.isWorking,
      runlessWorkActive,
      unsettledRunId,
      activeVisualResponseRunIds,
      detailPolicy,
      toolCallVisibility: input.toolCallVisibility,
      pendingApprovalRequestIds: input.pendingApprovalRequestIds,
    });

  const visibleEntryById = new Map(visibleEntries.map((entry) => [entry.id, entry]));
  const commentaryGrouped = isCommentaryGrouped(detailPolicy);
  const spanToolStats = new WeakMap<CapsuleRequestSpan, SpanToolStats>();

  const turns: CapsuleTimelineTurn[] = [];
  const stream: CapsuleStreamNode[] = [];
  let currentTurn: CapsuleTimelineTurn | null = null;
  let currentSpan: CapsuleRequestSpan | null = null;
  let activeSteerId: string | null = null;
  let ordinalInTurn = 0;
  let workingRowEmitted = false;

  const ensureTurn = (fallbackKey: string, startMs: number | null): CapsuleTimelineTurn => {
    let turn = currentTurn;
    if (!turn) {
      turn = { turnKey: fallbackKey, startMs, spans: [] };
      turns.push(turn);
      ordinalInTurn = 0;
      currentTurn = turn;
    }
    return turn;
  };

  const resolveSegmentRunId = (turn: CapsuleTimelineTurn, runId: RunId | null): RunId => {
    const baseKey = runId ?? `runless:${turn.turnKey}`;
    return RunId.make(activeSteerId === null ? baseKey : `${baseKey}::steer:${activeSteerId}`);
  };

  const openSpan = (
    turn: CapsuleTimelineTurn,
    runId: RunId | null,
    createdAt: string,
    causalStartMs: number | null,
    historyEndOrdinal: number | undefined,
    placeholder: boolean,
    providerTurnId: ProviderTurnId | null = null,
    attemptId: RunAttemptId | null = null,
  ): CapsuleRequestSpan => {
    const span: CapsuleRequestSpan = {
      turnKey: turn.turnKey,
      segmentRunId: resolveSegmentRunId(turn, runId),
      requestOrdinal: ordinalInTurn,
      runId,
      providerTurnId,
      attemptId,
      createdAt,
      historyEndOrdinal,
      causalStartMs,
      placeholder,
      thoughts: [],
      tools: [],
      atoms: [],
    };
    ordinalInTurn += 1;
    spanToolStats.set(span, {
      hasInProgressTool: false,
      latestToolStartMs: null,
      latestToolEndMs: null,
    });
    turn.spans.push(span);
    stream.push({ kind: "span", span });
    return span;
  };

  const hasIncompatibleSpanScope = (
    span: CapsuleRequestSpan,
    providerTurnId: ProviderTurnId | null,
    attemptId: RunAttemptId | null,
  ): boolean =>
    (span.providerTurnId !== null &&
      providerTurnId !== null &&
      span.providerTurnId !== providerTurnId) ||
    (span.attemptId !== null && attemptId !== null && span.attemptId !== attemptId);

  const bindSpanScope = (
    span: CapsuleRequestSpan,
    providerTurnId: ProviderTurnId | null,
    attemptId: RunAttemptId | null,
  ): void => {
    if (span.providerTurnId === null && providerTurnId !== null) {
      span.providerTurnId = providerTurnId;
    }
    if (span.attemptId === null && attemptId !== null) {
      span.attemptId = attemptId;
    }
  };

  const buildMessageRow = (
    entry: Extract<(typeof visibleEntries)[number], { kind: "message" }>,
  ): Extract<MessagesTimelineRow, { kind: "message" }> => {
    const isAssistant = entry.message.role === "assistant";
    const assistantInProgress =
      isAssistant &&
      (entry.message.streaming ||
        (runIdIsActiveResponse(entry.message.runId) && input.latestRun?.turnEnded !== true));
    return {
      kind: "message",
      id: entry.id,
      historyEndOrdinal: entry.historyOrdinal,
      createdAt: entry.createdAt,
      message: entry.message,
      ...(entry.projectedItem === undefined ? {} : { projectedItem: entry.projectedItem }),
      showAssistantMeta: isAssistant && !assistantInProgress,
      suppressEmptyResponse:
        isAssistant && entry.message.runId != null && embeddedResultRunIds.has(entry.message.runId),
      showAssistantCopyButton: true,
      assistantCopyStreaming: entry.message.streaming || assistantInProgress,
      revertTurnCount:
        entry.message.role === "user"
          ? revertTurnCountByUserMessageId.get(entry.message.id)
          : undefined,
    };
  };

  const maybeEmitWorkingRow = () => {
    if (workingRowEmitted || !input.isWorking) return;
    workingRowEmitted = true;
    const workingRow = buildWorkingIndicatorRow(input, compactionState);
    if (workingRow) {
      currentSpan = null;
      stream.push({
        kind: "row",
        row: facts.agents.working ? { ...workingRow, agents: facts.agents.working } : workingRow,
      });
    }
  };

  const gapSeams = historyGapSeamsByRow(
    input.historyGaps,
    visibleEntries,
    timelineEntryHistoryOrdinal,
  );
  for (let i = 0; i < visibleEntries.length; i += 1) {
    const entry = visibleEntries[i]!;
    if (gapSeams.has(entry.id)) {
      currentSpan = null;
      currentTurn = null;
      activeSteerId = null;
    }
    if (i === activeTurnHeaderIndex) {
      maybeEmitWorkingRow();
    }

    const supersededFold = supersededFoldsByAnchorEntryId.get(entry.id);
    if (supersededFold) {
      currentSpan = null;
      const expanded = expandedSupersededAttemptIds.has(supersededFold.attemptId);
      stream.push({
        kind: "row",
        row: {
          kind: "attempt-group",
          deferredWorkItemIds: supersededFold.deferredWorkItemIds,
          id: `attempt-group:${supersededFold.attemptId}`,
          createdAt: supersededFold.createdAt,
          historyEndOrdinal: expanded
            ? timelineEntryHistoryOrdinal(entry)
            : timelineEntryHistoryOrdinal(
                visibleEntryById.get([...supersededFold.hiddenEntryIds].at(-1)!),
              ),
          runId: supersededFold.runId,
          attemptId: supersededFold.attemptId,
          label: resolve(msg("Superseded attempt")),
          expanded,
        },
      });
    }

    if (collapsedSupersededEntryIds.has(entry.id) || facts.agents.hidden.has(entry.id)) {
      continue;
    }

    if (
      entry.kind === "event" &&
      (entry.projectedItem.item.type === "run_interrupt_request" ||
        (entry.projectedItem.item.type === "run_interrupt_result" &&
          entry.projectedItem.item.runId !== null &&
          compactionState.compactionRuns.has(entry.projectedItem.item.runId) &&
          compactionState.compactedRunIds.has(entry.projectedItem.item.runId)))
    ) {
      continue;
    }

    if (
      entry.kind === "work" &&
      entry.entry.runId != null &&
      compactionState.compactedRunIds.has(entry.entry.runId) &&
      entry.entry.questionAnswer !== undefined &&
      claudeResumeCompactionAge(entry.entry.questionAnswer) !== null
    ) {
      continue;
    }

    if (entry.kind === "work" && entry.entry.sourceActivityKind === "context-compaction") {
      currentSpan = null;
      const compactionRow = buildContextCompactionRowFromWorkEntry(
        entry,
        workEntryIsInActiveRun(entry.entry),
        compactionState,
        resolve,
        input.locale,
      );
      if (compactionRow) stream.push({ kind: "row", row: compactionRow });
      continue;
    }

    if (
      entry.kind === "message" &&
      entry.message.runId !== null &&
      isCompactionCommandMessage(entry.message)
    ) {
      currentSpan = null;
      const pendingRow = buildPendingCompactionCommandRow(
        entry,
        entry.message.runId,
        compactionState,
        resolve,
      );
      if (pendingRow) stream.push({ kind: "row", row: pendingRow });
      continue;
    }

    if (entry.kind === "message" && entry.message.role === "user") {
      currentSpan = null;
      const isSteer = isTimelineSteerEntry(entry);
      if (isSteer) {
        activeSteerId = entry.id;
        currentTurn = ensureTurn(entry.message.runId ?? entry.id, parseIsoMs(entry.createdAt));
      } else {
        activeSteerId = null;
        currentTurn = {
          turnKey: entry.id,
          startMs: parseIsoMs(entry.createdAt),
          spans: [],
        };
        turns.push(currentTurn);
        ordinalInTurn = 0;
      }
      stream.push({ kind: "row", row: buildMessageRow(entry) });
      continue;
    }

    if (entry.kind === "proposed-plan") {
      currentSpan = null;
      stream.push({
        kind: "row",
        row: {
          kind: "proposed-plan",
          id: entry.id,
          historyEndOrdinal: entry.historyOrdinal,
          createdAt: entry.createdAt,
          proposedPlan: entry.proposedPlan,
        },
      });
      continue;
    }

    if (entry.kind === "html-render") {
      currentSpan = null;
      stream.push({
        kind: "row",
        row: {
          kind: "html-render",
          id: entry.id,
          historyEndOrdinal: entry.historyOrdinal,
          createdAt: entry.createdAt,
          htmlRender: entry.htmlRender,
        },
      });
      continue;
    }

    if (entry.kind === "sent-message") {
      currentSpan = null;
      stream.push({
        kind: "row",
        row: {
          kind: "sent-message",
          id: entry.id,
          historyEndOrdinal: entry.historyOrdinal,
          createdAt: entry.createdAt,
          text: entry.text,
        },
      });
      continue;
    }

    if (entry.kind === "mcp-app") {
      currentSpan = null;
      stream.push({
        kind: "row",
        row: {
          kind: "mcp-app",
          id: entry.id,
          historyEndOrdinal: entry.historyOrdinal,
          createdAt: entry.createdAt,
          sourceThreadId: entry.sourceThreadId,
          itemId: entry.itemId,
          revision: entry.revision,
          mcpApp: entry.mcpApp,
        },
      });
      continue;
    }

    if (entry.kind === "event") {
      currentSpan = null;
      stream.push({
        kind: "row",
        row: {
          kind: "event",
          id: entry.id,
          createdAt: entry.createdAt,
          projectedItem: entry.projectedItem,
          agentDisclosure: facts.agents.disclosures.get(entry.id),
        },
      });
      continue;
    }

    if (entry.kind === "work") {
      const workEntry = entry.entry;
      if (isHiddenDeferredTurnAnchor(workEntry)) {
        continue;
      }
      if (!isHopEligibleWorkEntry(workEntry, input.pendingApprovalRequestIds)) {
        currentSpan = null;
        if (
          workEntry.itemType !== "reasoning" ||
          workEntryIsVisibleInGroup(workEntry, workEntryIsInActiveRun(workEntry))
        ) {
          stream.push({
            kind: "row",
            row: {
              kind: "work",
              id: entry.id,
              createdAt: entry.createdAt,
              groupedEntries: [workEntry],
              isExpandedToolGroup: false,
            },
          });
          for (const imageRow of viewedImagesRows(workGroupId(entry.id), entry.createdAt, [
            workEntry,
          ])) {
            stream.push({ kind: "row", row: imageRow });
          }
        }
        continue;
      }

      const turn = currentTurn ?? ensureTurn(workGroupId(entry.id), workEntryStartedMs(workEntry));
      const entryRunId = workEntry.runId ?? null;
      const entryProviderTurnId =
        workEntry.projectedItem?.item.providerTurnId ??
        workEntry.structuredPayload?.providerTurnId ??
        null;
      const entryAttemptId = entry.attempt?.id ?? null;
      const segmentRunId = resolveSegmentRunId(turn, entryRunId);
      const entryStartMs = workEntryStartedMs(workEntry);
      const ordinal = workEntry.projectedItem?.item.ordinal;
      const resolvedWorkPolicy = resolveTimelineEntryPolicy(detailPolicy, entry, {
        pendingApprovalRequestIds: input.pendingApprovalRequestIds,
      });

      if (workEntry.itemType === "reasoning") {
        if (
          currentSpan === null ||
          currentSpan.turnKey !== turn.turnKey ||
          currentSpan.segmentRunId !== segmentRunId ||
          currentSpan.runId !== entryRunId ||
          hasIncompatibleSpanScope(currentSpan, entryProviderTurnId, entryAttemptId) ||
          currentSpan.tools.length > 0 ||
          currentSpan.pairedReply !== undefined
        ) {
          currentSpan = openSpan(
            turn,
            entryRunId,
            entry.createdAt,
            entryStartMs,
            ordinal,
            false,
            entryProviderTurnId,
            entryAttemptId,
          );
        } else {
          bindSpanScope(currentSpan, entryProviderTurnId, entryAttemptId);
        }
        currentSpan.thoughts.push(workEntry);
        currentSpan.atoms.push({
          kind: "thinking",
          id: workEntry.id,
          entry: workEntry,
          policy: {
            grouped: resolvedWorkPolicy.grouped,
            collapsed: resolvedWorkPolicy.collapsed,
          },
        });
        if (
          entryStartMs !== null &&
          (currentSpan.causalStartMs === null || entryStartMs < currentSpan.causalStartMs)
        ) {
          currentSpan.causalStartMs = entryStartMs;
        }
        if (ordinal !== undefined) currentSpan.historyEndOrdinal = ordinal;
        continue;
      }

      let startsNewSpan =
        currentSpan === null ||
        currentSpan.turnKey !== turn.turnKey ||
        currentSpan.segmentRunId !== segmentRunId ||
        currentSpan.runId !== entryRunId ||
        hasIncompatibleSpanScope(currentSpan, entryProviderTurnId, entryAttemptId) ||
        currentSpan.pairedReply !== undefined;

      if (!startsNewSpan && currentSpan !== null && currentSpan.tools.length > 0) {
        const toolStats = spanToolStats.get(currentSpan)!;
        const withinConcurrentInProgressWave =
          toolStats.hasInProgressTool &&
          (entryStartMs === null ||
            toolStats.latestToolStartMs === null ||
            entryStartMs - toolStats.latestToolStartMs < SEQUENTIAL_TOOL_HOP_GAP_MS);
        if (!withinConcurrentInProgressWave) {
          const gapAfterPrevTools =
            entryStartMs !== null && toolStats.latestToolEndMs !== null
              ? entryStartMs - toolStats.latestToolEndMs
              : toolStats.hasInProgressTool &&
                  entryStartMs !== null &&
                  toolStats.latestToolStartMs !== null
                ? entryStartMs - toolStats.latestToolStartMs
                : 0;
          if (gapAfterPrevTools >= SEQUENTIAL_TOOL_HOP_GAP_MS) startsNewSpan = true;
        }
      }

      if (startsNewSpan || currentSpan === null) {
        currentSpan = openSpan(
          turn,
          entryRunId,
          entry.createdAt,
          entryStartMs,
          ordinal,
          false,
          entryProviderTurnId,
          entryAttemptId,
        );
      } else {
        bindSpanScope(currentSpan, entryProviderTurnId, entryAttemptId);
      }
      currentSpan.tools.push(workEntry);
      const toolStats = spanToolStats.get(currentSpan)!;
      if (workEntry.toolLifecycleStatus === "inProgress") toolStats.hasInProgressTool = true;
      if (
        entryStartMs !== null &&
        (toolStats.latestToolStartMs === null || entryStartMs > toolStats.latestToolStartMs)
      ) {
        toolStats.latestToolStartMs = entryStartMs;
      }
      const toolEndMs = workEntryCompletedMs(workEntry);
      if (
        toolEndMs !== null &&
        (toolStats.latestToolEndMs === null || toolEndMs > toolStats.latestToolEndMs)
      ) {
        toolStats.latestToolEndMs = toolEndMs;
      }
      if (
        entryStartMs !== null &&
        (currentSpan.causalStartMs === null || entryStartMs < currentSpan.causalStartMs)
      ) {
        currentSpan.causalStartMs = entryStartMs;
      }
      currentSpan.atoms.push({
        kind: "tool",
        id: workEntry.id,
        entry: workEntry,
        policy: {
          grouped: resolvedWorkPolicy.grouped,
          collapsed: resolvedWorkPolicy.collapsed,
        },
        pinnedBySafetyInvariant: resolvedWorkPolicy.pinnedBySafetyInvariant,
      });
      if (ordinal !== undefined) currentSpan.historyEndOrdinal = ordinal;
      continue;
    }

    if (entry.kind === "message" && entry.message.role === "assistant") {
      if (isTimelineEntryRequiredVisible(entry)) {
        currentSpan = null;
        stream.push({ kind: "row", row: buildMessageRow(entry) });
        continue;
      }

      const replyStart =
        dateTimeMs(entry.projectedItem?.item.startedAt) ?? parseIsoMs(entry.createdAt);
      const turn = currentTurn ?? ensureTurn(entry.message.runId ?? entry.id, replyStart);
      const replyRunId = entry.message.runId ?? null;
      const replyProviderTurnId = entry.projectedItem?.item.providerTurnId ?? null;
      const replyAttemptId = entry.attempt?.id ?? null;
      const segmentRunId = resolveSegmentRunId(turn, replyRunId);
      const ordinal = entry.projectedItem?.item.ordinal;

      if (
        currentSpan === null ||
        currentSpan.turnKey !== turn.turnKey ||
        currentSpan.segmentRunId !== segmentRunId ||
        currentSpan.runId !== replyRunId ||
        hasIncompatibleSpanScope(currentSpan, replyProviderTurnId, replyAttemptId) ||
        currentSpan.tools.length > 0 ||
        currentSpan.pairedReply !== undefined
      ) {
        currentSpan = openSpan(
          turn,
          replyRunId,
          entry.createdAt,
          replyStart,
          ordinal,
          false,
          replyProviderTurnId,
          replyAttemptId,
        );
      } else {
        bindSpanScope(currentSpan, replyProviderTurnId, replyAttemptId);
      }

      const canvasMessageRow = buildMessageRow(entry);
      const hopReply: TimelineRequestHopReply = {
        id: canvasMessageRow.id,
        message: canvasMessageRow.message,
        ...(canvasMessageRow.projectedItem === undefined
          ? {}
          : { projectedItem: canvasMessageRow.projectedItem }),
        showAssistantMeta: canvasMessageRow.showAssistantMeta,
        ...(canvasMessageRow.suppressEmptyResponse === undefined
          ? {}
          : { suppressEmptyResponse: canvasMessageRow.suppressEmptyResponse }),
        showAssistantCopyButton: canvasMessageRow.showAssistantCopyButton,
        assistantCopyStreaming: canvasMessageRow.assistantCopyStreaming,
      };
      const isTerminalOrSteer =
        terminalAssistantEntryIds.has(entry.id) || steerDetachedEntryIds.has(entry.id);
      const groupedCommentary =
        commentaryGrouped && !isTerminalOrSteer && entry.message.id !== input.revealedMessageId;

      currentSpan.pairedReply = {
        entryId: entry.id,
        createdAt: entry.createdAt,
        reply: hopReply,
        canvasMessageRow,
        groupedCommentary,
      };
      if (
        replyStart !== null &&
        (currentSpan.causalStartMs === null || replyStart < currentSpan.causalStartMs)
      ) {
        currentSpan.causalStartMs = replyStart;
      }
      if (ordinal !== undefined) currentSpan.historyEndOrdinal = ordinal;
    }
  }

  if (input.isWorking && !workingRowEmitted && activeTurnHeaderIndex === visibleEntries.length) {
    maybeEmitWorkingRow();
  }

  const { setupOwnsWorkingSlot } = resolveWorktreeSetupFlags(input);
  const hasBlockingCompactionAtTail =
    compactionState.hasActiveCompaction ||
    compactionState.compactionOnlyRunFinished ||
    stream.some(
      (node) =>
        node.kind === "row" &&
        ((node.row.kind === "working" && node.row.compacting === true) ||
          (node.row.kind === "context-compaction" && node.row.active)),
    );
  if (
    input.isWorking &&
    input.latestRun?.turnEnded !== true &&
    !hasBlockingCompactionAtTail &&
    facts.waitingOnSubagentsCount === 0 &&
    !setupOwnsWorkingSlot &&
    !compactionState.workingRowSuppressed &&
    !(input.pendingApprovalRequestIds && input.pendingApprovalRequestIds.size > 0)
  ) {
    const activeTurn =
      currentTurn ??
      ensureTurn(unsettledRunId ?? "live-turn", parseIsoMs(input.activeTurnStartedAt));
    const tailSpan = activeTurn.spans.findLast(
      (span) =>
        span.placeholder ||
        span.thoughts.length > 0 ||
        span.tools.length > 0 ||
        span.pairedReply !== undefined,
    );
    const tailSpanStillStreaming =
      tailSpan !== undefined &&
      (tailSpan.thoughts.some((thought) => thought.toolLifecycleStatus === "inProgress") ||
        tailSpan.tools.some((tool) => tool.toolLifecycleStatus === "inProgress") ||
        tailSpan.pairedReply?.reply.message.streaming === true);
    if (!tailSpanStillStreaming) {
      const hasReply = tailSpan?.pairedReply !== undefined;
      if (tailSpan === undefined || (tailSpan.tools.length > 0 && !hasReply)) {
        const prevEnd =
          tailSpan !== undefined
            ? (() => {
                let endMs: number | null = null;
                for (const thought of tailSpan.thoughts) {
                  const ms = workEntryCompletedMs(thought) ?? workEntryStartedMs(thought);
                  if (ms !== null && (endMs === null || ms > endMs)) endMs = ms;
                }
                for (const tool of tailSpan.tools) {
                  const ms = workEntryCompletedMs(tool) ?? workEntryStartedMs(tool);
                  if (ms !== null && (endMs === null || ms > endMs)) endMs = ms;
                }
                return endMs ?? tailSpan.causalStartMs;
              })()
            : (parseIsoMs(input.activeTurnStartedAt) ?? activeTurn.startMs);
        openSpan(
          activeTurn,
          unsettledRunId,
          input.activeTurnStartedAt ??
            (activeTurn.startMs === null
              ? new Date().toISOString()
              : new Date(activeTurn.startMs).toISOString()),
          prevEnd,
          undefined,
          true,
        );
      }
    }
  }

  return { turns, stream };
}

function buildRequestTurnGroupRow(input: {
  readonly deferredWorkItemIds: readonly string[] | undefined;
  readonly id: string;
  readonly groupRunId: RunId;
  readonly createdAt: string;
  readonly items: ReadonlyArray<TimelineRequestTurnGroupItem>;
  readonly usageByHop: ReadonlyMap<TimelineRequestHopRowData, NormalizedUsageMetrics>;
}): TimelineRequestTurnGroupRowData {
  const hops = input.items
    .filter(
      (item): item is Extract<TimelineRequestTurnGroupItem, { kind: "hop" }> => item.kind === "hop",
    )
    .map((item) => item.hop);
  const aggregated = aggregateTurnGroupUsageMetrics(
    input.items.map((item) =>
      item.kind === "hop"
        ? {
            historyEndOrdinal: item.hop.historyEndOrdinal,
            inferenceDurationSec: item.hop.inferenceDurationSec,
            stepCount: item.hop.tools.length,
            usage: input.usageByHop.get(item.hop) ?? null,
          }
        : {
            inferenceDurationSec: item.reply.flatTurnUsage?.inferenceDurationSec ?? null,
            stepCount: 0,
            usage: item.reply.flatTurnUsage ?? null,
          },
    ),
  );
  const lastHop = hops.at(-1);
  return {
    kind: "request-turn-group",
    deferredWorkItemIds: input.deferredWorkItemIds,
    id: input.id,
    createdAt: input.createdAt,
    runId: lastHop?.runId ?? input.groupRunId,
    historyEndOrdinal: lastHop?.historyEndOrdinal,
    hops,
    items: input.items,
    totalDurationSec: aggregated.totalDurationSec,
    exactRequestCount: aggregated.exactRequestCount,
    requestCount: aggregated.requestCount,
    stepCount: aggregated.stepCount,
    totalOutputTokens: aggregated.totalOutputTokens,
    totalCostUsd: aggregated.totalCostUsd,
    partialCost: aggregated.partialCost,
    hasCacheMiss: aggregated.hasCacheMiss,
    revealNonce: 0,
  };
}

function buildBlocksFromAtoms(
  atoms: ReadonlyArray<CapsuleSpanAtom>,
  detailPolicy: TimelineDetailPolicy,
  resolve: MessageResolver,
): TimelineRequestHopBodyBlock[] {
  const blocks: TimelineRequestHopBodyBlock[] = [];
  let pendingThoughts: WorkLogEntry[] = [];
  let pendingToolGroup: {
    readonly entries: WorkLogEntry[];
    readonly policy: CapsuleAtomPolicy;
    readonly pinnedBySafetyInvariant: boolean;
  } | null = null;
  const thinkingPolicy: CapsuleAtomPolicy = {
    grouped: isProcessGrouped(detailPolicy),
    collapsed: isProcessContentDefaultCollapsed(detailPolicy),
  };

  const flushThoughts = () => {
    if (pendingThoughts.length === 0) return;
    const entries = pendingThoughts;
    pendingThoughts = [];
    const thought = buildRequestHopThought(entries);
    if (thought !== null) {
      blocks.push({
        kind: "reasoning",
        ...thought,
        policy: thinkingPolicy,
      });
    }
  };

  const flushToolGroup = () => {
    if (pendingToolGroup === null) return;
    const group = pendingToolGroup;
    pendingToolGroup = null;
    blocks.push({
      kind: "tool-group",
      id: `tool-group:${group.entries[0]!.id}`,
      entries: group.entries,
      summary: summarizeToolGroup(group.entries, resolve).summary,
      summaryKind: toolGroupSummaryKind(group.entries),
      policy: group.policy,
    });
  };

  for (const atom of atoms) {
    if (atom.kind === "thinking") {
      flushToolGroup();
      pendingThoughts.push(atom.entry);
      if (!thinkingPolicy.grouped) {
        flushThoughts();
      }
      continue;
    }
    flushThoughts();
    if (
      pendingToolGroup !== null &&
      atom.policy.grouped &&
      !atom.pinnedBySafetyInvariant &&
      pendingToolGroup.policy.grouped &&
      !pendingToolGroup.pinnedBySafetyInvariant
    ) {
      pendingToolGroup.entries.push(atom.entry);
    } else {
      flushToolGroup();
      pendingToolGroup = {
        entries: [atom.entry],
        policy: atom.policy,
        pinnedBySafetyInvariant: atom.pinnedBySafetyInvariant,
      };
    }
  }

  flushThoughts();
  flushToolGroup();
  return blocks;
}

export function projectCapsuleShellRows(
  facts: TimelineTurnFacts,
  resolve: MessageResolver = mSource,
): MessagesTimelineRow[] {
  const { input } = facts;
  const detailPolicy =
    input.detailPolicy ??
    resolveTimelineDetailPolicy({
      timelineRequestCards: true,
      timelineProcessMode: "grouped",
      timelineCommentary: "visible",
    });

  const { turns, stream } = deriveCapsuleSpans(facts, detailPolicy, resolve);

  const llmRequests = facts.sortedLlmRequests;
  const requestsByTurn = new Map<CapsuleTimelineTurn, UsageSessionRequest[]>(
    turns.map((turn) => [turn, []]),
  );
  if (turns.length > 0 && llmRequests.length > 0) {
    const computeTurnEndMs = (turn: CapsuleTimelineTurn): number | null => {
      let endMs: number | null = null;
      const take = (ms: number | null) => {
        if (ms !== null && (endMs === null || ms > endMs)) endMs = ms;
      };
      for (const span of turn.spans) {
        if (span.runId !== null) take(facts.usageBounds.maxEndMsByRunId.get(span.runId) ?? null);
        for (const thought of span.thoughts) {
          take(workEntryCompletedMs(thought) ?? workEntryStartedMs(thought));
        }
        for (const tool of span.tools) {
          take(workEntryCompletedMs(tool) ?? workEntryStartedMs(tool));
        }
        if (span.pairedReply) {
          take(replyCompletedMs(span.pairedReply.reply) ?? replyStartedMs(span.pairedReply.reply));
        }
      }
      return endMs;
    };

    const timedTurns = turns
      .filter((turn) => turn.startMs !== null)
      .map((turn) => ({ turn, startMs: turn.startMs!, endMs: computeTurnEndMs(turn) }));
    const turnsAreOrdered = isAscending(timedTurns, (entry) => entry.startMs);
    for (const request of llmRequests) {
      // The next prompt owns its exact timestamp. Before then the prior turn has
      // first claim on a late request, just as in the flat ledger.
      const ts = request.timestampMs;
      const index = turnsAreOrdered
        ? findLastIndexAtOrBefore(timedTurns, ts, (entry) => entry.startMs)
        : timedTurns.findLastIndex((entry) => entry.startMs <= ts);
      const current = timedTurns[index];
      const next = timedTurns[index + 1];
      const matched =
        current?.endMs != null && ts <= current.endMs + TURN_USAGE_END_SLACK_MS
          ? current
          : next && next.startMs - TURN_USAGE_START_SLACK_MS <= ts && ts < next.startMs
            ? next
            : undefined;
      if (matched) requestsByTurn.get(matched.turn)!.push(request);
    }
  }

  let hadWarmCachePrefix = false;
  const resolvedHopBySpan = new Map<CapsuleRequestSpan, TimelineRequestHopRowData | null>();
  const normalizedUsageByHopRow = new Map<TimelineRequestHopRowData, NormalizedUsageMetrics>();
  const usageByReply = new Map<ChatMessage, NormalizedUsageMetrics>();
  const activeCandidateTurn = turns.at(-1);

  for (const turn of turns) {
    const turnRequests = requestsByTurn.get(turn) ?? [];
    const plannedSpans = turn.spans
      .filter(
        (span) =>
          span.placeholder ||
          span.thoughts.length > 0 ||
          span.tools.length > 0 ||
          span.pairedReply !== undefined,
      )
      .map((span) => {
        const bounds = computeHopOwnBounds({
          thoughts: span.thoughts,
          tools: span.tools,
          ...(span.pairedReply === undefined ? {} : { pairedReply: span.pairedReply.reply }),
        });
        const blocks = buildBlocksFromAtoms(span.atoms, detailPolicy, resolve);
        const thought = buildRequestHopThought(span.thoughts);
        const isLastTurn = turn === activeCandidateTurn;
        const hasActiveStream =
          span.placeholder ||
          (isLastTurn &&
            input.isWorking &&
            (span.thoughts.some((t) => t.toolLifecycleStatus === "inProgress") ||
              span.tools.some((t) => t.toolLifecycleStatus === "inProgress") ||
              span.pairedReply?.reply.message.streaming === true));
        const anchors = deferredWorkItemIds(facts, span.runId, span.atoms);
        const hasHopCard =
          blocks.length > 0 || anchors !== undefined || (span.placeholder && hasActiveStream);
        return {
          span,
          anchors,
          bounds,
          blocks,
          thought,
          hasActiveStream,
          hasHopCard,
        };
      });

    const settledContent = plannedSpans
      .filter((item) => !item.span.placeholder && !item.hasActiveStream)
      .map((item) => ({
        span: item.span,
        unfilteredBounds: item.bounds,
        hasHopCard: item.hasHopCard,
      }));
    const surfaceCandidates = settledContent.filter((item) => item.hasHopCard);
    const firstSurfaceIndex = settledContent.findIndex((item) => item.hasHopCard);
    const nonLeadingContent =
      firstSurfaceIndex > 0 && turnRequests.length <= settledContent.length - firstSurfaceIndex
        ? settledContent.slice(firstSurfaceIndex)
        : settledContent;
    const usageCandidates =
      turnRequests.length <= surfaceCandidates.length ? surfaceCandidates : nonLeadingContent;

    const requestsPerSpan = new Map<CapsuleRequestSpan, UsageSessionRequest[]>();
    if (turnRequests.length > 0) {
      if (usageCandidates.length === 0) {
        for (const req of turnRequests) {
          if (req.totals.cachedInputTokens > 0 || req.totals.cacheCreationTokens > 0) {
            hadWarmCachePrefix = true;
          }
        }
      } else if (turnRequests.length === usageCandidates.length) {
        for (let index = 0; index < turnRequests.length; index += 1) {
          requestsPerSpan.set(usageCandidates[index]!.span, [turnRequests[index]!]);
        }
      } else if (turnRequests.length < usageCandidates.length) {
        const alignedSpans = alignSparseRequestsToSpans(turnRequests, usageCandidates);
        for (let index = 0; index < turnRequests.length; index += 1) {
          requestsPerSpan.set(alignedSpans[index]!.span, [turnRequests[index]!]);
        }
      } else {
        const timedCandidates = usageCandidates.filter(
          (candidate) => usageSpanStartMs(candidate) !== null,
        );
        const ordered = isAscending(timedCandidates, usageSpanStartMs);
        if (ordered && timedCandidates.length > 0) {
          let cursor = 0;
          for (let reqIndex = 0; reqIndex < turnRequests.length; reqIndex += 1) {
            const request = turnRequests[reqIndex]!;
            const ts = request.timestampMs;
            while (cursor + 1 < timedCandidates.length) {
              const curr = timedCandidates[cursor]!;
              const next = timedCandidates[cursor + 1]!;
              const currStart = usageSpanStartMs(curr)!;
              const currEnd = usageSpanEndMs(curr) ?? currStart;
              const nextStart = usageSpanStartMs(next)!;
              const currAssignedCount = requestsPerSpan.get(curr.span)?.length ?? 0;
              if (ts >= nextStart) {
                if (ts > currEnd || currAssignedCount > 0) {
                  cursor += 1;
                  continue;
                }
                break;
              }
              if (ts <= currEnd) break;
              const remainingRequests = turnRequests.length - reqIndex;
              const remainingSpansAfterCurr = timedCandidates.length - (cursor + 1);
              if (currAssignedCount > 0 && remainingRequests <= remainingSpansAfterCurr) {
                cursor += 1;
                continue;
              }
              const gapAfterCurr = ts - currEnd;
              const gapBeforeNext = nextStart - ts;
              if (
                gapBeforeNext <= gapAfterCurr &&
                (currAssignedCount > 0 || gapBeforeNext <= 1_000)
              ) {
                cursor += 1;
                continue;
              }
              break;
            }
            const target = timedCandidates[cursor]!;
            const bucket = requestsPerSpan.get(target.span) ?? [];
            bucket.push(request);
            requestsPerSpan.set(target.span, bucket);
          }
        } else {
          for (const request of turnRequests) {
            let target = usageCandidates[0]!;
            for (const candidate of usageCandidates) {
              const startMs = usageSpanStartMs(candidate);
              if (startMs !== null && startMs - 1_000 <= request.timestampMs) target = candidate;
            }
            const bucket = requestsPerSpan.get(target.span) ?? [];
            bucket.push(request);
            requestsPerSpan.set(target.span, bucket);
          }
        }
      }
    }

    for (let index = 0; index < plannedSpans.length; index += 1) {
      const plan = plannedSpans[index]!;
      const { span, bounds, blocks, thought, hasActiveStream, hasHopCard } = plan;
      const prevBounds = index > 0 ? plannedSpans[index - 1]?.bounds : undefined;
      const nextBounds =
        index + 1 < plannedSpans.length ? plannedSpans[index + 1]?.bounds : undefined;
      const prevHopEndMs = prevBounds ? (prevBounds.endMs ?? prevBounds.startMs) : null;
      const nextHopStartMs = nextBounds ? (nextBounds.startMs ?? nextBounds.endMs) : null;
      const pairedRequests = hasActiveStream ? [] : (requestsPerSpan.get(span) ?? []);
      const inferenceDurationSec = hasActiveStream
        ? null
        : computeHopInferenceDurationSec(pairedRequests, prevHopEndMs, nextHopStartMs, bounds);

      let normalizedMetrics: NormalizedUsageMetrics | null = null;
      let usage: TimelineRequestHopUsage | null = null;
      if (pairedRequests.length > 0) {
        const built = buildNormalizedUsageMetrics({
          requests: pairedRequests,
          hadWarmCachePrefix,
          inferenceDurationSec,
        });
        normalizedMetrics = built.metrics;
        hadWarmCachePrefix = built.nextWarmCachePrefix;
      }
      if (!hasHopCard) {
        if (normalizedMetrics && span.pairedReply) {
          usageByReply.set(span.pairedReply.reply.message, normalizedMetrics);
        }
        resolvedHopBySpan.set(span, null);
        continue;
      }
      if (normalizedMetrics) {
        usage = {
          model: normalizedMetrics.model,
          exactRequestCount: normalizedMetrics.exactRequestCount ?? undefined,
          uncachedInputTokens: normalizedMetrics.uncachedInputTokens,
          cachedInputTokens: normalizedMetrics.cachedInputTokens,
          cacheCreationTokens: normalizedMetrics.cacheCreationTokens,
          outputTokens: normalizedMetrics.outputTokens,
          reasoningTokens: normalizedMetrics.reasoningTokens,
          cacheMiss: normalizedMetrics.cacheMiss,
          costUsd: normalizedMetrics.costUsd,
          partialCost: normalizedMetrics.partialCost,
        };
      }

      const startedAtMs = bounds.startMs ?? span.causalStartMs;
      const anchor =
        span.thoughts[0]?.id ?? span.tools[0]?.id ?? span.pairedReply?.reply.message.id;
      const id = anchor
        ? `request-hop:${anchor}`
        : `request-hop:${span.turnKey}:pending:${span.runId ?? "runless"}`;

      const hopRow: TimelineRequestHopRowData = {
        kind: "request-hop",
        deferredWorkItemIds: plan.anchors,
        id,
        createdAt: span.createdAt,
        runId: span.runId,
        historyEndOrdinal: span.historyEndOrdinal,
        blocks,
        thought,
        tools: span.tools,
        ...(span.pairedReply === undefined ? {} : { reply: span.pairedReply.reply }),
        replyPlacement: "canvas",
        disclosureEligible: !span.placeholder,
        defaultExpanded: !isProcessGrouped(detailPolicy),
        running: hasActiveStream,
        startedAtMs,
        inferenceDurationSec,
        usage,
      };
      if (normalizedMetrics !== null) {
        normalizedUsageByHopRow.set(hopRow, normalizedMetrics);
      }
      resolvedHopBySpan.set(span, hopRow);
    }
  }

  const finalRows: MessagesTimelineRow[] = [];
  const usedGroupRowIds = new Set<string>();
  let pendingGroupItems: TimelineRequestTurnGroupItem[] = [];
  // Match the whole segment before rendering filters out blank reasoning.
  // Commentary belongs to the group, but never to the following tail hop.
  const pendingGroupEntries: Array<CapsuleSpanAtom | TimelineRequestHopReply> = [];
  let pendingSegmentRunId: RunId | null = null;
  let pendingFirstCreatedAt: string | null = null;

  const allocateTurnGroupId = (groupRunId: RunId): string => {
    const baseId = `request-turn-group:${groupRunId}`;
    if (!usedGroupRowIds.has(baseId)) {
      usedGroupRowIds.add(baseId);
      return baseId;
    }
    let part = 1;
    while (usedGroupRowIds.has(`${baseId}:part:${part}`)) {
      part += 1;
    }
    const allocated = `${baseId}:part:${part}`;
    usedGroupRowIds.add(allocated);
    return allocated;
  };

  const maybePushGroupViewedImages = (groupRow: TimelineRequestTurnGroupRowData): void => {
    const groupDisclosureOpen = isTimelineDisclosureOpen(
      input.disclosureState,
      requestTurnGroupDisclosureId(groupRow.id),
      false,
    );
    const showsViewedImages =
      !isProcessGrouped(detailPolicy) ||
      groupRow.hops.length === 1 ||
      groupDisclosureOpen ||
      groupRow.hops.some((hop) =>
        hop.runId === null
          ? facts.runlessWorkActive
          : facts.activeVisualResponseRunIds.has(hop.runId),
      );
    if (!showsViewedImages) return;
    finalRows.push(
      ...viewedImagesRows(
        groupRow.id,
        groupRow.createdAt,
        groupRow.hops.flatMap((hop) => hop.tools),
      ),
    );
  };

  const flushPendingSettledGroup = (): void => {
    if (pendingGroupItems.length === 0 || pendingSegmentRunId === null) {
      pendingGroupItems = [];
      pendingSegmentRunId = null;
      pendingFirstCreatedAt = null;
      return;
    }
    const items = pendingGroupItems;
    const groupRunId = pendingSegmentRunId;
    const firstItem = items[0]!;
    const createdAt =
      pendingFirstCreatedAt ??
      (firstItem.kind === "hop" ? firstItem.hop.createdAt : firstItem.reply.message.createdAt);
    pendingGroupItems = [];
    pendingSegmentRunId = null;
    pendingFirstCreatedAt = null;

    const firstHop = items.find((item) => item.kind === "hop");
    const anchors = firstHop && deferredWorkItemIds(facts, firstHop.hop.runId, pendingGroupEntries);
    pendingGroupEntries.length = 0;
    if (!firstHop) {
      for (const item of items) {
        if (item.kind === "commentary") {
          finalRows.push({
            kind: "message",
            id: item.reply.id,
            createdAt: item.reply.message.createdAt,
            message: item.reply.message,
            ...(item.reply.projectedItem === undefined
              ? {}
              : { projectedItem: item.reply.projectedItem }),
            showAssistantMeta: item.reply.showAssistantMeta,
            ...(item.reply.suppressEmptyResponse === undefined
              ? {}
              : { suppressEmptyResponse: item.reply.suppressEmptyResponse }),
            showAssistantCopyButton: item.reply.showAssistantCopyButton,
            assistantCopyStreaming: item.reply.assistantCopyStreaming,
          });
        }
      }
      return;
    }

    const groupRow = buildRequestTurnGroupRow({
      deferredWorkItemIds: anchors,
      id: allocateTurnGroupId(groupRunId),
      groupRunId,
      createdAt,
      items,
      usageByHop: normalizedUsageByHopRow,
    });
    finalRows.push(groupRow);
    maybePushGroupViewedImages(groupRow);
  };

  const processGrouped = isProcessGrouped(detailPolicy);
  for (const node of stream) {
    if (node.kind === "row") {
      flushPendingSettledGroup();
      finalRows.push(node.row);
      continue;
    }
    const { span } = node;
    if (span.requestOrdinal === 0 && pendingSegmentRunId !== null) flushPendingSettledGroup();
    const resolved = resolvedHopBySpan.get(span);
    if (resolved) {
      if (resolved.running || !processGrouped) {
        flushPendingSettledGroup();
        finalRows.push(resolved);
        finalRows.push(...viewedImagesRows(resolved.id, resolved.createdAt, resolved.tools));
      } else {
        if (pendingSegmentRunId !== null && pendingSegmentRunId !== span.segmentRunId) {
          flushPendingSettledGroup();
        }
        if (pendingSegmentRunId === null) {
          pendingSegmentRunId = span.segmentRunId;
          pendingFirstCreatedAt = resolved.createdAt;
        }
        pendingGroupItems.push({ kind: "hop", hop: resolved });
        if (facts.deferredWorkByRunId.size || resolved.deferredWorkItemIds) {
          for (const atom of span.atoms) pendingGroupEntries.push(atom);
        }
      }
    }
    const pairedReply = span.pairedReply;
    if (pairedReply) {
      if (pairedReply.groupedCommentary && !resolved?.running) {
        if (pendingSegmentRunId !== null && pendingSegmentRunId !== span.segmentRunId) {
          flushPendingSettledGroup();
        }
        if (pendingSegmentRunId === null) {
          pendingSegmentRunId = span.segmentRunId;
          pendingFirstCreatedAt = pairedReply.createdAt;
        }
        const flatTurnUsage = usageByReply.get(pairedReply.reply.message);
        if (facts.deferredWorkByRunId.size) pendingGroupEntries.push(pairedReply.reply);
        pendingGroupItems.push({
          kind: "commentary",
          id: pairedReply.entryId,
          reply: flatTurnUsage ? { ...pairedReply.reply, flatTurnUsage } : pairedReply.reply,
        });
      } else {
        flushPendingSettledGroup();
        finalRows.push(pairedReply.canvasMessageRow);
      }
    }
  }
  flushPendingSettledGroup();

  const { setupOwnsWorkingSlot, hasWorktreeSetupRow } = injectWorktreeSetupRows(finalRows, {
    input,
    activeTurnHeaderIndex: facts.activeTurnHeaderIndex,
    visibleEntriesLength: facts.visibleEntries.length,
    compactionState: facts.compactionState,
  });

  const withoutRedundantWorkingRow =
    hasWorktreeSetupRow || facts.agents.working
      ? finalRows
      : finalRows.filter((row) => !(row.kind === "working" && row.compacting !== true));

  const latestVisibleEntry = facts.visibleEntries.at(-1);
  const replyIsStreaming =
    latestVisibleEntry?.kind === "message" &&
    latestVisibleEntry.message.role === "assistant" &&
    latestVisibleEntry.message.streaming;
  const hasInProgressWork = withoutRedundantWorkingRow.some(
    (row) =>
      (row.kind === "request-hop" && row.running) ||
      (row.kind === "work" &&
        row.groupedEntries.some((entry) => entry.toolLifecycleStatus === "inProgress")),
  );
  if (
    input.isWorking &&
    input.latestRun?.turnEnded !== true &&
    !replyIsStreaming &&
    !setupOwnsWorkingSlot &&
    facts.agents.working?.expanded !== false &&
    !facts.compactionState.hasActiveCompaction &&
    !facts.compactionState.compactionOnlyRunFinished &&
    !facts.compactionState.workingRowSuppressed &&
    !hasInProgressWork &&
    !input.pendingApprovalRequestIds?.size
  ) {
    withoutRedundantWorkingRow.push(buildWaitingOnSubagentsThinkingRow(facts, resolve));
  }

  const withSummaries = attachCreatedThreadSummaries(
    withoutRedundantWorkingRow,
    facts.visibleEntries,
    true,
  );
  const withTrailingMeta = attachTrailingToolGroupsToAssistant(withSummaries);
  const normalized = normalizeTimelineRowAdjacency(withTrailingMeta);
  return finalizeProjectedTimelineRows(normalized, facts, resolve, usageByReply);
}

export function isRequestHopRowUnchanged(
  a: TimelineRequestHopRowData,
  b: TimelineRequestHopRowData,
): boolean {
  return (
    a.id === b.id &&
    a.createdAt === b.createdAt &&
    a.runId === b.runId &&
    a.historyEndOrdinal === b.historyEndOrdinal &&
    a.running === b.running &&
    a.disclosureEligible === b.disclosureEligible &&
    a.defaultExpanded === b.defaultExpanded &&
    Equal.equals(a.deferredWorkItemIds, b.deferredWorkItemIds) &&
    a.replyPlacement === b.replyPlacement &&
    a.startedAtMs === b.startedAtMs &&
    a.inferenceDurationSec === b.inferenceDurationSec &&
    Equal.equals(a.usage, b.usage) &&
    Equal.equals(a.blocks, b.blocks) &&
    Equal.equals(a.thought, b.thought) &&
    Equal.equals(a.tools, b.tools) &&
    Equal.equals(a.reply, b.reply)
  );
}

export function isRequestTurnGroupRowUnchanged(
  a: TimelineRequestTurnGroupRowData,
  b: TimelineRequestTurnGroupRowData,
): boolean {
  return (
    a.id === b.id &&
    a.createdAt === b.createdAt &&
    a.runId === b.runId &&
    a.historyEndOrdinal === b.historyEndOrdinal &&
    a.totalDurationSec === b.totalDurationSec &&
    a.exactRequestCount === b.exactRequestCount &&
    a.requestCount === b.requestCount &&
    a.stepCount === b.stepCount &&
    Equal.equals(a.deferredWorkItemIds, b.deferredWorkItemIds) &&
    a.totalOutputTokens === b.totalOutputTokens &&
    a.totalCostUsd === b.totalCostUsd &&
    a.partialCost === b.partialCost &&
    a.hasCacheMiss === b.hasCacheMiss &&
    a.revealNonce === b.revealNonce &&
    (a.items ?? []).length === (b.items ?? []).length &&
    (a.items ?? []).every((item, index) => {
      const other = (b.items ?? [])[index];
      if (!other || item.kind !== other.kind) return false;
      if (item.kind === "hop" && other.kind === "hop") {
        return isRequestHopRowUnchanged(item.hop, other.hop);
      }
      if (item.kind === "commentary" && other.kind === "commentary") {
        return item.id === other.id && Equal.equals(item.reply, other.reply);
      }
      return false;
    })
  );
}
