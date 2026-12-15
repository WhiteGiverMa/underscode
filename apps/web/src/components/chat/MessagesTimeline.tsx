import { readAloudController } from "../../speech/readAloud";
import { setReadAloudRevealer } from "../../speech/readAloudHighlight";
import { readAloudSourceAt } from "../../speech/readAloudHighlight";
import { toastReadAloudError } from "./ReadAloudButton";
import { T, useGT, useMessages, Var } from "gt-react";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import type { ThreadRunSummary } from "@t3tools/client-runtime/state/models";
import {
  historyGapSeamsByRow,
  INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE,
  threadErrorText,
  transitionThreadHistoryAutoLoad,
  type ThreadHistoryAutoLoadBoundary,
  type ThreadHistoryAutoLoadGap,
  type ThreadHistoryAutoLoadState,
  type ThreadHistoryAutoLoadViewport,
  type ThreadHistoryGapSeam,
} from "@t3tools/client-runtime/state/threads";
import type { ToolCallDiffTarget } from "../../diffPanelStore";
import { AudioPreviewUnmountContext } from "../files/AudioPreview";
import { ThreadFindTimelineContext } from "./ThreadFindProvider";
import { MarkdownFindContext } from "./markdownFindContext";
import { ChatCanvasTimelineContext } from "./ChatCanvasContext";
import { WorkLogBlock, WorkLogRow } from "./WorkLog";
import { TimelinePendingApprovalRow } from "./TimelinePendingApprovalRow";
import type { WorktreeSetupSnapshot } from "@t3tools/contracts";
import { deriveTimelineMinimapItems } from "./timelineMinimapItems";
import {
  type AssistantCitation,
  type EnvironmentId,
  MessageId,
  type OrchestrationV2TurnItem,
  type ProviderThreadId,
  type RunAttemptId,
  type ServerProviderSkill,
  type RunId,
  type ThreadId,
  type UsageSessionRequest,
} from "@t3tools/contracts";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { resolveWorkGroupScrollAnchor } from "@t3tools/client-runtime/work-log/scroll-anchor";
import type { WorkflowOpening } from "@t3tools/client-runtime/state/subagentRuntime";
import { flushSync } from "react-dom";
import { observeResize } from "~/lib/observeResize";
import { preserveReadingPosition } from "~/lib/preserveReadingPosition";
import { useStableCallback } from "~/hooks/useStableCallback";

const NOOP_USE_ARTIFACT_TEMPLATE = () => {};
const EMPTY_PENDING_APPROVALS: ReadonlyArray<PendingApproval> = [];
const EMPTY_RESPONDING_REQUEST_IDS: TimelineRowSharedState["respondingRequestIds"] = [];
const EMPTY_GAP_SEAMS: ReadonlyMap<string | null, ReadonlyArray<string>> = new Map();
const EMPTY_BOTTOM_COLLAPSE_REGISTRATIONS: ReadonlyArray<BottomBoundaryCollapseRegistration> = [];

const NOOP_OPEN_ATTACHMENT = (_attachment: ChatFileAttachment) => {};

import { resolveChatListAnchoredEndSpace } from "@t3tools/shared/chatList";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import {
  memo,
  use,
  useContext,
  useId,
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
  type SetStateAction,
  type SyntheticEvent,
} from "react";
import {
  LegendList,
  type LegendListRef,
  type MaintainScrollAtEndOptions,
} from "@legendapp/list/react";
import { type PendingApproval, type TimelineEntry } from "../../session-logic";
import type { CodexArtifactTemplate } from "@t3tools/shared/codexArtifactTemplates";
import { type ChatFileAttachment, type TurnDiffSummary } from "../../types";
import {
  ArrowRightIcon,
  BotIcon,
  CircleAlertIcon,
  MessageSquareIcon,
  MessagesSquareIcon,
  Minimize2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
} from "lucide-react";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import {
  DeferredWorkHistory,
  useDeferredWorkLoading,
  WorkHistorySkeleton,
} from "./TimelineDeferredWork";
import { ExpandedImagePreview } from "./ExpandedImagePreview";
import {
  CHAT_TIMELINE_ANCHOR_OFFSET,
  readTimelinePosition,
  type RememberedTimelinePosition,
  rememberTimelinePosition,
} from "./timelineScrollAnchoring";
import { AssistantSelectionToolbar } from "./AssistantSelectionToolbar";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import type { ShortcutMatchContext } from "~/keybindings";
import { type AssistantCitationRequest } from "./AssistantCitationSource";
import { useAssistantCitationTarget } from "./useAssistantCitationTarget";
import { worktreeSetupAgentStarted } from "@t3tools/client-runtime/worktree-setup";
import { resolveCitationPhase, type CitedHistory } from "./citationProcedure";
import {
  resolveTimelineIsAtEnd,
  resolveTimelineMinimapHasPersistentGutter,
  resolveTimelineMinimapCurrentIndex,
  isTimelineMinimapTurnVisible,
  resolveTimelineMinimapVisibleRange,
  resolveTimelineMinimapHitStrip,
  TIMELINE_MINIMAP_TARGET_OFFSET,
  timelineRowHistoryEndOrdinal,
  workEntryIsVisibleInGroup,
  type MessagesTimelineRow,
  type TimelineLatestRun,
} from "./MessagesTimeline.logic";
import { type ThreadFindMatch } from "./threadFind";
import { useThreadFindNavigation } from "./useThreadFindNavigation";
import { TooltipProvider, TooltipScrollDismissArea } from "../ui/tooltip";
import { WorktreeSetupCard } from "./WorktreeSetupCard";
import { useOpenPrLink } from "~/lib/openPullRequestLink";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { cn } from "~/lib/utils";
import { type TimestampFormat } from "@t3tools/contracts/settings";
import { type HandoffTimelineRun } from "./V2LifecycleRow";
import { TimelineSystemDivider } from "./TimelineSystemDivider";

import { forwardWheelToTimeline } from "./timelineMinimapWheel";
import { TimelineMinimap } from "./TimelineMinimap";
import {
  type TimelineRowSharedState,
  type TimelineRowActivityState,
  type TimelineDisclosureToggleOptions,
  TimelineRowCtx,
  TimelineRowActivityCtx,
  type TimelineRow,
} from "./timelineRowContext";
import { McpServerIconsProvider } from "./McpServerIconsContext";
import { ActivityShimmerOverlay } from "./TimelineRowParts";
import {
  WorkGroupSection,
  WorkingTimelineRow,
  ThinkingTimelineRow,
  LiveWorkEntryTimelineRow,
  WorkGroupToggleTimelineRow,
} from "./TimelineWorkGroupRows";
import { ViewedImagesTimelineRow } from "./TimelineWorkEntryRow";
import { UserMessageRow } from "./TimelineUserMessageRow";
import {
  AssistantTimelineRow,
  AssistantMetaTimelineRow,
  ProposedPlanTimelineRow,
  HtmlRenderTimelineRow,
  SentMessageTimelineRow,
  McpAppTimelineRow,
} from "./TimelineAssistantRows";
import { TimelineRequestHopRow, TimelineRequestTurnGroupRow } from "./TimelineRequestHopRow";
import {
  indexTimelineRowTargets,
  requestGroupsForExpandedHops,
  resolveTargetDisclosureNodeIds,
  timelineMessageRowBounds,
  type TimelineRowTarget,
} from "./timelineRowTargets";
import { V2EventTimelineRow } from "./TimelineV2EventRow";
import {
  lastUserMessageRowIndex,
  resolveTimelineOpeningTarget,
  holdTimelineRowTarget,
  startTimelinePositionRestore,
  type TimelineRowTarget as TimelineScrollRowTarget,
} from "./useTimelinePositionRestore";
import {
  attachTimelineViewport,
  nextListOpening,
  type TimelineListOpening,
  type TimelineViewport,
} from "./timelineViewport";
import { useThreadFindPositionReader } from "./useThreadFindPositionReader";
import { ThreadActivityAnnouncer } from "./ThreadActivityAnnouncer";
import { useStableHandoffRuns, useTimelineRowsProjector, useStableRows } from "./useTimelineRows";
import { useClientSettings } from "../../hooks/useSettings";
import { useAtomValue } from "@effect/atom-react";
import { serverEnvironment } from "../../state/server";
import {
  attemptGroupDisclosureId,
  createTimelineDisclosureRuntime,
  expandTimelineDisclosuresForLocate,
  isTimelineDisclosureOpen,
  MAX_INACTIVE_THREAD_DISCLOSURE_OVERRIDES,
  readThreadDisclosureSnapshot,
  rememberThreadDisclosureSnapshot,
  resetTimelineDisclosureForPolicyChange,
  restoreTimelineDisclosureState,
  toggleTimelineDisclosure,
  workGroupDisclosureId,
  type TimelineDisclosureState,
} from "./timelineDisclosureStore";
import { resolveTimelineDetailPolicy, timelineDetailPolicySignature } from "./transcriptPolicy";
import {
  timelineBottomCollapseRowDomId,
  type BottomBoundaryCollapseRegistration,
} from "./bottomBoundaryCollapse.logic";
import {
  type BottomBoundaryCollapseTarget,
  useBottomBoundaryCollapse,
} from "./useBottomBoundaryCollapse";
import { TimelineBottomCollapse } from "./TimelineBottomCollapse";

function useExpandOnce<T extends string>(value: T | undefined, expand: (value: T) => void) {
  const [expanded, setExpanded] = useState<T | undefined>();
  if (expanded !== value) {
    setExpanded(value);
    if (value !== undefined) expand(value);
  }
}

function timelineListStateFor(identity: string): {
  readonly identity: string;
  readonly rememberedPosition: RememberedTimelinePosition | undefined;
} {
  const rememberedPosition = readTimelinePosition(identity);
  return {
    identity,
    rememberedPosition,
  };
}

const TIMELINE_LIST_HEADER = <div className="h-3 sm:h-4" />;
const TIMELINE_LIST_FADE_HEADER = (
  <div className="h-[var(--workspace-titlebar-scroll-fade-height)]" />
);
function TimelineListFooter({
  composerInset,
  onGrow,
  status,
  children,
}: {
  readonly composerInset: number;
  readonly onGrow: (() => void) | undefined;
  readonly status: ReactNode;
  readonly children?: ReactNode;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports growth of the footer's content, which the list does not follow
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content || !onGrow) return;
    let height = content.offsetHeight;
    return observeResize(content, () => {
      const next = content.offsetHeight;
      if (next > height) onGrow();
      height = next;
    });
  }, [onGrow]);
  return (
    <div>
      <div ref={contentRef}>{children}</div>
      <div className="relative min-h-4 overflow-clip">
        {status === null ? null : (
          <div className="pointer-events-none absolute inset-x-0 top-0">{status}</div>
        )}
        <div aria-hidden style={{ height: composerInset }} />
        <div aria-hidden className="h-3 sm:h-4" />
      </div>
    </div>
  );
}

const EMPTY_TIMELINE_SKILLS: ReadonlyArray<ServerProviderSkill> = [];
function hasNonAppendRowKeyChange(
  previous: ReadonlyArray<TimelineRow>,
  next: ReadonlyArray<TimelineRow>,
): boolean {
  if (next.length < previous.length) return true;
  for (let index = 0; index < previous.length; index += 1) {
    if (previous[index]!.id !== next[index]!.id) return true;
  }
  return false;
}

const TIMELINE_MAINTAIN_SCROLL_AT_END = {
  animated: false,
  on: {
    dataChange: true,
    footerLayout: false,
    itemLayout: true,
    layout: true,
  },
} as const satisfies MaintainScrollAtEndOptions;
const TIMELINE_MAINTAIN_SCROLL_AT_END_SMOOTH = {
  ...TIMELINE_MAINTAIN_SCROLL_AT_END,
  animated: true,
} as const satisfies MaintainScrollAtEndOptions;
const EMPTY_RUN_IDS: ReadonlySet<RunId> = new Set();
const EMPTY_TIMELINE_ENTRIES: ReadonlyArray<TimelineEntry> = [];

const CITED_HISTORY_LOADING: CitedHistory = { _tag: "loading" };

export interface MessagesTimelineHistoryControls {
  readonly hasMoreHistory: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onLoadEarlier: (throughEntryId?: string, runId?: RunId | null) => void;
  readonly gaps?: ReadonlyArray<ThreadHistoryGapSeam>;
  readonly onLoadGap?: (seamItemId: string) => Promise<unknown>;
}

export interface BottomBoundaryCollapseControl {
  readonly target: BottomBoundaryCollapseTarget | null;
  readonly collapse: (id: string) => void;
}

export interface TimelineLocateRequest {
  readonly entryId: string;
  readonly navigationId: number;
}

