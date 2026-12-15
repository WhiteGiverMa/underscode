import { MessageId, RunId, TurnItemId, type UsageSessionRequest } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import type { TimelineEntry } from "../../session-logic";
import {
  entriesFromVisibleTurnItems,
  makeMessagesTimelineRowsInput,
  makeStreamingTimelineFixture,
  makeUsageSessionRequest,
  projectedTurnItemFactory,
} from "../../test-fixtures";
import {
  deriveCompactionCheckpoints,
  deriveInferredCompactionCheckpoints,
  injectInferredCompactionRows,
} from "./compactionCheckpoints";
import { deriveMessagesTimelineRows, type MessagesTimelineRow } from "./MessagesTimeline.logic";
import { resolveTimelineDetailPolicy } from "./transcriptPolicy";

const BASE_TIME = Date.parse("2026-12-11T10:00:00.000Z");
const isoAt = (seconds: number) => new Date(BASE_TIME + seconds * 1_000).toISOString();

function request(timestampMs: number, contextTokens: number): UsageSessionRequest {
  return makeUsageSessionRequest({
    timestampMs,
    model: "example-model",
    totals: { uncachedInputTokens: contextTokens, outputTokens: 100 },
  });
}

function nativeCompaction(
  id: string,
  seconds: number,
  beforeTokenCount: number,
  afterTokenCount: number,
): TimelineEntry {
  const createdAt = isoAt(seconds);
  return {
    id,
    kind: "work",
    createdAt,
    entry: {
      id,
      createdAt,
      label: "Context compacted",
      tone: "info",
      sourceActivityKind: "context-compaction",
      structuredPayload: {
        type: "compaction",
        status: "completed",
        beforeTokenCount,
        afterTokenCount,
      } as never,
    },
  };
}

function compactionRow(id: string, seconds: number): MessagesTimelineRow {
  return {
    kind: "context-compaction",
    id,
    createdAt: isoAt(seconds),
    label: id,
    tokenCounts: null,
    active: false,
  };
}

