import type { MessageId } from "@t3tools/contracts";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import {
  attemptGroupDisclosureId,
  normalizeDisclosureNodeId,
  requestHopCardDisclosureId,
  requestTurnGroupDisclosureId,
  type TimelineDisclosureState,
} from "./timelineDisclosureStore";

export interface TimelineRowTarget {
  readonly entryId: string;
  readonly rowId: string;
  readonly messageId?: MessageId;
  /** Outer disclosure that must be revealed before the entry can be reached. */
  readonly expandBlockId?: string;
  /** All nested disclosures, outermost first, when a row contains more than one. */
  readonly expandBlockIds?: readonly string[];
}

function requestGroupItems(row: Extract<MessagesTimelineRow, { kind: "request-turn-group" }>) {
  return row.items ?? row.hops.map((hop) => ({ kind: "hop" as const, hop }));
}

// Local disclosures reuse the same rows. Build the index lazily on the first open hop.
const requestParentsByRows = new WeakMap<ReadonlyArray<MessagesTimelineRow>, Map<string, string>>();

/** Replay overrides in action order so a later parent close wins, including after restore. */
export function requestGroupsForExpandedHops(
  rows: ReadonlyArray<MessagesTimelineRow>,
  state: TimelineDisclosureState,
): string[] {
  let parents = requestParentsByRows.get(rows);
  const groups = new Set<string>();
  for (const [id, expanded] of state.overrides) {
    if (!expanded) {
      groups.delete(id);
      continue;
    }
    if (!id.startsWith("hop-card:")) continue;
    if (!parents) {
      parents = new Map();
      for (const row of rows) {
        if (row.kind !== "request-turn-group") continue;
        for (const hop of row.hops) parents.set(requestHopCardDisclosureId(hop.id), row.id);
      }
      requestParentsByRows.set(rows, parents);
    }
    const parent = parents.get(id);
    if (parent && !state.overrides.get(parent)) groups.add(parent);
  }
  return [...groups];
}

/**
 * Maps timeline entries and nested card content to the LegendList row that owns them.
 * Find, citations, read-aloud, and virtualization all use this index so new row kinds
 * do not need their own special-case target lookup.
 */
export function collectTimelineRowTargets(
  rows: ReadonlyArray<MessagesTimelineRow>,
): ReadonlyMap<string, TimelineRowTarget> {
  const targets = new Map<string, TimelineRowTarget>();
  const add = (
    entryId: string,
    rowId: string,
    messageId?: MessageId,
    expandBlockId?: string,
    nestedExpandBlockId?: string,
  ) => {
    const expandBlockIds =
      expandBlockId === undefined
        ? nestedExpandBlockId === undefined
          ? []
          : [nestedExpandBlockId]
        : nestedExpandBlockId === undefined || nestedExpandBlockId === expandBlockId
          ? [expandBlockId]
          : [expandBlockId, nestedExpandBlockId];
    targets.set(entryId, {
      entryId,
      rowId,
      ...(messageId === undefined ? {} : { messageId }),
      ...(expandBlockIds[0] === undefined ? {} : { expandBlockId: expandBlockIds[0] }),
      ...(expandBlockIds.length > 1 ? { expandBlockIds } : {}),
    });
  };
  const addWorkEntries = (
    entries: ReadonlyArray<{ readonly id: string }>,
    rowId: string,
    expandBlockId?: string,
    nestedExpandBlockId?: string,
  ) => {
    for (const entry of entries)
      add(entry.id, rowId, undefined, expandBlockId, nestedExpandBlockId);
  };
  const addGroupedRowTargets = (
    row:
      | Extract<MessagesTimelineRow, { kind: "work-live" }>
      | Extract<MessagesTimelineRow, { kind: "work-toggle" }>
      | Extract<MessagesTimelineRow, { kind: "thinking" }>,
    outerExpandId: string | undefined,
    includeFoldedTargets = false,
  ) => {
    if (row.flatBlockItems) {
      for (const item of row.flatBlockItems) {
        if (item.kind === "work") {
          add(item.entry.id, row.id, undefined, outerExpandId, `work-entry:${item.entry.id}`);
        } else {
          add(item.id, row.id, item.message.id, outerExpandId);
        }
      }
      return;
    }
    for (const entry of row.groupedEntries ?? []) {
      add(entry.id, row.id, undefined, outerExpandId, `work-entry:${entry.id}`);
    }
    if (!includeFoldedTargets) return;
    for (const entryId of "hiddenEntryIds" in row ? (row.hiddenEntryIds ?? []) : []) {
      if (!targets.has(entryId)) {
        add(entryId, row.id, undefined, outerExpandId, `work-entry:${entryId}`);
      }
    }
    for (const commentary of "foldedCommentaries" in row ? (row.foldedCommentaries ?? []) : []) {
      if (!targets.has(commentary.id)) {
        add(commentary.id, row.id, commentary.message.id, outerExpandId);
      }
    }
  };
  const addHopTargets = (
    hop: Extract<MessagesTimelineRow, { kind: "request-hop" }>,
    rowId: string,
    expandBlockId?: string,
  ) => {
    if (hop.reply !== undefined && !targets.has(hop.reply.id)) {
      add(hop.reply.id, rowId, hop.reply.message.id, expandBlockId);
    }
    for (const block of hop.blocks) {
      if (block.kind === "reasoning") {
        addWorkEntries(block.entries, rowId, expandBlockId, `work-entry:${block.id}`);
      } else {
        for (const tool of block.entries) {
          add(tool.id, rowId, undefined, expandBlockId, `work-entry:${tool.id}`);
        }
      }
    }
  };

  for (const row of rows) {
    switch (row.kind) {
      case "message":
        add(row.id, row.id, row.message.id);
        break;
      case "assistant-meta":
        add(row.id, row.id, row.message.id);
        break;
      case "context-compaction":
        add(row.id, row.id);
        break;
      case "event": {
        add(row.id, row.id);
        add(row.projectedItem.item.id, row.id);
        break;
      }
      case "work":
        if (row.flatBlockItems) {
          for (const item of row.flatBlockItems) {
            if (item.kind === "work") {
              add(item.entry.id, row.id, undefined, `work-entry:${item.entry.id}`);
            } else {
              add(item.id, row.id, item.message.id);
            }
          }
        } else {
          for (const entry of row.groupedEntries) {
            add(entry.id, row.id, undefined, `work-entry:${entry.id}`);
          }
        }
        break;
      case "work-live":
        addGroupedRowTargets(row, row.groupId);
        break;
      case "work-toggle":
        addGroupedRowTargets(row, row.groupId, true);
        break;
      case "thinking":
        if (row.groupId !== undefined) {
          addGroupedRowTargets(row, row.groupId);
        }
        break;
      case "request-hop":
        addHopTargets(row, row.id);
        break;
      case "request-turn-group":
        for (const item of requestGroupItems(row)) {
          if (item.kind === "hop") {
            addHopTargets(item.hop, row.id, row.id);
          } else if (!targets.has(item.id)) {
            add(item.id, row.id, item.reply.message.id, row.id);
          }
        }
        break;
      default:
        break;
    }
  }
  return targets;
}

