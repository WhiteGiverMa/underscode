import type { MessageId, RunId, RuntimeRequestId } from "@t3tools/contracts";
import {
  DEFAULT_TIMELINE_BOTTOM_COLLAPSE,
  DEFAULT_TIMELINE_COMMENTARY,
  DEFAULT_TIMELINE_PROCESS_MODE,
  DEFAULT_TIMELINE_REQUEST_CARDS,
  type ClientSettings,
  type TimelineBottomCollapse,
  type TimelineCommentaryMode,
  type TimelineProcessMode,
} from "@t3tools/contracts/settings";
import { toolGroupAction } from "@t3tools/client-runtime/work-log/presentation";
import {
  resolveT3McpSummaryAction,
  type T3McpToolSummaryAction,
} from "@t3tools/shared/t3McpToolPresentation";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import {
  workEntryDisplayIndicatesToolFailure,
  workEntrySignalsSevereFailure,
  workLogEntryIsToolLike,
  type TimelineEntry,
  type WorkLogEntry,
} from "../../session-logic";

export type TimelinePolicySettingsInput = Partial<
  Pick<
    ClientSettings,
    "timelineProcessMode" | "timelineCommentary" | "timelineRequestCards" | "timelineBottomCollapse"
  >
>;

export interface TimelineDetailPolicy {
  readonly processMode: TimelineProcessMode;
  readonly commentary: TimelineCommentaryMode;
  readonly requestCards: boolean;
  readonly bottomCollapse: TimelineBottomCollapse;
}

export function resolveTimelineDetailPolicy(
  settings: TimelinePolicySettingsInput,
): TimelineDetailPolicy {
  return {
    processMode: settings.timelineProcessMode ?? DEFAULT_TIMELINE_PROCESS_MODE,
    commentary: settings.timelineCommentary ?? DEFAULT_TIMELINE_COMMENTARY,
    requestCards: settings.timelineRequestCards ?? DEFAULT_TIMELINE_REQUEST_CARDS,
    bottomCollapse: settings.timelineBottomCollapse ?? DEFAULT_TIMELINE_BOTTOM_COLLAPSE,
  };
}

export function timelineDetailPolicySignature(policy: TimelineDetailPolicy | undefined): string {
  if (policy === undefined) return "default";
  return `${policy.processMode}:${policy.commentary}:${policy.requestCards ? "req" : "flat"}`;
}

export function isProcessGrouped(policy: TimelineDetailPolicy | undefined): boolean {
  return (policy?.processMode ?? DEFAULT_TIMELINE_PROCESS_MODE) === "grouped";
}

export function isProcessContentDefaultCollapsed(
  policy: TimelineDetailPolicy | undefined,
): boolean {
  return (policy?.processMode ?? DEFAULT_TIMELINE_PROCESS_MODE) !== "full";
}

export function isCommentaryGrouped(policy: TimelineDetailPolicy | undefined): boolean {
  return (
    (policy?.processMode ?? DEFAULT_TIMELINE_PROCESS_MODE) === "grouped" &&
    (policy?.commentary ?? DEFAULT_TIMELINE_COMMENTARY) === "grouped"
  );
}

export interface TimelineSafetyOptions {
  readonly pendingApprovalRequestIds?: ReadonlySet<RuntimeRequestId> | undefined;
}

