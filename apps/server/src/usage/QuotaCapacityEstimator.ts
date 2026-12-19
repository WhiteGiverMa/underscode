// oxlint-disable-next-line effecttsgo/node-builtin-import -- Synchronous SHA-256 profile path derivation matching resolveAntigravityInstanceDirectories without adding Digest to driver signatures.
import * as NodeCrypto from "node:crypto";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderInstanceId,
  resolveProviderInstanceEnabled,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
  type ServerSettings,
  type ServerSettingsError,
} from "@t3tools/contracts";
import type { UsageRecord } from "@t3tools/provider-core/server/usage";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  antigravityRateModel,
  makeAntigravityUsageCache,
  readAntigravityUsage,
  type AntigravityUsageCache,
} from "../provider/Drivers/antigravityUsageReader.ts";
import { resolveModelAliases } from "./usageAggregation.ts";
import {
  createOverrideRateTable,
  lookupRate,
  parseRateTable,
  priceUsage,
  type RateTable,
} from "./usagePricing.ts";

export const QUOTA_CAPACITY_RELATIVE_DIR = "usage";
export const QUOTA_CAPACITY_FILE_NAME = "quota-capacity-v1.json";
const QUOTA_CAPACITY_VERSION = 1 as const;

/** Minimum double-precision remaining_fraction drop (0.1%) required to record a differential sample. */
const MIN_QUOTA_DELTA_FRACTION = 0.001;
/** Minimum active-cycle consumed fraction (0.1%) required to derive an immediate active-cycle capacity observation. */
const MIN_ACTIVE_CYCLE_USED_FRACTION = 0.001;
const MAX_SAMPLES_PER_WINDOW = 24;

const RESET_CLOCK_JITTER_MS = 2 * 60_000;
const REBOUND_TOLERANCE_FRACTION = 0.002;
const MAX_PLAUSIBLE_FULL_USD = 100_000;
const DEFAULT_5H_TO_WEEKLY_RATIO = 0.5;
const CREDIBLE_LOCAL_SPEND_USD = 5;
const EXTERNAL_DRAIN_PEER_RATIO = 0.35;

/**
 * Offline fallback rates for Antigravity model families so startup quota probes that run
 * before `usage-model-rates.json` is downloaded still calibrate USD capacity accurately.
 */
const FALLBACK_ANTIGRAVITY_RATES: RateTable = parseRateTable({
  "gemini/gemini-4-argon": {
    input_cost_per_token: 4e-6,
    output_cost_per_token: 20e-6,
    cache_read_input_token_cost: 0.2e-6,
  },
  "gemini/gemini-4-carbon": {
    input_cost_per_token: 4e-6,
    output_cost_per_token: 20e-6,
    cache_read_input_token_cost: 0.2e-6,
  },
  "gemini/gemini-4-neon": {
    input_cost_per_token: 3e-6,
    output_cost_per_token: 15e-6,
    cache_read_input_token_cost: 0.15e-6,
  },
  "gemini/gemini-helium": {
    input_cost_per_token: 1.5e-6,
    output_cost_per_token: 7.5e-6,
    cache_read_input_token_cost: 0.075e-6,
  },
  "gemini/gemini-4-helium": {
    alias_of: "gemini/gemini-helium",
  },
  "gemini/gemini-4-hydrogen": {
    input_cost_per_token: 1.5e-6,
    output_cost_per_token: 7.5e-6,
    cache_read_input_token_cost: 0.075e-6,
  },
  "gemini/gemini-3.1-pro-preview": {
    input_cost_per_token: 2e-6,
    output_cost_per_token: 12e-6,
    cache_read_input_token_cost: 0.2e-6,
  },
  "gemini-2.5-pro": {
    input_cost_per_token: 1.25e-6,
    output_cost_per_token: 10e-6,
    cache_read_input_token_cost: 0.125e-6,
  },
  "gemini-3.8-flash": {
    input_cost_per_token: 0.75e-6,
    output_cost_per_token: 3.75e-6,
    cache_read_input_token_cost: 0.075e-6,
  },
  "gemini-3.7-flash": {
    input_cost_per_token: 0.75e-6,
    output_cost_per_token: 3.75e-6,
    cache_read_input_token_cost: 0.075e-6,
  },
  "gemini-3.6-flash": {
    input_cost_per_token: 0.75e-6,
    output_cost_per_token: 3.75e-6,
    cache_read_input_token_cost: 0.075e-6,
  },
  "gemini-3.5-flash": {
    input_cost_per_token: 0.75e-6,
    output_cost_per_token: 3.75e-6,
    cache_read_input_token_cost: 0.075e-6,
  },
  "gemini-3-flash-preview": {
    input_cost_per_token: 0.75e-6,
    output_cost_per_token: 3.75e-6,
    cache_read_input_token_cost: 0.075e-6,
  },
  "gemini-2.5-flash": {
    input_cost_per_token: 0.3e-6,
    output_cost_per_token: 2.5e-6,
    cache_read_input_token_cost: 0.03e-6,
  },
  "claude-opus-5-5": {
    input_cost_per_token: 4e-6,
    output_cost_per_token: 20e-6,
    cache_read_input_token_cost: 0.2e-6,
    cache_creation_input_token_cost: 5e-6,
  },
  "claude-sonnet-5-5": {
    input_cost_per_token: 2e-6,
    output_cost_per_token: 10e-6,
    cache_read_input_token_cost: 0.1e-6,
    cache_creation_input_token_cost: 2.5e-6,
  },
  "claude-opus-4-6": {
    input_cost_per_token: 5e-6,
    output_cost_per_token: 25e-6,
    cache_read_input_token_cost: 0.5e-6,
    cache_creation_input_token_cost: 6.25e-6,
  },
  "claude-opus-4-5": {
    input_cost_per_token: 5e-6,
    output_cost_per_token: 25e-6,
    cache_read_input_token_cost: 0.5e-6,
    cache_creation_input_token_cost: 6.25e-6,
  },
  "claude-sonnet-4-6": {
    input_cost_per_token: 3e-6,
    output_cost_per_token: 15e-6,
    cache_read_input_token_cost: 0.3e-6,
    cache_creation_input_token_cost: 3.75e-6,
  },
  "claude-sonnet-4-5": {
    input_cost_per_token: 3e-6,
    output_cost_per_token: 15e-6,
    cache_read_input_token_cost: 0.3e-6,
    cache_creation_input_token_cost: 3.75e-6,
  },
  "claude-haiku-4-5": {
    input_cost_per_token: 1e-6,
    output_cost_per_token: 5e-6,
    cache_read_input_token_cost: 0.1e-6,
    cache_creation_input_token_cost: 1.25e-6,
  },
  "gpt-5.4": {
    input_cost_per_token: 2.5e-6,
    output_cost_per_token: 15e-6,
    cache_read_input_token_cost: 0.25e-6,
  },
  "gpt-5": {
    input_cost_per_token: 1.25e-6,
    output_cost_per_token: 10e-6,
    cache_read_input_token_cost: 0.125e-6,
  },
  "azure_ai/gpt-oss-120b": {
    input_cost_per_token: 0.15e-6,
    output_cost_per_token: 0.6e-6,
    cache_read_input_token_cost: 0.075e-6,
  },
});

