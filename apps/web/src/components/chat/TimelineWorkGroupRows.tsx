import { TimelinePendingApprovalRow } from "./TimelinePendingApprovalRow";
import { DeferredWorkHistory } from "./TimelineDeferredWork";
import { WorkLogButton, WorkLogRow } from "./WorkLog";
import type { WorktreeSetupSnapshot } from "@t3tools/contracts";
import { type ToolActivityIcon } from "@t3tools/contracts";
import { liveThoughtLine } from "@t3tools/client-runtime/work-log/presentation";
import { agentWorkingDirectories } from "@t3tools/client-runtime/workspace-basename-lookup";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import { tickTextContent } from "~/lib/tickTextContent";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import { T, useGT, useMessages, plural, part } from "gt-react";
import { memo, use, useId, useRef, type ReactNode, type Ref } from "react";
import { workEntryDisplayIndicatesToolFailure } from "../../session-logic";
import ChatMarkdown from "../ChatMarkdown";
import { AssistantCitationSource } from "./AssistantCitationSource";
import { toastReadAloudError } from "./ReadAloudButton";
import {
  clearReadAloudHover,
  hoverReadAloudWord,
  jumpReadAloudOnClick,
  readAloudHighlightRoot,
} from "../../speech/readAloudHighlight";
import { readThreadTurnItems, useAssistantMessageText } from "../../state/entities";
import { escapeAsterisksOutsideMath } from "~/markdown/wordsHast";
import { ChevronDownIcon, ChevronRightIcon, Minimize2Icon, XIcon } from "lucide-react";
import { Button } from "../ui/button";
import {
  liveWorkEntryLabel,
  workEntryIsVisibleInGroup,
  type FlatActivityBlockItem,
  type FlatActivityCommentaryItem,
  type MessagesTimelineRow,
} from "./MessagesTimeline.logic";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Spinner } from "../ui/spinner";
import { WorktreeSetupCard } from "./WorktreeSetupCard";
import { cn } from "~/lib/utils";
import { type TimestampFormat } from "@t3tools/contracts/settings";
import { TimelineRowCtx, TimelineRowActivityCtx, type TimelineRow } from "./timelineRowContext";
import { ProviderStartingIcon } from "./ProviderStartingIcon";
import {
  MESSAGE_HEADING_LEVEL,
  TimelineRowTimestamp,
  ActivityShimmerOverlay,
} from "./TimelineRowParts";
import { ToolCardGroup } from "./TimelineToolCard";
import {
  failedToolIconClassName,
  toolIconAcceptsTint,
  type WorkEntryIconName,
  ToolActivityIconView,
} from "./TimelineToolActivityIcon";
import {
  useThreadReadTarget,
  threadReadLabel,
  ThreadReadLabel,
  ReasoningTraceContent,
  SimpleWorkEntryRow,
} from "./TimelineWorkEntryRow";
import {
  sliceThoughtPreviewSource,
  thoughtPreviewMarkdown,
  toolGroupSummaryIconName,
  workEntryIconName,
} from "./TimelineWorkEntryRow.logic";
import {
  formatLiveWorkGroupDurationNow,
  formatWorkGroupDuration,
  formatWorkingTimerNow,
} from "./TimelineWorkGroupRows.logic";
import { useMcpServerIcon } from "./McpServerIconsContext";
import {
  TimelineDisclosurePanel,
  useTimelineDisclosurePresence,
  useTimelineNodeDisclosure,
} from "./TimelineDisclosurePanel";
import { workGroupDisclosureId } from "./timelineDisclosureStore";
import { useBottomBoundaryCollapseRegistration } from "./useBottomBoundaryCollapse";