export interface TimelineRowTargetIndex {
  readonly byEntryId: ReadonlyMap<string, TimelineRowTarget>;
  readonly byMessageId: ReadonlyMap<MessageId, TimelineRowTarget>;
  readonly firstTargetByRowId: ReadonlyMap<string, TimelineRowTarget>;
  readonly messageTargetByRowId: ReadonlyMap<string, TimelineRowTarget>;
  readonly byEntrySuffix: ReadonlyMap<string, TimelineRowTarget>;
  readonly firstMessageTarget: TimelineRowTarget | undefined;
  readonly lastMessageTarget: TimelineRowTarget | undefined;
}

export function indexTimelineRowTargets(
  rows: ReadonlyArray<MessagesTimelineRow>,
): TimelineRowTargetIndex {
  const byEntryId = collectTimelineRowTargets(rows);
  const byMessageId = new Map<MessageId, TimelineRowTarget>();
  const firstTargetByRowId = new Map<string, TimelineRowTarget>();
  const messageTargetByRowId = new Map<string, TimelineRowTarget>();
  const byEntrySuffix = new Map<string, TimelineRowTarget>();
  let firstMessageTarget: TimelineRowTarget | undefined;
  let lastMessageTarget: TimelineRowTarget | undefined;
  for (const target of byEntryId.values()) {
    if (!firstTargetByRowId.has(target.rowId)) firstTargetByRowId.set(target.rowId, target);
    if (target.messageId !== undefined) {
      if (!byMessageId.has(target.messageId)) byMessageId.set(target.messageId, target);
      if (!messageTargetByRowId.has(target.rowId)) messageTargetByRowId.set(target.rowId, target);
      firstMessageTarget ??= target;
      lastMessageTarget = target;
    }
    for (
      let index = target.entryId.indexOf(":");
      index >= 0;
      index = target.entryId.indexOf(":", index + 1)
    ) {
      const suffix = target.entryId.slice(index + 1);
      if (!byEntrySuffix.has(suffix)) byEntrySuffix.set(suffix, target);
    }
  }
  return {
    byEntryId,
    byMessageId,
    firstTargetByRowId,
    messageTargetByRowId,
    byEntrySuffix,
    firstMessageTarget,
    lastMessageTarget,
  };
}

