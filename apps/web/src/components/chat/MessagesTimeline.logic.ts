import { mSource, msg, plural, part } from "gt-react";
import * as Equal from "effect/Equal";
import { shallow } from "zustand/vanilla/shallow";
import { claudeResumeCompactionAge } from "@t3tools/shared/claudeCompaction";
import type { HandoffTimelineRun } from "@t3tools/client-runtime/handoff";
import { renderCodexDirectivesForCopy } from "~/markdown/markdownText";
import {
  commandDisplayText,
  commandProgramName,
} from "@t3tools/client-runtime/work-log/command-label";
import {
  commandlessCommandLabel,
  genericCommandStatusLabel,
  liveActivityToolStatus,
  normalizeCompactToolLabel,
  resolveWorkEntryToolPresentation,
  summarizeToolGroup,
  toolGroupAction,
  toolGroupSummaryKind,
  contextCompactionTokenCounts,
  type ToolGroupSummaryKind,
  type ViewedImage,
} from "@t3tools/client-runtime/work-log/presentation";
import {
  isStreamingMessageTextUpdate,
  isStreamingTurnItemTextUpdate,
  workEntryDisplayIndicatesToolFailure,
  workEntryIndicatesToolSuccess,
  workLogEntryIsToolLike,
  type TimelineEntry,
  type WorkLogEntry,
} from "../../session-logic";
import { type ChatMessage, type ProposedPlan, type TurnDiffSummary } from "../../types";
import {
  isCompactionCommandMessage,
  type MessageId,
  type WorktreeSetupSnapshot,
  type OrchestrationV2ProjectedTurnItem,
  type ProviderThreadId,
  type RunAttemptId,
  type RuntimeRequestId,
  type RunId,
  type ThreadId,
  type TurnItemId,
  type UsageSessionRequest,
} from "@t3tools/contracts";
import type { ThreadRunSummary } from "@t3tools/client-runtime/state/shell";
import type { ThreadHistoryGapSeam } from "@t3tools/client-runtime/state/threads";
import type { ToolCallVisibility } from "@t3tools/contracts/settings";
import { htmlRenderReferencesEqual, type HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { mcpAppReferencesEqual, type McpAppReference } from "@t3tools/shared/mcpApp";
import { formatWorkspaceRelativePath } from "../../filePathDisplay";
import type { MessageResolver } from "../../i18n/messages";
import { collectToolFilePaths } from "@t3tools/shared/toolActivity";
import {
  dynamicToolTitle,
  formatReadToolLabel,
  formatSearchToolLabel,
} from "@t3tools/shared/toolActivityCopy";
import { isHostPath } from "@t3tools/shared/path";
import {
  attachCreatedThreadSummaries,
  attachTrailingToolGroupsToAssistant,
  buildContextCompactionRowFromWorkEntry,
  buildPendingCompactionCommandRow,
  buildWaitingOnSubagentsThinkingRow,
  buildWorkingIndicatorRow,
  createTimelineRowPredicates,
  dateTimeMs,
  deferredWorkItemIds,
  deriveTimelineTurnFacts,
  finalizeProjectedTimelineRows,
  injectWorktreeSetupRows,
  isAttemptGroupExpanded,
  LIVE_ACTIVITY_ROW_ID,
  normalizeTimelineRowAdjacency,
  parseIsoMs,
  timelineEntryHistoryOrdinal,
  timelineEntryRunId,
  timelineEntryStartsResponse,
  viewedImagesRows,
  workEntryCompletedMs,
  workEntryIsVisibleInGroup,
  workEntryStartedMs,
  workGroupId,
  type TimelineTurnFacts,
} from "./timelineTurnFacts";
import {
  buildRequestHopThought,
  isRequestHopRowUnchanged,
  isRequestTurnGroupRowUnchanged,
  projectCapsuleShellRows,
  type TimelineRequestHopRowData,
  type TimelineRequestTurnGroupRowData,
} from "./TimelineRequestHop.logic";
import {
  isCommentaryGrouped,
  isProcessGrouped,
  isTimelineEntryRequiredVisible,
  resolveTimelineEntryPolicy,
  type TimelineDetailPolicy,
} from "./transcriptPolicy";
import {
  sameTimelineDisclosureLayoutState,
  type TimelineDisclosureState,
} from "./timelineDisclosureStore";
import { flatTurnUsageEqual, type FlatTurnUsageSummary } from "./FlatTurnUsagePill";

export { timelineEntryRunId, timelineEntryStartsResponse, workEntryIsVisibleInGroup };

function workEntryIsActiveTurnActivity(entry: WorkLogEntry): boolean {
  return (
    entry.toolLifecycleStatus === "inProgress" ||
    (entry.toolLifecycleStatus === undefined &&
      (entry.sourceActivityKind === "task.progress" || workLogEntryIsToolLike(entry)))
  );
}

// Undefined leaves the label to the row, which knows the workspace root to shorten paths with.
function singleToolCallLabel(entry: WorkLogEntry, resolve: MessageResolver): string | undefined {
  if (entry.itemType === "reasoning") {
    return entry.detail?.trim().replace(/\s+/g, " ") || resolve(msg("Thought"));
  }
  const toolPresentation = resolveWorkEntryToolPresentation(entry, "completed", resolve);
  if (toolPresentation) return toolPresentation.displayName;
  const item = entry.structuredPayload;
  const title =
    item?.type === "dynamic_tool"
      ? dynamicToolTitle(
          item.toolName,
          item.input,
          item.title,
          resolve,
          item.output,
          item.nativeItemRef?.driver,
        )
      : null;
  if (title) return title;
  if (entry.itemType === "web_search") return entry.toolTitle ?? resolve(msg("Web search"));
  return undefined;
}

function workEntryToolDataRecord(entry: WorkLogEntry): Record<string, unknown> | undefined {
  return entry.toolData !== null &&
    typeof entry.toolData === "object" &&
    !Array.isArray(entry.toolData)
    ? (entry.toolData as Record<string, unknown>)
    : undefined;
}

function workEntryReadRawPaths(entry: WorkLogEntry): readonly string[] {
  const fromChanged = entry.changedFiles ?? [];
  if (fromChanged.length > 0) return fromChanged;
  const structured = entry.structuredPayload;
  if (structured?.type === "dynamic_tool") {
    const structuredPaths = collectToolFilePaths({ input: structured.input });
    if (structuredPaths.length > 0) return structuredPaths;
  }
  return collectToolFilePaths(workEntryToolDataRecord(entry));
}

function workEntryReadPaths(entry: WorkLogEntry, workspaceRoot: string | undefined): string[] {
  return workEntryReadRawPaths(entry).map((filePath) =>
    formatWorkspaceRelativePath(filePath, workspaceRoot),
  );
}

/** Components pass `useMessages()` so the label follows a language switch. */
export function workEntryDisplayLabel(
  entry: WorkLogEntry,
  workspaceRoot: string | undefined,
  resolve: MessageResolver = mSource,
) {
  if (entry.itemType === "system_notice") return entry.label;
  if (entry.itemType === "reasoning" || entry.tone === "thinking") {
    const thought = entry.detail?.trim().replace(/\s+/g, " ");
    return thought || entry.label;
  }
  const toolPresentation = resolveWorkEntryToolPresentation(entry, undefined, resolve);
  if (toolPresentation) return toolPresentation.displayName;
  if (entry.command?.trim()) return commandDisplayText(entry.command);
  const commandless = commandlessCommandLabel(
    entry,
    liveActivityToolStatus(entry.toolLifecycleStatus, false),
    resolve,
  );
  if (commandless) return commandless;
  const action = toolGroupAction(entry);
  const isSearch = action === "file-search" || action === "code-search" || action === "search";
  if (isSearch) {
    const searchLabel =
      entry.itemType === "file_search"
        ? entry.label
        : formatSearchToolLabel(workEntryToolDataRecord(entry), resolve);
    if (searchLabel) return searchLabel;
  }
  const readPaths = action === "read" ? workEntryReadPaths(entry, workspaceRoot) : [];
  if (action === "read" && readPaths[0]) {
    return formatReadToolLabel(readPaths[0], readPaths.length - 1, resolve);
  }
  const providerRetry =
    entry.projectedItem?.item.type === "error" && entry.projectedItem.item.retry !== undefined;
  const item = entry.structuredPayload;
  const title =
    item?.type === "dynamic_tool"
      ? dynamicToolTitle(
          item.toolName,
          item.input,
          item.title,
          resolve,
          item.output,
          item.nativeItemRef?.driver,
        )
      : null;
  if (title) return title;
  const compactDetail = entry.detail?.trim();
  const detailIsSearchOutput = isSearch && /[\r\n]/.test(compactDetail ?? "");
  if (compactDetail && !providerRetry && action !== "read" && !detailIsSearchOutput) {
    return compactDetail;
  }
  const [firstPath] = entry.changedFiles ?? [];
  if (firstPath) {
    const path = formatWorkspaceRelativePath(firstPath, workspaceRoot);
    return entry.changedFiles!.length === 1
      ? path
      : resolve(
          msg`${plural(
            { count: entry.changedFiles!.length - 1 },
            {
              one: part`${{ path }} +${{ count: entry.changedFiles!.length - 1 }} more`,
              other: part`${{ path }} +${{ count: entry.changedFiles!.length - 1 }} more`,
            },
          )}`,
        );
  }
  if (action === "read" && !entry.viewedImagePath) {
    return resolve(msg("Read file"));
  }
  const heading = normalizeCompactToolLabel(entry.toolTitle || entry.label);
  return `${heading.charAt(0).toUpperCase()}${heading.slice(1)}`;
}

export function workEntryReadOutput(
  entry: Pick<
    WorkLogEntry,
    "changedFiles" | "detail" | "viewedImagePath" | "structuredPayload" | "toolData"
  >,
  workspaceRoot: string | undefined,
): string | null {
  const paths = [
    ...new Set(
      workEntryReadRawPaths(entry as WorkLogEntry)
        .map((path) => {
          const trimmed = path.trim().replaceAll("\\", "/");
          if (!workspaceRoot || isHostPath(trimmed)) {
            return trimmed;
          }
          const root = workspaceRoot.replaceAll("\\", "/").replace(/\/+$/, "");
          const relative = trimmed.replace(/^\.\//, "").replace(/^\/+/, "");
          return `${root}/${relative}`;
        })
        .filter((path) => path.length > 0),
    ),
  ];
  if (paths.length > 0) {
    return paths.join("\n");
  }
  return null;
}

/** Components pass `useMessages()` so the label follows a language switch. */
export function liveWorkEntryLabel(
  entry: WorkLogEntry,
  workspaceRoot: string | undefined,
  active: boolean,
  resolve: MessageResolver = mSource,
  windowsHost = false,
) {
  const status = liveActivityToolStatus(entry.toolLifecycleStatus, active);
  if (entry.itemType === "reasoning") {
    return (
      entry.detail?.trim().replace(/\s+/g, " ") ||
      (status === "inProgress" ? resolve(msg("Thinking")) : resolve(msg("Thought")))
    );
  }
  const toolPresentation = resolveWorkEntryToolPresentation(
    { ...entry, toolLifecycleStatus: status },
    undefined,
    resolve,
  );
  if (toolPresentation) return toolPresentation.displayName;
  const command = entry.command?.trim();
  if (command) {
    const program = commandProgramName(command, windowsHost);
    if (program == null) {
      return genericCommandStatusLabel(status, resolve);
    }
    return resolve(
      status === "inProgress"
        ? msg`Running ${{ program }}`
        : status === "failed"
          ? msg`Failed ${{ program }}`
          : status === "declined"
            ? msg`Declined ${{ program }}`
            : status === "stopped"
              ? msg`Stopped ${{ program }}`
              : msg`Ran ${{ program }}`,
    );
  }
  return (
    commandlessCommandLabel(entry, status, resolve) ??
    workEntryDisplayLabel(entry, workspaceRoot, resolve)
  );
}

const TIMELINE_MINIMAP_ITEM_SPACING = 8;
export const TIMELINE_MINIMAP_MIN_ITEMS = 2;
export const TIMELINE_MINIMAP_TARGET_OFFSET = 24;
// Relative to the timeline, not the viewport, so an open terminal shrinks the rail and
// endpoint previews (centered on their strip) still fit above and below it.
const TIMELINE_MINIMAP_MAX_HEIGHT_CSS = "max(4rem, calc(100% - 14.75rem))";
const TIMELINE_MINIMAP_PERSISTENT_GUTTER = 48;

interface TimelineEndState {
  readonly isAtEnd?: boolean;
  readonly isNearEnd?: boolean;
  readonly contentLength?: number;
  readonly scroll?: number;
  readonly scrollLength?: number;
}

// Streaming can briefly unset isAtEnd; re-arm near the content bottom.
const TIMELINE_FOLLOW_REARM_THRESHOLD_PX = 40;

export function resolveTimelineIsAtEnd(state: TimelineEndState | undefined): boolean | undefined {
  if (!state) {
    return undefined;
  }
  const { contentLength, scroll, scrollLength } = state;
  if (contentLength === undefined || scroll === undefined || scrollLength === undefined) {
    return state.isAtEnd;
  }
  // LegendList double-subtracts the composer inset, so its isAtEnd is only a fallback.
  return contentLength - scroll - scrollLength <= TIMELINE_FOLLOW_REARM_THRESHOLD_PX;
}

export function resolveTimelineMinimapHeightStyle(itemCount: number): string {
  const naturalHeight = Math.max(1, (itemCount - 1) * TIMELINE_MINIMAP_ITEM_SPACING);
  return `min(${naturalHeight}px, ${TIMELINE_MINIMAP_MAX_HEIGHT_CSS})`;
}

export function resolveTimelineMinimapTopPercent(index: number, itemCount: number): number {
  if (itemCount <= 1) {
    return 0;
  }
  return (Math.max(0, Math.min(index, itemCount - 1)) / (itemCount - 1)) * 100;
}

// Strips are 2px tall; centers 4px apart or closer merge into one bar once layout
// rounds their positions.
const TIMELINE_MINIMAP_MIN_MARK_SPACING = 5;

/** Strips that fit the measured rail; past that, neighbouring items share one. */
export function resolveTimelineMinimapMarkCount(itemCount: number, railHeight: number): number {
  if (railHeight <= 0) return itemCount;
  const capacity = Math.floor(railHeight / TIMELINE_MINIMAP_MIN_MARK_SPACING) + 1;
  return Math.min(itemCount, Math.max(2, capacity));
}

/** The strip nearest the item's own position on the rail. */
export function resolveTimelineMinimapMarkIndex(
  itemIndex: number,
  itemCount: number,
  markCount: number,
): number {
  if (markCount >= itemCount) return itemIndex;
  return Math.round((itemIndex / (itemCount - 1)) * (markCount - 1));
}

export function resolveTimelineMinimapIndexFromPointer(input: {
  readonly itemCount: number;
  readonly railTop: number;
  readonly railHeight: number;
  readonly pointerY: number;
}): number | null {
  if (input.itemCount <= 0 || input.railHeight <= 0) {
    return null;
  }
  if (input.itemCount === 1) {
    return 0;
  }

  const progress = Math.max(0, Math.min(1, (input.pointerY - input.railTop) / input.railHeight));
  return Math.max(0, Math.min(input.itemCount - 1, Math.round(progress * (input.itemCount - 1))));
}

/** Recheck the rendered buffer: LegendList's unbuffered range can lag during scrolling. */
export function resolveTimelineMinimapVisibleRange(state: {
  readonly startBuffered: number | null | undefined;
  readonly endBuffered: number | null | undefined;
  readonly scroll: number;
  readonly scrollLength: number;
  readonly positionAtIndex: (index: number) => number | undefined;
  readonly sizeAtIndex: (index: number) => number | undefined;
}) {
  let start: number | null = null;
  let end: number | null = null;
  if (state.startBuffered == null || state.endBuffered == null || state.startBuffered < 0) {
    return { start, end };
  }
  const bottom = state.scroll + state.scrollLength;
  for (let index = state.startBuffered; index <= state.endBuffered; index += 1) {
    const top = state.positionAtIndex(index);
    const height = state.sizeAtIndex(index);
    if (
      top != null &&
      Number.isFinite(top) &&
      top < bottom &&
      top + Math.max(1, height != null && Number.isFinite(height) ? height : 1) > state.scroll
    ) {
      start ??= index;
      end = index;
    }
  }
  return { start, end };
}

/** A turn spans its user message up to the next one, so a long reply keeps its strip lit. */
export function isTimelineMinimapTurnVisible(
  turnStartRowIndex: number,
  nextTurnStartRowIndex: number | undefined,
  visibleStart: number | null | undefined,
  visibleEnd: number | null | undefined,
): boolean {
  return (
    visibleStart != null &&
    visibleEnd != null &&
    turnStartRowIndex <= visibleEnd &&
    (nextTurnStartRowIndex === undefined || nextTurnStartRowIndex > visibleStart)
  );
}

export function resolveTimelineMinimapCurrentIndex(input: {
  readonly visibleStart: number | null | undefined;
  readonly visibleEnd: number | null | undefined;
  readonly rowIndices: ReadonlyArray<number>;
}): number | null {
  if (input.visibleStart == null || input.visibleEnd == null) {
    return null;
  }
  let precedingIndex: number | null = null;
  for (const [index, rowIndex] of input.rowIndices.entries()) {
    if (rowIndex >= input.visibleStart) {
      // Prefer the first visible user message, otherwise the turn being read.
      return rowIndex <= input.visibleEnd ? index : precedingIndex;
    }
    precedingIndex = index;
  }
  return precedingIndex;
}

export function resolveTimelineMinimapHasPersistentGutter(sideGutter: number): boolean {
  return sideGutter >= TIMELINE_MINIMAP_PERSISTENT_GUTTER;
}

const TIMELINE_MINIMAP_HIT_STRIP_LEFT = 32;
const TIMELINE_MINIMAP_HIT_STRIP_MAX_WIDTH = 40;
const TIMELINE_MINIMAP_NAVIGATION_REACH = 14;

export function resolveTimelineMinimapHitStrip(measuredSideGutter: number) {
  const sideGutter = Number.isFinite(measuredSideGutter)
    ? Math.max(0, Math.floor(measuredSideGutter))
    : 0;
  if (sideGutter < TIMELINE_MINIMAP_HIT_STRIP_LEFT + TIMELINE_MINIMAP_NAVIGATION_REACH) {
    // Keep a hover target in the gutter, to the left of the sidebar restore handle.
    return { left: 0, width: Math.min(8, sideGutter) };
  }
  return {
    left: TIMELINE_MINIMAP_HIT_STRIP_LEFT,
    width: Math.min(
      TIMELINE_MINIMAP_HIT_STRIP_MAX_WIDTH,
      sideGutter - TIMELINE_MINIMAP_HIT_STRIP_LEFT,
    ),
  };
}

export function resolveTimelineMinimapNavigationInteractive(collapsedWidth: number): boolean {
  return collapsedWidth >= TIMELINE_MINIMAP_NAVIGATION_REACH;
}

export type TimelineLatestRun = Pick<
  ThreadRunSummary,
  "runId" | "status" | "startedAt" | "completedAt" | "turnEnded"
>;

export interface FlatActivityCommentaryItem {
  readonly kind: "commentary";
  readonly id: string;
  readonly createdAt: string;
  readonly message: ChatMessage;
  readonly projectedItem?: OrchestrationV2ProjectedTurnItem;
}

export type FlatActivityBlockItem =
  | { readonly kind: "work"; readonly entry: WorkLogEntry }
  | FlatActivityCommentaryItem;

export type MessagesTimelineRow = MessagesTimelineRowContent & {
  readonly continuesWorkLog?: boolean;
  readonly historyEndOrdinal?: number | undefined;
};

export function timelineRowHistoryEndOrdinal(row: MessagesTimelineRow): number | undefined {
  switch (row.kind) {
    case "message":
      return row.projectedItem?.item.ordinal;
    case "event":
      return row.subagents?.at(-1)?.item.ordinal ?? row.projectedItem.item.ordinal;
    case "work":
    case "work-live": {
      if (row.flatBlockItems) {
        for (let index = row.flatBlockItems.length - 1; index >= 0; index -= 1) {
          const item = row.flatBlockItems[index]!;
          const ordinal =
            item.kind === "work"
              ? item.entry.projectedItem?.item.ordinal
              : item.projectedItem?.item.ordinal;
          if (ordinal !== undefined) return ordinal;
        }
      }
      return row.groupedEntries.findLast((entry) => entry.projectedItem)?.projectedItem?.item
        .ordinal;
    }
    default:
      return row.historyEndOrdinal;
  }
}

type MessagesTimelineRowContent =
  | {
      kind: "worktree-setup";
      id: string;
      createdAt: string | null;
      snapshot: WorktreeSetupSnapshot;
      embedded: boolean;
    }
  | {
      kind: "work";
      id: string;
      deferredWorkItemIds?: ReadonlyArray<string> | undefined;
      createdAt: string;
      groupedEntries: WorkLogEntry[];
      flatBlockItems?: ReadonlyArray<FlatActivityBlockItem>;
      isExpandedToolGroup: boolean;
      flatActivityBlock?: boolean;
      displayLabel?: string;
    }
  | {
      kind: "work-live";
      id: string;
      createdAt: string;
      startedAt?: string;
      entry: WorkLogEntry;
      groupedEntries: WorkLogEntry[];
      flatBlockItems?: ReadonlyArray<FlatActivityBlockItem>;
      flatActivityBlock?: boolean;
      groupId: string;
      expanded: boolean;
      active: boolean;
      thought?: WorkLogEntry;
    }
  | {
      kind: "working";
      id: string;
      createdAt: string | null;
      agents?: { running: number; groupId: string; expanded: boolean };
      /** A running compaction owns the working row, so its divider appears only once it ends. */
      compacting?: true;
    }
  | {
      kind: "thinking";
      id: string;
      createdAt: string | null;
      /** Replaces "Thinking" while the run has done nothing since launching children that still run. */
      label?: string;
      groupId?: string;
      expanded?: boolean;
      groupedEntries?: WorkLogEntry[];
      flatBlockItems?: ReadonlyArray<FlatActivityBlockItem>;
      flatActivityBlock?: boolean;
    }
  | {
      kind: "work-toggle";
      id: string;
      deferredWorkItemIds?: ReadonlyArray<string> | undefined;
      createdAt: string;
      runId?: RunId | null;
      groupId: string;
      hiddenCount: number;
      expanded: boolean;
      summary: string;
      summaryKind: ToolGroupSummaryKind;
      toolSurface?: WorkLogEntry["toolSurface"];
      toolIcon?: WorkLogEntry["toolIcon"];
      /** The group's tool source, so a client can show an icon the provider didn't send. */
      toolSourceKey?: string;
      /** Entry ids hidden inside this collapsed group so locate can expand and jump to them. */
      hiddenEntryIds?: ReadonlyArray<string>;
      foldedCommentaries?: ReadonlyArray<FlatActivityCommentaryItem>;
      groupedEntries?: WorkLogEntry[];
      flatBlockItems?: ReadonlyArray<FlatActivityBlockItem>;
      flatActivityBlock?: boolean;
      durationMs?: number;
      hasFailure: boolean;
    }
  | {
      /** Images the agent opened in the tool group above, kept visible while the group is collapsed. */
      kind: "viewed-images";
      id: string;
      createdAt: string;
      images: ReadonlyArray<ViewedImage>;
    }
  | {
      kind: "attempt-group";
      deferredWorkItemIds?: ReadonlyArray<string>;
      id: string;
      createdAt: string;
      runId: RunId;
      attemptId: RunAttemptId;
      label: string;
      expanded: boolean;
    }
  | {
      kind: "context-compaction";
      id: string;
      createdAt: string;
      label: string;
      tokenCounts: ReturnType<typeof contextCompactionTokenCounts>;
      active: boolean;
      /** Replaces "Context compacted" when T3 Code compacted without being asked. */
      title?: string;
      /** The compaction finished, so `title` names it. */
      compacted?: true;
      failed?: true;
      /** The provider's reason, when a failed compaction gave one. */
      failure?: string;
    }
  | {
      kind: "message";
      id: string;
      createdAt: string;
      message: ChatMessage;
      projectedItem?: OrchestrationV2ProjectedTurnItem;
      showAssistantMeta: boolean;
      assistantMetaBelow?: boolean;
      suppressEmptyResponse?: boolean;
      showAssistantCopyButton: boolean;
      assistantCopyStreaming: boolean;
      revertTurnCount?: number | undefined;
      /** Another of your messages follows directly, so the two sit closer together. */
      groupedWithNext?: boolean;
      /** Another of your messages sits directly above, so the joined corners tighten. */
      groupedWithPrevious?: boolean;
      /** Set when the message above is a steer too, so the label shows once. */
      continuesSteer?: boolean;
      /** Flat-style turn-end compact usage summary pill with popover breakdown. */
      flatTurnUsage?: FlatTurnUsageSummary;
    }
  | {
      kind: "assistant-meta";
      projectedItem?: OrchestrationV2ProjectedTurnItem;
      id: string;
      createdAt: string;
      message: ChatMessage;
      showAssistantCopyButton: boolean;
      assistantCopyStreaming: boolean;
      /** Flat-style turn-end compact usage summary pill with popover breakdown. */
      flatTurnUsage?: FlatTurnUsageSummary;
    }
  | {
      kind: "event";
      id: string;
      createdAt: string;
      projectedItem: OrchestrationV2ProjectedTurnItem;
      subagents?: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
      agentDisclosure?:
        | {
            readonly groupId: string;
            readonly count: number;
            readonly expanded: boolean;
          }
        | undefined;
      resourceSummary?: boolean;
    }
  | {
      kind: "proposed-plan";
      id: string;
      createdAt: string;
      proposedPlan: ProposedPlan;
    }
  | {
      kind: "html-render";
      id: string;
      createdAt: string;
      htmlRender: HtmlRenderReference;
    }
  | {
      kind: "sent-message";
      id: string;
      createdAt: string;
      text: string;
    }
  | {
      kind: "mcp-app";
      id: string;
      createdAt: string;
      sourceThreadId: ThreadId;
      itemId: TurnItemId;
      revision: string;
      mcpApp: McpAppReference;
    }
  | TimelineRequestHopRowData
  | TimelineRequestTurnGroupRowData;

export interface StableMessagesTimelineRowsState {
  byId: Map<string, MessagesTimelineRow>;
  result: MessagesTimelineRow[];
}

export function resolveAssistantMessageCopyState({
  text,
  showCopyButton,
  streaming,
}: {
  text: string | null;
  showCopyButton: boolean;
  streaming: boolean;
}) {
  const hasText = text !== null && text.trim().length > 0;
  const visible = showCopyButton && hasText && !streaming;
  return {
    text: hasText ? (visible ? renderCodexDirectivesForCopy(text) : text) : null,
    visible,
  };
}

export interface MessagesTimelineRowsInput {
  timelineEntries: ReadonlyArray<TimelineEntry>;
  pendingApprovalRequestIds?: ReadonlySet<RuntimeRequestId>;
  subagentRequests?: ReadonlyMap<ThreadId, "approval" | "user_input"> | undefined;
  latestRun?: TimelineLatestRun | null;
  runningRunId?: RunId | null;
  expandedAttemptIds?: ReadonlySet<RunAttemptId>;
  isWorking: boolean;
  /** Native subagent work has no app run; runless entries form the live response. */
  runlessWorkActive?: boolean;
  activeTurnStartedAt?: string | null;
  turnDiffSummaries: ReadonlyArray<TurnDiffSummary>;
  supportsConversationRollback: boolean;
  threadStartCheckpointAvailable?: boolean;
  historyGaps?: ReadonlyArray<ThreadHistoryGapSeam> | undefined;
  availableRevertTurnCounts?: ReadonlyMap<RunId | null, number> | undefined;
  worktreeSetup?: WorktreeSetupSnapshot | null;
  toolCallVisibility?: ToolCallVisibility;
  revealedMessageId?: MessageId | null;
  sessionRequests?: ReadonlyArray<UsageSessionRequest> | null | undefined;
  sessionProviderThreadId?: ProviderThreadId | null | undefined;
  /** Resolved client detail policy shared by native rows and request-hop projection. */
  detailPolicy?: TimelineDetailPolicy | undefined;
  /** Unified immutable disclosure store shared across flat and capsule rows. */
  disclosureState?: TimelineDisclosureState | undefined;
  locale?: string | undefined;
}

export function deriveMessagesTimelineRows(
  input: MessagesTimelineRowsInput,
  resolve: MessageResolver = mSource,
): MessagesTimelineRow[] {
  return deriveTimelineRows(input, resolve);
}

function usesCommentaryActivityBlocks(
  input: Pick<MessagesTimelineRowsInput, "detailPolicy">,
): boolean {
  return input.detailPolicy !== undefined && input.detailPolicy.requestCards !== true;
}

function isCommentaryBlockBoundaryWorkEntry(
  entry: WorkLogEntry,
  input: Pick<MessagesTimelineRowsInput, "detailPolicy" | "pendingApprovalRequestIds">,
  isPendingApproval: (entry: WorkLogEntry) => boolean,
  isGroupablePolicyNotice: (entry: WorkLogEntry) => boolean,
): boolean {
  if (
    isPendingApproval(entry) ||
    (entry.itemType === "error" && entry.toolLifecycleStatus === "failed") ||
    entry.tone === "error" ||
    entry.sourceActivityKind === "runtime.error" ||
    (entry.itemType === "todo_list" && !isProcessGrouped(input.detailPolicy)) ||
    entry.questionAnswer !== undefined ||
    entry.sourceActivityKind === "context-compaction" ||
    ((entry.itemType === "system_notice" || entry.itemType === "notification") &&
      !isGroupablePolicyNotice(entry))
  ) {
    return true;
  }
  const detailPolicy = input.detailPolicy;
  if (detailPolicy === undefined) return false;
  const policy = resolveTimelineEntryPolicy(
    detailPolicy,
    { kind: "work", id: entry.id, createdAt: entry.createdAt, entry },
    { pendingApprovalRequestIds: input.pendingApprovalRequestIds },
  );
  return !policy.grouped;
}

function timelineWorkEntriesCanGroup(
  first: WorkLogEntry,
  next: WorkLogEntry,
  input: MessagesTimelineRowsInput,
): boolean {
  if (input.detailPolicy === undefined) return true;
  const firstPolicy = resolveTimelineEntryPolicy(
    input.detailPolicy,
    { kind: "work", id: first.id, createdAt: first.createdAt, entry: first },
    { pendingApprovalRequestIds: input.pendingApprovalRequestIds },
  );
  const nextPolicy = resolveTimelineEntryPolicy(
    input.detailPolicy,
    { kind: "work", id: next.id, createdAt: next.createdAt, entry: next },
    { pendingApprovalRequestIds: input.pendingApprovalRequestIds },
  );
  return (
    !firstPolicy.pinnedBySafetyInvariant &&
    !nextPolicy.pinnedBySafetyInvariant &&
    firstPolicy.grouped &&
    nextPolicy.grouped
  );
}

function computeWorkBlockTiming(
  rawEntries: ReadonlyArray<Extract<TimelineEntry, { kind: "work" | "message" }>>,
): {
  readonly startedAtIso: string | undefined;
  readonly durationMs: number | undefined;
} {
  let minStartMs: number | null = null;
  let maxEndMs: number | null = null;
  for (const rawEntry of rawEntries) {
    let startMs: number | null;
    let endMs: number | null;
    if (rawEntry.kind === "work") {
      startMs = workEntryStartedMs(rawEntry.entry);
      endMs = workEntryCompletedMs(rawEntry.entry) ?? startMs;
    } else {
      startMs =
        dateTimeMs(rawEntry.projectedItem?.item.startedAt) ??
        parseIsoMs(rawEntry.message.createdAt) ??
        parseIsoMs(rawEntry.createdAt);
      endMs =
        dateTimeMs(rawEntry.projectedItem?.item.completedAt) ??
        dateTimeMs(rawEntry.projectedItem?.item.updatedAt) ??
        parseIsoMs(rawEntry.message.updatedAt) ??
        startMs;
    }
    if (startMs !== null && (minStartMs === null || startMs < minStartMs)) {
      minStartMs = startMs;
    }
    if (endMs !== null && (maxEndMs === null || endMs > maxEndMs)) {
      maxEndMs = endMs;
    }
  }
  const startedAtIso = minStartMs === null ? undefined : new Date(minStartMs).toISOString();
  const durationMs =
    minStartMs !== null && maxEndMs !== null && maxEndMs >= minStartMs
      ? maxEndMs - minStartMs
      : undefined;
  return { startedAtIso, durationMs };
}

function timelineCommentaryBlockDefaultExpanded(
  _entries: ReadonlyArray<WorkLogEntry>,
  _input: Pick<MessagesTimelineRowsInput, "detailPolicy" | "pendingApprovalRequestIds">,
  isLiveTail: boolean,
): boolean {
  return isLiveTail;
}

function timelineWorkGroupDefaultExpanded(
  entries: ReadonlyArray<WorkLogEntry>,
  input: MessagesTimelineRowsInput,
  isLiveTail = false,
): boolean {
  if (usesCommentaryActivityBlocks(input)) {
    return timelineCommentaryBlockDefaultExpanded(entries, input, isLiveTail);
  }
  return false;
}

function timelineWorkGroupExpanded(
  groupId: string,
  entries: ReadonlyArray<WorkLogEntry>,
  input: MessagesTimelineRowsInput,
  isLiveTail = false,
): boolean {
  return timelineWorkGroupDefaultExpanded(entries, input, isLiveTail);
}

/**
 * Thin FlatShellAdapter consuming the single-pass `SemanticTimelineProjection`.
 * Renders flat activity blocks (`work` / `work-toggle` / `work-live`) and legacy turn folds.
 */
export function projectFlatShellRows(
  projection: TimelineTurnFacts,
  resolve: MessageResolver = mSource,
): MessagesTimelineRow[] {
  const {
    input,
    visibleEntries: timelineEntries,
    compactionState,
    unsettledRunId,
    runlessWorkActive,
    activeTurnHeaderIndex,
    activeVisualResponseRunIds,
    terminalAssistantMessageIds,
    retainedAssistantReplyIds,
    inFlightSteerAnswerIds,
    steerDetachedEntryIds,
    failedRunIds,
    embeddedResultRunIds,
    revertTurnCountByUserMessageId,
    supersededFoldsByAnchorEntryId,
    collapsedSupersededEntryIds,
  } = projection;

  const {
    runIdIsActiveResponse,
    workEntryIsInActiveRun,
    isHiddenDeferredTurnAnchor,
    isPendingApproval,
  } = createTimelineRowPredicates({
    isWorking: input.isWorking,
    runlessWorkActive,
    unsettledRunId,
    activeVisualResponseRunIds,
    detailPolicy: input.detailPolicy,
    toolCallVisibility: input.toolCallVisibility,
    pendingApprovalRequestIds: input.pendingApprovalRequestIds,
  });

  const nextRows: MessagesTimelineRow[] = [];
  const flatCommentaryBlocks = usesCommentaryActivityBlocks(input);
  const timelineEntryById = new Map(timelineEntries.map((entry) => [entry.id, entry]));
  const isGroupablePolicyNotice = (entry: WorkLogEntry) => {
    if (input.detailPolicy === undefined) return false;
    if (entry.itemType !== "system_notice" && entry.itemType !== "notification") return false;
    const policy = resolveTimelineEntryPolicy(
      input.detailPolicy,
      { kind: "work", id: entry.id, createdAt: entry.createdAt, entry },
      { pendingApprovalRequestIds: input.pendingApprovalRequestIds },
    );
    return policy.grouped && !policy.pinnedBySafetyInvariant;
  };

  const flatCommentaryGrouped = flatCommentaryBlocks && isCommentaryGrouped(input.detailPolicy);

  const isGroupableFlatCommentaryEntry = (entry: TimelineEntry | undefined): boolean =>
    flatCommentaryGrouped &&
    entry !== undefined &&
    entry.kind === "message" &&
    entry.message.role === "assistant" &&
    !isCompactionCommandMessage(entry.message) &&
    !isTimelineEntryRequiredVisible(entry, {
      isTerminalReply: terminalAssistantMessageIds.has(entry.message.id),
    }) &&
    !retainedAssistantReplyIds.has(entry.id) &&
    !inFlightSteerAnswerIds.has(entry.message.id) &&
    !steerDetachedEntryIds.has(entry.id) &&
    entry.message.id !== input.revealedMessageId &&
    (entry.message.streaming || entry.message.text.trim().length > 0);

  const toCommentaryBlockItem = (
    entry: Extract<TimelineEntry, { kind: "message" }>,
  ): FlatActivityCommentaryItem => ({
    kind: "commentary",
    id: entry.id,
    createdAt: entry.createdAt,
    message: entry.message,
    ...(entry.projectedItem === undefined ? {} : { projectedItem: entry.projectedItem }),
  });

  const activeBlockEntries: Array<Extract<TimelineEntry, { kind: "work" | "message" }>> = [];
  if (input.isWorking && (unsettledRunId !== null || runlessWorkActive)) {
    let tailAttemptId: string | null | undefined;
    for (let index = timelineEntries.length - 1; index >= activeTurnHeaderIndex; index -= 1) {
      const entry = timelineEntries[index]!;
      if (entry.kind === "message" && isGroupableFlatCommentaryEntry(entry)) {
        if (
          !runIdIsActiveResponse(entry.message.runId) ||
          collapsedSupersededEntryIds.has(entry.id) ||
          supersededFoldsByAnchorEntryId.has(entry.id)
        ) {
          break;
        }
        if (tailAttemptId === undefined) {
          tailAttemptId = entry.attempt?.id ?? null;
        } else if ((entry.attempt?.id ?? null) !== tailAttemptId) {
          break;
        }
        activeBlockEntries.push(entry);
        continue;
      }
      if (
        entry.kind !== "work" ||
        isHiddenDeferredTurnAnchor(entry.entry) ||
        (flatCommentaryBlocks
          ? isCommentaryBlockBoundaryWorkEntry(
              entry.entry,
              input,
              isPendingApproval,
              isGroupablePolicyNotice,
            )
          : entry.entry.tone === "error" ||
            entry.entry.sourceActivityKind === "runtime.error" ||
            entry.entry.itemType === "system_notice" ||
            entry.entry.itemType === "notification" ||
            entry.entry.itemType === "todo_list" ||
            entry.entry.questionAnswer !== undefined ||
            isPendingApproval(entry.entry) ||
            entry.entry.sourceActivityKind === "context-compaction") ||
        !runIdIsActiveResponse(entry.entry.runId) ||
        collapsedSupersededEntryIds.has(entry.id) ||
        supersededFoldsByAnchorEntryId.has(entry.id)
      ) {
        break;
      }
      if (tailAttemptId === undefined) {
        tailAttemptId = entry.attempt?.id ?? null;
      } else if ((entry.attempt?.id ?? null) !== tailAttemptId) {
        break;
      }
      activeBlockEntries.push(entry);
    }
  }
  activeBlockEntries.reverse();
  const activeToolEntries = activeBlockEntries.filter(
    (entry): entry is Extract<TimelineEntry, { kind: "work" }> => entry.kind === "work",
  );
  if (activeToolEntries.length === 0) {
    activeBlockEntries.length = 0;
  }
  const visibleActiveToolEntries = activeToolEntries.filter((entry) =>
    workEntryIsVisibleInGroup(entry.entry, true),
  );
  const visibleActiveToolEntryIdSet = new Set(
    visibleActiveToolEntries.map((entry) => entry.entry.id),
  );
  const activeFlatBlockItems: FlatActivityBlockItem[] = activeBlockEntries.flatMap(
    (entry): FlatActivityBlockItem[] =>
      entry.kind === "work"
        ? visibleActiveToolEntryIdSet.has(entry.entry.id)
          ? [{ kind: "work", entry: entry.entry }]
          : []
        : [toCommentaryBlockItem(entry)],
  );
  const activeHasCommentary = activeFlatBlockItems.some((item) => item.kind === "commentary");
  const activeWorkAnchor = activeBlockEntries[0];
  const latestVisibleToolEntry = visibleActiveToolEntries.at(-1);
  const latestRunningToolEntry = visibleActiveToolEntries.findLast((entry) =>
    workEntryIsActiveTurnActivity(entry.entry),
  );
  const latestToolKeepsActivityLive =
    latestRunningToolEntry !== undefined ||
    (latestVisibleToolEntry !== undefined &&
      workEntryIndicatesToolSuccess(latestVisibleToolEntry.entry) &&
      !input.pendingApprovalRequestIds?.size);
  const latestToolFailed =
    latestRunningToolEntry === undefined &&
    latestVisibleToolEntry !== undefined &&
    latestVisibleToolEntry.entry.toolLifecycleStatus !== "declined" &&
    workEntryDisplayIndicatesToolFailure(latestVisibleToolEntry.entry);

  const latestThoughtEntry = visibleActiveToolEntries.findLast(
    (entry) => entry.entry.itemType === "reasoning" && (entry.entry.detail?.trim() ?? "") !== "",
  );
  const activeWorkPlacementEntryId = latestVisibleToolEntry?.id;
  const activeWorkRow =
    activeWorkAnchor && latestVisibleToolEntry && !latestToolFailed
      ? (() => {
          const groupId = workGroupId(activeWorkAnchor.id);
          const timing = computeWorkBlockTiming(activeBlockEntries);
          return {
            kind: "work-live" as const,
            id: latestToolKeepsActivityLive
              ? LIVE_ACTIVITY_ROW_ID
              : `work-live:${activeWorkAnchor.id}`,
            createdAt: activeWorkAnchor.createdAt,
            ...(timing.startedAtIso !== undefined ? { startedAt: timing.startedAtIso } : {}),
            entry: (latestRunningToolEntry ?? latestVisibleToolEntry).entry,
            groupedEntries: visibleActiveToolEntries.map((entry) => entry.entry),
            ...(flatCommentaryBlocks
              ? { flatActivityBlock: true as const, flatBlockItems: activeFlatBlockItems }
              : activeHasCommentary
                ? { flatBlockItems: activeFlatBlockItems }
                : {}),
            groupId,
            expanded: timelineWorkGroupExpanded(
              groupId,
              visibleActiveToolEntries.map((entry) => entry.entry),
              input,
              true,
            ),
            active: latestToolKeepsActivityLive,
            ...(latestThoughtEntry ? { thought: latestThoughtEntry.entry } : {}),
          };
        })()
      : null;
  const activeWorkEntryIds = new Set(
    activeWorkRow !== null || latestToolFailed ? activeBlockEntries.map((entry) => entry.id) : [],
  );

  const appendWorkingRow = () => {
    const workingRow = buildWorkingIndicatorRow(input, compactionState);
    if (workingRow)
      nextRows.push(
        projection.agents.working
          ? { ...workingRow, agents: projection.agents.working }
          : workingRow,
      );
  };
  let hasActivityRow = false;
  const appendActiveWorkRows = () => {
    if (activeWorkRow === null) return;
    nextRows.push(activeWorkRow);
    hasActivityRow ||= activeWorkRow.active;
    nextRows.push(
      ...viewedImagesRows(
        activeWorkRow.groupId,
        activeWorkRow.createdAt,
        activeWorkRow.groupedEntries,
      ),
    );
  };

  for (let index = 0; index < timelineEntries.length; index += 1) {
    const timelineEntry = timelineEntries[index];
    if (!timelineEntry) continue;

    if (input.isWorking && index === activeTurnHeaderIndex) {
      appendWorkingRow();
    }

    if (timelineEntry.id === activeWorkPlacementEntryId) {
      appendActiveWorkRows();
    }

    if (
      timelineEntry.kind === "event" &&
      (timelineEntry.projectedItem.item.type === "run_interrupt_request" ||
        (timelineEntry.projectedItem.item.type === "run_interrupt_result" &&
          timelineEntry.projectedItem.item.runId !== null &&
          compactionState.compactionRuns.has(timelineEntry.projectedItem.item.runId) &&
          compactionState.compactedRunIds.has(timelineEntry.projectedItem.item.runId)))
    ) {
      continue;
    }

    if (timelineEntry.kind === "work" && isHiddenDeferredTurnAnchor(timelineEntry.entry)) {
      continue;
    }

    const supersededFold = supersededFoldsByAnchorEntryId.get(timelineEntry.id);
    if (supersededFold) {
      const expanded = isAttemptGroupExpanded(supersededFold.attemptId, input);
      nextRows.push({
        kind: "attempt-group",
        deferredWorkItemIds: supersededFold.deferredWorkItemIds,
        id: `attempt-group:${supersededFold.attemptId}`,
        createdAt: supersededFold.createdAt,
        historyEndOrdinal: expanded
          ? timelineEntryHistoryOrdinal(timelineEntry)
          : timelineEntryHistoryOrdinal(
              timelineEntryById.get([...supersededFold.hiddenEntryIds].at(-1)!),
            ),
        runId: supersededFold.runId,
        attemptId: supersededFold.attemptId,
        label: resolve(msg("Superseded attempt")),
        expanded,
      });
    }

    if (
      collapsedSupersededEntryIds.has(timelineEntry.id) ||
      projection.agents.hidden.has(timelineEntry.id)
    ) {
      continue;
    }

    if (activeWorkEntryIds.has(timelineEntry.id)) {
      continue;
    }

    if (
      timelineEntry.kind === "work" &&
      timelineEntry.entry.sourceActivityKind === "context-compaction"
    ) {
      const active = workEntryIsInActiveRun(timelineEntry.entry);
      const compactionRow = buildContextCompactionRowFromWorkEntry(
        timelineEntry,
        active,
        compactionState,
        resolve,
        input.locale,
      );
      if (compactionRow) nextRows.push(compactionRow);
      continue;
    }

    if (
      timelineEntry.kind === "work" &&
      timelineEntry.entry.runId != null &&
      compactionState.compactedRunIds.has(timelineEntry.entry.runId) &&
      timelineEntry.entry.questionAnswer !== undefined &&
      claudeResumeCompactionAge(timelineEntry.entry.questionAnswer) !== null
    ) {
      continue;
    }

    const isWorkBoundary = (workEntry: WorkLogEntry) =>
      flatCommentaryBlocks
        ? isCommentaryBlockBoundaryWorkEntry(
            workEntry,
            input,
            isPendingApproval,
            isGroupablePolicyNotice,
          )
        : isPendingApproval(workEntry) ||
          (workEntry.itemType === "error" && workEntry.toolLifecycleStatus === "failed") ||
          workEntry.tone === "error" ||
          workEntry.sourceActivityKind === "runtime.error" ||
          workEntry.itemType === "todo_list" ||
          workEntry.questionAnswer !== undefined ||
          ((workEntry.itemType === "system_notice" || workEntry.itemType === "notification") &&
            !isGroupablePolicyNotice(workEntry));

    if (timelineEntry.kind === "work" && isWorkBoundary(timelineEntry.entry)) {
      const anchors = deferredWorkItemIds(projection, timelineEntryRunId(timelineEntry), [
        timelineEntry,
      ]);
      if (
        anchors ||
        timelineEntry.entry.itemType !== "reasoning" ||
        workEntryIsVisibleInGroup(timelineEntry.entry, workEntryIsInActiveRun(timelineEntry.entry))
      ) {
        nextRows.push({
          kind: "work",
          id: timelineEntry.id,
          deferredWorkItemIds: anchors,
          createdAt: timelineEntry.createdAt,
          groupedEntries: [timelineEntry.entry],
          isExpandedToolGroup: false,
        });
      }
      continue;
    }

    if (
      timelineEntry.kind === "work" ||
      (timelineEntry.kind === "message" && isGroupableFlatCommentaryEntry(timelineEntry))
    ) {
      const groupedEntries: WorkLogEntry[] =
        timelineEntry.kind === "work" ? [timelineEntry.entry] : [];
      const blockRawEntries: Array<Extract<TimelineEntry, { kind: "work" | "message" }>> = [
        timelineEntry,
      ];
      let firstWorkEntry: WorkLogEntry | undefined =
        timelineEntry.kind === "work" ? timelineEntry.entry : undefined;
      const anchorRunId = timelineEntryRunId(timelineEntry);
      const anchorAttemptId = timelineEntry.attempt?.id;
      let cursor = index + 1;
      while (cursor < timelineEntries.length) {
        const nextEntry = timelineEntries[cursor];
        if (
          !nextEntry ||
          activeWorkEntryIds.has(nextEntry.id) ||
          collapsedSupersededEntryIds.has(nextEntry.id) ||
          projection.agents.hidden.has(nextEntry.id) ||
          supersededFoldsByAnchorEntryId.has(nextEntry.id) ||
          timelineEntryRunId(nextEntry) !== anchorRunId ||
          nextEntry.attempt?.id !== anchorAttemptId
        ) {
          break;
        }
        if (nextEntry.kind === "message" && isGroupableFlatCommentaryEntry(nextEntry)) {
          blockRawEntries.push(nextEntry);
          cursor += 1;
          continue;
        }
        if (
          nextEntry.kind !== "work" ||
          isHiddenDeferredTurnAnchor(nextEntry.entry) ||
          (flatCommentaryBlocks
            ? isCommentaryBlockBoundaryWorkEntry(
                nextEntry.entry,
                input,
                isPendingApproval,
                isGroupablePolicyNotice,
              )
            : nextEntry.entry.sourceActivityKind === "context-compaction" ||
              (nextEntry.entry.itemType === "error" &&
                nextEntry.entry.toolLifecycleStatus === "failed") ||
              nextEntry.entry.tone === "error" ||
              nextEntry.entry.sourceActivityKind === "runtime.error" ||
              nextEntry.entry.itemType === "todo_list" ||
              nextEntry.entry.questionAnswer !== undefined ||
              isPendingApproval(nextEntry.entry)) ||
          (firstWorkEntry !== undefined
            ? !timelineWorkEntriesCanGroup(firstWorkEntry, nextEntry.entry, input)
            : input.detailPolicy !== undefined &&
              !resolveTimelineEntryPolicy(input.detailPolicy, nextEntry, {
                pendingApprovalRequestIds: input.pendingApprovalRequestIds,
              }).grouped)
        ) {
          break;
        }
        firstWorkEntry ??= nextEntry.entry;
        groupedEntries.push(nextEntry.entry);
        blockRawEntries.push(nextEntry);
        cursor += 1;
      }
      const isVisibleWork = (entry: WorkLogEntry) =>
        workEntryIsVisibleInGroup(
          entry,
          workEntryIsInActiveRun(entry) ||
            (entry.toolLifecycleStatus === "inProgress" &&
              entry.runId != null &&
              entry.runId !== unsettledRunId &&
              failedRunIds.has(entry.runId)),
        );
      const anchors = deferredWorkItemIds(projection, anchorRunId, blockRawEntries);
      const visibleGroupedEntries = groupedEntries.filter(isVisibleWork);
      const visibleWorkIdSet = new Set(visibleGroupedEntries.map((entry) => entry.id));
      const foldedCommentaries: FlatActivityCommentaryItem[] = [];
      const flatBlockItems: FlatActivityBlockItem[] = [];
      for (const rawEntry of blockRawEntries) {
        if (rawEntry.kind === "work") {
          if (visibleWorkIdSet.has(rawEntry.entry.id)) {
            flatBlockItems.push({ kind: "work", entry: rawEntry.entry });
          }
        } else {
          const commentaryItem = toCommentaryBlockItem(rawEntry);
          foldedCommentaries.push(commentaryItem);
          flatBlockItems.push(commentaryItem);
        }
      }
      const hasFoldedCommentary = foldedCommentaries.length > 0;
      if (visibleGroupedEntries.length > 0 || hasFoldedCommentary || anchors) {
        const activeInProgressToolEntries = visibleGroupedEntries.filter(workEntryIsInActiveRun);
        if (activeInProgressToolEntries.length > 0) {
          const groupId = workGroupId(timelineEntry.id);
          const expanded = timelineWorkGroupExpanded(groupId, visibleGroupedEntries, input, true);
          const latestActiveToolEntry = activeInProgressToolEntries.at(-1)!;
          const timing = computeWorkBlockTiming(blockRawEntries);
          nextRows.push({
            kind: "work-live",
            id: `work-live:${timelineEntry.id}`,
            createdAt: timelineEntry.createdAt,
            ...(timing.startedAtIso !== undefined ? { startedAt: timing.startedAtIso } : {}),
            entry: latestActiveToolEntry,
            groupedEntries: visibleGroupedEntries,
            ...(flatCommentaryBlocks
              ? { flatActivityBlock: true, flatBlockItems }
              : hasFoldedCommentary
                ? { flatBlockItems }
                : {}),
            groupId,
            expanded,
            active: true,
          });
          hasActivityRow = true;
        } else if (
          !anchors &&
          !hasFoldedCommentary &&
          visibleGroupedEntries.length === 1 &&
          workLogEntryIsToolLike(visibleGroupedEntries[0]!) &&
          !(flatCommentaryBlocks && visibleGroupedEntries[0]!.itemType === "reasoning")
        ) {
          const singleEntry = visibleGroupedEntries[0]!;
          const displayLabel =
            toolGroupAction(singleEntry) === "edit"
              ? summarizeToolGroup(visibleGroupedEntries, resolve, input.locale).summary
              : singleToolCallLabel(singleEntry, resolve);
          nextRows.push({
            kind: "work",
            id: timelineEntry.id,
            createdAt: timelineEntry.createdAt,
            groupedEntries: visibleGroupedEntries,
            isExpandedToolGroup: false,
            ...(displayLabel === undefined ? {} : { displayLabel }),
          });
        } else {
          // Paging can insert work ahead of the first visible failure in a later segment.
          // Keep the existing disclosure key while its original entry is still in this block.
          const overrides = input.disclosureState?.overrides;
          const previousAnchor = overrides?.size
            ? blockRawEntries.find((entry) => overrides.has(workGroupId(entry.id)))
            : undefined;
          const groupId = workGroupId(previousAnchor?.id ?? timelineEntry.id);
          const expanded = timelineWorkGroupExpanded(groupId, visibleGroupedEntries, input, false);
          const timing = computeWorkBlockTiming(blockRawEntries);
          const durationMs =
            timing.durationMs !== undefined && timing.durationMs >= 1_000
              ? timing.durationMs
              : undefined;
          const summaryKind: ToolGroupSummaryKind =
            visibleGroupedEntries.length > 0
              ? toolGroupSummaryKind(visibleGroupedEntries)
              : "update";
          const primarySourceEntry = visibleGroupedEntries.find(
            (entry) => entry.toolSource !== undefined,
          );
          const primarySourceKey = primarySourceEntry?.toolSource?.key;
          const primarySourceIcon = primarySourceKey
            ? (visibleGroupedEntries.find(
                (entry) =>
                  entry.toolSource?.key === primarySourceKey && entry.toolIcon !== undefined,
              )?.toolIcon ?? primarySourceEntry?.toolSource?.icon)
            : undefined;
          const groupToolSurface =
            primarySourceEntry?.toolSurface ??
            visibleGroupedEntries.findLast((entry) => entry.toolSurface !== undefined)?.toolSurface;
          const groupToolIcon =
            primarySourceIcon ??
            visibleGroupedEntries.findLast((entry) => entry.toolIcon !== undefined)?.toolIcon;
          const singleEntry =
            visibleGroupedEntries.length === 1 ? (visibleGroupedEntries[0] ?? null) : null;
          const lastHistoryOrdinal = [...flatBlockItems]
            .reverse()
            .map((item) =>
              item.kind === "work"
                ? item.entry.projectedItem?.item.ordinal
                : item.projectedItem?.item.ordinal,
            )
            .find((ordinal) => ordinal !== undefined);
          nextRows.push({
            kind: "work-toggle",
            id: `work-toggle:${timelineEntry.id}`,
            deferredWorkItemIds: anchors,
            historyEndOrdinal: lastHistoryOrdinal,
            createdAt: timelineEntry.createdAt,
            runId: anchorRunId,
            groupId,
            hiddenCount: visibleGroupedEntries.length + foldedCommentaries.length,
            hiddenEntryIds: visibleGroupedEntries.map((entry) => entry.id),
            ...(hasFoldedCommentary ? { foldedCommentaries } : {}),
            groupedEntries: visibleGroupedEntries,
            ...(flatCommentaryBlocks
              ? { flatActivityBlock: true, flatBlockItems }
              : hasFoldedCommentary
                ? { flatBlockItems }
                : {}),
            expanded,
            summary: anchors
              ? resolve(msg("Activity"))
              : visibleGroupedEntries.length === 0
                ? resolve(msg("Commentary"))
                : singleEntry !== null && !workLogEntryIsToolLike(singleEntry)
                  ? singleEntry.label
                  : summarizeToolGroup(visibleGroupedEntries, resolve, input.locale).summary,
            summaryKind,
            ...(groupToolSurface ? { toolSurface: groupToolSurface } : {}),
            ...(groupToolIcon ? { toolIcon: groupToolIcon } : {}),
            ...(primarySourceKey ? { toolSourceKey: primarySourceKey } : {}),
            ...(durationMs !== undefined && !anchors ? { durationMs } : {}),
            hasFailure: visibleGroupedEntries.some(
              (entry) =>
                workLogEntryIsToolLike(entry) && workEntryDisplayIndicatesToolFailure(entry),
            ),
          });
        }
        nextRows.push(
          ...viewedImagesRows(
            workGroupId(timelineEntry.id),
            timelineEntry.createdAt,
            visibleGroupedEntries,
          ),
        );
      }
      index = cursor - 1;
      continue;
    }

    if (timelineEntry.kind === "proposed-plan") {
      nextRows.push({
        kind: "proposed-plan",
        id: timelineEntry.id,
        historyEndOrdinal: timelineEntry.historyOrdinal,
        createdAt: timelineEntry.createdAt,
        proposedPlan: timelineEntry.proposedPlan,
      });
      continue;
    }

    if (timelineEntry.kind === "html-render") {
      nextRows.push({
        kind: "html-render",
        id: timelineEntry.id,
        historyEndOrdinal: timelineEntry.historyOrdinal,
        createdAt: timelineEntry.createdAt,
        htmlRender: timelineEntry.htmlRender,
      });
      continue;
    }

    if (timelineEntry.kind === "sent-message") {
      nextRows.push({
        kind: "sent-message",
        id: timelineEntry.id,
        historyEndOrdinal: timelineEntry.historyOrdinal,
        createdAt: timelineEntry.createdAt,
        text: timelineEntry.text,
      });
      continue;
    }

    if (timelineEntry.kind === "mcp-app") {
      nextRows.push({
        kind: "mcp-app",
        id: timelineEntry.id,
        historyEndOrdinal: timelineEntry.historyOrdinal,
        createdAt: timelineEntry.createdAt,
        sourceThreadId: timelineEntry.sourceThreadId,
        itemId: timelineEntry.itemId,
        revision: timelineEntry.revision,
        mcpApp: timelineEntry.mcpApp,
      });
      continue;
    }

    if (timelineEntry.kind === "event") {
      nextRows.push({
        kind: "event",
        id: timelineEntry.id,
        createdAt: timelineEntry.createdAt,
        projectedItem: timelineEntry.projectedItem,
        agentDisclosure: projection.agents.disclosures.get(timelineEntry.id),
      });
      continue;
    }

    const compactionRunId = timelineEntry.message.runId;
    const compactionRun =
      compactionRunId !== null && isCompactionCommandMessage(timelineEntry.message);
    if (compactionRun) {
      const pendingRow = buildPendingCompactionCommandRow(
        timelineEntry,
        compactionRunId,
        compactionState,
        resolve,
      );
      if (pendingRow) nextRows.push(pendingRow);
      continue;
    }

    const assistantResponseStillInProgress =
      timelineEntry.message.role === "assistant" &&
      runIdIsActiveResponse(timelineEntry.message.runId);
    const showAssistantMeta =
      timelineEntry.message.role === "assistant" &&
      terminalAssistantMessageIds.has(timelineEntry.message.id) &&
      !assistantResponseStillInProgress;

    nextRows.push({
      kind: "message",
      id: timelineEntry.id,
      createdAt: timelineEntry.createdAt,
      message: timelineEntry.message,
      ...(timelineEntry.projectedItem === undefined
        ? {}
        : { projectedItem: timelineEntry.projectedItem }),
      showAssistantMeta,
      suppressEmptyResponse:
        timelineEntry.message.role === "assistant" &&
        timelineEntry.message.runId != null &&
        embeddedResultRunIds.has(timelineEntry.message.runId),
      showAssistantCopyButton: true,
      assistantCopyStreaming: timelineEntry.message.streaming || assistantResponseStillInProgress,
      revertTurnCount:
        timelineEntry.message.role === "user"
          ? revertTurnCountByUserMessageId.get(timelineEntry.message.id)
          : undefined,
    });
  }

  const { setupOwnsWorkingSlot } = injectWorktreeSetupRows(nextRows, {
    input,
    activeTurnHeaderIndex,
    visibleEntriesLength: timelineEntries.length,
    compactionState,
  });

  const latestTimelineEntry = timelineEntries.at(-1);
  const replyIsStreaming =
    latestTimelineEntry?.kind === "message" &&
    latestTimelineEntry.message.role === "assistant" &&
    latestTimelineEntry.message.streaming;
  const hasWorkingRow = nextRows.some((row) => row.kind === "working");
  if (input.isWorking && !hasWorkingRow && activeTurnHeaderIndex === timelineEntries.length) {
    appendWorkingRow();
  }
  if (
    input.isWorking &&
    input.latestRun?.turnEnded !== true &&
    !replyIsStreaming &&
    !setupOwnsWorkingSlot &&
    projection.agents.working?.expanded !== false &&
    !compactionState.hasActiveCompaction &&
    !compactionState.compactionOnlyRunFinished &&
    (latestToolFailed || (!hasActivityRow && !input.pendingApprovalRequestIds?.size))
  ) {
    const failedGroupAnchor = latestToolFailed ? activeWorkAnchor : undefined;
    if (failedGroupAnchor) {
      const groupId = workGroupId(failedGroupAnchor.id);
      const groupedEntries = visibleActiveToolEntries.map((entry) => entry.entry);
      const expanded = timelineWorkGroupExpanded(groupId, groupedEntries, input, true);
      nextRows.push({
        kind: "thinking",
        id: LIVE_ACTIVITY_ROW_ID,
        createdAt: input.activeTurnStartedAt ?? null,
        groupId,
        expanded,
        groupedEntries,
        ...(flatCommentaryBlocks
          ? { flatActivityBlock: true, flatBlockItems: activeFlatBlockItems }
          : activeHasCommentary
            ? { flatBlockItems: activeFlatBlockItems }
            : {}),
      });
      nextRows.push(...viewedImagesRows(groupId, failedGroupAnchor.createdAt, groupedEntries));
    } else {
      nextRows.push(buildWaitingOnSubagentsThinkingRow(projection, resolve));
    }
  }

  const withSummaries = attachCreatedThreadSummaries(
    nextRows,
    timelineEntries,
    flatCommentaryBlocks,
  );
  const withTrailingMeta = attachTrailingToolGroupsToAssistant(withSummaries);
  const normalized = normalizeTimelineRowAdjacency(withTrailingMeta);
  return finalizeProjectedTimelineRows(normalized, projection, resolve);
}

export interface TimelineRowsCacheStats {
  readonly textFastPath: boolean;
}

interface MessagesTimelineRowsProjection {
  readonly input: MessagesTimelineRowsInput;
  readonly rows: MessagesTimelineRow[];
  readonly stats: TimelineRowsCacheStats;
}

function sameCheckpointSummaries(
  left: ReadonlyArray<TurnDiffSummary>,
  right: ReadonlyArray<TurnDiffSummary>,
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (!Equal.equals(left[index], right[index])) return false;
  }
  return true;
}

function sameReadonlyMap<K, V>(
  left: ReadonlyMap<K, V> | undefined,
  right: ReadonlyMap<K, V> | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.size !== right.size) return false;
  for (const [key, value] of left) {
    if (!right.has(key) || right.get(key) !== value) return false;
  }
  return true;
}