function FlatActivityCommentaryRow({
  item,
  listRowKey,
}: {
  readonly item: FlatActivityCommentaryItem;
  readonly listRowKey: string;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const liveText = useAssistantMessageText(
    item.message.streaming ? ctx.threadRef : null,
    item.projectedItem?.item.id,
  );
  const text = liveText ?? item.message.text;
  if (!item.message.streaming && text.trim().length === 0) return null;
  const readAloudId = `${ctx.routeThreadKey}:${item.message.id}`;

  return (
    <div
      className="min-w-0 px-1 py-1"
      data-commentary-inline="true"
      data-message-id={item.message.id}
      data-message-role="assistant"
    >
      <div
        data-thread-find-text="true"
        ref={readAloudHighlightRoot(readAloudId)}
        onMouseMove={(event) => hoverReadAloudWord(readAloudId, event.nativeEvent)}
        onMouseLeave={() => clearReadAloudHover(readAloudId)}
        onClick={(event) => {
          const reading = jumpReadAloudOnClick(readAloudId, text, event.nativeEvent);
          if (reading) {
            void reading.then(() => toastReadAloudError(readAloudId, gt`Could not read aloud`));
          }
        }}
      >
        <AssistantCitationSource
          messageId={item.message.id}
          {...(ctx.threadRef ? { threadRef: ctx.threadRef } : {})}
          itemKey={listRowKey}
          request={ctx.citationRequest}
          listRef={ctx.listRef}
        >
          <ChatMarkdown
            text={text}
            renderInsights
            previewMarkdownFences
            cwd={ctx.markdownCwd}
            agentDirectories={() =>
              ctx.threadRef && item.projectedItem && ctx.markdownCwd
                ? agentWorkingDirectories(
                    readThreadTurnItems(ctx.threadRef),
                    item.projectedItem,
                    ctx.markdownCwd,
                  )
                : []
            }
            threadRef={ctx.threadRef ?? undefined}
            isStreaming={Boolean(item.message.streaming)}
            streamingId={item.message.id}
            lineBreaks={shouldPreserveAssistantLineBreaks(text)}
            skills={ctx.skills}
            headingLevelOffset={MESSAGE_HEADING_LEVEL}
            onUseArtifactTemplate={ctx.onUseArtifactTemplate}
            onRunShellCommand={ctx.onRunShellCommand}
            onImageExpand={ctx.onImageExpand}
          />
        </AssistantCitationSource>
      </div>
    </div>
  );
}

export const WorkGroupSection = memo(function WorkGroupSection({
  anchorKey,
  groupedEntries,
  flatBlockItems,
  isExpandedToolGroup,
  flatActivityBlock = false,
  displayLabel,
}: {
  anchorKey: string;
  groupedEntries: Extract<MessagesTimelineRow, { kind: "work" }>["groupedEntries"];
  flatBlockItems?: Extract<MessagesTimelineRow, { kind: "work" }>["flatBlockItems"];
  isExpandedToolGroup: boolean;
  flatActivityBlock?: boolean | undefined;
  displayLabel?: string | undefined;
}) {
  const { workspaceRoot, routeThreadKey, canOperateThread } = use(TimelineRowCtx);
  const gt = useGT();
  const nonEmptyEntries = groupedEntries.filter(
    (entry) => entry.itemType !== "reasoning" || workEntryIsVisibleInGroup(entry),
  );
  const nonEmptyBlockItems: ReadonlyArray<FlatActivityBlockItem> = flatBlockItems
    ? flatBlockItems.filter((item) =>
        item.kind === "work"
          ? item.entry.itemType !== "reasoning" || workEntryIsVisibleInGroup(item.entry)
          : item.message.streaming || item.message.text.trim().length > 0,
      )
    : nonEmptyEntries.map((entry) => ({ kind: "work" as const, entry }));

  if (nonEmptyBlockItems.length === 0) return null;
  if (
    isExpandedToolGroup &&
    (!flatActivityBlock || (nonEmptyBlockItems.length === 1 && nonEmptyEntries.length === 1)) &&
    nonEmptyEntries.every((entry) => entry.itemType === "reasoning")
  ) {
    if (flatActivityBlock) {
      return (
        <div
          className="ms-3.5 overflow-clip border-s border-border/60 ps-2 pt-0.5 pb-0"
          data-commentary-activity-block
          data-work-entry-id={nonEmptyEntries[0]?.id}
        >
          <ReasoningTraceContent entries={nonEmptyEntries} flatBlock />
        </div>
      );
    }
    return <ReasoningTraceContent entries={nonEmptyEntries} />;
  }
  if (isExpandedToolGroup) {
    const renderSpecialEntry = (entry: (typeof nonEmptyEntries)[number]) =>
      entry.itemType === "reasoning" ||
      entry.questionAnswer !== undefined ||
      entry.itemType === "notification" ||
      entry.projectedItem?.item.type === "thread_created" ? (
        <SimpleWorkEntryRow
          key={entry.id}
          workEntry={entry}
          workspaceRoot={workspaceRoot}
          groupAnchorKey={anchorKey}
        />
      ) : null;

    return (
      <ToolCardGroup
        key={`${routeThreadKey}:${anchorKey}`}
        id={anchorKey}
        anchorKey={anchorKey}
        entries={nonEmptyEntries}
        groupedEntries={groupedEntries}
        flatBlockItems={flatActivityBlock ? nonEmptyBlockItems : undefined}
        flatActivityBlock={flatActivityBlock}
        summary={gt`Tool calls`}
        density="regular"
        workspaceRoot={workspaceRoot}
        readOnly={!canOperateThread}
        renderSpecialEntry={renderSpecialEntry}
        renderCommentaryItem={
          flatActivityBlock
            ? (item) => (
                <FlatActivityCommentaryRow key={item.id} item={item} listRowKey={anchorKey} />
              )
            : undefined
        }
      />
    );
  }

  return (
    <section aria-label={gt`Activity`}>
      {nonEmptyEntries.map((workEntry) => (
        <SimpleWorkEntryRow
          key={workEntry.id}
          workEntry={workEntry}
          workspaceRoot={workspaceRoot}
          displayLabel={displayLabel}
          groupAnchorKey={anchorKey}
        />
      ))}
    </section>
  );
});

function WorkingTimer({ createdAt }: { createdAt: string }) {
  const m = useMessages();
  const { activeThreadEnvironmentId } = use(TimelineRowCtx);
  return (
    <span
      ref={tickTextContent(
        () => formatWorkingTimerNow(createdAt, activeThreadEnvironmentId, m),
        true,
      )}
      className="tabular-nums"
    />
  );
}

function WorkDisclosure({
  expanded,
  onToggle,
  agents,
  label,
}: {
  expanded: boolean;
  onToggle: () => void;
  agents: Extract<TimelineRow, { kind: "working" }>["agents"];
  label: ReactNode;
}) {
  const gt = useGT();
  const count = agents?.running ?? 0;
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
  return (
    <button
      type="button"
      aria-expanded={expanded}
      data-scroll-anchor-ignore
      onClick={onToggle}
      className="flex min-w-0 cursor-pointer select-none items-center gap-1 rounded-md px-1 text-sm leading-6 text-muted-foreground tabular-nums transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
    >
      <span>
        {label}
        {!expanded && count > 0 ? (
          <>
            {" "}
            ·{" "}
            {gt`${plural({ count }, { one: part`${{ count }} active agent`, other: part`${{ count }} active agents` })}`}
          </>
        ) : null}
      </span>
      <Chevron className="size-3.5 shrink-0" />
    </button>
  );
}

export function WorkingTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "working" }> }) {
  const { onToggleWorkGroup } = use(TimelineRowCtx);
  const { isCompacting, isPreparingWorktree, backgroundWorktreeSetup } =
    use(TimelineRowActivityCtx);
  const compacting = row.compacting === true || isCompacting;
  const shimmer = isPreparingWorktree || compacting;
  const label = isPreparingWorktree ? (
    <T>Setting up worktree…</T>
  ) : compacting ? (
    <CompactingLabel createdAt={row.createdAt} />
  ) : row.createdAt ? (
    <T>
      Working for <WorkingTimer createdAt={row.createdAt} />
    </T>
  ) : (
    <T>Working...</T>
  );
  const agents = row.agents;
  return (
    <div className="border-b border-border/60 pb-1.5 pt-1">
      <div
        className={cn(
          "flex min-w-0 gap-2 text-sm leading-relaxed text-muted-foreground tabular-nums",
          agents ? "min-h-6 items-center" : "h-6 items-baseline px-1",
        )}
      >
        {agents ? (
          <WorkDisclosure
            label={label}
            expanded={agents.expanded}
            agents={agents}
            onToggle={() => onToggleWorkGroup(agents.groupId, row.id)}
          />
        ) : (
          <span
            ref={shimmer ? observeVisibleAnimation : undefined}
            className="relative shrink-0 overflow-hidden whitespace-nowrap"
          >
            {label}
            {shimmer ? <ActivityShimmerOverlay>{label}</ActivityShimmerOverlay> : null}
          </span>
        )}
        {backgroundWorktreeSetup ? (
          <BackgroundWorktreeSetupChip snapshot={backgroundWorktreeSetup} />
        ) : null}
      </div>
    </div>
  );
}

