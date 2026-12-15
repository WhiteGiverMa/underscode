import { mSource } from "gt-react";
import type { ReactNode } from "react";
import {
  toolGroupAction,
  workEntryViewedImagePath,
} from "@t3tools/client-runtime/work-log/presentation";
import { turnItemNeedsDetailFetch } from "@t3tools/client-runtime/work-log/item-detail";
import type { ToolActivityIcon } from "@t3tools/contracts";
import {
  claudeSkillInvocation,
  isCodeEngineExecTool,
  isJavaScriptReplTool,
} from "@t3tools/shared/toolActivity";
import {
  workEntryDisplayIndicatesToolFailure,
  workEntrySignalsSevereFailure,
  workLogEntryIsToolLike,
} from "../../session-logic";
import type { MessageResolver } from "../../i18n/messages";
import { workEntryDisplayLabel, workEntryReadOutput } from "./MessagesTimeline.logic";
import { requestHopToolDiffCounts, requestHopToolTarget } from "./TimelineRequestHop.logic";
import {
  buildToolCallExpandedBody,
  workEntryIconName,
  workEntryRawCommand,
  workToneIcon,
} from "./TimelineWorkEntryRow.logic";
import type { TimelineWorkEntry } from "./timelineRowContext";
import { failedToolIconClassName } from "./TimelineToolActivityIcon";
import { inspectorHasDetail, inspectorRepeatsLabel } from "./V2ItemInspector.logic";

export type TimelineToolCardDensity = "compact" | "regular";

export interface TimelineToolCardModelOptions {
  readonly entry: TimelineWorkEntry;
  readonly density: TimelineToolCardDensity;
  readonly workspaceRoot?: string | undefined;
  readonly resolve?: MessageResolver | undefined;
  readonly displayLabel?: string | undefined;
  readonly serverIcon?: ToolActivityIcon | undefined;
  readonly expanded?: boolean | undefined;
  readonly labelCutOff?: boolean | undefined;
}

export interface TimelineToolCardModel {
  readonly density: TimelineToolCardDensity;
  readonly label: string;
  readonly canExpand: boolean;
  readonly failed: boolean;
  readonly warning: boolean;
  readonly destructive: boolean;
  readonly iconName: ReturnType<typeof workEntryIconName>;
  readonly toolIcon: ToolActivityIcon | undefined;
  readonly iconClassName: string;
  readonly headingClassName: string;
  readonly diff: ReturnType<typeof requestHopToolDiffCounts>;
  readonly nonZeroExitCode: number | null;
  readonly isCommand: boolean;
  readonly fileRead: boolean;
  readonly plainOutput: string | null | undefined;
  readonly viewedImagePath: string | null;
  readonly showsPlainToolOutput: boolean;
  readonly labelOnly: boolean;
}

export function deriveEntryFacts(entry: TimelineWorkEntry, workspaceRoot: string | undefined) {
  const item = entry.projectedItem?.item;
  const viewedImagePath = workEntryViewedImagePath(entry);
  const payload = entry.structuredPayload;
  const skill =
    payload?.type === "dynamic_tool"
      ? claudeSkillInvocation(payload.toolName, payload.input, payload.output)
      : undefined;
  const fileRead = toolGroupAction(entry) === "read";
  const plainOutput = fileRead
    ? workEntryReadOutput(entry, workspaceRoot)
    : skill
      ? (skill.args ?? null)
      : undefined;
  const showsPlainToolOutput =
    plainOutput !== undefined &&
    item !== undefined &&
    (turnItemNeedsDetailFetch(item) ||
      (fileRead && item.type === "dynamic_tool" && item.output != null));
  return { item, viewedImagePath, payload, fileRead, plainOutput, showsPlainToolOutput };
}

export function deriveToolCardPresentation(
  entry: TimelineWorkEntry,
  serverIcon: ToolActivityIcon | undefined,
) {
  const failed = workEntryDisplayIndicatesToolFailure(entry);
  const warning = entry.sourceActivityKind === "runtime.warning";
  const destructive =
    !warning && failed && (workEntrySignalsSevereFailure(entry) || !workLogEntryIsToolLike(entry));
  const iconName = warning || destructive ? "circle-alert" : workEntryIconName(entry);
  const toolIcon =
    warning || destructive ? undefined : (entry.toolIcon ?? entry.toolSource?.icon ?? serverIcon);
  const iconClassName = warning
    ? "text-warning"
    : destructive
      ? "text-destructive"
      : failed
        ? failedToolIconClassName
        : entry.tone === "tool"
          ? "text-icon-muted"
          : workToneIcon(entry.tone).className;
  const headingClassName = warning
    ? "font-medium text-warning"
    : destructive
      ? "font-medium text-destructive"
      : workLogEntryIsToolLike(entry)
        ? "text-secondary-label"
        : "text-foreground/80";
  return { failed, warning, destructive, iconName, toolIcon, iconClassName, headingClassName };
}