describe("deriveCompactionCheckpoints", () => {
  it("keeps a long native compaction at its original position and fills missing counts from the matching drop", () => {
    const { historyRunId, visibleTurnItems } = makeStreamingTimelineFixture();
    const item = projectedTurnItemFactory({ source: visibleTurnItems[0]!, runId: historyRunId });
    const entries = entriesFromVisibleTurnItems([
      item(1, {
        type: "compaction",
        id: TurnItemId.make("native"),
        startedAt: DateTime.makeUnsafe(isoAt(0)),
        completedAt: DateTime.makeUnsafe(isoAt(125.3)),
        updatedAt: DateTime.makeUnsafe(isoAt(125.3)),
      }),
      item(2, {
        type: "assistant_message",
        id: TurnItemId.make("after"),
        text: "Done",
        streaming: false,
        startedAt: DateTime.makeUnsafe(isoAt(126)),
        completedAt: DateTime.makeUnsafe(isoAt(132)),
        updatedAt: DateTime.makeUnsafe(isoAt(132)),
      }),
    ]);
    const requests = [request(BASE_TIME, 243_000), request(BASE_TIME + 129_700, 26_900)];
    const label = "Context compacted 243K → 26.9K tokens";
    expect(deriveCompactionCheckpoints(entries, requests)).toMatchObject([
      { id: "native", rowId: "native", timestampMs: BASE_TIME, inferred: false, label },
    ]);
    for (const timelineRequestCards of [false, true]) {
      const rows = deriveMessagesTimelineRows(
        makeMessagesTimelineRowsInput(entries, {
          sessionRequests: requests,
          detailPolicy: resolveTimelineDetailPolicy({ timelineRequestCards }),
        }),
      );
      expect(rows.filter((row) => row.kind === "context-compaction")).toMatchObject([
        { id: "native", label, tokenCounts: { before: "243K", after: "26.9K" } },
      ]);
    }
  });

  it("matches the full interval and both inclusive margins without overwriting native counts", () => {
    const { historyRunId, visibleTurnItems } = makeStreamingTimelineFixture();
    const item = projectedTurnItemFactory({ source: visibleTurnItems[0]!, runId: historyRunId });
    const entries = entriesFromVisibleTurnItems([
      item(1, {
        type: "compaction",
        id: TurnItemId.make("native"),
        startedAt: DateTime.makeUnsafe(isoAt(0)),
        completedAt: DateTime.makeUnsafe(isoAt(240)),
        beforeTokenCount: 222_000,
      }),
    ]);
    const at = (offsetMs: number) =>
      deriveCompactionCheckpoints(entries, [
        request(BASE_TIME - 120_000, 243_000),
        request(BASE_TIME + offsetMs, 26_900),
      ]);
    for (const offset of [-90_000, 120_000, 330_000]) {
      expect(at(offset)).toMatchObject([
        { id: "native", inferred: false, beforeTokenCount: 222_000, afterTokenCount: 26_900 },
      ]);
    }
    expect(at(-90_001)).toHaveLength(2);
    expect(at(330_001)).toHaveLength(2);
  });

  it("collects native and cliff-inferred checkpoints while enforcing cache-read coverage, ±90s dedupe, and floors", () => {
    const before = {
      ...request(BASE_TIME, 50_000),
      totals: {
        ...request(BASE_TIME, 50_000).totals,
        cachedInputTokens: 100_000,
        cacheCreationTokens: 50_000,
      },
    };
    const after = {
      ...request(BASE_TIME + 60_000, 20_000),
      totals: { ...request(BASE_TIME + 60_000, 20_000).totals, cachedInputTokens: 30_000 },
    };
    expect(deriveCompactionCheckpoints([], [before, after])).toEqual([
      expect.objectContaining({
        id: `inferred-compaction:${BASE_TIME + 60_000}`,
        beforeTokenCount: 200_000,
        afterTokenCount: 50_000,
        inferred: true,
      }),
    ]);
    expect(
      deriveCompactionCheckpoints(
        [nativeCompaction("native-1", 55, 222_000, 49_000)],
        [before, after],
      ).map((checkpoint) => [checkpoint.id, checkpoint.inferred, checkpoint.label]),
    ).toEqual([["native-1", false, "Context compacted 222K → 49K tokens"]]);

    const { cacheReadReported: _omitted, ...unreportedAfter } = request(BASE_TIME + 60_000, 10_000);
    expect(deriveCompactionCheckpoints([], [before, unreportedAfter])).toEqual([]);
    expect(
      deriveCompactionCheckpoints(
        [],
        [request(BASE_TIME, 200_000), request(BASE_TIME + 60_000, 150_000)],
      ),
    ).toEqual([]);
    expect(
      deriveCompactionCheckpoints(
        [],
        [request(BASE_TIME, 100_000), request(BASE_TIME + 60_000, 10_000)],
      ),
    ).toEqual([]);
    expect(
      deriveCompactionCheckpoints(
        [],
        [request(BASE_TIME, 200_000), request(BASE_TIME + 60_000, 0)],
      ),
    ).toEqual([]);
  });

  it("never inserts an inferred compaction separator between a work block and its paired viewed-images row", () => {
    const rows: MessagesTimelineRow[] = [
      {
        kind: "work-toggle",
        id: "work-toggle:step-1",
        groupId: "work-group:step-1",
        createdAt: isoAt(10),
        hiddenCount: 1,
        expanded: true,
        summary: "Ran 1 command",
        summaryKind: "command",
        hasFailure: false,
        continuesWorkLog: true,
        groupedEntries: [{ id: "step-1", createdAt: isoAt(10), label: "Run test", tone: "tool" }],
      },
      {
        kind: "viewed-images",
        id: "viewed-images:step-1",
        createdAt: isoAt(11),
        images: [],
        continuesWorkLog: true,
      },
      compactionRow("row-30", 30),
    ];
    const injected = injectInferredCompactionRows(
      rows,
      [],
      [request(BASE_TIME + 5_000, 320_000), request(BASE_TIME + 10_500, 90_000)],
    );
    expect(injected.map((row) => row.id)).toEqual([
      "work-toggle:step-1",
      "viewed-images:step-1",
      `inferred-compaction:${BASE_TIME + 10_500}`,
      "row-30",
    ]);
    const imagesRow = injected[1];
    expect(imagesRow && "continuesWorkLog" in imagesRow ? imagesRow.continuesWorkLog : null).toBe(
      false,
    );
  });

  it("places inferred separators before post-compaction hops or streaming replies that started before usage completion", () => {
    const runId = RunId.make("run-62");
    const postUsageDone = BASE_TIME + 30_000;
    const sessionRequests: UsageSessionRequest[] = [
      {
        ...request(BASE_TIME + 10_000, 4_000),
        totals: { ...request(BASE_TIME + 10_000, 4_000).totals, cachedInputTokens: 510_000 },
      },
      request(postUsageDone, 74_000),
    ];
    const userRow: MessagesTimelineRow = {
      kind: "message",
      id: "user",
      createdAt: isoAt(0),
      message: {
        id: MessageId.make("user"),
        role: "user",
        text: "Continue",
        runId,
        createdAt: isoAt(0),
        updatedAt: isoAt(0),
        streaming: false,
      },
      showAssistantMeta: false,
      showAssistantCopyButton: false,
      assistantCopyStreaming: false,
    };
    const preHop: Extract<MessagesTimelineRow, { kind: "request-hop" }> = {
      kind: "request-hop",
      id: "request-hop:pre",
      createdAt: isoAt(8),
      runId,
      blocks: [],
      thought: null,
      tools: [],
      replyPlacement: "canvas",
      disclosureEligible: true,
      running: false,
      startedAtMs: BASE_TIME + 5_000,
      inferenceDurationSec: 5,
      usage: null,
    };
    const postHop: Extract<MessagesTimelineRow, { kind: "request-hop" }> = {
      ...preHop,
      id: "request-hop:post",
      createdAt: isoAt(25),
      startedAtMs: BASE_TIME + 20_000,
      inferenceDurationSec: 10,
    };
    const streamReply: MessagesTimelineRow = {
      ...userRow,
      id: "reply-streamed",
      createdAt: isoAt(28),
      message: {
        id: MessageId.make("reply-streamed"),
        role: "assistant",
        text: "Done",
        runId,
        createdAt: isoAt(28),
        updatedAt: isoAt(31),
        streaming: false,
      },
    };
    const unfolded = injectInferredCompactionRows(
      [userRow, preHop, postHop, streamReply],
      [],
      sessionRequests,
    );
    expect(unfolded.map((row) => row.id)).toEqual([
      "user",
      "request-hop:pre",
      `inferred-compaction:${postUsageDone}`,
      "request-hop:post",
      "reply-streamed",
    ]);

    const foldedTurnGroup: Extract<MessagesTimelineRow, { kind: "request-turn-group" }> = {
      kind: "request-turn-group",
      id: "request-turn-group:run-62",
      createdAt: isoAt(0),
      runId,
      hops: [preHop, postHop],
      totalDurationSec: 30,
      requestCount: 2,
      stepCount: 0,
      totalOutputTokens: 0,
      totalCostUsd: null,
      partialCost: false,
      hasCacheMiss: false,
    };
    expect(
      injectInferredCompactionRows(
        [userRow, foldedTurnGroup, streamReply],
        [],
        sessionRequests,
      ).map((row) => row.id),
    ).toEqual([
      "user",
      "request-turn-group:run-62",
      `inferred-compaction:${postUsageDone}`,
      "reply-streamed",
    ]);
    expect(
      injectInferredCompactionRows([userRow, streamReply], [], sessionRequests).map(
        (row) => row.id,
      ),
    ).toEqual(["user", `inferred-compaction:${postUsageDone}`, "reply-streamed"]);

    const precomputed = deriveInferredCompactionCheckpoints([], sessionRequests);
    const precomputedUnfolded = injectInferredCompactionRows(
      [userRow, preHop, postHop, streamReply],
      [],
      sessionRequests,
      undefined,
      precomputed,
    );
    expect(precomputedUnfolded.map((row) => row.id)).toEqual(unfolded.map((row) => row.id));
  });

  it("handles unsorted sessionRequests and returns the original rows reference when no new checkpoint is inserted", () => {
    const unsorted = [request(BASE_TIME + 60_000, 90_000), request(BASE_TIME, 220_000)];
    const checkpoints = deriveCompactionCheckpoints([], unsorted);
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0]).toMatchObject({
      id: `inferred-compaction:${BASE_TIME + 60_000}`,
      beforeTokenCount: 220_000,
      afterTokenCount: 90_000,
      inferred: true,
    });
    const alreadyHasRow = [compactionRow(`inferred-compaction:${BASE_TIME + 60_000}`, 60)];
    expect(injectInferredCompactionRows(alreadyHasRow, [], unsorted)).toBe(alreadyHasRow);
  });
});