const SUBAGENT_T3_SUMMARY_ACTIONS: ReadonlySet<T3McpToolSummaryAction> = new Set([
  "delegate",
  "task-cancel",
  "thread-create",
  "thread-send",
  "attachment-send",
  "thread-interrupt",
  "workflow-stop",
]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function resolveWorkEntryRawToolName(entry: WorkLogEntry): string {
  const item = entry.projectedItem?.item ?? entry.structuredPayload;
  const data = asRecord(entry.toolData);
  if (item?.type === "dynamic_tool" && item.toolName) {
    return item.toolName;
  }
  if (typeof data?.["server"] === "string" && typeof data?.["tool"] === "string") {
    return `${data["server"]}.${data["tool"]}`;
  }
  if (typeof data?.["toolName"] === "string") {
    return data["toolName"];
  }
  if (typeof data?.["tool"] === "string") {
    return data["tool"];
  }
  return entry.toolTitle ?? entry.label;
}

export function resolveWorkEntryT3SummaryAction(
  entry: WorkLogEntry,
): T3McpToolSummaryAction | null {
  const item = entry.projectedItem?.item ?? entry.structuredPayload;
  const data = asRecord(entry.toolData);
  const toolName = resolveWorkEntryRawToolName(entry);
  const toolInput =
    item?.type === "dynamic_tool"
      ? item.input
      : (data?.["arguments"] ?? data?.["input"] ?? data?.["rawInput"]);
  return resolveT3McpSummaryAction(toolName, toolInput);
}

const UNAMBIGUOUS_SUBAGENT_DYNAMIC_TOOLS: ReadonlySet<string> = new Set([
  "delegate_task",
  "t3_thread_send",
  "invoke_subagent",
]);

function matchesSubagentDynamicToolName(rawToolName: string): boolean {
  const normalized = rawToolName.trim().toLowerCase();
  if (normalized.length === 0) return false;
  if (normalized === "send_message" || normalized === "default_api:send_message") {
    return true;
  }
  const strippedMcp = normalized.startsWith("mcp__")
    ? normalized.split("__").slice(2).join("__") || normalized
    : normalized;
  const strippedColon = strippedMcp.includes(":")
    ? strippedMcp.slice(strippedMcp.lastIndexOf(":") + 1)
    : strippedMcp;
  const bare = strippedColon.includes(".")
    ? strippedColon.slice(strippedColon.lastIndexOf(".") + 1)
    : strippedColon;
  return UNAMBIGUOUS_SUBAGENT_DYNAMIC_TOOLS.has(bare);
}

export function isSubagentTimelineWorkEntry(entry: WorkLogEntry): boolean {
  const projectedItem = entry.projectedItem?.item ?? entry.structuredPayload;
  const projectedType = projectedItem?.type;
  const isSubagentCompletionNotice =
    projectedItem?.type === "notification" &&
    (projectedItem.source.kind === "subagent" || projectedItem.source.kind === "delegated_task");
  const dynamicToolName =
    projectedItem?.type === "dynamic_tool"
      ? (projectedItem.toolName ?? "")
      : entry.itemType === "dynamic_tool"
        ? resolveWorkEntryRawToolName(entry)
        : "";
  if (
    projectedType === "subagent" ||
    projectedType === "thread_created" ||
    isSubagentCompletionNotice ||
    entry.itemType === "subagent" ||
    entry.itemType === "thread_created" ||
    entry.agentRole !== undefined ||
    matchesSubagentDynamicToolName(dynamicToolName)
  ) {
    return true;
  }
  const t3Action = resolveWorkEntryT3SummaryAction(entry);
  if (t3Action !== null && SUBAGENT_T3_SUMMARY_ACTIONS.has(t3Action)) {
    return true;
  }
  return toolGroupAction(entry) === "thread-create";
}

export function isCollapsibleWorkEntry(entry: WorkLogEntry): boolean {
  if (entry.itemType === "reasoning" || entry.tone === "thinking") return true;
  if (isSubagentTimelineWorkEntry(entry)) return false;
  if (entry.itemType === "command_execution" || entry.command !== undefined) return true;
  if (
    entry.itemType === "file_change" ||
    (entry.changedFiles !== undefined && entry.changedFiles.length > 0)
  ) {
    return true;
  }
  const action = toolGroupAction(entry);
  return action === "command" || action === "edit";
}

export function isWorkEntryPolicyDefaultExpanded(
  entry: WorkLogEntry,
  policy: TimelineDetailPolicy | undefined,
): boolean {
  if (policy === undefined || policy.processMode !== "full") return false;
  return isCollapsibleWorkEntry(entry);
}

export function isTimelineSteerEntry(entry: TimelineEntry): boolean {
  return (
    entry.kind === "message" &&
    entry.message.role === "user" &&
    (entry.message.inputIntent === "steer" ||
      entry.message.inputIntent === "promoted_queued_to_steer")
  );
}

export function isAsyncAssistantTimelineEntry(entry: TimelineEntry): boolean {
  return (
    entry.kind === "message" &&
    entry.message.role === "assistant" &&
    entry.projectedItem?.item.type === "assistant_message" &&
    entry.projectedItem.item.delivery === "async"
  );
}

export interface DeriveTerminalAssistantReplyOptions {
  readonly unsettledRunId?: RunId | null | undefined;
  readonly isWorking?: boolean | undefined;
  readonly turnEnded?: boolean | undefined;
  readonly runlessWorkActive?: boolean | undefined;
  readonly nonTerminalEntryIds?: ReadonlySet<string> | undefined;
}

function workEntryAdvancesActiveAssistantTurn(entry: WorkLogEntry): boolean {
  const item = entry.projectedItem?.item ?? entry.structuredPayload;
  if (
    entry.sourceActivityKind === "context-compaction" ||
    entry.itemType === "system_notice" ||
    entry.itemType === "notification" ||
    item?.type === "system_notice" ||
    item?.type === "notification" ||
    item?.type === "compaction" ||
    item?.type === "thread_created" ||
    entry.itemType === "thread_created"
  ) {
    return false;
  }
  return (
    entry.itemType === "reasoning" ||
    entry.tone === "thinking" ||
    entry.tone === "tool" ||
    workLogEntryIsToolLike(entry)
  );
}

export function deriveTerminalAssistantReplyIds(
  timelineEntries: ReadonlyArray<TimelineEntry>,
  options?: DeriveTerminalAssistantReplyOptions,
): {
  readonly entryIds: ReadonlySet<string>;
  readonly messageIds: ReadonlySet<MessageId>;
  readonly overtakenEntryIds: ReadonlySet<string>;
} {
  const lastByResponseKey = new Map<
    string,
    {
      readonly entryId: string;
      readonly messageId: MessageId;
      readonly phase: string | undefined;
      overtakenByWork: boolean;
    }
  >();
  const overtakenEntryIds = new Set<string>(options?.nonTerminalEntryIds);
  let nullTurnResponseIndex = 0;

  for (const timelineEntry of timelineEntries) {
    if (timelineEntry.kind === "work") {
      if (workEntryAdvancesActiveAssistantTurn(timelineEntry.entry)) {
        const responseKey = timelineEntry.entry.runId
          ? `turn:${timelineEntry.entry.runId}`
          : `unkeyed:${nullTurnResponseIndex}`;
        const candidate = lastByResponseKey.get(responseKey);
        if (candidate !== undefined && candidate.phase !== "final_answer") {
          candidate.overtakenByWork = true;
        }
      }
      continue;
    }
    if (timelineEntry.kind !== "message") continue;
    const { message } = timelineEntry;
    if (message.role === "user") {
      if (!isTimelineSteerEntry(timelineEntry)) {
        nullTurnResponseIndex += 1;
      }
      continue;
    }
    if (
      message.role !== "assistant" ||
      isAsyncAssistantTimelineEntry(timelineEntry) ||
      options?.nonTerminalEntryIds?.has(timelineEntry.id) === true
    ) {
      continue;
    }
    const responseKey = message.runId
      ? `turn:${message.runId}`
      : `unkeyed:${nullTurnResponseIndex}`;
    const phase =
      timelineEntry.projectedItem?.item.type === "assistant_message"
        ? timelineEntry.projectedItem.item.phase
        : undefined;
    const previous = lastByResponseKey.get(responseKey);
    if (previous !== undefined && previous.phase !== "final_answer") {
      overtakenEntryIds.add(previous.entryId);
    }
    lastByResponseKey.set(responseKey, {
      entryId: timelineEntry.id,
      messageId: message.id,
      phase,
      overtakenByWork: false,
    });
  }

  const activeTurnStillRunning = options?.isWorking === true && options.turnEnded !== true;
  const activeKeyedResponseKey =
    activeTurnStillRunning && options?.unsettledRunId != null
      ? `turn:${options.unsettledRunId}`
      : null;
  const activeRunlessResponseKey =
    activeTurnStillRunning && options?.runlessWorkActive === true
      ? `unkeyed:${nullTurnResponseIndex}`
      : null;

  const entryIds = new Set<string>();
  const messageIds = new Set<MessageId>();
  for (const [responseKey, item] of lastByResponseKey) {
    const isActiveUnsettledResponse =
      responseKey === activeKeyedResponseKey || responseKey === activeRunlessResponseKey;
    if (isActiveUnsettledResponse && (item.overtakenByWork || item.phase === "commentary")) {
      overtakenEntryIds.add(item.entryId);
      continue;
    }
    entryIds.add(item.entryId);
    messageIds.add(item.messageId);
  }
  return { entryIds, messageIds, overtakenEntryIds };
}

export function deriveSteerDetachedAssistantEntryIds(
  timelineEntries: ReadonlyArray<TimelineEntry>,
): ReadonlySet<string> {
  const detached = new Set<string>();
  for (let index = 0; index < timelineEntries.length; index += 1) {
    if (!isTimelineSteerEntry(timelineEntries[index]!)) continue;
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      const candidate = timelineEntries[cursor]!;
      if (isAsyncAssistantTimelineEntry(candidate)) continue;
      if (candidate.kind === "message" && candidate.message.role === "assistant") {
        detached.add(candidate.id);
        break;
      }
      if (candidate.kind === "work" && candidate.entry.itemType === "reasoning") continue;
      break;
    }
  }
  return detached;
}

