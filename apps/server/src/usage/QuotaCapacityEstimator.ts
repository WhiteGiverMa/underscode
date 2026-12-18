import {
  DEFAULT_SERVER_SETTINGS,
  ProviderInstanceId,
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
export const QUOTA_CAPACITY_VERSION = 1 as const;

/** Minimum double-precision remaining_fraction drop (0.5%) required to record a sample. */
export const MIN_QUOTA_DELTA_FRACTION = 0.005;
/** Minimum samples or cumulative observed fraction drop (2%) required before publishing an estimate. */
export const MIN_CALIBRATED_SAMPLE_COUNT = 2;
export const MIN_CALIBRATED_CUMULATIVE_FRACTION = 0.02;
export const MAX_SAMPLES_PER_WINDOW = 24;

const RESET_CLOCK_JITTER_MS = 2 * 60_000;
const REBOUND_TOLERANCE_FRACTION = 0.002;
const MAX_PLAUSIBLE_FULL_USD = 100_000;

export interface QuotaCapacitySample {
  readonly timestampMs: number;
  readonly deltaFraction: number;
  readonly deltaCostUsd: number;
  readonly impliedFullUsd: number;
}

export interface QuotaProbeAnchor {
  readonly timestampMs: number;
  readonly remainingFraction: number;
  readonly resetsAtMs: number | null;
}

export interface PersistedWindowCalibration {
  readonly instanceId: ProviderInstanceId;
  readonly windowId: string;
  readonly anchor?: QuotaProbeAnchor | undefined;
  readonly samples: readonly QuotaCapacitySample[];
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

const PersistedWindowCalibrationSchema = Schema.Struct({
  instanceId: ProviderInstanceId,
  windowId: Schema.String,
  anchor: Schema.optional(QuotaProbeAnchorSchema),
  samples: Schema.Array(QuotaCapacitySampleSchema),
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

export function isQuotaCalibrationReady(samples: readonly QuotaCapacitySample[]): boolean {
  if (samples.length === 0) return false;
  if (samples.length >= MIN_CALIBRATED_SAMPLE_COUNT) return true;
  const cumulativeFraction = samples.reduce((sum, sample) => sum + sample.deltaFraction, 0);
  return cumulativeFraction >= MIN_CALIBRATED_CUMULATIVE_FRACTION;
}

export function estimateWindowCapacity(
  samples: readonly QuotaCapacitySample[],
  remainingFraction: number,
): { readonly estimatedFullUsd: number; readonly estimatedRemainingUsd: number } | undefined {
  if (!isQuotaCalibrationReady(samples)) return undefined;
  const fullUsd = quantileP85(samples.map((sample) => sample.impliedFullUsd));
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

export interface IntervalCostReading {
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
      anchor = currentAnchor;
      dirty = true;
    } else {
      const deltaFraction = anchor.remainingFraction - remainingFraction;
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

  const estimate = estimateWindowCapacity(samples, remainingFraction);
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
    ...(samples.length > 0 ? { calibrationSampleCount: samples.length } : {}),
  };

  return {
    next: {
      instanceId,
      windowId: window.id,
      anchor,
      samples,
    },
    window: enrichedWindow,
    dirty,
  };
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
    result.set(calibrationEntryKey(entry.instanceId, entry.windowId), {
      instanceId: entry.instanceId,
      windowId: entry.windowId,
      ...(entry.anchor === undefined ? {} : { anchor: entry.anchor }),
      samples: cleanSamples,
    });
  }
  return result;
}

interface StateDirCoordinator {
  loaded: boolean;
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
        lookupRate(input.rates, aliased) === null ? antigravityRateModel(aliased) : undefined;
      const { rateModel: _prev, ...rest } = raw;
      record =
        rateModel === undefined
          ? { ...rest, model: aliased }
          : { ...rest, model: aliased, rateModel };
    }
    const priced = priceUsage(input.rates, record, input.overrides);
    if (priced.costSource !== "unpriced") {
      pricedRecords += 1;
      costUsd += priced.costUsd;
    }
  }
  return { costUsd, matchingRecords, pricedRecords };
}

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

        const acpRoot = path.join(profileDirectory, "antigravity-acp");
        const conversationsDir = path.join(acpRoot, "conversations");
        const scanDir = (yield* fileSystem
          .exists(conversationsDir)
          .pipe(Effect.orElseSucceed(() => false)))
          ? conversationsDir
          : acpRoot;
        const canonicalScanDir = yield* fileSystem
          .realPath(scanDir)
          .pipe(Effect.orElseSucceed(() => scanDir));
        let profileCache = coordinator.profileCaches.get(canonicalScanDir);
        if (profileCache === undefined) {
          profileCache = makeAntigravityUsageCache();
          coordinator.profileCaches.set(canonicalScanDir, profileCache);
        }

        const usageScan = yield* readAntigravityUsage(
          canonicalScanDir,
          Math.max(0, earliestNeededMs - 60_000),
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

        let anyDirty = false;
        const enrichedWindows: ServerProviderUsageWindow[] = [];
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
          enrichedWindows.push(observed.window);
        }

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
          windows: enrichedWindows,
        } satisfies ServerProviderUsageLimits;
      }),
    );
  },
);
