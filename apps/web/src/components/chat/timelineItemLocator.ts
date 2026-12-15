import type { ThreadId, TurnItemId } from "@t3tools/contracts";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";

export function findTimelineRow(threadId: ThreadId, itemId: TurnItemId): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const suffix = `:${threadId}:${itemId}`;
  const itemSuffix = `:${itemId}`;
  const matchesItemId = (id: string | undefined) =>
    id === itemId || id?.endsWith(suffix) === true || id?.endsWith(itemSuffix) === true;
  for (const row of document.querySelectorAll<HTMLElement>("[data-timeline-row-id]")) {
    if (matchesItemId(row.dataset.timelineRowId)) return row;
  }
  for (const entry of document.querySelectorAll<HTMLElement>("[data-work-entry-id]")) {
    if (matchesItemId(entry.dataset.workEntryId)) return entry;
  }
  return null;
}

export function scrollToTimelineItem(threadId: ThreadId, itemId: TurnItemId): boolean {
  const row = findTimelineRow(threadId, itemId);
  if (row === null) return false;
  row.scrollIntoView({
    block: "center",
    inline: "nearest",
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
  });
  return true;
}

export function findSubagentTurnItemId(
  turnItems: ThreadStructure["turnItems"] | undefined,
  matcher: {
    readonly subagentId?: string | null | undefined;
    readonly childThreadId?: ThreadId | null | undefined;
  },
): TurnItemId | undefined {
  if (!turnItems) return undefined;
  for (let index = turnItems.length - 1; index >= 0; index -= 1) {
    const item = turnItems[index];
    if (item?.type !== "subagent") continue;
    if (matcher.subagentId && item.subagentId === matcher.subagentId) return item.id;
    if (matcher.childThreadId && item.childThreadId === matcher.childThreadId) return item.id;
  }
  return undefined;
}
