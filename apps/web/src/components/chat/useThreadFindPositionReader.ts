import { useLayoutEffect } from "react";
import type { TimelineEntry } from "../../session-logic";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import type { ThreadFindPositionReader } from "./threadFind";
import { attachThreadFindTimeline } from "./threadFindStore";
import { readThreadFindPosition } from "./threadFindPosition";
import { indexTimelineRowTargets, type TimelineRowTargetIndex } from "./timelineRowTargets";

/** Hands thread find how to read the find position of this timeline's viewport. */
export function useThreadFindPositionReader({
  threadKey,
  navigate,
  timelineViewportElement,
  timelineEntries,
  rows,
  rowTargetIndex,
  contentInsetEndAdjustment,
}: {
  readonly threadKey: string;
  readonly navigate: () => void;
  readonly timelineViewportElement: HTMLDivElement | null;
  readonly timelineEntries: ReadonlyArray<TimelineEntry>;
  readonly rows: MessagesTimelineRow[];
  readonly rowTargetIndex: TimelineRowTargetIndex | null;
  readonly contentInsetEndAdjustment: number;
}) {
  // Layout effect so a find opened right after a thread switch reads this viewport.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches the timeline viewport's position reader to the thread find registry
  useLayoutEffect(() => {
    if (!timelineViewportElement) return;
    const read: ThreadFindPositionReader = (query) => {
      const entryById = new Map(timelineEntries.map((entry) => [entry.id, entry]));
      const entryByMessageId = new Map(
        timelineEntries.flatMap((entry) =>
          entry.kind === "message" ? [[entry.message.id, entry] as const] : [],
        ),
      );
      const targetIndex = rowTargetIndex ?? indexTimelineRowTargets(rows);
      return readThreadFindPosition(
        timelineViewportElement,
        query,
        (rowId) => {
          const rowIndex = rows.findIndex((row) => row.id === rowId);
          for (const row of rows.slice(Math.max(0, rowIndex))) {
            if (row.kind !== "attempt-group") {
              const target =
                row.kind === "request-turn-group" ||
                row.kind === "work" ||
                row.kind === "work-toggle" ||
                row.kind === "work-live"
                  ? (targetIndex.messageTargetByRowId.get(row.id) ??
                    targetIndex.firstTargetByRowId.get(row.id))
                  : targetIndex.firstTargetByRowId.get(row.id);
              const entry = target
                ? (entryById.get(target.entryId) ??
                  (target.messageId === undefined
                    ? undefined
                    : entryByMessageId.get(target.messageId)))
                : undefined;
              if (entry && (entry.kind === "message" || entry.kind === "proposed-plan"))
                return entry.id;
              continue;
            }
            const entry = timelineEntries.find((entry) => {
              const runId =
                entry.kind === "message"
                  ? entry.message.runId
                  : entry.kind === "proposed-plan"
                    ? entry.proposedPlan.runId
                    : null;
              return (
                runId === row.runId &&
                (entry.kind !== "message" || entry.message.role === "assistant") &&
                entry.attempt?.id === row.attemptId
              );
            });
            if (entry && (entry.kind === "message" || entry.kind === "proposed-plan"))
              return entry.id;
          }
          return undefined;
        },
        contentInsetEndAdjustment,
      );
    };
    return attachThreadFindTimeline({ threadKey, readPosition: read, navigate });
  }, [
    contentInsetEndAdjustment,
    navigate,
    threadKey,
    rows,
    rowTargetIndex,
    timelineEntries,
    timelineViewportElement,
  ]);
}
