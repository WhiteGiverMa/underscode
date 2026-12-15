import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { notificationChildThreadId } from "@t3tools/client-runtime/state/thread-execution";
import {
  summarizeToolGroup,
  type ToolGroupSummaryKind,
} from "@t3tools/client-runtime/work-log/presentation";
import { part, plural, useGT, useLocale, useMessages } from "gt-react";
import { ArrowUpDownIcon, BrainIcon, ChevronRightIcon, HammerIcon } from "lucide-react";
import { Fragment, memo, use, useId, useRef, type ReactNode, type RefObject } from "react";
import type { MessageResolver } from "../../i18n/messages";
import { tickTextContent } from "~/lib/tickTextContent";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import ChatMarkdown from "../ChatMarkdown";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { liveWorkEntryLabel, workEntryDisplayLabel } from "./MessagesTimeline.logic";
import { AssistantTimelineRow } from "./TimelineAssistantRows";
import { DeferredWorkHistory } from "./TimelineDeferredWork";
import {
  formatHopDurationSec,
  formatHopTokens,
  formatHopTps,
  formatHopUsd,
  estimateStreamingTokens,
  type TimelineRequestHopBodyBlock,
  type TimelineRequestHopRowData,
  type TimelineRequestHopThought,
  type TimelineRequestHopUsage,
  type TimelineRequestTurnGroupRowData,
} from "./TimelineRequestHop.logic";
import { MESSAGE_HEADING_LEVEL, TimelineRowTimestamp } from "./TimelineRowParts";
import { ToolActivityIconView, type WorkEntryIconName } from "./TimelineToolActivityIcon";
import { TimelineToolCard, ToolCardGroup } from "./TimelineToolCard";
import { toolGroupSummaryIconName, workEntryIconName } from "./TimelineWorkEntryRow.logic";
import { SubagentNotificationLink } from "./V2LifecycleRow";
import {
  requestHopCardDisclosureId,
  requestHopFooterDisclosureId,
  requestTurnGroupDisclosureId,
  workEntryDisclosureId,
} from "./timelineDisclosureStore";
import {
  TimelineRowActivityCtx,
  TimelineRowCtx,
  type TimelineWorkEntry,
  type TimelineDisclosureToggleOptions,
} from "./timelineRowContext";
import { usageCostPrefix } from "./timelineUsageLedger";
import { useBottomBoundaryCollapseRegistration } from "./useBottomBoundaryCollapse";
import {
  TimelineDisclosurePanel,
  useTimelineDisclosurePresence,
  useTimelineNodeDisclosure,
} from "./TimelineDisclosurePanel";

type SemanticChannel = "ctx" | "read" | "write" | "out" | "cost" | "tps" | "miss";

function useRequestHopAccordion(
  nodeId: string,
  anchorId: string,
  options: {
    readonly revealNonce?: number | undefined;
    readonly defaultExpanded?: boolean | undefined;
    readonly panelRef?: RefObject<HTMLDivElement | null> | undefined;
  } = {},
) {
  const {
    expanded: open,
    policySignature,
    toggle: rawToggle,
  } = useTimelineNodeDisclosure({
    nodeId,
    defaultExpanded: options.defaultExpanded ?? false,
    anchorKey: anchorId,
    revealNonce: options.revealNonce,
  });

  const presence = useTimelineDisclosurePresence(open, {
    resetKey: `${nodeId}\0${policySignature}`,
    panelRef: options.panelRef,
  });

  const toggle = (canExpand: boolean, toggleOptions?: TimelineDisclosureToggleOptions) => {
    if (!canExpand) return;
    rawToggle(toggleOptions);
  };

  return { open, presence, toggle };
}

function SemanticToken({
  channel,
  label,
  value,
  pct,
  tight = false,
  tooltip,
}: {
  readonly channel: SemanticChannel;
  readonly label: string;
  readonly value: string;
  readonly pct?: string;
  readonly tight?: boolean;
  readonly tooltip?: string;
}) {
  const token = (
    <span
      data-hop-channel={channel}
      className={cn(
        "inline-flex items-baseline whitespace-nowrap tabular-nums",
        tight ? "gap-px" : "request-hop-token-gap",
      )}
    >
      <span className="request-hop-k">{label}</span>
      <span className="request-hop-v">{value}</span>
      {pct ? <span className="request-hop-pct">{pct}</span> : null}
    </span>
  );
  if (!tooltip) return token;
  return <SharedTooltipTrigger label={tooltip} render={token} />;
}

