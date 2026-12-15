import { mSource } from "gt-react";
import type { RunId, UsageSessionRequest } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import {
  contextCompactionLabel,
  contextCompactionTokenCounts,
} from "@t3tools/client-runtime/work-log/presentation";

import type { MessageResolver } from "../../i18n/messages";
import type { TimelineEntry } from "../../session-logic";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { sortFiniteSessionRequests } from "./timelineUsageLedger";

const MIN_COMPACTION_BEFORE_TOKENS = 120_000;
const MAX_COMPACTION_RATIO = 0.65;
const MIN_COMPACTION_DROP_TOKENS = 80_000;
const NATIVE_COMPACTION_DEDUPE_WINDOW_MS = 90_000;

export interface CompactionCheckpoint {
  readonly id: string;
  readonly rowId: string;
  readonly runId: RunId | null;
  readonly createdAt: string;
  readonly timestampMs: number;
  readonly beforeTokenCount: number | null;
  readonly afterTokenCount: number | null;
  readonly inferred: boolean;
  readonly label: string;
}

export function checkpointTokenCounts(
  { beforeTokenCount, afterTokenCount }: CompactionCheckpoint,
  locale?: string,
) {
  if (beforeTokenCount === null || afterTokenCount === null) return null;
  return contextCompactionTokenCounts(
    { status: "completed", beforeTokenCount, afterTokenCount },
    locale,
  );
}

function requestContextTokens(request: UsageSessionRequest): number {
  return (
    request.totals.uncachedInputTokens +
    request.totals.cachedInputTokens +
    request.totals.cacheCreationTokens
  );
}

interface NativeCompaction {
  readonly startedAtMs: number;
  readonly completedAtMs: number;
  readonly completed: boolean;
  checkpoint: CompactionCheckpoint;
}

function nativeCheckpoint(
  entry: Extract<TimelineEntry, { kind: "work" }>,
  resolve: MessageResolver,
): NativeCompaction | null {
  if (entry.entry.sourceActivityKind !== "context-compaction") return null;
  const compaction = entry.entry.structuredPayload ?? entry.entry.projectedItem?.item;
  const item = compaction?.type === "compaction" ? compaction : null;
  const timestampMs = Date.parse(entry.createdAt);
  const startedAt = item?.startedAt ?? entry.entry.projectedItem?.item.startedAt;
  const completedAt = item?.completedAt ?? entry.entry.projectedItem?.item.completedAt;
  const startedAtMs = startedAt ? DateTime.toEpochMillis(startedAt) : timestampMs;
  const completedAtMs = completedAt ? DateTime.toEpochMillis(completedAt) : startedAtMs;
  return {
    startedAtMs,
    completedAtMs: Math.max(startedAtMs, completedAtMs),
    completed: item?.status === "completed",
    checkpoint: {
      id: entry.id,
      rowId: entry.id,
      runId: entry.entry.runId ?? null,
      createdAt: entry.createdAt,
      timestampMs,
      beforeTokenCount: item?.beforeTokenCount ?? null,
      afterTokenCount: item?.afterTokenCount ?? null,
      inferred: false,
      label: item ? contextCompactionLabel(item, resolve) : entry.entry.label,
    },
  };
}

export interface InferredCompactionCheckpoint {
  readonly checkpoint: CompactionCheckpoint;
  readonly beforeTimestampMs: number;
}

function collectNativeCheckpoints(
  timelineEntries: ReadonlyArray<TimelineEntry>,
  resolve: MessageResolver,
): NativeCompaction[] {
  return timelineEntries.flatMap((entry) => {
    if (entry.kind !== "work") return [];
    const checkpoint = nativeCheckpoint(entry, resolve);
    return checkpoint === null ? [] : [checkpoint];
  });
}

function matchingNativeCompaction(native: ReadonlyArray<NativeCompaction>, timestampMs: number) {
  // Usage records the smaller context after compaction. Prefer the closest finish if windows overlap.
  let match: NativeCompaction | undefined;
  for (const candidate of native) {
    if (
      timestampMs >= candidate.startedAtMs - NATIVE_COMPACTION_DEDUPE_WINDOW_MS &&
      timestampMs <= candidate.completedAtMs + NATIVE_COMPACTION_DEDUPE_WINDOW_MS &&
      (!match ||
        Math.abs(timestampMs - candidate.completedAtMs) <
          Math.abs(timestampMs - match.completedAtMs))
    ) {
      match = candidate;
    }
  }
  return match;
}