interface QuotaCapacitySample {
  readonly timestampMs: number;
  readonly deltaFraction: number;
  readonly deltaCostUsd: number;
  readonly impliedFullUsd: number;
}

interface QuotaProbeAnchor {
  readonly timestampMs: number;
  readonly remainingFraction: number;
  readonly resetsAtMs: number | null;
}

interface QuotaActiveCycleSample {
  readonly resetsAtMs: number | null;
  readonly usedFraction: number;
  readonly costUsd: number;
  readonly impliedFullUsd: number;
}

export interface PersistedWindowCalibration {
  readonly instanceId: ProviderInstanceId;
  readonly windowId: string;
  readonly anchor?: QuotaProbeAnchor | undefined;
  readonly samples: readonly QuotaCapacitySample[];
  readonly activeCycle?: QuotaActiveCycleSample | undefined;
  readonly siblingRatio5hToWeekly?: number | undefined;
}

const QuotaCapacitySampleSchema = Schema.Struct({
  timestampMs: Schema.Number,
  deltaFraction: Schema.Number,
  deltaCostUsd: Schema.Number,
  impliedFullUsd: Schema.Number,
});

const QuotaProbeAnchorSchema = Schema.Struct({
  timestampMs: Schema.Number,
  remainingFraction: Schema.Number,
  resetsAtMs: Schema.NullOr(Schema.Number),
});

const QuotaActiveCycleSampleSchema = Schema.Struct({
  resetsAtMs: Schema.NullOr(Schema.Number),
  usedFraction: Schema.Number,
  costUsd: Schema.Number,
  impliedFullUsd: Schema.Number,
});

const PersistedWindowCalibrationSchema = Schema.Struct({
  instanceId: ProviderInstanceId,
  windowId: Schema.String,
  anchor: Schema.optional(QuotaProbeAnchorSchema),
  samples: Schema.Array(QuotaCapacitySampleSchema),
  activeCycle: Schema.optional(QuotaActiveCycleSampleSchema),
  siblingRatio5hToWeekly: Schema.optional(Schema.Number),
});

const QuotaCapacityFileSchema = Schema.Struct({
  version: Schema.Literal(QUOTA_CAPACITY_VERSION),
  entries: Schema.Array(PersistedWindowCalibrationSchema),
});

const decodeQuotaCapacityJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(QuotaCapacityFileSchema),
);
const RatesCacheFile = Schema.Struct({
  fetchedAtMs: Schema.Number,
  document: Schema.Unknown,
});
const decodeRatesCacheOption = Schema.decodeUnknownOption(Schema.fromJsonString(RatesCacheFile));

export function calibrationEntryKey(instanceId: ProviderInstanceId, windowId: string): string {
  return `${instanceId}\u0000${windowId}`;
}

function roundUsd(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/**
 * Linear-interpolated 85th percentile across observed `impliedFullUsd` samples.
 * High-quantile aggregation resists downward bias when part of a window's quota was spent outside T3.
 */
export function quantileP85(values: readonly number[]): number | undefined {
  const finite = values.filter((v) => Number.isFinite(v) && v > 0 && v <= MAX_PLAUSIBLE_FULL_USD);
  if (finite.length === 0) return undefined;
  const sorted = [...finite].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0];
  const position = 0.85 * (sorted.length - 1);
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const weight = position - lower;
  return sorted[lower]! * (1 - weight) + sorted[upper]! * weight;
}

function isQuotaCalibrationReady(
  samples: readonly QuotaCapacitySample[],
  activeCycle?: QuotaActiveCycleSample | undefined,
): boolean {
  if (activeCycle !== undefined && activeCycle.impliedFullUsd > 0) return true;
  return samples.some(
    (sample) =>
      sample.deltaFraction >= MIN_QUOTA_DELTA_FRACTION &&
      sample.impliedFullUsd > 0 &&
      sample.impliedFullUsd <= MAX_PLAUSIBLE_FULL_USD,
  );
}

function estimateWindowCapacity(
  samples: readonly QuotaCapacitySample[],
  remainingFraction: number,
  activeCycle?: QuotaActiveCycleSample | undefined,
): { readonly estimatedFullUsd: number; readonly estimatedRemainingUsd: number } | undefined {
  if (!isQuotaCalibrationReady(samples, activeCycle)) return undefined;
  const values = [
    ...samples.map((sample) => sample.impliedFullUsd),
    ...(activeCycle !== undefined ? [activeCycle.impliedFullUsd] : []),
  ];
  const fullUsd = quantileP85(values);
  if (fullUsd === undefined) return undefined;
  const clampedRemaining = Math.max(0, Math.min(1, remainingFraction));
  return {
    estimatedFullUsd: roundUsd(fullUsd),
    estimatedRemainingUsd: roundUsd(fullUsd * clampedRemaining),
  };
}

/**
 * Matches an Antigravity quota bucket (`gemini-*` vs `3p-*`) against the model slug of a usage record.
 */
export function matchesQuotaWindowModelFamily(windowId: string, model: string): boolean {
  const normalizedWindow = windowId.trim().toLowerCase();
  const normalizedModel = model.trim().toLowerCase();
  if (normalizedModel.length === 0 || normalizedModel === "antigravity-unknown") return false;
  if (normalizedWindow === "gemini" || normalizedWindow.startsWith("gemini-")) {
    return normalizedModel.startsWith("gemini-");
  }
  if (normalizedWindow === "3p" || normalizedWindow.startsWith("3p-")) {
    return (
      !normalizedModel.startsWith("gemini-") && !normalizedModel.startsWith("antigravity-model-")
    );
  }
  return true;
}