export function collectSuppressedAppOwnedDelegateWorkEntryIds(
  timelineEntries: ReadonlyArray<TimelineEntry>,
): ReadonlySet<string> {
  const childrenByRun = new Map<RunId, Set<string>>();
  for (const entry of timelineEntries) {
    if (entry.kind !== "event" || entry.projectedItem.item.type !== "subagent") continue;
    const item = entry.projectedItem.item;
    if (item.origin !== "app_owned" || item.runId === null) continue;
    const children = childrenByRun.get(item.runId) ?? new Set<string>();
    children.add(item.subagentId);
    childrenByRun.set(item.runId, children);
  }
  const suppressed = new Set<string>();
  if (childrenByRun.size === 0) return suppressed;
  for (const entry of timelineEntries) {
    if (entry.kind !== "work" || workEntryDisplayIndicatesToolFailure(entry.entry)) continue;
    const item = entry.entry.projectedItem?.item ?? entry.entry.structuredPayload;
    if (
      item?.type !== "dynamic_tool" ||
      item.runId === null ||
      (item.status !== "running" && item.status !== "completed") ||
      resolveWorkEntryT3SummaryAction(entry.entry) !== "delegate"
    ) {
      continue;
    }
    const output = compactDynamicToolOutput(item.output);
    if (output?.isError) continue;
    if (
      output?.taskId !== undefined &&
      childrenByRun.get(item.runId)?.has(output.taskId) === true
    ) {
      suppressed.add(entry.entry.id);
    }
  }
  return suppressed;
}