function collectInferredCheckpoints(
  native: ReadonlyArray<NativeCompaction>,
  requests: ReadonlyArray<UsageSessionRequest>,
  resolve: MessageResolver,
): InferredCompactionCheckpoint[] {
  const inferred: InferredCompactionCheckpoint[] = [];
  for (let index = 1; index < requests.length; index += 1) {
    const previous = requests[index - 1]!;
    const next = requests[index]!;
    const beforeTokenCount = requestContextTokens(previous);
    const afterTokenCount = requestContextTokens(next);
    // A zero cache-read count is only comparable when both requests actually report cache reads.
    if (previous.cacheReadReported !== true || next.cacheReadReported !== true) continue;
    if (
      beforeTokenCount < MIN_COMPACTION_BEFORE_TOKENS ||
      afterTokenCount <= 0 ||
      afterTokenCount > beforeTokenCount * MAX_COMPACTION_RATIO ||
      beforeTokenCount - afterTokenCount < MIN_COMPACTION_DROP_TOKENS
    ) {
      continue;
    }
    const match = matchingNativeCompaction(native, next.timestampMs);
    if (match) {
      const { checkpoint } = match;
      if (
        match.completed &&
        (checkpoint.beforeTokenCount === null || checkpoint.afterTokenCount === null)
      ) {
        const counts = {
          beforeTokenCount: checkpoint.beforeTokenCount ?? beforeTokenCount,
          afterTokenCount: checkpoint.afterTokenCount ?? afterTokenCount,
        };
        match.checkpoint = {
          ...checkpoint,
          ...counts,
          label: contextCompactionLabel({ status: "completed", ...counts }, resolve),
        };
      }
      continue;
    }
    const createdAt = new Date(next.timestampMs);
    if (!Number.isFinite(createdAt.getTime())) continue;
    const item = {
      status: "completed" as const,
      beforeTokenCount,
      afterTokenCount,
    };
    const id = `inferred-compaction:${next.timestampMs}`;
    inferred.push({
      beforeTimestampMs: previous.timestampMs,
      checkpoint: {
        id,
        rowId: id,
        runId: null,
        createdAt: createdAt.toISOString(),
        timestampMs: next.timestampMs,
        beforeTokenCount,
        afterTokenCount,
        inferred: true,
        label: contextCompactionLabel(item, resolve),
      },
    });
  }
  return inferred;
}

function hopInferenceEndMs(hop: Extract<MessagesTimelineRow, { kind: "request-hop" }>): number {
  const durationEnd =
    hop.startedAtMs !== null &&
    hop.inferenceDurationSec !== null &&
    Number.isFinite(hop.startedAtMs) &&
    Number.isFinite(hop.inferenceDurationSec)
      ? hop.startedAtMs + hop.inferenceDurationSec * 1_000
      : Number.NaN;
  const replyEnd = hop.reply ? Date.parse(hop.reply.message.updatedAt) : Number.NaN;
  if (Number.isFinite(durationEnd) && Number.isFinite(replyEnd)) {
    return Math.max(durationEnd, replyEnd);
  }
  return Number.isFinite(durationEnd) ? durationEnd : replyEnd;
}

function rowInferenceEndMs(row: MessagesTimelineRow): number {
  if (row.kind === "message" && row.message.role === "assistant") {
    return row.message.streaming ? Number.POSITIVE_INFINITY : Date.parse(row.message.updatedAt);
  }
  if (row.kind === "request-hop") {
    return row.running ? Number.POSITIVE_INFINITY : hopInferenceEndMs(row);
  }
  if (row.kind === "request-turn-group") {
    let latest = Number.NaN;
    for (const hop of row.hops) {
      const end = hop.running ? Number.POSITIVE_INFINITY : hopInferenceEndMs(hop);
      if (Number.isFinite(end) || end === Number.POSITIVE_INFINITY) {
        latest = Number.isNaN(latest) ? end : Math.max(latest, end);
      }
    }
    return latest;
  }
  return Number.NaN;
}

