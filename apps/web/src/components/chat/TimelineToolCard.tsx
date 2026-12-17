import { useSyncLayout } from "@legendapp/list/react";
import { threadReadTarget } from "@t3tools/client-runtime/work-log/item-detail";
import {
  resolveViewedImageAsset,
  resolveWorkEntryToolPresentation,
  workEntriesViewedImagePaths,
} from "@t3tools/client-runtime/work-log/presentation";
import { t3ToolResultIndicatesFailure } from "@t3tools/client-runtime/t3ToolSummary";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as DateTime from "effect/DateTime";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg, T, useGT, useMessages, Var, select, part, plural } from "gt-react";
import { Link } from "@tanstack/react-router";
import { ChevronRightIcon, XIcon } from "lucide-react";
import {
  use,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useAssetUrls } from "~/assets/assetUrls";
import type { MessageResolver } from "~/i18n/messages";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { useEnvironmentQuerySelector } from "../../state/query";
import { useQuietThreadShell } from "../../state/entities";
import { assetMediaActionsSource } from "./ChatMarkdownMedia";
import { DiffStatLabel } from "./DiffStatLabel";
import { McpSignInAction } from "./McpSignInAction";
import { useMcpServerIcon } from "./McpServerIconsContext";
import { deriveTimelineToolCardModel, type TimelineToolCardDensity } from "./timelineToolCardModel";
import { ChatMarkdownAssetImage } from "./ChatMarkdownMedia";
import { codeEngineToolCardRenderer } from "./CodeEngineToolCard";
import type { ExpandedImagePreview } from "./ExpandedImagePreview";
import { workGroupImageGallery } from "./markdownImageGallery";
import { shellToolCardRenderer } from "./ShellToolCard";
import type { ToolCardDetailProps, ToolCardRenderer } from "./timelineToolCardModel";
import { buildToolCallExpandedBody } from "./TimelineWorkEntryRow.logic";
import { FetchedToolOutput, V2ItemInspector } from "./V2ItemInspector";
import type { FlatActivityBlockItem, FlatActivityCommentaryItem } from "./MessagesTimeline.logic";
import { workEntryDisclosureId } from "./timelineDisclosureStore";
import { isWorkEntryPolicyDefaultExpanded } from "./transcriptPolicy";
import {
  TimelineRowCtx,
  WorkGroupViewCtx,
  type TimelineWorkEntry,
  type WorkGroupViewedImage,
  type TimelineDisclosureToggleOptions,
} from "./timelineRowContext";
import { useBottomBoundaryCollapseRegistration } from "./useBottomBoundaryCollapse";
import {
  TimelineDisclosurePanel,
  useTimelineDisclosurePresence,
  useTimelineNodeDisclosure,
} from "./TimelineDisclosurePanel";
import { ToolCardRenderStateContext } from "./toolCardRenderState";
import { TimelineRowTimestamp } from "./TimelineRowParts";
import { ToolCardIcon } from "./TimelineToolCardHeader";
import { failedToolIconClassName, toolIconAcceptsTint } from "./TimelineToolActivityIcon";
import { WorkLogButton, WorkLogDetails, WorkLogList, WorkLogRow } from "./WorkLog";

const NO_TARGET_ENVIRONMENT = Atom.make(null);
const noopSubscribe = () => () => {};
const readThreadTitles = (result: AsyncResult.AsyncResult<Record<ThreadId, string>, unknown>) =>
  AsyncResult.getOrElse(result, () => null);
const stopRowToggle = (event: { stopPropagation: () => void }) => event.stopPropagation();