function BackgroundWorktreeSetupChip({ snapshot }: { snapshot: WorktreeSetupSnapshot }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const terminalId = snapshot.setupScript?.terminalId ?? null;
  const openTerminal = ctx.onOpenWorktreeSetupTerminal;
  const onOpenTerminal = openTerminal && terminalId ? () => openTerminal(terminalId) : null;
  const scriptName = snapshot.setupScript?.name ?? gt`Setup script`;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="ghost-muted"
            size="micro"
            className="ml-auto min-w-0 shrink-0"
            aria-label={gt`Background setup is still running: ${{ scriptName }}. Show setup progress.`}
          />
        }
      >
        <Spinner className="size-3 shrink-0" />
        <span className="truncate">
          <T>Background setup</T>
        </span>
      </PopoverTrigger>
      <PopoverPopup side="bottom" align="end" width="lg" padding="compact">
        <WorktreeSetupCard
          snapshot={snapshot}
          embedded
          onCancel={null}
          onWorkLocally={null}
          onOpenTerminal={onOpenTerminal}
        />
      </PopoverPopup>
    </Popover>
  );
}

function CompactingLabel({ createdAt }: { createdAt: string | null }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <Minimize2Icon aria-hidden="true" className="size-3" />
      {createdAt ? (
        <span>
          <T>
            Compacting for <WorkingTimer createdAt={createdAt} />
          </T>
        </span>
      ) : (
        <T>Compacting…</T>
      )}
    </span>
  );
}