function RequestHopToolIcon({
  entry,
  fallbackName,
}: {
  readonly entry?: TimelineWorkEntry | undefined;
  readonly fallbackName: WorkEntryIconName;
}) {
  return (
    <ToolActivityIconView
      icon={entry?.toolIcon ?? entry?.toolSource?.icon}
      fallbackName={entry === undefined ? fallbackName : workEntryIconName(entry)}
      className="request-hop-tool-icon request-hop-tool-icon-svg size-3.5 shrink-0 stroke-2"
      muted
    />
  );
}

function RequestHopSummaryMeta({ children }: { readonly children: ReactNode }) {
  return (
    <span className="request-hop-summary-meta ms-auto inline-flex shrink-0 items-center gap-1.25 whitespace-nowrap tabular-nums">
      <span aria-hidden="true">·</span>
      {children}
    </span>
  );
}

function RequestHopThoughtRow({
  listRowKey,
  thought,
  usage,
  defaultExpanded,
}: {
  readonly listRowKey: string;
  readonly thought: TimelineRequestHopThought;
  readonly usage: TimelineRequestHopUsage | null;
  readonly defaultExpanded: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const { isWorking, latestRunId } = use(TimelineRowActivityCtx);
  const gt = useGT();
  const headerRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const bodyDomId = useId();
  const canExpand = thought.body.length > 0;
  const { open, presence, toggle } = useRequestHopAccordion(
    workEntryDisclosureId(thought.id),
    listRowKey,
    {
      defaultExpanded,
      panelRef: bodyRef,
    },
  );

  const reasoningTokens =
    usage !== null ? usage.reasoningTokens : thought.streaming ? thought.estimatedTokens : 0;
  const expandedTitle = gt({ context: "thinking process header when expanded" })`Thinking process`;
  const thinkBadgeLabel = gt({ context: "thinking tokens prefix badge" })`Think`;
  useBottomBoundaryCollapseRegistration({
    id: `hop-thought:${thought.id}`,
    label: thought.heading ?? expandedTitle,
    level: 2,
    expanded: canExpand && open,
    bodyDomId,
    headerRef,
    bodyRef,
    collapse: () => toggle(canExpand, { preservePosition: false }),
  });

  return (
    <div className="flex flex-col">
      <button
        ref={headerRef}
        type="button"
        disabled={!canExpand}
        aria-expanded={canExpand ? open : undefined}
        aria-controls={canExpand && presence.shouldRenderContent ? bodyDomId : undefined}
        data-bottom-collapse-header={`hop-thought:${thought.id}`}
        data-expandable={canExpand ? "true" : undefined}
        onClick={() => toggle(canExpand)}
        className={cn(
          "request-hop-item flex items-center justify-between gap-2.5 px-1.5 py-0.5 text-left transition-colors duration-150",
          canExpand ? "cursor-pointer" : "cursor-default",
        )}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <BrainIcon aria-hidden="true" className="request-hop-thought-icon size-3.5 shrink-0" />
          {thought.heading !== null ? (
            <span className="request-hop-thought-heading truncate">{thought.heading}</span>
          ) : open ? (
            <span className="request-hop-thought-title truncate">{expandedTitle}</span>
          ) : (
            <span className="request-hop-thought-preview truncate">
              {thought.previewLine || expandedTitle}
            </span>
          )}
        </span>
        <span className="inline-flex shrink-0 items-center gap-1.75">
          {reasoningTokens > 0 ? (
            <span className="request-hop-think-badge inline-flex items-baseline gap-0.75 whitespace-nowrap tabular-nums">
              <span>{thinkBadgeLabel}</span>
              <span>{formatHopTokens(reasoningTokens)}</span>
            </span>
          ) : null}
          {canExpand ? (
            <ChevronRightIcon
              aria-hidden="true"
              data-open={open ? "true" : undefined}
              className="request-hop-chevron size-3 shrink-0"
            />
          ) : null}
        </span>
      </button>
      {canExpand ? (
        <TimelineDisclosurePanel id={bodyDomId} presence={presence}>
          <div className="request-hop-thought-body ms-3 mt-0.5 mb-1 ps-2.5 select-text">
            <ChatMarkdown
              className="text-inherit"
              text={thought.body}
              cwd={ctx.markdownCwd}
              threadRef={ctx.threadRef ?? undefined}
              skills={ctx.skills}
              isStreaming={
                isWorking &&
                thought.streaming &&
                thought.entries.some((entry) => entry.runId === latestRunId)
              }
              streamingId={thought.id}
              headingLevelOffset={MESSAGE_HEADING_LEVEL}
              onUseArtifactTemplate={ctx.onUseArtifactTemplate}
              onImageExpand={ctx.onImageExpand}
              lineBreaks
            />
          </div>
        </TimelineDisclosurePanel>
      ) : null}
    </div>
  );
}

function RequestHopToolRow({
  listRowKey,
  workEntry,
}: {
  readonly listRowKey: string;
  readonly workEntry: TimelineWorkEntry;
}) {
  const ctx = use(TimelineRowCtx);
  const disclosureKey = workEntryDisclosureId(workEntry.id);
  return (
    <TimelineToolCard
      entry={workEntry}
      density="compact"
      disclosureKey={disclosureKey}
      defaultExpanded={false}
      readOnly={!ctx.canOperateThread}
      groupAnchorKey={listRowKey}
    />
  );
}

function RequestHopUngroupedEntryRow({
  listRowKey,
  workEntry,
}: {
  readonly listRowKey: string;
  readonly workEntry: TimelineWorkEntry;
}) {
  const ctx = use(TimelineRowCtx);
  const item = workEntry.projectedItem?.item;
  const childThreadId =
    item?.type === "notification" ? notificationChildThreadId(item.source) : undefined;
  const row = <RequestHopToolRow listRowKey={listRowKey} workEntry={workEntry} />;
  if (item?.type === "notification" && childThreadId !== undefined) {
    return (
      <SubagentNotificationLink
        parentRef={scopeThreadRef(ctx.activeThreadEnvironmentId, item.threadId)}
        childThreadId={childThreadId}
        taskIds={item.source.kind === "delegated_task" ? item.source.taskIds : undefined}
        outcome={item.outcome}
        createdAt={workEntry.createdAt}
        timestampFormat={ctx.timestampFormat}
        onOpenThread={ctx.onOpenThread}
        fallback={row}
      />
    );
  }
  return row;
}

function RequestHopToolGroupRow({
  listRowKey,
  block,
}: {
  readonly listRowKey: string;
  readonly block: Extract<TimelineRequestHopBodyBlock, { kind: "tool-group" }>;
}) {
  const ctx = use(TimelineRowCtx);
  if (block.entries.length <= 1) {
    const entry = block.entries[0];
    return entry ? <RequestHopUngroupedEntryRow listRowKey={listRowKey} workEntry={entry} /> : null;
  }

  return (
    <ToolCardGroup
      id={block.id}
      anchorKey={listRowKey}
      entries={block.entries}
      summary={block.summary}
      density="compact"
      readOnly={!ctx.canOperateThread}
      renderSpecialEntry={(entry) => {
        const item = entry.projectedItem?.item;
        const childThreadId =
          item?.type === "notification" ? notificationChildThreadId(item.source) : undefined;
        if (item?.type === "notification" && childThreadId !== undefined) {
          return (
            <SubagentNotificationLink
              key={entry.id}
              parentRef={scopeThreadRef(ctx.activeThreadEnvironmentId, item.threadId)}
              childThreadId={childThreadId}
              taskIds={item.source.kind === "delegated_task" ? item.source.taskIds : undefined}
              outcome={item.outcome}
              createdAt={entry.createdAt}
              timestampFormat={ctx.timestampFormat}
              onOpenThread={ctx.onOpenThread}
              fallback={<RequestHopToolRow listRowKey={listRowKey} workEntry={entry} />}
            />
          );
        }
        return null;
      }}
    />
  );
}

function liveStreamEstimatedTokens(row: TimelineRequestHopRowData): number {
  const thoughtEst = row.thought?.estimatedTokens ?? 0;
  return thoughtEst + estimateStreamingTokens(row.reply?.message.text ?? "");
}

interface HopSummaryStage {
  readonly key: string;
  readonly icon: ReactNode;
  readonly label: string;
}

function deriveHopSummaryStages(input: {
  readonly row: TimelineRequestHopRowData;
  readonly workspaceRoot: string | undefined;
  readonly windowsHost: boolean | undefined;
  readonly resolve: MessageResolver;
  readonly thinkingLabel: string;
  readonly thoughtLabel: string;
}): ReadonlyArray<HopSummaryStage> {
  const { row, workspaceRoot, windowsHost, resolve, thinkingLabel, thoughtLabel } = input;
  // A partial span can cover many requests until the missing commentary restores their boundaries.
  if (row.deferredWorkItemIds) return [];
  const stages: HopSummaryStage[] = [];
  const hasToolBlock = row.blocks.some((block) => block.kind === "tool-group");
  let pendingToolEntries: TimelineWorkEntry[] = [];
  let pendingToolKind: ToolGroupSummaryKind | null = null;
  let pendingToolKey: string | null = null;

  const flushPendingTools = () => {
    if (pendingToolEntries.length === 0 || pendingToolKind === null || pendingToolKey === null) {
      pendingToolEntries = [];
      pendingToolKind = null;
      pendingToolKey = null;
      return;
    }
    const entries = pendingToolEntries;
    const summaryKind = pendingToolKind;
    const key = pendingToolKey;
    pendingToolEntries = [];
    pendingToolKind = null;
    pendingToolKey = null;

    const activeEntry = row.running
      ? entries.findLast((entry) => entry.toolLifecycleStatus === "inProgress")
      : undefined;
    if (activeEntry !== undefined) {
      stages.push({
        key,
        icon: (
          <RequestHopToolIcon entry={activeEntry} fallbackName={workEntryIconName(activeEntry)} />
        ),
        label: liveWorkEntryLabel(activeEntry, workspaceRoot, true, resolve, windowsHost),
      });
      return;
    }

    const single = entries.length === 1 ? entries[0] : undefined;
    const singleIsNotice =
      single !== undefined &&
      (single.itemType === "notification" ||
        single.itemType === "system_notice" ||
        single.projectedItem?.item.type === "notification" ||
        single.projectedItem?.item.type === "system_notice");
    const label = singleIsNotice
      ? workEntryDisplayLabel(single, workspaceRoot, resolve)
      : summarizeToolGroup(entries, resolve).summary;
    const icon = (
      <RequestHopToolIcon entry={single} fallbackName={toolGroupSummaryIconName(summaryKind)} />
    );
    stages.push({ key, icon, label });
  };

  for (const block of row.blocks) {
    if (block.kind === "tool-group") {
      const hasInProgress =
        row.running && block.entries.some((entry) => entry.toolLifecycleStatus === "inProgress");
      const canMergeWithPrevious =
        pendingToolKind !== null &&
        !hasInProgress &&
        !pendingToolEntries.some((entry) => entry.toolLifecycleStatus === "inProgress") &&
        pendingToolKind === block.summaryKind &&
        block.summaryKind !== "mixed" &&
        block.summaryKind !== "other" &&
        block.summaryKind !== "update";
      if (canMergeWithPrevious) {
        pendingToolEntries.push(...block.entries);
      } else {
        flushPendingTools();
        pendingToolEntries = [...block.entries];
        pendingToolKind = block.summaryKind;
        pendingToolKey = block.id;
      }
      continue;
    }

    flushPendingTools();
    const lead = row.running && block.streaming ? thinkingLabel : thoughtLabel;
    const detail = block.heading ?? (block.previewLine || null);
    const label = !hasToolBlock && detail !== null ? `${lead} · ${detail}` : lead;
    stages.push({
      key: block.id,
      icon: <BrainIcon aria-hidden="true" className="request-hop-thought-icon size-3.5 shrink-0" />,
      label,
    });
  }
  flushPendingTools();
  return stages;
}

function RequestHopFooter({
  row,
  listRowKey,
  hasBodyItems,
}: {
  readonly row: TimelineRequestHopRowData;
  readonly listRowKey: string;
  readonly hasBodyItems: boolean;
}) {
  const gt = useGT();
  const usage = row.usage;
  const canToggleDetail = !row.running && usage !== null;
  const {
    open: detailOpen,
    presence: detailPresence,
    toggle: toggleDetail,
  } = useRequestHopAccordion(requestHopFooterDisclosureId(row.id), listRowKey);

  const contextLabel = gt({ context: "per-request context input tokens label" })`Context`;
  const uncachedLabel = gt({ context: "uncached new input tokens label" })`Uncached`;
  const runningLabel = gt({ context: "request hop live status" })`Request in progress`;

  if (row.running) {
    const startMs = row.startedAtMs;
    const estTokens = liveStreamEstimatedTokens(row);
    return (
      <div className={cn(hasBodyItems && "request-hop-footer-divider")}>
        <div className="request-hop-foot-row flex w-full items-center justify-between gap-2.5 px-2.5 py-1 tabular-nums">
          <span className="request-hop-live-label inline-flex items-center gap-1.5 text-2xs">
            <span
              ref={observeVisibleAnimation}
              aria-hidden="true"
              className="request-hop-live-dot size-1.5 rounded-full animate-pulse"
            />
            <span>{runningLabel}</span>
          </span>
          <span className="ms-auto inline-flex shrink-0 items-center gap-2.75">
            {estTokens > 0 && startMs !== null ? (
              <span
                data-hop-channel="tps"
                className="request-hop-token-gap inline-flex items-baseline whitespace-nowrap"
              >
                <span className="request-hop-k">TPS</span>
                <span
                  ref={tickTextContent((nowMs) => {
                    const sec = Math.max(0.5, (nowMs - startMs) / 1_000);
                    return (estTokens / sec).toFixed(1);
                  }, true)}
                  className="request-hop-v"
                />
              </span>
            ) : null}
            {startMs !== null ? (
              <span
                ref={tickTextContent(
                  (nowMs) => `${Math.max(1, Math.floor((nowMs - startMs) / 1_000))}s`,
                  true,
                )}
                className="request-hop-live-time min-w-6 text-right"
              />
            ) : null}
          </span>
        </div>
      </div>
    );
  }

  const durationLabel = formatHopDurationSec(row.inferenceDurationSec);
  if (usage === null && durationLabel === null) {
    return null;
  }

  const contextTotal =
    usage !== null
      ? usage.uncachedInputTokens + usage.cachedInputTokens + usage.cacheCreationTokens
      : 0;
  const hitPct =
    usage !== null && contextTotal > 0
      ? Math.round((usage.cachedInputTokens / contextTotal) * 100)
      : 0;
  const tps = usage !== null ? formatHopTps(usage.outputTokens, row.inferenceDurationSec) : null;

  const shareSegments: ReadonlyArray<{
    readonly key: string;
    readonly channel: SemanticChannel;
    readonly val: number;
  }> =
    usage === null
      ? []
      : (
          [
            { key: "read", channel: "read" as const, val: usage.cachedInputTokens },
            { key: "write", channel: "write" as const, val: usage.cacheCreationTokens },
            { key: "uncached", channel: "ctx" as const, val: usage.uncachedInputTokens },
            { key: "out", channel: "out" as const, val: usage.outputTokens },
          ] as const
        ).filter((segment) => segment.val > 0);

  return (
    <div className={cn(hasBodyItems && "request-hop-footer-divider")}>
      <button
        type="button"
        disabled={!canToggleDetail}
        aria-expanded={canToggleDetail ? detailOpen : undefined}
        data-expandable={canToggleDetail ? "true" : undefined}
        onClick={() => toggleDetail(canToggleDetail)}
        className={cn(
          "request-hop-foot-row flex w-full items-center justify-between gap-2.5 px-2.5 py-1 text-left tabular-nums",
          canToggleDetail ? "cursor-pointer" : "cursor-default",
        )}
      >
        <span className="inline-flex flex-wrap items-center gap-2.75">
          {usage !== null ? (
            <>
              <SemanticToken
                channel="ctx"
                label={contextLabel}
                value={formatHopTokens(contextTotal)}
                tooltip={gt`Total context input (uncached + read + write)`}
              />
              {usage.cacheMiss ? (
                <SemanticToken
                  channel="miss"
                  label="R"
                  value="0"
                  pct="(0%)"
                  tooltip={gt`Prefix cache miss (0% hit)`}
                />
              ) : usage.cachedInputTokens > 0 ? (
                <SemanticToken
                  channel="read"
                  label="R"
                  value={formatHopTokens(usage.cachedInputTokens)}
                  pct={`(${hitPct}%)`}
                  tooltip={gt`Cache read tokens and hit rate`}
                />
              ) : null}
              {usage.cacheCreationTokens > 0 ? (
                <SemanticToken
                  channel="write"
                  label="W"
                  value={formatHopTokens(usage.cacheCreationTokens)}
                  tooltip={gt`Cache write tokens`}
                />
              ) : null}
              <SemanticToken
                channel="out"
                // oxlint-disable-next-line t3code/no-untranslated-copy -- compact output token badge kept verbatim across locales
                label="Out"
                value={formatHopTokens(usage.outputTokens)}
                tooltip={gt`Output tokens (includes thinking)`}
              />
              {usage.costUsd !== null ? (
                <SemanticToken
                  channel={usage.cacheMiss ? "miss" : "cost"}
                  label={usageCostPrefix(usage.partialCost)}
                  value={formatHopUsd(usage.costUsd)}
                  tight
                  tooltip={gt`Request cost`}
                />
              ) : null}
            </>
          ) : null}
        </span>

        <span className="ms-auto inline-flex shrink-0 items-center gap-2.75">
          {tps !== null ? (
            <SemanticToken
              channel="tps"
              label="TPS"
              value={tps}
              tooltip={gt`Output throughput (tokens/s)`}
            />
          ) : null}
          {durationLabel !== null ? (
            <SharedTooltipTrigger
              label={gt`Request duration`}
              render={<span className="request-hop-time min-w-6 text-right">{durationLabel}</span>}
            />
          ) : null}
        </span>
      </button>

      {usage !== null ? (
        <TimelineDisclosurePanel presence={detailPresence}>
          <div className="request-hop-foot-detail flex flex-col gap-1.5 px-2.5 pt-1.5 pb-2">
            {shareSegments.length > 0 ? (
              <div
                aria-hidden="true"
                className="request-hop-share-track flex gap-px overflow-hidden rounded-full"
              >
                {shareSegments.map((segment) => (
                  <span
                    key={segment.key}
                    data-hop-channel={segment.channel}
                    className="request-hop-share-bar block h-full"
                    style={{ flex: `${segment.val} 1 0` }}
                  />
                ))}
              </div>
            ) : null}
            <div className="request-hop-foot-detail-row flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <SemanticToken
                channel="ctx"
                label={uncachedLabel}
                value={formatHopTokens(usage.uncachedInputTokens)}
              />
              <SemanticToken
                channel="read"
                // oxlint-disable-next-line t3code/no-untranslated-copy -- technical cache read label kept verbatim across locales
                label="Read"
                value={formatHopTokens(usage.cachedInputTokens)}
                pct={`(${hitPct}%)`}
              />
              <SemanticToken
                channel="write"
                // oxlint-disable-next-line t3code/no-untranslated-copy -- technical cache write label kept verbatim across locales
                label="Write"
                value={formatHopTokens(usage.cacheCreationTokens)}
              />
              <SemanticToken
                channel="out"
                // oxlint-disable-next-line t3code/no-untranslated-copy -- technical output label kept verbatim across locales
                label="Output"
                value={formatHopTokens(usage.outputTokens)}
              />
              <span className="request-hop-model font-mono">{usage.model}</span>
            </div>
          </div>
        </TimelineDisclosurePanel>
      ) : null}
    </div>
  );
}

export const TimelineRequestHopRow = memo(function TimelineRequestHopRow({
  row,
  listRowKey,
}: {
  readonly row: TimelineRequestHopRowData;
  readonly listRowKey?: string | undefined;
}) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const headerRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const bodyDomId = useId();
  const anchorRowKey = listRowKey ?? row.id;

  const hasBodyItems = row.blocks.length > 0;
  const canExpandCard =
    row.disclosureEligible && (hasBodyItems || (!row.running && row.usage !== null));

  const { open, presence, toggle } = useRequestHopAccordion(
    requestHopCardDisclosureId(row.id),
    anchorRowKey,
    {
      defaultExpanded: row.defaultExpanded ?? false,
      panelRef: bodyRef,
    },
  );

  const thinkingLabel = gt`Thinking`;
  const thoughtLabel = gt`Thought`;
  const fallbackLabel = row.deferredWorkItemIds
    ? gt`Activity`
    : gt({ context: "request hop live status" })`Request in progress`;
  const stages = deriveHopSummaryStages({
    row,
    workspaceRoot: ctx.workspaceRoot,
    windowsHost: ctx.windowsHost,
    resolve: m,
    thinkingLabel,
    thoughtLabel,
  });
  const isCjkLocale = locale.startsWith("zh") || locale.startsWith("ja");
  const stageSeparator = isCjkLocale ? "，" : ",";
  const plainSummaryLabel =
    stages.length > 0
      ? stages.map((stage) => stage.label).join(isCjkLocale ? "，" : ", ")
      : fallbackLabel;

  useBottomBoundaryCollapseRegistration({
    id: row.id,
    label: plainSummaryLabel,
    level: 1,
    expanded: canExpandCard && open,
    bodyDomId,
    headerRef,
    bodyRef,
    collapse: () => toggle(canExpandCard, { preservePosition: false }),
  });

  const startMs = row.startedAtMs;

  if (!hasBodyItems && row.deferredWorkItemIds) return null;
  return (
    <section
      data-request-hop-id={row.id}
      data-cache-miss={row.usage?.cacheMiss ? "true" : undefined}
      data-open={open ? "true" : undefined}
      className="request-hop-card relative overflow-hidden"
    >
      <button
        ref={headerRef}
        type="button"
        disabled={!canExpandCard}
        aria-expanded={canExpandCard ? open : undefined}
        aria-controls={canExpandCard && presence.shouldRenderContent ? bodyDomId : undefined}
        data-bottom-collapse-header={row.id}
        data-expandable={canExpandCard ? "true" : undefined}
        onClick={() => toggle(canExpandCard)}
        className={cn(
          "request-hop-summary-bar flex w-full items-center justify-between gap-2 px-2.5 py-1 text-left",
          canExpandCard ? "cursor-pointer" : "cursor-default",
        )}
      >
        <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          {canExpandCard ? (
            <ChevronRightIcon
              aria-hidden="true"
              data-open={open ? "true" : undefined}
              className="request-hop-chevron size-3 shrink-0"
            />
          ) : null}
          {row.running ? (
            <span
              ref={observeVisibleAnimation}
              aria-hidden="true"
              className="request-hop-live-dot size-1.5 shrink-0 rounded-full animate-pulse"
            />
          ) : null}
          <span className="flex min-w-0 flex-1 items-center overflow-hidden whitespace-nowrap">
            {stages.length === 0 ? (
              <span className="truncate">{fallbackLabel}</span>
            ) : (
              stages.map((stage, index) => (
                <Fragment key={stage.key}>
                  {index > 0 ? (
                    <span
                      aria-hidden="true"
                      className={cn(
                        "request-hop-stage-sep shrink-0",
                        isCjkLocale ? "mr-0.5" : "mr-1.5",
                      )}
                    >
                      {stageSeparator}
                    </span>
                  ) : null}
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 overflow-hidden",
                      index === stages.length - 1 ? "min-w-0" : "max-w-[45%] shrink-0",
                    )}
                  >
                    {stage.icon}
                    <span className="truncate">{stage.label}</span>
                  </span>
                </Fragment>
              ))
            )}
          </span>
        </span>
        {row.running && startMs !== null ? (
          <RequestHopSummaryMeta>
            <span
              ref={tickTextContent(
                (nowMs) => `${Math.max(1, Math.floor((nowMs - startMs) / 1_000))}s`,
                true,
              )}
              className="request-hop-live-time min-w-5 text-right"
            />
          </RequestHopSummaryMeta>
        ) : (
          <span
            data-request-hop-timestamp="true"
            className="request-hop-summary-meta ms-auto inline-flex shrink-0 items-center whitespace-nowrap tabular-nums"
          >
            <TimelineRowTimestamp
              createdAt={row.createdAt}
              timestampFormat={ctx.timestampFormat}
              alwaysVisible
              className="request-hop-time me-0"
            />
          </span>
        )}
      </button>

      {canExpandCard ? (
        <TimelineDisclosurePanel id={bodyDomId} presence={presence}>
          <div className="request-hop-body-divider flex flex-col">
            {hasBodyItems ? (
              <div className="flex flex-col gap-px px-2.5 py-1.5">
                {row.blocks.map((block) => {
                  if (block.kind === "reasoning") {
                    return (
                      <RequestHopThoughtRow
                        key={block.id}
                        listRowKey={anchorRowKey}
                        thought={block}
                        usage={row.usage}
                        defaultExpanded={!block.policy.collapsed}
                      />
                    );
                  }
                  return (
                    <RequestHopToolGroupRow
                      key={block.id}
                      listRowKey={anchorRowKey}
                      block={block}
                    />
                  );
                })}
              </div>
            ) : null}
            <RequestHopFooter row={row} listRowKey={anchorRowKey} hasBodyItems={hasBodyItems} />
          </div>
        </TimelineDisclosurePanel>
      ) : null}
    </section>
  );
});

