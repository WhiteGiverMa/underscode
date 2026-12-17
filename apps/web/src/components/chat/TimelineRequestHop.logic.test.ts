import {
  MessageId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
  type UsageSessionRequest,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import type { TimelineEntry, WorkLogEntry } from "../../session-logic";
import {
  entriesFromVisibleTurnItems,
  makeMessagesTimelineRowsInput,
  makeProjectedTurnItem,
  makeStreamingTimelineFixture,
  makeTimelineMessageEntry,
  makeTimelineWorkEntry,
  makeUsageSessionRequest,
  projectedTurnItemFactory,
  type ProjectedTurnItemSeed,
} from "../../test-fixtures";
import { deriveMessagesTimelineRows } from "./MessagesTimeline.logic";
import {
  buildRequestHopThought,
  formatHopDurationSec,
  formatHopTokens,
  formatHopTps,
  formatHopUsd,
  type TimelineRequestHopRowData,
  type TimelineRequestTurnGroupRowData,
} from "./TimelineRequestHop.logic";
import { resolveTimelineDetailPolicy } from "./transcriptPolicy";
import { visibleSessionRequestSegments } from "./timelineTurnFacts";

function utc(iso: string): DateTime.Utc {
  return DateTime.makeUnsafe(iso);
}

function makeRequest(
  timestampIso: string,
  overrides: Partial<{
    model: string;
    uncachedInputTokens: number;
    cachedInputTokens: number;
    cacheCreationTokens: number;
    outputTokens: number;
    reasoningTokens: number;
    cacheReadReported: boolean;
    costUsd: number | null;
    partialCost: boolean;
  }> = {},
): UsageSessionRequest {
  return makeUsageSessionRequest({
    timestampMs: Date.parse(timestampIso),
    model: overrides.model ?? "claude-opus-4-6",
    totals: {
      uncachedInputTokens: overrides.uncachedInputTokens ?? 300,
      cachedInputTokens: overrides.cachedInputTokens ?? 0,
      cacheCreationTokens: overrides.cacheCreationTokens ?? 0,
      outputTokens: overrides.outputTokens ?? 200,
      reasoningTokens: overrides.reasoningTokens ?? 0,
    },
    ...(overrides.cacheReadReported === undefined
      ? {}
      : { cacheReadReported: overrides.cacheReadReported }),
    costUsd: overrides.costUsd === undefined ? 0.05 : overrides.costUsd,
    partialCost: overrides.partialCost ?? false,
  });
}

describe("buildRequestHopThought", () => {
  const baseWorkEntry = (detail: string): WorkLogEntry => ({
    id: "work-thought-1",
    createdAt: "2026-04-01T10:00:01.000Z",
    label: "Thought",
    detail,
    tone: "thinking",
    itemType: "reasoning",
    toolLifecycleStatus: "completed",
  });

  it("extracts bold markdown headings without repeating them in the expanded body", () => {
    const thought = buildRequestHopThought([
      baseWorkEntry(
        "**定位汇总遗漏字段**\n检查 `sessionUsage.ts` 与 `usageAggregation.ts` 的 `records` 字段传递链路。",
      ),
    ]);

    expect(thought).not.toBeNull();
    expect(thought?.heading).toBe("定位汇总遗漏字段");
    expect(thought?.body).toBe(
      "检查 `sessionUsage.ts` 与 `usageAggregation.ts` 的 `records` 字段传递链路。",
    );
  });

  it("keeps raw prose reasoning heading-free so collapsed preview never repeats when expanded", () => {
    const raw =
      "Let's inspect apps/server/src/usage/sessionUsage.ts and usageAggregation.ts.\nThen verify records count.";
    const thought = buildRequestHopThought([baseWorkEntry(raw)]);

    expect(thought).not.toBeNull();
    expect(thought?.heading).toBeNull();
    expect(thought?.previewLine).toBe(
      "Let's inspect apps/server/src/usage/sessionUsage.ts and usageAggregation.ts.",
    );
    expect(thought?.body).toBe(raw);
  });
});

describe("TimelineRequestHop formatting helpers", () => {
  it("formats token counts, USD cost, TPS, and duration cleanly", () => {
    expect(formatHopTokens(390)).toBe("390");
    expect(formatHopTokens(43_120)).toBe("43.1k");
    expect(formatHopTokens(1_250_000)).toBe("1.25M");
    expect(formatHopUsd(0.1712)).toBe("0.171");
    expect(formatHopUsd(0.00042)).toBe("0.0004");
    expect(formatHopTps(390, 9)).toBe("43.3");
    expect(formatHopDurationSec(9)).toBe("9s");
    expect(formatHopDurationSec(2.4)).toBe("2.4s");
    expect(formatHopDurationSec(16.4)).toBe("16.4s");
  });
});

describe("deriveMessagesTimelineRows with requestCards", () => {
  const fixture = makeStreamingTimelineFixture();
  const runId = RunId.make("request-regression");
  const item = projectedTurnItemFactory({ source: fixture.visibleTurnItems[0]!, runId });
  const detailPolicy = resolveTimelineDetailPolicy({ timelineRequestCards: true });
  const at = (ms: number) => new Date(Date.parse("2026-04-01T10:00:00Z") + ms).toISOString();

  it("keeps adjacent steers in place through receipt updates, compaction and history reload", () => {
    const steer = (n: number, status: "pending" | "completed") =>
      item(n, {
        type: "user_message",
        id: TurnItemId.make(`steer-${n}`),
        messageId: MessageId.make(`message-${n}`),
        createdBy: "user",
        inputIntent: "steer",
        text: `Steer ${n}`,
        status,
      });
    for (const status of ["pending", "completed"] as const) {
      const projection = [
        steer(1, "completed"),
        steer(2, status),
        item(3, { type: "compaction", id: TurnItemId.make("compact") }),
        item(4, {
          type: "assistant_message",
          id: TurnItemId.make("answer"),
          text: "Done",
          phase: "final_answer",
          streaming: false,
        }),
      ];
      for (const timelineRequestCards of [false, true]) {
        const rows = deriveMessagesTimelineRows(
          makeMessagesTimelineRowsInput(entriesFromVisibleTurnItems(projection), {
            isWorking: status === "pending",
            detailPolicy: resolveTimelineDetailPolicy({ timelineRequestCards }),
          }),
        );
        const messages = rows.filter((row) => row.kind === "message");
        expect(messages.map((row) => row.message.text)).toEqual(["Steer 1", "Steer 2", "Done"]);
        expect(messages[1]?.projectedItem?.item.status).toBe(status);
        // A read group label must not hide the next message's waiting indicator.
        expect(Boolean(messages[1]?.continuesSteer)).toBe(status === "completed");
      }
    }
  });

  describe("deferred ranges", () => {
    const command = (n: number, lastOrdinal?: number, run = runId) =>
      item(n, {
        id: TurnItemId.make(`cmd-${n}`),
        type: "command_execution",
        input: `echo ${n}`,
        runId: run,
        providerTurnId: ProviderTurnId.make(`provider-${n}`),
        ...(lastOrdinal === undefined
          ? {}
          : { deferredWork: { cursor: "older", itemCount: 151, lastOrdinal } }),
      });
    const compact = (n: number) =>
      item(n, { type: "compaction", id: TurnItemId.make(`compact-${n}`) });
    const entries = entriesFromVisibleTurnItems([
      command(1),
      compact(2),
      item(10, {
        id: TurnItemId.make("blank-thought"),
        type: "reasoning",
        text: "",
        streaming: false,
        providerTurnId: ProviderTurnId.make("provider-10"),
        deferredWork: { cursor: "older", itemCount: 151, lastOrdinal: 18 },
      }),
      command(19, 40),
      compact(20),
      command(30),
      command(40),
      command(41),
      compact(50),
      command(51),
      command(52),
      command(35, undefined, RunId.make("other")),
    ]);
    const rowsFor = (
      timelineRequestCards: boolean,
      timelineProcessMode: "grouped" | "expanded" | "full",
      timelineEntries = entries,
    ) =>
      deriveMessagesTimelineRows(
        makeMessagesTimelineRowsInput(timelineEntries, {
          detailPolicy: resolveTimelineDetailPolicy({ timelineRequestCards, timelineProcessMode }),
        }),
      );

    it.each([false, true])(
      "uses inclusive bounds, deduplicates hops and excludes the isolated tail and other runs (cards=%s)",
      (cards) => {
        const rows = rowsFor(cards, "grouped");
        const groups = rows.filter(
          (row) =>
            row.kind === "work" || row.kind === "work-toggle" || row.kind === "request-turn-group",
        );
        expect(groups.map((row) => row.deferredWorkItemIds)).toEqual([
          undefined,
          ["blank-thought", "cmd-19"],
          ["cmd-19"],
          undefined,
          undefined,
        ]);
        if (cards) {
          const mixed = groups[2];
          expect(
            mixed?.kind === "request-turn-group" &&
              mixed.hops.map((hop) => hop.deferredWorkItemIds),
          ).toEqual([["cmd-19"], ["cmd-19"], undefined]);
        }
        for (const mode of ["expanded", "full"] as const) {
          const standalone = rowsFor(cards, mode).filter(
            (row) => row.kind === "work" || row.kind === "request-hop",
          );
          expect(standalone.map((row) => row.deferredWorkItemIds)).toEqual([
            undefined,
            ["blank-thought"],
            ["cmd-19"],
            ["cmd-19"],
            ["cmd-19"],
            undefined,
            undefined,
            undefined,
            undefined,
          ]);
        }
      },
    );

    it.each([false, true])(
      "includes grouped commentary in the segment bounds without tagging the tail hop (cards=%s)",
      (timelineRequestCards) => {
        const entries = entriesFromVisibleTurnItems([
          command(10, 40),
          compact(20),
          item(30, {
            id: TurnItemId.make("commentary"),
            type: "assistant_message",
            phase: "commentary",
            text: "Still working",
            streaming: false,
          }),
          command(41),
          command(42),
          item(43, {
            id: TurnItemId.make("final"),
            type: "assistant_message",
            phase: "final_answer",
            text: "All done",
            streaming: false,
          }),
        ]);
        const rows = deriveMessagesTimelineRows(
          makeMessagesTimelineRowsInput(entries, {
            detailPolicy: resolveTimelineDetailPolicy({
              timelineRequestCards,
              timelineProcessMode: "grouped",
              timelineCommentary: "grouped",
            }),
          }),
        );
        const group = rows.findLast(
          (row) => row.kind === "work-toggle" || row.kind === "request-turn-group",
        );
        expect(group?.deferredWorkItemIds).toEqual(["cmd-10"]);
        if (group?.kind === "request-turn-group") {
          expect(group.hops.map((hop) => hop.deferredWorkItemIds)).toEqual([undefined, undefined]);
        }
      },
    );

    it.each([false, true])(
      "keeps a superseded anchor exclusive to its attempt (cards=%s)",
      (cards) => {
        const [old, current] = entriesFromVisibleTurnItems([command(1, 40), command(30)]);
        const rows = rowsFor(cards, "grouped", [
          {
            ...old!,
            attempt: {
              id: RunAttemptId.make("prior"),
              runId,
              status: "superseded",
              attemptOrdinal: 0,
              rootNodeId: NodeId.make("old-root"),
              completedAt: null,
            },
          },
          current!,
        ]);
        expect(
          rows.filter((row) => "deferredWorkItemIds" in row && row.deferredWorkItemIds),
        ).toMatchObject([{ kind: "attempt-group", deferredWorkItemIds: ["cmd-1"] }]);
      },
    );
  });

  it("keeps prompt skew, late usage and cache misses in the same turns as the flat ledger", () => {
    const turn = (id: string, start: number) => {
      const run = RunId.make(id);
      return [
        makeTimelineMessageEntry({ id: `u-${id}`, role: "user", createdAt: at(start) }),
        makeTimelineWorkEntry({
          id: `w-${id}`,
          createdAt: at(start + 500),
          tone: "thinking",
          entry: { itemType: "reasoning", runId: run, detail: "Thinking" },
        }),
        makeTimelineMessageEntry({
          id: `a-${id}`,
          role: "assistant",
          runId: run,
          createdAt: at(start + 1000),
        }),
      ];
    };
    const entries = [...turn("first", 0), ...turn("second", 2000)];
    const requests = [
      makeRequest(at(-1001), { costUsd: 100 }),
      makeRequest(at(-1000), { costUsd: 1 }),
      makeRequest(at(1001), { cachedInputTokens: 64000, costUsd: 2 }),
      makeRequest(at(2000), { cacheReadReported: true, uncachedInputTokens: 20000, costUsd: 4 }),
      makeRequest(at(5000), { costUsd: 8 }),
      makeRequest(at(5001), { costUsd: 100 }),
    ];
    for (const timelineRequestCards of [false, true]) {
      const rows = deriveMessagesTimelineRows(
        makeMessagesTimelineRowsInput(entries, {
          detailPolicy: resolveTimelineDetailPolicy({ timelineRequestCards }),
          sessionRequests: requests,
        }),
      );
      const totals = timelineRequestCards
        ? rows
            .filter((row) => row.kind === "request-turn-group")
            .map((row) => ({
              requestCount: row.requestCount,
              costUsd: row.totalCostUsd,
              cacheMiss: row.hasCacheMiss,
            }))
        : rows.flatMap((row) =>
            (row.kind === "message" || row.kind === "assistant-meta") && row.flatTurnUsage
              ? [row.flatTurnUsage]
              : [],
          );
      expect(totals).toMatchObject([
        { requestCount: 2, costUsd: 3, cacheMiss: false },
        { requestCount: 2, costUsd: 12, cacheMiss: true },
      ]);
    }
  });

  it("keeps usage through the last same-run output but never extends into a gap", () => {
    const entries = entriesFromVisibleTurnItems([
      item(1, {
        id: TurnItemId.make("cmd"),
        type: "command_execution",
        input: "ls",
        startedAt: utc(at(0)),
        completedAt: utc(at(1000)),
        updatedAt: utc(at(1000)),
      }),
      item(2, {
        id: TurnItemId.make("notice"),
        type: "system_notice",
        message: "Done",
        startedAt: utc(at(6000)),
        completedAt: utc(at(6000)),
        updatedAt: utc(at(6000)),
      }),
    ]);
    const sessionRequests = [makeRequest(at(4000))];
    const project = (historyGaps: { seamItemId: string; ordinal: number }[]) =>
      deriveMessagesTimelineRows(
        makeMessagesTimelineRowsInput(entries, { detailPolicy, sessionRequests, historyGaps }),
      ).find((row) => row.kind === "request-turn-group");
    expect(project([])?.requestCount).toBe(1);
    expect(project([{ seamItemId: "notice", ordinal: 2 }])?.requestCount).toBe(0);
  });

  it("uses the same provider, ordinal and completion bounds for inline outputs and sidebar checkpoints", () => {
    const provider = ProviderThreadId.make("active");
    const outputs = [
      item(1, {
        id: TurnItemId.make("html"),
        type: "dynamic_tool",
        toolName: "mcp__t3-code__html_render",
        output: {
          structuredContent: {
            htmlRender: { attachmentId: "chart.html", title: "Chart", height: 420 },
          },
        },
        startedAt: utc(at(0)),
        completedAt: utc(at(4000)),
        updatedAt: utc(at(4000)),
        providerThreadId: provider,
      }),
      item(2, {
        id: TurnItemId.make("sent"),
        type: "dynamic_tool",
        toolName: "mcp__t3-code__send_to_user",
        output: { structuredContent: { sentMessage: "sent" } },
        startedAt: utc(at(5000)),
        completedAt: utc(at(7000)),
        updatedAt: utc(at(7000)),
        providerThreadId: ProviderThreadId.make("other"),
      }),
      item(3, {
        id: TurnItemId.make("plan"),
        type: "proposed_plan",
        markdown: "plan",
        startedAt: utc(at(8000)),
        completedAt: utc(at(11000)),
        updatedAt: utc(at(11000)),
        providerThreadId: provider,
      }),
    ];
    const entries = entriesFromVisibleTurnItems(outputs);
    expect(entries.map((row) => row.kind)).toEqual([
      "html-render",
      "sent-message",
      "proposed-plan",
    ]);
    const requests = [1, 3, 6, 9, 10].map((s) =>
      makeRequest(at(1000 * s), {
        cacheReadReported: true,
        uncachedInputTokens: s === 1 || s === 9 ? 220_000 : 20_000,
      }),
    );
    const gaps = [{ seamItemId: "plan", ordinal: 3 }];
    const sidebar = visibleSessionRequestSegments(outputs, requests, gaps, provider);
    expect(sidebar).toEqual([requests.slice(0, 2), requests.slice(3)]);
    expect(visibleSessionRequestSegments(entries, requests, gaps, provider)).toEqual(sidebar);
    for (const timelineRequestCards of [false, true]) {
      const rows = deriveMessagesTimelineRows(
        makeMessagesTimelineRowsInput(entries, {
          historyGaps: gaps,
          sessionProviderThreadId: provider,
          sessionRequests: requests,
          detailPolicy: resolveTimelineDetailPolicy({ timelineRequestCards }),
        }),
      );
      expect(rows.filter((r) => r.kind === "context-compaction").map((r) => r.id)).toEqual(
        sidebar.map((segment) => `inferred-compaction:${segment[1]!.timestampMs}`),
      );
    }
  });

  it.each([runId, null])(
    "keeps grouped images only while the turn is live (run %s)",
    (imageRunId) => {
      const entries = entriesFromVisibleTurnItems(
        [1, 2].map((n) =>
          item(n, {
            id: TurnItemId.make(`image-${n}`),
            type: "dynamic_tool",
            runId: imageRunId,
            toolName: "view_image",
            viewedImagePath: `/tmp/${n}.png`,
            providerTurnId: ProviderTurnId.make(`p-${n}`),
          }),
        ),
      );
      const rows = (isWorking: boolean) =>
        deriveMessagesTimelineRows(
          makeMessagesTimelineRowsInput(entries, {
            detailPolicy,
            isWorking,
            runningRunId: isWorking ? imageRunId : null,
            runlessWorkActive: isWorking && imageRunId === null,
          }),
        );
      expect(
        rows(true)
          .find((row) => row.kind === "viewed-images")
          ?.images.map((image) => image.path),
      ).toEqual(["/tmp/1.png", "/tmp/2.png"]);
      expect(rows(false).some((row) => row.kind === "viewed-images")).toBe(false);
    },
  );

  it("prefers one counted subagent wait over an empty live hop without masking a running tool", () => {
    const agents = [1, 2].map((n) =>
      item(n, {
        id: TurnItemId.make(`agent-${n}`),
        type: "subagent",
        status: "running",
        subagentId: NodeId.make(`child-${n}`),
      }),
    );
    const activity = (status: "running" | "completed") => {
      const entries = entriesFromVisibleTurnItems([
        item(0, { id: TurnItemId.make("tool"), type: "command_execution", input: "ls", status }),
        ...agents,
      ]);
      return deriveMessagesTimelineRows(
        makeMessagesTimelineRowsInput(entries, {
          detailPolicy,
          isWorking: true,
          runningRunId: runId,
        }),
      ).filter((r) => r.kind === "thinking" || (r.kind === "request-hop" && r.running));
    };
    expect(activity("completed")).toMatchObject([
      { kind: "thinking", label: "Waiting on 2 subagents" },
    ]);
    expect(activity("running")).toMatchObject([{ kind: "request-hop", tools: [{ id: "tool" }] }]);
  });

  it("keeps only the original thread_created row above the terminal reply", () => {
    const entries = entriesFromVisibleTurnItems([
      item(1, {
        id: TurnItemId.make("created"),
        type: "thread_created",
        targetThreadId: ThreadId.make("child"),
      }),
      item(2, {
        id: TurnItemId.make("reply"),
        type: "assistant_message",
        text: "Done",
        streaming: false,
      }),
    ]);
    const rows = deriveMessagesTimelineRows(
      makeMessagesTimelineRowsInput(entries, { detailPolicy }),
    );
    expect(rows.map((row) => row.id)).toEqual(["created", "msg-reply"]);
  });

  it("folds a settled latest multi-hop turn into request-turn-group, moves terminal reply outside to native canvas, computes own-entry durations, and detects cache misses", () => {
    const fixture = makeStreamingTimelineFixture();
    const source = fixture.visibleTurnItems[0]!;
    const runId = RunId.make("run-multi-hop");

    const mkProjected = projectedTurnItemFactory({ source, runId });

    const projectedItems: OrchestrationV2ProjectedTurnItem[] = [
      mkProjected(1, {
        id: TurnItemId.make("hop1-thought"),
        type: "reasoning",
        title: null,
        text: "Let's inspect sessionUsage.ts and usageAggregation.ts.",
        startedAt: utc("2026-04-01T10:00:01.000Z"),
        completedAt: utc("2026-04-01T10:00:08.500Z"),
        updatedAt: utc("2026-04-01T10:00:08.500Z"),
      }),
      mkProjected(2, {
        id: TurnItemId.make("hop1-read-a"),
        type: "dynamic_tool",
        toolName: "read_file",
        input: { path: "apps/server/src/usage/sessionUsage.ts" },
        output: "export function summarizeSessionUsage() {}",
        startedAt: utc("2026-04-01T10:00:09.000Z"),
        completedAt: utc("2026-04-01T10:00:09.150Z"),
        updatedAt: utc("2026-04-01T10:00:09.150Z"),
      }),
      mkProjected(3, {
        id: TurnItemId.make("hop1-read-b"),
        type: "dynamic_tool",
        toolName: "read_file",
        input: { path: "apps/server/src/usage/usageAggregation.ts" },
        output: "export class UsageAggregator {}",
        startedAt: utc("2026-04-01T10:00:09.020Z"),
        completedAt: utc("2026-04-01T10:00:09.200Z"),
        updatedAt: utc("2026-04-01T10:00:09.200Z"),
      }),
      mkProjected(4, {
        id: TurnItemId.make("hop2-read-c"),
        type: "dynamic_tool",
        toolName: "read_file",
        input: { path: "packages/contracts/src/usage.ts" },
        output: "export const UsageSessionSummary = Schema.Struct({});",
        startedAt: utc("2026-04-01T10:00:13.200Z"),
        completedAt: utc("2026-04-01T10:00:13.300Z"),
        updatedAt: utc("2026-04-01T10:00:13.300Z"),
      }),
      mkProjected(5, {
        id: TurnItemId.make("hop3-thought"),
        type: "reasoning",
        title: null,
        text: "**汇总结论**\n只需透传 `requests` 明细。",
        startedAt: utc("2026-04-01T10:00:14.000Z"),
        completedAt: utc("2026-04-01T10:00:15.200Z"),
        updatedAt: utc("2026-04-01T10:00:15.200Z"),
      }),
      mkProjected(6, {
        id: TurnItemId.make("hop3-reply"),
        type: "assistant_message",
        text: "已在 `summarizeSessionUsage` 保留逐跳明细。",
        startedAt: utc("2026-04-01T10:00:15.300Z"),
        completedAt: utc("2026-04-01T10:00:16.300Z"),
        updatedAt: utc("2026-04-01T10:00:16.300Z"),
      }),
    ];

    const userEntry: TimelineEntry = makeTimelineMessageEntry({
      id: "user-msg-1",
      role: "user",
      text: "排查一下 session 聚合为什么丢了请求次数。",
      createdAt: "2026-04-01T10:00:00.000Z",
    });

    const timelineEntries: TimelineEntry[] = [
      userEntry,
      ...entriesFromVisibleTurnItems(projectedItems),
    ];

    const sessionRequests: UsageSessionRequest[] = [
      makeRequest("2026-04-01T10:00:09.000Z", {
        uncachedInputTokens: 320,
        cachedInputTokens: 0,
        cacheCreationTokens: 42_800,
        outputTokens: 390,
        reasoningTokens: 210,
        costUsd: 0.171,
      }),
      makeRequest("2026-04-01T10:00:13.200Z", {
        uncachedInputTokens: 2_200,
        cachedInputTokens: 42_800,
        cacheCreationTokens: 2_400,
        outputTokens: 210,
        reasoningTokens: 0,
        costUsd: 0.038,
      }),
      makeRequest("2026-04-01T10:00:16.300Z", {
        uncachedInputTokens: 49_000,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 275,
        reasoningTokens: 95,
        costUsd: 0.151,
      }),
    ];

    const rows = deriveMessagesTimelineRows({
      timelineEntries,
      turnDiffSummaries: [],
      isWorking: false,
      supportsConversationRollback: false,
      detailPolicy: resolveTimelineDetailPolicy({
        timelineProcessMode: "grouped",
        timelineRequestCards: true,
      }),
      sessionRequests,
    });

    expect(rows.map((r) => r.kind)).toEqual(["message", "request-turn-group", "message"]);
    const group = rows[1] as TimelineRequestTurnGroupRowData;
    const hops = group.hops;
    expect(hops).toHaveLength(3);

    expect(hops[0]?.id).toBe("request-hop:hop1-thought");
    expect(hops[0]?.thought?.heading).toBeNull();
    expect(hops[0]?.tools).toHaveLength(2);
    expect(hops[0]?.usage?.cacheCreationTokens).toBe(42_800);
    expect(hops[0]?.usage?.cacheMiss).toBe(false);
    expect(hops[0]?.inferenceDurationSec).toBeCloseTo(8.2, 1);

    expect(hops[1]?.id).toBe("request-hop:hop2-read-c");
    expect(hops[1]?.thought).toBeNull();
    expect(hops[1]?.tools).toHaveLength(1);
    expect(hops[1]?.usage?.cachedInputTokens).toBe(42_800);
    expect(hops[1]?.usage?.cacheMiss).toBe(false);
    expect(hops[1]?.inferenceDurationSec).toBeCloseTo(0.1, 2);

    // Terminal reply is moved outside Hop 3 onto the native canvas
    expect(hops[2]?.id).toBe("request-hop:hop3-thought");
    expect(hops[2]?.thought?.heading).toBe("汇总结论");
    expect(hops[2]?.reply?.message.text).toContain("保留逐跳明细");
    expect(hops[2]?.replyPlacement).toBe("canvas");
    expect(hops[2]?.usage?.cacheMiss).toBe(true);
    expect(hops[2]?.inferenceDurationSec).toBeCloseTo(2.3, 1);

    const lastRow = rows.at(-1);
    expect(lastRow?.kind).toBe("message");
    if (lastRow?.kind === "message") {
      expect(lastRow.message.role).toBe("assistant");
      expect(lastRow.message.text).toBe("已在 `summarizeSessionUsage` 保留逐跳明细。");
      expect(lastRow.showAssistantMeta).toBe(true);
    }
  });

  it("folds all settled turns (including the latest turn) into request-turn-group rows and eliminates ghost empty cards for detached replies", () => {
    const fixture = makeStreamingTimelineFixture();
    const source = fixture.visibleTurnItems[0]!;
    const run1 = RunId.make("run-past-1");
    const run2 = RunId.make("run-latest-2");

    const mkProjected = (runId: RunId, ordinal: number, item: ProjectedTurnItemSeed) =>
      makeProjectedTurnItem({ source, runId, ordinal, item, deriveAssistantMessageId: false });

    const turn1Items = entriesFromVisibleTurnItems([
      mkProjected(run1, 1, {
        id: TurnItemId.make("t1-read"),
        type: "dynamic_tool",
        toolName: "read_file",
        input: { path: "apps/server/src/usage/UsageService.ts" },
        output: "ok",
        startedAt: utc("2026-04-01T10:00:02.000Z"),
        completedAt: utc("2026-04-01T10:00:02.200Z"),
        updatedAt: utc("2026-04-01T10:00:02.200Z"),
      }),
      mkProjected(run1, 2, {
        id: TurnItemId.make("t1-reply"),
        type: "assistant_message",
        text: "第一轮修复已完成。",
        startedAt: utc("2026-04-01T10:00:03.000Z"),
        completedAt: utc("2026-04-01T10:00:04.500Z"),
        updatedAt: utc("2026-04-01T10:00:04.500Z"),
      }),
    ]);

    const turn2Items = entriesFromVisibleTurnItems([
      mkProjected(run2, 3, {
        id: TurnItemId.make("t2-read"),
        type: "dynamic_tool",
        toolName: "read_file",
        input: { path: "apps/web/src/components/chat/TimelineRequestHopRow.tsx" },
        output: "ok",
        startedAt: utc("2026-04-01T10:01:02.000Z"),
        completedAt: utc("2026-04-01T10:01:02.200Z"),
        updatedAt: utc("2026-04-01T10:01:02.200Z"),
      }),
      mkProjected(run2, 4, {
        id: TurnItemId.make("t2-reply"),
        type: "assistant_message",
        text: "第二轮动画核对已完成。",
        startedAt: utc("2026-04-01T10:01:03.000Z"),
        completedAt: utc("2026-04-01T10:01:05.000Z"),
        updatedAt: utc("2026-04-01T10:01:05.000Z"),
      }),
    ]);

    const timelineEntries: TimelineEntry[] = [
      makeTimelineMessageEntry({
        id: "user-t1",
        role: "user",
        text: "第一轮问题",
        createdAt: "2026-04-01T10:00:00.000Z",
      }),
      ...turn1Items,
      makeTimelineMessageEntry({
        id: "user-t2",
        role: "user",
        text: "第二轮问题",
        createdAt: "2026-04-01T10:01:00.000Z",
      }),
      ...turn2Items,
    ];

    const rows = deriveMessagesTimelineRows({
      timelineEntries,
      turnDiffSummaries: [],
      isWorking: false,
      supportsConversationRollback: false,
      detailPolicy: resolveTimelineDetailPolicy({
        timelineProcessMode: "grouped",
        timelineRequestCards: true,
      }),
      sessionRequests: [
        makeRequest("2026-04-01T10:00:02.000Z", { outputTokens: 150, costUsd: 0.04 }),
        makeRequest("2026-04-01T10:00:04.500Z", { outputTokens: 210, costUsd: 0.03 }),
        makeRequest("2026-04-01T10:01:02.000Z", { outputTokens: 180, costUsd: 0.025 }),
        makeRequest("2026-04-01T10:01:05.000Z", { outputTokens: 220, costUsd: 0.028 }),
      ],
    });

    expect(rows.map((r) => r.kind)).toEqual([
      "message", // user-t1
      "request-turn-group", // folded Turn 1 tool hop (pure detached reply produces no ghost card)
      "message", // assistant-t1 outside on canvas
      "message", // user-t2
      "request-turn-group", // folded Turn 2 tool hop (latest settled turn also folded!)
      "message", // assistant-t2 outside on canvas
    ]);

    const turnGroup1 = rows[1] as TimelineRequestTurnGroupRowData;
    expect(turnGroup1.requestCount).toBe(1);
    expect(turnGroup1.stepCount).toBe(1);
    expect(turnGroup1.totalOutputTokens).toBe(150);
    expect(turnGroup1.totalCostUsd).toBeCloseTo(0.04, 4);
    const reply1 = rows[2]?.kind === "message" ? rows[2].flatTurnUsage : undefined;
    expect(reply1).toMatchObject({ requestCount: 1, outputTokens: 210, costUsd: 0.03 });
    expect(reply1?.requests.map((request) => request.timestampMs)).toEqual([
      Date.parse("2026-04-01T10:00:04.500Z"),
    ]);
    expect(turnGroup1.requestCount + reply1!.requestCount).toBe(2);
    expect(turnGroup1.totalCostUsd! + reply1!.costUsd!).toBeCloseTo(0.07, 4);
    expect(turnGroup1.hops.map((hop) => hop.usage?.costUsd)).toEqual([0.04]);

    const turnGroup2 = rows[4] as TimelineRequestTurnGroupRowData;
    expect(turnGroup2.requestCount).toBe(1);
    expect(turnGroup2.stepCount).toBe(1);
    expect(turnGroup2.totalOutputTokens).toBe(180);
    expect(turnGroup2.totalCostUsd).toBeCloseTo(0.025, 4);
    expect(rows[5]).toMatchObject({
      flatTurnUsage: { requestCount: 1, outputTokens: 220, costUsd: 0.028 },
    });
  });

  it("anchors usage and inferred compactions to loaded history on either side of a gap", () => {
    const source = makeStreamingTimelineFixture().visibleTurnItems[0]!;
    const provider = ProviderThreadId.make("active");
    const at = (seconds: number) =>
      new Date(Date.parse("2026-04-01T10:00:00Z") + seconds * 1000).toISOString();
    const turn = (
      start: number,
      ordinal: number,
      providerThreadId = provider,
      runId = RunId.make(`run-${start}`),
    ): TimelineEntry[] => {
      return [
        {
          ...makeTimelineMessageEntry({ id: `u-${start}`, role: "user", createdAt: at(start) }),
          historyOrdinal: ordinal,
        },
        ...entriesFromVisibleTurnItems([
          makeProjectedTurnItem({
            source,
            runId,
            ordinal: ordinal + 1,
            item: {
              id: TurnItemId.make(`tool-${start}`),
              type: "dynamic_tool",
              toolName: "read_file",
              providerThreadId,
              input: {},
              output: "ok",
              startedAt: utc(at(start + 1)),
              completedAt: utc(at(start + 3)),
              updatedAt: utc(at(start + 3)),
            },
          }),
        ]),
      ];
    };
    const request = (second: number, tokens: number) =>
      makeRequest(at(second), {
        costUsd: Math.abs(second) / 1000,
        cacheReadReported: true,
        uncachedInputTokens: tokens,
      });
    const sessionRequests = [
      request(-9, 180_000),
      request(-8, 20_000),
      request(1, 180_000),
      request(51, 150_000),
      request(52, 25_000),
      request(101, 30_000),
      request(104, 200_000),
      request(105, 20_000),
    ];
    const early = turn(0, 1);
    const middle = turn(50, 3);
    const latest = turn(100, 5);
    const gaps = [{ seamItemId: "u-100", ordinal: 5 }];
    const project = (
      entries: TimelineEntry[],
      historyGaps: typeof gaps = [],
      timelineRequestCards = true,
    ) =>
      deriveMessagesTimelineRows(
        makeMessagesTimelineRowsInput(entries, {
          historyGaps,
          sessionRequests,
          sessionProviderThreadId: provider,
          detailPolicy: resolveTimelineDetailPolicy({ timelineRequestCards }),
        }),
      );
    const pages = [
      project(latest),
      project([...early, ...latest], gaps),
      project([...early, ...middle, ...latest]),
    ];
    for (const rows of pages) {
      const latestGroup = rows.find(
        (row) => row.kind === "request-turn-group" && row.runId === "run-100",
      );
      expect(latestGroup).toMatchObject({ requestCount: 1, totalCostUsd: 0.101 });
    }
    for (const cards of [true, false]) {
      const separators = (entries: TimelineEntry[], historyGaps?: typeof gaps) =>
        project(entries, historyGaps, cards)
          .filter((row) => row.kind === "context-compaction")
          .map((row) => row.id);
      expect(separators(latest)).toEqual([]);
      expect(separators([...early, ...latest], gaps)).toEqual([]);
      expect(separators([...early, ...middle, ...latest])).toEqual([
        `inferred-compaction:${Date.parse(at(52))}`,
      ]);
      expect(
        separators([...early, ...turn(50, 3, ProviderThreadId.make("other")), ...latest]),
      ).toEqual([]);
    }
    expect(pages[1]!.find((row) => row.kind === "request-turn-group")).toMatchObject({
      requestCount: 1,
      totalCostUsd: 0.001,
    });
    const resumed = turn(100, 5, provider, RunId.make("run-0")).slice(1);
    const split = project([...early, ...resumed], [{ seamItemId: "tool-100", ordinal: 6 }]);
    expect(
      split.filter((row) => row.kind === "request-turn-group").map((row) => row.totalCostUsd),
    ).toEqual([0.001, 0.101]);
  });

  it("folds completed hops in a live turn into request-turn-group while keeping only the active tail hop inline", () => {
    const fixture = makeStreamingTimelineFixture();
    const source = fixture.visibleTurnItems[0]!;
    const baseItem = source.item;
    const runId = RunId.make("run-live");

    const userEntry: TimelineEntry = makeTimelineMessageEntry({
      id: "user-live-1",
      role: "user",
      text: "继续检查",
      createdAt: "2026-04-01T10:00:00.000Z",
    });

    const completedTool: OrchestrationV2ProjectedTurnItem = {
      ...source,
      position: 0,
      sourceItemId: TurnItemId.make("live-tool-1"),
      item: {
        ...baseItem,
        id: TurnItemId.make("live-tool-1"),
        threadId: fixture.threadId,
        runId,
        ordinal: 1,
        type: "dynamic_tool",
        toolName: "read_file",
        input: { path: "apps/server/src/ws.ts" },
        output: "ok",
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        status: "completed",
        startedAt: utc("2026-04-01T10:00:03.000Z"),
        completedAt: utc("2026-04-01T10:00:03.200Z"),
        updatedAt: utc("2026-04-01T10:00:03.200Z"),
      },
    } as OrchestrationV2ProjectedTurnItem;

    const rows = deriveMessagesTimelineRows({
      timelineEntries: [userEntry, ...entriesFromVisibleTurnItems([completedTool])],
      turnDiffSummaries: [],
      isWorking: true,
      supportsConversationRollback: false,
      runningRunId: runId,
      activeTurnStartedAt: "2026-04-01T10:00:00.000Z",
      detailPolicy: resolveTimelineDetailPolicy({
        timelineProcessMode: "grouped",
        timelineRequestCards: true,
      }),
      sessionRequests: [
        makeRequest("2026-04-01T10:00:03.000Z", {
          uncachedInputTokens: 400,
          cacheCreationTokens: 12_000,
          outputTokens: 90,
        }),
      ],
    });

    expect(rows.map((row) => row.kind)).toEqual(["message", "request-turn-group", "request-hop"]);
    const turnGroup = rows[1] as TimelineRequestTurnGroupRowData;
    expect(turnGroup.hops).toHaveLength(1);
    expect(turnGroup.hops[0]?.id).toBe("request-hop:live-tool-1");
    expect(turnGroup.hops[0]?.running).toBe(false);

    const liveHop = rows[2] as TimelineRequestHopRowData;
    expect(liveHop.id).toBe("request-hop:user-live-1:pending:run-live");
    expect(liveHop.running).toBe(true);
    expect(liveHop.tools).toHaveLength(0);
  });

  it("never creates an empty Request in progress card when a pure canvas reply is already streaming", () => {
    const runId = RunId.make("run-stream-reply");
    const timelineEntries: TimelineEntry[] = [
      makeTimelineMessageEntry({
        id: "user-stream",
        role: "user",
        text: "你好",
        createdAt: "2026-04-01T10:00:00.000Z",
      }),
      makeTimelineMessageEntry({
        id: "assistant-stream",
        role: "assistant",
        text: "正在直接向画布流式输出回复……",
        createdAt: "2026-04-01T10:00:01.000Z",
        runId: runId,
        updatedAt: "2026-04-01T10:00:02.000Z",
        streaming: true,
      }),
    ];

    const rows = deriveMessagesTimelineRows({
      timelineEntries,
      turnDiffSummaries: [],
      isWorking: true,
      runningRunId: runId,
      activeTurnStartedAt: "2026-04-01T10:00:00.000Z",
      supportsConversationRollback: false,
      detailPolicy: resolveTimelineDetailPolicy({
        timelineProcessMode: "full",
        timelineRequestCards: true,
      }),
    });

    expect(rows.map((row) => row.kind)).toEqual(["message", "message"]);
  });

  it("computes true hop duration from own entries instead of turn start and omits <= 0 or > 600s anomalies", () => {
    const fixture = makeStreamingTimelineFixture();
    const source = fixture.visibleTurnItems[0]!;
    const runId = RunId.make("run-duration-guard");

    const mkProjected = projectedTurnItemFactory({ source, runId });

    // Prompt was sent at 10:00:00Z, but Hop 1 ran 55m50s later (10:55:50Z -> 10:55:56Z = 6s).
    // Hop 2 has an instant 0ms entry (10:56:00Z -> 10:56:00Z -> null).
    // Hop 3 has two items separated by 3356s with no single continuous stream -> null.
    const timelineEntries: TimelineEntry[] = [
      makeTimelineMessageEntry({
        id: "user-delay",
        role: "user",
        text: "等待子智能体后继续",
        createdAt: "2026-04-01T10:00:00.000Z",
      }),
      ...entriesFromVisibleTurnItems([
        mkProjected(1, {
          id: TurnItemId.make("delayed-thought"),
          type: "reasoning",
          text: "Subagent finished, summarizing.",
          startedAt: utc("2026-04-01T10:55:50.000Z"),
          completedAt: utc("2026-04-01T10:55:54.000Z"),
          updatedAt: utc("2026-04-01T10:55:54.000Z"),
        }),
        mkProjected(2, {
          id: TurnItemId.make("delayed-tool"),
          type: "dynamic_tool",
          toolName: "read_file",
          input: { path: "apps/web/src/index.css" },
          output: "ok",
          startedAt: utc("2026-04-01T10:55:55.500Z"),
          completedAt: utc("2026-04-01T10:55:56.000Z"),
          updatedAt: utc("2026-04-01T10:55:56.000Z"),
        }),
        mkProjected(3, {
          id: TurnItemId.make("instant-tool"),
          type: "dynamic_tool",
          toolName: "read_file",
          input: { path: "apps/web/src/App.tsx" },
          output: "ok",
          startedAt: utc("2026-04-01T10:56:00.000Z"),
          completedAt: utc("2026-04-01T10:56:00.000Z"),
          updatedAt: utc("2026-04-01T10:56:00.000Z"),
        }),
        mkProjected(4, {
          id: TurnItemId.make("gapped-thought"),
          type: "reasoning",
          text: "Start before long suspend",
          startedAt: utc("2026-04-01T10:56:05.000Z"),
          completedAt: utc("2026-04-01T10:56:06.000Z"),
          updatedAt: utc("2026-04-01T10:56:06.000Z"),
        }),
        mkProjected(5, {
          id: TurnItemId.make("gapped-tool"),
          type: "dynamic_tool",
          toolName: "read_file",
          input: { path: "apps/web/src/main.tsx" },
          output: "ok",
          startedAt: utc("2026-04-01T11:52:01.000Z"),
          completedAt: utc("2026-04-01T11:52:02.000Z"),
          updatedAt: utc("2026-04-01T11:52:02.000Z"),
        }),
        mkProjected(6, {
          id: TurnItemId.make("delayed-reply"),
          type: "assistant_message",
          text: "完成。",
          startedAt: utc("2026-04-01T11:52:03.000Z"),
          completedAt: utc("2026-04-01T11:52:04.000Z"),
          updatedAt: utc("2026-04-01T11:52:04.000Z"),
        }),
      ]),
    ];

    const rows = deriveMessagesTimelineRows({
      timelineEntries,
      turnDiffSummaries: [],
      isWorking: false,
      supportsConversationRollback: false,
      detailPolicy: resolveTimelineDetailPolicy({
        timelineProcessMode: "grouped",
        timelineRequestCards: true,
      }),
    });

    const group = rows.find(
      (row): row is TimelineRequestTurnGroupRowData => row.kind === "request-turn-group",
    );
    expect(group).toBeDefined();
    expect(group?.hops).toHaveLength(3);
    expect(group?.hops[0]?.inferenceDurationSec).toBeCloseTo(6, 1);
    expect(group?.hops[1]?.inferenceDurationSec).toBeNull();
    expect(group?.hops[2]?.inferenceDurationSec).toBeNull();
  });

  it("renders subagent notifications directly on the canvas and keeps single thread-send / notice entries ungrouped", () => {
    const fixture = makeStreamingTimelineFixture();
    const source = fixture.visibleTurnItems[0]!;
    const runId = RunId.make("run-subagent");

    const mkProjected = projectedTurnItemFactory({ source, runId });

    const timelineEntries: TimelineEntry[] = [
      makeTimelineMessageEntry({
        id: "user-subagent",
        role: "user",
        text: "派子智能体检查",
        createdAt: "2026-04-01T10:00:00.000Z",
      }),
      ...entriesFromVisibleTurnItems([
        mkProjected(1, {
          id: TurnItemId.make("send-subagent"),
          type: "dynamic_tool",
          toolName: "mcp__t3-code__t3_thread_send",
          input: { threadId: "child-thread-1", message: "Check CSS tokens" },
          output: { threadId: "child-thread-1", messageId: "m-1" },
          startedAt: utc("2026-04-01T10:00:01.000Z"),
          completedAt: utc("2026-04-01T10:00:01.400Z"),
          updatedAt: utc("2026-04-01T10:00:01.400Z"),
        }),
        mkProjected(2, {
          id: TurnItemId.make("subagent-finished-notice"),
          type: "notification",
          source: {
            kind: "delegated_task",
            childThreadId: ThreadId.make("child-thread-1"),
            taskIds: [NodeId.make("task-1")],
          },
          outcome: "completed",
          summary: 'Delegated task "Check CSS tokens" finished',
          detail: "All tokens clean",
          startedAt: utc("2026-04-01T10:00:05.000Z"),
          completedAt: utc("2026-04-01T10:00:05.000Z"),
          updatedAt: utc("2026-04-01T10:00:05.000Z"),
        }),
        mkProjected(3, {
          id: TurnItemId.make("single-sys-notice"),
          type: "system_notice",
          level: "info",
          message: "Model context switched",
          startedAt: utc("2026-04-01T10:00:06.000Z"),
          completedAt: utc("2026-04-01T10:00:06.100Z"),
          updatedAt: utc("2026-04-01T10:00:06.100Z"),
        }),
        mkProjected(4, {
          id: TurnItemId.make("subagent-final-reply"),
          type: "assistant_message",
          text: "子智能体检查完毕。",
          startedAt: utc("2026-04-01T10:00:07.000Z"),
          completedAt: utc("2026-04-01T10:00:08.000Z"),
          updatedAt: utc("2026-04-01T10:00:08.000Z"),
        }),
      ]),
    ];

    const rows = deriveMessagesTimelineRows({
      timelineEntries,
      turnDiffSummaries: [],
      isWorking: false,
      supportsConversationRollback: false,
      detailPolicy: resolveTimelineDetailPolicy({
        timelineProcessMode: "grouped",
        timelineRequestCards: true,
      }),
    });

    // Delegated task notification and system_notice stay directly on the canvas as native work rows
    const canvasSubagentNoticeRow = rows.find(
      (row) =>
        row.kind === "work" &&
        row.groupedEntries.some((entry) => entry.id === "subagent-finished-notice"),
    );
    expect(canvasSubagentNoticeRow).toBeDefined();
    const canvasSysNoticeRow = rows.find(
      (row) =>
        row.kind === "work" && row.groupedEntries.some((entry) => entry.id === "single-sys-notice"),
    );
    expect(canvasSysNoticeRow).toBeDefined();

    // Only 1 request-turn-group is created (no phantom request card for notices)
    const groups = rows.filter(
      (row): row is TimelineRequestTurnGroupRowData => row.kind === "request-turn-group",
    );
    expect(groups).toHaveLength(1);
    const allBlocks = groups[0]!.hops.flatMap((hop) => hop.blocks);
    const sendBlock = allBlocks.find(
      (block) => block.kind === "tool-group" && block.entries.some((e) => e.id === "send-subagent"),
    );
    expect(sendBlock?.kind === "tool-group" ? sendBlock.policy.grouped : null).toBe(false);
  });
});

describe("stable request-hop projection", () => {
  const runId = RunId.make("run-stable");
  const userEntry = (id: string, text: string, second: number): TimelineEntry =>
    makeTimelineMessageEntry({
      id,
      role: "user",
      text,
      createdAt: `2026-04-01T10:00:0${second}.000Z`,
    });
  const assistantEntry = (
    id: string,
    text: string,
    second: number,
    entryRunId: RunId = runId,
  ): TimelineEntry =>
    makeTimelineMessageEntry({
      id,
      role: "assistant",
      text,
      runId: entryRunId,
      createdAt: `2026-04-01T10:00:0${second}.000Z`,
    });
  const workEntry = (
    id: string,
    second: number,
    itemType: "reasoning" | "dynamic_tool",
  ): TimelineEntry =>
    makeTimelineWorkEntry({
      id,
      createdAt: `2026-04-01T10:00:0${second}.000Z`,
      label: itemType === "reasoning" ? "Thought" : "Read file",
      tone: itemType === "reasoning" ? "thinking" : "tool",
      entry: {
        runId,
        ...(itemType === "reasoning" ? { detail: "Inspect the stable projection." } : {}),
        itemType,
        toolLifecycleStatus: "completed",
      },
    });
  const baseInput = (timelineEntries: ReadonlyArray<TimelineEntry>) =>
    makeMessagesTimelineRowsInput(timelineEntries, {
      detailPolicy: resolveTimelineDetailPolicy({
        timelineProcessMode: "grouped",
        timelineRequestCards: true,
      }),
    });

  it("folds settled tail hops during background work, splits past groups chronologically around commentary without inverting order, and tracks per-segment revealNonce", () => {
    const bgRunId = RunId.make("run-bg-working");
    const bgRows = deriveMessagesTimelineRows({
      ...baseInput([
        userEntry("user-bg", "Start bg", 0),
        workEntry("thought-1", 1, "reasoning"),
        assistantEntry("reply-settled", "Started job.", 2, bgRunId),
      ]),
      isWorking: true,
      runningRunId: bgRunId,
      latestRun: {
        runId: bgRunId,
        status: "running",
        startedAt: "2026-04-01T10:00:00.000Z",
        completedAt: null,
        turnEnded: false,
      },
      sessionRequests: null,
    });
    expect(bgRows.filter((row) => row.kind === "request-hop")).toHaveLength(0);
    expect(bgRows.some((row) => row.kind === "request-turn-group")).toBe(true);

    const splitRun = RunId.make("run-split-groups");
    const splitTool = (id: string, iso: string): TimelineEntry => ({
      id,
      kind: "work",
      createdAt: iso,
      entry: {
        id,
        runId: splitRun,
        createdAt: iso,
        label: "Read file",
        tone: "tool",
        itemType: "dynamic_tool",
        toolLifecycleStatus: "completed",
      },
    });
    const splitEntries: TimelineEntry[] = [
      userEntry("user-split", "Inspect two phases", 0),
      splitTool("phase-1-tool", "2026-04-01T10:00:01.000Z"),
      assistantEntry("phase-1-commentary", "Phase 1 done.", 2, splitRun),
      splitTool("phase-2-tool", "2026-04-01T10:00:02.050Z"),
      assistantEntry("phase-2-final", "All done.", 4, splitRun),
    ];
    const splitRows = deriveMessagesTimelineRows({
      ...baseInput(splitEntries),
      latestRun: {
        runId: splitRun,
        status: "completed",
        startedAt: "2026-04-01T10:00:00.000Z",
        completedAt: "2026-04-01T10:00:04.000Z",
      },
      sessionRequests: null,
    });
    expect(splitRows.map((row) => row.id)).toEqual([
      "user-split",
      `request-turn-group:${splitRun}`,
      "phase-1-commentary",
      `request-turn-group:${splitRun}:part:1`,
      "phase-2-final",
    ]);
    const groups = splitRows.filter(
      (row): row is TimelineRequestTurnGroupRowData => row.kind === "request-turn-group",
    );
    expect(groups.map((g) => [g.id, g.revealNonce])).toEqual([
      [`request-turn-group:${splitRun}`, 0],
      [`request-turn-group:${splitRun}:part:1`, 0],
    ]);
  });

  it("keeps overtaken mid-turn commentary inside its hop without splitting or destroying request-turn-group segments during active streaming", () => {
    const runId = RunId.make("run-rc4a-live");
    const policy = resolveTimelineDetailPolicy({
      timelineProcessMode: "grouped",
      timelineCommentary: "grouped",
      timelineRequestCards: true,
    });
    const stage1Entries: TimelineEntry[] = [
      makeTimelineMessageEntry({
        id: "user-rc4a",
        role: "user",
        text: "分析多跳流式分组稳定性",
        createdAt: "2026-04-01T10:00:00.000Z",
      }),
      makeTimelineMessageEntry({
        id: "hop0-commentary",
        role: "assistant",
        text: "收到，我先读取相关文件。",
        createdAt: "2026-04-01T10:00:01.000Z",
        runId: runId,
        updatedAt: "2026-04-01T10:00:01.200Z",
      }),
      makeTimelineWorkEntry({
        id: "hop1-read",
        createdAt: "2026-04-01T10:00:02.000Z",
        label: "Read file",
        tone: "tool",
        entry: {
          runId,
          detail: "MessagesTimeline.tsx",
          itemType: "dynamic_tool",
          toolLifecycleStatus: "completed",
        },
      }),
      makeTimelineWorkEntry({
        id: "hop2-cmd",
        createdAt: "2026-04-01T10:00:04.000Z",
        label: "Ran command",
        tone: "tool",
        entry: {
          runId,
          command: "vp test",
          itemType: "command_execution",
          toolLifecycleStatus: "completed",
        },
      }),
      makeTimelineWorkEntry({
        id: "hop3-live",
        createdAt: "2026-04-01T10:00:06.000Z",
        label: "Running command",
        tone: "tool",
        entry: {
          runId,
          command: "vp lint",
          itemType: "command_execution",
          toolLifecycleStatus: "inProgress",
        },
      }),
    ];
    const sessionRequests = [
      makeRequest("2026-04-01T10:00:01.200Z", { outputTokens: 40 }),
      makeRequest("2026-04-01T10:00:02.200Z", { outputTokens: 60 }),
      makeRequest("2026-04-01T10:00:04.500Z", { outputTokens: 50 }),
    ];

    const stage1Rows = deriveMessagesTimelineRows({
      ...baseInput(stage1Entries),
      isWorking: true,
      runningRunId: runId,
      latestRun: {
        runId,
        status: "running",
        startedAt: "2026-04-01T10:00:00.000Z",
        completedAt: null,
        turnEnded: false,
      },
      sessionRequests,
      detailPolicy: policy,
    });

    const stage1Groups = stage1Rows.filter(
      (row): row is TimelineRequestTurnGroupRowData => row.kind === "request-turn-group",
    );
    expect(stage1Groups.map((group) => group.id)).toEqual([`request-turn-group:${runId}`]);
    expect(stage1Groups[0]?.hops).toHaveLength(2);
    expect(stage1Groups[0]?.items).toHaveLength(3);
    expect(stage1Groups[0]?.items?.some((item) => item.kind === "commentary")).toBe(true);
    expect(stage1Rows.some((row) => row.kind === "message" && row.id === "hop0-commentary")).toBe(
      false,
    );

    const stage2Entries: TimelineEntry[] = [
      ...stage1Entries.slice(0, -1),
      makeTimelineWorkEntry({
        id: "hop3-done",
        createdAt: "2026-04-01T10:00:06.000Z",
        label: "Ran command",
        tone: "tool",
        entry: {
          id: "hop3-live",
          runId,
          command: "vp lint",
          itemType: "command_execution",
          toolLifecycleStatus: "completed",
        },
      }),
      makeTimelineMessageEntry({
        id: "hop4-streaming-reply",
        role: "assistant",
        text: "正在输出下一段播报或回复……",
        createdAt: "2026-04-01T10:00:08.000Z",
        runId: runId,
        updatedAt: "2026-04-01T10:00:08.200Z",
        streaming: true,
      }),
    ];

    const stage2Rows = deriveMessagesTimelineRows({
      ...baseInput(stage2Entries),
      isWorking: true,
      runningRunId: runId,
      latestRun: {
        runId,
        status: "running",
        startedAt: "2026-04-01T10:00:00.000Z",
        completedAt: null,
        turnEnded: false,
      },
      sessionRequests: [
        ...sessionRequests,
        makeRequest("2026-04-01T10:00:06.800Z", { outputTokens: 55 }),
      ],
      detailPolicy: policy,
    });

    const stage2Groups = stage2Rows.filter(
      (row): row is TimelineRequestTurnGroupRowData => row.kind === "request-turn-group",
    );
    expect(stage2Groups.map((group) => group.id)).toEqual([`request-turn-group:${runId}`]);
    expect(stage2Groups[0]?.hops.length).toBeGreaterThanOrEqual(3);
  });

  it("splits distinct providerTurnId hops within <450ms and prevents an outliving background inProgress command from swallowing subsequent tool hops", () => {
    const fixture = makeStreamingTimelineFixture();
    const source = fixture.visibleTurnItems[0]!;
    const runId = RunId.make("run-bg-and-provider-turn");
    const pt1 = ProviderTurnId.make("pt-1");
    const pt2 = ProviderTurnId.make("pt-2");
    const mkItem = projectedTurnItemFactory({
      source,
      runId,
      threadId: ThreadId.make("thread-bg-pt"),
    });

    const visibleItems: OrchestrationV2ProjectedTurnItem[] = [
      mkItem(1, {
        id: TurnItemId.make("bg-daemon"),
        type: "command_execution",
        input: "pnpm dev",
        providerTurnId: pt1,
        status: "running",
        startedAt: utc("2026-04-01T10:00:01.000Z"),
        completedAt: null,
        updatedAt: utc("2026-04-01T10:00:01.100Z"),
      }),
      mkItem(2, {
        id: TurnItemId.make("bg-sibling-read"),
        type: "dynamic_tool",
        toolName: "read_file",
        input: { path: "package.json" },
        output: "{}",
        providerTurnId: pt1,
        status: "completed",
        startedAt: utc("2026-04-01T10:00:01.080Z"),
        completedAt: utc("2026-04-01T10:00:01.200Z"),
        updatedAt: utc("2026-04-01T10:00:01.200Z"),
      }),
      mkItem(3, {
        id: TurnItemId.make("bg-hop2-tool"),
        type: "dynamic_tool",
        toolName: "read_file",
        input: { path: "tsconfig.json" },
        output: "{}",
        providerTurnId: pt1,
        status: "completed",
        startedAt: utc("2026-04-01T10:00:03.000Z"),
        completedAt: utc("2026-04-01T10:00:03.200Z"),
        updatedAt: utc("2026-04-01T10:00:03.200Z"),
      }),
      mkItem(4, {
        id: TurnItemId.make("bg-hop3-pt2"),
        type: "dynamic_tool",
        toolName: "read_file",
        input: { path: "vite.config.ts" },
        output: "{}",
        providerTurnId: pt2,
        status: "completed",
        startedAt: utc("2026-04-01T10:00:03.300Z"),
        completedAt: utc("2026-04-01T10:00:03.450Z"),
        updatedAt: utc("2026-04-01T10:00:03.450Z"),
      }),
    ];

    const rows = deriveMessagesTimelineRows({
      ...baseInput([
        userEntry("user-bg-pt", "Start server and inspect configs", 0),
        ...entriesFromVisibleTurnItems(visibleItems),
      ]),
      isWorking: true,
      runningRunId: runId,
      detailPolicy: resolveTimelineDetailPolicy({
        timelineProcessMode: "grouped",
        timelineRequestCards: true,
      }),
    });

    const runningHop = rows.find(
      (row): row is TimelineRequestHopRowData =>
        row.kind === "request-hop" && row.id === "request-hop:bg-daemon",
    );
    const settledGroup = rows.find(
      (row): row is TimelineRequestTurnGroupRowData => row.kind === "request-turn-group",
    );
    expect(runningHop?.tools.map((tool) => tool.id)).toEqual(["bg-daemon", "bg-sibling-read"]);
    expect(settledGroup?.hops.map((hop) => hop.id)).toEqual([
      "request-hop:bg-hop2-tool",
      "request-hop:bg-hop3-pt2",
    ]);
  });

  it("pairs sparse/surplus sessionRequests causally and scopes quiet hidden-hop rollups + inference duration without cross-steer leaks", () => {
    const fixture = makeStreamingTimelineFixture();
    const source = fixture.visibleTurnItems[0]!;
    const threadId = ThreadId.make("thread-usage-seams");
    const mkItem = (runId: RunId, ordinal: number, item: ProjectedTurnItemSeed) =>
      makeProjectedTurnItem({ source, threadId, runId, ordinal, item });

    // 1. Sparse requests (< surfaceSpans): 1 LLM request split across detached commentary + 1 later hop at +15s
    const sparseRun = RunId.make("run-sparse-split");
    const sparseRows = deriveMessagesTimelineRows({
      ...baseInput([
        userEntry("u-sparse", "Split commentary hop", 0),
        ...entriesFromVisibleTurnItems([
          mkItem(sparseRun, 1, {
            id: TurnItemId.make("sp-thought"),
            type: "reasoning",
            text: "Plan step 1",
            status: "completed",
            startedAt: utc("2026-04-01T10:00:01.000Z"),
            completedAt: utc("2026-04-01T10:00:01.400Z"),
            updatedAt: utc("2026-04-01T10:00:01.400Z"),
          }),
          mkItem(sparseRun, 2, {
            id: TurnItemId.make("sp-commentary"),
            type: "assistant_message",
            text: "Checking step 1.",
            status: "completed",
            startedAt: utc("2026-04-01T10:00:01.400Z"),
            completedAt: utc("2026-04-01T10:00:01.500Z"),
            updatedAt: utc("2026-04-01T10:00:01.500Z"),
          }),
          mkItem(sparseRun, 3, {
            id: TurnItemId.make("sp-tool-1"),
            type: "file_change",
            fileName: "apps/web/src/one.ts",
            status: "completed",
            startedAt: utc("2026-04-01T10:00:01.600Z"),
            completedAt: utc("2026-04-01T10:00:02.000Z"),
            updatedAt: utc("2026-04-01T10:00:02.000Z"),
          }),
          mkItem(sparseRun, 4, {
            id: TurnItemId.make("sp-tool-2"),
            type: "file_change",
            fileName: "apps/web/src/two.ts",
            status: "completed",
            startedAt: utc("2026-04-01T10:00:15.000Z"),
            completedAt: utc("2026-04-01T10:00:16.000Z"),
            updatedAt: utc("2026-04-01T10:00:16.000Z"),
          }),
          mkItem(sparseRun, 5, {
            id: TurnItemId.make("sp-final"),
            type: "assistant_message",
            text: "Done.",
            status: "completed",
            startedAt: utc("2026-04-01T10:00:17.000Z"),
            completedAt: utc("2026-04-01T10:00:17.200Z"),
            updatedAt: utc("2026-04-01T10:00:17.200Z"),
          }),
        ]),
      ]),
      detailPolicy: resolveTimelineDetailPolicy({
        timelineProcessMode: "grouped",
        timelineRequestCards: true,
      }),
      sessionRequests: [
        makeRequest("2026-04-01T10:00:02.000Z", { outputTokens: 120, costUsd: 0.04 }),
        makeRequest("2026-04-01T10:00:16.000Z", { outputTokens: 260, costUsd: 0.09 }),
      ],
    });
    const sparsePostCommentaryGroup = sparseRows.find(
      (row): row is TimelineRequestTurnGroupRowData =>
        row.kind === "request-turn-group" && row.id === `request-turn-group:${sparseRun}:part:1`,
    );
    expect(sparsePostCommentaryGroup?.hops.map((hop) => [hop.id, hop.usage?.costUsd])).toEqual([
      ["request-hop:sp-tool-1", 0.04],
      ["request-hop:sp-tool-2", 0.09],
    ]);

    // 2. Surplus requests (> usageSpans) with sub-second hop gap: Hop 2 at 2.5s must not steal Hop 1's 1.95s request
    const surplusRun = RunId.make("run-surplus-subsec");
    const surplusRows = deriveMessagesTimelineRows({
      ...baseInput([
        userEntry("u-surplus", "Sub-second hop gap", 0),
        ...entriesFromVisibleTurnItems([
          mkItem(surplusRun, 1, {
            id: TurnItemId.make("sr-hop1"),
            type: "file_change",
            fileName: "apps/web/src/h1.ts",
            status: "completed",
            startedAt: utc("2026-04-01T10:00:01.000Z"),
            completedAt: utc("2026-04-01T10:00:02.000Z"),
            updatedAt: utc("2026-04-01T10:00:02.000Z"),
          }),
          mkItem(surplusRun, 2, {
            id: TurnItemId.make("sr-hop2"),
            type: "file_change",
            fileName: "apps/web/src/h2.ts",
            status: "completed",
            startedAt: utc("2026-04-01T10:00:02.500Z"),
            completedAt: utc("2026-04-01T10:00:04.000Z"),
            updatedAt: utc("2026-04-01T10:00:04.000Z"),
          }),
        ]),
      ]),
      detailPolicy: resolveTimelineDetailPolicy({
        timelineProcessMode: "grouped",
        timelineRequestCards: true,
      }),
      sessionRequests: [
        makeRequest("2026-04-01T10:00:01.400Z", { costUsd: 0.03 }),
        makeRequest("2026-04-01T10:00:01.950Z", { costUsd: 0.05 }),
        makeRequest("2026-04-01T10:00:03.900Z", { costUsd: 0.07 }),
      ],
    });
    const surplusGroup = surplusRows.find(
      (row): row is TimelineRequestTurnGroupRowData => row.kind === "request-turn-group",
    );
    expect(surplusGroup?.hops[0]?.usage?.costUsd).toBeCloseTo(0.08, 4);
    expect(surplusGroup?.hops[1]?.usage?.costUsd).toBeCloseTo(0.07, 4);

    // 3. Quiet preset across user steer: pre-steer hidden read stays in pre-steer group; post-steer hidden thought preserves true duration
    const steerRun = RunId.make("run-quiet-steer");
    const steerRows = deriveMessagesTimelineRows({
      ...baseInput([
        userEntry("u-steer-start", "Refactor files", 0),
        ...entriesFromVisibleTurnItems([
          mkItem(steerRun, 1, {
            id: TurnItemId.make("st-pre-edit"),
            type: "file_change",
            fileName: "apps/web/src/pre.ts",
            status: "completed",
            startedAt: utc("2026-04-01T10:00:01.000Z"),
            completedAt: utc("2026-04-01T10:00:02.000Z"),
            updatedAt: utc("2026-04-01T10:00:02.000Z"),
          }),
          mkItem(steerRun, 2, {
            id: TurnItemId.make("st-pre-read"),
            type: "dynamic_tool",
            toolName: "read_file",
            input: { path: "apps/web/src/pre.ts" },
            output: "ok",
            status: "completed",
            startedAt: utc("2026-04-01T10:00:03.000Z"),
            completedAt: utc("2026-04-01T10:00:04.000Z"),
            updatedAt: utc("2026-04-01T10:00:04.000Z"),
          }),
        ]),
        makeTimelineMessageEntry({
          id: "u-mid-steer",
          role: "user",
          text: "Also update post.ts",
          createdAt: "2026-04-01T10:00:05.000Z",
          message: { inputIntent: "steer" },
        }),
        ...entriesFromVisibleTurnItems([
          mkItem(steerRun, 4, {
            id: TurnItemId.make("st-post-thought"),
            type: "reasoning",
            text: "Long reasoning before edit",
            status: "completed",
            startedAt: utc("2026-04-01T10:00:06.000Z"),
            completedAt: utc("2026-04-01T10:00:13.500Z"),
            updatedAt: utc("2026-04-01T10:00:13.500Z"),
          }),
          mkItem(steerRun, 5, {
            id: TurnItemId.make("st-post-edit"),
            type: "file_change",
            fileName: "apps/web/src/post.ts",
            status: "completed",
            startedAt: utc("2026-04-01T10:00:13.500Z"),
            completedAt: utc("2026-04-01T10:00:14.000Z"),
            updatedAt: utc("2026-04-01T10:00:14.000Z"),
          }),
        ]),
      ]),
      detailPolicy: resolveTimelineDetailPolicy({
        timelineProcessMode: "grouped",
        timelineRequestCards: true,
      }),
      sessionRequests: [
        makeRequest("2026-04-01T10:00:02.000Z", { costUsd: 0.04 }),
        makeRequest("2026-04-01T10:00:04.000Z", { costUsd: 0.02 }),
        makeRequest("2026-04-01T10:00:14.000Z", { outputTokens: 400, costUsd: 0.11 }),
      ],
    });
    const quietSteerGroups = steerRows.filter(
      (row): row is TimelineRequestTurnGroupRowData => row.kind === "request-turn-group",
    );
    expect(quietSteerGroups).toHaveLength(2);
    expect(quietSteerGroups[0]?.totalCostUsd).toBeCloseTo(0.06, 4);
    expect(quietSteerGroups[0]?.exactRequestCount).toBe(2);
    expect(quietSteerGroups[1]?.totalCostUsd).toBeCloseTo(0.11, 4);
    expect(quietSteerGroups[1]?.hops[0]?.inferenceDurationSec).toBeCloseTo(8.0, 2);

    // 4. Rapid queued follow-up turn (< 1.5s after Turn 1 finishes): Turn 2 must not steal Turn 1's final request
    const rapidRun1 = RunId.make("run-rapid-t1");
    const rapidRun2 = RunId.make("run-rapid-t2");
    const rapidRows = deriveMessagesTimelineRows({
      ...baseInput([
        userEntry("u-rapid-1", "First turn", 0),
        ...entriesFromVisibleTurnItems([
          mkItem(rapidRun1, 1, {
            id: TurnItemId.make("rapid-t1-edit"),
            type: "file_change",
            fileName: "apps/web/src/t1.ts",
            status: "completed",
            startedAt: utc("2026-04-01T10:00:01.000Z"),
            completedAt: utc("2026-04-01T10:00:04.000Z"),
            updatedAt: utc("2026-04-01T10:00:04.000Z"),
          }),
        ]),
        makeTimelineMessageEntry({
          id: "u-rapid-2",
          role: "user",
          text: "Immediate queued follow-up 800ms later",
          createdAt: "2026-04-01T10:00:04.800Z",
        }),
        ...entriesFromVisibleTurnItems([
          mkItem(rapidRun2, 2, {
            id: TurnItemId.make("rapid-t2-edit"),
            type: "file_change",
            fileName: "apps/web/src/t2.ts",
            status: "completed",
            startedAt: utc("2026-04-01T10:00:05.000Z"),
            completedAt: utc("2026-04-01T10:00:07.000Z"),
            updatedAt: utc("2026-04-01T10:00:07.000Z"),
          }),
        ]),
      ]),
      detailPolicy: resolveTimelineDetailPolicy({
        timelineProcessMode: "grouped",
        timelineRequestCards: true,
      }),
      sessionRequests: [
        makeRequest("2026-04-01T10:00:04.000Z", { costUsd: 0.05 }),
        makeRequest("2026-04-01T10:00:07.000Z", { costUsd: 0.08 }),
      ],
    });
    const rapidGroups = rapidRows.filter(
      (row): row is TimelineRequestTurnGroupRowData => row.kind === "request-turn-group",
    );
    expect(rapidGroups.map((group) => [group.runId, group.totalCostUsd])).toEqual([
      [rapidRun1, 0.05],
      [rapidRun2, 0.08],
    ]);
  });
});

describe("capsule 3-tier processMode projection (grouped / expanded / full)", () => {
  it("groups settled hops only in grouped mode, unwraps with defaultExpanded cards in expanded/full, and toggles inner block default collapse only in full", () => {
    const fixture = makeStreamingTimelineFixture();
    const source = fixture.visibleTurnItems[0]!;
    const runId = RunId.make("run-capsule-3tier");
    const mkProjected = projectedTurnItemFactory({ source, runId });

    const timelineEntries: TimelineEntry[] = [
      makeTimelineMessageEntry({
        id: "user-3tier",
        role: "user",
        text: "Check capsule 3 tiers",
        createdAt: "2026-04-01T10:00:00.000Z",
      }),
      ...entriesFromVisibleTurnItems([
        mkProjected(1, {
          id: TurnItemId.make("tier-thought"),
          type: "reasoning",
          text: "Reasoning body",
          startedAt: utc("2026-04-01T10:00:01.000Z"),
          completedAt: utc("2026-04-01T10:00:02.000Z"),
          updatedAt: utc("2026-04-01T10:00:02.000Z"),
        }),
        mkProjected(2, {
          id: TurnItemId.make("tier-shell"),
          type: "command_execution",
          input: "echo hi",
          output: "hi",
          exitCode: 0,
          startedAt: utc("2026-04-01T10:00:02.100Z"),
          completedAt: utc("2026-04-01T10:00:02.500Z"),
          updatedAt: utc("2026-04-01T10:00:02.500Z"),
        }),
        mkProjected(3, {
          id: TurnItemId.make("tier-final"),
          type: "assistant_message",
          text: "Done.",
          startedAt: utc("2026-04-01T10:00:03.000Z"),
          completedAt: utc("2026-04-01T10:00:03.200Z"),
          updatedAt: utc("2026-04-01T10:00:03.200Z"),
        }),
      ]),
    ];

    const deriveFor = (mode: "grouped" | "expanded" | "full") =>
      deriveMessagesTimelineRows(
        makeMessagesTimelineRowsInput(timelineEntries, {
          detailPolicy: resolveTimelineDetailPolicy({
            timelineProcessMode: mode,
            timelineRequestCards: true,
          }),
        }),
      );

    const groupedRows = deriveFor("grouped");
    expect(groupedRows.map((row) => row.kind)).toEqual([
      "message",
      "request-turn-group",
      "message",
    ]);
    const groupedGroup = groupedRows[1] as TimelineRequestTurnGroupRowData;
    expect(groupedGroup.hops[0]?.defaultExpanded).toBe(false);
    expect(groupedGroup.hops[0]?.blocks.every((b) => b.policy.collapsed)).toBe(true);

    const expandedRows = deriveFor("expanded");
    expect(expandedRows.map((row) => row.kind)).toEqual(["message", "request-hop", "message"]);
    const expandedHop = expandedRows[1] as TimelineRequestHopRowData;
    expect(expandedHop.defaultExpanded).toBe(true);
    expect(expandedHop.blocks.every((b) => b.policy.collapsed)).toBe(true);

    const fullRows = deriveFor("full");
    expect(fullRows.map((row) => row.kind)).toEqual(["message", "request-hop", "message"]);
    const fullHop = fullRows[1] as TimelineRequestHopRowData;
    expect(fullHop.defaultExpanded).toBe(true);
    expect(fullHop.blocks.every((b) => !b.policy.collapsed)).toBe(true);
  });
});
