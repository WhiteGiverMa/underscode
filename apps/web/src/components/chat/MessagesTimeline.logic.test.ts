import { ThreadId, type WorktreeSetupSnapshot } from "@t3tools/contracts";
import {
  CheckpointRef,
  TurnItemId,
  RuntimeRequestId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import {
  deriveTimelineEntriesFromVisibleTurnItems,
  deriveTimelineEntriesFromVisibleTurnItemsWithState,
  workEntryDisplayIndicatesToolFailure,
  type TimelineEntry,
} from "../../session-logic";
import {
  entriesFromVisibleTurnItems,
  makeMessagesTimelineRowsInput,
  makeStreamingTimelineFixture,
  makeStreamingWorkTimelineFixture,
  makeTimelineMessageEntry,
  makeTimelineWorkEntry,
  withStreamedAssistantText,
  withStreamedText,
} from "../../test-fixtures";
import type { TurnDiffSummary } from "../../types";
import { describe, expect, it } from "vite-plus/test";
import { MessageId, RunId } from "@t3tools/contracts";
import {
  computeStableMessagesTimelineRows,
  deriveMessagesTimelineRows,
  deriveMessagesTimelineRowsWithState,
  replaceStreamingMessageRows,
  workEntryDisplayLabel,
  workEntryIsVisibleInGroup,
  type MessagesTimelineRow,
} from "./MessagesTimeline.logic";
import { createTimelineDisclosureState } from "./timelineDisclosureStore";
import { resolveTimelineDetailPolicy } from "./transcriptPolicy";

describe("deriveMessagesTimelineRows", () => {
  it.each(["running", "completed", "superseded"] as const)(
    "keeps system notices visible as non-failing warnings through %s work",
    (state) => {
      const fixture = makeStreamingTimelineFixture();
      const message =
        "Claude changed its safety mode.\nReview the active permission settings before continuing.";
      const source: OrchestrationV2ProjectedTurnItem = {
        ...fixture.visibleTurnItems[0]!,
        sourceItemId: TurnItemId.make("safety-notice"),
        item: {
          id: TurnItemId.make("safety-notice"),
          threadId: fixture.threadId,
          runId: fixture.runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          startedAt: DateTime.makeUnsafe(fixture.time(1)),
          completedAt: DateTime.makeUnsafe(fixture.time(1)),
          updatedAt: DateTime.makeUnsafe(fixture.time(1)),
          type: "system_notice",
          message,
          title: message,
          status: "completed",
        },
      };
      const [notice] = entriesFromVisibleTurnItems([source]);
      if (notice?.kind !== "work") throw new Error("Expected a notice work entry");
      expect(notice.entry.projectedItem).toBe(source);
      expect(notice.entry.sourceActivityKind).toBe("runtime.warning");
      expect(workEntryDisplayLabel(notice.entry, undefined)).toBe(message);
      expect(workEntryDisplayIndicatesToolFailure(notice.entry)).toBe(false);
      const rows = deriveMessagesTimelineRows({
        timelineEntries: [
          {
            ...notice,
            ...(state === "superseded"
              ? {
                  attempt: {
                    id: "old-attempt" as never,
                    runId: fixture.runId,
                    status: "superseded" as const,
                    attemptOrdinal: 0,
                    rootNodeId: "old-root" as never,
                    completedAt: null,
                  },
                }
              : {}),
          },
          makeTimelineWorkEntry({
            id: "nearby-tool",
            createdAt: notice.createdAt,
            label: "Ran command",
            tone: "tool",
            entry: {
              runId: fixture.runId,
              toolLifecycleStatus: "completed",
            },
          }),
          makeTimelineMessageEntry({
            id: "terminal-message",
            role: "assistant",
            text: "Continuing with the selected settings.",
            createdAt: notice.createdAt,
            runId: fixture.runId,
            streaming: state === "running",
          }),
        ],
        isWorking: state === "running",
        activeTurnStartedAt: notice.createdAt,
        latestRun: {
          runId: fixture.runId,
          status: state === "running" ? "running" : "completed",
          startedAt: notice.createdAt,
          completedAt: state === "running" ? null : notice.createdAt,
        },
        turnDiffSummaries: [],
        supportsConversationRollback: false,
      });
      const row = rows.find(
        (row) => row.kind === "work" && row.groupedEntries.includes(notice.entry),
      );
      expect(row).toMatchObject({ kind: "work", groupedEntries: [notice.entry] });
    },
  );

  it.each([false])(
    "gives live compaction the activity slot and restores Thinking (runless: %s)",
    (runless) => {
      const fixture = makeStreamingTimelineFixture();
      const last = fixture.visibleTurnItems.at(-1)!;
      if (last.item.type !== "assistant_message") throw new Error("Expected assistant fixture");
      const compact = {
        ...last,
        item: {
          ...last.item,
          type: "compaction" as const,
          status: "running" as const,
          driver: null,
          beforeTokenCount: 899_000,
        },
      };
      const input = {
        isWorking: true,
        runningRunId: fixture.runId,
        activeTurnStartedAt: fixture.time(5),
        turnDiffSummaries: [],
        supportsConversationRollback: false,
      };
      const runningEntries = entriesFromVisibleTurnItems([
        ...fixture.visibleTurnItems.slice(0, -1),
        compact,
      ]);
      const runningRows = deriveMessagesTimelineRows({
        ...input,
        runningRunId: runless ? null : fixture.runId,
        runlessWorkActive: runless,
        timelineEntries: runless
          ? runningEntries.map((entry) =>
              entry.kind === "work" ? { ...entry, entry: { ...entry.entry, runId: null } } : entry,
            )
          : runningEntries,
      });
      expect(runningRows.find((row) => row.kind === "context-compaction")).toMatchObject({
        active: true,
        label: "Compacting context",
      });
      expect(runningRows.some((row) => row.kind === "thinking")).toBe(false);

      const completedRows = deriveMessagesTimelineRows({
        ...input,
        timelineEntries: entriesFromVisibleTurnItems([
          ...fixture.visibleTurnItems.slice(0, -1),
          {
            ...compact,
            item: { ...compact.item, status: "completed", afterTokenCount: 19_000 },
          },
        ]),
      });
      expect(completedRows.find((row) => row.kind === "context-compaction")).toMatchObject({
        active: false,
        label: "Context compacted 899K → 19K tokens",
        tokenCounts: { before: "899K", after: "19K" },
      });
      expect(completedRows.at(-1)?.kind).toBe("thinking");

      const settledRows = deriveMessagesTimelineRows({
        ...input,
        isWorking: false,
        timelineEntries: runningEntries,
      });
      expect(settledRows.find((row) => row.kind === "context-compaction")).toMatchObject({
        active: false,
      });
      const stable = computeStableMessagesTimelineRows(runningRows, {
        result: [],
        byId: new Map(),
      });
      expect(computeStableMessagesTimelineRows(settledRows, stable).result).toEqual(settledRows);
    },
  );

  it("formats the compaction label in the app locale", () => {
    const fixture = makeStreamingTimelineFixture();
    const last = fixture.visibleTurnItems.at(-1)!;
    if (last.item.type !== "assistant_message") throw new Error("Expected assistant fixture");
    const compact = {
      ...last,
      item: {
        ...last.item,
        type: "compaction" as const,
        status: "completed" as const,
        driver: null,
        beforeTokenCount: 45_600,
        afterTokenCount: 12_500,
      },
    };
    const rows = deriveMessagesTimelineRows({
      locale: "de",
      timelineEntries: deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [...fixture.visibleTurnItems.slice(0, -1), compact],
        optimisticMessages: [],
        locale: "de",
      }),
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaries: [],
      supportsConversationRollback: false,
    });
    expect(rows.find((row) => row.kind === "context-compaction")).toMatchObject({
      label: "Context compacted 45,6K → 12,5K tokens",
      tokenCounts: { before: "45,6K", after: "12,5K" },
    });
  });

  it("rewinds the first visible run to thread start after a rewind", () => {
    const checkpoint = {
      runId: "turn-1" as never,
      completedAt: "2026-01-01T00:00:30Z",
      assistantMessageId: "assistant-1" as never,
      checkpointTurnCount: 2,
      checkpointRef: "checkpoint-1" as never,
      status: "ready" as const,
      files: [{ path: "src/index.ts", kind: "modified", additions: 3, deletions: 1 }],
    };

    const rows = deriveMessagesTimelineRows({
      timelineEntries: [
        makeTimelineMessageEntry({
          id: "user-1",
          entryId: "user-entry",
          role: "user",
          text: "Do the thing",
          createdAt: "2026-01-01T00:00:00Z",
          runId: "turn-1" as never,
          message: { inputIntent: "turn_start" },
        }),
        makeTimelineMessageEntry({
          id: "assistant-1",
          entryId: "assistant-entry",
          role: "assistant",
          text: "Done",
          createdAt: "2026-01-01T00:00:20Z",
          runId: "turn-1" as never,
          updatedAt: "2026-01-01T00:00:30Z",
        }),
      ],
      isWorking: false,
      activeTurnStartedAt: null,
      turnDiffSummaries: [checkpoint],
      supportsConversationRollback: true,
      threadStartCheckpointAvailable: true,
    });

    const userRow = rows.find(
      (row): row is Extract<(typeof rows)[number], { kind: "message" }> =>
        row.kind === "message" && row.message.role === "user",
    );
    expect(userRow?.revertTurnCount).toBe(0);
  });

  it("does not show Thinking once the provider turn has ended or its reply is streaming", () => {
    const input = {
      timelineEntries: [
        makeTimelineMessageEntry({
          id: "user",
          entryId: "user-entry",
          role: "user" as const,
          text: "Take over the queue",
          createdAt: "2026-01-01T00:00:00Z",
          runId: "turn-1" as never,
        }),
      ],
      latestRun: {
        runId: "turn-1" as never,
        status: "running" as const,
        startedAt: "2026-01-01T00:00:00Z",
        completedAt: null,
      },
      isWorking: true,
      activeTurnStartedAt: "2026-01-01T00:00:00Z",
      turnDiffSummaries: [],
      supportsConversationRollback: false,
    };

    expect(deriveMessagesTimelineRows(input).at(-1)?.kind).toBe("thinking");
    const ended = deriveMessagesTimelineRows({
      ...input,
      latestRun: { ...input.latestRun, turnEnded: true },
    });
    expect(ended.some((row) => row.kind === "thinking")).toBe(false);

    const streamingReply = deriveMessagesTimelineRows({
      ...input,
      timelineEntries: [
        ...input.timelineEntries,
        makeTimelineMessageEntry({
          id: "assistant",
          entryId: "assistant-entry",
          role: "assistant" as const,
          text: "Here is the first paragraph of the answer",
          createdAt: "2026-01-01T00:00:05Z",
          runId: "turn-1" as never,
          updatedAt: "2026-01-01T00:00:06Z",
          streaming: true,
        }),
      ],
    });
    expect(streamingReply.at(-1)?.id).toBe("assistant-entry");
    expect(streamingReply.some((row) => row.kind === "thinking")).toBe(false);
  });

  it("keeps an actually running tool in the shared activity row", () => {
    const rows = deriveMessagesTimelineRows({
      timelineEntries: [
        makeTimelineWorkEntry({
          id: "running-command-entry",
          createdAt: "2026-01-01T00:00:05Z",
          label: "Running rg",
          tone: "tool" as const,
          entry: {
            id: "running-command",
            runId: "turn-1" as never,
            command: "rg toolCall",
            requestKind: "command",
            toolLifecycleStatus: "inProgress" as const,
          },
        }),
        makeTimelineWorkEntry({
          id: "completed-edit-entry",
          createdAt: "2026-01-01T00:00:06Z",
          label: "Edited files",
          tone: "tool" as const,
          entry: {
            id: "completed-edit",
            runId: "turn-1" as never,
            requestKind: "file-change",
            changedFiles: ["src/one.ts", "src/two.ts"],
            toolLifecycleStatus: "completed" as const,
          },
        }),
        makeTimelineWorkEntry({
          id: "completed-command-entry",
          createdAt: "2026-01-01T00:00:07Z",
          label: "Ran tests",
          tone: "tool" as const,
          entry: {
            id: "completed-command",
            runId: "turn-1" as never,
            command: "vp test run",
            requestKind: "command",
            toolLifecycleStatus: "completed" as const,
          },
        }),
      ],
      latestRun: {
        runId: "turn-1" as never,
        status: "running",
        startedAt: "2026-01-01T00:00:00Z",
        completedAt: null,
      },
      isWorking: true,
      activeTurnStartedAt: "2026-01-01T00:00:00Z",
      turnDiffSummaries: [],
      supportsConversationRollback: false,
    });

    expect(rows.map((row) => row.kind)).toEqual(["working", "work-live"]);
    expect(rows.some((row) => row.kind === "thinking")).toBe(false);
    expect(rows.find((row) => row.kind === "work-live")).toMatchObject({
      entry: { id: "running-command" },
      active: true,
      groupedEntries: [
        { id: "running-command" },
        { id: "completed-edit" },
        { id: "completed-command" },
      ],
    });
  });
});