export function timelineMessageRowBounds(rows: ReadonlyArray<MessagesTimelineRow>): {
  readonly firstRowId: string | undefined;
  readonly lastRowId: string | undefined;
} {
  const messageTargetRowByEntryId = new Map<string, string>();
  const messageEntryOrder: string[] = [];
  const seenMessageEntryIds = new Set<string>();
  const addMessageEntry = (entryId: string, rowId: string) => {
    if (!messageTargetRowByEntryId.has(entryId)) messageEntryOrder.push(entryId);
    messageTargetRowByEntryId.set(entryId, rowId);
    seenMessageEntryIds.add(entryId);
  };
  for (const row of rows) {
    switch (row.kind) {
      case "message":
      case "assistant-meta":
        addMessageEntry(row.id, row.id);
        break;
      case "request-hop":
        if (row.reply !== undefined && !seenMessageEntryIds.has(row.reply.id)) {
          addMessageEntry(row.reply.id, row.id);
        }
        break;
      case "request-turn-group":
        for (const item of requestGroupItems(row)) {
          if (item.kind === "hop") {
            if (item.hop.reply !== undefined && !seenMessageEntryIds.has(item.hop.reply.id)) {
              addMessageEntry(item.hop.reply.id, row.id);
            }
          } else if (!seenMessageEntryIds.has(item.id)) {
            addMessageEntry(item.id, row.id);
          }
        }
        break;
      case "work":
      case "work-live":
      case "work-toggle":
      case "thinking":
        if (row.flatBlockItems) {
          for (const item of row.flatBlockItems) {
            if (item.kind === "commentary") addMessageEntry(item.id, row.id);
          }
        } else if ("foldedCommentaries" in row) {
          for (const commentary of row.foldedCommentaries ?? []) {
            addMessageEntry(commentary.id, row.id);
          }
        }
        break;
      default:
        break;
    }
  }
  return {
    firstRowId:
      messageEntryOrder.length === 0
        ? undefined
        : messageTargetRowByEntryId.get(messageEntryOrder[0]!),
    lastRowId:
      messageEntryOrder.length === 0
        ? undefined
        : messageTargetRowByEntryId.get(messageEntryOrder.at(-1)!),
  };
}

export function findTimelineRowTargetByMessageId(
  targets: ReadonlyMap<string, TimelineRowTarget>,
  messageId: MessageId,
): TimelineRowTarget | undefined {
  for (const target of targets.values()) {
    if (target.messageId === messageId) return target;
  }
  return undefined;
}

/** Matches exact entry ids as well as bare turn-item ids suffixed onto projected work/event ids. */
export function resolveTimelineRowTarget(
  targets: ReadonlyMap<string, TimelineRowTarget>,
  entryOrItemId: string,
): TimelineRowTarget | undefined {
  const exact = targets.get(entryOrItemId);
  if (exact !== undefined) return exact;
  const suffix = `:${entryOrItemId}`;
  for (const target of targets.values()) {
    if (target.entryId.endsWith(suffix)) return target;
  }
  return undefined;
}

/**
 * Resolves all disclosure node keys (outermost to innermost) that must be opened
 * to reveal `target` inside `rows`.
 */
export function resolveTargetDisclosureNodeIds(
  target: TimelineRowTarget | undefined,
  rows: ReadonlyArray<MessagesTimelineRow>,
): string[] {
  if (!target) return [];
  const nodeIds = new Set<string>();
  const addId = (rawId: string | undefined) => {
    if (rawId !== undefined) {
      nodeIds.add(normalizeDisclosureNodeId(rawId));
    }
  };

  for (const id of target.expandBlockIds ??
    (target.expandBlockId === undefined ? [] : [target.expandBlockId])) {
    addId(id);
  }
  if (target.rowId.startsWith("request-turn-group:")) {
    addId(requestTurnGroupDisclosureId(target.rowId));
  } else if (target.rowId.startsWith("request-hop:")) {
    addId(requestHopCardDisclosureId(target.rowId));
  }

  const addMatchingHopDisclosures = (
    hop: Extract<MessagesTimelineRow, { kind: "request-hop" }>,
  ) => {
    const matchesReply = hop.reply?.id === target.entryId;
    let matchesBlock = false;
    for (const block of hop.blocks) {
      if (
        block.kind === "reasoning" &&
        block.entries.some((entry) => entry.id === target.entryId)
      ) {
        matchesBlock = true;
        addId(`work-entry:${block.id}`);
      } else if (
        block.kind === "tool-group" &&
        block.entries.some((entry) => entry.id === target.entryId)
      ) {
        matchesBlock = true;
        addId(`work-entry:${target.entryId}`);
      }
    }
    if (matchesReply || matchesBlock) {
      addId(requestHopCardDisclosureId(hop.id));
    }
  };

  const targetRow = rows.find((row) => row.id === target.rowId);
  if (targetRow?.kind === "request-turn-group") {
    addId(requestTurnGroupDisclosureId(targetRow.id));
    for (const hop of targetRow.hops) {
      addMatchingHopDisclosures(hop);
    }
  } else if (targetRow?.kind === "request-hop") {
    addMatchingHopDisclosures(targetRow);
  }

  const blockRow = target.expandBlockId
    ? rows.find((row) => row.id === target.expandBlockId)
    : undefined;
  if (blockRow?.kind === "attempt-group") {
    addId(attemptGroupDisclosureId(blockRow.attemptId));
  } else if (blockRow?.kind === "request-turn-group") {
    addId(requestTurnGroupDisclosureId(blockRow.id));
    for (const hop of blockRow.hops) {
      addMatchingHopDisclosures(hop);
    }
  }

  return [...nodeIds];
}
