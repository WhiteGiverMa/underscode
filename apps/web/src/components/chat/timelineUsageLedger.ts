import type { RunId, UsageSessionRequest } from "@t3tools/contracts";
import type { ChatMessage } from "../../types";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { flatTurnUsageEqual } from "./FlatTurnUsagePill";

export const CACHE_PREFIX_MISS_UNCACHED_TOKENS = 4_096;
export const MAX_REASONABLE_INFERENCE_DURATION_SEC = 600;
export const TURN_USAGE_START_SLACK_MS = 1_000;
export const TURN_USAGE_END_SLACK_MS = 2_000;

export interface NormalizedUsageMetrics {
  readonly model: string;
  readonly requests: ReadonlyArray<UsageSessionRequest>;
  readonly exactRequestCount: number | null;
  readonly requestCount: number;
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly contextTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly cacheReadReported: boolean;
  readonly cacheReadRatio: number | null;
  readonly cacheMiss: boolean;
  readonly costUsd: number | null;
  readonly partialCost: boolean;
  readonly inferenceDurationSec: number | null;
  readonly durationMs: number | null;
}

const EMPTY_SESSION_REQUESTS: ReadonlyArray<UsageSessionRequest> = [];

export function sortFiniteSessionRequests(
  sessionRequests: ReadonlyArray<UsageSessionRequest> | null | undefined,
): ReadonlyArray<UsageSessionRequest> {
  if (!sessionRequests || sessionRequests.length === 0) return EMPTY_SESSION_REQUESTS;
  const finite: UsageSessionRequest[] = [];
  let ordered = true;
  let prevMs = Number.NEGATIVE_INFINITY;
  for (const request of sessionRequests) {
    if (!Number.isFinite(request.timestampMs)) continue;
    if (request.timestampMs < prevMs) ordered = false;
    prevMs = request.timestampMs;
    finite.push(request);
  }
  if (!ordered) {
    finite.sort((a, b) => a.timestampMs - b.timestampMs);
  }
  return finite;
}

export function filterLlmSessionRequests(
  sessionRequests: ReadonlyArray<UsageSessionRequest> | null | undefined,
): UsageSessionRequest[] {
  if (!sessionRequests || sessionRequests.length === 0) return [];
  return sessionRequests.filter(
    (request) => request.model !== "Tools/summaries" && Number.isFinite(request.timestampMs),
  );
}

export function sortLlmSessionRequests(
  sessionRequests: ReadonlyArray<UsageSessionRequest> | null | undefined,
): ReadonlyArray<UsageSessionRequest> {
  const finite = sortFiniteSessionRequests(sessionRequests);
  if (finite.length === 0) return EMPTY_SESSION_REQUESTS;
  return finite.filter((request) => request.model !== "Tools/summaries");
}

export function usageCostPrefix(partialCost: boolean): "≥ $" | "$" {
  return partialCost ? "≥ $" : "$";
}

export function formatCompactUsageTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 10_000) return `${Math.round(tokens / 1_000)}k`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(Math.round(tokens));
}

export function formatCompactUsageUsdValue(costUsd: number): string {
  if (!Number.isFinite(costUsd) || costUsd <= 0) return "0.00";
  if (costUsd >= 0.1) return costUsd.toFixed(2);
  if (costUsd >= 0.001) return costUsd.toFixed(3);
  return costUsd.toFixed(4);
}

export function formatCompactUsageCost(costUsd: number, partialCost = false): string {
  return `${usageCostPrefix(partialCost)}${formatCompactUsageUsdValue(costUsd)}`;
}

export function formatCompactUsageDuration(durationMs: number): string {
  if (durationMs < 1_000) return `${Math.max(100, Math.round(durationMs / 100) * 100)}ms`;
  const seconds = durationMs / 1_000;
  if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  const remSeconds = Math.round(seconds % 60);
  return remSeconds > 0 ? `${minutes}m ${remSeconds}s` : `${minutes}m`;
}