function useGroupRowDisclosure(input: {
  readonly open: boolean;
  readonly resetKey: string;
  readonly id: string;
  readonly label: string;
  readonly level: number;
  readonly headerRowId: string;
  readonly collapse: () => void;
}) {
  const headerRef = useRef<HTMLButtonElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const bodyDomId = useId();
  const presence = useTimelineDisclosurePresence(input.open, {
    resetKey: input.resetKey,
    panelRef: bodyRef,
  });
  useBottomBoundaryCollapseRegistration({
    id: input.id,
    label: input.label,
    level: input.level,
    expanded: input.open,
    bodyDomId,
    headerRef,
    bodyRef,
    headerRowId: input.headerRowId,
    collapse: input.collapse,
  });
  return { headerRef, bodyRef, bodyDomId, presence };
}

export function ThinkingTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "thinking" }> }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const m = useMessages();
  const { isCompacting, isPreparingWorktree, providerStartingLabel, providerStarting } =
    use(TimelineRowActivityCtx);
  const { groupId } = row;
  const visible = !isPreparingWorktree && !isCompacting;
  const disclosure = useTimelineNodeDisclosure({
    nodeId: workGroupDisclosureId(groupId ?? row.id),
    defaultExpanded: row.expanded === true,
    anchorKey: row.id,
  });
  const expanded = visible && groupId !== undefined && disclosure.expanded;
  const labelText =
    (providerStartingLabel === null ? null : m(providerStartingLabel)) ?? row.label ?? gt`Thinking`;
  const { headerRef, bodyDomId, presence } = useGroupRowDisclosure({
    open: expanded,
    resetKey: `${groupId ?? row.id}\0${disclosure.policySignature}`,
    id: groupId ?? row.id,
    label: labelText,
    level: 1,
    headerRowId: row.id,
    collapse: () => {
      if (groupId !== undefined && disclosure.expanded) {
        disclosure.toggle({ preservePosition: false });
      }
    },
  });
  if (!visible) return null;
  // A failed group keeps this disclosure while an approval waits, but nothing is thinking then.
  const live = ctx.pendingApprovals.size === 0;
  const activity = (
    <LiveActivityRow
      label={labelText}
      iconName="brain"
      iconNode={
        providerStarting === null ? undefined : (
          <ProviderStartingIcon
            environmentId={ctx.activeThreadEnvironmentId ?? null}
            instanceId={providerStarting.instanceId}
            driver={providerStarting.driver}
          />
        )
      }
      active={live}
      shimmer={live}
    />
  );
  if (groupId === undefined) return activity;
  return (
    <div className="flex min-w-0 flex-col">
      <button
        ref={headerRef}
        type="button"
        className="group/live-work flex min-h-6 w-full max-w-full cursor-pointer items-center rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
        aria-expanded={disclosure.expanded}
        aria-controls={presence.shouldRenderContent ? bodyDomId : undefined}
        data-bottom-collapse-header={groupId}
        onClick={() => disclosure.toggle()}
      >
        {activity}
      </button>
      <TimelineDisclosurePanel id={bodyDomId} presence={presence}>
        <WorkGroupSection
          anchorKey={row.id}
          groupedEntries={row.groupedEntries ?? []}
          flatBlockItems={row.flatBlockItems}
          isExpandedToolGroup
          flatActivityBlock={row.flatActivityBlock}
        />
      </TimelineDisclosurePanel>
    </div>
  );
}

