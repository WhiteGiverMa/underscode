import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderInstanceId,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  calibrationEntryKey,
  decodeQuotaCapacityDocument,
  encodeQuotaCapacityDocument,
  enrichAntigravityUsageLimits,
  matchesQuotaWindowModelFamily,
  observeWindowQuotaProbe,
  quantileP85,
  QUOTA_CAPACITY_FILE_NAME,
  QUOTA_CAPACITY_RELATIVE_DIR,
  resolveContextualWindowEstimates,
  type PersistedWindowCalibration,
} from "./QuotaCapacityEstimator.ts";

const INSTANCE_A = ProviderInstanceId.make("agy-izumi");
const INSTANCE_B = ProviderInstanceId.make("agy-taki");
const INSTANCE_C = ProviderInstanceId.make("agy-sakiko");

function makeWindow(overrides: Partial<ServerProviderUsageWindow> = {}): ServerProviderUsageWindow {
  const remainingFraction = overrides.remainingFraction ?? 0.9;
  return {
    id: "gemini-weekly",
    kind: "weekly",
    label: "Weekly",
    usedPercent: (1 - remainingFraction) * 100,
    remainingFraction,
    resetsAt: "2026-12-25T00:00:00.000Z",
    windowDurationMins: 7 * 24 * 60,
    ...overrides,
  };
}