describe("streaming v2 row projection", () => {
  function fixture(text = "") {
    const source = makeStreamingTimelineFixture(text);
    const timelineInput = { visibleTurnItems: source.visibleTurnItems, optimisticMessages: [] };
    const timeline = deriveTimelineEntriesFromVisibleTurnItemsWithState(timelineInput);
    const input = {
      timelineEntries: timeline.entries,
      latestRun: {
        runId: source.runId,
        status: "running" as const,
        startedAt: source.time(5),
        completedAt: null,
      },
      runningRunId: source.runId,
      isWorking: true,
      activeTurnStartedAt: source.time(5),
      turnDiffSummaries: [
        {
          runId: source.historyRunId,
          checkpointTurnCount: 1,
          checkpointRef: CheckpointRef.make("refs/t3/checkpoints/history"),
          status: "ready",
          files: [],
          assistantMessageId: MessageId.make("history-assistant"),
          completedAt: source.time(4),
        },
      ] satisfies ReadonlyArray<TurnDiffSummary>,
      supportsConversationRollback: true,
    } satisfies Parameters<typeof deriveMessagesTimelineRows>[0];
    return { ...source, timelineInput, timeline, input };
  }

  const updateText = withStreamedAssistantText;

  it("patches request-card streaming replies in place without rebuilding unchanged rows", () => {
    const baseFixture = fixture("Partial");
    const thoughtProjected: OrchestrationV2ProjectedTurnItem = {
      position: baseFixture.visibleTurnItems.length - 1,
      visibility: "local",
      sourceThreadId: baseFixture.threadId,
      sourceItemId: TurnItemId.make("live-reply-thought"),
      item: {
        ...baseFixture.base("live-reply-thought", baseFixture.runId, 7),
        type: "reasoning",
        text: "Drafting reply.",
        streaming: false,
      },
    };
    const withThoughtItems = [
      ...baseFixture.visibleTurnItems.slice(0, -1),
      thoughtProjected,
      {
        ...baseFixture.visibleTurnItems.at(-1)!,
        position: baseFixture.visibleTurnItems.length,
      },
    ];
    const initialTimelineInput = {
      visibleTurnItems: withThoughtItems,
      optimisticMessages: [],
    };
    const initialTimeline =
      deriveTimelineEntriesFromVisibleTurnItemsWithState(initialTimelineInput);
    const detailPolicy = resolveTimelineDetailPolicy({
      timelineProcessMode: "full",
      timelineRequestCards: true,
    });
    const previous = deriveMessagesTimelineRowsWithState({
      ...baseFixture.input,
      timelineEntries: initialTimeline.entries,
      detailPolicy,
      sessionRequests: null,
    });
    const timelineInput = {
      ...initialTimelineInput,
      visibleTurnItems: updateText(withThoughtItems, "Partial response"),
    };
    const timeline = deriveTimelineEntriesFromVisibleTurnItemsWithState(
      timelineInput,
      initialTimeline,
    );
    const input = {
      ...baseFixture.input,
      timelineEntries: timeline.entries,
      detailPolicy,
      sessionRequests: null,
    };
    const next = replaceStreamingMessageRows(input, previous);

    expect(next).not.toBeNull();
    expect(next).toEqual(deriveMessagesTimelineRows(input));
    const previousHop = previous.rows.find(
      (row) => row.kind === "request-hop" && row.reply?.message.id === "live-assistant",
    );
    const nextHop = next?.find(
      (row) => row.kind === "request-hop" && row.reply?.message.id === "live-assistant",
    );
    expect(previousHop).toBeDefined();
    expect(nextHop).not.toBe(previousHop);
    expect(nextHop?.kind === "request-hop" && nextHop.reply?.message.text).toBe("Partial response");
    const previousReply = previous.rows.find(
      (row) => row.kind === "message" && row.message.id === "live-assistant",
    );
    const nextReply = next?.find(
      (row) => row.kind === "message" && row.message.id === "live-assistant",
    );
    expect(previousReply).toBeDefined();
    expect(nextReply).not.toBe(previousReply);
    expect(nextReply?.kind === "message" && nextReply.message.text).toBe("Partial response");
    for (const [index, row] of previous.rows.entries()) {
      const holdsStreamingReply =
        (row.kind === "message" || row.kind === "assistant-meta") &&
        row.message.id === "live-assistant";
      const holdsStreamingHop =
        (row.kind === "request-hop" && row.reply?.message.id === "live-assistant") ||
        (row.kind === "request-turn-group" &&
          row.hops.some(
            (hop) =>
              hop.running ||
              hop.thought?.streaming === true ||
              hop.reply?.message.streaming === true ||
              hop.reply?.message.id === "live-assistant",
          ));
      if (!holdsStreamingReply && !holdsStreamingHop) expect(next?.[index]).toBe(row);
    }
  });

  it.each([
    ["", "Now visible"],
    ["Visible", ""],
    ["Visible", "★ Insight\nKeep these line breaks"],
  ])("keeps row parity and history identity from %j to %j", (before, after) => {
    const initial = fixture(before);
    const previous = deriveMessagesTimelineRowsWithState({
      ...initial.input,
      availableRevertTurnCounts: new Map([[null, 0]]),
      pendingApprovalRequestIds: new Set<RuntimeRequestId>(),
    });
    Object.freeze(previous.rows);
    for (const row of previous.rows) Object.freeze(row);
    const timelineInput = {
      ...initial.timelineInput,
      visibleTurnItems: updateText(initial.visibleTurnItems, after),
    };
    const timeline = deriveTimelineEntriesFromVisibleTurnItemsWithState(
      timelineInput,
      initial.timeline,
    );
    const input = {
      ...initial.input,
      timelineEntries: timeline.entries,
      latestRun: { ...initial.input.latestRun },
      turnDiffSummaries: initial.input.turnDiffSummaries.map((summary) => ({ ...summary })),
      availableRevertTurnCounts: new Map([[null, 0]]),
      pendingApprovalRequestIds: new Set<RuntimeRequestId>(),
    };
    const next = deriveMessagesTimelineRowsWithState(input, previous);
    expect(next.rows).toEqual(
      deriveMessagesTimelineRows({
        ...input,
        timelineEntries: deriveTimelineEntriesFromVisibleTurnItems(timelineInput),
      }),
    );
    for (const [index, row] of previous.rows.entries()) {
      if (
        (row.kind === "message" || row.kind === "assistant-meta") &&
        row.message.id === "live-assistant"
      ) {
        expect(next.rows[index]).toMatchObject({ message: { text: after } });
        expect(next.rows[index]).toHaveProperty(
          "projectedItem",
          timelineInput.visibleTurnItems.at(-1),
        );
        expect(row.message.text).toBe(before);
      } else {
        expect(next.rows[index]).toBe(row);
      }
    }
  });

  it.each(["file", "image", "handoff", "streaming-image"] as const)(
    "keeps history references with %s previews through the v2 materializer",
    (kind) => {
      const initial = fixture("Partial");
      const image = {
        type: "image" as const,
        id: "image",
        name: "image.png",
        mimeType: "image/png",
        sizeBytes: 42,
      };
      const file = {
        type: "file" as const,
        id: "file",
        name: "file.txt",
        mimeType: "text/plain",
        sizeBytes: 8,
      };
      const timelineInput = {
        ...initial.timelineInput,
        visibleTurnItems: initial.visibleTurnItems.map((row, index) =>
          (row.item.type === "user_message" && index === 0) ||
          (row.item.type === "assistant_message" &&
            row.item.streaming &&
            kind === "streaming-image")
            ? {
                ...row,
                item: { ...row.item, attachments: kind === "file" ? [file] : [image, file] },
              }
            : row,
        ),
        attachmentUrlById: new Map([
          [image.id, kind === "handoff" ? "blob:handoff" : "https://server.test/image"],
        ]),
      };
      const timeline = deriveTimelineEntriesFromVisibleTurnItemsWithState(timelineInput);
      const input = { ...initial.input, timelineEntries: timeline.entries };
      const previous = deriveMessagesTimelineRowsWithState(input);
      const nextTimelineInput = {
        ...timelineInput,
        visibleTurnItems: updateText(timelineInput.visibleTurnItems, "Next token"),
        attachmentUrlById: new Map(timelineInput.attachmentUrlById),
      };
      const nextTimeline = deriveTimelineEntriesFromVisibleTurnItemsWithState(
        nextTimelineInput,
        timeline,
      );
      const nextInput = { ...input, timelineEntries: nextTimeline.entries };
      const next = deriveMessagesTimelineRowsWithState(nextInput, previous);
      expect(next.rows).toEqual(deriveMessagesTimelineRows(nextInput));
      for (const [index, row] of previous.rows.entries()) {
        if (
          (row.kind === "message" || row.kind === "assistant-meta") &&
          row.message.id === "live-assistant"
        )
          continue;
        expect(next.rows[index]).toBe(row);
      }
      const renewedInput = {
        ...nextTimelineInput,
        attachmentUrlById: new Map([[image.id, "https://renewed.test/image"]]),
      };
      const renewedTimeline = deriveTimelineEntriesFromVisibleTurnItemsWithState(
        renewedInput,
        nextTimeline,
      );
      const renewedRowsInput = { ...input, timelineEntries: renewedTimeline.entries };
      const renewed = deriveMessagesTimelineRowsWithState(renewedRowsInput, next);
      expect(renewed.rows).toEqual(deriveMessagesTimelineRows(renewedRowsInput));
      if (kind !== "file") {
        expect(renewed.rows.find((row) => row.id === "history-user")).toMatchObject({
          message: { attachments: [{ previewUrl: "https://renewed.test/image" }, file] },
        });
      }
    },
  );

  it.each(["reasoning"] as const)(
    "keeps every row not holding streaming %s text when it changes",
    (kind) => {
      const source = makeStreamingWorkTimelineFixture(kind);
      const rowsInput = (timelineEntries: ReadonlyArray<TimelineEntry>) => ({
        timelineEntries,
        latestRun: {
          runId: source.runId,
          status: "running" as const,
          startedAt: source.time(5),
          completedAt: null,
        },
        runningRunId: source.runId,
        isWorking: true,
        activeTurnStartedAt: source.time(5),
        turnDiffSummaries: [],
        supportsConversationRollback: true,
      });
      let timelineInput = {
        visibleTurnItems: withStreamedText(
          source.visibleTurnItems,
          source.streamingItemId,
          "Let",
          source.time(20),
        ),
        optimisticMessages: [],
      };
      let timeline = deriveTimelineEntriesFromVisibleTurnItemsWithState(timelineInput);
      let projection = deriveMessagesTimelineRowsWithState(rowsInput(timeline.entries));
      for (const [step, text] of ["Let me", "Let me check the tests"].entries()) {
        timelineInput = {
          visibleTurnItems: withStreamedText(
            timelineInput.visibleTurnItems,
            source.streamingItemId,
            text,
            source.time(21 + step),
          ),
          optimisticMessages: [],
        };
        const previous = projection;
        timeline = deriveTimelineEntriesFromVisibleTurnItemsWithState(timelineInput, timeline);
        projection = deriveMessagesTimelineRowsWithState(rowsInput(timeline.entries), previous);
        expect(projection.rows).toEqual(
          deriveMessagesTimelineRows(
            rowsInput(deriveTimelineEntriesFromVisibleTurnItems(timelineInput)),
          ),
        );
        expect(projection.rows).toHaveLength(previous.rows.length);
        for (const [index, row] of previous.rows.entries()) {
          const holdsItem =
            row.id === source.streamingItemId ||
            ((row.kind === "work" || row.kind === "work-live") &&
              row.groupedEntries.some((entry) => entry.id === source.streamingItemId));
          if (!holdsItem) expect(projection.rows[index]).toBe(row);
        }
      }
    },
  );

  it.each(["reasoning"] as const)(
    "matches a full derivation when streaming %s text turns blank or completes",
    (kind) => {
      const source = makeStreamingWorkTimelineFixture(kind);
      const rowsInput = (timelineEntries: ReadonlyArray<TimelineEntry>) => ({
        timelineEntries,
        latestRun: {
          runId: source.runId,
          status: "running" as const,
          startedAt: source.time(5),
          completedAt: null,
        },
        runningRunId: source.runId,
        isWorking: true,
        activeTurnStartedAt: source.time(5),
        turnDiffSummaries: [],
        supportsConversationRollback: true,
      });
      let visibleTurnItems = source.visibleTurnItems;
      let timeline = deriveTimelineEntriesFromVisibleTurnItemsWithState({
        visibleTurnItems,
        optimisticMessages: [],
      });
      let projection = deriveMessagesTimelineRowsWithState(rowsInput(timeline.entries));
      const steps = [
        ...["Let", " ", "Let me"].map(
          (text, step) => (rows: typeof visibleTurnItems) =>
            withStreamedText(rows, source.streamingItemId, text, source.time(20 + step)),
        ),
        (rows: typeof visibleTurnItems) =>
          rows.map((row) =>
            row.item.id === source.streamingItemId &&
            (row.item.type === "reasoning" || row.item.type === "proposed_plan")
              ? {
                  ...row,
                  item: {
                    ...row.item,
                    status: "completed" as const,
                    streaming: false,
                    completedAt: DateTime.makeUnsafe(source.time(30)),
                    updatedAt: DateTime.makeUnsafe(source.time(30)),
                  },
                }
              : row,
          ),
      ];
      for (const step of steps) {
        visibleTurnItems = step(visibleTurnItems);
        const timelineInput = { visibleTurnItems, optimisticMessages: [] };
        timeline = deriveTimelineEntriesFromVisibleTurnItemsWithState(timelineInput, timeline);
        expect(timeline.entries).toEqual(deriveTimelineEntriesFromVisibleTurnItems(timelineInput));
        projection = deriveMessagesTimelineRowsWithState(rowsInput(timeline.entries), projection);
        expect(projection.rows).toEqual(
          deriveMessagesTimelineRows(
            rowsInput(deriveTimelineEntriesFromVisibleTurnItems(timelineInput)),
          ),
        );
      }
    },
  );

  /**
   * Four settled turns, each a user message, a tool entry and an assistant reply. The second test
   * also streams the turn-1 reply so a text patch can be applied before a structural delta.
   */
  function segmentCacheFixture(options: {
    readonly runPrefix: string;
    readonly idPrefix?: string;
    readonly streamingTurn?: number;
  }) {
    const idPrefix = options.idPrefix ?? "";
    const runIds = Array.from({ length: 4 }, (_, turn) =>
      RunId.make(`${options.runPrefix}-run-${turn}`),
    );
    const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
    const entries = runIds.flatMap((runId, turn) => [
      makeTimelineMessageEntry({
        id: `${idPrefix}user-${turn}`,
        role: "user",
        createdAt: at(turn * 10),
      }),
      makeTimelineWorkEntry({
        id: `${idPrefix}work-${turn}`,
        createdAt: at(turn * 10 + 1),
        tone: "tool",
        label: `Tool ${turn}`,
        entry: {
          itemType: "dynamic_tool",
          toolLifecycleStatus: "completed",
          detail: `output-${turn}`,
        },
      }),
      makeTimelineMessageEntry({
        id: `${idPrefix}assistant-${turn}`,
        role: "assistant",
        runId,
        createdAt: at(turn * 10 + 2),
        ...(options.streamingTurn === turn ? { streaming: true } : {}),
      }),
    ]);
    const withWorkDetail = (
      baseEntries: ReadonlyArray<TimelineEntry>,
      workId: string,
      detail: string,
    ) =>
      baseEntries.map((entry) =>
        entry.id === workId
          ? makeTimelineWorkEntry({
              id: entry.id,
              createdAt: entry.createdAt,
              tone: "tool",
              label: "Tool 1",
              entry: { itemType: "dynamic_tool", toolLifecycleStatus: "completed", detail },
            })
          : entry,
      );
    const withAssistantText = (assistantId: string, text: string) =>
      entries.map((entry) =>
        entry.id === assistantId
          ? makeTimelineMessageEntry({
              id: assistantId,
              role: "assistant",
              runId: runIds[1]!,
              createdAt: entry.createdAt,
              text,
              streaming: true,
            })
          : entry,
      );
    return { entries, withWorkDetail, withAssistantText };
  }

  it("keeps text patches fresh when a later structural delta reuses capsule segments", () => {
    const { entries, withWorkDetail, withAssistantText } = segmentCacheFixture({
      runPrefix: "capsule",
      idPrefix: "capsule-",
      streamingTurn: 1,
    });
    const detailPolicy = resolveTimelineDetailPolicy({
      timelineProcessMode: "expanded",
      timelineRequestCards: true,
    });
    const input = makeMessagesTimelineRowsInput(entries, { detailPolicy });
    const previous = deriveMessagesTimelineRowsWithState(input);
    const textEntries = withAssistantText("capsule-assistant-1", "fresh streamed text");
    const textProjection = deriveMessagesTimelineRowsWithState(
      { ...input, timelineEntries: textEntries },
      previous,
    );
    expect(textProjection.stats.textFastPath).toBe(true);
    const changedEntries = withWorkDetail(textEntries, "capsule-work-1", "changed");
    const nextInput = { ...input, timelineEntries: changedEntries };
    const next = deriveMessagesTimelineRowsWithState(nextInput, textProjection);
    expect(next.rows).toEqual(deriveMessagesTimelineRows(nextInput));
    expect(next.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "message",
          id: "capsule-assistant-1",
          message: expect.objectContaining({ text: "fresh streamed text" }),
        }),
      ]),
    );
  });
});