/** Native provider checkpoints plus conservative context-token cliff detection for silent providers. */
export function deriveCompactionPlan(
  timelineEntries: ReadonlyArray<TimelineEntry>,
  sessionRequests: ReadonlyArray<UsageSessionRequest> | null | undefined,
  resolve: MessageResolver = mSource,
  segments: ReadonlyArray<ReadonlyArray<UsageSessionRequest>> = [
    sortFiniteSessionRequests(sessionRequests),
  ],
) {
  const native = collectNativeCheckpoints(timelineEntries, resolve);
  const inferred = segments.flatMap((segment) =>
    collectInferredCheckpoints(native, segment, resolve),
  );
  return {
    native: new Map(native.map(({ checkpoint }) => [checkpoint.rowId, checkpoint])),
    inferred,
  };
}

export function deriveInferredCompactionCheckpoints(
  ...args: Parameters<typeof deriveCompactionPlan>
) {
  return deriveCompactionPlan(...args).inferred;
}

export function deriveCompactionCheckpoints(
  ...args: Parameters<typeof deriveCompactionPlan>
): CompactionCheckpoint[] {
  const { native, inferred } = deriveCompactionPlan(...args);
  return [...native.values(), ...inferred.map((entry) => entry.checkpoint)].sort(
    (left, right) =>
      left.timestampMs - right.timestampMs || Number(left.inferred) - Number(right.inferred),
  );
}

/** Adds only inferred separators after grouping, so both timeline styles share identical placement. */
export function injectInferredCompactionRows(
  rows: MessagesTimelineRow[],
  timelineEntries: ReadonlyArray<TimelineEntry>,
  sessionRequests: ReadonlyArray<UsageSessionRequest> | null | undefined,
  resolve: MessageResolver = mSource,
  precomputedInferred?: ReadonlyArray<InferredCompactionCheckpoint>,
): MessagesTimelineRow[] {
  const inferred =
    precomputedInferred ??
    deriveInferredCompactionCheckpoints(timelineEntries, sessionRequests, resolve);
  if (inferred.length === 0) return rows;
  const existingIds = new Set(rows.map((row) => row.id));
  const result: MessagesTimelineRow[] = [];
  let rowCursor = 0;
  let inserted = false;
  for (const { checkpoint, beforeTimestampMs } of inferred) {
    if (existingIds.has(checkpoint.id)) continue;
    while (rowCursor < rows.length) {
      const current = rows[rowCursor]!;
      const createdAt = current.createdAt;
      const rowTime = createdAt === null ? Number.NaN : Date.parse(createdAt);
      if (Number.isFinite(rowTime)) {
        if (rowTime >= checkpoint.timestampMs) break;
        // Provider usage timestamps record inference completion, so the post-compaction hop or
        // streamed reply can open between `beforeTimestampMs` and `checkpoint.timestampMs`.
        if (
          rowTime > beforeTimestampMs &&
          rowInferenceEndMs(current) + 1 >= checkpoint.timestampMs
        ) {
          break;
        }
      }
      result.push(current);
      rowCursor += 1;
    }
    // Never split a work block from its paired viewed-images row.
    while (rowCursor < rows.length && rows[rowCursor]!.kind === "viewed-images") {
      result.push(rows[rowCursor]!);
      rowCursor += 1;
    }
    const previous = result.at(-1);
    if (previous !== undefined && "continuesWorkLog" in previous && previous.continuesWorkLog) {
      result[result.length - 1] = { ...previous, continuesWorkLog: false };
    }
    result.push({
      kind: "context-compaction",
      id: checkpoint.id,
      createdAt: checkpoint.createdAt,
      label: checkpoint.label,
      tokenCounts: checkpointTokenCounts(checkpoint),
      active: false,
      compacted: true,
    });
    existingIds.add(checkpoint.id);
    inserted = true;
  }
  if (!inserted) return rows;
  while (rowCursor < rows.length) {
    result.push(rows[rowCursor]!);
    rowCursor += 1;
  }
  return result;
}