describe("QuotaCapacityEstimator", () => {
  it("computes linear-interpolated P85 to resist downward bias from external quota spend", () => {
    const samples = [25, 110, 112, 114, 115];
    const p85 = quantileP85(samples);
    expect(p85).toBeDefined();
    expect(p85!).toBeGreaterThan(113);
    expect(p85!).toBeLessThanOrEqual(115);
  });

  it("isolates Gemini vs Claude/GPT model families", () => {
    expect(matchesQuotaWindowModelFamily("gemini-5h", "gemini-2.5-pro")).toBe(true);
    expect(matchesQuotaWindowModelFamily("gemini-weekly", "claude-sonnet-4-5")).toBe(false);
    expect(matchesQuotaWindowModelFamily("3p-5h", "claude-opus-4-6")).toBe(true);
    expect(matchesQuotaWindowModelFamily("3p-weekly", "gpt-5")).toBe(true);
    expect(matchesQuotaWindowModelFamily("3p-weekly", "gemini-2.5-flash")).toBe(false);
    expect(matchesQuotaWindowModelFamily("gemini-5h", "antigravity-unknown")).toBe(false);
  });

  it("calibrates immediately on cold start from active-cycle billed spend and double-precision remainingFraction", () => {
    const t0 = Date.parse("2026-12-18T10:00:00.000Z");
    const cold = observeWindowQuotaProbe({
      previous: undefined,
      instanceId: INSTANCE_B,
      window: makeWindow({
        id: "3p-5h",
        kind: "session",
        remainingFraction: 0.9982305169,
        windowDurationMins: 300,
      }),
      checkedAtMs: t0,
      queryIntervalCost: () => ({ costUsd: 0, matchingRecords: 0, pricedRecords: 0 }),
      queryActiveWindowCost: () => 0.037982,
    });

    expect(cold.window.estimatedFullUsd).toBeCloseTo(21.465, 2);
    expect(cold.window.estimatedRemainingUsd).toBeCloseTo(21.427, 2);
    expect(cold.next.activeCycle?.impliedFullUsd).toBeCloseTo(21.465, 2);
  });

  it("records differential drops >=0.1% and archives completed activeCycle across resets so 100% windows stay calibrated", () => {
    const t0 = Date.parse("2026-12-18T10:00:00.000Z");
    const step0 = observeWindowQuotaProbe({
      previous: undefined,
      instanceId: INSTANCE_A,
      window: makeWindow({
        id: "gemini-5h",
        kind: "session",
        remainingFraction: 0.9,
        resetsAt: "2026-12-18T12:00:00.000Z",
        windowDurationMins: 300,
      }),
      checkedAtMs: t0,
      queryIntervalCost: () => ({ costUsd: 0, matchingRecords: 0, pricedRecords: 0 }),
      queryActiveWindowCost: () => 5.5,
    });
    expect(step0.window.estimatedFullUsd).toBeCloseTo(55, 2);

    // Sub-0.1% jitter (0.04%): holds anchor without recording differential sample.
    const step1 = observeWindowQuotaProbe({
      previous: step0.next,
      instanceId: INSTANCE_A,
      window: makeWindow({
        id: "gemini-5h",
        kind: "session",
        remainingFraction: 0.8996,
        resetsAt: "2026-12-18T12:00:00.000Z",
        windowDurationMins: 300,
      }),
      checkedAtMs: t0 + 5 * 60_000,
      queryIntervalCost: () => ({ costUsd: 0.02, matchingRecords: 1, pricedRecords: 1 }),
      queryActiveWindowCost: () => 5.52,
    });
    expect(step1.next.samples).toHaveLength(0);
    expect(step1.next.anchor?.remainingFraction).toBe(0.9);

    // Reset advances to a fresh 100% cycle: completed activeCycle is archived into samples so 100% still estimates ~$55.
    const afterReset = observeWindowQuotaProbe({
      previous: step1.next,
      instanceId: INSTANCE_A,
      window: makeWindow({
        id: "gemini-5h",
        kind: "session",
        remainingFraction: 1,
        resetsAt: "2026-12-18T17:00:00.000Z",
        windowDurationMins: 300,
      }),
      checkedAtMs: t0 + 150 * 60_000,
      queryIntervalCost: () => ({ costUsd: 0, matchingRecords: 0, pricedRecords: 0 }),
      queryActiveWindowCost: () => 0,
    });
    expect(afterReset.next.samples).toHaveLength(1);
    expect(afterReset.window.estimatedFullUsd).toBeCloseTo(55, 0);
    expect(afterReset.window.estimatedRemainingUsd).toBeCloseTo(55, 0);
  });

  it("derives untouched 5h capacity from same-account weekly tier without inflating Pro to Ultra, and rescues external-drained 3P buckets from clean peer", () => {
    const entries = new Map<string, PersistedWindowCalibration>();

    // Ultra peer (INSTANCE_B): Gemini 5h=$178, Gemini weekly=$267, 3p-5h=$21.47, 3p-weekly=$42.93
    entries.set(calibrationEntryKey(INSTANCE_B, "gemini-5h"), {
      instanceId: INSTANCE_B,
      windowId: "gemini-5h",
      samples: [],
      activeCycle: {
        resetsAtMs: 1_800_000_000_000,
        usedFraction: 0.042,
        costUsd: 7.48,
        impliedFullUsd: 178,
      },
    });
    entries.set(calibrationEntryKey(INSTANCE_B, "gemini-weekly"), {
      instanceId: INSTANCE_B,
      windowId: "gemini-weekly",
      samples: [],
      activeCycle: {
        resetsAtMs: 1_800_500_000_000,
        usedFraction: 0.144,
        costUsd: 38.45,
        impliedFullUsd: 267,
      },
    });
    entries.set(calibrationEntryKey(INSTANCE_B, "3p-5h"), {
      instanceId: INSTANCE_B,
      windowId: "3p-5h",
      samples: [],
      activeCycle: {
        resetsAtMs: 1_800_000_000_000,
        usedFraction: 0.00177,
        costUsd: 0.038,
        impliedFullUsd: 21.47,
      },
    });
    entries.set(calibrationEntryKey(INSTANCE_B, "3p-weekly"), {
      instanceId: INSTANCE_B,
      windowId: "3p-weekly",
      samples: [],
      activeCycle: {
        resetsAtMs: 1_800_500_000_000,
        usedFraction: 0.000885,
        costUsd: 0.038,
        impliedFullUsd: 42.93,
      },
    });

    // Pro account (INSTANCE_C): Gemini weekly=$110 ($40.4 local spend), Gemini 5h untouched/$0 local, 3p-5h untouched, 3p-weekly externally drained ($1.01 local / 21.57% drop = $4.69)
    entries.set(calibrationEntryKey(INSTANCE_C, "gemini-5h"), {
      instanceId: INSTANCE_C,
      windowId: "gemini-5h",
      samples: [],
    });
    entries.set(calibrationEntryKey(INSTANCE_C, "gemini-weekly"), {
      instanceId: INSTANCE_C,
      windowId: "gemini-weekly",
      samples: [],
      activeCycle: {
        resetsAtMs: 1_800_500_000_000,
        usedFraction: 0.3677,
        costUsd: 40.42,
        impliedFullUsd: 110,
      },
    });
    entries.set(calibrationEntryKey(INSTANCE_C, "3p-5h"), {
      instanceId: INSTANCE_C,
      windowId: "3p-5h",
      samples: [],
    });
    entries.set(calibrationEntryKey(INSTANCE_C, "3p-weekly"), {
      instanceId: INSTANCE_C,
      windowId: "3p-weekly",
      samples: [],
      activeCycle: {
        resetsAtMs: 1_800_500_000_000,
        usedFraction: 0.2157,
        costUsd: 1.01,
        impliedFullUsd: 4.69,
      },
    });

    const resolved = resolveContextualWindowEstimates({
      entries,
      instanceId: INSTANCE_C,
      windows: [
        makeWindow({
          id: "gemini-5h",
          kind: "session",
          remainingFraction: 0.97,
          windowDurationMins: 300,
        }),
        makeWindow({
          id: "gemini-weekly",
          kind: "weekly",
          remainingFraction: 0.6323,
          windowDurationMins: 10080,
        }),
        makeWindow({ id: "3p-5h", kind: "session", remainingFraction: 1, windowDurationMins: 300 }),
        makeWindow({
          id: "3p-weekly",
          kind: "weekly",
          remainingFraction: 0.7843,
          windowDurationMins: 10080,
        }),
      ],
    });

    const byId = new Map(resolved.windows.map((w) => [w.id, w]));
    // Pro Gemini weekly keeps its own $110 (never inflated to Ultra's $267), and Pro Gemini 5h derives $55 from its own Pro weekly!
    expect(byId.get("gemini-weekly")?.estimatedFullUsd).toBeCloseTo(110, 1);
    expect(byId.get("gemini-5h")?.estimatedFullUsd).toBeCloseTo(55, 1);
    // Untouched 3p-5h and externally-drained 3p-weekly rescue cleanly to ~$21.47 and ~$42.93.
    expect(byId.get("3p-5h")?.estimatedFullUsd).toBeCloseTo(21.47, 1);
    expect(byId.get("3p-weekly")?.estimatedFullUsd).toBeCloseTo(42.93, 1);
  });

  it.layer(NodeServices.layer)((it) => {
    it.effect(
      "persists quota-capacity-v1.json keyed strictly by instanceId and windowId with zero sensitive fields",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-quota-cap-" });
          const profileDirectory = path.join(stateDir, "providers", "antigravity", "hash");
          const conversations = path.join(profileDirectory, "antigravity-acp", "conversations");
          yield* fs.makeDirectory(conversations, { recursive: true });

          const baseLimits: ServerProviderUsageLimits = {
            checkedAt: "2026-12-18T10:00:00.000Z",
            windows: [
              {
                id: "gemini-5h",
                kind: "session",
                label: "Session",
                usedPercent: 10,
                remainingFraction: 0.9,
                resetsAt: "2026-12-18T14:00:00.000Z",
                windowDurationMins: 300,
              },
            ],
          };

          yield* enrichAntigravityUsageLimits({
            stateDir,
            instanceId: INSTANCE_A,
            profileDirectory,
            readSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
            limits: baseLimits,
          });

          const persistedPath = path.join(
            stateDir,
            QUOTA_CAPACITY_RELATIVE_DIR,
            QUOTA_CAPACITY_FILE_NAME,
          );
          const raw = yield* fs.readFileString(persistedPath);
          expect(raw).toContain("agy-izumi");
          expect(raw).not.toContain("@");
          expect(raw).not.toContain("oauth");
          expect(raw).not.toContain("token");

          const roundTripped = decodeQuotaCapacityDocument(
            encodeQuotaCapacityDocument(decodeQuotaCapacityDocument(raw)),
          );
          expect(roundTripped.size).toBe(1);
        }).pipe(Effect.scoped),
    );
  });
});