export function replaceStreamingMessageRows(
  input: MessagesTimelineRowsInput,
  previous: MessagesTimelineRowsProjection,
): MessagesTimelineRow[] | null {
  const {
    timelineEntries: previousEntries,
    latestRun: previousRun,
    turnDiffSummaries: previousCheckpoints,
    expandedAttemptIds: previousExpandedAttempts,
    disclosureState: previousDisclosureState,
    pendingApprovalRequestIds: previousPendingApprovalRequestIds,
    availableRevertTurnCounts: previousAvailableRevertTurnCounts,
    ...previousContext
  } = previous.input;
  const {
    timelineEntries,
    latestRun,
    turnDiffSummaries,
    expandedAttemptIds,
    disclosureState,
    pendingApprovalRequestIds,
    availableRevertTurnCounts,
    ...context
  } = input;
  // Shell/checkpoint selectors rebuild summaries per event; compare contents.
  if (
    timelineEntries.length !== previousEntries.length ||
    !shallow(previousContext, context) ||
    !shallow(previousRun, latestRun) ||
    !shallow(previousExpandedAttempts, expandedAttemptIds) ||
    !sameTimelineDisclosureLayoutState(previousDisclosureState, disclosureState) ||
    !shallow(previousPendingApprovalRequestIds, pendingApprovalRequestIds) ||
    !shallow(previousAvailableRevertTurnCounts, availableRevertTurnCounts) ||
    !sameCheckpointSummaries(previousCheckpoints, turnDiffSummaries)
  ) {
    return null;
  }
  const replacements = new Map<ChatMessage, Extract<TimelineEntry, { kind: "message" }>>();
  const thoughts = new Map<string, WorkLogEntry>();
  const plans = new Map<string, ProposedPlan>();
  for (let index = 0; index < timelineEntries.length; index += 1) {
    const entry = timelineEntries[index]!;
    const previousEntry = previousEntries[index]!;
    if (entry === previousEntry) continue;
    if (
      entry.kind !== previousEntry.kind ||
      entry.id !== previousEntry.id ||
      entry.createdAt !== previousEntry.createdAt ||
      entry.attempt !== previousEntry.attempt
    ) {
      return null;
    }
    if (entry.kind === "work" && previousEntry.kind === "work") {
      if (!isStreamingThoughtUpdate(previousEntry.entry, entry.entry)) return null;
      thoughts.set(entry.id, entry.entry);
      continue;
    }
    if (entry.kind === "proposed-plan" && previousEntry.kind === "proposed-plan") {
      const { planMarkdown: _before, updatedAt: _beforeAt, ...before } = previousEntry.proposedPlan;
      const { planMarkdown: _after, updatedAt: _afterAt, ...after } = entry.proposedPlan;
      if (!shallow(before, after)) return null;
      plans.set(entry.id, entry.proposedPlan);
      continue;
    }
    if (entry.kind !== "message" || previousEntry.kind !== "message") return null;
    if (
      entry.projectedItem !== previousEntry.projectedItem &&
      (entry.projectedItem === undefined ||
        previousEntry.projectedItem === undefined ||
        !isStreamingTurnItemTextUpdate(previousEntry.projectedItem, entry.projectedItem))
    ) {
      return null;
    }
    if (
      entry.message === previousEntry.message &&
      entry.projectedItem === previousEntry.projectedItem
    )
      continue;
    if (!isStreamingMessageTextUpdate(previousEntry.message, entry.message)) return null;
    replacements.set(previousEntry.message, entry);
  }
  if (replacements.size === 0 && thoughts.size === 0 && plans.size === 0) return previous.rows;
  // Rows settle superseded thinking after tool visibility filtering, which these entries
  // have not seen; the fast path keeps item status, so the row's settled status still holds.
  const patchedThoughts = new Map<WorkLogEntry, WorkLogEntry>();
  const patchThought = (entry: WorkLogEntry) => {
    const thought = thoughts.get(entry.id);
    if (!thought) return entry;
    let patched = patchedThoughts.get(entry);
    if (!patched) {
      patched =
        entry.toolLifecycleStatus === thought.toolLifecycleStatus ||
        entry.toolLifecycleStatus === undefined
          ? thought
          : { ...thought, toolLifecycleStatus: entry.toolLifecycleStatus };
      patchedThoughts.set(entry, patched);
    }
    return patched;
  };
  const patchedGroups = new Map<WorkLogEntry[], WorkLogEntry[]>();
  const patchGroup = (group: WorkLogEntry[]) => {
    if (!group.some((entry) => thoughts.has(entry.id))) return group;
    const patched = patchedGroups.get(group) ?? group.map(patchThought);
    patchedGroups.set(group, patched);
    return patched;
  };
  const patchedLiveThoughtIds = new Set<string>();
  const patchHop = (row: TimelineRequestHopRowData): TimelineRequestHopRowData => {
    let nextThought = row.thought;
    let nextBlocks = row.blocks;
    const patchedBlocks = row.blocks.map((block) => {
      if (block.kind !== "reasoning") return block;
      const currentEntries = [...block.entries];
      const patchedEntries = patchGroup(currentEntries);
      if (patchedEntries === currentEntries) return block;
      for (const entry of patchedEntries) {
        if (thoughts.has(entry.id)) patchedLiveThoughtIds.add(entry.id);
      }
      const thought = buildRequestHopThought(patchedEntries);
      if (thought !== null && nextThought?.id === block.id) {
        nextThought = thought;
      }
      return thought === null ? block : { ...block, ...thought };
    });
    if (patchedBlocks.some((block, index) => block !== row.blocks[index])) {
      nextBlocks = patchedBlocks;
    }
    const entry = row.reply ? replacements.get(row.reply.message) : undefined;
    const nextReply =
      row.reply && entry
        ? {
            ...row.reply,
            message: entry.message,
            ...(entry.projectedItem === undefined ? {} : { projectedItem: entry.projectedItem }),
          }
        : row.reply;

    if (nextThought === row.thought && nextReply === row.reply && nextBlocks === row.blocks) {
      return row;
    }
    return {
      ...row,
      thought: nextThought,
      blocks: nextBlocks,
      ...(nextReply === undefined ? {} : { reply: nextReply }),
    };
  };
  const patchFlatBlockItems = (
    items: ReadonlyArray<FlatActivityBlockItem> | undefined,
  ): ReadonlyArray<FlatActivityBlockItem> | undefined => {
    if (!items) return undefined;
    let changed = false;
    const next = items.map((item): FlatActivityBlockItem => {
      if (item.kind === "work") {
        const patched = patchThought(item.entry);
        if (patched === item.entry) return item;
        changed = true;
        return { kind: "work", entry: patched };
      }
      const entry = replacements.get(item.message);
      if (!entry) return item;
      changed = true;
      return {
        ...item,
        message: entry.message,
        ...(entry.projectedItem === undefined ? {} : { projectedItem: entry.projectedItem }),
      };
    });
    return changed ? next : items;
  };
  let unpatchedFoldedCommentary = false;
  const rows = previous.rows.map((row): MessagesTimelineRow => {
    if (row.kind === "proposed-plan") {
      const proposedPlan = plans.get(row.id);
      return proposedPlan ? { ...row, proposedPlan } : row;
    }
    if (row.kind === "work-toggle") {
      if (
        row.foldedCommentaries?.some((item) => replacements.has(item.message)) ||
        row.flatBlockItems?.some(
          (item) => item.kind === "commentary" && replacements.has(item.message),
        )
      ) {
        unpatchedFoldedCommentary = true;
      }
      return row;
    }
    if (row.kind === "thinking") {
      if (!row.groupedEntries && !row.flatBlockItems) return row;
      const groupedEntries = row.groupedEntries ? patchGroup(row.groupedEntries) : undefined;
      const flatBlockItems = patchFlatBlockItems(row.flatBlockItems);
      if (groupedEntries === row.groupedEntries && flatBlockItems === row.flatBlockItems) {
        return row;
      }
      for (const entry of groupedEntries ?? []) {
        if (thoughts.has(entry.id)) patchedLiveThoughtIds.add(entry.id);
      }
      return {
        ...row,
        ...(groupedEntries === undefined ? {} : { groupedEntries }),
        ...(flatBlockItems === undefined ? {} : { flatBlockItems }),
      };
    }
    if (row.kind === "work-live") {
      const groupedEntries = patchGroup(row.groupedEntries);
      const flatBlockItems = patchFlatBlockItems(row.flatBlockItems);
      if (groupedEntries === row.groupedEntries && flatBlockItems === row.flatBlockItems) {
        return row;
      }
      for (const entry of groupedEntries) {
        if (thoughts.has(entry.id)) patchedLiveThoughtIds.add(entry.id);
      }
      return {
        ...row,
        entry: patchThought(row.entry),
        groupedEntries,
        ...(flatBlockItems === undefined ? {} : { flatBlockItems }),
        ...(row.thought ? { thought: patchThought(row.thought) } : {}),
      };
    }
    if (row.kind === "work") {
      const groupedEntries = patchGroup(row.groupedEntries);
      const flatBlockItems = patchFlatBlockItems(row.flatBlockItems);
      if (groupedEntries === row.groupedEntries && flatBlockItems === row.flatBlockItems) {
        return row;
      }
      return {
        ...row,
        groupedEntries,
        ...(flatBlockItems === undefined ? {} : { flatBlockItems }),
      };
    }
    if (row.kind === "request-hop") {
      return patchHop(row);
    }
    if (row.kind === "request-turn-group") {
      let changed = false;
      const hops = row.hops.map((hop) => {
        const next = patchHop(hop);
        if (next !== hop) changed = true;
        return next;
      });
      const items = row.items?.map((item) => {
        if (item.kind === "hop") {
          const next = patchHop(item.hop);
          if (next !== item.hop) {
            changed = true;
            return { ...item, hop: next };
          }
          return item;
        }
        const entry = replacements.get(item.reply.message);
        if (!entry) return item;
        changed = true;
        return {
          ...item,
          reply: {
            ...item.reply,
            message: entry.message,
            ...(entry.projectedItem === undefined ? {} : { projectedItem: entry.projectedItem }),
          },
        };
      });
      return changed ? { ...row, hops, ...(items ? { items } : {}) } : row;
    }
    if (row.kind !== "message" && row.kind !== "assistant-meta") return row;
    const entry = replacements.get(row.message);
    return entry
      ? {
          ...row,
          message: entry.message,
          ...(entry.projectedItem === undefined ? {} : { projectedItem: entry.projectedItem }),
        }
      : row;
  });
  if (unpatchedFoldedCommentary) return null;
  // Only a live row holds thinking without deriving a label from its text. Settled
  // groups, folded turns, and work toggles summarize it, so they need the full rebuild.
  for (const id of thoughts.keys()) if (!patchedLiveThoughtIds.has(id)) return null;
  return rows;
}