export function useThreadReadTarget(
  entry: TimelineWorkEntry,
  sourceEnvironmentId: EnvironmentId,
  canNavigate: boolean,
) {
  const target = threadReadTarget(entry.structuredPayload, sourceEnvironmentId);
  const ref = target?.ref ?? null;
  const remote = ref !== null && ref.environmentId !== sourceEnvironmentId;
  const connectionPhase = useAtomValue(
    canNavigate && remote
      ? environmentPresentations.presentationAtom(ref.environmentId)
      : NO_TARGET_ENVIRONMENT,
    (environment) => environment?.connection.phase ?? null,
  );
  const connected = connectionPhase === "connected";
  const shell = useQuietThreadShell(canNavigate ? ref : null)?.source ?? null;
  const titles = useEnvironmentQuerySelector(
    canNavigate && ref && shell === null && (!remote || connected)
      ? orchestrationEnvironment.threadTitles({
          environmentId: ref.environmentId,
          input: { threadIds: [ref.threadId] },
        })
      : null,
    readThreadTitles,
  );
  if (target === null) return null;
  const { environmentId, threadId } = target.ref;
  const lookedUpTitle = titles?.[threadId];
  const title =
    shell?.title.trim() ||
    (typeof lookedUpTitle === "string" ? lookedUpTitle.trim() : "") ||
    target.title;
  if (!title) return null;
  return {
    environmentId,
    threadId,
    sourceEnvironmentId,
    title,
    useLinkedRoute: remote && connectionPhase === null,
    checkLinkedRoute: remote && !connected,
  };
}

const THREAD_READ_STATUSES = ["inProgress", "completed", "failed", "declined", "stopped"] as const;
type ThreadReadStatus = (typeof THREAD_READ_STATUSES)[number];

// The label arrives resolved (or still English), so its status is found by resolving each one.
function threadReadStatus(
  label: string,
  entry: TimelineWorkEntry,
  resolve: MessageResolver,
): ThreadReadStatus | null {
  const payload = entry.structuredPayload;
  if (payload?.type !== "dynamic_tool") return null;
  if (t3ToolResultIndicatesFailure(payload.output)) return "failed";
  for (const resolver of [resolve, undefined]) {
    for (const status of THREAD_READ_STATUSES) {
      const presentation = resolveWorkEntryToolPresentation(
        { ...entry, toolLifecycleStatus: status },
        undefined,
        resolver,
      );
      if (presentation?.displayName === label) return status;
    }
  }
  return null;
}

export function threadReadLabel(
  label: string,
  entry: TimelineWorkEntry,
  target: ReturnType<typeof useThreadReadTarget>,
  resolve: MessageResolver,
) {
  const status = target && threadReadStatus(label, entry, resolve);
  if (!target || !status) return null;
  return {
    ...target,
    status,
    text: resolve(
      msg`${select(
        { status },
        {
          inProgress: part`Reading thread “${{ title: target.title }}”`,
          completed: part`Read thread “${{ title: target.title }}”`,
          failed: part`Failed to read thread “${{ title: target.title }}”`,
          declined: part`Declined to read thread “${{ title: target.title }}”`,
          stopped: part`Stopped reading thread “${{ title: target.title }}”`,
          other: part`Reading thread “${{ title: target.title }}”`,
        },
      )}`,
    ),
  };
}

export function ThreadReadLabel({
  label,
  linked,
}: {
  label: NonNullable<ReturnType<typeof threadReadLabel>>;
  linked: boolean;
}) {
  const links = useLinkedEnvironments(
    linked && label.checkLinkedRoute ? label.sourceEnvironmentId : null,
    linked && label.checkLinkedRoute ? label.environmentId : undefined,
  );
  const linkProps = {
    className:
      "min-w-0 truncate rounded-sm text-foreground underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring",
    onClick: stopRowToggle,
    onKeyDown: stopRowToggle,
    children: label.title,
  };
  const title = !linked ? (
    <span className="min-w-0 truncate">{label.title}</span>
  ) : label.useLinkedRoute || links.has(label.environmentId) ? (
    <Link
      {...linkProps}
      to="/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId"
      params={{
        viaEnvironmentId: label.sourceEnvironmentId,
        linkedEnvironmentId: label.environmentId,
        linkedThreadId: label.threadId,
      }}
    />
  ) : (
    <Link
      {...linkProps}
      to="/$environmentId/$threadId"
      params={{ environmentId: label.environmentId, threadId: label.threadId }}
    />
  );
  return (
    <span className="flex min-w-0">
      {label.status === "completed" ? (
        <T>
          <span className="shrink-0">Read thread “</span>
          <Var>{title}</Var>
          <span className="shrink-0">”</span>
        </T>
      ) : label.status === "failed" ? (
        <T>
          <span className="shrink-0">Failed to read thread “</span>
          <Var>{title}</Var>
          <span className="shrink-0">”</span>
        </T>
      ) : label.status === "declined" ? (
        <T>
          <span className="shrink-0">Declined to read thread “</span>
          <Var>{title}</Var>
          <span className="shrink-0">”</span>
        </T>
      ) : label.status === "stopped" ? (
        <T>
          <span className="shrink-0">Stopped reading thread “</span>
          <Var>{title}</Var>
          <span className="shrink-0">”</span>
        </T>
      ) : (
        <T>
          <span className="shrink-0">Reading thread “</span>
          <Var>{title}</Var>
          <span className="shrink-0">”</span>
        </T>
      )}
    </span>
  );
}

