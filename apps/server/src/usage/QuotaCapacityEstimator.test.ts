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
  decodeQuotaCapacityDocument,
  encodeQuotaCapacityDocument,
  enrichAntigravityUsageLimits,
  matchesQuotaWindowModelFamily,
  observeWindowQuotaProbe,
  quantileP85,
  QUOTA_CAPACITY_FILE_NAME,
  QUOTA_CAPACITY_RELATIVE_DIR,
  type PersistedWindowCalibration,
} from "./QuotaCapacityEstimator.ts";

const INSTANCE_A = ProviderInstanceId.make("agy-izumi");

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
    // One polluted interval ($25 implied because half of the drop happened outside T3)
    // alongside clean in-app intervals (~$112-$115).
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

  it("accumulates sub-0.5% jitter until >=0.5% drop and withholds estimate until calibration threshold", () => {
    const t0 = Date.parse("2026-12-18T10:00:00.000Z");
    const step0 = observeWindowQuotaProbe({
      previous: undefined,
      instanceId: INSTANCE_A,
      window: makeWindow({ remainingFraction: 0.9 }),
      checkedAtMs: t0,
      queryIntervalCost: () => ({ costUsd: 0, matchingRecords: 0, pricedRecords: 0 }),
      queryActiveWindowCost: () => 0,
    });
    expect(step0.window.estimatedFullUsd).toBeUndefined();

    // 0.3% drop (< 0.5% floor): anchor is held, no sample recorded yet.
    const step1 = observeWindowQuotaProbe({
      previous: step0.next,
      instanceId: INSTANCE_A,
      window: makeWindow({ remainingFraction: 0.897 }),
      checkedAtMs: t0 + 5 * 60_000,
      queryIntervalCost: () => ({ costUsd: 0.33, matchingRecords: 1, pricedRecords: 1 }),
      queryActiveWindowCost: () => 0.33,
    });
    expect(step1.next.samples).toHaveLength(0);
    expect(step1.next.anchor?.remainingFraction).toBe(0.9);
    expect(step1.window.estimatedFullUsd).toBeUndefined();

    // Cumulative drop from t0 reaches 1.2% (>= 0.5%), still below 2% single-sample threshold.
    const step2 = observeWindowQuotaProbe({
      previous: step1.next,
      instanceId: INSTANCE_A,
      window: makeWindow({ remainingFraction: 0.888 }),
      checkedAtMs: t0 + 10 * 60_000,
      queryIntervalCost: () => ({ costUsd: 1.344, matchingRecords: 3, pricedRecords: 3 }),
      queryActiveWindowCost: () => 1.344,
    });
    expect(step2.next.samples).toHaveLength(1);
    expect(step2.next.samples[0]?.impliedFullUsd).toBeCloseTo(112, 3);
    expect(step2.window.estimatedFullUsd).toBeUndefined();

    // Second clean drop (1.0% with $1.14 spend -> $114 implied): 2 samples >= threshold!
    const step3 = observeWindowQuotaProbe({
      previous: step2.next,
      instanceId: INSTANCE_A,
      window: makeWindow({ remainingFraction: 0.878 }),
      checkedAtMs: t0 + 20 * 60_000,
      queryIntervalCost: () => ({ costUsd: 1.14, matchingRecords: 2, pricedRecords: 2 }),
      queryActiveWindowCost: () => 2.484,
    });
    expect(step3.next.samples).toHaveLength(2);
    expect(step3.window.estimatedFullUsd).toBeCloseTo(113.7, 2);
    expect(step3.window.estimatedRemainingUsd).toBeCloseTo(113.7 * 0.878, 2);
    expect(step3.window.calibrationSampleCount).toBe(2);
  });

  it("resets anchor without recording bogus samples when resetsAt advances to a new cycle", () => {
    const t0 = Date.parse("2026-12-18T10:00:00.000Z");
    const initial: PersistedWindowCalibration = {
      instanceId: INSTANCE_A,
      windowId: "gemini-5h",
      anchor: {
        timestampMs: t0,
        remainingFraction: 0.25,
        resetsAtMs: Date.parse("2026-12-18T11:00:00.000Z"),
      },
      samples: [],
    };
    const afterReset = observeWindowQuotaProbe({
      previous: initial,
      instanceId: INSTANCE_A,
      window: makeWindow({
        id: "gemini-5h",
        kind: "session",
        remainingFraction: 0.92,
        resetsAt: "2026-12-18T16:00:00.000Z",
        windowDurationMins: 300,
      }),
      checkedAtMs: t0 + 90 * 60_000,
      queryIntervalCost: () => ({ costUsd: 5, matchingRecords: 4, pricedRecords: 4 }),
      queryActiveWindowCost: () => 1.6,
    });
    expect(afterReset.next.samples).toHaveLength(0);
    expect(afterReset.next.anchor?.remainingFraction).toBe(0.92);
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

          // Seed pricing rate table cache so local usage records can be priced offline.
          yield* fs.writeFileString(
            path.join(stateDir, "usage-model-rates.json"),
            JSON.stringify({
              fetchedAtMs: 1_760_000_000_000,
              document: {
                "gemini-2.5-pro": {
                  input_cost_per_token: 0.000002,
                  output_cost_per_token: 0.00001,
                },
              },
            }),
          );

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