function LiveWorkGroupDuration({
  startedAt,
  active,
}: {
  readonly startedAt: string;
  readonly active: boolean;
}) {
  const { activeThreadEnvironmentId } = use(TimelineRowCtx);
  const m = useMessages();
  return (
    <span
      aria-hidden="true"
      data-work-group-duration
      ref={tickTextContent(
        (nowMs) => formatLiveWorkGroupDurationNow(startedAt, activeThreadEnvironmentId, nowMs, m),
        active,
      )}
      className="shrink-0 text-muted-foreground/75 tabular-nums empty:hidden"
    />
  );
}

function LiveActivityRow({
  label,
  iconName,
  iconNode,
  toolIcon,
  failed = false,
  active = false,
  shimmer = false,
  startedAt,
  expanded,
}: {
  label: ReactNode;
  iconName?: WorkEntryIconName;
  /** Replaces the named icon. */
  iconNode?: ReactNode;
  toolIcon?: ToolActivityIcon | undefined;
  failed?: boolean;
  active?: boolean;
  shimmer?: boolean;
  startedAt?: string | undefined;
  expanded?: boolean | undefined;
}) {
  const animated = active && !failed;
  const showShimmer = animated && shimmer;
  const hasDisclosureTrailing = startedAt !== undefined || expanded !== undefined;
  const contentBox = (
    <div
      ref={animated ? observeVisibleAnimation : undefined}
      className={cn(
        "relative min-h-6 min-w-0 overflow-hidden rounded-md text-sm leading-6",
        !hasDisclosureTrailing && "w-fit max-w-full",
      )}
    >
      <LiveActivityContent
        label={label}
        iconName={iconName}
        iconNode={iconNode}
        toolIcon={toolIcon}
        failed={failed}
        announceFailure={failed}
        active={animated && !shimmer}
      />
      {showShimmer ? (
        <ActivityShimmerOverlay>
          <LiveActivityContent
            label={label}
            iconName={iconName}
            iconNode={iconNode}
            toolIcon={toolIcon}
            highlighted
          />
        </ActivityShimmerOverlay>
      ) : null}
    </div>
  );
  if (!hasDisclosureTrailing) return contentBox;
  return (
    <div className="inline-flex max-w-full min-w-0 items-center gap-1 text-sm leading-6">
      {contentBox}
      {startedAt ? <LiveWorkGroupDuration startedAt={startedAt} active={animated} /> : null}
      {expanded !== undefined ? (
        <ChevronRightIcon
          aria-hidden="true"
          className={cn(
            "size-3 shrink-0 text-muted-foreground/60 transition-transform duration-200 ease-out group-hover/live-work:text-foreground/80 motion-reduce:transition-none",
            expanded && "rotate-90",
          )}
        />
      ) : null}
    </div>
  );
}

