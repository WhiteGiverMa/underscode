import { type LegendListRef } from "@legendapp/list/react";
import { MessageId, RunId, TurnItemId, type UsageSessionRequest } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { createRef, useRef, useState, type ComponentProps } from "react";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { cdp, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { observeResize } from "~/lib/observeResize";
import { act, render } from "../../../test/render";
import { persistClientSettingsPatch } from "../../hooks/useSettings";
import { makeTimelinePropsFixture, setTimelineTestSettings } from "../../../test/timelineHarness";
import type { TimelineEntry } from "../../session-logic";
import {
  entriesFromVisibleTurnItems,
  makeProjectedTurnItem,
  makeStreamingTimelineFixture,
  makeTimelineMessageEntry,
  makeUsageSessionRequest,
  projectedTurnItemFactory,
  type ProjectedTurnItemSeed,
} from "../../test-fixtures";
import { MessagesTimeline } from "./MessagesTimeline";
import { TimelineRequestTurnGroupRow } from "./TimelineRequestHopRow";
import type { TimelineRequestTurnGroupRowData } from "./TimelineRequestHop.logic";
import { TimelineRowCtx } from "./timelineRowContext";
import { useTimelineFollow } from "./useTimelineFollow";

function utc(iso: string): DateTime.Utc {
  return DateTime.makeUnsafe(iso);
}

function baseProps(): Omit<ComponentProps<typeof MessagesTimeline>, "timelineEntries"> {
  return makeTimelinePropsFixture({
    resolvedTheme: "dark",
    workspaceRoot: "E:/dev/T3Code/source",
    citationRequest: null,
    onCiteAssistantText: () => false,
    onReplyToResponse: () => false,
    onUseArtifactTemplate: () => {},
    skills: [],
  });
}

function makeRequestHopTimeline(): {
  readonly timelineEntries: TimelineEntry[];
  readonly sessionRequests: UsageSessionRequest[];
} {
  const fixture = makeStreamingTimelineFixture();
  const source = fixture.visibleTurnItems[0]!;
  const runPast = RunId.make("run-hop-past");
  const runLatest = RunId.make("run-hop-latest");

  const mkProjected = (runId: RunId, ordinal: number, item: ProjectedTurnItemSeed) =>
    makeProjectedTurnItem({ source, runId, ordinal, item });

  const pastItems = entriesFromVisibleTurnItems([
    mkProjected(runPast, 1, {
      id: TurnItemId.make("past-read"),
      type: "dynamic_tool",
      toolName: "read_file",
      input: { path: "E:/dev/T3Code/source/apps/server/src/usage/UsageService.ts" },
      output: "export class UsageService {}",
      startedAt: utc("2026-04-01T09:59:02.000Z"),
      completedAt: utc("2026-04-01T09:59:02.200Z"),
      updatedAt: utc("2026-04-01T09:59:02.200Z"),
    }),
    mkProjected(runPast, 2, {
      id: TurnItemId.make("past-reply"),
      type: "assistant_message",
      text: "上一轮历史回复保留在画布外。",
      startedAt: utc("2026-04-01T09:59:03.000Z"),
      completedAt: utc("2026-04-01T09:59:04.400Z"),
      updatedAt: utc("2026-04-01T09:59:04.400Z"),
    }),
  ]);

  const latestItems = entriesFromVisibleTurnItems([
    mkProjected(runLatest, 3, {
      id: TurnItemId.make("hop1-thought"),
      type: "reasoning",
      title: null,
      text: "Let's inspect apps/server/src/usage/sessionUsage.ts and usageAggregation.ts.\nVerify records count.",
      startedAt: utc("2026-04-01T10:00:01.000Z"),
      completedAt: utc("2026-04-01T10:00:08.500Z"),
      updatedAt: utc("2026-04-01T10:00:08.500Z"),
    }),
    mkProjected(runLatest, 4, {
      id: TurnItemId.make("hop1-read"),
      type: "dynamic_tool",
      toolName: "read_file",
      input: { path: "E:/dev/T3Code/source/apps/server/src/usage/sessionUsage.ts" },
      output: "export function summarizeSessionUsage() {}",
      startedAt: utc("2026-04-01T10:00:09.000Z"),
      completedAt: utc("2026-04-01T10:00:09.200Z"),
      updatedAt: utc("2026-04-01T10:00:09.200Z"),
    }),
    mkProjected(runLatest, 5, {
      id: TurnItemId.make("hop2-edit"),
      type: "file_change",
      fileName: "E:/dev/T3Code/source/packages/contracts/src/usage.ts",
      diffStr: "@@ -1,2 +1,4 @@\n-old\n+new1\n+new2\n+new3",
      additions: 3,
      deletions: 1,
      startedAt: utc("2026-04-01T10:00:13.200Z"),
      completedAt: utc("2026-04-01T10:00:13.300Z"),
      updatedAt: utc("2026-04-01T10:00:13.300Z"),
    }),
    mkProjected(runLatest, 6, {
      id: TurnItemId.make("hop3-thought"),
      type: "reasoning",
      title: null,
      text: "**定位汇总遗漏字段**\n只需在 `summarizeSessionUsage` 保留逐跳明细。",
      startedAt: utc("2026-04-01T10:00:14.000Z"),
      completedAt: utc("2026-04-01T10:00:15.200Z"),
      updatedAt: utc("2026-04-01T10:00:15.200Z"),
    }),
    mkProjected(runLatest, 7, {
      id: TurnItemId.make("hop3-reply"),
      type: "assistant_message",
      text: "已在 `summarizeSessionUsage` 返回体补齐 `requests` 逐跳明细。",
      startedAt: utc("2026-04-01T10:00:15.300Z"),
      completedAt: utc("2026-04-01T10:00:16.300Z"),
      updatedAt: utc("2026-04-01T10:00:16.300Z"),
    }),
  ]);

  const timelineEntries: TimelineEntry[] = [
    makeTimelineMessageEntry({
      id: "user-0",
      role: "user",
      text: "先读一下 UsageService。",
      createdAt: "2026-04-01T09:59:00.000Z",
    }),
    ...pastItems,
    makeTimelineMessageEntry({
      id: "user-1",
      role: "user",
      text: "排查一下 session 聚合为什么丢了请求次数。",
      createdAt: "2026-04-01T10:00:00.000Z",
    }),
    ...latestItems,
  ];

  const sessionRequests: UsageSessionRequest[] = [
    makeUsageSessionRequest({
      timestampMs: Date.parse("2026-04-01T09:59:02.000Z"),
      totals: { uncachedInputTokens: 32_000, outputTokens: 120 },
      costUsd: 0.04,
    }),
    makeUsageSessionRequest({
      timestampMs: Date.parse("2026-04-01T09:59:04.400Z"),
      totals: { uncachedInputTokens: 400, cachedInputTokens: 32_000, outputTokens: 180 },
      costUsd: 0.02,
    }),
    makeUsageSessionRequest({
      timestampMs: Date.parse("2026-04-01T10:00:09.000Z"),
      totals: {
        uncachedInputTokens: 300,
        cacheCreationTokens: 42_800,
        outputTokens: 390,
        reasoningTokens: 210,
      },
      costUsd: 0.171,
    }),
    makeUsageSessionRequest({
      timestampMs: Date.parse("2026-04-01T10:00:13.200Z"),
      totals: {
        uncachedInputTokens: 2_200,
        cachedInputTokens: 42_800,
        cacheCreationTokens: 2_400,
        outputTokens: 210,
      },
      costUsd: 0.038,
    }),
    makeUsageSessionRequest({
      timestampMs: Date.parse("2026-04-01T10:00:16.300Z"),
      totals: {
        uncachedInputTokens: 3_800,
        cachedInputTokens: 45_200,
        outputTokens: 275,
        reasoningTokens: 95,
      },
      costUsd: 0.029,
    }),
  ];

  return { timelineEntries, sessionRequests };
}

describe("TimelineRequestHopRow", () => {
  it("folds settled turns by default, renders compact single-line capsule disclosures without context spam when collapsed, and reveals full blocks + usage footer when expanded in zh locale", async () => {
    document.documentElement.classList.add("dark");
    onTestFinished(() => {
      document.documentElement.classList.remove("dark");
    });

    const { timelineEntries, sessionRequests } = makeRequestHopTimeline();

    const host = document.createElement("div");
    host.style.width = "760px";
    host.style.height = "980px";

    setTimelineTestSettings({
      processMode: "grouped",
      requestCards: true,
    });
    await using screen = await render(
      <MessagesTimeline
        {...baseProps()}
        sessionRequests={sessionRequests}
        timelineEntries={timelineEntries}
      />,
      { container: host, locale: "zh" },
    );

    // 1. Both past and settled latest turns default to collapsed request-turn-group rows
    // while both terminal replies remain visible on the canvas (and no ghost card for past-reply)
    await expect.element(screen.getByText("上一轮历史回复保留在画布外。")).toBeInTheDocument();
    await expect.element(screen.getByText(/返回体补齐/)).toBeInTheDocument();

    const turnGroups = Array.from(
      screen.container.querySelectorAll<HTMLElement>("[data-request-turn-group-id]"),
    );
    expect(turnGroups).toHaveLength(2);
    const pastFoldBtn = turnGroups[0]!.querySelector<HTMLButtonElement>(".request-turn-fold-bar")!;
    const latestFoldBtn =
      turnGroups[1]!.querySelector<HTMLButtonElement>(".request-turn-fold-bar")!;
    expect(pastFoldBtn.getAttribute("aria-expanded")).toBe("false");
    expect(pastFoldBtn.textContent).toContain("已工作");
    expect(pastFoldBtn.textContent).toContain("1 次请求");
    expect(pastFoldBtn.textContent).toContain("1 次工具调用");
    expect(pastFoldBtn.querySelectorAll(".request-turn-fold-icon")).toHaveLength(2);
    expect(pastFoldBtn.textContent).toContain("$0.040");
    const replyUsage = screen.container.querySelectorAll("[data-flat-turn-usage]");
    expect(replyUsage).toHaveLength(1);
    expect(replyUsage[0]?.textContent).toContain("$0.020");
    expect(latestFoldBtn.getAttribute("aria-expanded")).toBe("false");
    expect(latestFoldBtn.textContent).toContain("3 次请求");
    expect(latestFoldBtn.textContent).toContain("2 次工具调用");

    // Zero hop cards or "上下文" tokens mounted while turn groups are collapsed
    expect(screen.container.querySelectorAll("[data-request-hop-id]")).toHaveLength(0);
    expect(screen.container.textContent).not.toContain("上下文");

    // 2. Opening the latest turn group mounts 3 compact single-line collapsed capsules
    await userEvent.click(latestFoldBtn);
    await expect
      .poll(() => screen.container.querySelectorAll<HTMLElement>("[data-request-hop-id]").length)
      .toBe(3);

    const cards = Array.from(
      screen.container.querySelectorAll<HTMLElement>("[data-request-hop-id]"),
    );
    const firstCard = cards[0]!;
    const secondCard = cards[1]!;
    const thirdCard = cards[2]!;

    // Collapsed capsules hide context/usage spam and stay within compact single-line height (~28-32px)
    expect(screen.container.textContent).not.toContain("上下文");
    expect(screen.container.querySelector('[data-hop-channel="ctx"]')).toBeNull();
    const firstSummaryBtn = firstCard.querySelector<HTMLButtonElement>(".request-hop-summary-bar")!;
    expect(firstSummaryBtn.getAttribute("aria-expanded")).toBe("false");
    expect(firstSummaryBtn.textContent).toContain("已思考");
    expect(
      firstSummaryBtn.querySelector('[data-request-hop-timestamp="true"]')?.textContent?.trim(),
    ).toBeTruthy();
    expect(firstSummaryBtn.textContent).not.toContain("8.2s");
    const collapsedHeight = firstCard.getBoundingClientRect().height;
    expect(collapsedHeight).toBeGreaterThanOrEqual(26);
    expect(collapsedHeight).toBeLessThanOrEqual(34);

    // Final reply remains outside the hop cards on native canvas
    expect(firstCard.textContent).not.toContain("返回体补齐");
    expect(thirdCard.textContent).not.toContain("返回体补齐");

    // 3. Expanding a capsule reveals 100% full blocks + complete RequestHopFooter with zero info loss
    await userEvent.click(firstSummaryBtn);
    expect(firstSummaryBtn.getAttribute("aria-expanded")).toBe("true");
    await expect.element(screen.getByText("上下文").first()).toBeInTheDocument();

    const toolTarget = firstCard.querySelector<HTMLElement>(".request-hop-tool-target")!;
    expect(toolTarget.classList.contains("font-mono")).toBe(false);

    // Expand nested thought inside the expanded capsule
    const firstThoughtBtn = firstCard.querySelector<HTMLButtonElement>(".request-hop-item")!;
    expect(firstThoughtBtn.getAttribute("aria-expanded")).toBe("false");
    expect(firstCard.querySelector(".request-hop-thought-body")).toBeNull();
    await userEvent.click(firstThoughtBtn);
    expect(firstThoughtBtn.getAttribute("aria-expanded")).toBe("true");
    await expect.element(screen.getByText("思考过程")).toBeInTheDocument();

    // Expand second capsule and verify footer semantic channels + detail drawer
    const secondSummaryBtn = secondCard.querySelector<HTMLButtonElement>(
      ".request-hop-summary-bar",
    )!;
    await userEvent.click(secondSummaryBtn);
    const secondFooterBtn = secondCard.querySelector<HTMLButtonElement>(".request-hop-foot-row")!;
    expect(secondFooterBtn.getAttribute("aria-expanded")).toBe("false");
    const footerChannels = Array.from(
      secondFooterBtn.querySelectorAll<HTMLElement>("[data-hop-channel]"),
      (element) => element.dataset.hopChannel,
    );
    expect(footerChannels).toEqual(["ctx", "read", "write", "out", "cost", "tps"]);
    await userEvent.click(secondFooterBtn);
    expect(secondFooterBtn.getAttribute("aria-expanded")).toBe("true");
    await expect.element(screen.getByText("未缓存新增").first()).toBeInTheDocument();
    expect(secondCard.textContent).toContain("claude-opus-4-6");
  });

  it("lets the first user click collapse a revealed turn group until the reveal nonce changes", async () => {
    const row: TimelineRequestTurnGroupRowData = {
      kind: "request-turn-group",
      id: "request-turn-group:run-reveal",
      createdAt: "2026-04-01T10:00:00.000Z",
      runId: RunId.make("run-reveal"),
      hops: [],
      totalDurationSec: 1,
      requestCount: 0,
      stepCount: 0,
      totalOutputTokens: 0,
      totalCostUsd: null,
      partialCost: false,
      hasCacheMiss: false,
      revealNonce: 1,
    };
    const view = (revealNonce: number) => (
      <TimelineRowCtx
        value={
          {
            onToggleWorkEntry: () => {},
          } as never
        }
      >
        <TimelineRequestTurnGroupRow row={{ ...row, revealNonce }} />
      </TimelineRowCtx>
    );
    await using screen = await render(view(1), { locale: "en" });
    const button = screen.container.querySelector<HTMLButtonElement>(".request-turn-fold-bar")!;
    expect(button.getAttribute("aria-expanded")).toBe("true");

    await userEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");

    await screen.rerender(view(1));
    expect(button.getAttribute("aria-expanded")).toBe("false");

    await screen.rerender(view(2));
    expect(button.getAttribute("aria-expanded")).toBe("true");
  });

  it("folds completed hops in a live turn while rendering the active hop as a single-line capsule with inline live timer", async () => {
    const fixture = makeStreamingTimelineFixture();
    const source = fixture.visibleTurnItems[0]!;
    const runId = RunId.make("run-live-browser");

    const mkProjected = projectedTurnItemFactory({
      source,
      runId,
      deriveAssistantMessageId: false,
    });

    const timelineEntries: TimelineEntry[] = [
      makeTimelineMessageEntry({
        id: "user-live-b",
        role: "user",
        text: "执行测试并实时跟踪",
        createdAt: "2026-04-01T10:00:00.000Z",
      }),
      ...entriesFromVisibleTurnItems([
        mkProjected(1, {
          id: TurnItemId.make("done-read"),
          type: "dynamic_tool",
          toolName: "read_file",
          input: { path: "E:/dev/T3Code/source/apps/web/src/index.css" },
          output: "ok",
          startedAt: utc("2026-04-01T10:00:01.000Z"),
          completedAt: utc("2026-04-01T10:00:01.500Z"),
          updatedAt: utc("2026-04-01T10:00:01.500Z"),
        }),
        mkProjected(2, {
          id: TurnItemId.make("live-cmd"),
          type: "command_execution",
          status: "running",
          input: "vp test run",
          output: "",
          startedAt: utc("2026-04-01T10:00:03.500Z"),
          completedAt: null,
          updatedAt: utc("2026-04-01T10:00:04.000Z"),
        }),
      ]),
    ];

    const host = document.createElement("div");
    host.style.width = "760px";
    host.style.height = "980px";

    setTimelineTestSettings({ processMode: "grouped", requestCards: true });

    const props = baseProps();
    const view = (entries: TimelineEntry[]) => (
      <MessagesTimeline
        {...props}
        isWorking
        runningRunId={runId}
        activeTurnStartedAt="2026-04-01T10:00:00.000Z"
        latestRun={{
          runId,
          status: "running",
          startedAt: "2026-04-01T10:00:00.000Z",
          completedAt: null,
          turnEnded: false,
        }}
        timelineEntries={entries}
      />
    );
    await using screen = await render(view(timelineEntries), { container: host, locale: "zh" });

    // Completed earlier hop is folded into request-turn-group
    const turnGroups = screen.container.querySelectorAll<HTMLElement>(
      "[data-request-turn-group-id]",
    );
    expect(turnGroups).toHaveLength(1);
    const foldBtn = turnGroups[0]!.querySelector<HTMLButtonElement>(".request-turn-fold-bar")!;
    expect(foldBtn.getAttribute("aria-expanded")).toBe("false");

    // Only the 1 currently active hop is mounted inline, in compact single-line collapsed state
    const activeCards = screen.container.querySelectorAll<HTMLElement>("[data-request-hop-id]");
    expect(activeCards).toHaveLength(1);
    const activeCard = activeCards[0]!;
    const activeSummaryBar = activeCard.querySelector<HTMLButtonElement>(
      ".request-hop-summary-bar",
    )!;
    expect(activeSummaryBar.getAttribute("aria-expanded")).toBe("false");
    expect(activeCard.getBoundingClientRect().height).toBeLessThanOrEqual(34);
    const liveTime = activeSummaryBar.querySelector<HTMLElement>(".request-hop-live-time")!;
    expect(liveTime).not.toBeNull();
    expect(liveTime.textContent).toMatch(/^\d+s$/);

    // The last explicit action wins even if this parent already had a closed override.
    await userEvent.click(foldBtn);
    await userEvent.click(foldBtn);
    await userEvent.click(activeSummaryBar);
    expect(foldBtn.getAttribute("aria-expanded")).toBe("false");
    const settled = [
      ...timelineEntries.slice(0, -1),
      ...entriesFromVisibleTurnItems([
        mkProjected(2, {
          id: TurnItemId.make("live-cmd"),
          type: "command_execution",
          input: "vp test run",
          output: "passed",
          startedAt: utc("2026-04-01T10:00:03.500Z"),
          completedAt: utc("2026-04-01T10:00:05.000Z"),
          updatedAt: utc("2026-04-01T10:00:05.000Z"),
        }),
      ]),
    ];
    await screen.rerender(view(settled));
    expect(foldBtn.getAttribute("aria-expanded")).toBe("true");
    expect(
      host
        .querySelector('[data-request-hop-id="request-hop:live-cmd"] .request-hop-summary-bar')
        ?.getAttribute("aria-expanded"),
    ).toBe("true");
    await userEvent.click(foldBtn);
    await screen.rerender(view([...settled]));
    expect(foldBtn.getAttribute("aria-expanded")).toBe("false");
  });

  it("toggles and reveals split request-turn-group segments of the same runId independently around commentary", async () => {
    const fixture = makeStreamingTimelineFixture();
    const source = fixture.visibleTurnItems[0]!;
    const runId = RunId.make("run-split-segments");

    const mkProjected = projectedTurnItemFactory({
      source,
      runId,
      deriveAssistantMessageId: false,
    });

    const timelineEntries: TimelineEntry[] = [
      makeTimelineMessageEntry({
        id: "user-split-seg",
        role: "user",
        text: "排查两段工作",
        createdAt: "2026-04-01T10:00:00.000Z",
      }),
      ...entriesFromVisibleTurnItems([
        mkProjected(1, {
          id: TurnItemId.make("seg1-tool"),
          type: "dynamic_tool",
          toolName: "read_file",
          input: { path: "E:/dev/T3Code/source/apps/web/src/first.ts" },
          output: "first segment output",
          startedAt: utc("2026-04-01T10:00:01.000Z"),
          completedAt: utc("2026-04-01T10:00:02.000Z"),
          updatedAt: utc("2026-04-01T10:00:02.000Z"),
        }),
        mkProjected(2, {
          id: TurnItemId.make("seg-commentary-item"),
          type: "assistant_message",
          messageId: MessageId.make("seg-commentary"),
          text: "第一阶段检查完毕，继续第二阶段。",
          streaming: false,
          startedAt: utc("2026-04-01T10:00:02.500Z"),
          completedAt: utc("2026-04-01T10:00:03.000Z"),
          updatedAt: utc("2026-04-01T10:00:03.000Z"),
        }),
        mkProjected(3, {
          id: TurnItemId.make("seg2-tool"),
          type: "dynamic_tool",
          toolName: "read_file",
          input: { path: "E:/dev/T3Code/source/apps/web/src/second.ts" },
          output: "second segment output",
          startedAt: utc("2026-04-01T10:00:04.000Z"),
          completedAt: utc("2026-04-01T10:00:05.000Z"),
          updatedAt: utc("2026-04-01T10:00:05.000Z"),
        }),
        mkProjected(4, {
          id: TurnItemId.make("seg-final-item"),
          type: "assistant_message",
          messageId: MessageId.make("seg-final"),
          text: "全部完成。",
          streaming: false,
          startedAt: utc("2026-04-01T10:00:06.000Z"),
          completedAt: utc("2026-04-01T10:00:06.500Z"),
          updatedAt: utc("2026-04-01T10:00:06.500Z"),
        }),
      ]),
    ];

    const host = document.createElement("div");
    host.style.width = "760px";
    host.style.height = "980px";

    setTimelineTestSettings({ processMode: "grouped", requestCards: true });

    const props = baseProps();
    const latestRun = {
      runId,
      status: "completed" as const,
      startedAt: "2026-04-01T10:00:00.000Z",
      completedAt: "2026-04-01T10:00:07.000Z",
      turnEnded: true,
    };

    await using screen = await render(
      <MessagesTimeline {...props} latestRun={latestRun} timelineEntries={timelineEntries} />,
      { container: host, locale: "zh" },
    );

    const groups = screen.container.querySelectorAll<HTMLElement>("[data-request-turn-group-id]");
    expect(groups).toHaveLength(2);
    expect(groups[0]!.dataset.requestTurnGroupId).toBe(`request-turn-group:${runId}`);
    expect(groups[1]!.dataset.requestTurnGroupId).toBe(`request-turn-group:${runId}:part:1`);

    const firstBtn = groups[0]!.querySelector<HTMLButtonElement>(".request-turn-fold-bar")!;
    const secondBtn = groups[1]!.querySelector<HTMLButtonElement>(".request-turn-fold-bar")!;
    expect(firstBtn.getAttribute("aria-expanded")).toBe("false");
    expect(secondBtn.getAttribute("aria-expanded")).toBe("false");

    // Clicking segment 1 expands ONLY segment 1; segment 2 stays collapsed!
    await userEvent.click(firstBtn);
    expect(firstBtn.getAttribute("aria-expanded")).toBe("true");
    expect(secondBtn.getAttribute("aria-expanded")).toBe("false");
    expect(groups[0]!.querySelectorAll("[data-request-hop-id]")).toHaveLength(1);
    expect(groups[1]!.querySelectorAll("[data-request-hop-id]")).toHaveLength(0);

    // Clicking segment 2 then expands segment 2.
    await userEvent.click(secondBtn);
    expect(firstBtn.getAttribute("aria-expanded")).toBe("true");
    expect(secondBtn.getAttribute("aria-expanded")).toBe("true");
    expect(groups[1]!.querySelectorAll("[data-request-hop-id]")).toHaveLength(1);

    // Collapsing both, then triggering Find in segment 2 reveals ONLY segment 2.
    await userEvent.click(firstBtn);
    await userEvent.click(secondBtn);
    expect(firstBtn.getAttribute("aria-expanded")).toBe("false");
    expect(secondBtn.getAttribute("aria-expanded")).toBe("false");

    await screen.rerender(
      <MessagesTimeline
        {...props}
        latestRun={latestRun}
        timelineEntries={timelineEntries}
        findOpen
        findExpanded
        findQuery="second.ts"
        findNavigationId={1}
        activeFindMatch={{ entryId: "seg2-tool", runId, occurrence: 0 }}
      />,
    );
    expect(firstBtn.getAttribute("aria-expanded")).toBe("false");
    expect(secondBtn.getAttribute("aria-expanded")).toBe("true");

    await act(async () => {
      setTimelineTestSettings({
        processMode: "grouped",
        requestCards: true,
        commentary: "grouped",
      });
    });
    await screen.rerender(
      <MessagesTimeline
        {...props}
        latestRun={latestRun}
        timelineEntries={timelineEntries}
        findOpen
        findExpanded
        findQuery="第一阶段"
        findNavigationId={2}
        activeFindMatch={{ entryId: "seg-commentary", runId, occurrence: 0 }}
      />,
    );
    const commentary = screen.getByText(/第一阶段检查完毕/);
    await expect.element(commentary).toBeVisible();
    expect(commentary.element().closest("[data-request-turn-group-id]")).not.toBeNull();
    expect(commentary.element().closest("[data-request-hop-id]")).toBeNull();
  });

  it("shows dynamic subagent tools inside the hop card and keeps async assistant updates on the canvas", async () => {
    const fixture = makeStreamingTimelineFixture();
    const source = fixture.visibleTurnItems[0]!;
    const runId = RunId.make("run-capsule-subagent-filter");

    const mkProjected = projectedTurnItemFactory({ source, runId });

    const timelineEntries: TimelineEntry[] = [
      makeTimelineMessageEntry({
        id: "user-subagent-filter",
        role: "user",
        text: "Dispatch subagent and send report",
        createdAt: "2026-04-01T10:00:00.000Z",
      }),
      ...entriesFromVisibleTurnItems([
        mkProjected(1, {
          id: TurnItemId.make("sub-invoke-tool"),
          type: "dynamic_tool",
          toolName: "default_api:invoke_subagent",
          input: { description: "Audit timeline store" },
          output: "spawned",
          startedAt: utc("2026-04-01T10:00:01.000Z"),
          completedAt: utc("2026-04-01T10:00:01.300Z"),
          updatedAt: utc("2026-04-01T10:00:01.300Z"),
        }),
        mkProjected(2, {
          id: TurnItemId.make("gmail-external-tool"),
          type: "dynamic_tool",
          toolName: "gmail:send_message",
          input: { to: "ops@example.com" },
          output: "drafted",
          startedAt: utc("2026-04-01T10:00:02.000Z"),
          completedAt: utc("2026-04-01T10:00:02.400Z"),
          updatedAt: utc("2026-04-01T10:00:02.400Z"),
        }),
        mkProjected(3, {
          id: TurnItemId.make("terminal-reply-item"),
          type: "assistant_message",
          text: "Primary report delivered.",
          startedAt: utc("2026-04-01T10:00:03.000Z"),
          completedAt: utc("2026-04-01T10:00:03.500Z"),
          updatedAt: utc("2026-04-01T10:00:03.500Z"),
        }),
        mkProjected(4, {
          id: TurnItemId.make("async-notice-item"),
          type: "assistant_message",
          delivery: "async",
          text: "Subagent watcher completed asynchronously.",
          startedAt: utc("2026-04-01T10:00:04.000Z"),
          completedAt: utc("2026-04-01T10:00:04.000Z"),
          updatedAt: utc("2026-04-01T10:00:04.000Z"),
        }),
      ]),
    ];

    const host = document.createElement("div");
    host.style.width = "760px";
    host.style.height = "980px";

    setTimelineTestSettings({
      processMode: "full",
      requestCards: true,
    });

    await using screen = await render(
      <MessagesTimeline
        {...baseProps()}
        latestRun={{
          runId,
          status: "completed",
          startedAt: "2026-04-01T10:00:00.000Z",
          completedAt: "2026-04-01T10:00:04.500Z",
          turnEnded: true,
        }}
        timelineEntries={timelineEntries}
      />,
      { container: host, locale: "en" },
    );

    const terminalReply = screen.getByText("Primary report delivered.");
    const asyncNotice = screen.getByText("Subagent watcher completed asynchronously.");
    await expect.element(terminalReply).toBeVisible();
    await expect.element(asyncNotice).toBeVisible();
    expect(terminalReply.element().closest("[data-request-hop-id]")).toBeNull();
    expect(asyncNotice.element().closest("[data-request-hop-id]")).toBeNull();

    expect(screen.container.querySelector(".request-turn-fold-bar")).toBeNull();
    const hopBars = Array.from(
      screen.container.querySelectorAll<HTMLButtonElement>(".request-hop-summary-bar"),
    );
    expect(hopBars.length).toBeGreaterThanOrEqual(2);
    expect(hopBars.every((btn) => btn.getAttribute("aria-expanded") === "true")).toBe(true);

    expect(screen.container.querySelector('[data-work-entry-id="sub-invoke-tool"]')).not.toBeNull();
    expect(
      screen.container.querySelector('[data-work-entry-id="gmail-external-tool"]'),
    ).not.toBeNull();
  });

  it("anchors outer request-turn-group row when expanding and collapsing nested capsule disclosures with group header above viewport top, releases live follow, and keeps below rows contiguous without blank gaps", async () => {
    const fixture = makeStreamingTimelineFixture();
    const source = fixture.visibleTurnItems[0]!;
    const runId = RunId.make("run-rc1-rc3-blankout");

    const mkProjected = projectedTurnItemFactory({ source, runId });

    const historyEntries: TimelineEntry[] = Array.from({ length: 20 }, (_, index) => ({
      id: `hist-msg-${index}`,
      kind: "message" as const,
      createdAt: "2026-04-01T09:50:00.000Z",
      message: {
        id: MessageId.make(`hist-msg-${index}`),
        role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
        text: `历史上下文轮次 #${index}\n\n补充多行文本以激活虚拟列表滚动与容器复用。`,
        runId: null,
        createdAt: "2026-04-01T09:50:00.000Z",
        updatedAt: "2026-04-01T09:50:00.000Z",
        streaming: false,
      },
    }));

    const buildHopEntries = (liveText: string): TimelineEntry[] => [
      ...historyEntries,
      makeTimelineMessageEntry({
        id: "user-rc1",
        role: "user",
        text: "展开嵌套胶囊卡片并检查下方可视区域无闪空断层",
        createdAt: "2026-04-01T10:00:00.000Z",
      }),
      ...entriesFromVisibleTurnItems([
        mkProjected(1, {
          id: TurnItemId.make("h1-think"),
          type: "reasoning",
          text: "第一跳思考摘要\n\n".repeat(4),
          startedAt: utc("2026-04-01T10:00:01.000Z"),
          completedAt: utc("2026-04-01T10:00:02.000Z"),
          updatedAt: utc("2026-04-01T10:00:02.000Z"),
        }),
        mkProjected(2, {
          id: TurnItemId.make("h1-read"),
          type: "dynamic_tool",
          toolName: "read_file",
          input: { path: "E:/dev/T3Code/source/apps/web/src/a.ts" },
          output: "export const a = 1;\n".repeat(8),
          startedAt: utc("2026-04-01T10:00:02.100Z"),
          completedAt: utc("2026-04-01T10:00:02.400Z"),
          updatedAt: utc("2026-04-01T10:00:02.400Z"),
        }),
        mkProjected(3, {
          id: TurnItemId.make("h2-think"),
          type: "reasoning",
          text: "第二跳深度检查时间线布局锚定与同步测量。\n\n".repeat(5),
          startedAt: utc("2026-04-01T10:00:04.000Z"),
          completedAt: utc("2026-04-01T10:00:05.000Z"),
          updatedAt: utc("2026-04-01T10:00:05.000Z"),
        }),
        mkProjected(4, {
          id: TurnItemId.make("h2-read-1"),
          type: "dynamic_tool",
          toolName: "read_file",
          input: { path: "E:/dev/T3Code/source/apps/web/src/f1.ts" },
          output: "export const f1 = 1;\n".repeat(14),
          startedAt: utc("2026-04-01T10:00:05.100Z"),
          completedAt: utc("2026-04-01T10:00:05.200Z"),
          updatedAt: utc("2026-04-01T10:00:05.200Z"),
        }),
        mkProjected(5, {
          id: TurnItemId.make("h2-read-2"),
          type: "dynamic_tool",
          toolName: "read_file",
          input: { path: "E:/dev/T3Code/source/apps/web/src/f2.ts" },
          output: "export const f2 = 2;\n".repeat(14),
          startedAt: utc("2026-04-01T10:00:05.250Z"),
          completedAt: utc("2026-04-01T10:00:05.350Z"),
          updatedAt: utc("2026-04-01T10:00:05.350Z"),
        }),
        mkProjected(6, {
          id: TurnItemId.make("h2-read-3"),
          type: "dynamic_tool",
          toolName: "read_file",
          input: { path: "E:/dev/T3Code/source/apps/web/src/f3.ts" },
          output: "export const f3 = 3;\n".repeat(14),
          startedAt: utc("2026-04-01T10:00:05.400Z"),
          completedAt: utc("2026-04-01T10:00:05.500Z"),
          updatedAt: utc("2026-04-01T10:00:05.500Z"),
        }),
        mkProjected(7, {
          id: TurnItemId.make("h2-read-4"),
          type: "dynamic_tool",
          toolName: "read_file",
          input: { path: "E:/dev/T3Code/source/apps/web/src/f4.ts" },
          output: "export const f4 = 4;\n".repeat(14),
          startedAt: utc("2026-04-01T10:00:05.550Z"),
          completedAt: utc("2026-04-01T10:00:05.650Z"),
          updatedAt: utc("2026-04-01T10:00:05.650Z"),
        }),
        mkProjected(8, {
          id: TurnItemId.make("h3-cmd"),
          type: "command_execution",
          input: "vp run typecheck",
          output: "typecheck ok\n".repeat(6),
          exitCode: 0,
          startedAt: utc("2026-04-01T10:00:07.000Z"),
          completedAt: utc("2026-04-01T10:00:07.600Z"),
          updatedAt: utc("2026-04-01T10:00:07.600Z"),
        }),
        mkProjected(9, {
          id: TurnItemId.make("h4-cmd"),
          type: "command_execution",
          input: "vp lint",
          output: "lint ok\n".repeat(6),
          exitCode: 0,
          startedAt: utc("2026-04-01T10:00:09.000Z"),
          completedAt: utc("2026-04-01T10:00:09.600Z"),
          updatedAt: utc("2026-04-01T10:00:09.600Z"),
        }),
        mkProjected(10, {
          id: TurnItemId.make("h5-live-reply"),
          type: "assistant_message",
          status: "running",
          streaming: true,
          text: liveText,
          startedAt: utc("2026-04-01T10:00:11.000Z"),
          completedAt: null,
          updatedAt: utc("2026-04-01T10:00:11.500Z"),
        }),
      ]),
    ];

    const sessionRequests: UsageSessionRequest[] = [
      "2026-04-01T10:00:02.400Z",
      "2026-04-01T10:00:05.650Z",
      "2026-04-01T10:00:07.600Z",
      "2026-04-01T10:00:09.600Z",
    ].map((iso) => ({
      timestampMs: Date.parse(iso),
      model: "claude-opus-4-6",
      totals: {
        uncachedInputTokens: 400,
        cachedInputTokens: 12_000,
        cacheCreationTokens: 0,
        outputTokens: 180,
        reasoningTokens: 60,
      },
      cacheReadReported: true,
      costUsd: 0.03,
      partialCost: false,
    }));

    const routeThreadKey = `environment-local:thread-rc1-${Math.random().toString(36).slice(2)}`;
    const sharedListRef = createRef<LegendListRef | null>();
    const followState = { liveFollowEnabled: true };

    function StreamingCapsuleHarness({
      timelineEntries,
    }: {
      readonly timelineEntries: TimelineEntry[];
    }) {
      const [staticProps] = useState(() => ({ ...baseProps(), routeThreadKey }));
      const [, setTimelineAnchor] = useState<{
        readonly threadKey: string | null;
        readonly messageId: MessageId | null;
      }>({ threadKey: routeThreadKey, messageId: null });
      const follow = useTimelineFollow({
        legendListRef: sharedListRef,
        composerTimelineInset: 0,
        routeThreadKey,
        activeThreadKey: routeThreadKey,
        isServerThread: false,
        serverProjection: null,
        threadStatus: "live",
        activeActivityRun: null,
        activeRunningTurnId: runId,
        timelineEntries,
        timelineAnchorMessageId: null,
        setTimelineAnchor,
      });
      const liveFollowRef = useRef(follow.timelineLiveFollowEnabled);
      liveFollowRef.current = follow.timelineLiveFollowEnabled;
      followState.liveFollowEnabled = follow.timelineLiveFollowEnabled;
      return (
        <MessagesTimeline
          {...staticProps}
          listRef={sharedListRef}
          displayThreadKey={routeThreadKey}
          isWorking
          runningRunId={runId}
          activeTurnStartedAt="2026-04-01T10:00:00.000Z"
          latestRun={{
            runId,
            status: "running",
            startedAt: "2026-04-01T10:00:00.000Z",
            completedAt: null,
            turnEnded: false,
          }}
          sessionRequests={sessionRequests}
          timelineEntries={timelineEntries}
          liveFollowEnabled={follow.timelineLiveFollowEnabled}
          onIsAtEndChange={follow.onIsAtEndChangeStable}
          onViewportAttach={follow.attachTimelineViewport}
        />
      );
    }

    setTimelineTestSettings({ preset: "compact", overrides: {}, requestCards: true });

    const host = document.createElement("div");
    host.style.cssText = "width: 760px; height: 520px; display: flex; flex-direction: column;";

    await cdp().send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
    });

    try {
      await using screen = await render(
        <StreamingCapsuleHarness
          timelineEntries={buildHopEntries("流式回复第 1 段。\n\n".repeat(8))}
        />,
        { container: host, locale: "zh" },
      );

      const scroller = await vi.waitFor(() => {
        const node = sharedListRef.current?.getScrollableNode();
        expect(node).not.toBeNull();
        return node!;
      });
      await vi.waitFor(() => {
        expect(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop).toBeLessThan(4);
      });
      expect(followState.liveFollowEnabled).toBe(true);

      // Expand outer request-turn-group and first hop so the group becomes tall enough for its header to sit above viewport top while Card 2 and trailing reply row stay visible.
      const groupFoldBtn = await vi.waitFor(() => {
        const btn = host.querySelector<HTMLButtonElement>(".request-turn-fold-bar");
        expect(btn).not.toBeNull();
        return btn!;
      });
      await userEvent.click(groupFoldBtn);
      expect(followState.liveFollowEnabled).toBe(false);

      const cards = await vi.waitFor(() => {
        const nodes = Array.from(host.querySelectorAll<HTMLElement>("[data-request-hop-id]"));
        expect(nodes.length).toBeGreaterThanOrEqual(4);
        return nodes;
      });
      const card1SummaryBtn = cards[0]!.querySelector<HTMLButtonElement>(
        ".request-hop-summary-bar",
      )!;
      await userEvent.click(card1SummaryBtn);

      const groupRowEl = host.querySelector<HTMLElement>("[data-request-turn-group-id]")!;
      const groupOuterRow = groupRowEl.closest<HTMLElement>("[data-timeline-row-id]")!;
      await vi.waitFor(() => {
        expect(groupOuterRow.getBoundingClientRect().height).toBeGreaterThan(150);
        const activeAnimations = Array.from(
          groupOuterRow.querySelectorAll<HTMLElement>(".timeline-disclosure-grid"),
        ).flatMap((grid) => grid.getAnimations({ subtree: false }));
        expect(activeAnimations).toHaveLength(0);
      });

      // Position scroll so outer request-turn-group top sits ~70px above viewport top while Card 2 and the live reply row below remain visible.
      const scrollerRect = scroller.getBoundingClientRect();
      await vi.waitFor(() => {
        const currentGroupOffset = groupOuterRow.getBoundingClientRect().top - scrollerRect.top;
        if (currentGroupOffset > -45 || currentGroupOffset < -110) {
          scroller.scrollTop += currentGroupOffset + 70;
          scroller.dispatchEvent(new Event("scroll"));
        }
        const settledOffset = groupOuterRow.getBoundingClientRect().top - scrollerRect.top;
        expect(settledOffset).toBeLessThan(-45);
        expect(settledOffset).toBeGreaterThan(-110);
      });

      const card2 = cards[1]!;
      const card2SummaryBtn = card2.querySelector<HTMLButtonElement>(".request-hop-summary-bar")!;
      const replyOuterRow = await vi.waitFor(() => {
        expect(groupOuterRow.getBoundingClientRect().top - scrollerRect.top).toBeLessThan(-45);
        expect(card2SummaryBtn.getBoundingClientRect().top).toBeGreaterThan(scrollerRect.top + 4);
        const allRows = Array.from(host.querySelectorAll<HTMLElement>("[data-timeline-row-id]"));
        const idx = allRows.indexOf(groupOuterRow);
        expect(idx).toBeGreaterThanOrEqual(0);
        const below = allRows[idx + 1];
        expect(below).toBeDefined();
        return below!;
      });

      const gapSamples: number[] = [];
      let sampleQueued = false;
      const recordGap = () => {
        if (!groupOuterRow.isConnected || !replyOuterRow.isConnected) return;
        const gap =
          replyOuterRow.getBoundingClientRect().top - groupOuterRow.getBoundingClientRect().bottom;
        gapSamples.push(Number(gap.toFixed(2)));
      };
      const scheduleRecordGap = () => {
        if (sampleQueued) return;
        sampleQueued = true;
        queueMicrotask(() => {
          sampleQueued = false;
          recordGap();
        });
      };
      recordGap();
      const stopResize = observeResize([groupOuterRow, replyOuterRow], scheduleRecordGap);
      const mutationObserver = new MutationObserver(scheduleRecordGap);
      mutationObserver.observe(host, { attributes: true, childList: true, subtree: true });
      scroller.addEventListener("scroll", scheduleRecordGap, { passive: true });

      try {
        const card2TopBefore = card2SummaryBtn.getBoundingClientRect().top - scrollerRect.top;
        await userEvent.click(card2SummaryBtn);
        await vi.waitFor(() => {
          const grid = card2.querySelector<HTMLElement>(".timeline-disclosure-grid");
          expect(grid).not.toBeNull();
          expect(grid!.getAnimations({ subtree: false })).toHaveLength(0);
          expect(grid!.getBoundingClientRect().height).toBeGreaterThan(40);
        });
        const card2TopAfterExpand = card2SummaryBtn.getBoundingClientRect().top - scrollerRect.top;
        expect(Math.abs(card2TopAfterExpand - card2TopBefore)).toBeLessThanOrEqual(4);

        // Request-hop tool groups render their entries directly; no second fold header or nested scroller is mounted.
        expect(card2.querySelector("[data-request-hop-tool-group]")).toBeNull();
        expect(card2.querySelectorAll("[data-work-entry-id]")).toHaveLength(4);
        expect(card2.querySelector("[data-tool-group-scroll]")).toBeNull();

        // Stream additional chunks below while expanded: follow remains released and Card 2 stays anchored.
        await screen.rerender(
          <StreamingCapsuleHarness
            timelineEntries={buildHopEntries("流式回复持续增长中。\n\n".repeat(24))}
          />,
        );
        expect(followState.liveFollowEnabled).toBe(false);
        expect(
          Math.abs(card2SummaryBtn.getBoundingClientRect().top - scrollerRect.top - card2TopBefore),
        ).toBeLessThanOrEqual(4);

        // Collapse Card 2 and sample every transition frame until unmounted.
        await userEvent.click(card2SummaryBtn);
        await vi.waitFor(() => {
          recordGap();
          expect(card2.querySelector(".timeline-disclosure-grid")).toBeNull();
        });
        recordGap();
      } finally {
        stopResize();
        mutationObserver.disconnect();
        scroller.removeEventListener("scroll", scheduleRecordGap);
      }

      expect(gapSamples.length).toBeGreaterThanOrEqual(6);
      const maxBlankGap = Math.max(...gapSamples);
      const minOverlap = Math.min(...gapSamples);
      expect(maxBlankGap).toBeLessThanOrEqual(4);
      expect(minOverlap).toBeGreaterThanOrEqual(-4);
    } finally {
      await cdp().send("Emulation.setEmulatedMedia", { features: [] });
    }
  });
  it("applies grouped / expanded / full 3-tier semantics in request-cards mode, preserves manual collapse in full, resets overrides on live mode switch, and shows header timestamp without duplicating footer duration", async () => {
    const fixture = makeStreamingTimelineFixture();
    const source = fixture.visibleTurnItems[0]!;
    const runId = RunId.make("run-capsule-3tier-browser");
    const mkProjected = projectedTurnItemFactory({ source, runId });

    const timelineEntries: TimelineEntry[] = [
      makeTimelineMessageEntry({
        id: "user-3tier-browser",
        role: "user",
        text: "Verify 3-tier capsule modes and header timestamp",
        createdAt: "2026-04-01T10:00:00.000Z",
      }),
      ...entriesFromVisibleTurnItems([
        mkProjected(1, {
          id: TurnItemId.make("t3-thought"),
          type: "reasoning",
          text: "Thought preview summary line\nTHOUGHT_BODY_3TIER_TOKEN",
          startedAt: utc("2026-04-01T10:00:01.000Z"),
          completedAt: utc("2026-04-01T10:00:03.000Z"),
          updatedAt: utc("2026-04-01T10:00:03.000Z"),
        }),
        mkProjected(2, {
          id: TurnItemId.make("t3-shell"),
          type: "command_execution",
          input: "vp test",
          output: "SHELL_OUTPUT_3TIER_TOKEN",
          exitCode: 0,
          startedAt: utc("2026-04-01T10:00:03.100Z"),
          completedAt: utc("2026-04-01T10:00:05.600Z"),
          updatedAt: utc("2026-04-01T10:00:05.600Z"),
        }),
        mkProjected(3, {
          id: TurnItemId.make("t3-edit"),
          type: "file_change",
          fileName: "E:/dev/T3Code/source/apps/web/src/demo.ts",
          diffStr: "@@ -1,1 +1,2 @@\n-oldLine\n+DIFF_BODY_3TIER_TOKEN",
          additions: 1,
          deletions: 1,
          startedAt: utc("2026-04-01T10:00:05.700Z"),
          completedAt: utc("2026-04-01T10:00:05.800Z"),
          updatedAt: utc("2026-04-01T10:00:05.800Z"),
        }),
        mkProjected(4, {
          id: TurnItemId.make("t3-read"),
          type: "dynamic_tool",
          toolName: "read_file",
          input: { path: "src/index.ts" },
          output: "READ_OUTPUT_3TIER_TOKEN",
          startedAt: utc("2026-04-01T10:00:05.700Z"),
          completedAt: utc("2026-04-01T10:00:05.800Z"),
          updatedAt: utc("2026-04-01T10:00:05.800Z"),
        }),
        mkProjected(5, {
          id: TurnItemId.make("t3-final"),
          type: "assistant_message",
          text: "All tiers verified.",
          startedAt: utc("2026-04-01T10:00:06.000Z"),
          completedAt: utc("2026-04-01T10:00:06.200Z"),
          updatedAt: utc("2026-04-01T10:00:06.200Z"),
        }),
      ]),
    ];

    const sessionRequests: UsageSessionRequest[] = [
      makeUsageSessionRequest({
        timestampMs: Date.parse("2026-04-01T10:00:05.800Z"),
        model: "claude-opus-4-6",
        totals: {
          uncachedInputTokens: 500,
          cachedInputTokens: 4_000,
          cacheCreationTokens: 0,
          outputTokens: 250,
          reasoningTokens: 80,
        },
        cacheReadReported: true,
        costUsd: 0.018,
        partialCost: false,
      }),
    ];

    const host = document.createElement("div");
    host.style.cssText = "width: 760px; height: 980px; display: flex; flex-direction: column;";

    setTimelineTestSettings({ processMode: "grouped", requestCards: true });

    await using _screen = await render(
      <MessagesTimeline
        {...baseProps()}
        sessionRequests={sessionRequests}
        timelineEntries={timelineEntries}
      />,
      { container: host, locale: "en" },
    );

    // 1. grouped: outer request-turn-group collapsed; clicking opens collapsed hop card whose header shows timestamp (not duration)
    const foldBar = host.querySelector<HTMLButtonElement>(".request-turn-fold-bar")!;
    expect(foldBar.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(foldBar);
    const groupedHopBtn = await vi.waitFor(() => {
      const btn = host.querySelector<HTMLButtonElement>(".request-hop-summary-bar");
      expect(btn).not.toBeNull();
      return btn!;
    });
    expect(groupedHopBtn.getAttribute("aria-expanded")).toBe("false");
    const collapsedTs = groupedHopBtn.querySelector<HTMLElement>(
      '[data-request-hop-timestamp="true"]',
    );
    expect(collapsedTs).not.toBeNull();
    expect(collapsedTs!.textContent?.trim().length).toBeGreaterThan(0);
    expect(collapsedTs!.textContent).not.toContain("4.8s");

    // 2. expanded: unwraps request-turn-group, hop card defaults expanded, inner thought/tools default collapsed
    await act(async () => {
      await persistClientSettingsPatch(
        { timelineProcessMode: "expanded", timelineRequestCards: true },
        async () => {},
      );
    });
    await vi.waitFor(() => {
      expect(host.querySelector(".request-turn-fold-bar")).toBeNull();
      const hopBtn = host.querySelector<HTMLButtonElement>(".request-hop-summary-bar");
      expect(hopBtn?.getAttribute("aria-expanded")).toBe("true");
    });
    const expandedHopBtn = host.querySelector<HTMLButtonElement>(".request-hop-summary-bar")!;
    const expandedTs = expandedHopBtn.querySelector<HTMLElement>(
      '[data-request-hop-timestamp="true"]',
    );
    expect(expandedTs).not.toBeNull();
    expect(expandedTs!.textContent).not.toContain("4.8s");
    // Footer owns the duration display
    const footerTime = host.querySelector<HTMLElement>(".request-hop-foot-row .request-hop-time");
    expect(footerTime?.textContent).toContain("4.8s");
    // Inner thought & shell stay collapsed by default in expanded mode
    expect(
      host
        .querySelector<HTMLButtonElement>('[data-bottom-collapse-header^="hop-thought:"]')
        ?.getAttribute("aria-expanded"),
    ).toBe("false");
    expect(
      host
        .querySelector<HTMLButtonElement>('[data-work-entry-id="t3-shell"] button[aria-expanded]')
        ?.getAttribute("aria-expanded"),
    ).toBe("false");
    expect(host.textContent).not.toContain("THOUGHT_BODY_3TIER_TOKEN");
    expect(host.textContent).not.toContain("SHELL_OUTPUT_3TIER_TOKEN");
    const readButton = host.querySelector<HTMLButtonElement>(
      '[data-work-entry-id="t3-read"] button[aria-expanded]',
    )!;
    expect(readButton.getAttribute("aria-expanded")).toBe("false");
    expect(host.textContent).not.toContain("READ_OUTPUT_3TIER_TOKEN");
    await userEvent.click(readButton);
    expect(host.textContent).toContain("READ_OUTPUT_3TIER_TOKEN");

    // Manually collapse hop card in expanded mode
    await userEvent.click(expandedHopBtn);
    expect(expandedHopBtn.getAttribute("aria-expanded")).toBe("false");

    // 3. full: atomic reset re-opens hop card AND defaults inner thought + shell + file diff expanded
    await act(async () => {
      await persistClientSettingsPatch(
        { timelineProcessMode: "full", timelineRequestCards: true },
        async () => {},
      );
    });
    await vi.waitFor(() => {
      expect(host.querySelector(".request-turn-fold-bar")).toBeNull();
      expect(
        host
          .querySelector<HTMLButtonElement>(".request-hop-summary-bar")
          ?.getAttribute("aria-expanded"),
      ).toBe("true");
      expect(
        host
          .querySelector<HTMLButtonElement>('[data-bottom-collapse-header^="hop-thought:"]')
          ?.getAttribute("aria-expanded"),
      ).toBe("true");
      expect(
        host
          .querySelector<HTMLButtonElement>('[data-work-entry-id="t3-shell"] button[aria-expanded]')
          ?.getAttribute("aria-expanded"),
      ).toBe("true");
      expect(
        host
          .querySelector<HTMLButtonElement>('[data-work-entry-id="t3-edit"] button[aria-expanded]')
          ?.getAttribute("aria-expanded"),
      ).toBe("true");
    });
    expect(host.textContent).toContain("THOUGHT_BODY_3TIER_TOKEN");
    expect(host.textContent).toContain("SHELL_OUTPUT_3TIER_TOKEN");
    expect(host.textContent).toContain("DIFF_BODY_3TIER_TOKEN");

    // Manual collapse works in full mode for inner tool, inner thought, and outer hop card
    const fullShellBtn = host.querySelector<HTMLButtonElement>(
      '[data-work-entry-id="t3-shell"] button[aria-expanded]',
    )!;
    await userEvent.click(fullShellBtn);
    expect(fullShellBtn.getAttribute("aria-expanded")).toBe("false");

    const fullThoughtBtn = host.querySelector<HTMLButtonElement>(
      '[data-bottom-collapse-header^="hop-thought:"]',
    )!;
    await userEvent.click(fullThoughtBtn);
    expect(fullThoughtBtn.getAttribute("aria-expanded")).toBe("false");

    const fullHopBtn = host.querySelector<HTMLButtonElement>(".request-hop-summary-bar")!;
    await userEvent.click(fullHopBtn);
    expect(fullHopBtn.getAttribute("aria-expanded")).toBe("false");

    // 4. Switch back to grouped: atomic reset restores collapsed request-turn-group
    await act(async () => {
      await persistClientSettingsPatch(
        { timelineProcessMode: "grouped", timelineRequestCards: true },
        async () => {},
      );
    });
    await vi.waitFor(() => {
      const resetFold = host.querySelector<HTMLButtonElement>(".request-turn-fold-bar");
      expect(resetFold?.getAttribute("aria-expanded")).toBe("false");
    });
  });

  it("aligns multi-tool and single-tool rows flush with thought rows inside expanded request cards", async () => {
    const fixture = makeStreamingTimelineFixture();
    const source = fixture.visibleTurnItems[0]!;
    const runId = RunId.make("run-hop-indent");
    const mkProjected = (ordinal: number, item: ProjectedTurnItemSeed) =>
      makeProjectedTurnItem({ source, runId, ordinal, item });

    const timelineEntries: TimelineEntry[] = [
      makeTimelineMessageEntry({
        id: "user-indent",
        role: "user",
        text: "检查多工具与单工具缩进对齐。",
        createdAt: "2026-04-01T11:00:00.000Z",
      }),
      ...entriesFromVisibleTurnItems([
        mkProjected(1, {
          id: TurnItemId.make("indent-multi-thought"),
          type: "reasoning",
          title: null,
          text: "Inspecting two files in a single hop.",
          startedAt: utc("2026-04-01T11:00:01.000Z"),
          completedAt: utc("2026-04-01T11:00:02.000Z"),
          updatedAt: utc("2026-04-01T11:00:02.000Z"),
        }),
        mkProjected(2, {
          id: TurnItemId.make("indent-multi-tool-1"),
          type: "dynamic_tool",
          toolName: "read_file",
          input: { path: "E:/dev/T3Code/source/apps/web/src/components/chat/WorkLog.tsx" },
          output: "export function WorkLogList() {}",
          startedAt: utc("2026-04-01T11:00:02.100Z"),
          completedAt: utc("2026-04-01T11:00:02.200Z"),
          updatedAt: utc("2026-04-01T11:00:02.200Z"),
        }),
        mkProjected(3, {
          id: TurnItemId.make("indent-multi-tool-2"),
          type: "dynamic_tool",
          toolName: "read_file",
          input: { path: "E:/dev/T3Code/source/apps/web/src/components/chat/TimelineToolCard.tsx" },
          output: "export function ToolCardGroup() {}",
          startedAt: utc("2026-04-01T11:00:02.250Z"),
          completedAt: utc("2026-04-01T11:00:02.350Z"),
          updatedAt: utc("2026-04-01T11:00:02.350Z"),
        }),
        mkProjected(4, {
          id: TurnItemId.make("indent-single-thought"),
          type: "reasoning",
          title: null,
          text: "Inspecting a single file in the next hop.",
          startedAt: utc("2026-04-01T11:00:04.000Z"),
          completedAt: utc("2026-04-01T11:00:05.000Z"),
          updatedAt: utc("2026-04-01T11:00:05.000Z"),
        }),
        mkProjected(5, {
          id: TurnItemId.make("indent-single-tool-1"),
          type: "dynamic_tool",
          toolName: "read_file",
          input: {
            path: "E:/dev/T3Code/source/apps/web/src/components/chat/TimelineRequestHopRow.tsx",
          },
          output: "export function TimelineRequestHopRow() {}",
          startedAt: utc("2026-04-01T11:00:05.100Z"),
          completedAt: utc("2026-04-01T11:00:05.200Z"),
          updatedAt: utc("2026-04-01T11:00:05.200Z"),
        }),
        mkProjected(6, {
          id: TurnItemId.make("indent-reply"),
          type: "assistant_message",
          text: "完成对齐验证。",
          startedAt: utc("2026-04-01T11:00:06.000Z"),
          completedAt: utc("2026-04-01T11:00:06.500Z"),
          updatedAt: utc("2026-04-01T11:00:06.500Z"),
        }),
      ]),
    ];

    const sessionRequests: UsageSessionRequest[] = [
      makeUsageSessionRequest({
        timestampMs: Date.parse("2026-04-01T11:00:02.350Z"),
        totals: { uncachedInputTokens: 1_000, outputTokens: 120, reasoningTokens: 40 },
        costUsd: 0.01,
      }),
      makeUsageSessionRequest({
        timestampMs: Date.parse("2026-04-01T11:00:05.200Z"),
        totals: { uncachedInputTokens: 1_200, outputTokens: 90, reasoningTokens: 30 },
        costUsd: 0.01,
      }),
    ];

    const host = document.createElement("div");
    host.style.cssText = "width: 760px; height: 980px; display: flex; flex-direction: column;";

    setTimelineTestSettings({ processMode: "grouped", requestCards: true });

    await using _screen = await render(
      <MessagesTimeline
        {...baseProps()}
        sessionRequests={sessionRequests}
        timelineEntries={timelineEntries}
      />,
      { container: host, locale: "en" },
    );

    const foldBar = host.querySelector<HTMLButtonElement>(".request-turn-fold-bar")!;
    expect(foldBar).not.toBeNull();
    await userEvent.click(foldBar);

    const hopButtons = await vi.waitFor(() => {
      const buttons = Array.from(
        host.querySelectorAll<HTMLButtonElement>(".request-hop-summary-bar"),
      );
      expect(buttons).toHaveLength(2);
      return buttons;
    });
    await userEvent.click(hopButtons[0]!);
    await userEvent.click(hopButtons[1]!);

    const multiThought = await vi.waitFor(() => {
      const el = host.querySelector<HTMLElement>(
        '[data-bottom-collapse-header="hop-thought:indent-multi-thought"]',
      );
      expect(el).not.toBeNull();
      return el!;
    });
    const singleThought = await vi.waitFor(() => {
      const el = host.querySelector<HTMLElement>(
        '[data-bottom-collapse-header="hop-thought:indent-single-thought"]',
      );
      expect(el).not.toBeNull();
      return el!;
    });
    const multiTool1 = host.querySelector<HTMLElement>(
      '[data-work-entry-id="indent-multi-tool-1"] button',
    )!;
    const multiTool2 = host.querySelector<HTMLElement>(
      '[data-work-entry-id="indent-multi-tool-2"] button',
    )!;
    const singleTool1 = host.querySelector<HTMLElement>(
      '[data-work-entry-id="indent-single-tool-1"] button',
    )!;

    expect(multiTool1).not.toBeNull();
    expect(multiTool2).not.toBeNull();
    expect(singleThought).not.toBeNull();
    expect(singleTool1).not.toBeNull();

    const multiGroup = host.querySelector<HTMLElement>("[data-tool-card-group]")!;
    expect(multiGroup).not.toBeNull();
    expect(
      window.getComputedStyle(multiGroup.firstElementChild as HTMLElement).paddingInlineStart,
    ).toBe("0px");

    expect(Math.round(multiTool1.getBoundingClientRect().left)).toBe(
      Math.round(multiThought.getBoundingClientRect().left),
    );
    expect(Math.round(multiTool2.getBoundingClientRect().left)).toBe(
      Math.round(multiThought.getBoundingClientRect().left),
    );
    expect(Math.round(singleTool1.getBoundingClientRect().left)).toBe(
      Math.round(singleThought.getBoundingClientRect().left),
    );
  });
});
