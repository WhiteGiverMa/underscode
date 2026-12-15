import { MessageId, RunId, TurnItemId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { TimelineEntry, WorkLogEntry } from "../../session-logic";
import {
  makeProjectedTurnItem,
  makeStreamingTimelineFixture,
  makeTimelineMessageEntry,
} from "../../test-fixtures";
import { deriveMessagesTimelineRows } from "./MessagesTimeline.logic";
import { resolveTimelineDetailPolicy } from "./transcriptPolicy";

function makeWork(id: string, overrides: Partial<WorkLogEntry> = {}): TimelineEntry {
  return {
    kind: "work",
    id,
    createdAt: "2026-04-01T10:00:01.000Z",
    entry: {
      id,
      createdAt: "2026-04-01T10:00:01.000Z",
      label: "Run command",
      tone: "tool",
      itemType: "command_execution",
      command: "echo hi",
      runId: RunId.make("run-1"),
      ...overrides,
    },
  };
}

function makeMsg(id: string, role: "user" | "assistant", text: string): TimelineEntry {
  return {
    kind: "message",
    id,
    createdAt: "2026-04-01T10:00:00.000Z",
    message: {
      id: MessageId.make(id),
      role,
      text,
      createdAt: "2026-04-01T10:00:00.000Z",
      updatedAt: "2026-04-01T10:00:00.000Z",
      streaming: false,
      runId: RunId.make("run-1"),
    },
  };
}

describe("deriveMessagesTimelineRows (3 process modes x 2 commentary modes)", () => {
  const entries: TimelineEntry[] = [
    makeMsg("u1", "user", "Fix tests"),
    makeWork("w1", { createdAt: "2026-04-01T10:00:01.000Z" }),
    makeMsg("c1", "assistant", "Running the suite now"),
    makeWork("w2", { createdAt: "2026-04-01T10:00:03.000Z" }),
    makeWork("w3", { createdAt: "2026-04-01T10:00:04.000Z" }),
    makeMsg("a1", "assistant", "All green."),
  ];

  it("flat grouped + visible commentary keeps commentary on canvas and groups multi-tool runs", () => {
    const rows = deriveMessagesTimelineRows({
      timelineEntries: entries,
      isWorking: false,
      turnDiffSummaries: [],
      supportsConversationRollback: false,
      detailPolicy: resolveTimelineDetailPolicy({
        timelineProcessMode: "grouped",
        timelineCommentary: "visible",
        timelineRequestCards: false,
      }),
    });
    const kinds = rows.map((r) => r.kind);
    expect(kinds).toContain("message");
    expect(rows.some((r) => r.kind === "message" && r.id === "c1")).toBe(true);
    expect(rows.some((r) => r.kind === "work-toggle")).toBe(true);
  });

  it("flat grouped + grouped commentary folds commentary into a single activity block with no turn-fold", () => {
    const rows = deriveMessagesTimelineRows({
      timelineEntries: entries,
      isWorking: false,
      turnDiffSummaries: [],
      supportsConversationRollback: false,
      detailPolicy: resolveTimelineDetailPolicy({
        timelineProcessMode: "grouped",
        timelineCommentary: "grouped",
        timelineRequestCards: false,
      }),
    });
    expect(rows.some((r) => r.kind === "message" && r.id === "c1")).toBe(false);
    const toggles = rows.filter((r) => r.kind === "work-toggle");
    expect(toggles).toHaveLength(1);
    expect(rows.some((r) => r.kind === "message" && r.id === "a1")).toBe(true);
  });

  it.each([false, true])(
    "keeps async replies on the canvas with grouped commentary (cards=%s)",
    (timelineRequestCards) => {
      const source = makeStreamingTimelineFixture().visibleTurnItems[0]!;
      const runId = RunId.make("run-1");
      for (const streaming of [false, true]) {
        for (const phase of [undefined, "commentary"] as const) {
          const asyncReply = {
            ...makeTimelineMessageEntry({ id: "notice", role: "assistant", runId, streaming }),
            projectedItem: makeProjectedTurnItem({
              source,
              runId,
              ordinal: 2,
              item: {
                type: "assistant_message",
                id: TurnItemId.make("notice"),
                delivery: "async",
                ...(phase ? { phase } : {}),
                streaming,
                status: streaming ? "running" : "completed",
              },
            }),
          };
          const rows = deriveMessagesTimelineRows({
            timelineEntries: entries.map((entry) => (entry.id === "c1" ? asyncReply : entry)),
            isWorking: streaming,
            runningRunId: streaming ? runId : null,
            turnDiffSummaries: [],
            supportsConversationRollback: false,
            detailPolicy: resolveTimelineDetailPolicy({
              timelineProcessMode: "grouped",
              timelineCommentary: "grouped",
              timelineRequestCards,
            }),
          });
          expect(rows.filter((row) => row.kind === "message" && row.id === "notice")).toHaveLength(
            1,
          );
        }
      }
    },
  );

  it("flat expanded and full render work entries inline without work-toggle grouping", () => {
    for (const mode of ["expanded", "full"] as const) {
      const rows = deriveMessagesTimelineRows({
        timelineEntries: entries,
        isWorking: false,
        turnDiffSummaries: [],
        supportsConversationRollback: false,
        detailPolicy: resolveTimelineDetailPolicy({
          timelineProcessMode: mode,
          timelineCommentary: "visible",
          timelineRequestCards: false,
        }),
      });
      expect(rows.some((r) => r.kind === "work-toggle")).toBe(false);
      expect(rows.filter((r) => r.kind === "work")).toHaveLength(3);
    }
  });
});