function LiveActivityContent({
  label,
  iconName,
  iconNode,
  toolIcon,
  failed = false,
  announceFailure = false,
  active = false,
  highlighted = false,
}: {
  label: ReactNode;
  iconName: WorkEntryIconName | undefined;
  iconNode?: ReactNode;
  toolIcon?: ToolActivityIcon | undefined;
  failed?: boolean;
  announceFailure?: boolean;
  active?: boolean;
  highlighted?: boolean;
}) {
  const gt = useGT();
  const showTrailingFailureMark =
    failed && iconName !== undefined && !toolIconAcceptsTint(toolIcon);

  return (
    <WorkLogRow
      icon={
        iconName ? (
          <span
            className={cn(
              "flex size-4 items-center justify-center",
              failed
                ? failedToolIconClassName
                : highlighted
                  ? "text-foreground"
                  : "text-icon-muted",
            )}
            role={announceFailure ? "img" : undefined}
            aria-label={announceFailure ? gt`Tool call failed` : undefined}
          >
            {iconNode ? (
              <span className={cn("flex", !highlighted && "opacity-70")}>{iconNode}</span>
            ) : (
              <ToolActivityIconView
                icon={toolIcon}
                fallbackName={iconName}
                className="block size-4 shrink-0 stroke-2"
                muted={!highlighted && !failed}
              />
            )}
          </span>
        ) : null
      }
      label={
        <span
          className={cn(
            "block truncate",
            highlighted && "text-foreground",
            active && "live-tool-shine",
          )}
        >
          {label}
        </span>
      }
      trailing={
        showTrailingFailureMark ? (
          <XIcon aria-hidden className={cn("size-3 shrink-0", failedToolIconClassName)} />
        ) : null
      }
    />
  );
}