export interface ToolCardProps {
  readonly entry: TimelineWorkEntry;
  readonly density: TimelineToolCardDensity;
  readonly disclosureKey: string;
  readonly defaultExpanded: boolean;
  readonly readOnly: boolean;
  readonly displayLabel?: string | undefined;
  readonly groupAnchorKey?: string | undefined;
  readonly workspaceRoot?: string | undefined;
}

function isElevatedToolCardSurface(entry: TimelineWorkEntry): boolean {
  const item = entry.projectedItem?.item ?? entry.structuredPayload;
  if (item?.type === "file_change" || item?.type === "command_execution") return true;
  if (item?.type === "dynamic_tool") {
    const name = (item.toolName ?? "").toLowerCase();
    return (
      name === "exec" ||
      name.endsWith("__exec") ||
      name.includes("code-engine") ||
      name.includes("code_engine")
    );
  }
  return false;
}

function ToolCardChevron({ expanded, wrapLabel }: { expanded: boolean; wrapLabel: boolean }) {
  return (
    <span
      data-tool-card-chevron
      className={cn(
        "flex size-4 shrink-0 items-center justify-center",
        expanded
          ? "opacity-80"
          : "opacity-35 group-hover/timeline-row:opacity-80 group-focus-within/timeline-row:opacity-80 pointer-coarse:opacity-70",
        wrapLabel && "mt-1",
      )}
      aria-hidden
    >
      <ChevronRightIcon
        className={cn(
          "size-3 shrink-0 text-icon-muted transition-transform duration-150 motion-reduce:transition-none",
          expanded && "rotate-90",
        )}
      />
    </span>
  );
}

const toolCallExpandedBodyClassName =
  "max-h-64 cursor-text overflow-auto whitespace-pre-wrap break-words font-mono text-secondary-label text-(length:--font-size-code,var(--text-2xs)) leading-relaxed select-text";

