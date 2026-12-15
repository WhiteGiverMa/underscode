import type { RunId } from "@t3tools/contracts";
import type { TimelineBottomCollapse } from "@t3tools/contracts/settings";

export type BottomBoundaryCollapseMode = TimelineBottomCollapse;

export interface BottomBoundaryCollapseAnchor {
  readonly id: string;
  readonly level: number;
  readonly headerTop: number;
  readonly headerBottom: number;
  readonly bodyBottom: number;
  readonly expanded: boolean;
}

export interface BottomBoundaryCollapseRange {
  readonly id: string;
  readonly label: string;
  readonly level: number;
  readonly headerRowId: string;
  readonly bodyRowIds: ReadonlyArray<string>;
  readonly expanded: boolean;
  readonly runId?: RunId;
}

export interface BottomBoundaryCollapseRegistration {
  readonly id: string;
  readonly label: string;
  readonly level: number;
  readonly headerRowId: string;
  readonly bodyRowIds: ReadonlyArray<string>;
  readonly expanded: boolean;
  readonly bodyDomId: string;
  readonly currentLabel?: () => string;
  readonly headerElement?: () => HTMLElement | null;
  readonly bodyElement?: () => HTMLElement | null;
  readonly collapse: () => void;
}

/**
 * Picks one predictable target for the viewport overlay. The outermost expanded
 * block wins; a tie picks the block whose header started higher in the timeline.
 */
export function findBottomBoundaryCollapseTarget(input: {
  readonly mode: BottomBoundaryCollapseMode;
  readonly viewportTop: number;
  readonly viewportHeight: number;
  readonly anchors: ReadonlyArray<BottomBoundaryCollapseAnchor>;
}): string | undefined {
  if (input.mode === "off" || input.viewportHeight <= 0) return undefined;
  const viewportBottom = input.viewportTop + input.viewportHeight;
  const candidates = input.anchors.filter((anchor) => {
    if (
      !anchor.expanded ||
      !Number.isFinite(anchor.headerTop) ||
      !Number.isFinite(anchor.headerBottom) ||
      !Number.isFinite(anchor.bodyBottom)
    ) {
      return false;
    }
    if (
      anchor.headerTop >= viewportBottom - 1 ||
      anchor.bodyBottom < viewportBottom ||
      anchor.bodyBottom <= anchor.headerBottom
    ) {
      return false;
    }
    return input.mode === "always" || anchor.headerTop < input.viewportTop - 1;
  });
  candidates.sort(
    (left, right) =>
      left.level - right.level ||
      left.headerTop - right.headerTop ||
      left.id.localeCompare(right.id),
  );
  return candidates[0]?.id;
}

export function timelineBottomCollapseRowDomId(identity: string, rowId: string): string {
  return `timeline-row-${encodeURIComponent(identity)}-${encodeURIComponent(rowId)}`;
}

export function resolveBottomBoundaryCollapsePinOffset(input: {
  readonly scrollTop: number;
  readonly headerTop: number;
  readonly viewportTop: number;
  readonly headerVisible: boolean;
  readonly previousScreenY: number;
}): number {
  const desiredScreenY = input.headerVisible ? input.previousScreenY : 1;
  return Math.max(0, input.scrollTop + input.headerTop - input.viewportTop - desiredScreenY);
}