export function withoutSubagentDelegationEntries(
  timelineEntries: ReadonlyArray<TimelineEntry>,
): TimelineEntry[] {
  const suppressedIds = collectSuppressedAppOwnedDelegateWorkEntryIds(timelineEntries);
  if (suppressedIds.size === 0) return [...timelineEntries];
  return timelineEntries.filter(
    (entry) => entry.kind !== "work" || !suppressedIds.has(entry.entry.id),
  );
}

export function isTimelineWorkEntryRequiredVisible(
  entry: WorkLogEntry,
  options?: TimelineSafetyOptions,
): boolean {
  const item = entry.projectedItem?.item ?? entry.structuredPayload;
  if (
    entry.tone === "error" ||
    entry.itemType === "error" ||
    entry.sourceActivityKind === "runtime.error" ||
    item?.type === "error" ||
    workEntrySignalsSevereFailure(entry)
  ) {
    return true;
  }
  if (
    item?.type === "user_input_request" ||
    entry.itemType === "user_input_request" ||
    entry.sourceItemType === "user_input_request" ||
    entry.questionAnswer !== undefined
  ) {
    return true;
  }
  if (item?.type === "approval_request" || entry.itemType === "approval_request") {
    if (item?.type === "approval_request" && options?.pendingApprovalRequestIds !== undefined) {
      if (options.pendingApprovalRequestIds.has(item.requestId)) return true;
    } else if (entry.toolLifecycleStatus !== "completed") {
      return true;
    }
  }
  return false;
}