export function formatHopTokens(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "0";
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2)}M`;
  if (count >= 100_000) return `${Math.round(count / 1_000)}k`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(Math.round(count));
}

export function formatHopUsd(costUsd: number): string {
  if (!Number.isFinite(costUsd) || costUsd <= 0) return "0.000";
  if (costUsd < 0.001) return costUsd.toFixed(4);
  return costUsd.toFixed(3);
}

export function formatHopTps(outputTokens: number, durationSec: number | null): string | null {
  if (durationSec === null || durationSec <= 0 || outputTokens <= 0) return null;
  return (outputTokens / Math.max(0.1, durationSec)).toFixed(1);
}

export function formatHopDurationSec(durationSec: number | null): string | null {
  if (durationSec === null || !Number.isFinite(durationSec) || durationSec < 0) return null;
  const clamped = Math.max(0.1, durationSec);
  if (clamped >= 60) {
    const totalSeconds = Math.round(clamped);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
  }
  if (Math.round(clamped * 10) % 10 !== 0) {
    return `${clamped.toFixed(1)}s`;
  }
  return `${Math.max(1, Math.round(clamped))}s`;
}

export function buildNormalizedUsageMetrics(input: {
  readonly requests: ReadonlyArray<UsageSessionRequest>;
  readonly hadWarmCachePrefix?: boolean | undefined;
  readonly inferenceDurationSec?: number | null | undefined;
}): {
  readonly metrics: NormalizedUsageMetrics;
  readonly nextWarmCachePrefix: boolean;
} {
  const { requests } = input;
  const last = requests.at(-1)!;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let costSum = 0;
  let hasCost = false;
  let partialCost = false;
  let warmCachePrefix = input.hadWarmCachePrefix === true;
  let cacheMiss = false;

  for (const req of requests) {
    outputTokens += req.totals.outputTokens;
    reasoningTokens += req.totals.reasoningTokens;
    if (req.costUsd !== null) {
      costSum += req.costUsd;
      hasCost = true;
    }
    if (req.partialCost || req.costUsd === null) {
      partialCost = true;
    }
    const reqCacheMiss =
      warmCachePrefix &&
      req.cacheReadReported === true &&
      req.totals.cachedInputTokens === 0 &&
      req.totals.cacheCreationTokens === 0 &&
      req.totals.uncachedInputTokens >= CACHE_PREFIX_MISS_UNCACHED_TOKENS;
    if (reqCacheMiss) {
      cacheMiss = true;
    }
    if (req.totals.cachedInputTokens > 0 || req.totals.cacheCreationTokens > 0) {
      warmCachePrefix = true;
    }
  }

  const uncachedInputTokens = last.totals.uncachedInputTokens;
  const cachedInputTokens = last.totals.cachedInputTokens;
  const cacheCreationTokens = last.totals.cacheCreationTokens;
  const contextTokens = uncachedInputTokens + cachedInputTokens + cacheCreationTokens;
  const cacheReadReported = last.cacheReadReported === true;
  const cacheReadRatio = contextTokens > 0 ? cachedInputTokens / contextTokens : null;

  let inferenceDurationSec: number | null = null;
  if (input.inferenceDurationSec !== undefined) {
    inferenceDurationSec = input.inferenceDurationSec;
  } else if (requests.length >= 2) {
    const spanMs = last.timestampMs - requests[0]!.timestampMs;
    if (spanMs > 0 && spanMs <= MAX_REASONABLE_INFERENCE_DURATION_SEC * 1_000) {
      inferenceDurationSec = spanMs / 1_000;
    }
  }
  const durationMs =
    inferenceDurationSec !== null && inferenceDurationSec > 0
      ? Math.round(inferenceDurationSec * 1_000)
      : null;
  const exactRequestCount = requests.length;

  return {
    metrics: {
      model: last.model,
      requests,
      exactRequestCount,
      requestCount: exactRequestCount,
      uncachedInputTokens,
      cachedInputTokens,
      cacheCreationTokens,
      contextTokens,
      outputTokens,
      reasoningTokens,
      cacheReadReported,
      cacheReadRatio,
      cacheMiss,
      costUsd: hasCost ? costSum : null,
      partialCost,
      inferenceDurationSec,
      durationMs,
    },
    nextWarmCachePrefix: warmCachePrefix,
  };
}

export interface TurnGroupHopUsageSlice {
  readonly historyEndOrdinal?: number | undefined;
  readonly inferenceDurationSec: number | null;
  readonly stepCount: number;
  readonly usage: NormalizedUsageMetrics | null;
}

export interface AggregatedTurnGroupUsage {
  readonly historyEndOrdinal: number | undefined;
  readonly totalDurationSec: number | null;
  readonly exactRequestCount: number | null;
  readonly requestCount: number;
  readonly stepCount: number;
  readonly totalOutputTokens: number;
  readonly totalCostUsd: number | null;
  readonly partialCost: boolean;
  readonly hasCacheMiss: boolean;
}

export function aggregateTurnGroupUsageMetrics(
  hops: ReadonlyArray<TurnGroupHopUsageSlice>,
): AggregatedTurnGroupUsage {
  let durationSum = 0;
  let hasDuration = false;
  let exactRequestSum = 0;
  let hasExactRequests = false;
  let stepCount = 0;
  let totalOutputTokens = 0;
  let costSum = 0;
  let hasCost = false;
  let partialCost = false;
  let hasCacheMiss = false;
  let lastOrdinal: number | undefined;

  for (const hop of hops) {
    if (hop.historyEndOrdinal !== undefined) {
      lastOrdinal = hop.historyEndOrdinal;
    }
    if (hop.inferenceDurationSec !== null) {
      durationSum += hop.inferenceDurationSec;
      hasDuration = true;
    }
    stepCount += hop.stepCount;
    if (hop.usage !== null) {
      if (hop.usage.exactRequestCount !== null) {
        exactRequestSum += hop.usage.exactRequestCount;
        hasExactRequests = true;
      }
      totalOutputTokens += hop.usage.outputTokens;
      if (hop.usage.costUsd !== null) {
        costSum += hop.usage.costUsd;
        hasCost = true;
      }
      if (hop.usage.partialCost || hop.usage.costUsd === null) {
        partialCost = true;
      }
      if (hop.usage.cacheMiss) {
        hasCacheMiss = true;
      }
    }
  }

  const exactRequestCount = hasExactRequests ? exactRequestSum : null;
  return {
    historyEndOrdinal: lastOrdinal,
    totalDurationSec: hasDuration ? durationSum : null,
    exactRequestCount,
    requestCount: exactRequestCount ?? 0,
    stepCount,
    totalOutputTokens,
    totalCostUsd: hasCost ? costSum : null,
    partialCost,
    hasCacheMiss,
  };
}

export interface PrecomputedUsageLedgerBounds {
  readonly promptStartMsList: ReadonlyArray<number>;
  readonly minStartMsByRunId: ReadonlyMap<RunId, number>;
  readonly maxEndMsByRunId: ReadonlyMap<RunId, number>;
}

const finalizedUsageRows = new WeakMap<MessagesTimelineRow, MessagesTimelineRow>();

function isAscendingNumbers(values: ReadonlyArray<number>): boolean {
  for (let index = 1; index < values.length; index += 1) {
    if (values[index]! < values[index - 1]!) return false;
  }
  return true;
}

export function attachTurnUsageLedgerToRows(
  rows: MessagesTimelineRow[],
  sessionRequests: ReadonlyArray<UsageSessionRequest> | null | undefined,
  options: {
    readonly precomputedBounds: PrecomputedUsageLedgerBounds;
    readonly sortedLlmRequests?: ReadonlyArray<UsageSessionRequest>;
    readonly usageByReply?: ReadonlyMap<ChatMessage, NormalizedUsageMetrics> | undefined;
  },
): MessagesTimelineRow[] {
  const sortedRequests = options.sortedLlmRequests ?? sortLlmSessionRequests(sessionRequests);
  if (sortedRequests.length === 0 || rows.length === 0) {
    return rows;
  }
  // Capsule alignment already gave each request a single owner. Only cardless replies
  // need a footer, which may have moved to an assistant-meta row after trailing tools.
  const { usageByReply } = options;
  if (usageByReply) {
    if (usageByReply.size === 0) return rows;
    return rows.map((row) => {
      if (
        row.kind !== "assistant-meta" &&
        !(row.kind === "message" && (row.showAssistantMeta || row.showAssistantCopyButton))
      )
        return row;
      const flatTurnUsage = usageByReply.get(row.message);
      return flatTurnUsage ? { ...row, flatTurnUsage } : row;
    });
  }
  const { promptStartMsList, minStartMsByRunId, maxEndMsByRunId } = options.precomputedBounds;

  const targetIndices: Array<{
    readonly index: number;
    readonly turnStartMs: number;
    readonly runStartMs: number | undefined;
    readonly endMs: number;
  }> = [];
  let currentTurnStartMs = promptStartMsList[0] ?? 0;

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    if (
      row.kind === "message" &&
      row.message.role === "user" &&
      row.message.inputIntent !== "steer" &&
      row.message.inputIntent !== "promoted_queued_to_steer"
    ) {
      const ms = Date.parse(row.createdAt);
      if (Number.isFinite(ms)) currentTurnStartMs = ms;
      continue;
    }
    const isMetaTarget =
      row.kind === "assistant-meta" ||
      (row.kind === "message" &&
        row.message.role === "assistant" &&
        row.showAssistantMeta &&
        !row.message.streaming);
    if (!isMetaTarget) continue;
    const createdMs = Date.parse(row.createdAt);
    const updatedMs = Date.parse(row.message.updatedAt ?? row.createdAt);
    const runEndMs =
      row.message.runId !== null
        ? (maxEndMsByRunId.get(row.message.runId) ?? Number.NEGATIVE_INFINITY)
        : Number.NEGATIVE_INFINITY;
    const parsedEnd = Math.max(
      Number.isFinite(createdMs) ? createdMs : Number.NEGATIVE_INFINITY,
      Number.isFinite(updatedMs) ? updatedMs : Number.NEGATIVE_INFINITY,
      runEndMs,
    );
    targetIndices.push({
      index: i,
      turnStartMs: currentTurnStartMs,
      runStartMs: row.message.runId !== null ? minStartMsByRunId.get(row.message.runId) : undefined,
      endMs: Number.isFinite(parsedEnd) ? parsedEnd : Number.POSITIVE_INFINITY,
    });
  }

  if (targetIndices.length === 0) return rows;

  const usageByRowIndex = new Map<number, NormalizedUsageMetrics>();
  let hadWarmCachePrefix = false;
  const promptsAscending = isAscendingNumbers(promptStartMsList);
  let promptCursor = 0;
  let prevTurnStartMs = Number.NEGATIVE_INFINITY;
  let requestCursor = 0;
  let prevWindowStart = Number.NEGATIVE_INFINITY;

  for (let t = 0; t < targetIndices.length; t += 1) {
    const target = targetIndices[t]!;
    const prevTargetEnd = t > 0 ? targetIndices[t - 1]!.endMs : Number.NEGATIVE_INFINITY;
    let nextPromptStart: number;
    if (promptsAscending && target.turnStartMs >= prevTurnStartMs) {
      while (
        promptCursor < promptStartMsList.length &&
        promptStartMsList[promptCursor]! <= target.turnStartMs
      ) {
        promptCursor += 1;
      }
      nextPromptStart =
        promptCursor < promptStartMsList.length
          ? promptStartMsList[promptCursor]!
          : Number.POSITIVE_INFINITY;
    } else {
      nextPromptStart =
        promptStartMsList.find((ms) => ms > target.turnStartMs) ?? Number.POSITIVE_INFINITY;
    }
    prevTurnStartMs = target.turnStartMs;

    const nextTarget = t + 1 < targetIndices.length ? targetIndices[t + 1]! : undefined;
    const nextTargetStart =
      nextTarget === undefined
        ? Number.POSITIVE_INFINITY
        : nextTarget.turnStartMs > target.turnStartMs
          ? nextTarget.turnStartMs
          : (nextTarget.runStartMs ?? Number.POSITIVE_INFINITY);
    const nextTurnStart = Math.min(nextPromptStart, nextTargetStart);
    const windowStart = Math.max(target.turnStartMs - TURN_USAGE_START_SLACK_MS, prevTargetEnd);
    const windowEnd = Math.min(nextTurnStart - 1, target.endMs + TURN_USAGE_END_SLACK_MS);
    if (windowEnd < windowStart) continue;

    if (windowStart < prevWindowStart) {
      requestCursor = 0;
    }
    prevWindowStart = windowStart;
    while (
      requestCursor < sortedRequests.length &&
      sortedRequests[requestCursor]!.timestampMs < windowStart
    ) {
      requestCursor += 1;
    }
    let endCursor = requestCursor;
    while (
      endCursor < sortedRequests.length &&
      sortedRequests[endCursor]!.timestampMs <= windowEnd
    ) {
      endCursor += 1;
    }
    if (endCursor === requestCursor) continue;
    const matched = sortedRequests.slice(requestCursor, endCursor);

    requestCursor = endCursor;

    const firstReqMs = matched[0]!.timestampMs;
    const lastReqMs = matched.at(-1)!.timestampMs;
    const effectiveStartMs =
      target.runStartMs !== undefined ? Math.min(target.runStartMs, firstReqMs) : firstReqMs;
    const effectiveEndMs = Number.isFinite(target.endMs)
      ? Math.max(target.endMs, lastReqMs)
      : lastReqMs;
    const spanMs = effectiveEndMs - effectiveStartMs;
    const inferenceDurationSec =
      spanMs > 0 && spanMs <= MAX_REASONABLE_INFERENCE_DURATION_SEC * 1_000 ? spanMs / 1_000 : null;

    const built = buildNormalizedUsageMetrics({
      requests: matched,
      hadWarmCachePrefix,
      inferenceDurationSec,
    });
    hadWarmCachePrefix = built.nextWarmCachePrefix;
    usageByRowIndex.set(target.index, built.metrics);
  }

  if (usageByRowIndex.size === 0) return rows;
  return rows.map((row, index) => {
    const flatTurnUsage = usageByRowIndex.get(index);
    if (!flatTurnUsage) return row;
    if (row.kind === "message" || row.kind === "assistant-meta") {
      const previousFinal = finalizedUsageRows.get(row);
      if (
        previousFinal &&
        (previousFinal.kind === "message" || previousFinal.kind === "assistant-meta") &&
        flatTurnUsageEqual(previousFinal.flatTurnUsage, flatTurnUsage)
      ) {
        return previousFinal;
      }
      if (flatTurnUsageEqual(row.flatTurnUsage, flatTurnUsage)) return row;
      const next = { ...row, flatTurnUsage };
      finalizedUsageRows.set(row, next);
      return next;
    }
    return row;
  });
}