export function LiveWorkEntryTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "work-live" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const serverIcon = useMcpServerIcon(row.entry.toolSource?.key);
  const gt = useGT();
  const m = useMessages();
  const threadTarget = useThreadReadTarget(
    row.entry,
    ctx.activeThreadEnvironmentId,
    ctx.threadRef !== null,
  );
  const label = liveWorkEntryLabel(row.entry, ctx.workspaceRoot, row.active, m, ctx.windowsHost);
  const threadLabel = threadReadLabel(label, row.entry, threadTarget, m);

  const item = row.entry.projectedItem?.item;
  const pendingApproval =
    item?.type === "approval_request" ? ctx.pendingApprovals.get(item.requestId) : undefined;
  const disclosure = useTimelineNodeDisclosure({
    nodeId: workGroupDisclosureId(row.groupId),
    defaultExpanded: row.expanded,
    anchorKey: row.id,
  });
  const { headerRef, bodyDomId, presence } = useGroupRowDisclosure({
    open: pendingApproval === undefined && disclosure.expanded,
    resetKey: `${row.groupId}\0${disclosure.policySignature}`,
    id: row.groupId,
    label: threadLabel?.text ?? label,
    level: 1,
    headerRowId: row.id,
    collapse: () => {
      if (disclosure.expanded) {
        disclosure.toggle({ preservePosition: false });
      }
    },
  });
  if (pendingApproval) return <TimelinePendingApprovalRow approval={pendingApproval} />;

  const failed = workEntryDisplayIndicatesToolFailure(row.entry);
  const thoughtLine =
    row.thought && !disclosure.expanded
      ? liveThoughtLine(sliceThoughtPreviewSource(row.thought.detail ?? ""))
      : "";
  const thoughtIsStatus = thoughtLine !== "" && row.entry === row.thought;

  return (
    <div className="flex min-w-0 flex-col">
      <button
        ref={headerRef}
        type="button"
        className={cn(
          "group/live-work flex w-full max-w-full cursor-pointer rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
          thoughtLine ? "flex-col items-start" : "min-h-6 items-center",
        )}
        aria-label={
          failed
            ? gt`${{ label: `${thoughtLine ? `${thoughtLine} ` : ""}${threadLabel?.text ?? label}` }}, tool call failed`
            : undefined
        }
        aria-expanded={disclosure.expanded}
        aria-controls={presence.shouldRenderContent ? bodyDomId : undefined}
        data-bottom-collapse-header={row.groupId}
        onClick={() => disclosure.toggle()}
      >
        {thoughtLine ? (
          <WorkLogRow
            icon={
              <span className="flex size-4 items-center justify-center text-icon-muted">
                <ToolActivityIconView
                  icon={undefined}
                  fallbackName="brain"
                  className="block size-4 shrink-0 stroke-2"
                  muted
                />
              </span>
            }
            label={
              <span className="line-clamp-4">
                <ChatMarkdown
                  inline
                  text={escapeAsterisksOutsideMath(thoughtLine)}
                  cwd={ctx.markdownCwd}
                  parseRawHtml={false}
                  extensions={thoughtPreviewMarkdown(gt`Thought`, "text")}
                />
              </span>
            }
            wrapLabel
          />
        ) : null}
        <LiveActivityRow
          label={
            thoughtIsStatus ? (
              row.active ? (
                gt`Thinking`
              ) : (
                gt`Thought`
              )
            ) : row.entry.itemType === "reasoning" ? (
              <ChatMarkdown
                inline
                text={sliceThoughtPreviewSource(row.entry.detail ?? label)}
                cwd={ctx.markdownCwd}
                parseRawHtml={false}
                extensions={
                  row.active
                    ? thoughtPreviewMarkdown(gt`Thinking`)
                    : thoughtPreviewMarkdown(gt`Thought`)
                }
              />
            ) : threadLabel ? (
              <ThreadReadLabel label={threadLabel} linked={false} />
            ) : (
              label
            )
          }
          iconName={workEntryIconName(row.entry, m)}
          toolIcon={row.entry.toolIcon ?? row.entry.toolSource?.icon ?? serverIcon}
          failed={failed}
          active={row.active}
          startedAt={row.startedAt ?? row.createdAt}
          expanded={disclosure.expanded}
        />
      </button>
      <TimelineDisclosurePanel id={bodyDomId} presence={presence}>
        <WorkGroupSection
          anchorKey={row.id}
          groupedEntries={row.groupedEntries}
          flatBlockItems={row.flatBlockItems}
          isExpandedToolGroup
          flatActivityBlock={row.flatActivityBlock}
        />
      </TimelineDisclosurePanel>
    </div>
  );
}