function GenericToolCardDetails({ entry, model }: ToolCardDetailProps) {
  const ctx = use(TimelineRowCtx);
  const groupView = use(WorkGroupViewCtx);
  const m = useMessages();
  const { workspaceRoot, threadRef, onImageExpand } = ctx;
  const item = entry.projectedItem?.item;
  const viewedImage =
    model.viewedImagePath && threadRef
      ? resolveViewedImageAsset(model.viewedImagePath, {
          threadId: threadRef.threadId,
          workspaceRoot,
        })
      : null;
  const groupViewedImages = groupView?.viewedImages;
  const expandImage =
    viewedImage && groupViewedImages
      ? (preview: ExpandedImagePreview) =>
          onImageExpand(workGroupImageGallery(groupViewedImages, model.viewedImagePath, preview))
      : onImageExpand;
  const expandedBody =
    model.plainOutput !== undefined || item === undefined
      ? model.plainOutput !== undefined
        ? model.plainOutput
        : buildToolCallExpandedBody(entry, workspaceRoot, model.label, model.viewedImagePath, m)
      : null;
  const plainBody = expandedBody ? (
    <pre className={toolCallExpandedBodyClassName}>{expandedBody}</pre>
  ) : null;

  return (
    <>
      {viewedImage && threadRef ? (
        <div className={cn(model.density === "compact" && "mb-1.5")}>
          <ChatMarkdownAssetImage
            environmentId={threadRef.environmentId}
            resource={viewedImage.resource}
            alt={viewedImage.alt}
            srcFragment={viewedImage.srcFragment}
            workspaceRoot={workspaceRoot}
            maxHeightRem={16}
            onImageExpand={expandImage}
          />
        </div>
      ) : null}
      {item !== undefined && model.plainOutput === undefined ? (
        <V2ItemInspector
          projectedItem={entry.projectedItem!}
          environmentId={ctx.activeThreadEnvironmentId}
          cwd={ctx.markdownCwd}
          workspaceRoot={workspaceRoot}
          onOpenToolDiff={ctx.onOpenToolDiff}
          checkpoints={ctx.turnDiffSummaries}
          onImageExpand={expandImage}
          source={ctx.turnItemSource}
        />
      ) : model.showsPlainToolOutput && entry.projectedItem ? (
        <FetchedToolOutput
          projectedItem={entry.projectedItem}
          environmentId={ctx.activeThreadEnvironmentId}
          fileRead={model.fileRead}
          cwd={ctx.markdownCwd ?? workspaceRoot}
          workspaceRoot={workspaceRoot}
          fallbackBody={plainBody}
          onImageExpand={expandImage}
          source={ctx.turnItemSource}
          showsViewedImage={Boolean(viewedImage)}
        />
      ) : plainBody ? (
        plainBody
      ) : null}
    </>
  );
}

const genericToolCardRenderer: ToolCardRenderer = {
  id: "generic",
  priority: 0,
  matches: () => true,
  renderDetails: (props) => <GenericToolCardDetails {...props} />,
};

function resolveToolCardRenderer(entry: TimelineWorkEntry): ToolCardRenderer {
  if (codeEngineToolCardRenderer.matches(entry)) return codeEngineToolCardRenderer;
  if (shellToolCardRenderer.matches(entry)) return shellToolCardRenderer;
  return genericToolCardRenderer;
}

