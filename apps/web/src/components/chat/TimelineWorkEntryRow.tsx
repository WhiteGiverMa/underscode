import { TimelinePendingApprovalRow } from "./TimelinePendingApprovalRow";
import { WorkLogDetails, WorkLogRow } from "./WorkLog";
import {
  getQuestionAnswerHistory,
  getQuestionTextPreview,
  userInputRequestQuestions,
} from "@t3tools/client-runtime/work-log/user-input";
import {
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { notificationChildThreadId } from "@t3tools/client-runtime/state/thread-execution";
import { resolveViewedImageAsset } from "@t3tools/client-runtime/work-log/presentation";
import {
  turnItemDetailRevision,
  turnItemNeedsDetailFetch,
} from "@t3tools/client-runtime/work-log/item-detail";
import { T, useGT, useMessages } from "gt-react";
import { memo, use, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import ChatMarkdown from "../ChatMarkdown";
import { ChatMarkdownAssetImage } from "./ChatMarkdownMedia";
import { McpSignInAction } from "./McpSignInAction";
import { useMcpServerIcon } from "./McpServerIconsContext";
import { McpSignInCard } from "./McpSignInCard";
import * as DateTime from "effect/DateTime";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  ExternalLinkIcon,
  XIcon,
  RotateCcwIcon,
} from "lucide-react";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import { Button, InlineButton } from "../ui/button";
import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { useAssetUrls } from "../../assets/assetUrls";
import { observeResize } from "../../lib/observeResize";
import { useTurnItemDetail } from "../../state/queries";
import { workEntryDisplayLabel } from "./MessagesTimeline.logic";
import { cn } from "~/lib/utils";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { TurnItemDetailStatus, V2ItemInspector } from "./V2ItemInspector";
import { SubagentNotificationLink } from "./V2LifecycleRow";
import {
  TimelineRowCtx,
  TimelineRowActivityCtx,
  type TimelineRow,
  type TimelineWorkEntry,
  type TimelineDisclosureToggleOptions,
} from "./timelineRowContext";
import { useBottomBoundaryCollapseRegistration } from "./useBottomBoundaryCollapse";
import {
  TimelineDisclosurePanel,
  useTimelineDisclosurePresence,
  useTimelineNodeDisclosure,
} from "./TimelineDisclosurePanel";
import { MESSAGE_HEADING_LEVEL, TimelineRowTimestamp } from "./TimelineRowParts";
import {
  ThreadReadLabel,
  TimelineToolCard,
  threadReadLabel,
  useThreadReadTarget,
} from "./TimelineToolCard";
import {
  failedToolIconClassName,
  toolIconAcceptsTint,
  ToolActivityIconView,
} from "./TimelineToolActivityIcon";
import { sliceThoughtPreviewSource, thoughtPreviewMarkdown } from "./TimelineWorkEntryRow.logic";
import { deriveToolCardPresentation } from "./timelineToolCardModel";
import { inspectorHasDetail, inspectorRepeatsLabel } from "./V2ItemInspector.logic";
import { workEntryDisclosureId } from "./timelineDisclosureStore";
import { isWorkEntryPolicyDefaultExpanded } from "./transcriptPolicy";

export { ThreadReadLabel, threadReadLabel, useThreadReadTarget } from "./TimelineToolCard";

const toolCallExpandedBodyClassName =
  "max-h-64 cursor-text overflow-auto whitespace-pre-wrap break-words font-mono text-secondary-label text-(length:--font-size-code,var(--text-2xs)) leading-relaxed select-text";

const stopRowToggle = (e: { stopPropagation: () => void }) => e.stopPropagation();

function ReasoningTraceEntry({
  entry,
  isStreaming,
}: {
  readonly entry: TimelineWorkEntry;
  readonly isStreaming: boolean;
}) {
  const ctx = use(TimelineRowCtx);
  const projected = entry.projectedItem;
  const fetches =
    projected !== undefined &&
    projected.item.type === "reasoning" &&
    turnItemNeedsDetailFetch(projected.item);
  const detail = useTurnItemDetail(
    fetches && projected !== undefined
      ? {
          environmentId: ctx.activeThreadEnvironmentId,
          threadId: projected.sourceThreadId,
          itemId: projected.sourceItemId,
          revision: turnItemDetailRevision(projected.item),
        }
      : null,
    ctx.turnItemSource?.detail,
  );
  const fetchedItem = detail.data?.item;
  const fetchedReasoning = fetchedItem?.type === "reasoning" ? fetchedItem : null;
  const text = fetchedReasoning !== null ? fetchedReasoning.text : (entry.detail ?? "");
  const pending = fetches && fetchedReasoning === null && detail.isPending;
  const unavailable = fetches && fetchedReasoning === null && detail.data?.item === null;
  const error = fetches && fetchedReasoning === null && !unavailable ? detail.error : null;
  return (
    <>
      {text ? (
        <ChatMarkdown
          className="text-foreground"
          text={text}
          cwd={ctx.markdownCwd}
          threadRef={ctx.threadRef ?? undefined}
          skills={ctx.skills}
          isStreaming={isStreaming}
          streamingId={entry.id}
          headingLevelOffset={MESSAGE_HEADING_LEVEL}
          onUseArtifactTemplate={ctx.onUseArtifactTemplate}
          onImageExpand={ctx.onImageExpand}
          lineBreaks
        />
      ) : null}
      {pending || error || unavailable ? (
        <TurnItemDetailStatus pending={pending} error={error} unavailable={unavailable} />
      ) : null}
    </>
  );
}

export function ReasoningTraceContent({
  entries,
  flatBlock = false,
}: {
  readonly entries: ReadonlyArray<TimelineWorkEntry>;
  readonly flatBlock?: boolean;
}) {
  const { isWorking, latestRunId } = use(TimelineRowActivityCtx);
  const isStreaming = (entry: TimelineWorkEntry) =>
    isWorking && entry.runId === latestRunId && entry.toolLifecycleStatus === "inProgress";
  return (
    <WorkLogDetails kind={flatBlock ? "flat-text" : "text"} followLive={entries.some(isStreaming)}>
      {entries.map((entry) => (
        <ReasoningTraceEntry key={entry.id} entry={entry} isStreaming={isStreaming(entry)} />
      ))}
    </WorkLogDetails>
  );
}

type WorkEntryRowProps = {
  workEntry: TimelineWorkEntry;
  workspaceRoot: string | undefined;
  displayLabel?: string | undefined;
  groupAnchorKey?: string;
};

function isNonToolSpecialWorkEntry(entry: TimelineWorkEntry): boolean {
  const item = entry.projectedItem?.item;
  if (entry.itemType === "reasoning" || entry.questionAnswer !== undefined) return true;
  if (
    entry.itemType === "notification" ||
    entry.itemType === "system_notice" ||
    entry.itemType === "todo_list"
  )
    return true;
  if (entry.structuredPayload?.type === "system_notice") return true;
  if (
    item?.type === "approval_request" ||
    item?.type === "error" ||
    item?.type === "todo_list" ||
    item?.type === "notification" ||
    item?.type === "system_notice" ||
    item?.type === "thread_created" ||
    item?.type === "reasoning"
  ) {
    return true;
  }
  return false;
}

export const SimpleWorkEntryRow = memo(function SimpleWorkEntryRow(props: WorkEntryRowProps) {
  const ctx = use(TimelineRowCtx);
  const item = props.workEntry.projectedItem?.item;
  if (!isNonToolSpecialWorkEntry(props.workEntry)) {
    return (
      <TimelineToolCard
        entry={props.workEntry}
        density="regular"
        disclosureKey={props.workEntry.id}
        defaultExpanded={false}
        readOnly={!ctx.canOperateThread}
        groupAnchorKey={props.groupAnchorKey}
        workspaceRoot={props.workspaceRoot}
      />
    );
  }
  const childThreadId =
    item?.type === "notification" ? notificationChildThreadId(item.source) : undefined;
  if (item?.type !== "notification" || childThreadId === undefined) {
    return <WorkEntryLogRow {...props} />;
  }
  return (
    <SubagentNotificationLink
      parentRef={scopeThreadRef(ctx.activeThreadEnvironmentId, item.threadId)}
      childThreadId={childThreadId}
      taskIds={item.source.kind === "delegated_task" ? item.source.taskIds : undefined}
      outcome={item.outcome}
      createdAt={props.workEntry.createdAt}
      timestampFormat={ctx.timestampFormat}
      onOpenThread={ctx.onOpenThread}
      fallback={<WorkEntryLogRow {...props} />}
    />
  );
});

export function ViewedImagesTimelineRow({
  row,
}: {
  row: Extract<TimelineRow, { kind: "viewed-images" }>;
}) {
  const { threadRef, workspaceRoot, onImageExpand } = use(TimelineRowCtx);
  if (!threadRef) return null;
  return (
    <div className="flex flex-wrap items-start gap-2 px-0.5" data-image-gallery>
      {row.images.map(({ path, pending }) => {
        const image = resolveViewedImageAsset(path, {
          threadId: threadRef.threadId,
          workspaceRoot,
        });
        return image ? (
          <ChatMarkdownAssetImage
            key={path}
            environmentId={threadRef.environmentId}
            resource={image.resource}
            pending={pending}
            alt={image.alt}
            srcFragment={image.srcFragment}
            workspaceRoot={workspaceRoot}
            maxHeightRem={10}
            onImageExpand={onImageExpand}
          />
        ) : null;
      })}
    </div>
  );
}

function WorkEntryLogRow(props: WorkEntryRowProps) {
  const { workEntry, workspaceRoot, displayLabel, groupAnchorKey } = props;
  const ctx = use(TimelineRowCtx);
  const serverIcon = useMcpServerIcon(workEntry.toolSource?.key);
  const gt = useGT();
  const m = useMessages();
  const { onImageExpand, timestampFormat } = ctx;
  const { retryableWorkspacePreparationRunIds, onRetryWorkspacePreparation } = ctx;
  const threadTarget = useThreadReadTarget(
    workEntry,
    ctx.activeThreadEnvironmentId,
    ctx.threadRef !== null,
  );
  const createdThread =
    workEntry.projectedItem?.item.type === "thread_created"
      ? workEntry.projectedItem.item
      : undefined;
  const notifiedSubagentThreadId =
    workEntry.projectedItem?.item.type === "notification"
      ? notificationChildThreadId(workEntry.projectedItem.item.source)
      : undefined;
  const labelRef = useRef<HTMLSpanElement>(null);
  const [labelCutOff, setLabelCutOff] = useState(false);
  const policyDefaultExpanded = isWorkEntryPolicyDefaultExpanded(workEntry, ctx.detailPolicy);
  const {
    expanded,
    policySignature,
    toggle: toggleExpanded,
  } = useTimelineNodeDisclosure({
    nodeId: workEntryDisclosureId(workEntry.id),
    defaultExpanded: policyDefaultExpanded,
    anchorKey: groupAnchorKey,
  });
  const headerRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const bodyDomId = useId();
  const detailPresence = useTimelineDisclosurePresence(expanded, {
    resetKey: `${workEntry.id}\0${policySignature}`,
    panelRef: bodyRef,
  });
  useBottomBoundaryCollapseRegistration({
    id: `native-work-detail:${workEntry.id}`,
    label: workEntry.label,
    level: 3,
    expanded,
    bodyDomId,
    headerRef,
    bodyRef,
    collapse: () => toggleExpanded({ preservePosition: false } as TimelineDisclosureToggleOptions),
  });

  const isReasoning = workEntry.itemType === "reasoning";
  const questionHeading = workEntry.questionAnswer
    ? getQuestionTextPreview(workEntry.questionAnswer)
    : "";
  const previewText =
    isReasoning && expanded
      ? workEntry.toolLifecycleStatus === "inProgress"
        ? gt`Thinking`
        : gt`Thought`
      : questionHeading || (displayLabel ?? workEntryDisplayLabel(workEntry, workspaceRoot, m));
  const item = workEntry.projectedItem?.item;
  const labelOnly = item !== undefined && inspectorRepeatsLabel(item, previewText);
  // An opened edit row wraps a cut-off file name, since its panel no longer repeats the path.
  const opensFileName = expanded && item?.type === "file_change";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only layout knows whether the label fits on one line
  useLayoutEffect(() => {
    const label = labelRef.current;
    const measures = labelOnly ? !expanded : opensFileName && !labelCutOff;
    if (!label || !measures || !previewText) return;
    const measure = () => setLabelCutOff(label.scrollWidth > label.clientWidth);
    measure();
    return observeResize(label, measure);
  }, [labelOnly, expanded, opensFileName, labelCutOff, previewText]);
  const wrapLabel = expanded && (labelOnly || (opensFileName && labelCutOff));
  const selectableLabel = wrapLabel || opensFileName;
  const pendingApproval =
    item?.type === "approval_request" ? ctx.pendingApprovals.get(item.requestId) : undefined;
  if (pendingApproval) return <TimelinePendingApprovalRow approval={pendingApproval} />;
  const notice = workEntry.structuredPayload;
  // The sign-in that finishes a server an agent added for the user; other notices stay rows.
  if (
    notice?.type === "system_notice" &&
    notice.mcpSignIn?.requested === true &&
    notice.providerThreadId !== null
  ) {
    return (
      <McpSignInCard
        environmentId={ctx.activeThreadEnvironmentId}
        threadId={notice.threadId}
        providerThreadId={notice.providerThreadId}
        server={notice.mcpSignIn.server}
        noticeAt={DateTime.toEpochMillis(notice.updatedAt)}
      />
    );
  }
  if (item?.type === "error" && item.status === "failed") {
    const warning = item.failure.class === "usage_limit";
    const resetAt = item.failure.resetAt;
    const verificationUrl = item.failure.verificationUrl;
    // The reset time is the viewer's local time; naming the zone keeps it
    // unambiguous. Both read the zone now, since the device's can change.
    const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    const resetTime = resetAt
      ? `${formatUpcomingTimestamp(resetAt, timestampFormat, undefined, timeZone, m)} (${timeZone})`
      : null;
    const label = warning
      ? resetTime
        ? gt`Usage limit reached. Retry after ${{ resetTime }}.`
        : gt`Usage limit reached.`
      : workEntry.label;
    const retryRunId =
      item.runId !== null &&
      retryableWorkspacePreparationRunIds.has(item.runId) &&
      item.failure.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE
        ? item.runId
        : null;
    return (
      <WorkLogRow
        data-v2-item-type="error"
        data-v2-item-visibility={workEntry.projectedItem?.visibility}
        wrapLabel
        icon={
          <CircleAlertIcon
            className={cn("size-4", warning ? "text-warning" : "text-destructive")}
          />
        }
        label={
          <span
            className={cn("text-sm font-medium", warning ? "text-warning" : "text-destructive")}
          >
            {label}
          </span>
        }
        trailing={
          <TimelineRowTimestamp
            createdAt={workEntry.createdAt}
            timestampFormat={timestampFormat}
            alwaysVisible
          />
        }
      >
        {!warning ? (
          <p className="ms-7.5 whitespace-pre-wrap break-words py-1 text-sm leading-relaxed text-foreground/80">
            {item.failure.message}
          </p>
        ) : null}
        {verificationUrl !== undefined ? (
          <div className="ms-7.5 pb-1">
            <Button
              size="xs"
              variant="outline"
              render={<a href={verificationUrl} target="_blank" rel="noopener noreferrer" />}
            >
              <T>Verify Google account</T>
              <ExternalLinkIcon aria-hidden />
            </Button>
          </div>
        ) : null}
        {retryRunId !== null && onRetryWorkspacePreparation ? (
          <div className="ms-7.5 pb-1">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => onRetryWorkspacePreparation(retryRunId)}
            >
              <RotateCcwIcon aria-hidden />
              <T>Retry</T>
            </Button>
          </div>
        ) : null}
      </WorkLogRow>
    );
  }
  if (
    !isReasoning &&
    workEntry.questionAnswer === undefined &&
    createdThread === undefined &&
    notifiedSubagentThreadId === undefined
  ) {
    return (
      <TimelineToolCard
        entry={workEntry}
        density="regular"
        disclosureKey={workEntry.id}
        defaultExpanded={false}
        readOnly={!ctx.canOperateThread}
        displayLabel={displayLabel}
        groupAnchorKey={groupAnchorKey}
        workspaceRoot={workspaceRoot}
      />
    );
  }
  const {
    failed: showFailedIndicator,
    warning: showWarningIndicator,
    destructive: showDestructiveRowStyle,
    iconName: entryIconName,
    toolIcon: entryToolIcon,
    iconClassName: presentationIconClassName,
    headingClassName: headingClass,
  } = deriveToolCardPresentation(workEntry, serverIcon);
  const answerPreview = workEntry.questionAnswer
    ? getQuestionAnswerHistory(
        workEntry.questionAnswer,
        userInputRequestQuestions(workEntry.structuredPayload),
        m,
      ).preview
    : null;
  const payload = workEntry.structuredPayload;
  const mcpSignIn =
    payload?.type === "system_notice" &&
    payload.mcpSignIn !== undefined &&
    payload.providerThreadId !== null ? (
      <McpSignInAction
        environmentId={ctx.activeThreadEnvironmentId}
        threadId={payload.threadId}
        providerThreadId={payload.providerThreadId}
        server={payload.mcpSignIn.server}
        noticeAt={DateTime.toEpochMillis(payload.updatedAt)}
      />
    ) : null;
  const fallbackDetail =
    detailPresence.shouldRenderContent && !isReasoning && item === undefined
      ? workEntry.detail?.trim() || null
      : null;
  const canExpandProjectedItem = labelOnly
    ? expanded || labelCutOff
    : item === undefined
      ? Boolean(workEntry.questionAnswer || workEntry.detail?.trim())
      : isReasoning
        ? Boolean(
            workEntry.detail?.trim() || (item.type === "reasoning" && item.textOmitted === true),
          )
        : Boolean(workEntry.questionAnswer || inspectorHasDetail(item));
  const iconWrapperClass = cn("flex size-4 items-center justify-center", presentationIconClassName);
  const threadLabel = isReasoning ? null : threadReadLabel(previewText, workEntry, threadTarget, m);
  const accessiblePreview = [threadLabel?.text ?? previewText, answerPreview]
    .filter(Boolean)
    .join(": ");
  const accessibleDisplayText = showFailedIndicator
    ? gt`${{ label: accessiblePreview }}, tool call failed`
    : accessiblePreview;
  const rowToggleProps = canExpandProjectedItem
    ? {
        role: "button" as const,
        tabIndex: 0 as const,
        "aria-label": accessibleDisplayText,
        "aria-expanded": expanded,
        onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
          if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            toggleExpanded();
          }
        },
      }
    : undefined;

  const hasQuestionDetail = Boolean(workEntry.questionAnswer);
  const hasInspectorDetail =
    !isReasoning &&
    !labelOnly &&
    !workEntry.questionAnswer &&
    canExpandProjectedItem &&
    Boolean(fallbackDetail || workEntry.projectedItem);
  const hasDetailPanel = hasQuestionDetail || isReasoning || hasInspectorDetail;

  return (
    <WorkLogRow
      detailsId={bodyDomId}
      data-work-entry-id={workEntry.id}
      data-v2-item-type={workEntry.projectedItem?.item.type}
      data-v2-item-visibility={workEntry.projectedItem?.visibility}
      onClick={
        canExpandProjectedItem
          ? (event) => {
              const selection = selectableLabel
                ? event.currentTarget.ownerDocument.defaultView?.getSelection()
                : null;
              if (
                selection &&
                !selection.isCollapsed &&
                labelRef.current?.contains(selection.anchorNode) &&
                selection.containsNode(event.target as Node, true)
              ) {
                event.stopPropagation();
                return;
              }
              toggleExpanded();
            }
          : undefined
      }
      toggle={
        rowToggleProps
          ? {
              ...rowToggleProps,
              ref: (node: HTMLDivElement | null) => {
                headerRef.current = node;
              },
            }
          : undefined
      }
      wrapLabel={wrapLabel}
      icon={
        <span
          className={iconWrapperClass}
          role={showFailedIndicator ? "img" : undefined}
          aria-label={showFailedIndicator ? gt`Tool call failed` : undefined}
        >
          <ToolActivityIconView
            icon={entryToolIcon}
            fallbackName={entryIconName}
            className="block size-4 shrink-0 stroke-2"
            muted={!showFailedIndicator && !showWarningIndicator && !showDestructiveRowStyle}
          />
        </span>
      }
      label={
        <div className="min-w-0 flex-1 overflow-hidden">
          <p className="flex min-w-0 w-full items-baseline gap-1.5 text-sm leading-6">
            <span
              ref={labelRef}
              className={cn(
                answerPreview || mcpSignIn ? "min-w-0" : "min-w-0 flex-1",
                wrapLabel ? "whitespace-pre-wrap wrap-anywhere" : "truncate",
                selectableLabel && "select-text!",
                headingClass,
              )}
            >
              {isReasoning && !expanded ? (
                <ChatMarkdown
                  inline
                  text={sliceThoughtPreviewSource(workEntry.detail ?? previewText)}
                  cwd={ctx.markdownCwd}
                  parseRawHtml={false}
                  extensions={
                    workEntry.toolLifecycleStatus === "inProgress"
                      ? thoughtPreviewMarkdown(gt`Thinking`)
                      : thoughtPreviewMarkdown(gt`Thought`)
                  }
                />
              ) : threadLabel ? (
                <ThreadReadLabel label={threadLabel} linked={ctx.threadRef !== null} />
              ) : (
                previewText
              )}
            </span>
            {answerPreview ? (
              <span
                className={cn(
                  "min-w-0 truncate",
                  expanded ? "text-muted-foreground" : "text-foreground",
                )}
              >
                {answerPreview}
              </span>
            ) : null}
            {mcpSignIn}
          </p>
        </div>
      }
      trailing={
        <>
          {/* Notices skip the timestamp so hovering never moves Sign in. */}
          {item?.type !== "system_notice" ? (
            <TimelineRowTimestamp
              createdAt={workEntry.createdAt}
              timestampFormat={timestampFormat}
            />
          ) : null}
          {createdThread ? (
            <button
              type="button"
              className="shrink-0 rounded-sm text-xs text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              aria-label={
                createdThread.title != null
                  ? gt`Open ${{ title: createdThread.title }}`
                  : gt`Open created thread`
              }
              onClick={(event) => {
                event.stopPropagation();
                ctx.onOpenThread(createdThread.targetThreadId);
              }}
              onKeyDown={stopRowToggle}
            >
              <T>Open chat</T>
            </button>
          ) : null}
          {notifiedSubagentThreadId ? (
            <NotifiedSubagentOpenButton
              threadId={notifiedSubagentThreadId}
              onOpenThread={ctx.onOpenThread}
              onKeyDown={stopRowToggle}
            />
          ) : null}
          {showFailedIndicator &&
          !showDestructiveRowStyle &&
          !toolIconAcceptsTint(entryToolIcon) ? (
            <XIcon aria-hidden className={cn("size-3 shrink-0", failedToolIconClassName)} />
          ) : null}
          {canExpandProjectedItem ? (
            <span
              className={cn(
                "flex size-4 shrink-0 items-center justify-center",
                wrapLabel && "mt-1",
                !expanded &&
                  "opacity-0 transition-opacity group-hover/timeline-row:opacity-100 group-focus-within/timeline-row:opacity-100 pointer-coarse:opacity-100",
              )}
              aria-hidden
            >
              <ChevronRightIcon
                className={cn(
                  "size-3 shrink-0 text-icon-muted opacity-70 transition-transform duration-200 motion-reduce:transition-none",
                  expanded && "rotate-90",
                )}
              />
            </span>
          ) : null}
        </>
      }
    >
      {hasDetailPanel ? (
        <TimelineDisclosurePanel presence={detailPresence}>
          {workEntry.questionAnswer ? (
            <QuestionAnswerHistory
              answer={workEntry.questionAnswer}
              questions={userInputRequestQuestions(workEntry.structuredPayload)}
            />
          ) : null}
          {isReasoning ? <ReasoningTraceContent entries={[workEntry]} /> : null}
          {hasInspectorDetail ? (
            <WorkLogDetails kind="panel">
              {workEntry.projectedItem ? (
                <V2ItemInspector
                  projectedItem={workEntry.projectedItem}
                  environmentId={ctx.activeThreadEnvironmentId}
                  cwd={ctx.markdownCwd}
                  workspaceRoot={workspaceRoot}
                  onOpenToolDiff={ctx.onOpenToolDiff}
                  checkpoints={ctx.turnDiffSummaries}
                  onImageExpand={onImageExpand}
                  source={ctx.turnItemSource}
                />
              ) : fallbackDetail ? (
                <pre className={toolCallExpandedBodyClassName}>{fallbackDetail}</pre>
              ) : null}
            </WorkLogDetails>
          ) : null}
        </TimelineDisclosurePanel>
      ) : null}
    </WorkLogRow>
  );
}