export function canToolCardExpand(
  entry: TimelineWorkEntry,
  options: {
    readonly target: string;
    readonly workspaceRoot?: string | undefined;
    readonly resolve?: MessageResolver | undefined;
    readonly expanded?: boolean | undefined;
    readonly labelCutOff?: boolean | undefined;
  },
): boolean {
  const resolve = options.resolve ?? mSource;
  const { item, viewedImagePath, payload, plainOutput, showsPlainToolOutput } = deriveEntryFacts(
    entry,
    options.workspaceRoot,
  );

  if (isCodeEngineToolCardEntry(entry) && payload?.type === "dynamic_tool") {
    const ptc = payload.metadata?.ptc;
    const traces =
      typeof ptc === "object" && ptc !== null
        ? (ptc as Readonly<Record<string, unknown>>).traces
        : payload.metadata?.toolCalls;
    if (Array.isArray(traces) && traces.length > 0) return true;
  }
  if (item !== undefined && inspectorRepeatsLabel(item, options.target)) {
    return options.expanded === true || options.labelCutOff === true;
  }
  if (plainOutput !== undefined) {
    return Boolean(plainOutput || viewedImagePath || entry.questionAnswer || showsPlainToolOutput);
  }
  if (item !== undefined) {
    if (entry.itemType === "reasoning") {
      return Boolean(
        entry.detail?.trim() || (item.type === "reasoning" && item.textOmitted === true),
      );
    }
    return Boolean(viewedImagePath || entry.questionAnswer || inspectorHasDetail(item));
  }
  return Boolean(
    workEntryRawCommand(entry) ||
    entry.command?.trim() ||
    entry.detail?.trim() ||
    entry.changedFiles?.length ||
    viewedImagePath ||
    buildToolCallExpandedBody(
      entry,
      options.workspaceRoot,
      options.target,
      viewedImagePath ?? null,
      resolve,
    ),
  );
}

export function deriveTimelineToolCardModel({
  entry,
  density,
  workspaceRoot,
  resolve = mSource,
  displayLabel,
  serverIcon,
  expanded = false,
  labelCutOff = false,
}: TimelineToolCardModelOptions): TimelineToolCardModel {
  const label =
    density === "compact"
      ? requestHopToolTarget(entry, workspaceRoot, resolve)
      : (displayLabel ?? workEntryDisplayLabel(entry, workspaceRoot, resolve));
  const { item, viewedImagePath, payload, fileRead, plainOutput, showsPlainToolOutput } =
    deriveEntryFacts(entry, workspaceRoot);
  const { failed, warning, destructive, iconName, toolIcon, iconClassName, headingClassName } =
    deriveToolCardPresentation(entry, serverIcon);

  const commandPayload = item?.type === "command_execution" ? item : payload;
  const nonZeroExitCode =
    entry.toolLifecycleStatus !== "inProgress" &&
    commandPayload?.type === "command_execution" &&
    commandPayload.exitCode !== undefined &&
    commandPayload.exitCode !== 0
      ? commandPayload.exitCode
      : null;

  return {
    density,
    label,
    canExpand: canToolCardExpand(entry, {
      target: label,
      workspaceRoot,
      resolve,
      expanded: density === "regular" && expanded,
      labelCutOff: density === "regular" && labelCutOff,
    }),
    failed,
    warning,
    destructive,
    iconName,
    toolIcon,
    iconClassName,
    headingClassName,
    diff: requestHopToolDiffCounts(entry),
    nonZeroExitCode,
    isCommand: Boolean(entry.command?.trim()),
    fileRead,
    plainOutput,
    viewedImagePath,
    showsPlainToolOutput,
    labelOnly: item !== undefined && inspectorRepeatsLabel(item, label),
  };
}

export function isCodeEngineToolCardEntry(entry: TimelineWorkEntry): boolean {
  const payload = entry.structuredPayload;
  const driver = payload?.nativeItemRef?.driver ?? entry.projectedItem?.item.nativeItemRef?.driver;
  return (
    payload?.type === "dynamic_tool" &&
    (isCodeEngineExecTool(payload.toolName, driver) || isJavaScriptReplTool(payload.toolName))
  );
}

export function isShellToolCardEntry(entry: TimelineWorkEntry): boolean {
  const payload = entry.structuredPayload;
  return Boolean(
    entry.command?.trim() ||
    (payload?.type === "dynamic_tool" &&
      payload.toolName !== null &&
      ["command_execution", "shell", "bash", "exec_command"].includes(payload.toolName)),
  );
}

export const GENERIC_TOOL_CARD_PRIORITY = 0;

export interface ToolCardHeaderProps {
  readonly entry: TimelineWorkEntry;
  readonly model: TimelineToolCardModel;
  readonly density: TimelineToolCardDensity;
  readonly leadingIconRendered: boolean;
}

export interface ToolCardDetailProps {
  readonly entry: TimelineWorkEntry;
  readonly model: TimelineToolCardModel;
  readonly density: TimelineToolCardDensity;
}

export interface ToolCardRenderer {
  readonly id: string;
  readonly priority: number;
  readonly matches: (entry: TimelineWorkEntry) => boolean;
  readonly renderHeader?: (props: ToolCardHeaderProps) => ReactNode;
  readonly renderHeaderActions?: (props: ToolCardHeaderProps) => ReactNode;
  readonly renderDetails: (props: ToolCardDetailProps) => ReactNode;
}