it("keeps the working header in place across worktree setup handoff", () => {
  const snapshot: WorktreeSetupSnapshot = {
    threadId: ThreadId.make("thread-setup"),
    phase: "running",
    startedAt: "2026-01-01T00:00:00Z",
    endedAt: null,
    branch: "feature",
    baseRef: "main",
    worktreePath: null,
    setupScript: null,
    stages: [],
    error: null,
    sequence: 3,
  };
  const userEntry = {
    id: "user-entry",
    kind: "message",
    createdAt: "2026-01-01T00:00:00Z",
    message: {
      id: "user-1" as never,
      role: "user",
      text: "Build it",
      runId: null,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      streaming: false,
    },
  } as const;
  const assistantEntry = {
    id: "assistant-entry",
    kind: "message",
    createdAt: "2026-01-01T00:00:30Z",
    message: {
      id: "assistant-1" as never,
      role: "assistant",
      text: "On it",
      runId: "turn-1" as never,
      createdAt: "2026-01-01T00:00:30Z",
      updatedAt: "2026-01-01T00:00:30Z",
      streaming: true,
    },
  } as const;
  const withoutMessages = deriveMessagesTimelineRows({
    timelineEntries: [],
    isWorking: true,
    activeTurnStartedAt: "2026-01-01T00:00:00Z",
    turnDiffSummaries: [],
    supportsConversationRollback: false,
    worktreeSetup: snapshot,
  });
  expect(withoutMessages).toEqual([
    { kind: "working", id: "working-indicator-row", createdAt: snapshot.startedAt },
    {
      kind: "worktree-setup",
      id: "worktree-setup-row",
      createdAt: "2026-01-01T00:00:00Z",
      snapshot,
      embedded: false,
    },
  ]);

  const withMessages = deriveMessagesTimelineRows({
    timelineEntries: [userEntry, assistantEntry],
    isWorking: true,
    activeTurnStartedAt: "2026-01-01T00:00:00Z",
    turnDiffSummaries: [],
    supportsConversationRollback: false,
    worktreeSetup: { ...snapshot, phase: "failed" },
  });
  expect(withMessages.map((row) => row.kind)).toEqual([
    "message",
    "worktree-setup",
    "working",
    "message",
  ]);

  const stage = (id: "agent" | "setup-script", status: "done" | "running") =>
    ({
      id,
      status,
      startedAt: "2026-01-01T00:00:10Z",
      endedAt: status === "done" ? "2026-01-01T00:00:11Z" : null,
      percent: null,
      detail: null,
      tail: [],
    }) as const;
  const asyncSnapshot: WorktreeSetupSnapshot = {
    ...snapshot,
    stages: [stage("setup-script", "running"), stage("agent", "done")],
  };
  const liveTurn = {
    runId: "turn-1" as never,
    status: "running",
    startedAt: "2026-01-01T00:00:11Z",
    completedAt: null,
  } as const;
  const asyncRows = deriveMessagesTimelineRows({
    timelineEntries: [userEntry],
    latestRun: liveTurn,
    isWorking: true,
    activeTurnStartedAt: "2026-01-01T00:00:00Z",
    turnDiffSummaries: [],
    supportsConversationRollback: false,
    worktreeSetup: asyncSnapshot,
  });
  expect(asyncRows.map((row) => row.kind)).toEqual(["message", "working", "thinking"]);

  const endedTurnRows = deriveMessagesTimelineRows({
    timelineEntries: [userEntry],
    latestRun: { ...liveTurn, status: "completed", completedAt: "2026-01-01T00:00:20Z" },
    isWorking: false,
    activeTurnStartedAt: null,
    turnDiffSummaries: [],
    supportsConversationRollback: false,
    worktreeSetup: asyncSnapshot,
  });
  expect(endedTurnRows.map((row) => row.kind)).toEqual(["message", "worktree-setup"]);
  expect(endedTurnRows[1]).toMatchObject({ snapshot: asyncSnapshot, embedded: true });

  const zenAnsweredRows = deriveMessagesTimelineRows({
    timelineEntries: [
      userEntry,
      { ...assistantEntry, message: { ...assistantEntry.message, streaming: false } },
    ],
    latestRun: { ...liveTurn, turnEnded: true },
    isWorking: true,
    activeTurnStartedAt: "2026-01-01T00:00:00Z",
    turnDiffSummaries: [],
    supportsConversationRollback: false,
    toolCallVisibility: "zen",
    worktreeSetup: asyncSnapshot,
  });
  expect(zenAnsweredRows.map((row) => row.kind)).toEqual(["message", "worktree-setup", "message"]);

  const handoffRows = deriveMessagesTimelineRows({
    timelineEntries: [userEntry],
    isWorking: true,
    activeTurnStartedAt: "2026-01-01T00:00:00Z",
    turnDiffSummaries: [],
    supportsConversationRollback: false,
    worktreeSetup: asyncSnapshot,
  });
  expect(handoffRows.map((row) => row.kind)).toEqual(["message", "working", "worktree-setup"]);
  expect(handoffRows[2]).toMatchObject({ kind: "worktree-setup", embedded: false });

  const settledRows = deriveMessagesTimelineRows({
    timelineEntries: [userEntry],
    isWorking: true,
    activeTurnStartedAt: "2026-01-01T00:00:00Z",
    turnDiffSummaries: [],
    supportsConversationRollback: false,
    worktreeSetup: {
      ...snapshot,
      phase: "done",
      stages: [stage("setup-script", "done"), stage("agent", "done")],
    },
  });
  expect(settledRows.map((row) => row.kind)).toEqual(["message", "working", "worktree-setup"]);

  const finishedRows = deriveMessagesTimelineRows({
    timelineEntries: [userEntry],
    latestRun: liveTurn,
    isWorking: true,
    activeTurnStartedAt: "2026-01-01T00:00:00Z",
    turnDiffSummaries: [],
    supportsConversationRollback: false,
    worktreeSetup: {
      ...asyncSnapshot,
      stages: [stage("setup-script", "done"), stage("agent", "done")],
    },
  });
  expect(finishedRows.map((row) => row.kind)).toEqual(["message", "working", "thinking"]);

  const followUpEntry = {
    ...userEntry,
    id: "follow-up-entry",
    createdAt: "2026-01-01T00:01:00Z",
    message: { ...userEntry.message, id: "user-2" as never, createdAt: "2026-01-01T00:01:00Z" },
  } as const;
  const followUpReply = {
    ...assistantEntry,
    id: "reply-2",
    createdAt: "2026-01-01T00:01:20Z",
    message: {
      ...assistantEntry.message,
      id: "assistant-2" as never,
      runId: "turn-2" as never,
      createdAt: "2026-01-01T00:01:20Z",
      streaming: false,
    },
  } as const;
  const settledSetupRows = (endedAt: string) =>
    deriveMessagesTimelineRows({
      timelineEntries: [userEntry, assistantEntry, followUpEntry, followUpReply],
      latestRun: {
        runId: "turn-2" as never,
        status: "completed",
        startedAt: "2026-01-01T00:01:10Z",
        completedAt: "2026-01-01T00:01:30Z",
      },
      isWorking: false,
      turnDiffSummaries: [],
      supportsConversationRollback: false,
      worktreeSetup: {
        ...snapshot,
        phase: "done",
        endedAt,
        stages: [{ ...stage("setup-script", "done"), status: "failed" }, stage("agent", "done")],
      },
    }).flatMap((row): string[] =>
      row.kind === "message" ? [row.message.id] : row.kind === "worktree-setup" ? [row.kind] : [],
    );
  expect(settledSetupRows("2026-01-01T00:02:00Z")).toEqual([
    "user-1",
    "assistant-1",
    "user-2",
    "assistant-2",
    "worktree-setup",
  ]);
  expect(settledSetupRows("2026-01-01T00:00:40Z")).toEqual([
    "user-1",
    "worktree-setup",
    "assistant-1",
    "user-2",
    "assistant-2",
  ]);
});