function QuestionAnswerHistory({
  answer,
  questions,
}: {
  answer: import("@t3tools/contracts").UserInputAttachmentAnswerPayload;
  questions: ReturnType<typeof userInputRequestQuestions>;
}) {
  const { activeThreadEnvironmentId } = use(TimelineRowCtx);
  const { entries } = getQuestionAnswerHistory(answer, questions, useMessages());
  const attachments = Object.values(answer.attachmentsByQuestionId).flat();
  const resources = attachments.map((attachment) => ({
    _tag: "attachment" as const,
    attachmentId: attachment.id,
  }));
  const urls = useAssetUrls(activeThreadEnvironmentId, resources);
  return (
    <div className="ms-7 overflow-clip pt-0.5 pb-0" onClick={stopRowToggle}>
      <div className="mt-1.5 space-y-2">
        {entries.map((entry) => {
          return (
            <div key={entry.id} className="space-y-1">
              {answer.questionTextById?.[entry.id] ? (
                <p className="whitespace-pre-wrap text-sm text-muted-foreground">
                  {answer.questionTextById[entry.id]}
                </p>
              ) : null}
              {entry.text ? (
                <p className="ms-3 whitespace-pre-wrap text-sm text-muted-foreground">
                  {entry.text}
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                {entry.attachments.map((attachment) => {
                  const url = urls[attachments.indexOf(attachment)];
                  return (
                    <a
                      key={attachment.id}
                      href={url ?? undefined}
                      target="_blank"
                      rel="noreferrer"
                      className="text-sm underline"
                    >
                      {attachment.type === "image" && url ? (
                        <img
                          src={url}
                          alt={attachment.name}
                          className="h-20 max-w-32 rounded object-contain"
                        />
                      ) : (
                        attachment.name
                      )}
                    </a>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function NotifiedSubagentOpenButton(props: {
  readonly threadId: ThreadId;
  readonly onOpenThread: (
    threadId: ThreadId,
    environmentId?: EnvironmentId,
    intent?: SideThreadOpenIntent,
  ) => void;
  readonly onKeyDown: (event: KeyboardEvent) => void;
}) {
  const gt = useGT();
  const trigger = useSideThreadTrigger();
  const handlers = trigger((intent) => props.onOpenThread(props.threadId, undefined, intent));
  return (
    <InlineButton
      aria-label={gt`Open subagent thread`}
      {...handlers}
      onClick={(event) => {
        event.stopPropagation();
        handlers.onClick?.(event);
      }}
      onKeyDown={(event) => {
        props.onKeyDown(event);
        handlers.onKeyDown?.(event);
      }}
    >
      <T>Open subagent</T>
    </InlineButton>
  );
}
