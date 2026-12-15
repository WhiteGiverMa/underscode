import { RunId, type UsageSessionRequest } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { TimelineEntry } from "../../session-logic";
import {
  makeMessagesTimelineRowsInput,
  makeTimelineMessageEntry,
  makeTimelineWorkEntry,
  makeUsageSessionRequest,
} from "../../test-fixtures";
import { deriveMessagesTimelineRows } from "./MessagesTimeline.logic";
import type { TimelineRequestTurnGroupRowData } from "./TimelineRequestHop.logic";
import {
  aggregateTurnGroupUsageMetrics,
  buildNormalizedUsageMetrics,
  filterLlmSessionRequests,
  formatCompactUsageCost,
  usageCostPrefix,
} from "./timelineUsageLedger";
import { resolveTimelineDetailPolicy } from "./transcriptPolicy";

function makeReq(
  timestampIso: string,
  overrides: Partial<{
    model: string;
    outputTokens: number;
    costUsd: number | null;
    partialCost: boolean;
  }> = {},
): UsageSessionRequest {
  return makeUsageSessionRequest({
    timestampMs: Date.parse(timestampIso),
    model: overrides.model ?? "claude-opus-4-6",
    totals: {
      uncachedInputTokens: 1_000,
      cachedInputTokens: 4_000,
      cacheCreationTokens: 0,
      outputTokens: overrides.outputTokens ?? 150,
      reasoningTokens: 25,
    },
    cacheReadReported: true,
    costUsd: overrides.costUsd === undefined ? 0.025 : overrides.costUsd,
    partialCost: overrides.partialCost ?? false,
  });
}