interface MessagesTimelineProps {
  pendingApprovals?: ReadonlyArray<PendingApproval>;
  heldApprovalRequestIds?: ReadonlySet<string> | undefined;
  respondingRequestIds?: TimelineRowSharedState["respondingRequestIds"];
  canOperateThread?: boolean;
  onRespondToApproval?: TimelineRowSharedState["onRespondToApproval"];
  citationRequest?: AssistantCitationRequest | null;
  citationHistory?: CitedHistory;
  onCiteAssistantText?: (
    citation: AssistantCitation,
    sourceAnchor: AssistantCitationSourceAnchor,
  ) => boolean;
  getShortcutContext?: (target?: EventTarget | null) => ShortcutMatchContext;
  onAskAssistantTextInSideChat?: (citation: AssistantCitation) => boolean;
  onReplyToResponse?: TimelineRowSharedState["onReplyToResponse"];
  isWorking: boolean;
  /** The thread is catching up from a cached copy, whose working state may be stale. */
  syncing?: boolean;
  runlessWorkActive?: boolean;
  activeTurnStartedAt?: string | null;
  /** Replaces "Thinking" while the active run's provider has not started a turn. */
  providerStartingLabel?: string | null;
  providerStarting?: NonNullable<ThreadRunSummary["providerStarting"]> | null;
  worktreeSetup?: WorktreeSetupSnapshot | null;
  onCancelWorktreeSetup?: () => void;
  retryableWorkspacePreparationRunIds?: ReadonlySet<RunId>;
  onRetryWorkspacePreparation?: (runId: RunId) => void;
  onWorktreeSetupWorkLocally?: () => void;
  onOpenWorktreeSetupTerminal?: (terminalId: string) => void;
  isPreparingWorktree?: boolean;
  isCompacting?: boolean;
  awaitingUser?: "approval" | "input" | null;
  /** Which request is waiting, so a second one of the same kind is announced too. */
  awaitingRequestId?: string | null;
  footer?: ReactNode;
  /** A transient line in the timeline's existing end padding. */
  footerStatus?: ReactNode;

  listRef: React.RefObject<LegendListRef | null>;
  timelineEntries: ReadonlyArray<TimelineEntry>;
  latestRun: TimelineLatestRun | null;
  /** The run the screen reader announcer follows; see announcedRun. */
  announcedRun?: { readonly runId: RunId; readonly status: TimelineLatestRun["status"] } | null;
  /** See isDetailBehindShell. */
  detailBehindShell?: boolean;
  runningRunId?: RunId | null;
  turnDiffSummaries: ReadonlyArray<TurnDiffSummary>;
  routeThreadKey: string;
  displayThreadKey?: string;
  /** Off where another region already speaks the thread's status, like a subagent's bar. */
  announceTurnStatus?: boolean;
  onOpenToolDiff?: (target: ToolCallDiffTarget) => void;
  subagentRequests?: TimelineRowSharedState["subagentRequests"];
  onOpenThread: (
    threadId: OrchestrationV2TurnItem["threadId"],
    environmentId?: EnvironmentId,
    /** How the click asked to open a subagent or side chat; a plain click when absent. */
    intent?: SideThreadOpenIntent,
  ) => void;
  renderHtmlRender?: TimelineRowSharedState["renderHtmlRender"];
  turnItemSource?: TimelineRowSharedState["turnItemSource"];
  /**
   * The thread this one is a subagent or side chat of; `open` is absent when it cannot be
   * opened from here.
   */
  parentThreadLink?: {
    readonly title: string;
    /** A side chat's inherited rows collapse into this link. */
    readonly sideChat?: boolean;
    /** Where it runs, when that is another environment. */
    readonly environmentLabel?: string;
    /** What this thread is to it, when not its subagent or side chat: `Step of`, say. */
    readonly relation?: { readonly label: string; readonly actionLabel: string };
    readonly open?: () => void;
  } | null;
  workflowOpening?: WorkflowOpening | null;
  onForkFromRun?: (input: {
    readonly sourceThreadId: ThreadId;
    readonly runId: RunId;
  }) => Promise<void>;
  supportsConversationRollback: boolean;
  threadStartCheckpointAvailable?: boolean;
  availableRevertTurnCounts?: ReadonlyMap<RunId | null, number> | undefined;
  onRevertToTurnCount: (targetTurnCount: number, messageId: MessageId) => void;
  onUseArtifactTemplate?: (template: CodexArtifactTemplate) => void;
  onSendAppMessage?: (text: string) => Promise<void>;
  onRunShellCommand?: (command: string) => void;
  isRevertingCheckpoint: boolean;
  onImageExpand: (preview: ExpandedImagePreview) => void;
  onFileOpen?: (attachment: ChatFileAttachment) => void;
  onFileDownload?: (attachment: ChatFileAttachment) => void;
  activeThreadEnvironmentId: EnvironmentId;
  markdownCwd: string | undefined;
  resolvedTheme: "light" | "dark";
  timestampFormat: TimestampFormat;
  workspaceRoot: string | undefined;
  skills?: ReadonlyArray<ServerProviderSkill>;
  runs: ReadonlyArray<HandoffTimelineRun>;
  anchorMessageId: MessageId | null;
  onAnchorReady: (messageId: MessageId, anchorIndex: number) => void;
  onAnchorSizeChanged: (messageId: MessageId, size: number) => void;
  contentInsetEndAdjustment: number;
  onIsAtEndChange: (isAtEnd: boolean) => void;
  /** Disable while reading history to prevent LegendList re-pinning near the bottom. */
  liveFollowEnabled: boolean;
  /** Receives the list's viewport when it mounts; the returned cleanup runs when it goes away. */
  onViewportAttach?: (viewport: TimelineViewport) => () => void;
  /** The footer's content grew, such as a new queued turn or status line. */
  onFooterGrow?: () => void;
  findOpen?: boolean;
  hideEmptyPlaceholder?: boolean;
  /** Composer space to center the empty state against; held steady through collapse. */
  emptyPlaceholderInset: number;
  topFadeEnabled?: boolean;
  historyControls?: MessagesTimelineHistoryControls | undefined;
  findExpanded?: boolean;
  findQuery?: string;
  activeFindMatch?: ThreadFindMatch | null;
  findNavigationId?: number;
  locateRequest?: TimelineLocateRequest | null;
  onLocateRequestConsumed?: (navigationId: number) => void;
  sessionRequests?: ReadonlyArray<UsageSessionRequest> | null | undefined;
  sessionProviderThreadId?: ProviderThreadId | null | undefined;
  /** When provided, delegates rendering the bottom-boundary collapse pill to a shared TimelineFloatingDock. */
  onBottomCollapseChange?: ((state: BottomBoundaryCollapseControl) => void) | undefined;
}

export function MessagesTimeline(props: MessagesTimelineProps) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Speech follows the displayed thread rather than the lifetime of virtualized message rows.
  useEffect(
    () => () => {
      if (readAloudController.getSnapshot().id?.startsWith(`${props.routeThreadKey}:`))
        readAloudController.stop();
    },
    [props.routeThreadKey],
  );
  const find = useContext(ThreadFindTimelineContext);
  const findOpen = find?.findOpen ?? props.findOpen;
  return (
    <McpServerIconsProvider environmentId={props.activeThreadEnvironmentId}>
      <ConversationTimeline
        {...props}
        {...find}
        liveFollowEnabled={!findOpen && props.liveFollowEnabled}
      />
    </McpServerIconsProvider>
  );
}