/**
 * Rows read a thought's text only through its blankness (visibility, the live
 * thought line) and through labels that live rows do not store.
 */
function isStreamingThoughtUpdate(previous: WorkLogEntry, next: WorkLogEntry): boolean {
  if (
    previous.itemType !== "reasoning" ||
    previous.projectedItem === undefined ||
    next.projectedItem === undefined ||
    !isStreamingTurnItemTextUpdate(previous.projectedItem, next.projectedItem) ||
    Boolean(previous.detail?.trim()) !== Boolean(next.detail?.trim())
  ) {
    return false;
  }
  const {
    detail: _before,
    structuredPayload: _beforeItem,
    projectedItem: _beforeRow,
    ...rest
  } = previous;
  const {
    detail: _after,
    structuredPayload: _afterItem,
    projectedItem: _afterRow,
    ...nextRest
  } = next;
  return shallow(rest, nextRest);
}

export function deriveMessagesTimelineRowsWithState(
  input: MessagesTimelineRowsInput,
  previous: MessagesTimelineRowsProjection | null = null,
  resolve: MessageResolver = mSource,
  _locale = "",
): MessagesTimelineRowsProjection {
  if (previous !== null) {
    const patched = replaceStreamingMessageRows(input, previous);
    if (patched !== null) {
      return {
        input,
        rows: patched,
        stats: { textFastPath: true },
      };
    }
  }
  const rows = deriveTimelineRows(input, resolve);
  return { input, rows, stats: { textFastPath: false } };
}