it("keeps compacted reasoning entries visible in work groups when textOmitted is set", () => {
  const threadId = ThreadId.make("thread-reasoning-visible");
  const now = DateTime.makeUnsafe("2026-06-20T00:00:00.000Z");
  const item: OrchestrationV2TurnItem = {
    id: TurnItemId.make("reasoning-omitted"),
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    type: "reasoning",
    text: "",
    textOmitted: true,
    streaming: false,
  };
  const projected: OrchestrationV2ProjectedTurnItem = {
    position: 0,
    visibility: "local",
    sourceThreadId: threadId,
    sourceItemId: item.id,
    item,
  };
  expect(
    workEntryIsVisibleInGroup({
      id: String(item.id),
      createdAt: "2026-06-20T00:00:00.000Z",
      label: "Thinking",
      tone: "thinking",
      itemType: "reasoning",
      projectedItem: projected,
    }),
  ).toBe(true);
});

describe.each([false, true])(
  "subagent and terminal projection with request cards = %s",
  (timelineRequestCards) => {
    const detailPolicy = resolveTimelineDetailPolicy({ timelineRequestCards });
    const visibleEntryIds = (rows: ReadonlyArray<MessagesTimelineRow>): string[] => {
      const ids: string[] = [];
      const appendHop = (hop: Extract<MessagesTimelineRow, { kind: "request-hop" }>) => {
        ids.push(...(hop.thought?.entries.map((entry) => entry.id) ?? []));
        ids.push(...hop.tools.map((entry) => entry.id));
        if (hop.reply) ids.push(hop.reply.id);
      };
      for (const row of rows) {
        if (row.kind === "event") {
          ids.push(...(row.subagents ?? [row.projectedItem]).map(({ item }) => item.id));
        } else if (row.kind === "message") {
          ids.push(row.id);
        } else if (row.kind === "request-hop") {
          appendHop(row);
        } else if (row.kind === "request-turn-group") {
          for (const item of row.items ?? row.hops.map((hop) => ({ kind: "hop" as const, hop }))) {
            if (item.kind === "hop") appendHop(item.hop);
            else ids.push(item.reply.id);
          }
        } else if ("flatBlockItems" in row && row.flatBlockItems) {
          for (const item of row.flatBlockItems) {
            ids.push(item.kind === "work" ? item.entry.id : item.id);
          }
        } else if ("groupedEntries" in row && row.groupedEntries) {
          ids.push(...row.groupedEntries.map((entry) => entry.id));
        }
      }
      return ids;
    };
    it("counts delegate_task children while their delegation rows trail the run", () => {
      const runId = RunId.make("delegate-waiting-run");
      const child = (id: string): TimelineEntry => ({
        id,
        kind: "event",
        createdAt: "2026-09-08T10:00:02Z",
        projectedItem: {
          item: {
            id,
            type: "subagent",
            runId,
            status: "running",
            origin: "app_owned",
            subagentId: id,
            prompt: id,
            childThreadId: null,
          },
        } as OrchestrationV2ProjectedTurnItem,
      });
      const delegation = (id: string, taskId: string): TimelineEntry => ({
        id,
        kind: "work",
        createdAt: "2026-09-08T10:00:03Z",
        entry: {
          id,
          runId,
          createdAt: "2026-09-08T10:00:03Z",
          label: "Delegated a child task",
          tone: "tool",
          itemType: "dynamic_tool",
          toolLifecycleStatus: "completed",
          projectedItem: {
            item: {
              id,
              runId,
              type: "dynamic_tool",
              status: "completed",
              toolName: "t3-code.delegate_task",
              input: { task: taskId },
              output: { taskId },
            },
          } as OrchestrationV2ProjectedTurnItem,
        },
      });
      const rows = deriveMessagesTimelineRows({
        detailPolicy,
        isWorking: true,
        runningRunId: runId,
        activeTurnStartedAt: null,
        turnDiffSummaries: [],
        supportsConversationRollback: false,
        timelineEntries: [
          child("a"),
          child("b"),
          delegation("delegate-a", "a"),
          delegation("delegate-b", "b"),
        ],
      });
      expect(rows.find((row) => row.kind === "thinking")).toMatchObject({
        label: "Waiting on 2 subagents",
      });
    });
    it("keeps live children inline, ordered and independently expandable per run", () => {
      const runId = RunId.make("agent-turn");
      const children: TimelineEntry[] = ["a", "b", "c", "d", "e", "f", "g"].map((id) => ({
        id,
        kind: "event",
        createdAt: "2026-09-08T10:00:02Z",
        projectedItem: {
          item: {
            type: "subagent",
            runId,
            id,
            subagentId: id,
            childThreadId: id,
            status:
              id === "a" ? "completed" : id === "e" ? "failed" : id === "f" ? "waiting" : "running",
          },
        } as OrchestrationV2ProjectedTurnItem,
      }));
      const project = (overrides: Array<[string, boolean]>) =>
        deriveMessagesTimelineRows({
          timelineEntries: [
            ...children,
            makeTimelineWorkEntry({
              id: "ordinary",
              label: "Run a check",
              tone: "tool",
              entry: { runId, toolLifecycleStatus: "completed" },
            }),
            makeTimelineWorkEntry({
              id: "important",
              label: "Input requested",
              tone: "tool",
              entry: { runId, itemType: "user_input_request" },
            }),
          ],
          runningRunId: runId,
          detailPolicy,
          isWorking: true,
          turnDiffSummaries: [],
          supportsConversationRollback: false,
          subagentRequests: new Map([[ThreadId.make("g"), "approval"]]),
          disclosureState: createTimelineDisclosureState("test", overrides),
        });
      const visible = (overrides: Array<[string, boolean]>) =>
        project(overrides).flatMap((row) =>
          row.kind === "event"
            ? (row.subagents ?? [row.projectedItem]).map(({ item }) => item.id)
            : [],
        );
      expect(visible([])).toEqual(["b", "c", "d", "e", "f", "g"]);
      expect(project([]).find((row) => row.kind === "event")).toMatchObject({
        agentDisclosure: { groupId: "agents:agent-turn", count: 1, expanded: false },
      });
      expect(visible([["work-group:agents:agent-turn", true]])).toEqual([
        "a",
        "b",
        "c",
        "d",
        "e",
        "f",
        "g",
      ]);
      expect(visible([["work-group:collapsed-work:agent-turn", false]])).toEqual(["e", "f", "g"]);
      expect(visible([["work-group:collapsed-work:other", false]])).toEqual(visible([]));
      const workIds = (overrides: Array<[string, boolean]>) =>
        project(overrides).flatMap((row) => {
          if (row.kind === "request-hop") return row.tools.map((entry) => entry.id);
          if (row.kind === "request-turn-group")
            return row.hops.flatMap((hop) => hop.tools.map((entry) => entry.id));
          return "groupedEntries" in row ? row.groupedEntries.map((entry) => entry.id) : [];
        });
      const collapsed = workIds([["work-group:collapsed-work:agent-turn", false]]);
      expect(collapsed).not.toContain("ordinary");
      expect(collapsed).toContain("important");
      expect(workIds([])).toContain("ordinary");
    });

    it("places the assistant footer below the matching interrupt", () => {
      const runId = RunId.make("interrupted");
      const rows = deriveMessagesTimelineRows({
        timelineEntries: [
          makeTimelineMessageEntry({ id: "reply", role: "assistant", text: "Partial", runId }),
          {
            id: "stop",
            kind: "event",
            createdAt: "2026-09-08T10:00:02Z",
            projectedItem: {
              item: { type: "run_interrupt_result", runId, id: "stop" },
            } as OrchestrationV2ProjectedTurnItem,
          },
        ],
        detailPolicy,
        isWorking: false,
        turnDiffSummaries: [],
        supportsConversationRollback: false,
      });
      expect(rows.map((row) => row.kind)).toEqual(["message", "event", "assistant-meta"]);
      expect(rows[0]).toMatchObject({ showAssistantMeta: false, assistantMetaBelow: true });
    });

    it.each([false, true])(
      "keeps two subagent cards and multi-wake process entries in chronological order, working=%s",
      (isWorking) => {
        const time = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
        const work = (
          id: string,
          run: string,
          second: number,
          notice?: "delegated_task" | "monitor",
        ) => ({
          kind: "work" as const,
          id,
          createdAt: time(second),
          entry: {
            id,
            runId: RunId.make(run),
            createdAt: time(second),
            label: id,
            tone: "info" as const,
            ...(notice
              ? {
                  itemType: "notification" as const,
                  projectedItem: {
                    item: {
                      type: "notification",
                      source:
                        notice === "monitor" ? { kind: notice } : { kind: notice, taskIds: [id] },
                      outcome: "completed",
                    },
                  } as never,
                }
              : {}),
          },
        });
        const answer = (id: string, run: string, second: number) =>
          makeTimelineMessageEntry({
            id,
            role: "assistant",
            text: id,
            runId: RunId.make(run),
            createdAt: time(second),
          });
        const project = (expanded: boolean) =>
          deriveMessagesTimelineRows({
            timelineEntries: [
              work("launch-tools", "initial", 1),
              ...["wake-a", "wake-b"].map((subagentId) => ({
                kind: "event" as const,
                id: `child-${subagentId}`,
                createdAt: time(2),
                projectedItem: {
                  item: {
                    id: `child-${subagentId}`,
                    type: "subagent",
                    runId: "initial",
                    subagentId,
                    status: "completed",
                  },
                } as never,
              })),
              answer("launched", "initial", 5),
              work("wake-a", "wake-a", 20, "delegated_task"),
              work("monitor-notice", "wake-a", 21, "monitor"),
              work("read-a", "wake-a", 22),
              answer("ack-a", "wake-a", 25),
              work("wake-b", "wake-b", 40, "delegated_task"),
              work("read-b", "wake-b", 41),
              ...(!isWorking ? [answer("summary", "wake-b", 45)] : []),
            ],
            latestRun: {
              runId: RunId.make("wake-b"),
              status: isWorking ? "running" : "completed",
              startedAt: time(40),
              completedAt: isWorking ? null : time(45),
            },
            disclosureState: createTimelineDisclosureState("test", [
              ["work-group:agents:initial", expanded],
            ]),
            detailPolicy,
            isWorking,
            activeTurnStartedAt: time(40),
            turnDiffSummaries: [],
            supportsConversationRollback: false,
          });
        const expected = [
          "child-wake-a",
          "child-wake-b",
          "launched",
          "wake-a",
          "monitor-notice",
          "read-a",
          "ack-a",
          "wake-b",
          "read-b",
          ...(!isWorking ? ["summary"] : []),
        ];
        const expectedIds = new Set(expected);
        const rows = project(false);
        const ids = visibleEntryIds(rows);
        expect(ids.filter((id) => expectedIds.has(id))).toEqual(expected);
        expect(rows.some((row) => row.kind === "event" && row.agentDisclosure !== undefined)).toBe(
          false,
        );
        expect(visibleEntryIds(project(true)).filter((id) => expectedIds.has(id))).toEqual(
          expected,
        );
      },
    );

    it("folds only subagent cards beyond the inline limit without hiding downstream wake entries", () => {
      const time = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
      const child = (id: string): TimelineEntry => ({
        kind: "event",
        id: `child-${id}`,
        createdAt: time(2),
        projectedItem: {
          item: {
            id: `child-${id}`,
            type: "subagent",
            runId: "initial",
            subagentId: id,
            status: "completed",
          },
        } as never,
      });
      const answer = (id: string, run: string, second: number) =>
        makeTimelineMessageEntry({
          id,
          role: "assistant",
          text: id,
          runId: RunId.make(run),
          createdAt: time(second),
        });
      const notice = (id: string, run: string, second: number, taskId: string) =>
        makeTimelineWorkEntry({
          id,
          createdAt: time(second),
          label: id,
          tone: "info",
          entry: {
            runId: RunId.make(run),
            itemType: "notification",
            projectedItem: {
              item: {
                type: "notification",
                runId: RunId.make(run),
                source: { kind: "delegated_task", taskIds: [taskId] },
                outcome: "completed",
              },
            } as never,
          },
        });
      const rows = deriveMessagesTimelineRows({
        timelineEntries: [
          ...["a", "b", "c", "d"].map(child),
          answer("launched", "initial", 5),
          notice("wake-a", "wake-a", 20, "a"),
          answer("ack-a", "wake-a", 25),
          notice("wake-b", "wake-b", 40, "b"),
          answer("summary", "wake-b", 45),
        ],
        latestRun: {
          runId: RunId.make("wake-b"),
          status: "completed",
          startedAt: time(40),
          completedAt: time(45),
        },
        detailPolicy,
        isWorking: false,
        turnDiffSummaries: [],
        supportsConversationRollback: false,
      });
      const ids = visibleEntryIds(rows);
      expect(ids.filter((id) => id.startsWith("child-"))).toEqual([
        "child-a",
        "child-b",
        "child-c",
      ]);
      expect(rows.find((row) => row.kind === "event")).toMatchObject({
        agentDisclosure: { groupId: "agents:initial", count: 1, expanded: false },
      });
      const downstream = ["launched", "wake-a", "ack-a", "wake-b", "summary"];
      const downstreamIds = new Set(downstream);
      expect(ids.filter((id) => downstreamIds.has(id))).toEqual(downstream);
    });
  },
);