describe("timelineUsageLedger", () => {
  it("filters internal Tools/summaries records, propagates partialCost (>= $), and reports null exactRequestCount for guest hops", () => {
    const filtered = filterLlmSessionRequests([
      makeReq("2026-04-01T10:00:01.000Z"),
      makeReq("2026-04-01T10:00:02.000Z", { model: "Tools/summaries", costUsd: 0.99 }),
    ]);
    expect(filtered.map((r) => r.model)).toEqual(["claude-opus-4-6"]);
    expect(filterLlmSessionRequests(null)).toEqual([]);

    const { metrics } = buildNormalizedUsageMetrics({
      requests: [
        makeReq("2026-04-01T10:00:01.000Z", { costUsd: null, outputTokens: 120 }),
        makeReq("2026-04-01T10:00:03.000Z", { costUsd: 0.04, outputTokens: 180 }),
      ],
    });
    expect(metrics.exactRequestCount).toBe(2);
    expect(metrics.outputTokens).toBe(300);
    expect(metrics.partialCost).toBe(true);
    expect(usageCostPrefix(true)).toBe("≥ $");
    expect(formatCompactUsageCost(metrics.costUsd!, metrics.partialCost)).toBe("≥ $0.040");

    const guestAgg = aggregateTurnGroupUsageMetrics([
      { historyEndOrdinal: 2, inferenceDurationSec: 3.1, stepCount: 2, usage: null },
      { historyEndOrdinal: 4, inferenceDurationSec: 1.4, stepCount: 1, usage: null },
    ]);
    expect(guestAgg.exactRequestCount).toBeNull();
    expect(guestAgg.requestCount).toBe(0);
    expect(guestAgg.stepCount).toBe(3);
    expect(guestAgg.totalDurationSec).toBeCloseTo(4.5, 5);
  });

  it("maintains Flat/Capsule/Guest ledger parity and matches unsorted multi-turn sessionRequests accurately", () => {
    const run1 = RunId.make("run-ledger-1");
    const run2 = RunId.make("run-ledger-2");
    const entries: TimelineEntry[] = [
      makeTimelineMessageEntry({
        id: "u1",
        role: "user",
        text: "Audit ledger",
        createdAt: "2026-04-01T10:00:00.000Z",
      }),
      makeTimelineWorkEntry({
        id: "w-shell",
        createdAt: "2026-04-01T10:00:01.000Z",
        label: "Run typecheck",
        tone: "tool",
        entry: {
          runId: run1,
          command: "vp run typecheck",
          itemType: "command_execution",
          toolLifecycleStatus: "completed",
        },
      }),
      makeTimelineWorkEntry({
        id: "w-edit",
        createdAt: "2026-04-01T10:00:03.000Z",
        label: "Edited ledger.ts",
        tone: "tool",
        entry: {
          runId: run1,
          changedFiles: ["apps/web/src/ledger.ts"],
          itemType: "file_change",
          toolLifecycleStatus: "completed",
        },
      }),
      makeTimelineMessageEntry({
        id: "a1",
        role: "assistant",
        text: "Ledger unified.",
        runId: run1,
        createdAt: "2026-04-01T10:00:05.000Z",
        updatedAt: "2026-04-01T10:00:06.000Z",
      }),
      makeTimelineMessageEntry({
        id: "u2",
        role: "user",
        text: "Follow-up",
        createdAt: "2026-04-01T10:00:20.000Z",
      }),
      makeTimelineMessageEntry({
        id: "a2",
        role: "assistant",
        text: "Second answer.",
        runId: run2,
        createdAt: "2026-04-01T10:00:24.000Z",
        updatedAt: "2026-04-01T10:00:25.000Z",
      }),
    ];

    const sessionRequests: UsageSessionRequest[] = [
      makeReq("2026-04-01T10:00:24.500Z", { outputTokens: 210, costUsd: 0.05 }),
      { ...makeReq("2026-04-01T10:00:02.000Z"), timestampMs: Number.NaN },
      makeReq("2026-04-01T10:00:02.000Z", {
        model: "Tools/summaries",
        costUsd: 0.5,
        outputTokens: 900,
      }),
      makeReq("2026-04-01T10:00:05.500Z", { costUsd: 0.032, outputTokens: 190 }),
      makeReq("2026-04-01T10:00:01.500Z", { costUsd: null, outputTokens: 110 }),
    ];

    const base = makeMessagesTimelineRowsInput(entries, { sessionRequests });
    const flatRows = deriveMessagesTimelineRows({
      ...base,
      detailPolicy: resolveTimelineDetailPolicy({
        timelineProcessMode: "grouped",
        timelineRequestCards: false,
      }),
    });
    const flat1 = flatRows.find((r) => r.kind === "message" && r.id === "a1");
    const flat2 = flatRows.find((r) => r.kind === "message" && r.id === "a2");
    expect(flat1?.kind === "message" ? flat1.flatTurnUsage?.requestCount : null).toBe(2);
    expect(flat1?.kind === "message" ? flat1.flatTurnUsage?.outputTokens : null).toBe(300);
    expect(flat1?.kind === "message" ? flat1.flatTurnUsage?.costUsd : null).toBeCloseTo(0.032, 6);
    expect(flat1?.kind === "message" ? flat1.flatTurnUsage?.partialCost : null).toBe(true);
    expect(flat2?.kind === "message" ? flat2.flatTurnUsage?.outputTokens : null).toBe(210);

    const capsuleRows = deriveMessagesTimelineRows({
      ...base,
      detailPolicy: resolveTimelineDetailPolicy({
        timelineProcessMode: "grouped",
        timelineRequestCards: true,
      }),
    });
    const group1 = capsuleRows.find(
      (r): r is TimelineRequestTurnGroupRowData => r.kind === "request-turn-group",
    );
    expect([
      group1?.exactRequestCount,
      group1?.totalOutputTokens,
      group1?.partialCost,
      group1?.totalCostUsd,
    ]).toEqual([2, 300, true, 0.032]);
    expect(capsuleRows.find((row) => row.id === "a1")).not.toHaveProperty("flatTurnUsage");
    expect(capsuleRows.find((row) => row.id === "a2")).toMatchObject({
      flatTurnUsage: { requestCount: 1, outputTokens: 210, costUsd: 0.05 },
    });

    const guestGroup = deriveMessagesTimelineRows({
      ...base,
      sessionRequests: null,
      detailPolicy: resolveTimelineDetailPolicy({
        timelineProcessMode: "grouped",
        timelineRequestCards: true,
      }),
    }).find((r): r is TimelineRequestTurnGroupRowData => r.kind === "request-turn-group");
    expect([
      guestGroup?.exactRequestCount,
      guestGroup?.requestCount,
      guestGroup?.stepCount,
    ]).toEqual([null, 0, 2]);
  });
});