function deriveTimelineRows(
  input: MessagesTimelineRowsInput,
  resolve: MessageResolver,
): MessagesTimelineRow[] {
  const facts = deriveTimelineTurnFacts(input, resolve);
  if (input.detailPolicy?.requestCards === true) {
    return projectCapsuleShellRows(facts, resolve);
  }
  return projectFlatShellRows(facts, resolve);
}

export function computeStableMessagesTimelineRows(
  rows: MessagesTimelineRow[],
  previous: StableMessagesTimelineRowsState,
): StableMessagesTimelineRowsState {
  const next = new Map<string, MessagesTimelineRow>();
  let anyChanged = rows.length !== previous.byId.size;

  const result = rows.map((row, index) => {
    if (previous.result[index] === row) {
      next.set(row.id, row);
      return row;
    }
    const prevRow = previous.byId.get(row.id);
    const nextRow = prevRow && prevRow !== row && isRowUnchanged(prevRow, row) ? prevRow : row;
    next.set(row.id, nextRow);
    if (!anyChanged && previous.result[index] !== nextRow) {
      anyChanged = true;
    }
    return nextRow;
  });

  return anyChanged ? { byId: next, result } : previous;
}

function isRowUnchanged(a: MessagesTimelineRow, b: MessagesTimelineRow): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind || a.id !== b.id || a.continuesWorkLog !== b.continuesWorkLog) return false;

  switch (a.kind) {
    case "working":
      return (
        a.createdAt === (b as typeof a).createdAt &&
        a.compacting === (b as typeof a).compacting &&
        shallow(a.agents, (b as typeof a).agents)
      );
    case "thinking": {
      const bt = b as typeof a;
      return (
        a.createdAt === bt.createdAt &&
        a.groupId === bt.groupId &&
        a.expanded === bt.expanded &&
        a.label === bt.label &&
        a.flatActivityBlock === bt.flatActivityBlock &&
        Equal.equals(a.groupedEntries, bt.groupedEntries) &&
        Equal.equals(a.flatBlockItems, bt.flatBlockItems)
      );
    }
    case "worktree-setup": {
      const bw = b as typeof a;
      return a.snapshot === bw.snapshot && a.embedded === bw.embedded;
    }

    case "assistant-meta": {
      const bm = b as typeof a;
      return (
        a.createdAt === bm.createdAt &&
        a.projectedItem === bm.projectedItem &&
        a.message === bm.message &&
        a.showAssistantCopyButton === bm.showAssistantCopyButton &&
        a.assistantCopyStreaming === bm.assistantCopyStreaming &&
        flatTurnUsageEqual(a.flatTurnUsage, bm.flatTurnUsage)
      );
    }

    case "attempt-group": {
      const bf = b as typeof a;
      const anchors = a.deferredWorkItemIds ?? [];
      const nextAnchors = bf.deferredWorkItemIds ?? [];
      return (
        a.createdAt === bf.createdAt &&
        a.label === bf.label &&
        a.expanded === bf.expanded &&
        anchors.length === nextAnchors.length &&
        anchors.every((id, index) => id === nextAnchors[index])
      );
    }

    case "context-compaction": {
      const bc = b as typeof a;
      return (
        a.createdAt === bc.createdAt &&
        a.label === bc.label &&
        a.active === bc.active &&
        a.compacted === bc.compacted &&
        a.title === bc.title &&
        a.failed === bc.failed &&
        a.failure === bc.failure &&
        a.tokenCounts?.before === bc.tokenCounts?.before &&
        a.tokenCounts?.after === bc.tokenCounts?.after
      );
    }

    case "proposed-plan":
      return a.proposedPlan === (b as typeof a).proposedPlan;

    case "viewed-images": {
      const bv = b as typeof a;
      return (
        a.createdAt === bv.createdAt &&
        a.images.length === bv.images.length &&
        a.images.every(
          (image, index) =>
            image.path === bv.images[index]?.path && image.pending === bv.images[index]?.pending,
        )
      );
    }

    case "html-render": {
      // Tool updates rebuild entries; preserve frames for unchanged pages.
      const bh = b as typeof a;
      return a.createdAt === bh.createdAt && htmlRenderReferencesEqual(a.htmlRender, bh.htmlRender);
    }

    case "sent-message": {
      const bs = b as typeof a;
      return a.createdAt === bs.createdAt && a.text === bs.text;
    }

    case "mcp-app": {
      const bm = b as typeof a;
      return (
        a.createdAt === bm.createdAt &&
        a.revision === bm.revision &&
        mcpAppReferencesEqual(a.mcpApp, bm.mcpApp)
      );
    }

    case "event":
      return (
        a.projectedItem === (b as typeof a).projectedItem &&
        a.resourceSummary === (b as typeof a).resourceSummary &&
        shallow(a.agentDisclosure, (b as typeof a).agentDisclosure) &&
        Equal.equals(a.subagents, (b as typeof a).subagents)
      );

    case "work": {
      const bw = b as typeof a;
      return (
        Equal.equals(a.deferredWorkItemIds, bw.deferredWorkItemIds) &&
        a.isExpandedToolGroup === bw.isExpandedToolGroup &&
        a.flatActivityBlock === bw.flatActivityBlock &&
        a.displayLabel === bw.displayLabel &&
        Equal.equals(a.groupedEntries, bw.groupedEntries) &&
        Equal.equals(a.flatBlockItems, bw.flatBlockItems)
      );
    }

    case "work-live": {
      const bw = b as typeof a;
      return (
        a.createdAt === bw.createdAt &&
        a.startedAt === bw.startedAt &&
        a.groupId === bw.groupId &&
        a.expanded === bw.expanded &&
        a.active === bw.active &&
        a.flatActivityBlock === bw.flatActivityBlock &&
        Equal.equals(a.entry, bw.entry) &&
        Equal.equals(a.thought, bw.thought) &&
        Equal.equals(a.groupedEntries, bw.groupedEntries) &&
        Equal.equals(a.flatBlockItems, bw.flatBlockItems)
      );
    }

    case "work-toggle": {
      const bw = b as typeof a;
      return (
        a.createdAt === bw.createdAt &&
        a.runId === bw.runId &&
        a.groupId === bw.groupId &&
        a.hiddenCount === bw.hiddenCount &&
        Equal.equals(a.deferredWorkItemIds, bw.deferredWorkItemIds) &&
        a.expanded === bw.expanded &&
        a.summary === bw.summary &&
        a.summaryKind === bw.summaryKind &&
        a.toolSurface === bw.toolSurface &&
        a.toolSourceKey === bw.toolSourceKey &&
        a.flatActivityBlock === bw.flatActivityBlock &&
        a.durationMs === bw.durationMs &&
        Equal.equals(a.toolIcon, bw.toolIcon) &&
        Equal.equals(a.hiddenEntryIds, bw.hiddenEntryIds) &&
        Equal.equals(a.foldedCommentaries, bw.foldedCommentaries) &&
        Equal.equals(a.groupedEntries, bw.groupedEntries) &&
        Equal.equals(a.flatBlockItems, bw.flatBlockItems) &&
        a.hasFailure === bw.hasFailure
      );
    }

    case "request-hop":
      return isRequestHopRowUnchanged(a, b as typeof a);

    case "request-turn-group":
      return isRequestTurnGroupRowUnchanged(a, b as typeof a);

    case "message": {
      const bm = b as typeof a;
      return (
        a.message === bm.message &&
        a.projectedItem === bm.projectedItem &&
        a.showAssistantMeta === bm.showAssistantMeta &&
        a.assistantMetaBelow === bm.assistantMetaBelow &&
        a.suppressEmptyResponse === bm.suppressEmptyResponse &&
        a.showAssistantCopyButton === bm.showAssistantCopyButton &&
        a.assistantCopyStreaming === bm.assistantCopyStreaming &&
        a.revertTurnCount === bm.revertTurnCount &&
        a.groupedWithNext === bm.groupedWithNext &&
        a.groupedWithPrevious === bm.groupedWithPrevious &&
        a.continuesSteer === bm.continuesSteer &&
        flatTurnUsageEqual(a.flatTurnUsage, bm.flatTurnUsage)
      );
    }
  }
}

export function handoffRunsSignature(runs: ReadonlyArray<HandoffTimelineRun>): string {
  return runs
    .map(
      (run) =>
        `${run.id}\0${run.providerInstanceId}\0${run.ordinal}\0${run.modelSelection.instanceId}\0${run.modelSelection.model}`,
    )
    .join("\n");
}

// Expanded-id sets can be rebuilt during render without changing which rows are visible.
export function sameRowsInput(
  left: MessagesTimelineRowsInput,
  right: MessagesTimelineRowsInput,
): boolean {
  for (const key of Object.keys(right) as Array<keyof MessagesTimelineRowsInput>) {
    const previous = left[key];
    const next = right[key];
    if (Object.is(previous, next)) continue;
    if (key === "disclosureState") {
      const prevState = previous as TimelineDisclosureState | undefined;
      const nextState = next as TimelineDisclosureState | undefined;
      if (sameTimelineDisclosureLayoutState(prevState, nextState)) {
        continue;
      }
      return false;
    }
    if (previous instanceof Set && next instanceof Set && shallow(previous, next)) continue;
    if (previous instanceof Map && next instanceof Map && sameReadonlyMap(previous, next)) continue;
    return false;
  }
  return Object.keys(left).length === Object.keys(right).length;
}