export const TimelineRequestTurnGroupRow = memo(function TimelineRequestTurnGroupRow({
  row,
}: {
  readonly row: TimelineRequestTurnGroupRowData;
}) {
  const gt = useGT();
  const headerRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const bodyDomId = useId();
  const { open, presence, toggle } = useRequestHopAccordion(
    requestTurnGroupDisclosureId(row.id),
    row.id,
    {
      defaultExpanded: false,
      revealNonce: row.revealNonce,
      panelRef: bodyRef,
    },
  );

  const durationText = formatHopDurationSec(row.totalDurationSec);
  const leadLabel =
    durationText !== null
      ? gt({
          context: "past turn collapsed work duration summary",
        })`Worked ${{ duration: durationText }}`
      : gt({ context: "past turn collapsed work completed summary" })`Completed`;
  const exactRequestCount =
    row.exactRequestCount !== undefined
      ? row.exactRequestCount
      : row.requestCount > 0
        ? row.requestCount
        : null;
  const reqCountLabel =
    exactRequestCount !== null && exactRequestCount > 0
      ? gt({
          context: "past turn collapsed LLM request count",
        })`${{ count: exactRequestCount }} requests`
      : null;
  const toolCallCountLabel = row.deferredWorkItemIds
    ? open
      ? null
      : gt`Load more`
    : row.stepCount > 0
      ? gt({ context: "past turn collapsed tool call count" })`${plural(
          { count: row.stepCount },
          {
            one: part`${{ count: row.stepCount }} tool call`,
            other: part`${{ count: row.stepCount }} tool calls`,
          },
        )}`
      : null;

  const summaryParts = [
    leadLabel,
    ...(reqCountLabel ? [reqCountLabel] : []),
    ...(toolCallCountLabel ? [toolCallCountLabel] : []),
  ];
  useBottomBoundaryCollapseRegistration({
    id: row.id,
    label: summaryParts.join(" · "),
    level: 0,
    expanded: open,
    bodyDomId,
    headerRef,
    bodyRef,
    collapse: () => toggle(true, { preservePosition: false }),
  });

  return (
    <section data-request-turn-group-id={row.id} className="flex flex-col">
      <button
        ref={headerRef}
        type="button"
        aria-expanded={open}
        aria-controls={presence.shouldRenderContent ? bodyDomId : undefined}
        data-bottom-collapse-header={row.id}
        onClick={() => toggle(true)}
        className="request-turn-fold-bar flex items-center justify-between gap-2.5 text-left tabular-nums"
      >
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <ChevronRightIcon
            aria-hidden="true"
            data-open={open ? "true" : undefined}
            className="request-hop-chevron size-3.5 shrink-0"
          />
          <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
            <span className="truncate">{leadLabel}</span>
            {reqCountLabel ? (
              <>
                <span aria-hidden="true" className="request-turn-fold-sep shrink-0">
                  {" · "}
                </span>
                <span className="inline-flex shrink-0 items-center gap-1">
                  <ArrowUpDownIcon
                    aria-hidden="true"
                    className="request-turn-fold-icon size-3.5 shrink-0 stroke-2"
                  />
                  <span>{reqCountLabel}</span>
                </span>
              </>
            ) : null}
            {toolCallCountLabel ? (
              <>
                <span aria-hidden="true" className="request-turn-fold-sep shrink-0">
                  {" · "}
                </span>
                <span className="inline-flex shrink-0 items-center gap-1">
                  <HammerIcon
                    aria-hidden="true"
                    className="request-turn-fold-icon size-3.5 shrink-0 stroke-2"
                  />
                  <span>{toolCallCountLabel}</span>
                </span>
              </>
            ) : null}
          </span>
        </span>
        <span className="request-turn-fold-meta inline-flex shrink-0 items-center gap-2">
          {row.hasCacheMiss ? <span className="request-turn-fold-miss">R 0</span> : null}
          {row.totalOutputTokens > 0 ? (
            // oxlint-disable-next-line t3code/no-untranslated-copy -- technical output prefix kept verbatim across locales
            <span>Out {formatHopTokens(row.totalOutputTokens)}</span>
          ) : null}
          {row.totalCostUsd !== null ? (
            <span>
              {usageCostPrefix(row.partialCost)}
              {formatHopUsd(row.totalCostUsd)}
            </span>
          ) : null}
        </span>
      </button>
      <TimelineDisclosurePanel id={bodyDomId} presence={presence}>
        <div className="flex flex-col gap-1.5 pt-1.5 pb-0.5">
          {open && row.deferredWorkItemIds ? (
            <DeferredWorkHistory itemIds={row.deferredWorkItemIds} />
          ) : null}
          {(row.items ?? row.hops.map((hop) => ({ kind: "hop" as const, hop }))).map((item) =>
            item.kind === "hop" ? (
              <TimelineRequestHopRow key={item.hop.id} row={item.hop} listRowKey={row.id} />
            ) : (
              <div key={item.id} className="group/assistant px-1 py-0.5 text-muted-foreground/85">
                <AssistantTimelineRow row={item.reply} listRowKey={row.id} />
              </div>
            ),
          )}
        </div>
      </TimelineDisclosurePanel>
    </section>
  );
});