export function TimelineToolCard({
  entry,
  density,
  disclosureKey,
  defaultExpanded,
  readOnly,
  displayLabel,
  groupAnchorKey,
  workspaceRoot,
}: ToolCardProps) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const m = useMessages();
  const serverIcon = useMcpServerIcon(entry.toolSource?.key);
  const threadTarget = useThreadReadTarget(
    entry,
    ctx.activeThreadEnvironmentId,
    ctx.threadRef !== null,
  );
  const [labelCutOff, setLabelCutOff] = useState(false);
  const [alternateDetailOpen, setAlternateDetailOpen] = useState(false);
  const {
    expanded,
    policySignature,
    toggle: toggleDisclosure,
  } = useTimelineNodeDisclosure({
    nodeId: disclosureKey.startsWith("hop-tool:")
      ? disclosureKey
      : workEntryDisclosureId(disclosureKey),
    defaultExpanded: defaultExpanded || isWorkEntryPolicyDefaultExpanded(entry, ctx.detailPolicy),
    anchorKey: groupAnchorKey,
  });
  const model = deriveTimelineToolCardModel({
    entry,
    density,
    workspaceRoot: workspaceRoot ?? ctx.workspaceRoot,
    resolve: m,
    displayLabel,
    serverIcon,
    expanded,
    labelCutOff,
  });
  const toggle = (options?: TimelineDisclosureToggleOptions) => {
    if (model.canExpand) toggleDisclosure(options);
  };
  const labelRef = useRef<HTMLSpanElement>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const detailsId = useId();
  const detailPresence = useTimelineDisclosurePresence(model.canExpand && expanded, {
    resetKey: `${disclosureKey}\0${policySignature}`,
    panelRef: bodyRef,
  });
  const renderer = resolveToolCardRenderer(entry);
  const item = entry.projectedItem?.item;
  const wrapLabel = expanded && model.labelOnly;
  const threadLabel = threadReadLabel(model.label, entry, threadTarget, m);
  const accessibleLabel = threadLabel?.text ?? model.label;
  const accessibleDisplayText = model.failed
    ? gt`${{ label: accessibleLabel }}, tool call failed`
    : accessibleLabel;
  useBottomBoundaryCollapseRegistration({
    id: disclosureKey,
    label: accessibleLabel,
    level: 3,
    expanded: model.canExpand && expanded,
    bodyDomId: detailsId,
    headerRef,
    bodyRef,
    collapse: () => toggle({ preservePosition: false }),
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only layout knows whether the collapsed label fits
  useLayoutEffect(() => {
    const label = labelRef.current;
    if (!label || density !== "regular" || !model.labelOnly || expanded || !model.label) return;
    const measure = () => setLabelCutOff(label.scrollWidth > label.clientWidth);
    measure();
    return observeResize(label, measure);
  }, [density, expanded, model.label, model.labelOnly]);

  const canExpand = model.canExpand;
  const icon = (
    <ToolCardIcon
      model={model}
      density={density}
      surface="row"
      muted={!model.failed && !model.warning && !model.destructive}
    />
  );

  const notice = entry.structuredPayload;
  const mcpSignIn =
    notice?.type === "system_notice" &&
    notice.mcpSignIn !== undefined &&
    notice.providerThreadId !== null ? (
      <McpSignInAction
        environmentId={ctx.activeThreadEnvironmentId}
        threadId={notice.threadId}
        providerThreadId={notice.providerThreadId}
        server={notice.mcpSignIn.server}
        noticeAt={DateTime.toEpochMillis(notice.updatedAt)}
      />
    ) : null;

  const timestamp =
    item?.type !== "system_notice" ? (
      <TimelineRowTimestamp createdAt={entry.createdAt} timestampFormat={ctx.timestampFormat} />
    ) : null;

  const failureIcon =
    model.failed && !toolIconAcceptsTint(model.toolIcon) ? (
      <XIcon aria-hidden className={cn("size-3 shrink-0", failedToolIconClassName)} />
    ) : null;

  const exitCodeBadge =
    model.nonZeroExitCode !== null ? (
      <span
        data-tool-exit-code={model.nonZeroExitCode}
        className="inline-flex shrink-0 items-center rounded-sm border border-destructive/25 bg-error-surface px-1.5 py-px font-mono text-3xs leading-4 text-destructive tabular-nums"
      >
        <T>
          exit <Var>{model.nonZeroExitCode}</Var>
        </T>
      </span>
    ) : null;

  const headerProps = {
    entry,
    model,
    density,
    // WorkLogRow owns the leading icon column at regular density; compact rows have no icon slot,
    // so the custom header is the only place the icon can live there.
    leadingIconRendered: density === "regular",
  };
  const customHeader = renderer.renderHeader?.(headerProps);
  const customHeaderActions = renderer.renderHeaderActions?.(headerProps);
  const regularLabel = customHeader ?? (
    <div className="min-w-0 flex-1 overflow-hidden">
      <p className="flex min-w-0 w-full items-baseline gap-1.5 text-sm leading-6">
        <span
          ref={labelRef}
          onClick={
            wrapLabel
              ? (event) => {
                  const selection = window.getSelection();
                  if (
                    selection &&
                    !selection.isCollapsed &&
                    event.currentTarget.contains(selection.anchorNode)
                  ) {
                    event.stopPropagation();
                  }
                }
              : undefined
          }
          className={cn(
            mcpSignIn ? "min-w-0" : "min-w-0 flex-1",
            wrapLabel ? "whitespace-pre-wrap select-text! wrap-anywhere" : "truncate",
            model.headingClassName,
          )}
        >
          {threadLabel ? (
            <ThreadReadLabel label={threadLabel} linked={ctx.threadRef !== null} />
          ) : (
            model.label
          )}
        </span>
        {mcpSignIn}
      </p>
    </div>
  );
  const regularLineTrailing = customHeaderActions ? timestamp : undefined;
  const regularTrailing = customHeaderActions ? (
    canExpand ? (
      <ToolCardChevron expanded={expanded} wrapLabel={wrapLabel} />
    ) : null
  ) : (
    <>
      {customHeader ? null : model.diff ? (
        <DiffStatLabel
          layout="inline"
          additions={model.diff.additions}
          deletions={model.diff.deletions}
          className="text-2xs"
        />
      ) : null}
      {customHeaderActions ? null : exitCodeBadge}
      {timestamp}
      {failureIcon}
      {canExpand ? <ToolCardChevron expanded={expanded} wrapLabel={wrapLabel} /> : null}
    </>
  );

  const detailProps: ToolCardDetailProps = { entry, model, density };
  const details = renderer.renderDetails(detailProps);

  const compactHeaderButton = (
    <button
      ref={(node) => {
        headerRef.current = node;
      }}
      type="button"
      disabled={!canExpand}
      aria-expanded={canExpand ? expanded : undefined}
      aria-controls={canExpand && detailPresence.shouldRenderContent ? detailsId : undefined}
      aria-label={model.failed ? accessibleDisplayText : undefined}
      data-expandable={canExpand ? "true" : undefined}
      data-bottom-collapse-header={disclosureKey}
      onClick={() => toggle()}
      className={cn(
        "relative flex items-center justify-between gap-2.5 px-1.5 py-0.5 text-left transition-colors duration-150",
        customHeaderActions ? "min-w-0 flex-1" : "group/timeline-row request-hop-item",
        canExpand ? "cursor-pointer" : "cursor-default",
      )}
    >
      <span className="flex min-w-0 flex-1 items-center gap-2">
        {customHeader ?? (
          <>
            {icon}
            {threadLabel ? (
              <span className="request-hop-tool-thread min-w-0 truncate">
                <ThreadReadLabel label={threadLabel} linked={ctx.threadRef !== null} />
              </span>
            ) : (
              <span
                data-command={model.isCommand ? "true" : undefined}
                className={cn("request-hop-tool-target truncate", model.isCommand && "font-mono")}
              >
                {model.label}
              </span>
            )}
          </>
        )}
      </span>
      <span className="inline-flex shrink-0 items-center gap-1.75">
        {customHeader ? null : model.diff ? (
          <DiffStatLabel
            layout="inline"
            additions={model.diff.additions}
            deletions={model.diff.deletions}
            className="text-2xs"
          />
        ) : null}
        {customHeaderActions ? null : exitCodeBadge}
        {timestamp}
        {customHeader ? null : failureIcon}
        {canExpand ? (
          <ChevronRightIcon
            aria-hidden="true"
            data-open={expanded ? "true" : undefined}
            className="request-hop-chevron size-3 shrink-0"
          />
        ) : null}
      </span>
    </button>
  );

  const elevatedSurface = isElevatedToolCardSurface(entry);

  const content =
    density === "compact" ? (
      <div
        data-work-entry-id={entry.id}
        data-density={density}
        data-read-only={readOnly ? "true" : undefined}
        className="group/tool-card flex flex-col"
      >
        {customHeaderActions ? (
          <div
            className="group/timeline-row request-hop-item relative flex min-h-[26px] items-center"
            data-expandable={canExpand ? "true" : undefined}
          >
            {compactHeaderButton}
            <div className="flex shrink-0 items-center gap-1.5 pe-1">{customHeaderActions}</div>
          </div>
        ) : (
          compactHeaderButton
        )}
        {canExpand ? (
          <TimelineDisclosurePanel id={detailsId} presence={detailPresence}>
            <WorkLogDetails kind="compact">{details}</WorkLogDetails>
          </TimelineDisclosurePanel>
        ) : null}
      </div>
    ) : (
      <WorkLogRow
        detailsId={detailsId}
        data-work-entry-id={entry.id}
        data-density={density}
        data-card-surface={elevatedSurface ? "elevated" : "flat"}
        data-read-only={readOnly ? "true" : undefined}
        data-v2-item-type={item?.type}
        data-v2-item-visibility={entry.projectedItem?.visibility}
        onClick={canExpand ? () => toggle() : undefined}
        toggle={
          canExpand
            ? {
                ref: (node: HTMLDivElement | null) => {
                  headerRef.current = node;
                },
                role: "button" as const,
                tabIndex: 0 as const,
                "aria-label": accessibleDisplayText,
                "aria-expanded": expanded,
                onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
                  if (
                    event.target === event.currentTarget &&
                    (event.key === "Enter" || event.key === " ")
                  ) {
                    event.preventDefault();
                    toggle();
                  }
                },
              }
            : undefined
        }
        wrapLabel={wrapLabel}
        icon={icon}
        label={regularLabel}
        lineTrailing={regularLineTrailing}
        trailing={regularTrailing}
        headerActions={customHeaderActions}
      >
        <TimelineDisclosurePanel presence={detailPresence}>
          <WorkLogDetails
            kind={
              item?.type === "file_change" ? "compact-panel" : elevatedSurface ? "panel" : "text"
            }
          >
            {details}
          </WorkLogDetails>
        </TimelineDisclosurePanel>
      </WorkLogRow>
    );

  return (
    <ToolCardRenderStateContext value={{ alternateDetailOpen, setAlternateDetailOpen }}>
      {content}
    </ToolCardRenderStateContext>
  );
}