export function WorkGroupToggleTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "work-toggle" }>;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const serverIcon = useMcpServerIcon(row.toolSourceKey);
  const disclosure = useTimelineNodeDisclosure({
    nodeId: workGroupDisclosureId(row.groupId),
    defaultExpanded: row.expanded,
    anchorKey: row.id,
  });
  const { headerRef, bodyDomId, presence } = useGroupRowDisclosure({
    open: disclosure.expanded,
    resetKey: `${row.groupId}\0${disclosure.policySignature}`,
    id: row.groupId,
    label: row.summary,
    level: 1,
    headerRowId: row.id,
    collapse: () => {
      if (disclosure.expanded) {
        disclosure.toggle({ preservePosition: false });
      }
    },
  });
  const commentaryOnly =
    (row.hiddenEntryIds?.length ?? 0) === 0 && (row.foldedCommentaries?.length ?? 0) > 0;
  return (
    <div className="flex min-w-0 flex-col">
      <WorkGroupHeader
        buttonRef={headerRef}
        controlsId={presence.shouldRenderContent ? bodyDomId : undefined}
        label={
          row.deferredWorkItemIds && !disclosure.expanded
            ? `${row.summary} · ${gt`Load more`}`
            : row.summary
        }
        iconName={
          commentaryOnly
            ? "message-circle"
            : (row.toolSurface ?? toolGroupSummaryIconName(row.summaryKind))
        }
        toolIcon={row.toolIcon ?? serverIcon}
        failed={row.hasFailure}
        expanded={disclosure.expanded}
        createdAt={row.createdAt}
        durationMs={row.durationMs}
        timestampFormat={ctx.timestampFormat}
        collapseId={row.groupId}
        onToggle={() => disclosure.toggle()}
      />
      <TimelineDisclosurePanel id={bodyDomId} presence={presence}>
        <WorkGroupSection
          anchorKey={row.id}
          groupedEntries={row.groupedEntries ?? []}
          flatBlockItems={row.flatBlockItems}
          isExpandedToolGroup
          flatActivityBlock={row.flatActivityBlock}
        />
        {disclosure.expanded && row.deferredWorkItemIds ? (
          <DeferredWorkHistory itemIds={row.deferredWorkItemIds} />
        ) : null}
      </TimelineDisclosurePanel>
    </div>
  );
}

function WorkGroupHeader({
  buttonRef,
  controlsId,
  label,
  iconName,
  toolIcon,
  failed,
  expanded,
  createdAt,
  durationMs,
  timestampFormat,
  collapseId,
  onToggle,
}: {
  buttonRef?: Ref<HTMLButtonElement> | undefined;
  controlsId?: string | undefined;
  label: string;
  iconName: WorkEntryIconName;
  toolIcon?: ToolActivityIcon | undefined;
  failed?: boolean | undefined;
  expanded: boolean;
  createdAt: string;
  durationMs?: number | undefined;
  timestampFormat: TimestampFormat;
  collapseId: string;
  onToggle: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const durationLabel = formatWorkGroupDuration(durationMs, m);
  return (
    <WorkLogButton
      ref={buttonRef}
      aria-label={failed ? gt`${{ label }}, tool call failed` : label}
      aria-expanded={expanded}
      aria-controls={controlsId}
      data-bottom-collapse-header={collapseId}
      onClick={onToggle}
      icon={
        <ToolActivityIconView
          icon={toolIcon}
          fallbackName={iconName}
          className="size-3.5 shrink-0 stroke-2 text-icon-muted"
          muted
        />
      }
      label={
        <span className="inline-flex max-w-full min-w-0 items-center gap-1">
          <span className="min-w-0 truncate">{label}</span>
          {durationLabel ? (
            <span
              data-work-group-duration
              className="shrink-0 text-muted-foreground/75 tabular-nums"
            >
              {` · ${durationLabel}`}
            </span>
          ) : null}
          <ChevronRightIcon
            aria-hidden="true"
            className={cn(
              "size-3 shrink-0 text-muted-foreground/60 transition-transform duration-200 ease-out group-hover/timeline-row:text-foreground/80 motion-reduce:transition-none",
              expanded && "rotate-90",
            )}
          />
        </span>
      }
      trailing={<TimelineRowTimestamp createdAt={createdAt} timestampFormat={timestampFormat} />}
    />
  );
}
