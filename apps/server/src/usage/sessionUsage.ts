import type { ProviderInstanceId, UsageSessionSummary } from "@t3tools/contracts";
import type * as DateTime from "effect/DateTime";

import type { AggregateResult } from "./usageAggregation.ts";

export interface UsageSessionTarget {
  readonly provider: "codex" | "pi" | "antigravity" | "opencode" | "claude";
  readonly nativeId: string;
  readonly createdAt: DateTime.Utc;
  readonly details?: boolean;
  readonly requests?: boolean;
  readonly instanceId?: ProviderInstanceId;
}

export function resolveSessionUsageProvider(
  driver: string,
): UsageSessionTarget["provider"] | undefined {
  switch (driver) {
    case "codex":
    case "pi":
    case "antigravity":
    case "opencode":
      return driver;
    case "claudeAgent":
      return "claude";
    default:
      return undefined;
  }
}

export function summarizeSessionUsage(
  { buckets, cacheReadComplete, sessionRequests }: AggregateResult,
  incompleteHistory: boolean,
  details = false,
  includeRequests = false,
): UsageSessionSummary {
  if (buckets.length === 0) return null;
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedInputTokens = 0;
  let cost = 0;
  let hasPrice = false;
  let partialCost = incompleteHistory;
  const models = new Map<
    string,
    {
      cost: number;
      priced: boolean;
      partial: boolean;
      categories: { input: number; cacheRead: number; cacheWrite: number; output: number };
    }
  >();
  for (const { totals, records, unpricedRecords, costUsd, model, categoryCostUsd } of buckets) {
    inputTokens +=
      totals.uncachedInputTokens + totals.cachedInputTokens + totals.cacheCreationTokens;
    outputTokens += totals.outputTokens;
    cachedInputTokens += totals.cachedInputTokens;
    cost += costUsd;
    hasPrice ||= records > unpricedRecords;
    partialCost ||= unpricedRecords > 0;
    if (details) {
      const row = models.get(model) ?? {
        cost: 0,
        priced: false,
        partial: false,
        categories: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
      };
      row.cost += costUsd;
      row.priced ||= records > unpricedRecords;
      row.partial ||= unpricedRecords > 0 || incompleteHistory;
      if (categoryCostUsd) {
        for (const key of ["input", "cacheRead", "cacheWrite", "output"] as const)
          row.categories[key] += categoryCostUsd[key];
      }
      models.set(model, row);
    }
  }
  return {
    inputTokens,
    outputTokens,
    cacheHitRate: cacheReadComplete && inputTokens > 0 ? cachedInputTokens / inputTokens : null,
    ...(!cacheReadComplete && cachedInputTokens > 0 && inputTokens > 0
      ? { cacheHitRateLowerBound: cachedInputTokens / inputTokens }
      : {}),
    costUsd: hasPrice ? cost : null,
    partialCost,
    ...(details
      ? {
          models: Array.from(models, ([model, row]) => ({
            model,
            costUsd: row.priced ? row.cost : null,
            partial: row.partial,
            categories: row.categories,
          })).sort(
            (a, b) => (b.costUsd ?? -1) - (a.costUsd ?? -1) || a.model.localeCompare(b.model),
          ),
        }
      : {}),
    ...((details || includeRequests) && sessionRequests && sessionRequests.length > 0
      ? { requests: [...sessionRequests] }
      : {}),
  };
}