export interface ToolCardGroupProps {
  readonly id: string;
  readonly anchorKey?: string | undefined;
  readonly entries: ReadonlyArray<TimelineWorkEntry>;
  readonly summary: string;
  readonly density: TimelineToolCardDensity;
  readonly groupedEntries?: ReadonlyArray<TimelineWorkEntry> | undefined;
  readonly flatBlockItems?: ReadonlyArray<FlatActivityBlockItem> | undefined;
  readonly flatActivityBlock?: boolean | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly readOnly?: boolean | undefined;
  readonly defaultItemExpanded?: boolean | undefined;
  readonly renderSpecialEntry?: ((entry: TimelineWorkEntry) => ReactNode | null) | undefined;
  readonly renderCommentaryItem?: ((item: FlatActivityCommentaryItem) => ReactNode) | undefined;
}

const TOOL_CARD_GROUP_BATCH_SIZE = 48;

// The thumbnail strip below the group is its own virtualized row, so the gallery an expanded
// entry opens is built from the same entries rather than from the strip's mounted images.
export function useToolCardGroupViewedImages(
  groupedEntries: ReadonlyArray<TimelineWorkEntry>,
  workspaceRoot: string | undefined,
): ReadonlyArray<WorkGroupViewedImage> {
  const { threadRef, activeThreadEnvironmentId } = use(TimelineRowCtx);
  const gt = useGT();
  const fallbackName = gt({ context: "fallback name of an image without alt text" })`image`;
  const viewed = threadRef
    ? workEntriesViewedImagePaths(groupedEntries).flatMap((path) => {
        const asset = resolveViewedImageAsset(path, {
          threadId: threadRef.threadId,
          workspaceRoot,
        });
        return asset ? [{ path, asset }] : [];
      })
    : [];
  const environmentId = threadRef?.environmentId ?? activeThreadEnvironmentId;
  const urls = useAssetUrls(
    environmentId,
    viewed.map(({ asset }) => asset.resource),
  );
  return viewed.map(({ path, asset }, index) => {
    const url = urls[index];
    if (!url) return { path, item: null };
    const src = url + asset.srcFragment;
    const name = asset.alt.trim() || fallbackName;
    return {
      path,
      item: {
        src,
        name,
        actionsSource: assetMediaActionsSource({
          environmentId,
          resource: asset.resource,
          kind: "image",
          name: asset.alt || fallbackName,
          src,
          workspaceRoot,
        }),
      },
    };
  });
}