const ConversationTimeline = memo(function ConversationTimeline({
  pendingApprovals = EMPTY_PENDING_APPROVALS,
  heldApprovalRequestIds,
  respondingRequestIds = EMPTY_RESPONDING_REQUEST_IDS,
  canOperateThread = false,
  onRespondToApproval,
  citationRequest = null,
  citationHistory = CITED_HISTORY_LOADING,
  onCiteAssistantText,
  getShortcutContext,
  onAskAssistantTextInSideChat,
  onReplyToResponse,
  isWorking,
  syncing = false,
  runlessWorkActive = false,
  activeTurnStartedAt = null,
  providerStartingLabel = null,
  providerStarting = null,
  worktreeSetup = null,
  footer = null,
  footerStatus = null,
  onCancelWorktreeSetup,
  retryableWorkspacePreparationRunIds = EMPTY_RUN_IDS,
  onRetryWorkspacePreparation,
  onWorktreeSetupWorkLocally,
  onOpenWorktreeSetupTerminal,
  isPreparingWorktree = false,
  isCompacting = false,
  awaitingUser = null,
  awaitingRequestId = null,
  listRef,
  timelineEntries,
  findOpen = false,
  findExpanded = false,
  findQuery = "",
  activeFindMatch = null,
  findNavigationId = 0,
  locateRequest = null,
  onLocateRequestConsumed,
  sessionRequests = null,
  sessionProviderThreadId,
  onBottomCollapseChange,
  latestRun,
  announcedRun = null,
  detailBehindShell = false,
  runningRunId = null,
  turnDiffSummaries,
  routeThreadKey,
  displayThreadKey,
  announceTurnStatus = true,
  onOpenToolDiff,
  onOpenThread,
  subagentRequests,
  renderHtmlRender,
  turnItemSource,
  parentThreadLink = null,
  workflowOpening = null,
  onForkFromRun,
  supportsConversationRollback,
  threadStartCheckpointAvailable = false,
  availableRevertTurnCounts,
  onRevertToTurnCount,
  onUseArtifactTemplate = NOOP_USE_ARTIFACT_TEMPLATE,
  onSendAppMessage,
  onRunShellCommand,
  isRevertingCheckpoint,
  onImageExpand,
  onFileOpen = NOOP_OPEN_ATTACHMENT,
  onFileDownload = NOOP_OPEN_ATTACHMENT,
  activeThreadEnvironmentId,
  markdownCwd,
  resolvedTheme,
  timestampFormat,
  workspaceRoot,
  skills = EMPTY_TIMELINE_SKILLS,
  runs: runsProp,
  anchorMessageId,
  onAnchorReady,
  onAnchorSizeChanged,
  contentInsetEndAdjustment: composerInsetEnd,
  onIsAtEndChange,
  liveFollowEnabled,
  onViewportAttach,
  onFooterGrow,
  hideEmptyPlaceholder = false,
  emptyPlaceholderInset,
  topFadeEnabled = false,
  historyControls,
}: MessagesTimelineProps) {
  const windowsHost =
    useAtomValue(serverEnvironment.configValueAtom(activeThreadEnvironmentId))?.environment.platform
      .os === "windows";
  const gt = useGT();
  const canvas = use(ChatCanvasTimelineContext);
  const previewEndInset = canvas?.previewEndInset;
  const contentInsetEndAdjustment =
    previewEndInset == null ? composerInsetEnd : Math.max(composerInsetEnd, previewEndInset);
  const listIdentityKey = displayThreadKey ?? routeThreadKey;
  const normalizedFindQuery = findQuery.trim();
  const findActive = findExpanded;
  const detailPolicy = useClientSettings(resolveTimelineDetailPolicy);
  const detailPolicySignature = timelineDetailPolicySignature(detailPolicy);
  // LegendList keys its WeakMap size cache by keyExtractor; a per-mount instance lets
  // unmounted timelines and their detached DOM be collected.
  const [keyExtractor] = useState(createTimelineKeyExtractor);
  const openAtLastUserMessage = useClientSettings(
    (settings) => settings.openThreadsAtLastUserMessage,
  );
  // Snapshot restore positions on identity changes; ongoing scroll writes must not move them.
  // Find open at the opening is part of the snapshot: opening find later
  // announces its own navigation (threadFindStore's announceOpening).
  const [listState, setListState] = useState(() => ({
    ...timelineListStateFor(listIdentityKey),
    findOpenAtOpening: findOpen,
  }));
  const [disclosureState, setDisclosureStateBase] = useState<TimelineDisclosureState>(() =>
    restoreTimelineDisclosureState(
      readThreadDisclosureSnapshot(listIdentityKey),
      detailPolicySignature,
    ),
  );
  const [disclosureRuntime] = useState(() => createTimelineDisclosureRuntime(disclosureState));
  const disclosureStateRef = useRef(disclosureState);
  const setDisclosureState = useStableCallback(
    (update: SetStateAction<TimelineDisclosureState>) => {
      const next = typeof update === "function" ? update(disclosureStateRef.current) : update;
      disclosureStateRef.current = next;
      disclosureRuntime.update(() => next);
      setDisclosureStateBase(next);
    },
  );
  const [observedDetailPolicy, setObservedDetailPolicy] = useState({
    identity: listIdentityKey,
    signature: detailPolicySignature,
  });
  // A list that opens on a thread with find open takes the opening step below,
  // so the restore runs and releases follow once for find.
  const [positionedThreadKey, setPositionedThreadKey] = useState<string | null>(() =>
    listState.rememberedPosition?.atEnd === false || openAtLastUserMessage || findOpen
      ? null
      : listIdentityKey,
  );
  const restoringThreadPosition = positionedThreadKey !== listIdentityKey;
  const [alignedThreadKey, setAlignedThreadKey] = useState<string | null>(null);
  const prefersReducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [settlingListIdentity, setSettlingListIdentity] = useState<string | null>(listIdentityKey);
  const [playingAudioRows, setPlayingAudioRows] = useState<ReadonlyMap<HTMLAudioElement, string>>(
    () => new Map(),
  );
  const [fullscreenAppRowId, setFullscreenAppRowId] = useState<string | null>(null);
  let activeDisclosureState = disclosureState;
  const identityChanged = listState.identity !== listIdentityKey;
  const { rememberedPosition } = identityChanged
    ? timelineListStateFor(listIdentityKey)
    : listState;
  if (identityChanged) {
    rememberThreadDisclosureSnapshot(listState.identity, disclosureState, {
      maxOverrides: MAX_INACTIVE_THREAD_DISCLOSURE_OVERRIDES,
    });
    const restoredDisclosures = restoreTimelineDisclosureState(
      readThreadDisclosureSnapshot(listIdentityKey),
      detailPolicySignature,
    );
    activeDisclosureState = restoredDisclosures;
    setPlayingAudioRows(new Map());
    setListState({
      identity: listIdentityKey,
      rememberedPosition,
      findOpenAtOpening: findOpen,
    });
    setDisclosureState(restoredDisclosures);
    setObservedDetailPolicy({
      identity: listIdentityKey,
      signature: detailPolicySignature,
    });
    setPositionedThreadKey(null);
    setSettlingListIdentity(listIdentityKey);
    // A viewer pinned in another thread must not keep live follow off here,
    // nor when that thread comes back.
    setFullscreenAppRowId(null);
  } else if (
    observedDetailPolicy.identity !== listIdentityKey ||
    observedDetailPolicy.signature !== detailPolicySignature
  ) {
    setObservedDetailPolicy({
      identity: listIdentityKey,
      signature: detailPolicySignature,
    });
    const resetDisclosures = resetTimelineDisclosureForPolicyChange(
      disclosureState,
      detailPolicySignature,
    );
    activeDisclosureState = resetDisclosures;
    setDisclosureState(resetDisclosures);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persists immutable thread disclosure snapshot for cross-thread switch restoration
  useLayoutEffect(() => {
    rememberThreadDisclosureSnapshot(listIdentityKey, activeDisclosureState, {
      maxOverrides: MAX_INACTIVE_THREAD_DISCLOSURE_OVERRIDES,
    });
  }, [activeDisclosureState, listIdentityKey]);
  const citationThreadRef = parseScopedThreadKey(routeThreadKey);
  const openPullRequest = useOpenPrLink(citationThreadRef ?? undefined);
  const [minimapStripMap] = useState(() => new Map<string, HTMLSpanElement>());
  const viewportRef = useRef<TimelineViewport | null>(null);
  const navigateTimeline = () => viewportRef.current?.navigate({ releasesFollow: true });

  const preserveDisclosurePosition = (
    anchorKey: string,
    pauseLiveFollow = false,
    collapsing = false,
  ) => {
    const list = listRef.current;
    if (!list || (!pauseLiveFollow && isWorking && liveFollowEnabled)) return;
    if (
      collapsing &&
      anchorMessageId === null &&
      resolveTimelineIsAtEnd(list.getState()) === true
    ) {
      return;
    }
    if (pauseLiveFollow) {
      navigateTimeline();
    }
    list.cancelScroll();
    const anchored = list.anchorVisibleContent({ key: anchorKey });
    if (anchored === undefined) {
      list.anchorVisibleContent();
    }
  };

  // Superseded attempt groups reveal later rows rather than growing their own row.
  const onToggleAttemptGroup: TimelineRowSharedState["onToggleAttemptGroup"] = useStableCallback(
    (attemptId: RunAttemptId, options?: TimelineDisclosureToggleOptions) => {
      const nodeId = attemptGroupDisclosureId(attemptId);
      const collapsing = isTimelineDisclosureOpen(activeDisclosureState, nodeId, false);
      if (options?.preservePosition !== false) {
        preserveDisclosurePosition(nodeId, true, collapsing);
      }
      setDisclosureState((current) =>
        toggleTimelineDisclosure(current, nodeId, isTimelineDisclosureOpen(current, nodeId, false)),
      );
    },
  );

  const screenReaderAnnouncements = useClientSettings(
    (settings) => settings.screenReaderAnnouncements,
  );
  const rowsProjectorKey = `${listIdentityKey}\0${workspaceRoot ?? ""}`;
  const rowsProjector = useTimelineRowsProjector();
  const toolCallVisibility = "showAll" as const;
  const revealedMessageId = citationRequest?.citation.messageId ?? null;
  const [citationExpandedFor, setCitationExpandedFor] = useState<string | null>(null);
  if (!citationRequest && citationExpandedFor !== null) setCitationExpandedFor(null);
  const citedEntry =
    citationRequest &&
    citationExpandedFor !== citationRequest.key &&
    citationHistory._tag !== "failed"
      ? timelineEntries.find(
          (entry) =>
            (entry.kind === "message" &&
              entry.message.role === "assistant" &&
              entry.message.id === citationRequest.citation.messageId) ||
            ((entry.kind === "sent-message" || entry.kind === "proposed-plan") &&
              entry.id === citationRequest.citation.messageId),
        )
      : undefined;
  if (citationRequest && citedEntry) {
    setCitationExpandedFor(citationRequest.key);
    const citedAttempt = citedEntry.attempt;
    if (citedAttempt?.status === "superseded") {
      setDisclosureState((current) =>
        expandTimelineDisclosuresForLocate(current, [attemptGroupDisclosureId(citedAttempt.id)]),
      );
    }
  }

  const activeFindAttemptId = activeFindMatch
    ? timelineEntries.find((entry) => entry.id === activeFindMatch.entryId)?.attempt?.id
    : undefined;
  const activeLocateAttemptId = locateRequest
    ? timelineEntries.find((entry) => entry.id === locateRequest.entryId)?.attempt?.id
    : undefined;
  useExpandOnce(activeFindAttemptId, (attemptId) => {
    setDisclosureState((current) =>
      expandTimelineDisclosuresForLocate(current, [attemptGroupDisclosureId(attemptId)]),
    );
  });
  useExpandOnce(activeLocateAttemptId, (attemptId) => {
    setDisclosureState((current) =>
      expandTimelineDisclosuresForLocate(current, [attemptGroupDisclosureId(attemptId)]),
    );
  });
  const immediateFoldNodeIds: string[] = [];
  for (const attemptId of [activeFindAttemptId, activeLocateAttemptId]) {
    if (attemptId) immediateFoldNodeIds.push(attemptGroupDisclosureId(attemptId));
  }
  const effectiveDisclosureState =
    immediateFoldNodeIds.length > 0
      ? expandTimelineDisclosuresForLocate(activeDisclosureState, immediateFoldNodeIds)
      : activeDisclosureState;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes only changed per-node disclosure snapshots after commit
  useLayoutEffect(() => {
    disclosureRuntime.update(() => effectiveDisclosureState);
    disclosureRuntime.publish();
  }, [disclosureRuntime, effectiveDisclosureState]);

  const isVisiblePendingApproval = (approval: PendingApproval) =>
    !heldApprovalRequestIds?.has(approval.requestId);
  const pendingApprovalRequestIds = new Set(
    pendingApprovals.filter(isVisiblePendingApproval).map((approval) => approval.requestId),
  );
  const readAloudSettings = useClientSettings((settings) => settings.readAloud);
  const rawRows = rowsProjector.projectRows(rowsProjectorKey, {
    timelineEntries,
    pendingApprovalRequestIds,
    subagentRequests,
    latestRun,
    runningRunId,
    disclosureState: effectiveDisclosureState,
    isWorking,
    runlessWorkActive,
    activeTurnStartedAt,
    turnDiffSummaries,
    supportsConversationRollback,
    threadStartCheckpointAvailable,
    historyGaps: historyControls?.gaps?.length ? historyControls.gaps : undefined,
    availableRevertTurnCounts,
    worktreeSetup,
    toolCallVisibility,
    detailPolicy,
    revealedMessageId,
    sessionRequests,
    sessionProviderThreadId,
  });
  const rows = useStableRows(rawRows, listIdentityKey);
  // A long turn can page its user message out; that thread opens at the end like any other.
  const anchorLastUserMessage =
    openAtLastUserMessage &&
    rememberedPosition?.atEnd !== false &&
    lastUserMessageRowIndex(rows) >= 0;
  const opensAwayFromEnd = rememberedPosition?.atEnd === false || anchorLastUserMessage;
  // A shrinking bottom inset is a layout settle: it can reveal an earlier row whose measured
  // height the animated follow only chases, so the end follows instantly until new rows land.
  const [insetShrink, setInsetShrink] = useState({
    inset: contentInsetEndAdjustment,
    rows: null as ReadonlyArray<MessagesTimelineRow> | null,
  });
  if (insetShrink.inset !== contentInsetEndAdjustment) {
    setInsetShrink({
      inset: contentInsetEndAdjustment,
      rows: contentInsetEndAdjustment < insetShrink.inset ? rows : insetShrink.rows,
    });
  }
  const insetSettling = insetShrink.rows === rows;
  if (
    detailPolicy.requestCards &&
    detailPolicy.processMode === "grouped" &&
    effectiveDisclosureState.overrides.size > 0
  ) {
    const parents = requestGroupsForExpandedHops(rows, effectiveDisclosureState);
    if (parents.length > 0) {
      setDisclosureState((current) => expandTimelineDisclosuresForLocate(current, parents));
    }
  }
  const needsTimelineRowTargets =
    findActive ||
    citationRequest !== null ||
    locateRequest !== null ||
    readAloudSettings.provider !== "off";
  const timelineRowTargetIndex = needsTimelineRowTargets ? indexTimelineRowTargets(rows) : null;
  const resolveTimelineRowTarget = (entryId: string) =>
    timelineRowTargetIndex?.byEntryId.get(entryId) ??
    timelineRowTargetIndex?.byEntrySuffix.get(entryId);
  const activeFindWorkGroupId =
    findActive && activeFindMatch
      ? resolveTimelineRowTarget(activeFindMatch.entryId)?.expandBlockId
      : undefined;
  useExpandOnce(activeFindWorkGroupId, (groupId) => {
    if (groupId.startsWith("work-group:")) {
      setDisclosureState((current) =>
        expandTimelineDisclosuresForLocate(current, [workGroupDisclosureId(groupId)]),
      );
    }
  });
  const applyTimelineRowTargetReveal = (target: TimelineRowTarget | undefined) => {
    const nodeIds = resolveTargetDisclosureNodeIds(target, rows);
    if (nodeIds.length === 0) return;
    setDisclosureState((current) => expandTimelineDisclosuresForLocate(current, nodeIds));
  };
  const activeFindRevealKey =
    findActive && activeFindMatch
      ? `${listIdentityKey}:${findNavigationId}:${activeFindMatch.entryId}`
      : null;
  const [revealedFindTargetKey, setRevealedFindTargetKey] = useState<string | null>(null);
  if (!activeFindRevealKey && revealedFindTargetKey !== null) {
    setRevealedFindTargetKey(null);
  }
  const activeFindTarget =
    activeFindRevealKey && activeFindMatch && revealedFindTargetKey !== activeFindRevealKey
      ? resolveTimelineRowTarget(activeFindMatch.entryId)
      : undefined;
  if (activeFindRevealKey && activeFindTarget) {
    setRevealedFindTargetKey(activeFindRevealKey);
    applyTimelineRowTargetReveal(activeFindTarget);
  }
  const revealTimelineRowTarget = useStableCallback(applyTimelineRowTargetReveal);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Lends the read-aloud player a way back to a reply that virtualization unmounted.
  useEffect(
    () =>
      setReadAloudRevealer((id) => {
        const messageId = id.startsWith(`${routeThreadKey}:`)
          ? id.slice(routeThreadKey.length + 1)
          : null;
        if (messageId === null) return false;
        const target = timelineRowTargetIndex?.byMessageId.get(MessageId.make(messageId));
        if (!target) return false;
        revealTimelineRowTarget(target);
        const index = rows.findIndex((row) => row.id === target.rowId);
        if (index === -1) return false;
        requestAnimationFrame(() => {
          void listRef.current?.scrollToIndex({
            index,
            animated: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
            viewOffset: TIMELINE_MINIMAP_TARGET_OFFSET,
          });
        });
        return true;
      }),
    [rows, routeThreadKey, listRef, timelineRowTargetIndex, revealTimelineRowTarget],
  );
  const messageForTimelineTarget = (target: TimelineRowTarget | undefined) => {
    if (!target) return undefined;
    const row = rows.find((candidate) => candidate.id === target.rowId);
    if (row?.kind === "message") return row.message;
    if (
      row?.kind === "work" ||
      row?.kind === "work-live" ||
      row?.kind === "work-toggle" ||
      row?.kind === "thinking"
    ) {
      const item = row.flatBlockItems?.find(
        (candidate) => candidate.kind === "commentary" && candidate.message.id === target.messageId,
      );
      if (item?.kind === "commentary") return item.message;
    }
    if (row?.kind === "work-toggle") {
      return row.foldedCommentaries?.find((candidate) => candidate.message.id === target.messageId)
        ?.message;
    }
    if (row?.kind === "request-hop") return row.reply?.message;
    if (row?.kind === "request-turn-group") {
      const commentary = row.items?.find(
        (item) => item.kind === "commentary" && item.reply.message.id === target.messageId,
      );
      if (commentary?.kind === "commentary") return commentary.reply.message;
      return row.hops.find((hop) => hop.reply?.message.id === target.messageId)?.reply?.message;
    }
    return undefined;
  };
  // Read aloud reads only finished replies, as the reply's own button does.
  const readableText = (messageId: string) => {
    const target = timelineRowTargetIndex?.byMessageId.get(MessageId.make(messageId));
    const message = messageForTimelineTarget(target);
    return message?.role === "assistant" && !message.streaming && message.text.trim()
      ? message.text
      : null;
  };
  const readFromHere =
    readAloudSettings.provider === "off"
      ? undefined
      : {
          canRead: (messageId: string) => readableText(messageId) !== null,
          read: (messageId: string, node: Node, offset: number) => {
            const markdown = readableText(messageId);
            if (markdown === null) return;
            const id = `${routeThreadKey}:${messageId}`;
            const from = readAloudSourceAt(id, markdown, node, offset);
            void (
              from === null
                ? readAloudController.start(id, markdown, readAloudSettings)
                : readAloudController.start(id, markdown, readAloudSettings, from, true)
            ).then(() => toastReadAloudError(id, gt`Could not read aloud`));
          },
        };
  const matchedApprovalRequestIds = new Set<string>();
  for (const row of pendingApprovalRequestIds.size > 0 ? rows : []) {
    const entries =
      row.kind === "work" || row.kind === "work-live"
        ? row.groupedEntries
        : row.kind === "work-toggle" || row.kind === "thinking"
          ? (row.groupedEntries ?? [])
          : [];
    for (const entry of entries) {
      const item = entry.projectedItem?.item;
      if (item?.type === "approval_request") matchedApprovalRequestIds.add(item.requestId);
    }
  }
  const unmatchedPendingApprovals = pendingApprovals.filter(
    (approval) =>
      isVisiblePendingApproval(approval) && !matchedApprovalRequestIds.has(approval.requestId),
  );
  // Run status/timestamps change per stream event; keep them out of shared row context.
  const runs = useStableHandoffRuns(runsProp);
  const minimapItems = deriveTimelineMinimapItems(rows);
  const minimapRowIndices = minimapItems.map((item) => item.rowIndex);
  const restoreRowIndex = restoringThreadPosition
    ? (resolveTimelineOpeningTarget(rows, rememberedPosition, anchorLastUserMessage)?.index ?? -1)
    : -1;
  const restoringAlwaysRender =
    restoringThreadPosition && restoreRowIndex >= 0 ? { indices: [restoreRowIndex] } : undefined;
  const empty =
    rows.length === 0 &&
    unmatchedPendingApprovals.length === 0 &&
    !isWorking &&
    parentThreadLink === null &&
    historyControls === undefined &&
    footer === null;
  const [listOpening, setListOpening] = useState<TimelineListOpening>(() =>
    nextListOpening({ mounted: false }, !empty, listIdentityKey),
  );
  // A fresh LegendList hides its rows until it measures them. Keep the measured
  // viewport across a cold switch, with no rows from the previous thread.
  const loading = empty && syncing && hideEmptyPlaceholder;
  const showsEmptyState = empty && !(loading && listOpening.mounted);
  const nextOpening = nextListOpening(listOpening, !showsEmptyState, listIdentityKey);
  if (nextOpening !== listOpening) setListOpening(nextOpening);
  const listOpenedOn = nextOpening.mounted ? nextOpening.identity : null;
  // The list can attach twice on a cold open; a restore holding the first viewport would
  // release follow where nothing listens.
  const [attachedViewport, setAttachedViewport] = useState<TimelineViewport | null>(null);
  const restoreReady = restoringThreadPosition && rows.length > 0;
  const reportLeftEnd = useStableCallback(() => onIsAtEndChange(false));
  const [heldOpeningTarget, setHeldOpeningTarget] = useState<{
    readonly identity: string;
    readonly target: TimelineScrollRowTarget;
  } | null>(null);
  // Another thread, a sent message or a citation jump owns the position from then on.
  if (
    heldOpeningTarget &&
    (heldOpeningTarget.identity !== listIdentityKey ||
      anchorMessageId !== null ||
      citationRequest !== null)
  ) {
    setHeldOpeningTarget(null);
  }
  // Z: syncs LegendList's scroll position with which thread it shows. The list
  // is not keyed per thread and reports no "new data" event, and the restore
  // must land before paint, after LegendList's own layout effects applied the
  // new data. A citation request that arrives mid-restore takes over.
  const { findOpenAtOpening } = identityChanged ? { findOpenAtOpening: findOpen } : listState;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores LegendList's scroll position for the shown thread before paint, after the list's own layout
  useLayoutEffect(() => {
    const list = listRef.current;
    const viewport = attachedViewport;
    if (!restoreReady || !list || !viewport) return;
    return startTimelinePositionRestore({
      list,
      viewport,
      listIdentityKey,
      listOpenedOn,
      rememberedPosition,
      anchorLastUserMessage,
      citationPending: citationRequest !== null,
      releaseForFind: findOpenAtOpening,
      onLeftEnd: reportLeftEnd,
      onAnchored: (target) => setHeldOpeningTarget({ identity: listIdentityKey, target }),
      onAligned: () => setAlignedThreadKey(listIdentityKey),
      onPositioned: setPositionedThreadKey,
    });
  }, [
    anchorLastUserMessage,
    attachedViewport,
    citationRequest,
    findOpenAtOpening,
    listIdentityKey,
    listOpenedOn,
    listRef,
    rememberedPosition,
    reportLeftEnd,
    restoreReady,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the opening user message in place as LegendList's rows resize after the restore
  useLayoutEffect(() => {
    const list = listRef.current;
    const viewport = attachedViewport;
    if (!heldOpeningTarget || heldOpeningTarget.identity !== listIdentityKey || !list || !viewport)
      return;
    return holdTimelineRowTarget({
      list,
      viewport,
      target: heldOpeningTarget.target,
      onDone: () => setHeldOpeningTarget(null),
    });
  }, [attachedViewport, heldOpeningTarget, listIdentityKey, listRef]);

  const [timelineViewportElement, setTimelineViewportElement] = useState<HTMLDivElement | null>(
    null,
  );
  const {
    target: readyCitationRequest,
    positioning: citationPositioning,
    onListLoad: onCitationListLoad,
    alwaysRender: citationAlwaysRender,
  } = useAssistantCitationTarget({
    request: citationRequest,
    phase: citationRequest
      ? resolveCitationPhase({
          history: citationHistory,
          messageId: citationRequest.citation.messageId,
          entries: timelineEntries,
          rows,
        })
      : null,
    viewport: timelineViewportElement,
    onManualNavigation: navigateTimeline,
  });
  const [findListReady, setFindListReady] = useState(false);
  const handleListLoad = () => {
    onCitationListLoad();
    setFindListReady(true);
  };
  const [minimapHasPersistentGutter, setMinimapHasPersistentGutter] = useState(false);
  // Every full-screen viewer reports false when it unmounts, so a row that leaves the list
  // while full screen releases its pin too.
  const onAppFullscreenChange = useStableCallback((rowId: string, fullscreen: boolean) => {
    setFullscreenAppRowId((current) => (fullscreen ? rowId : current === rowId ? null : current));
  });
  const selectedRowIds = useSelectedTimelineRowIds(timelineViewportElement);
  const alwaysRenderIndices = [
    ...(restoringAlwaysRender?.indices ?? []),
    ...timelineRowSpanIndices(rows, selectedRowIds),
  ];
  // Screen readers can only reach headings in the DOM. Keeping the first and
  // last messages mounted lets heading navigation wrap to either end, including
  // replies nested inside request cards.
  const { firstRowId: firstMessageRowId, lastRowId: lastMessageRowId } =
    timelineMessageRowBounds(rows);
  const alwaysRenderKeys = [
    ...(firstMessageRowId ? [firstMessageRowId] : []),
    ...(lastMessageRowId && lastMessageRowId !== firstMessageRowId ? [lastMessageRowId] : []),
    ...(citationAlwaysRender?.keys ?? []),
    ...(fullscreenAppRowId === null ? [] : [fullscreenAppRowId]),
    ...new Set(
      [...playingAudioRows].filter(([audio]) => audio.isConnected).map(([, rowId]) => rowId),
    ),
  ];
  const alwaysRender =
    alwaysRenderIndices.length === 0 && alwaysRenderKeys.length === 0
      ? undefined
      : {
          ...(alwaysRenderIndices.length === 0 ? {} : { indices: alwaysRenderIndices }),
          ...(alwaysRenderKeys.length === 0 ? {} : { keys: alwaysRenderKeys }),
        };
  const [minimapHitStrip, setMinimapHitStrip] = useState({ left: 0, width: 0 });
  const minimapRef = useRef<ComponentRef<typeof TimelineMinimap>>(null);
  const handleAnchorReady = (info: { anchorIndex: number | undefined }) => {
    if (anchorMessageId !== null && info.anchorIndex !== undefined) {
      onAnchorReady(anchorMessageId, info.anchorIndex);
    }
  };
  const handleAnchorSizeChanged = (size: number) => {
    if (anchorMessageId !== null) {
      onAnchorSizeChanged(anchorMessageId, size);
    }
  };
  const anchoredEndSpaceConfig = resolveChatListAnchoredEndSpace(
    rows,
    anchorMessageId,
    (row) => (row.kind === "message" && row.message.role === "user" ? row.message.id : null),
    { anchorOffset: CHAT_TIMELINE_ANCHOR_OFFSET },
  );
  const anchoredEndSpace = anchoredEndSpaceConfig
    ? {
        ...anchoredEndSpaceConfig,
        onReady: handleAnchorReady,
        onSizeChanged: handleAnchorSizeChanged,
      }
    : undefined;
  const [rowTopology, setRowTopology] = useState(() => ({
    identity: listIdentityKey,
    rows,
    nonAppendChanged: false,
  }));
  let mvcpDataEnabled = rowTopology.nonAppendChanged;
  if (rowTopology.identity !== listIdentityKey) {
    mvcpDataEnabled = false;
    setRowTopology({ identity: listIdentityKey, rows, nonAppendChanged: false });
  } else if (rowTopology.rows !== rows) {
    const nextNonAppendChanged = hasNonAppendRowKeyChange(rowTopology.rows, rows);
    mvcpDataEnabled = nextNonAppendChanged;
    if (
      nextNonAppendChanged ||
      rowTopology.nonAppendChanged ||
      rowTopology.rows.length !== rows.length
    ) {
      setRowTopology({
        identity: listIdentityKey,
        rows,
        nonAppendChanged: nextNonAppendChanged,
      });
    }
  }
  // Only enable MVCP data-change anchoring when rows are prepended, inserted, removed,
  // or reordered. In-place streaming updates and tail appends keep `size: true` MVCP
  // without engaging LegendList's 300ms `mvcpAnchorLock` frame deferral during disclosure
  // transitions.
  const maintainVisibleContentPosition = {
    data: mvcpDataEnabled,
    size: true,
  };

  const refreshMinimap = useStableCallback(() => {
    const state = listRef.current?.getState?.();
    if (restoringThreadPosition || state?.data !== rows) return;
    if (!state || minimapItems.length === 0) {
      return;
    }

    const firstBufferedIndex = state.startBuffered;
    const firstBufferedRow: HTMLElement | undefined =
      firstBufferedIndex == null ? undefined : state.elementAtIndex(firstBufferedIndex);
    const firstBufferedTop =
      firstBufferedIndex == null ? undefined : state.positionAtIndex(firstBufferedIndex);
    const viewport = listRef.current?.getScrollableNode() ?? undefined;
    // Cached row positions exclude the header and pending scroll adjustments.
    const scroll =
      firstBufferedRow && viewport && firstBufferedTop !== undefined
        ? firstBufferedTop +
          viewport.getBoundingClientRect().top -
          firstBufferedRow.getBoundingClientRect().top
        : state.scroll;
    const visibleRange = resolveTimelineMinimapVisibleRange({ ...state, scroll });
    // Long threads share a strip between items; it is in view if any of them is.
    const stripsInView = new Map<HTMLSpanElement, boolean>();
    for (const [index, item] of minimapItems.entries()) {
      const strip = minimapStripMap.get(item.id);
      if (!strip) continue;
      const inView = isTimelineMinimapTurnVisible(
        item.rowIndex,
        minimapItems[index + 1]?.rowIndex,
        visibleRange.start,
        visibleRange.end,
      );
      stripsInView.set(strip, inView || stripsInView.get(strip) === true);
    }
    for (const [strip, inView] of stripsInView) {
      const next = inView ? "true" : "false";
      // Avoid dirtying style state on every scroll tick for unchanged strips.
      if (strip.dataset.inView !== next) {
        strip.dataset.inView = next;
      }
    }
    // Ignore rows ending within the offset minimap navigation leaves above its target, or
    // Next turn keeps retargeting the same row. 1px absorbs device-pixel scroll rounding.
    const currentInset = TIMELINE_MINIMAP_TARGET_OFFSET + 1;
    const currentRange = resolveTimelineMinimapVisibleRange({
      ...state,
      scroll: scroll + currentInset,
      scrollLength: state.scrollLength - currentInset,
    });
    const nextCurrentIndex = resolveTimelineMinimapCurrentIndex({
      visibleStart: currentRange.start,
      visibleEnd: currentRange.end,
      rowIndices: minimapRowIndices,
    });
    minimapRef.current?.setCurrentIndex(nextCurrentIndex);
    // The exact bottom, not the follow re-arm zone: Next can still scroll inside that zone.
    minimapRef.current?.setAtEnd(
      viewport !== undefined &&
        viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 1,
    );
  });

  const minimapRefreshFrameRef = useRef<number | null>(null);
  const scheduleMinimapRefresh = useStableCallback(() => {
    if (minimapRefreshFrameRef.current !== null) return;
    // LegendList recycles row containers before React commits their positions.
    minimapRefreshFrameRef.current = requestAnimationFrame(() => {
      minimapRefreshFrameRef.current = null;
      refreshMinimap();
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the minimap skips refreshes until the restore commits, and the restore can land without a scroll event
  useLayoutEffect(() => {
    if (!restoringThreadPosition) scheduleMinimapRefresh();
  }, [restoringThreadPosition, scheduleMinimapRefresh]);

  // The measurement the last remember wrote, so a follow release can rewrite
  // it without reading render state from a listener.
  const lastRememberedRef = useRef<{
    readonly data: unknown;
    readonly threadKey: string;
    readonly position: Parameters<typeof rememberTimelinePosition>[1];
  } | null>(null);
  const rememberPosition = (followingEnd: boolean) => {
    const state = listRef.current?.getState?.();
    if (restoringThreadPosition || state?.data !== rows) return;
    const isAtEnd = resolveTimelineIsAtEnd(state);
    const position = state.data.length ? resolveWorkGroupScrollAnchor(state) : undefined;
    if (position && isAtEnd !== undefined) {
      const index = state.indexByKey(position.rowId);
      const row = index === undefined ? undefined : state.elementAtIndex(index);
      const element = listRef.current?.getScrollableNode();
      if (row && element) {
        const measured = {
          ...position,
          offsetWithinRow: element.getBoundingClientRect().top - row.getBoundingClientRect().top,
          scrollOffset: element.scrollTop,
          atEnd: isAtEnd,
        };
        lastRememberedRef.current = { data: rows, threadKey: listIdentityKey, position: measured };
        rememberTimelinePosition(listIdentityKey, measured, followingEnd);
      }
    }
    return isAtEnd;
  };
  // A follow release without a scroll after it would leave the position
  // remembered as following.
  const rememberReleasedPosition = () => {
    const last = lastRememberedRef.current;
    if (last && listRef.current?.getState().data === last.data) {
      rememberTimelinePosition(last.threadKey, last.position, false);
    }
  };

  const resolvedGapSeamsByRow = historyGapSeamsByRow(
    historyControls?.gaps,
    rows,
    timelineRowHistoryEndOrdinal,
  );
  const gapSeamsByRow = resolvedGapSeamsByRow.size === 0 ? EMPTY_GAP_SEAMS : resolvedGapSeamsByRow;
  const historyAutoLoadSuppressed =
    restoringThreadPosition ||
    settlingListIdentity !== null ||
    findActive ||
    citationPositioning ||
    anchoredEndSpace !== undefined;
  const historyAutoLoadRef = useRef<ThreadHistoryAutoLoadState>(
    INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE,
  );
  const autoLoadThreadKeyRef = useRef(listIdentityKey);
  const autoLoadSettleFrameRef = useRef<number | null>(null);
  const headerSizeRef = useRef(0);
  const handleListMetricsChange = useStableCallback((metrics: { readonly headerSize: number }) => {
    headerSizeRef.current = Number.isFinite(metrics.headerSize) ? metrics.headerSize : 0;
    scheduleMinimapRefresh();
  });
  const cancelAutoLoadSettleFrame = () => {
    if (autoLoadSettleFrameRef.current !== null) {
      cancelAnimationFrame(autoLoadSettleFrameRef.current);
      autoLoadSettleFrameRef.current = null;
    }
  };
  const dispatchHistoryAutoLoad = (type: "scroll" | "intent-up" | "sync" | "layout-settled") => {
    if (historyControls === undefined && historyAutoLoadRef.current.phase === "idle") return;
    const listState = listRef.current?.getState?.();
    const scrollNode = listRef.current?.getScrollableNode();
    if (!listState || !scrollNode || listState.data !== rows) return;
    const viewport: ThreadHistoryAutoLoadViewport = {
      scrollOffset: scrollNode.scrollTop,
      viewportSize: scrollNode.clientHeight,
      contentSize: scrollNode.scrollHeight,
      timestampMs: performance.now(),
      suppressed: historyAutoLoadSuppressed,
    };
    const gaps: ThreadHistoryAutoLoadGap[] = [];
    if (gapSeamsByRow.size > 0 && historyControls?.onLoadGap) {
      const headerSize = headerSizeRef.current;
      for (const [rowId, seams] of gapSeamsByRow) {
        const rowPosition = rowId === null ? undefined : listState.positionByKey(rowId);
        const offset =
          rowId === null
            ? scrollNode.scrollHeight
            : rowPosition !== undefined && Number.isFinite(rowPosition)
              ? headerSize + rowPosition
              : Number.NaN;
        for (const seamItemId of seams) {
          gaps.push({ seamItemId, offset });
        }
      }
    }
    const firstRow = rows[0];
    const leadingItemId =
      firstRow === undefined
        ? null
        : firstRow.kind === "work" || firstRow.kind === "work-live"
          ? (firstRow.groupedEntries[0]?.id ?? firstRow.id)
          : firstRow.id;
    const boundary: ThreadHistoryAutoLoadBoundary = {
      hasMoreHistory: historyControls?.hasMoreHistory ?? false,
      loading: historyControls?.loading ?? false,
      error: historyControls?.error ?? null,
      leadingItemId,
      gaps,
    };
    const next = transitionThreadHistoryAutoLoad(historyAutoLoadRef.current, {
      type,
      viewport,
      boundary,
    });
    historyAutoLoadRef.current = next.state;
    if (next.effect?.type === "load" && historyControls) {
      if (next.effect.target.kind === "top") {
        historyControls.onLoadEarlier();
      } else {
        void historyControls.onLoadGap?.(next.effect.target.seamItemId);
      }
    }
  };
  const dispatchHistoryAutoLoadStable = useStableCallback(dispatchHistoryAutoLoad);

  const handleScroll = () => {
    if (restoringThreadPosition || listRef.current?.getState?.().data !== rows) return;
    const isAtEnd = rememberPosition(liveFollowEnabled && !anchoredEndSpace);
    if (isAtEnd !== undefined && !citationPositioning) {
      onIsAtEndChange(isAtEnd);
    }
    scheduleMinimapRefresh();
    if (historyControls !== undefined || historyAutoLoadRef.current.phase !== "idle") {
      dispatchHistoryAutoLoad("scroll");
    }
  };
  const handleScrollStable = useStableCallback(handleScroll);
  const historyHasMore = historyControls?.hasMoreHistory ?? false;
  const historyLoading = historyControls?.loading ?? false;
  const historyError = historyControls?.error ?? null;
  const firstHistoryRow = rows[0];
  const historyLeadingItemId =
    firstHistoryRow === undefined
      ? null
      : firstHistoryRow.kind === "work" || firstHistoryRow.kind === "work-live"
        ? (firstHistoryRow.groupedEntries[0]?.id ?? firstHistoryRow.id)
        : firstHistoryRow.id;
  const historyGapsSignature =
    historyControls?.gaps?.map((gap) => `${gap.seamItemId}:${gap.ordinal}`).join(",") ?? "";
  const syncHistoryAutoLoadStable = useStableCallback(
    (snapshot: {
      readonly threadKey: string;
      readonly hasMoreHistory: boolean;
      readonly loading: boolean;
      readonly error: string | null;
      readonly leadingItemId: string | null;
      readonly gapsSignature: string;
      readonly suppressed: boolean;
    }) => {
      if (autoLoadThreadKeyRef.current !== snapshot.threadKey) {
        autoLoadThreadKeyRef.current = snapshot.threadKey;
        cancelAutoLoadSettleFrame();
        historyAutoLoadRef.current = transitionThreadHistoryAutoLoad(historyAutoLoadRef.current, {
          type: "reset",
        }).state;
      }
      dispatchHistoryAutoLoad("sync");
      if (historyAutoLoadRef.current.phase !== "settling") {
        cancelAutoLoadSettleFrame();
        return undefined;
      }
      cancelAutoLoadSettleFrame();
      autoLoadSettleFrameRef.current = requestAnimationFrame(() => {
        autoLoadSettleFrameRef.current = null;
        if (historyAutoLoadRef.current.phase === "settling") {
          dispatchHistoryAutoLoadStable("layout-settled");
        }
      });
      return () => cancelAutoLoadSettleFrame();
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs the imperative scroll history auto-loader with thread switches, load completion, and layout settle
  useEffect(
    () =>
      syncHistoryAutoLoadStable({
        threadKey: listIdentityKey,
        hasMoreHistory: historyHasMore,
        loading: historyLoading,
        error: historyError,
        leadingItemId: historyLeadingItemId,
        gapsSignature: historyGapsSignature,
        suppressed: historyAutoLoadSuppressed,
      }),
    [
      historyAutoLoadSuppressed,
      historyError,
      historyGapsSignature,
      historyHasMore,
      historyLeadingItemId,
      historyLoading,
      listIdentityKey,
      syncHistoryAutoLoadStable,
    ],
  );
  const citationPositioningIdentityRef = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- citation positioning suppresses onIsAtEndChange during scroll, and settling emits no further scroll event
  useLayoutEffect(() => {
    if (citationPositioning) {
      citationPositioningIdentityRef.current = listIdentityKey;
      return;
    }
    const settledSameThread = citationPositioningIdentityRef.current === listIdentityKey;
    citationPositioningIdentityRef.current = null;
    if (settledSameThread) handleScrollStable();
  }, [citationPositioning, handleScrollStable, listIdentityKey]);

  const measureTimelineGutter = (viewportElement: HTMLElement) => {
    const lane = viewportElement.querySelector<HTMLElement>("[data-timeline-root]");
    // ChatCanvas can shift the lane off center, so measure the gutter the minimap sits in.
    const sideGutter = lane
      ? lane.getBoundingClientRect().left - viewportElement.getBoundingClientRect().left
      : 0;
    const nextHasPersistentGutter = resolveTimelineMinimapHasPersistentGutter(sideGutter);
    setMinimapHasPersistentGutter((current) =>
      current === nextHasPersistentGutter ? current : nextHasPersistentGutter,
    );
    const nextHitStrip = resolveTimelineMinimapHitStrip(sideGutter);
    setMinimapHitStrip((current) =>
      current.left === nextHitStrip.left && current.width === nextHitStrip.width
        ? current
        : nextHitStrip,
    );
  };
  // Rows added, removed or rewrapped (chat width) change the content size,
  // which moves the scroll position, the overflow, and the content lane width.
  const handleContentSizeChanged = useStableCallback((laidOutData: unknown) => {
    // The first laid-out content of a newly shown thread ends its settling; a
    // frame the previous thread scheduled laid out the previous thread's rows.
    if (laidOutData === rows) {
      setSettlingListIdentity((current) => (current === listIdentityKey ? null : current));
      if (historyAutoLoadRef.current.phase === "settling") {
        cancelAutoLoadSettleFrame();
        dispatchHistoryAutoLoad("layout-settled");
      }
    }
    handleScroll();
  });
  const maintainScrollAtEnd =
    citationPositioning ||
    (restoringThreadPosition && opensAwayFromEnd) ||
    anchoredEndSpace ||
    !liveFollowEnabled ||
    fullscreenAppRowId !== null
      ? false
      : isWorking &&
          !syncing &&
          !prefersReducedMotion &&
          settlingListIdentity === null &&
          !insetSettling
        ? TIMELINE_MAINTAIN_SCROLL_AT_END_SMOOTH
        : TIMELINE_MAINTAIN_SCROLL_AT_END;
  // Legend animates every end pin of an animated list and queues resize pins behind a running
  // smooth scroll, so narrowing the timeline or shrinking its height pushes the live end away.
  // The scroll observer fires before Legend's item ResizeObserver, so also pin after rewrapped
  // rows finish measuring in the same frame before paint.
  const listViewportSizeRef = useRef<{ readonly width: number; readonly height: number } | null>(
    null,
  );
  const laneWidthRef = useRef<number | null>(null);
  const layoutResizedRef = useRef(false);
  const layoutResizeResetFrameRef = useRef<number | null>(null);
  const pendingResizePinRef = useRef(false);
  const markLayoutResized = () => {
    layoutResizedRef.current = true;
    if (layoutResizeResetFrameRef.current !== null) {
      cancelAnimationFrame(layoutResizeResetFrameRef.current);
    }
    layoutResizeResetFrameRef.current = requestAnimationFrame(() => {
      layoutResizeResetFrameRef.current = null;
      layoutResizedRef.current = false;
    });
  };
  const pinEndOnResize = useStableCallback((previousHeight?: number) => {
    if (
      maintainScrollAtEnd === false ||
      (!insetSettling && maintainScrollAtEnd !== TIMELINE_MAINTAIN_SCROLL_AT_END_SMOOTH)
    )
      return;
    const list = listRef.current;
    if (!list) return;
    const state = list.getState();
    // Scroll requests clear isFollowingEnd while settling, so also honor the pre-resize end band.
    if (
      !state.isFollowingEnd &&
      !resolveTimelineIsAtEnd({ ...state, scrollLength: previousHeight ?? state.scrollLength })
    ) {
      return;
    }
    if (pendingResizePinRef.current) return;
    pendingResizePinRef.current = true;
    queueMicrotask(() => {
      pendingResizePinRef.current = false;
      if (listRef.current !== list) return;
      flushSync(() => void list.scrollToEnd({ animated: false }));
    });
  });
  const pinEndOnViewportResize = useStableCallback(
    (event: { nativeEvent: { layout: { width: number; height: number } } }) => {
      const { width, height } = event.nativeEvent.layout;
      const previous = listViewportSizeRef.current;
      listViewportSizeRef.current = { width, height };
      if (previous === null || (previous.width === width && previous.height === height)) return;
      markLayoutResized();
      pinEndOnResize(previous.height);
    },
  );
  const handleItemSizeChanged = useStableCallback(() => {
    scheduleMinimapRefresh();
    // An already queued smooth pin can outlive a shrinking footer. Pin again with
    // the revealed row's actual height before that animation takes another step.
    if (layoutResizedRef.current || insetSettling) pinEndOnResize();
  });
  // The content lane only moves or changes width with the viewport, the chat
  // width setting or the canvas insets (which resize its row frame), never with
  // streamed content; measuring per content frame would force a layout on every chunk.
  const measuredLaneWidthRef = useRef<string | null>(null);
  const observeLaneWidth = (lane: HTMLDivElement | null) => {
    const frame = lane?.parentElement;
    if (!lane || !frame) return;
    return observeResize([frame, lane], () => {
      const laneWidth = lane.clientWidth;
      if (laneWidth > 0) {
        const previousLaneWidth = laneWidthRef.current;
        laneWidthRef.current = laneWidth;
        if (previousLaneWidth !== null && previousLaneWidth !== laneWidth) {
          markLayoutResized();
        }
      }
      const widths = `${frame.clientWidth}:${laneWidth}`;
      if (widths === measuredLaneWidthRef.current) return;
      measuredLaneWidthRef.current = widths;
      const viewportElement = lane.closest<HTMLElement>("[data-assistant-citation-viewport]");
      if (viewportElement) measureTimelineGutter(viewportElement);
    });
  };
  const attachTimelineViewportElement = (viewportElement: HTMLDivElement | null) => {
    setTimelineViewportElement(viewportElement);
    if (!viewportElement) return;
    const stopObserving = observeResize(viewportElement, () => {
      measureTimelineGutter(viewportElement);
      scheduleMinimapRefresh();
    });
    return () => {
      stopObserving();
      setTimelineViewportElement(null);
    };
  };

  const bottomCollapseDisabled =
    findActive || citationPositioning || restoringThreadPosition || settlingListIdentity !== null;
  const bottomCollapse = useBottomBoundaryCollapse({
    listRef,
    viewportRef,
    viewportElement: timelineViewportElement,
    rows,
    registrations: EMPTY_BOTTOM_COLLAPSE_REGISTRATIONS,
    mode: detailPolicy.bottomCollapse,
    disabled: bottomCollapseDisabled,
    contentInsetEndAdjustment,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the viewport-derived collapse target to the host TimelineFloatingDock
  useEffect(() => {
    if (!onBottomCollapseChange) return;
    onBottomCollapseChange({
      target: bottomCollapse.target,
      collapse: bottomCollapse.collapse,
    });
  }, [bottomCollapse.collapse, bottomCollapse.target, onBottomCollapseChange]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the delegated collapse target if the timeline unmounts
  useEffect(() => {
    if (!onBottomCollapseChange) return;
    return () => {
      onBottomCollapseChange({
        target: null,
        collapse: bottomCollapse.collapse,
      });
    };
  }, [bottomCollapse.collapse, onBottomCollapseChange]);

  const onToggleDisclosure: NonNullable<TimelineRowSharedState["onToggleDisclosure"]> =
    useStableCallback((nodeId, currentExpanded, anchorKey, options) => {
      if (anchorKey !== undefined && options?.preservePosition !== false) {
        preserveDisclosurePosition(anchorKey, true, options?.collapsing ?? currentExpanded);
      }
      setDisclosureState((current) => toggleTimelineDisclosure(current, nodeId, currentExpanded));
    });

  const onToggleWorkGroup: TimelineRowSharedState["onToggleWorkGroup"] = useStableCallback(
    (groupId, anchorKey) => {
      const nodeId = workGroupDisclosureId(groupId);
      const currentExpanded = isTimelineDisclosureOpen(
        disclosureState,
        nodeId,
        groupId.startsWith("collapsed-work:"),
      );
      onToggleDisclosure(nodeId, currentExpanded, anchorKey);
    },
  );

  const onToggleWorkEntry: TimelineRowSharedState["onToggleWorkEntry"] = useStableCallback(
    (anchorKey, options) => {
      if (options?.preservePosition !== false) {
        preserveDisclosurePosition(anchorKey, true, options?.collapsing === true);
      }
    },
  );

  // Built from props after the last hook so the compiler can memoize the row context; a map
  // made before a hook would rebuild it, and re-render every row, on each streamed update.
  const pendingApprovalsByRequestId = new Map(
    pendingApprovals
      .filter(isVisiblePendingApproval)
      .map((approval) => [approval.requestId, approval]),
  );
  const sharedState: TimelineRowSharedState = {
    pendingApprovals: pendingApprovalsByRequestId,
    respondingRequestIds,
    canOperateThread,
    onRespondToApproval,
    citationRequest: readyCitationRequest,
    onReplyToResponse,
    listRef,
    timestampFormat,
    routeThreadKey,
    threadRef: citationThreadRef,
    markdownCwd,
    resolvedTheme,
    workspaceRoot,
    windowsHost,
    skills,
    runs,
    activeThreadEnvironmentId,
    onRevertToTurnCount,
    onRunShellCommand,
    findActive,
    onImageExpand,
    onFileOpen,
    onUseArtifactTemplate,
    onSendAppMessage,
    onAppFullscreenChange,
    onFileDownload,
    openPullRequest,
    onOpenToolDiff,
    turnDiffSummaries,
    onOpenThread,
    subagentRequests,
    renderHtmlRender,
    turnItemSource,
    workflowOpening,
    onForkFromRun,
    onToggleAttemptGroup,
    onToggleDisclosure,
    onToggleWorkGroup,
    onToggleWorkEntry,
    registerCollapsibleBlock: bottomCollapse.register,
    bottomCollapseEnabled: detailPolicy.bottomCollapse !== "off" && !bottomCollapseDisabled,
    refreshBottomBoundaryCollapse: bottomCollapse.scheduleRefresh,
    onCancelWorktreeSetup: onCancelWorktreeSetup ?? null,
    retryableWorkspacePreparationRunIds,
    onRetryWorkspacePreparation: onRetryWorkspacePreparation ?? null,
    onWorktreeSetupWorkLocally: onWorktreeSetupWorkLocally ?? null,
    onOpenWorktreeSetupTerminal: onOpenWorktreeSetupTerminal ?? null,
    detailPolicy,
    disclosureRuntime,
  };
  const compactionAwaitingRow =
    isCompacting &&
    !rows.some(
      (row) =>
        (row.kind === "context-compaction" && row.active) ||
        (row.kind === "working" && row.compacting),
    );
  const backgroundWorktreeSetup =
    worktreeSetup !== null &&
    worktreeSetup.phase === "running" &&
    worktreeSetupAgentStarted(worktreeSetup) &&
    latestRun?.startedAt != null
      ? worktreeSetup
      : null;
  const activityState: TimelineRowActivityState = {
    isWorking,
    isCompacting: compactionAwaitingRow,
    isRevertingCheckpoint,
    backgroundWorktreeSetup,
    awaitingUser: awaitingUser !== null,
    isPreparingWorktree,
    providerStartingLabel,
    providerStarting,
    latestRunId: latestRun?.runId ?? null,
  };
  // Mounted in both the empty and filled timeline so a thread's first turn
  // starts from a baseline instead of a fresh, silent region.
  const activityAnnouncer = (
    <ThreadActivityAnnouncer
      threadKey={announceTurnStatus ? listIdentityKey : null}
      status={awaitingUser ?? (isWorking ? "working" : "idle")}
      requestId={awaitingRequestId}
      runId={announcedRun?.runId ?? null}
      runStatus={announcedRun?.status ?? null}
      detailBehind={detailBehindShell}
      level={screenReaderAnnouncements}
      entries={screenReaderAnnouncements === "status" ? EMPTY_TIMELINE_ENTRIES : timelineEntries}
      workspaceRoot={workspaceRoot}
      windowsHost={windowsHost}
    />
  );
  const listHeaderLeadingContent =
    parentThreadLink === null ? (
      topFadeEnabled ? (
        TIMELINE_LIST_FADE_HEADER
      ) : (
        TIMELINE_LIST_HEADER
      )
    ) : (
      <div className="messages-timeline-row-frame">
        <div className="chat-content-lane pt-1 sm:pt-2">
          <TimelineSystemDivider
            label={
              parentThreadLink.relation?.label ??
              (parentThreadLink.sideChat
                ? gt({
                    context: "divider label; the parent thread title follows as a link",
                  })`Context from`
                : gt({
                    context: "divider label; the parent thread title follows as a link",
                  })`Subagent of`)
            }
            detail={
              parentThreadLink.environmentLabel === undefined
                ? parentThreadLink.title
                : gt`${{ title: parentThreadLink.title }} on ${{ environment: parentThreadLink.environmentLabel }}`
            }
            icon={parentThreadLink.sideChat ? MessagesSquareIcon : BotIcon}
            {...(parentThreadLink.open === undefined
              ? {}
              : {
                  actionLabel: parentThreadLink.relation?.actionLabel ?? gt`Open parent thread`,
                  onAction: parentThreadLink.open,
                })}
          />
        </div>
      </div>
    );
  const listHeader = (
    <>
      {parentThreadLink === null ? listHeaderLeadingContent : null}
      {historyControls ? <TimelineHistoryControl {...historyControls} /> : null}
      {parentThreadLink !== null ? listHeaderLeadingContent : null}
    </>
  );

  const registerTimeline = canvas?.registerTimeline;
  const shouldPreserveReadingPosition = useStableCallback(
    () =>
      !liveFollowEnabled &&
      !anchoredEndSpace &&
      !findActive &&
      !citationPositioning &&
      !restoringThreadPosition,
  );
  // Stable so the list attaches once per mount, not on every render.
  const setTimelineList = useStableCallback((list: LegendListRef | null) => {
    listRef.current = list;
    const scrollNode: HTMLElement | null = list?.getScrollableNode() ?? null;
    registerTimeline?.(scrollNode);
    const viewport = scrollNode
      ? attachTimelineViewport(scrollNode, (frame) => {
          const rowId = frame.closest<HTMLElement>("[data-timeline-row-id]")?.dataset.timelineRowId;
          if (rowId && list) {
            list.cancelScroll();
            list.anchorVisibleContent({ key: rowId });
          }
        })
      : null;
    viewportRef.current = viewport;
    setAttachedViewport(viewport);
    const stopPreservingReadingPosition = scrollNode
      ? preserveReadingPosition(scrollNode, shouldPreserveReadingPosition)
      : undefined;
    const stopListeningToViewportNavigation = viewport?.subscribe((navigation) => {
      if (
        (navigation.source === "wheel" || navigation.source === "key") &&
        navigation.direction === "up" &&
        scrollNode &&
        scrollNode.scrollTop <= 1
      ) {
        dispatchHistoryAutoLoadStable("intent-up");
      }
    });
    const detachViewport = viewport ? onViewportAttach?.(viewport) : undefined;
    const stopRememberingRelease = viewport?.onFollowReleased(rememberReleasedPosition);
    let contentSizeFrame: number | null = null;
    // LegendList lays rows out from layout effects; the next frame sees them settled.
    let scheduledData: unknown = null;
    const scheduleContentSizeChanged = () => {
      if (!list) return;
      const laidOutData = list.getState().data;
      if (contentSizeFrame !== null) {
        if (scheduledData === laidOutData) return;
        cancelAnimationFrame(contentSizeFrame);
      }
      scheduledData = laidOutData;
      contentSizeFrame = requestAnimationFrame(() => {
        contentSizeFrame = null;
        handleContentSizeChanged(laidOutData);
      });
    };
    const stopListeningToContentSize = list
      ?.getState()
      .listen("totalSize", () => scheduleContentSizeChanged());
    const stopListeningToHeaderSize = list?.getState().listen("headerSize", (size) => {
      headerSizeRef.current = Number.isFinite(size) ? size : 0;
    });
    scheduleContentSizeChanged();
    return () => {
      stopListeningToContentSize?.();
      stopListeningToHeaderSize?.();
      stopListeningToViewportNavigation?.();
      stopPreservingReadingPosition?.();
      stopRememberingRelease?.();
      cancelAutoLoadSettleFrame();
      headerSizeRef.current = 0;
      if (contentSizeFrame !== null) cancelAnimationFrame(contentSizeFrame);
      detachViewport?.();
      viewport?.dispose();
      if (viewportRef.current === viewport) viewportRef.current = null;
      setAttachedViewport((current) => (current === viewport ? null : current));
      if (minimapRefreshFrameRef.current !== null) {
        cancelAnimationFrame(minimapRefreshFrameRef.current);
        minimapRefreshFrameRef.current = null;
      }
      if (layoutResizeResetFrameRef.current !== null) {
        cancelAnimationFrame(layoutResizeResetFrameRef.current);
        layoutResizeResetFrameRef.current = null;
      }
      listViewportSizeRef.current = null;
      laneWidthRef.current = null;
      layoutResizedRef.current = false;
      listRef.current = null;
      registerTimeline?.(null);
    };
  });

  useThreadFindPositionReader({
    threadKey: listIdentityKey,
    navigate: navigateTimeline,
    timelineViewportElement,
    timelineEntries,
    rows,
    rowTargetIndex: timelineRowTargetIndex,
    contentInsetEndAdjustment,
  });

  const activeFindDeferredTurnKey =
    activeFindMatch === null
      ? null
      : timelineEntries
          .flatMap((entry) => {
            if (entry.kind !== "work") return [];
            const deferredWork = entry.entry.projectedItem?.item.deferredWork;
            if (deferredWork?.deferredTurn !== true) return [];
            if (activeFindMatch.runId !== null && entry.entry.runId !== activeFindMatch.runId) {
              return [];
            }
            return [deferredWork.cursor];
          })
          .join("\n") || null;

  const locateTarget = locateRequest ? resolveTimelineRowTarget(locateRequest.entryId) : undefined;
  const locateRowIndex =
    locateRequest && locateTarget ? rows.findIndex((row) => row.id === locateTarget.rowId) : -1;
  const navigationMatch = locateRequest
    ? locateTarget
      ? { entryId: locateTarget.entryId, runId: null, occurrence: 0 }
      : null
    : activeFindMatch;
  useThreadFindNavigation({
    // Find reveals its match only after the opening restore settles; both
    // scroll the list directly, so the restore would otherwise pull it back.
    listReady: findListReady && !restoringThreadPosition,
    historyControls: locateRequest ? undefined : historyControls,
    deferredTurnKey: locateRequest ? null : activeFindDeferredTurnKey,
    entries: timelineEntries,
    container: timelineViewportElement,
    query: locateRequest ? "" : normalizedFindQuery,
    match: navigationMatch,
    navigationId: locateRequest ? locateRequest.navigationId : findNavigationId,
    rowIndex: navigationMatch
      ? rows.findIndex((row) => row.id === resolveTimelineRowTarget(navigationMatch.entryId)?.rowId)
      : -1,
    animated: locateRequest !== null && !prefersReducedMotion,
    listRef,
    contentInsetEndAdjustment,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveals collapsed containers for a locate target and retires the request once materialized
  useEffect(() => {
    if (
      !locateRequest ||
      !locateTarget ||
      locateRowIndex < 0 ||
      !findListReady ||
      timelineViewportElement === null ||
      restoringThreadPosition
    ) {
      return;
    }
    if (
      locateTarget.expandBlockId !== undefined ||
      (locateTarget.expandBlockIds?.length ?? 0) > 0
    ) {
      revealTimelineRowTarget(locateTarget);
    }
    onLocateRequestConsumed?.(locateRequest.navigationId);
  }, [
    findListReady,
    locateRequest,
    locateRowIndex,
    locateTarget,
    onLocateRequestConsumed,
    restoringThreadPosition,
    revealTimelineRowTarget,
    timelineViewportElement,
  ]);

  // LegendList moves rows one commit late; per-row providers prevent thread context leaks.
  const onAudioPlaybackChange = (rowId: string, event: SyntheticEvent) => {
    const audio = event.target;
    if (!(audio instanceof HTMLAudioElement)) return;
    setPlayingAudioRows((current) => {
      const playing = !audio.paused && !audio.ended;
      if (playing === current.has(audio)) return current;
      const next = new Map(current);
      if (playing) next.set(audio, rowId);
      else next.delete(audio);
      return next;
    });
  };
  const onAudioUnmount = useStableCallback((audio: HTMLAudioElement) => {
    setPlayingAudioRows((current) => {
      if (!current.has(audio)) return current;
      const next = new Map(current);
      next.delete(audio);
      return next;
    });
  });
  const gapRowsKey = gapSeamsByRow.size === 0 ? "" : JSON.stringify([...gapSeamsByRow]);
  const onLoadGap = historyControls?.onLoadGap;
  const gapControls = (rowId: string | null) =>
    onLoadGap
      ? gapSeamsByRow
          .get(rowId)
          ?.map((seam) => (
            <TimelineHistoryGap
              key={seam}
              loading={historyLoading}
              onLoad={() => onLoadGap(seam)}
            />
          ))
      : null;
  const renderItem = ({ item }: { item: MessagesTimelineRow }) => (
    <TimelineRowCtx value={sharedState}>
      {gapControls(item.id)}
      <div
        className="messages-timeline-row-frame"
        onPlayCapture={(event) => onAudioPlaybackChange(item.id, event)}
        onPauseCapture={(event) => onAudioPlaybackChange(item.id, event)}
        onEndedCapture={(event) => onAudioPlaybackChange(item.id, event)}
      >
        <div
          ref={observeLaneWidth}
          // An HTML preview can run wider than this lane, which stays the chat column's width.
          className={cn("chat-content-lane", item.kind !== "html-render" && "overflow-x-clip")}
          data-timeline-root="true"
        >
          <AudioPreviewUnmountContext value={onAudioUnmount}>
            <TimelineRowContent row={item} />
          </AudioPreviewUnmountContext>
        </div>
      </div>
    </TimelineRowCtx>
  );
  const listExtraData = {
    identity: listIdentityKey,
    sharedState,
    gapRowsKey,
    gapLoading: gapSeamsByRow.size > 0 && historyLoading,
  };
  const timelineListFooter = (
    <TimelineListFooter
      composerInset={anchoredEndSpace ? 0 : contentInsetEndAdjustment}
      onGrow={onFooterGrow}
      status={footerStatus}
    >
      {gapControls(null)}
      {footer}
      {unmatchedPendingApprovals.length > 0 ? (
        <TimelineRowCtx value={sharedState}>
          <div className="messages-timeline-row-frame">
            <div className="chat-content-lane overflow-x-clip" data-timeline-root="true">
              <WorkLogBlock>
                {unmatchedPendingApprovals.map((approval) => (
                  <TimelinePendingApprovalRow key={approval.requestId} approval={approval} />
                ))}
              </WorkLogBlock>
            </div>
          </div>
        </TimelineRowCtx>
      ) : null}
    </TimelineListFooter>
  );

  const forwardMinimapWheel = (event: WheelEvent) => {
    const scrollNode = listRef.current?.getScrollableNode();
    if (scrollNode) forwardWheelToTimeline(event, scrollNode);
  };

  if (showsEmptyState) {
    return (
      <>
        {activityAnnouncer}
        <div
          className="relative flex h-full min-h-0 items-center justify-center ps-(--chat-lane-inset-start) pe-(--chat-lane-inset-end)"
          data-timeline-loading={hideEmptyPlaceholder ? "true" : undefined}
          style={{ paddingBottom: hideEmptyPlaceholder ? undefined : emptyPlaceholderInset }}
        >
          {footerStatus === null ? null : (
            <div className="chat-composer-lane pointer-events-none absolute inset-x-0 top-0">
              {listHeaderLeadingContent}
              {footerStatus}
            </div>
          )}
          {hideEmptyPlaceholder ? null : (
            <Empty size="compact">
              <EmptyMedia variant="icon">
                <MessageSquareIcon />
              </EmptyMedia>
              <EmptyHeader>
                <EmptyTitle>
                  <T>No messages yet</T>
                </EmptyTitle>
                <EmptyDescription>
                  <T>Send a message to start the conversation.</T>
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </div>
      </>
    );
  }

  return (
    <TooltipProvider>
      {activityAnnouncer}
      <MarkdownFindContext value={findActive}>
        <TimelineRowActivityCtx value={activityState}>
          <TooltipScrollDismissArea
            ref={attachTimelineViewportElement}
            className="relative h-full min-h-0"
            data-assistant-citation-viewport="true"
            data-timeline-loading={loading ? "true" : undefined}
            // Scopes the find ::highlight rules in index.css to a timeline that is searching.
            data-thread-find-highlights={findActive ? "" : undefined}
          >
            {(onCiteAssistantText || onAskAssistantTextInSideChat || readFromHere) &&
            citationThreadRef ? (
              <AssistantSelectionToolbar
                isWorking={isWorking}
                viewport={timelineViewportElement}
                threadRef={citationThreadRef}
                {...(onCiteAssistantText ? { onCite: onCiteAssistantText } : {})}
                {...(getShortcutContext ? { getShortcutContext } : {})}
                {...(onAskAssistantTextInSideChat
                  ? { onAskInSideChat: onAskAssistantTextInSideChat }
                  : {})}
                {...(readFromHere ? { readFromHere } : {})}
              />
            ) : null}
            <LegendList<MessagesTimelineRow>
              ref={setTimelineList}
              data={rows}
              extraData={listExtraData}
              keyExtractor={keyExtractor}
              getItemType={getItemType}
              renderItem={renderItem}
              estimatedItemSize={90}
              initialScrollAtEnd={!findActive && citationRequest === null && !opensAwayFromEnd}
              // Legend needs a data refresh to mount new pins without a scroll event.
              dataVersion={`${readyCitationRequest?.key ?? listIdentityKey}:${alwaysRenderKeys.join(",")}`}
              {...(alwaysRender ? { alwaysRender } : {})}
              onLoad={handleListLoad}
              {...(anchoredEndSpace ? { anchoredEndSpace } : {})}
              contentInsetEndAdjustment={anchoredEndSpace ? contentInsetEndAdjustment : 0}
              maintainScrollAtEnd={maintainScrollAtEnd}
              onLayout={pinEndOnViewportResize}
              // A restore owns the scroll position until it lands. Anchoring would
              // move it for the previous thread's header as the list swaps threads.
              maintainVisibleContentPosition={
                findActive ||
                citationPositioning ||
                restoringThreadPosition ||
                bottomCollapse.pinning
                  ? false
                  : maintainVisibleContentPosition
              }
              maintainScrollAtEndThreshold={1}
              onScroll={handleScroll}
              onItemSizeChanged={handleItemSizeChanged}
              onMetricsChange={handleListMetricsChange}
              // Keyboard scrolling only moves the focused element; F6 and clicks land here.
              tabIndex={-1}
              data-workspace-focus-default
              // LegendList defaults this to true and writes inline overflowX: "auto", overriding overflow-x-hidden.
              showsHorizontalScrollIndicator={false}
              className={cn(
                "messages-timeline-scroll scrollbar-gutter-both h-full min-h-0 overflow-x-hidden overscroll-y-contain [overflow-anchor:none]",
                topFadeEnabled && "topbar-scroll-fade",
                // Scrolling to an unmeasured row lands a frame late; don't paint the rows it passes.
                restoringThreadPosition &&
                  anchorLastUserMessage &&
                  restoreRowIndex >= 0 &&
                  alignedThreadKey !== listIdentityKey &&
                  "invisible",
              )}
              ListHeaderComponent={listHeader}
              ListFooterComponent={timelineListFooter}
            />
            {onBottomCollapseChange === undefined ? (
              <TimelineBottomCollapse
                target={bottomCollapse.target}
                bottom={contentInsetEndAdjustment + 8}
                onCollapse={bottomCollapse.collapse}
              />
            ) : null}
            <TimelineMinimap
              ref={minimapRef}
              items={minimapItems}
              hasPersistentGutter={minimapHasPersistentGutter}
              hitStrip={minimapHitStrip}
              stripMap={minimapStripMap}
              onWheel={forwardMinimapWheel}
              onSelect={(item) => {
                navigateTimeline();
                void listRef.current?.scrollToIndex({
                  index: item.rowIndex,
                  animated: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
                  viewOffset: TIMELINE_MINIMAP_TARGET_OFFSET,
                });
              }}
            />
          </TooltipScrollDismissArea>
        </TimelineRowActivityCtx>
      </MarkdownFindContext>
    </TooltipProvider>
  );
});

function TimelineHistoryControl(props: MessagesTimelineHistoryControls) {
  const gt = useGT();
  const messages = useMessages();
  if (!props.hasMoreHistory && props.error === null) {
    return null;
  }
  return (
    <div className="messages-timeline-row-frame">
      <div className="chat-content-lane flex flex-col gap-1.5 pb-2">
        {props.hasMoreHistory ? (
          <TimelineHistoryDivider
            disabled={props.loading}
            aria-label={gt`Load earlier turns`}
            onClick={() => props.onLoadEarlier()}
          >
            {props.loading ? gt`Loading earlier turns…` : gt`Load earlier turns`}
          </TimelineHistoryDivider>
        ) : null}
        {props.error !== null ? (
          <p role="status" className="wrap-anywhere text-center text-muted-foreground text-xs">
            {threadErrorText(props.error, messages)}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function TimelineHistoryGap({
  loading = false,
  onLoad,
}: {
  loading?: boolean;
  onLoad: () => Promise<unknown>;
}) {
  const gt = useGT();
  return (
    <div className="messages-timeline-row-frame">
      <div className="chat-content-lane pb-4">
        <TimelineHistoryDivider
          dashed
          disabled={loading}
          onClick={() => {
            void onLoad();
          }}
        >
          {loading ? gt`Loading skipped items…` : gt`Load skipped items`}
        </TimelineHistoryDivider>
      </div>
    </div>
  );
}

function TimelineHistoryDivider({
  dashed = false,
  children,
  ...props
}: {
  readonly dashed?: boolean;
  readonly children: ReactNode;
  readonly disabled: boolean;
  readonly onClick: () => void;
  readonly "aria-label"?: string;
}) {
  const rule = cn(
    "h-px flex-1",
    dashed ? "border-border/70 border-t border-dashed" : "bg-border/70",
  );
  return (
    <button
      type="button"
      {...props}
      className="flex w-full cursor-pointer items-center gap-3 py-1.5 text-muted-foreground text-xs hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default"
    >
      <span aria-hidden="true" className={rule} />
      <span className="shrink-0">{children}</span>
      <span aria-hidden="true" className={rule} />
    </button>
  );
}

// LegendList recycles a row's container once it leaves the draw buffer, which
// moves a native selection's ends onto other rows. Pin the selected rows.
function useSelectedTimelineRowIds(viewport: HTMLElement | null) {
  const [rowIds, setRowIds] = useState<ReadonlyArray<string>>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to document selectionchange to track which timeline rows a native selection covers
  useEffect(() => {
    if (!viewport) return;
    // A thread pop-out shows the timeline in another window than the one running this code.
    const viewportDocument = viewport.ownerDocument;
    const update = () => {
      const selection = viewportDocument.getSelection();
      const range =
        selection && !selection.isCollapsed && selection.rangeCount > 0
          ? selection.getRangeAt(0)
          : null;
      const next: string[] = [];
      if (range?.intersectsNode(viewport)) {
        for (const row of viewport.querySelectorAll<HTMLElement>("[data-timeline-row-id]")) {
          const rowId = row.dataset.timelineRowId;
          if (rowId && range.intersectsNode(row)) next.push(rowId);
        }
      }
      setRowIds((current) =>
        current.length === next.length && current.every((id, i) => id === next[i]) ? current : next,
      );
    };
    viewportDocument.addEventListener("selectionchange", update);
    return () => {
      viewportDocument.removeEventListener("selectionchange", update);
      setRowIds([]);
    };
  }, [viewport]);
  return rowIds;
}

// Rows between the selected ones are covered too, even if not mounted right now.
function timelineRowSpanIndices(
  rows: ReadonlyArray<MessagesTimelineRow>,
  rowIds: ReadonlyArray<string>,
): number[] {
  if (rowIds.length === 0) return [];
  const selected = new Set(rowIds);
  const first = rows.findIndex((row) => selected.has(row.id));
  const last = rows.findLastIndex((row) => selected.has(row.id));
  if (first < 0) return [];
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

function createTimelineKeyExtractor() {
  return (item: MessagesTimelineRow) => item.id;
}

// LegendList estimates unmeasured rows from their type's average. Long messages of equal length
// can differ in height by orders of magnitude, so each gets its own type to avoid nested-update loops.
function getItemType(item: MessagesTimelineRow) {
  if (item.kind === "request-turn-group") return "request-turn-group";
  if (item.kind === "request-hop") return "request-hop";
  if (item.kind !== "message") return item.kind;
  const lengthBucket = Math.max(0, Math.floor(Math.log2(item.message.text.length / 1000)));
  return lengthBucket < 2
    ? `message:${item.message.role}:${lengthBucket}`
    : `message:${item.message.id}`;
}

function ThinkingWorkLogRow({
  row,
  continues,
}: {
  readonly row: Extract<TimelineRow, { kind: "thinking" }>;
  readonly continues: boolean | undefined;
}) {
  const { isCompacting, isPreparingWorktree } = use(TimelineRowActivityCtx);
  if (isPreparingWorktree || isCompacting) return null;
  return (
    <WorkLogBlock continues={continues}>
      <ThinkingTimelineRow row={row} />
    </WorkLogBlock>
  );
}

const TimelineRowContent = memo(function TimelineRowContent({ row }: { row: TimelineRow }) {
  const rowCtx = use(TimelineRowCtx);
  const isWorkLogEvent =
    row.kind === "event" &&
    (row.projectedItem.item.type === "subagent" ||
      row.projectedItem.item.type === "run_interrupt_result");
  const isWorkLogRow =
    row.kind === "work" ||
    row.kind === "work-live" ||
    row.kind === "work-toggle" ||
    row.kind === "thinking";
  const hasRenderableWorkRow =
    row.kind !== "work" ||
    (row.flatBlockItems
      ? row.flatBlockItems.some((item) =>
          item.kind === "work"
            ? item.entry.itemType !== "reasoning" || workEntryIsVisibleInGroup(item.entry)
            : item.message.streaming || item.message.text.trim().length > 0,
        )
      : row.groupedEntries.some(
          (entry) => entry.itemType !== "reasoning" || workEntryIsVisibleInGroup(entry),
        ));
  if (row.kind === "work" && !hasRenderableWorkRow && !row.deferredWorkItemIds) {
    return null;
  }

  return (
    <div
      className={cn(
        isWorkLogRow || isWorkLogEvent
          ? undefined
          : row.kind === "request-hop" || row.kind === "request-turn-group"
            ? "pb-1.5"
            : row.kind === "working"
              ? "pb-1.5"
              : row.kind === "message" && row.groupedWithNext
                ? "pb-1"
                : (row.kind === "message" &&
                      row.message.role === "assistant" &&
                      !row.showAssistantMeta) ||
                    row.kind === "worktree-setup" ||
                    row.kind === "context-compaction" ||
                    row.kind === "event" ||
                    row.kind === "attempt-group" ||
                    row.kind === "html-render" ||
                    row.kind === "sent-message" ||
                    row.kind === "mcp-app" ||
                    row.kind === "viewed-images"
                  ? "pb-2"
                  : "pb-4",
        (row.kind === "message" && row.message.role === "assistant") ||
          row.kind === "assistant-meta"
          ? "group/assistant"
          : null,
      )}
      id={timelineBottomCollapseRowDomId(rowCtx.displayThreadKey ?? rowCtx.routeThreadKey, row.id)}
      data-timeline-row-id={row.id}
      data-timeline-row-kind={row.kind}
      data-message-id={
        row.kind === "message" || row.kind === "assistant-meta" ? row.message.id : undefined
      }
      data-message-role={row.kind === "message" ? row.message.role : undefined}
    >
      {row.kind === "thinking" ? (
        <ThinkingWorkLogRow row={row} continues={row.continuesWorkLog} />
      ) : isWorkLogRow ? (
        <WorkLogBlock continues={row.continuesWorkLog}>
          {row.kind === "work" ? (
            <WorkGroupSection
              anchorKey={row.id}
              groupedEntries={row.groupedEntries}
              flatBlockItems={row.flatBlockItems}
              isExpandedToolGroup={row.isExpandedToolGroup}
              flatActivityBlock={row.flatActivityBlock}
              displayLabel={row.displayLabel}
            />
          ) : null}
          {row.kind === "work-live" ? <LiveWorkEntryTimelineRow row={row} /> : null}
          {row.kind === "work-toggle" ? <WorkGroupToggleTimelineRow row={row} /> : null}
        </WorkLogBlock>
      ) : null}
      {row.kind === "attempt-group" ? <AttemptGroupTimelineRow row={row} /> : null}
      {row.kind === "context-compaction" ? <ContextCompactionTimelineRow row={row} /> : null}
      {row.kind === "message" && row.message.role === "user" ? <UserMessageRow row={row} /> : null}
      {row.kind === "message" && row.message.role === "assistant" ? (
        <AssistantTimelineRow row={row} />
      ) : null}
      {row.kind === "assistant-meta" ? <AssistantMetaTimelineRow row={row} /> : null}
      {row.kind === "proposed-plan" ? <ProposedPlanTimelineRow row={row} /> : null}
      {row.kind === "html-render" ? <HtmlRenderTimelineRow row={row} /> : null}
      {row.kind === "sent-message" ? <SentMessageTimelineRow row={row} /> : null}
      {row.kind === "viewed-images" ? <ViewedImagesTimelineRow row={row} /> : null}
      {row.kind === "mcp-app" ? <McpAppTimelineRow row={row} /> : null}
      {row.kind === "working" ? <WorkingTimelineRow row={row} /> : null}
      {row.kind === "worktree-setup" ? <WorktreeSetupTimelineRow row={row} /> : null}
      {row.kind === "event" ? <V2EventTimelineRow row={row} /> : null}
      {row.kind === "request-hop" ? <TimelineRequestHopRow row={row} /> : null}
      {(row.kind === "work" || row.kind === "request-hop") && row.deferredWorkItemIds ? (
        <DeferredWorkHistory itemIds={row.deferredWorkItemIds} />
      ) : null}
      {row.kind === "request-turn-group" ? <TimelineRequestTurnGroupRow row={row} /> : null}
    </div>
  );
});

function WorktreeSetupTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "worktree-setup" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const terminalId = row.snapshot.setupScript?.terminalId ?? null;
  const openTerminal = ctx.onOpenWorktreeSetupTerminal;
  const onOpenTerminal = openTerminal && terminalId ? () => openTerminal(terminalId) : null;
  return (
    <WorktreeSetupCard
      snapshot={row.snapshot}
      projectRoot={ctx.workspaceRoot}
      embedded={row.embedded}
      onCancel={row.embedded ? null : ctx.onCancelWorktreeSetup}
      onWorkLocally={
        !row.embedded && row.snapshot.phase === "running" ? ctx.onWorktreeSetupWorkLocally : null
      }
      onOpenTerminal={onOpenTerminal}
    />
  );
}

function ContextCompactionTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "context-compaction" }>;
}) {
  const gt = useGT();
  const label =
    row.title && row.compacted
      ? row.tokenCounts
        ? gt`${{ title: row.title }} ${{ before: row.tokenCounts.before }} → ${{ after: row.tokenCounts.after }} tokens`
        : row.title
      : row.label;
  const Icon = row.failed ? CircleAlertIcon : Minimize2Icon;
  const content = (
    <>
      {row.tokenCounts ? (
        <>
          {row.title ? (
            <T>
              <Var>{row.title}</Var> <Var>{row.tokenCounts.before}</Var>
              <ArrowRightIcon aria-hidden="true" className="mx-1 inline size-3" />
              <Var>{row.tokenCounts.after}</Var> tokens
            </T>
          ) : (
            <T>
              Context compacted <Var>{row.tokenCounts.before}</Var>
              <ArrowRightIcon aria-hidden="true" className="mx-1 inline size-3" />
              <Var>{row.tokenCounts.after}</Var> tokens
            </T>
          )}
        </>
      ) : (
        label
      )}
      {row.failure ? (
        <span className="opacity-80">
          {" · "}
          <span className="select-text!">{row.failure}</span>
        </span>
      ) : null}
    </>
  );
  const renderRow = (highlighted: boolean) => (
    <WorkLogRow
      icon={
        <Icon
          aria-hidden
          className={cn(
            "block size-4 shrink-0 stroke-2",
            row.failed ? "text-destructive" : highlighted ? "text-foreground" : "text-icon-muted",
          )}
        />
      }
      label={
        <span className={cn(row.failed && "text-destructive", highlighted && "text-foreground")}>
          {content}
        </span>
      }
      wrapLabel
    />
  );
  return (
    <div
      role="separator"
      aria-label={row.failure ? `${label}: ${row.failure}` : label}
      className="py-1"
    >
      <div
        ref={row.active ? observeVisibleAnimation : undefined}
        className="relative w-fit max-w-full overflow-hidden"
      >
        {renderRow(false)}
        {row.active ? <ActivityShimmerOverlay>{renderRow(true)}</ActivityShimmerOverlay> : null}
      </div>
    </div>
  );
}

function AttemptGroupTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "attempt-group" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const { loading, error, retry } = useDeferredWorkLoading(row.deferredWorkItemIds, row.expanded);
  const reasonId = useId();
  const Chevron = row.expanded ? ChevronDownIcon : ChevronRightIcon;

  return (
    <div className="border-b border-border/60 pb-1 pe-0.5">
      <button
        type="button"
        aria-expanded={row.expanded}
        data-scroll-anchor-ignore
        data-superseded-attempt-id={row.attemptId}
        onClick={error ? retry : () => ctx.onToggleAttemptGroup(row.attemptId)}
        aria-busy={loading}
        aria-label={error ? undefined : row.label}
        aria-describedby={error ? undefined : reasonId}
        className="flex w-full cursor-pointer select-none flex-wrap items-center gap-x-2.5 rounded-md p-1 text-start text-sm leading-relaxed text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
      >
        <span className="flex min-w-0 items-center gap-1 wrap-anywhere">
          {row.label}
          {error ? ` · ${error}` : ""}
          <Chevron className="size-3.5 shrink-0" />
        </span>
        {error ? null : (
          <span id={reasonId} className="min-w-0 wrap-anywhere text-xs text-muted-foreground">
            <T>Cut off by a steer</T>
          </span>
        )}
      </button>
      {loading ? <WorkHistorySkeleton /> : null}
    </div>
  );
}