function windowFamilyAndSpan(
  windowId: string,
): { readonly family: "gemini" | "3p"; readonly span: "5h" | "weekly" } | null {
  const normalized = windowId.trim().toLowerCase();
  const family = normalized.startsWith("gemini-")
    ? "gemini"
    : normalized.startsWith("3p-")
      ? "3p"
      : null;
  if (family === null) return null;
  if (normalized.endsWith("-5h")) return { family, span: "5h" };
  if (normalized.endsWith("-weekly")) return { family, span: "weekly" };
  return null;
}

function siblingWindowId(family: "gemini" | "3p", span: "5h" | "weekly"): string {
  return `${family}-${span}`;
}

function parseIsoMs(iso: string | undefined): number | null {
  if (iso === undefined) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function windowRemainingFraction(window: ServerProviderUsageWindow): number {
  if (window.remainingFraction !== undefined && Number.isFinite(window.remainingFraction)) {
    return Math.max(0, Math.min(1, window.remainingFraction));
  }
  return Math.max(0, Math.min(1, 1 - window.usedPercent / 100));
}

function isSameResetCycle(
  anchor: QuotaProbeAnchor,
  currentTimestampMs: number,
  currentRemainingFraction: number,
  currentResetsAtMs: number | null,
  windowDurationMins: number | undefined,
): boolean {
  if (currentTimestampMs <= anchor.timestampMs) return false;
  if (anchor.resetsAtMs !== null && currentResetsAtMs !== null) {
    return (
      Math.abs(currentResetsAtMs - anchor.resetsAtMs) <= RESET_CLOCK_JITTER_MS &&
      currentTimestampMs <= currentResetsAtMs + RESET_CLOCK_JITTER_MS
    );
  }
  // When one probe had no active reset clock (e.g. untouched 100% bucket starting its first turn),
  // treat a monotonic drop within one window duration as the same cycle; a rebound signals reset.
  if (currentRemainingFraction > anchor.remainingFraction + REBOUND_TOLERANCE_FRACTION) {
    return false;
  }
  const maxDurationMs = (windowDurationMins ?? 7 * 24 * 60) * 60_000;
  return currentTimestampMs - anchor.timestampMs <= maxDurationMs;
}

function sameActiveCycle(
  a: QuotaActiveCycleSample | undefined,
  b: QuotaActiveCycleSample | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (
    a.resetsAtMs === b.resetsAtMs &&
    Math.abs(a.usedFraction - b.usedFraction) <= 1e-6 &&
    Math.abs(a.costUsd - b.costUsd) <= 1e-6 &&
    Math.abs(a.impliedFullUsd - b.impliedFullUsd) <= 1e-4
  );
}

interface IntervalCostReading {
  readonly costUsd: number;
  readonly matchingRecords: number;
  readonly pricedRecords: number;
}

export function observeWindowQuotaProbe(input: {
  readonly previous: PersistedWindowCalibration | undefined;
  readonly instanceId: ProviderInstanceId;
  readonly window: ServerProviderUsageWindow;
  readonly checkedAtMs: number;
  readonly queryIntervalCost: (
    sinceExclusiveMs: number,
    untilInclusiveMs: number,
  ) => IntervalCostReading;
  readonly queryActiveWindowCost: (windowStartMs: number, untilInclusiveMs: number) => number;
}): {
  readonly next: PersistedWindowCalibration;
  readonly window: ServerProviderUsageWindow;
  readonly dirty: boolean;
  readonly sameCycleDropFraction: number;
} {
  const { previous, instanceId, window, checkedAtMs, queryIntervalCost, queryActiveWindowCost } =
    input;
  const remainingFraction = windowRemainingFraction(window);
  const resetsAtMs = parseIsoMs(window.resetsAt);
  const currentAnchor: QuotaProbeAnchor = {
    timestampMs: checkedAtMs,
    remainingFraction,
    resetsAtMs,
  };

  let samples = previous?.samples ?? [];
  let anchor = previous?.anchor;
  let dirty = false;
  let sameCycleDropFraction = 0;

  if (anchor === undefined) {
    anchor = currentAnchor;
    dirty = true;
  } else if (checkedAtMs > anchor.timestampMs) {
    const sameCycle = isSameResetCycle(
      anchor,
      checkedAtMs,
      remainingFraction,
      resetsAtMs,
      window.windowDurationMins,
    );
    if (!sameCycle) {
      // Preserve the completed cycle's aggregate observation before rolling to the new cycle so
      // freshly reset 100% windows retain their empirical capacity.
      const completed = previous?.activeCycle;
      if (
        completed !== undefined &&
        completed.usedFraction >= MIN_ACTIVE_CYCLE_USED_FRACTION &&
        completed.costUsd > 0 &&
        completed.impliedFullUsd > 0 &&
        completed.impliedFullUsd <= MAX_PLAUSIBLE_FULL_USD
      ) {
        samples = [
          ...samples,
          {
            timestampMs: anchor.timestampMs,
            deltaFraction: completed.usedFraction,
            deltaCostUsd: completed.costUsd,
            impliedFullUsd: completed.impliedFullUsd,
          },
        ].slice(-MAX_SAMPLES_PER_WINDOW);
      }
      anchor = currentAnchor;
      dirty = true;
    } else {
      const deltaFraction = anchor.remainingFraction - remainingFraction;
      if (deltaFraction > 0) {
        sameCycleDropFraction = deltaFraction;
      }
      if (deltaFraction < -REBOUND_TOLERANCE_FRACTION) {
        anchor = currentAnchor;
        dirty = true;
      } else if (deltaFraction >= MIN_QUOTA_DELTA_FRACTION) {
        const interval = queryIntervalCost(anchor.timestampMs, checkedAtMs);
        // Hold the anchor only when local records exist in (t1, t2] but rates have not loaded yet.
        const awaitingRateTable = interval.matchingRecords > 0 && interval.pricedRecords === 0;
        if (!awaitingRateTable) {
          anchor = currentAnchor;
          dirty = true;
          if (interval.costUsd > 0) {
            const impliedFullUsd = interval.costUsd / deltaFraction;
            if (
              Number.isFinite(impliedFullUsd) &&
              impliedFullUsd > 0 &&
              impliedFullUsd <= MAX_PLAUSIBLE_FULL_USD
            ) {
              samples = [
                ...samples,
                {
                  timestampMs: checkedAtMs,
                  deltaFraction,
                  deltaCostUsd: roundUsd(interval.costUsd),
                  impliedFullUsd: roundUsd(impliedFullUsd),
                },
              ].slice(-MAX_SAMPLES_PER_WINDOW);
            }
          }
        }
      } else if (anchor.resetsAtMs === null && resetsAtMs !== null) {
        // Record the newly activated reset timestamp while keeping the starting fraction & time.
        anchor = { ...anchor, resetsAtMs };
        dirty = true;
      }
    }
  }

  let windowBilledCostUsd: number | undefined;
  if (window.windowDurationMins !== undefined && window.windowDurationMins > 0) {
    const durationMs = window.windowDurationMins * 60_000;
    const cycleStartMs = resetsAtMs !== null ? resetsAtMs - durationMs : checkedAtMs - durationMs;
    const billed = roundUsd(queryActiveWindowCost(cycleStartMs, checkedAtMs));
    if (billed > 0) windowBilledCostUsd = billed;
  }

  const usedFraction = Math.max(0, 1 - remainingFraction);
  let activeCycle: QuotaActiveCycleSample | undefined;
  if (
    usedFraction >= MIN_ACTIVE_CYCLE_USED_FRACTION &&
    windowBilledCostUsd !== undefined &&
    windowBilledCostUsd > 0
  ) {
    const impliedFullUsd = windowBilledCostUsd / usedFraction;
    if (
      Number.isFinite(impliedFullUsd) &&
      impliedFullUsd > 0 &&
      impliedFullUsd <= MAX_PLAUSIBLE_FULL_USD
    ) {
      activeCycle = {
        resetsAtMs,
        usedFraction: roundUsd(usedFraction),
        costUsd: windowBilledCostUsd,
        impliedFullUsd: roundUsd(impliedFullUsd),
      };
    }
  }

  if (!sameActiveCycle(previous?.activeCycle, activeCycle)) {
    dirty = true;
  }

  const estimate = estimateWindowCapacity(samples, remainingFraction, activeCycle);
  const sampleCount = samples.length + (activeCycle !== undefined ? 1 : 0);
  const enrichedWindow: ServerProviderUsageWindow = {
    ...window,
    remainingFraction,
    ...(estimate
      ? {
          estimatedFullUsd: estimate.estimatedFullUsd,
          estimatedRemainingUsd: estimate.estimatedRemainingUsd,
        }
      : {}),
    ...(windowBilledCostUsd !== undefined ? { windowBilledCostUsd } : {}),
    ...(sampleCount > 0 ? { calibrationSampleCount: sampleCount } : {}),
  };

  return {
    next: {
      instanceId,
      windowId: window.id,
      anchor,
      samples,
      ...(activeCycle === undefined ? {} : { activeCycle }),
      ...(previous?.siblingRatio5hToWeekly === undefined
        ? {}
        : { siblingRatio5hToWeekly: previous.siblingRatio5hToWeekly }),
    },
    window: enrichedWindow,
    dirty,
    sameCycleDropFraction,
  };
}

interface EntryEmpiricalStats {
  readonly fullUsd: number | undefined;
  readonly maxCostUsd: number;
  readonly sampleCount: number;
}

function computeEntryOwnStats(entry: PersistedWindowCalibration | undefined): EntryEmpiricalStats {
  if (entry === undefined) {
    return { fullUsd: undefined, maxCostUsd: 0, sampleCount: 0 };
  }
  const values: number[] = [];
  let maxCostUsd = 0;
  for (const sample of entry.samples) {
    if (sample.impliedFullUsd > 0 && sample.impliedFullUsd <= MAX_PLAUSIBLE_FULL_USD) {
      values.push(sample.impliedFullUsd);
      if (sample.deltaCostUsd > maxCostUsd) maxCostUsd = sample.deltaCostUsd;
    }
  }
  if (
    entry.activeCycle !== undefined &&
    entry.activeCycle.impliedFullUsd > 0 &&
    entry.activeCycle.impliedFullUsd <= MAX_PLAUSIBLE_FULL_USD
  ) {
    values.push(entry.activeCycle.impliedFullUsd);
    if (entry.activeCycle.costUsd > maxCostUsd) maxCostUsd = entry.activeCycle.costUsd;
  }
  return {
    fullUsd: quantileP85(values),
    maxCostUsd,
    sampleCount: values.length,
  };
}

function resolveConservativePeerFullUsd(
  entries: ReadonlyMap<string, PersistedWindowCalibration>,
  instanceId: ProviderInstanceId,
  windowId: string,
): number | undefined {
  const peers: Array<{ readonly fullUsd: number; readonly maxCostUsd: number }> = [];
  for (const entry of entries.values()) {
    if (entry.windowId !== windowId || entry.instanceId === instanceId) continue;
    const stats = computeEntryOwnStats(entry);
    if (stats.fullUsd !== undefined && stats.fullUsd > 0) {
      peers.push({ fullUsd: stats.fullUsd, maxCostUsd: stats.maxCostUsd });
    }
  }
  if (peers.length === 0) return undefined;
  const maxPeerFullUsd = Math.max(...peers.map((peer) => peer.fullUsd));
  const credible = peers.filter(
    (peer) => peer.maxCostUsd >= CREDIBLE_LOCAL_SPEND_USD || peer.fullUsd >= 0.5 * maxPeerFullUsd,
  );
  const candidates = credible.length > 0 ? credible : peers;
  return Math.min(...candidates.map((peer) => peer.fullUsd));
}

/**
 * Combines per-window empirical observations with same-account 5h/weekly sibling coupling
 * and conservative cross-account peer rescue for untouched (100%) or externally-drained buckets.
 */
export function resolveContextualWindowEstimates(input: {
  readonly entries: Map<string, PersistedWindowCalibration>;
  readonly instanceId: ProviderInstanceId;
  readonly windows: readonly ServerProviderUsageWindow[];
  readonly dropByWindowId?: ReadonlyMap<string, number> | undefined;
}): {
  readonly windows: readonly ServerProviderUsageWindow[];
  readonly ratioDirty: boolean;
} {
  const { entries, instanceId, windows, dropByWindowId } = input;
  let ratioDirty = false;

  // Learn empirical 5h-to-weekly capacity ratios from paired drops or synchronized first-session starts.
  for (const family of ["gemini", "3p"] as const) {
    const id5h = siblingWindowId(family, "5h");
    const idWeekly = siblingWindowId(family, "weekly");
    const key5h = calibrationEntryKey(instanceId, id5h);
    const entry5h = entries.get(key5h);
    const win5h = windows.find((w) => w.id.trim().toLowerCase() === id5h);
    const winWeekly = windows.find((w) => w.id.trim().toLowerCase() === idWeekly);
    if (!entry5h || !win5h || !winWeekly) continue;

    let observedRatio: number | undefined;
    const drop5h = dropByWindowId?.get(win5h.id) ?? 0;
    const dropWeekly = dropByWindowId?.get(winWeekly.id) ?? 0;
    if (drop5h >= 0.002 && dropWeekly >= 0.001) {
      const candidate = dropWeekly / drop5h;
      if (candidate >= 0.1 && candidate <= 1.0) {
        observedRatio = Math.round(candidate * 1e4) / 1e4;
      }
    } else {
      const reset5h = parseIsoMs(win5h.resetsAt);
      const resetWeekly = parseIsoMs(winWeekly.resetsAt);
      const used5h = 1 - windowRemainingFraction(win5h);
      const usedWeekly = 1 - windowRemainingFraction(winWeekly);
      if (
        reset5h !== null &&
        resetWeekly !== null &&
        used5h >= 0.001 &&
        usedWeekly >= 0.0005 &&
        Math.abs(resetWeekly - 7 * 24 * 3_600_000 - (reset5h - 5 * 3_600_000)) <= 5 * 60_000
      ) {
        const candidate = usedWeekly / used5h;
        if (candidate >= 0.1 && candidate <= 1.0) {
          observedRatio = Math.round(candidate * 1e4) / 1e4;
        }
      }
    }

    if (
      observedRatio !== undefined &&
      Math.abs((entry5h.siblingRatio5hToWeekly ?? -1) - observedRatio) > 1e-3
    ) {
      entries.set(key5h, { ...entry5h, siblingRatio5hToWeekly: observedRatio });
      ratioDirty = true;
    }
  }

  const ownById = new Map<
    string,
    {
      readonly stats: EntryEmpiricalStats;
      readonly peerFullUsd: number | undefined;
      readonly trustedOwn: boolean;
    }
  >();

  for (const window of windows) {
    const entry = entries.get(calibrationEntryKey(instanceId, window.id));
    const stats = computeEntryOwnStats(entry);
    const peerFullUsd = resolveConservativePeerFullUsd(entries, instanceId, window.id);
    const trustedOwn =
      stats.fullUsd !== undefined &&
      (stats.maxCostUsd >= CREDIBLE_LOCAL_SPEND_USD ||
        peerFullUsd === undefined ||
        stats.fullUsd >= EXTERNAL_DRAIN_PEER_RATIO * peerFullUsd);
    ownById.set(window.id, { stats, peerFullUsd, trustedOwn });
  }

  const resolvedFullById = new Map<
    string,
    { readonly fullUsd: number; readonly direct: boolean }
  >();

  for (const window of windows) {
    const info = ownById.get(window.id);
    if (!info) continue;
    if (info.trustedOwn && info.stats.fullUsd !== undefined) {
      resolvedFullById.set(window.id, { fullUsd: info.stats.fullUsd, direct: true });
      continue;
    }

    const parsed = windowFamilyAndSpan(window.id);
    if (parsed !== null) {
      const entry5h = entries.get(
        calibrationEntryKey(instanceId, siblingWindowId(parsed.family, "5h")),
      );
      const ratio = entry5h?.siblingRatio5hToWeekly ?? DEFAULT_5H_TO_WEEKLY_RATIO;
      const siblingSpan = parsed.span === "5h" ? "weekly" : "5h";
      const siblingWin = windows.find(
        (candidate) =>
          candidate.id.trim().toLowerCase() === siblingWindowId(parsed.family, siblingSpan),
      );
      const siblingInfo = siblingWin ? ownById.get(siblingWin.id) : undefined;
      // Same-account trusted sibling knows this account's exact plan tier (e.g. Pro vs Ultra).
      if (siblingInfo?.trustedOwn && siblingInfo.stats.fullUsd !== undefined) {
        const derived =
          parsed.span === "5h"
            ? siblingInfo.stats.fullUsd * ratio
            : siblingInfo.stats.fullUsd / ratio;
        if (Number.isFinite(derived) && derived > 0 && derived <= MAX_PLAUSIBLE_FULL_USD) {
          resolvedFullById.set(window.id, { fullUsd: derived, direct: false });
          continue;
        }
      }
    }

    if (info.peerFullUsd !== undefined) {
      resolvedFullById.set(window.id, { fullUsd: info.peerFullUsd, direct: false });
      continue;
    }

    if (info.stats.fullUsd !== undefined) {
      resolvedFullById.set(window.id, { fullUsd: info.stats.fullUsd, direct: true });
    }
  }

  // Second pass: fill any remaining uncalibrated sibling from a peer-rescued partner, and enforce 5h <= weekly.
  for (const family of ["gemini", "3p"] as const) {
    const id5h = siblingWindowId(family, "5h");
    const idWeekly = siblingWindowId(family, "weekly");
    const win5h = windows.find((w) => w.id.trim().toLowerCase() === id5h);
    const winWeekly = windows.find((w) => w.id.trim().toLowerCase() === idWeekly);
    if (!win5h || !winWeekly) continue;

    const entry5h = entries.get(calibrationEntryKey(instanceId, id5h));
    const ratio = entry5h?.siblingRatio5hToWeekly ?? DEFAULT_5H_TO_WEEKLY_RATIO;
    let res5h = resolvedFullById.get(win5h.id);
    let resWeekly = resolvedFullById.get(winWeekly.id);

    if (res5h === undefined && resWeekly !== undefined) {
      res5h = { fullUsd: resWeekly.fullUsd * ratio, direct: false };
      resolvedFullById.set(win5h.id, res5h);
    } else if (resWeekly === undefined && res5h !== undefined) {
      resWeekly = { fullUsd: res5h.fullUsd / ratio, direct: false };
      resolvedFullById.set(winWeekly.id, resWeekly);
    }

    if (res5h !== undefined && resWeekly !== undefined && res5h.fullUsd > resWeekly.fullUsd) {
      if (!res5h.direct) {
        resolvedFullById.set(win5h.id, { fullUsd: resWeekly.fullUsd, direct: false });
      } else if (!resWeekly.direct) {
        resolvedFullById.set(winWeekly.id, { fullUsd: res5h.fullUsd, direct: false });
      }
    }
  }

  const resolvedWindows = windows.map((window) => {
    const resolved = resolvedFullById.get(window.id);
    if (resolved === undefined) return window;
    const remainingFraction = windowRemainingFraction(window);
    const fullUsd = roundUsd(resolved.fullUsd);
    const remainingUsd = roundUsd(fullUsd * remainingFraction);
    const sampleCount = ownById.get(window.id)?.stats.sampleCount ?? 0;
    return {
      ...window,
      remainingFraction,
      estimatedFullUsd: fullUsd,
      estimatedRemainingUsd: remainingUsd,
      ...(sampleCount > 0 ? { calibrationSampleCount: sampleCount } : {}),
    };
  });

  return { windows: resolvedWindows, ratioDirty };
}

export function encodeQuotaCapacityDocument(
  entries: ReadonlyMap<string, PersistedWindowCalibration>,
): string {
  const ordered = [...entries.values()].sort(
    (a, b) => a.instanceId.localeCompare(b.instanceId) || a.windowId.localeCompare(b.windowId),
  );
  return JSON.stringify(
    {
      version: QUOTA_CAPACITY_VERSION,
      entries: ordered.map((entry) => ({
        instanceId: entry.instanceId,
        windowId: entry.windowId,
        ...(entry.anchor === undefined ? {} : { anchor: entry.anchor }),
        samples: entry.samples,
        ...(entry.activeCycle === undefined ? {} : { activeCycle: entry.activeCycle }),
        ...(entry.siblingRatio5hToWeekly === undefined
          ? {}
          : { siblingRatio5hToWeekly: entry.siblingRatio5hToWeekly }),
      })),
    },
    null,
    2,
  );
}

export function decodeQuotaCapacityDocument(raw: string): Map<string, PersistedWindowCalibration> {
  const result = new Map<string, PersistedWindowCalibration>();
  const decoded = decodeQuotaCapacityJson(raw);
  if (Option.isNone(decoded)) return result;
  for (const entry of decoded.value.entries) {
    const cleanSamples = entry.samples
      .filter(
        (s) =>
          Number.isFinite(s.timestampMs) &&
          Number.isFinite(s.deltaFraction) &&
          s.deltaFraction >= MIN_QUOTA_DELTA_FRACTION &&
          Number.isFinite(s.deltaCostUsd) &&
          s.deltaCostUsd > 0 &&
          Number.isFinite(s.impliedFullUsd) &&
          s.impliedFullUsd > 0 &&
          s.impliedFullUsd <= MAX_PLAUSIBLE_FULL_USD,
      )
      .slice(-MAX_SAMPLES_PER_WINDOW);
    const activeCycle =
      entry.activeCycle !== undefined &&
      Number.isFinite(entry.activeCycle.usedFraction) &&
      entry.activeCycle.usedFraction >= MIN_ACTIVE_CYCLE_USED_FRACTION &&
      Number.isFinite(entry.activeCycle.costUsd) &&
      entry.activeCycle.costUsd > 0 &&
      Number.isFinite(entry.activeCycle.impliedFullUsd) &&
      entry.activeCycle.impliedFullUsd > 0 &&
      entry.activeCycle.impliedFullUsd <= MAX_PLAUSIBLE_FULL_USD
        ? entry.activeCycle
        : undefined;
    const siblingRatio5hToWeekly =
      entry.siblingRatio5hToWeekly !== undefined &&
      Number.isFinite(entry.siblingRatio5hToWeekly) &&
      entry.siblingRatio5hToWeekly >= 0.1 &&
      entry.siblingRatio5hToWeekly <= 1.0
        ? entry.siblingRatio5hToWeekly
        : undefined;
    result.set(calibrationEntryKey(entry.instanceId, entry.windowId), {
      instanceId: entry.instanceId,
      windowId: entry.windowId,
      ...(entry.anchor === undefined ? {} : { anchor: entry.anchor }),
      samples: cleanSamples,
      ...(activeCycle === undefined ? {} : { activeCycle }),
      ...(siblingRatio5hToWeekly === undefined ? {} : { siblingRatio5hToWeekly }),
    });
  }
  return result;
}

interface StateDirCoordinator {
  loaded: boolean;
  peersBootstrapped: boolean;
  readonly entries: Map<string, PersistedWindowCalibration>;
  readonly profileCaches: Map<string, AntigravityUsageCache>;
  ratesSignature: string;
  rates: RateTable;
  readonly lock: Semaphore.Semaphore;
}

const coordinators = new Map<string, StateDirCoordinator>();

function getCoordinator(stateDir: string): StateDirCoordinator {
  let coordinator = coordinators.get(stateDir);
  if (coordinator === undefined) {
    coordinator = {
      loaded: false,
      peersBootstrapped: false,
      entries: new Map(),
      profileCaches: new Map(),
      ratesSignature: "",
      rates: new Map(),
      lock: Semaphore.makeUnsafe(1),
    };
    coordinators.set(stateDir, coordinator);
  }
  return coordinator;
}

function resolveRateWithFallback(rates: RateTable, model: string) {
  return lookupRate(rates, model) ?? lookupRate(FALLBACK_ANTIGRAVITY_RATES, model);
}

function priceInstanceRecords(input: {
  readonly records: readonly UsageRecord[];
  readonly windowId: string;
  readonly sinceMs: number;
  readonly sinceInclusive: boolean;
  readonly untilInclusiveMs: number;
  readonly rates: RateTable;
  readonly overrides: RateTable;
  readonly aliases: ReadonlyMap<string, string>;
}): IntervalCostReading {
  let costUsd = 0;
  let matchingRecords = 0;
  let pricedRecords = 0;
  for (const raw of input.records) {
    const afterStart = input.sinceInclusive
      ? raw.timestampMs >= input.sinceMs
      : raw.timestampMs > input.sinceMs;
    if (!afterStart || raw.timestampMs > input.untilInclusiveMs) continue;
    if (!matchesQuotaWindowModelFamily(input.windowId, raw.model)) continue;
    matchingRecords += 1;
    const aliased = input.aliases.get(raw.model);
    let record = raw;
    if (aliased !== undefined) {
      const rateModel =
        resolveRateWithFallback(input.rates, aliased) === null
          ? antigravityRateModel(aliased)
          : undefined;
      const { rateModel: _prev, ...rest } = raw;
      record =
        rateModel === undefined
          ? { ...rest, model: aliased }
          : { ...rest, model: aliased, rateModel };
    }
    let priced = priceUsage(input.rates, record, input.overrides);
    if (priced.costSource === "unpriced") {
      priced = priceUsage(FALLBACK_ANTIGRAVITY_RATES, record, input.overrides);
    }
    if (priced.costSource !== "unpriced") {
      pricedRecords += 1;
      costUsd += priced.costUsd;
    }
  }
  return { costUsd, matchingRecords, pricedRecords };
}

function windowDurationMsForId(windowId: string): number {
  return windowId.trim().toLowerCase().endsWith("-5h") ? 5 * 3_600_000 : 7 * 24 * 3_600_000;
}

function profileDirForInstanceId(
  path: Path.Path,
  stateDir: string,
  instanceId: ProviderInstanceId,
): string {
  const hash = NodeCrypto.createHash("sha256").update(instanceId).digest("hex");
  return path.join(stateDir, "providers", "antigravity", hash);
}

const scanInstanceUsageRecords = Effect.fn("QuotaCapacityEstimator.scanInstanceUsageRecords")(
  function* (input: {
    readonly coordinator: StateDirCoordinator;
    readonly profileDirectory: string;
    readonly earliestNeededMs: number;
  }) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const acpRoot = path.join(input.profileDirectory, "antigravity-acp");
    const conversationsDir = path.join(acpRoot, "conversations");
    const scanDir = (yield* fileSystem
      .exists(conversationsDir)
      .pipe(Effect.orElseSucceed(() => false)))
      ? conversationsDir
      : acpRoot;
    const canonicalScanDir = yield* fileSystem
      .realPath(scanDir)
      .pipe(Effect.orElseSucceed(() => scanDir));
    let profileCache = input.coordinator.profileCaches.get(canonicalScanDir);
    if (profileCache === undefined) {
      profileCache = makeAntigravityUsageCache();
      input.coordinator.profileCaches.set(canonicalScanDir, profileCache);
    }
    const usageScan = yield* readAntigravityUsage(
      canonicalScanDir,
      Math.max(0, input.earliestNeededMs - 60_000),
      profileCache,
    ).pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.orElseSucceed(() => ({ files: [], errors: [], existingDirs: new Set<string>() })),
    );
    const seenKeys = new Set<string>();
    const instanceRecords: UsageRecord[] = [];
    for (const file of usageScan.files) {
      for (const record of file.records) {
        if (record.dedupeKey !== null) {
          if (seenKeys.has(record.dedupeKey)) continue;
          seenKeys.add(record.dedupeKey);
        }
        instanceRecords.push(record);
      }
    }
    return instanceRecords;
  },
);

