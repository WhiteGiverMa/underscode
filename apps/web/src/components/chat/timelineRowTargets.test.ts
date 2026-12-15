import { MessageId, RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { WorkLogEntry } from "../../session-logic";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import type {
  TimelineRequestHopRowData,
  TimelineRequestTurnGroupRowData,
} from "./TimelineRequestHop.logic";
import {
  collectTimelineRowTargets,
  findTimelineRowTargetByMessageId,
  indexTimelineRowTargets,
  resolveTargetDisclosureNodeIds,
  resolveTimelineRowTarget,
  timelineMessageRowBounds,
} from "./timelineRowTargets";

const message = (id: string) => ({
  id: MessageId.make(id),
  role: "assistant" as const,
  text: id,
  runId: RunId.make("run-1"),
  createdAt: "2026-04-01T10:00:00.000Z",
  updatedAt: "2026-04-01T10:00:01.000Z",
  streaming: false,
});

const tool = {
  id: "tool-1",
  createdAt: "2026-04-01T10:00:00.000Z",
  label: "Read",
  tone: "tool",
} satisfies WorkLogEntry;

function hop(overrides: Partial<TimelineRequestHopRowData> = {}): TimelineRequestHopRowData {
  const reply = {
    id: "reply-entry-1",
    message: message("message-1"),
    showAssistantMeta: false,
    showAssistantCopyButton: false,
    assistantCopyStreaming: false,
  };
  return {
    kind: "request-hop",
    id: "request-hop:reply-entry-1",
    createdAt: "2026-04-01T10:00:00.000Z",
    runId: RunId.make("run-1"),
    blocks: [
      {
        kind: "tool-group",
        id: "tool-group:tool-1",
        entries: [tool],
        summary: "Read",
        summaryKind: "read",
        policy: { grouped: false, collapsed: false },
      },
    ],
    thought: null,
    tools: [tool],
    reply,
    replyPlacement: "canvas",
    disclosureEligible: true,
    running: false,
    startedAtMs: 0,
    inferenceDurationSec: 1,
    usage: null,
    ...overrides,
  };
}

function turnGroup(nestedHop: TimelineRequestHopRowData): TimelineRequestTurnGroupRowData {
  return {
    kind: "request-turn-group",
    id: "request-turn-group:run-1",
    createdAt: "2026-04-01T10:00:00.000Z",
    runId: RunId.make("run-1"),
    hops: [nestedHop],
    totalDurationSec: 1,
    requestCount: 1,
    stepCount: 1,
    totalOutputTokens: 0,
    totalCostUsd: null,
    partialCost: false,
    hasCacheMiss: false,
    revealNonce: 0,
  };
}

function canvasMessage(id = "reply-entry-1", messageId = "message-1"): MessagesTimelineRow {
  return {
    kind: "message",
    id,
    createdAt: "2026-04-01T10:00:00.000Z",
    message: message(messageId),
    showAssistantMeta: true,
    showAssistantCopyButton: true,
    assistantCopyStreaming: false,
  };
}

describe("collectTimelineRowTargets", () => {
  it("indexes top-level rows, folded turn-group targets, and inline request-hop tool disclosures", () => {
    const group = turnGroup(hop());
    const topLevelMessage: MessagesTimelineRow = {
      kind: "message",
      id: "top-level-entry",
      createdAt: "2026-04-01T10:00:00.000Z",
      message: message("top-level-message"),
      showAssistantMeta: true,
      showAssistantCopyButton: true,
      assistantCopyStreaming: false,
    };
    const targets = collectTimelineRowTargets([topLevelMessage, group]);
    expect(targets.get("top-level-entry")).toEqual({
      entryId: "top-level-entry",
      rowId: "top-level-entry",
      messageId: MessageId.make("top-level-message"),
    });
    expect(targets.get("reply-entry-1")).toEqual({
      entryId: "reply-entry-1",
      rowId: group.id,
      messageId: MessageId.make("message-1"),
      expandBlockId: group.id,
    });
    expect(targets.get("tool-1")).toEqual({
      entryId: "tool-1",
      rowId: group.id,
      expandBlockId: group.id,
      expandBlockIds: [group.id, "work-entry:tool-1"],
    });
    expect(findTimelineRowTargetByMessageId(targets, MessageId.make("message-1"))?.rowId).toBe(
      group.id,
    );

    const inlineTargets = collectTimelineRowTargets([hop()]);
    expect(inlineTargets.get("reply-entry-1")?.rowId).toBe("request-hop:reply-entry-1");
    expect(inlineTargets.get("tool-1")?.expandBlockId).toBe("work-entry:tool-1");
  });

  it("locates standalone and paired commentary in display order through a collapsed request group", () => {
    const card = hop();
    const paired = card.reply!;
    const standalone = {
      ...paired,
      id: "entry:commentary",
      message: message("commentary-message"),
    };
    const group: TimelineRequestTurnGroupRowData = {
      ...turnGroup(card),
      items: [
        { kind: "commentary", id: standalone.id, reply: standalone },
        { kind: "hop", hop: card },
        { kind: "commentary", id: paired.id, reply: paired },
      ],
    };
    const index = indexTimelineRowTargets([group]);
    const target = resolveTimelineRowTarget(index.byEntryId, "commentary");
    expect(target).toEqual({
      entryId: standalone.id,
      messageId: standalone.message.id,
      rowId: group.id,
      expandBlockId: group.id,
    });
    expect(index.byMessageId.get(standalone.message.id)).toBe(target);
    expect(index.firstMessageTarget).toBe(target);
    expect(index.lastMessageTarget?.entryId).toBe(paired.id);
    expect(index.byEntryId.size).toBe(3);
    expect(resolveTargetDisclosureNodeIds(target, [group])).toEqual([group.id]);
    const canvas = canvasMessage(standalone.id, standalone.message.id);
    for (const rows of [
      [group, canvas],
      [canvas, group],
    ]) {
      expect(indexTimelineRowTargets(rows).byEntryId.get(standalone.id)?.rowId).toBe(canvas.id);
      expect(timelineMessageRowBounds(rows)).toEqual({
        firstRowId: canvas.id,
        lastRowId: group.id,
      });
    }
  });

  it("prefers the canvas message row for a reply detached from its request card", () => {
    const card = hop({ replyPlacement: "canvas" });
    const canvas = canvasMessage();
    const targets = collectTimelineRowTargets([card, canvas]);
    expect(targets.get("reply-entry-1")?.rowId).toBe(canvas.id);
    expect(findTimelineRowTargetByMessageId(targets, MessageId.make("message-1"))?.rowId).toBe(
      canvas.id,
    );
  });

  it("indexes collapsed and already-expanded work-toggle groups with nested work-entry targets", () => {
    const collapsedBlock: Extract<MessagesTimelineRow, { kind: "work-toggle" }> = {
      kind: "work-toggle",
      id: "work-toggle:work:thread-1:cmd-1",
      groupId: "work-group:work:thread-1:cmd-1",
      createdAt: "2026-04-01T10:00:00.000Z",
      hiddenCount: 1,
      hiddenEntryIds: ["work:thread-1:cmd-1"],
      expanded: false,
      summary: "Ran 1 command",
      summaryKind: "command",
      hasFailure: false,
    };
    expect(resolveTimelineRowTarget(collectTimelineRowTargets([collapsedBlock]), "cmd-1")).toEqual({
      entryId: "work:thread-1:cmd-1",
      rowId: collapsedBlock.id,
      expandBlockId: collapsedBlock.groupId,
      expandBlockIds: [collapsedBlock.groupId, "work-entry:work:thread-1:cmd-1"],
    });

    const expandedBlock: Extract<MessagesTimelineRow, { kind: "work-toggle" }> = {
      ...collapsedBlock,
      expanded: true,
      groupedEntries: [{ ...tool, id: "work:thread-1:cmd-1" }],
      flatActivityBlock: true,
    };
    expect(resolveTimelineRowTarget(collectTimelineRowTargets([expandedBlock]), "cmd-1")).toEqual({
      entryId: "work:thread-1:cmd-1",
      rowId: expandedBlock.id,
      expandBlockId: expandedBlock.groupId,
      expandBlockIds: [expandedBlock.groupId, "work-entry:work:thread-1:cmd-1"],
    });
  });

  it("builds lazy message bounds and secondary indexes with the same ordering as the full target map", () => {
    const card = hop({ replyPlacement: "canvas" });
    const canvas = canvasMessage();
    const lastMessage = canvasMessage("last-entry", "last-message");
    for (const rows of [
      [card, canvas, lastMessage],
      [canvas, card, lastMessage],
    ]) {
      const messageTargets = [...collectTimelineRowTargets(rows).values()].filter(
        (target) => target.messageId !== undefined,
      );
      expect(timelineMessageRowBounds(rows)).toEqual({
        firstRowId: messageTargets[0]?.rowId,
        lastRowId: messageTargets.at(-1)?.rowId,
      });
    }
    const index = indexTimelineRowTargets([card, canvas, lastMessage]);
    expect(index.byMessageId.get(MessageId.make("last-message"))?.rowId).toBe("last-entry");
    expect(index.byEntryId.get("tool-1")?.rowId).toBe(card.id);
    expect(index.firstMessageTarget?.rowId).toBe(canvas.id);
    expect(index.lastMessageTarget?.rowId).toBe("last-entry");
  });

  it("associates subagent-group disclosure expansion when an event row groups multiple subagents", () => {
    const makeSubagentItem = (id: string) =>
      ({
        id,
        type: "subagent",
        status: "completed",
        title: `Subagent ${id}`,
        runId: RunId.make("run-sub"),
        createdAt: "2026-04-01T10:00:00.000Z",
        updatedAt: "2026-04-01T10:00:01.000Z",
      }) as never;
    const subA = {
      sourceItemId: "sub-item-a",
      sourceThreadId: "thread-1",
      position: 0,
      item: makeSubagentItem("sub-item-a"),
    };
    const subB = {
      ...subA,
      sourceItemId: "sub-item-b",
      position: 1,
      item: makeSubagentItem("sub-item-b"),
    };
    const singleSubagentRow: Extract<MessagesTimelineRow, { kind: "event" }> = {
      kind: "event",
      id: "event:sub-single-1",
      createdAt: "2026-04-01T10:00:02.000Z",
      projectedItem: subA as never,
    };
    const singleTarget = resolveTimelineRowTarget(
      collectTimelineRowTargets([singleSubagentRow]),
      "sub-item-a",
    );
    expect(singleTarget?.expandBlockId).toBeUndefined();
    expect(resolveTargetDisclosureNodeIds(singleTarget, [singleSubagentRow])).toEqual([]);
    void subB;
  });
});