export function isTimelineEntryRequiredVisible(
  entry: TimelineEntry,
  options?: TimelineSafetyOptions & { readonly isTerminalReply?: boolean | undefined },
): boolean {
  if (entry.kind === "work") {
    return isTimelineWorkEntryRequiredVisible(entry.entry, options);
  }
  if (entry.kind === "event") {
    const { item } = entry.projectedItem;
    return (
      item.type === "error" ||
      item.type === "fork" ||
      item.type === "handoff" ||
      item.type === "run_interrupt_result" ||
      item.type === "secret_request" ||
      item.type === "feedback_request" ||
      item.type === "handoff_request" ||
      item.type === "link_request" ||
      (item.type === "compaction" && item.status !== "completed")
    );
  }
  if (entry.kind === "message") {
    return (
      entry.message.role === "user" ||
      options?.isTerminalReply === true ||
      isAsyncAssistantTimelineEntry(entry)
    );
  }
  return true;
}

export interface ResolvedTimelineEntryPolicy {
  readonly grouped: boolean;
  readonly collapsed: boolean;
  readonly pinnedBySafetyInvariant: boolean;
}

export function resolveTimelineEntryPolicy(
  policy: TimelineDetailPolicy,
  entry: TimelineEntry,
  options?: TimelineSafetyOptions & { readonly isTerminalReply?: boolean | undefined },
): ResolvedTimelineEntryPolicy {
  if (isTimelineEntryRequiredVisible(entry, options)) {
    const collapsed =
      entry.kind === "work" && isCollapsibleWorkEntry(entry.entry)
        ? isProcessContentDefaultCollapsed(policy)
        : false;
    return {
      grouped: false,
      collapsed,
      pinnedBySafetyInvariant: true,
    };
  }
  if (entry.kind === "work") {
    if (isSubagentTimelineWorkEntry(entry.entry)) {
      return { grouped: false, collapsed: false, pinnedBySafetyInvariant: false };
    }
    const grouped = isProcessGrouped(policy);
    const collapsed = isCollapsibleWorkEntry(entry.entry)
      ? isProcessContentDefaultCollapsed(policy)
      : grouped;
    return { grouped, collapsed, pinnedBySafetyInvariant: false };
  }
  if (entry.kind === "event") {
    if (entry.projectedItem.item.type === "subagent") {
      return { grouped: false, collapsed: false, pinnedBySafetyInvariant: false };
    }
    const grouped = isProcessGrouped(policy);
    return { grouped, collapsed: grouped, pinnedBySafetyInvariant: false };
  }
  if (entry.kind === "message" && entry.message.role === "assistant") {
    const grouped = isCommentaryGrouped(policy);
    return { grouped, collapsed: grouped, pinnedBySafetyInvariant: false };
  }
  return { grouped: false, collapsed: false, pinnedBySafetyInvariant: false };
}