export function ToolCardGroup({
  id,
  anchorKey,
  entries,
  summary,
  density,
  groupedEntries = entries,
  flatBlockItems,
  flatActivityBlock = false,
  workspaceRoot,
  readOnly = false,
  defaultItemExpanded = false,
  renderSpecialEntry,
  renderCommentaryItem,
}: ToolCardGroupProps) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const syncLayout = useSyncLayout();
  const effectiveWorkspaceRoot = workspaceRoot ?? ctx.workspaceRoot;
  const effectiveAnchorKey = anchorKey ?? id;
  const { onToggleWorkEntry } = ctx;
  const [visibleCount, setVisibleCount] = useState(TOOL_CARD_GROUP_BATCH_SIZE);

  const items: ReadonlyArray<FlatActivityBlockItem> =
    flatBlockItems ?? entries.map((entry) => ({ kind: "work" as const, entry }));
  const viewedImages = useToolCardGroupViewedImages(groupedEntries, effectiveWorkspaceRoot);
  const groupView = {
    viewedImages,
    onToggleEntry: (options: TimelineDisclosureToggleOptions | undefined) =>
      onToggleWorkEntry(effectiveAnchorKey, options),
  };

  const entryDisclosureId = (entryId: string) => workEntryDisclosureId(entryId);
  const disclosureRuntime = ctx.disclosureRuntime;
  const minDisclosedCount = useSyncExternalStore(
    disclosureRuntime?.subscribe ?? noopSubscribe,
    () => {
      if (disclosureRuntime === undefined || items.length <= visibleCount) return 0;
      let minCount = 0;
      for (let index = visibleCount; index < items.length; index += 1) {
        const candidate = items[index]!;
        if (
          candidate.kind === "work" &&
          disclosureRuntime.readOverride(entryDisclosureId(candidate.entry.id)) === true
        ) {
          minCount = index + 1;
        }
      }
      return minCount;
    },
    () => 0,
  );

  const citedInsideBlock =
    ctx.citationRequest !== null &&
    items.some(
      (item) =>
        item.kind === "commentary" && item.message.id === ctx.citationRequest?.citation.messageId,
    );
  const effectiveLimit =
    ctx.findActive || citedInsideBlock
      ? items.length
      : Math.min(items.length, Math.max(visibleCount, minDisclosedCount));
  const visibleItems = items.slice(0, effectiveLimit);
  const remainingCount = items.length - visibleItems.length;

  return (
    <WorkGroupViewCtx value={groupView}>
      <div
        role={flatActivityBlock ? undefined : "region"}
        aria-label={flatActivityBlock ? undefined : summary}
        data-tool-card-group={flatActivityBlock ? undefined : id}
        data-commentary-activity-block={flatActivityBlock ? "" : undefined}
        className={
          flatActivityBlock
            ? "ms-3.5 overflow-clip border-s border-border/60 ps-2 pt-0.5 pb-0"
            : undefined
        }
      >
        <WorkLogList indent={density === "regular" && !flatActivityBlock}>
          {visibleItems.map((item) => {
            if (item.kind === "commentary") {
              return renderCommentaryItem ? renderCommentaryItem(item) : null;
            }
            const special = renderSpecialEntry?.(item.entry);
            if (special !== null && special !== undefined) return special;
            return (
              <TimelineToolCard
                key={item.entry.id}
                entry={item.entry}
                density={density}
                disclosureKey={entryDisclosureId(item.entry.id)}
                defaultExpanded={defaultItemExpanded}
                readOnly={readOnly}
                groupAnchorKey={effectiveAnchorKey}
                workspaceRoot={effectiveWorkspaceRoot}
              />
            );
          })}
          {remainingCount > 0 ? (
            <WorkLogButton
              data-tool-group-show-more={flatActivityBlock ? undefined : ""}
              data-flat-activity-show-more={flatActivityBlock ? "" : undefined}
              onClick={() => {
                onToggleWorkEntry(effectiveAnchorKey);
                setVisibleCount(
                  (current) => Math.max(current, effectiveLimit) + TOOL_CARD_GROUP_BATCH_SIZE,
                );
                syncLayout();
              }}
              icon={
                <ChevronRightIcon
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-icon-muted"
                />
              }
              label={gt`${plural(
                { count: remainingCount },
                {
                  one: part`Show more (${{ count: remainingCount }} left)`,
                  other: part`Show more (${{ count: remainingCount }} left)`,
                },
              )}`}
            />
          ) : null}
        </WorkLogList>
      </div>
    </WorkGroupViewCtx>
  );
}