export const enrichAntigravityUsageLimits = Effect.fn("enrichAntigravityUsageLimits")(
  function* (input: {
    readonly stateDir: string;
    readonly instanceId: ProviderInstanceId;
    readonly profileDirectory: string;
    readonly readSettings: Effect.Effect<ServerSettings, ServerSettingsError>;
    readonly limits: ServerProviderUsageLimits;
  }) {
    const { stateDir, instanceId, profileDirectory, limits } = input;
    if (limits.unavailable || limits.windows.length === 0) {
      return limits;
    }

    const checkedAtMs = Date.parse(limits.checkedAt);
    if (!Number.isFinite(checkedAtMs)) return limits;

    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const coordinator = getCoordinator(stateDir);
    const storeDir = path.join(stateDir, QUOTA_CAPACITY_RELATIVE_DIR);
    const storePath = path.join(storeDir, QUOTA_CAPACITY_FILE_NAME);
    const ratesCachePath = path.join(stateDir, "usage-model-rates.json");

    return yield* coordinator.lock.withPermit(
      Effect.gen(function* () {
        if (!coordinator.loaded) {
          const raw = yield* fileSystem
            .readFileString(storePath)
            .pipe(Effect.orElseSucceed(() => ""));
          if (raw.length > 0) {
            for (const [key, entry] of decodeQuotaCapacityDocument(raw)) {
              coordinator.entries.set(key, entry);
            }
          }
          coordinator.loaded = true;
        }

        const ratesStat = yield* fileSystem.stat(ratesCachePath).pipe(
          Effect.map(
            (info) => `${Number(info.size)}:${Option.getOrUndefined(info.mtime)?.getTime() ?? 0}`,
          ),
          Effect.orElseSucceed(() => ""),
        );
        if (ratesStat !== "" && ratesStat !== coordinator.ratesSignature) {
          const rawRates = yield* fileSystem
            .readFileString(ratesCachePath)
            .pipe(Effect.orElseSucceed(() => ""));
          const parsedFile = decodeRatesCacheOption(rawRates);
          if (Option.isSome(parsedFile)) {
            const parsedRates = parseRateTable(parsedFile.value.document);
            if (parsedRates.size > 0) {
              coordinator.rates = parsedRates;
              coordinator.ratesSignature = ratesStat;
            }
          }
        }

        const settings = yield* input.readSettings.pipe(
          Effect.orElseSucceed(() => DEFAULT_SERVER_SETTINGS),
        );
        const overrides = createOverrideRateTable(settings.usagePriceOverrides);
        const aliases = resolveModelAliases(settings.usageModelAliases);

        let anyDirty = false;

        // Pre-warm active-cycle capacity observations for persisted peer anchors on first boot
        // so cross-account rescue is independent of which Antigravity instance probes first.
        if (!coordinator.peersBootstrapped) {
          coordinator.peersBootstrapped = true;
          const allowedPeerIds = new Set<ProviderInstanceId>();
          for (const [id, cfg] of Object.entries(settings.providerInstances)) {
            if (cfg.driver === "antigravity" && resolveProviderInstanceEnabled(cfg)) {
              allowedPeerIds.add(ProviderInstanceId.make(id));
            }
          }
          if (!Object.hasOwn(settings.providerInstances, "antigravity")) {
            allowedPeerIds.add(ProviderInstanceId.make("antigravity"));
          }

          const peerEntriesByInstance = new Map<ProviderInstanceId, PersistedWindowCalibration[]>();
          for (const entry of coordinator.entries.values()) {
            if (
              entry.instanceId === instanceId ||
              !allowedPeerIds.has(entry.instanceId) ||
              entry.activeCycle !== undefined ||
              entry.anchor === undefined
            ) {
              continue;
            }
            const used = 1 - entry.anchor.remainingFraction;
            if (used < MIN_ACTIVE_CYCLE_USED_FRACTION) continue;
            const list = peerEntriesByInstance.get(entry.instanceId);
            if (list) list.push(entry);
            else peerEntriesByInstance.set(entry.instanceId, [entry]);
          }

          for (const [peerId, peerEntries] of peerEntriesByInstance) {
            let peerEarliestMs = checkedAtMs;
            for (const entry of peerEntries) {
              const anchor = entry.anchor!;
              const dur = windowDurationMsForId(entry.windowId);
              const start =
                anchor.resetsAtMs !== null ? anchor.resetsAtMs - dur : anchor.timestampMs - dur;
              if (start < peerEarliestMs) peerEarliestMs = start;
            }
            const peerRecords = yield* scanInstanceUsageRecords({
              coordinator,
              profileDirectory: profileDirForInstanceId(path, stateDir, peerId),
              earliestNeededMs: peerEarliestMs,
            });
            if (peerRecords.length === 0) continue;
            for (const entry of peerEntries) {
              const anchor = entry.anchor!;
              const dur = windowDurationMsForId(entry.windowId);
              const start =
                anchor.resetsAtMs !== null ? anchor.resetsAtMs - dur : anchor.timestampMs - dur;
              const billed = roundUsd(
                priceInstanceRecords({
                  records: peerRecords,
                  windowId: entry.windowId,
                  sinceMs: start,
                  sinceInclusive: true,
                  untilInclusiveMs: anchor.timestampMs,
                  rates: coordinator.rates,
                  overrides,
                  aliases,
                }).costUsd,
              );
              const used = Math.max(0, 1 - anchor.remainingFraction);
              if (billed > 0 && used >= MIN_ACTIVE_CYCLE_USED_FRACTION) {
                const implied = billed / used;
                if (Number.isFinite(implied) && implied > 0 && implied <= MAX_PLAUSIBLE_FULL_USD) {
                  coordinator.entries.set(calibrationEntryKey(peerId, entry.windowId), {
                    ...entry,
                    activeCycle: {
                      resetsAtMs: anchor.resetsAtMs,
                      usedFraction: roundUsd(used),
                      costUsd: billed,
                      impliedFullUsd: roundUsd(implied),
                    },
                  });
                  anyDirty = true;
                }
              }
            }
          }
        }

        let earliestNeededMs = checkedAtMs;
        for (const window of limits.windows) {
          const entry = coordinator.entries.get(calibrationEntryKey(instanceId, window.id));
          if (entry?.anchor && entry.anchor.timestampMs < earliestNeededMs) {
            earliestNeededMs = entry.anchor.timestampMs;
          }
          if (window.windowDurationMins !== undefined) {
            const durationMs = window.windowDurationMins * 60_000;
            const resetsAtMs = parseIsoMs(window.resetsAt);
            const cycleStart =
              resetsAtMs !== null ? resetsAtMs - durationMs : checkedAtMs - durationMs;
            if (cycleStart < earliestNeededMs) earliestNeededMs = cycleStart;
          }
        }

        const instanceRecords = yield* scanInstanceUsageRecords({
          coordinator,
          profileDirectory,
          earliestNeededMs,
        });

        const preliminaryWindows: ServerProviderUsageWindow[] = [];
        const dropByWindowId = new Map<string, number>();
        for (const window of limits.windows) {
          const key = calibrationEntryKey(instanceId, window.id);
          const observed = observeWindowQuotaProbe({
            previous: coordinator.entries.get(key),
            instanceId,
            window,
            checkedAtMs,
            queryIntervalCost: (sinceExclusiveMs, untilInclusiveMs) =>
              priceInstanceRecords({
                records: instanceRecords,
                windowId: window.id,
                sinceMs: sinceExclusiveMs,
                sinceInclusive: false,
                untilInclusiveMs,
                rates: coordinator.rates,
                overrides,
                aliases,
              }),
            queryActiveWindowCost: (windowStartMs, untilInclusiveMs) =>
              priceInstanceRecords({
                records: instanceRecords,
                windowId: window.id,
                sinceMs: windowStartMs,
                sinceInclusive: true,
                untilInclusiveMs,
                rates: coordinator.rates,
                overrides,
                aliases,
              }).costUsd,
          });
          coordinator.entries.set(key, observed.next);
          if (observed.dirty) anyDirty = true;
          if (observed.sameCycleDropFraction > 0) {
            dropByWindowId.set(window.id, observed.sameCycleDropFraction);
          }
          preliminaryWindows.push(observed.window);
        }

        const contextual = resolveContextualWindowEstimates({
          entries: coordinator.entries,
          instanceId,
          windows: preliminaryWindows,
          dropByWindowId,
        });
        if (contextual.ratioDirty) anyDirty = true;

        if (anyDirty) {
          yield* fileSystem.makeDirectory(storeDir, { recursive: true }).pipe(
            Effect.andThen(
              writeFileStringAtomically({
                filePath: storePath,
                contents: encodeQuotaCapacityDocument(coordinator.entries),
              }),
            ),
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, path),
            Effect.ignoreCause,
          );
        }

        return {
          ...limits,
          windows: [...contextual.windows],
        } satisfies ServerProviderUsageLimits;
      }),
    );
  },
);
