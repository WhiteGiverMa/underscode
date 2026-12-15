export type FloatingPillPosition = "left" | "center" | "right";
export type BuiltInFloatingPillId = "background-work" | "bottom-collapse" | "scroll-to-end";
export type TimelineFloatingDockSlotDirection = "horizontal" | "vertical";
export type TimelineFloatingDockDropZone = "slot" | "top" | "bottom" | "left" | "right";
export type TimelineFloatingDockInsertPlacement = "before" | "after";

export interface TimelineFloatingDockSlotLayout {
  readonly direction: TimelineFloatingDockSlotDirection;
  readonly order: ReadonlyArray<string>;
}

export interface TimelineFloatingDockLayout {
  readonly slots: Readonly<Record<FloatingPillPosition, TimelineFloatingDockSlotLayout>>;
  readonly itemSlots: Readonly<Record<string, FloatingPillPosition>>;
}

export interface DockRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export interface DockTargetItemRect {
  readonly id: string;
  readonly slot: FloatingPillPosition;
  readonly rect: DockRect;
}

export interface TimelineFloatingDockDropTarget {
  readonly slot: FloatingPillPosition;
  readonly zone: TimelineFloatingDockDropZone;
  readonly direction: TimelineFloatingDockSlotDirection;
  readonly placement: TimelineFloatingDockInsertPlacement;
  readonly targetItemId: string | null;
}

export const TIMELINE_FLOATING_DOCK_SLOTS: ReadonlyArray<FloatingPillPosition> = [
  "left",
  "center",
  "right",
];

export const BUILT_IN_FLOATING_PILL_CONFIG = {
  "background-work": {
    storageKey: "t3.chat.composerBackgroundWorkPill.position.v1",
    defaultPosition: "left",
  },
  "bottom-collapse": {
    storageKey: "t3.chat.bottomCollapsePill.position.v1",
    defaultPosition: "center",
  },
  "scroll-to-end": {
    storageKey: "t3.chat.scrollToEndButton.position.v1",
    defaultPosition: "right",
  },
} as const satisfies Record<
  BuiltInFloatingPillId,
  { readonly storageKey: string; readonly defaultPosition: FloatingPillPosition }
>;

export const FLOATING_PILL_POSITION_STORAGE_KEYS = {
  backgroundWork: BUILT_IN_FLOATING_PILL_CONFIG["background-work"].storageKey,
  bottomCollapse: BUILT_IN_FLOATING_PILL_CONFIG["bottom-collapse"].storageKey,
  scrollToEnd: BUILT_IN_FLOATING_PILL_CONFIG["scroll-to-end"].storageKey,
} as const;

export const TIMELINE_FLOATING_DOCK_LAYOUT_STORAGE_KEY = "t3.chat.timelineFloatingDock.layout.v1";

export const RIGHT_DRAG_THRESHOLD_PX = 6;
export const TOUCH_LONG_PRESS_MS = 450;
export const TOUCH_LONG_PRESS_SLOP_PX = 10;
export const TOUCH_MENU_DEDUP_WINDOW_MS = 400;

export function isTouchOrPenPointer(pointerType: string): boolean {
  return pointerType === "touch" || pointerType === "pen";
}

export const DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT: TimelineFloatingDockLayout = {
  slots: {
    left: { direction: "horizontal", order: ["background-work"] },
    center: { direction: "horizontal", order: ["bottom-collapse"] },
    right: { direction: "horizontal", order: ["scroll-to-end"] },
  },
  itemSlots: {},
};

export function isFloatingPillPosition(value: unknown): value is FloatingPillPosition {
  return value === "left" || value === "center" || value === "right";
}

export function isBuiltInFloatingPillId(value: string): value is BuiltInFloatingPillId {
  return value === "background-work" || value === "bottom-collapse" || value === "scroll-to-end";
}

function isSlotDirection(value: unknown): value is TimelineFloatingDockSlotDirection {
  return value === "horizontal" || value === "vertical";
}

function dedupeStrings(values: ReadonlyArray<string>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of values) {
    if (seen.has(item)) continue;
    seen.add(item);
    result.push(item);
  }
  return result;
}

export function parseDockLayout(raw: string | null): TimelineFloatingDockLayout {
  if (!raw) return DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT;
    }
    const record = parsed as Record<string, unknown>;
    const rawSlots =
      typeof record.slots === "object" && record.slots !== null
        ? (record.slots as Record<string, unknown>)
        : {};
    const slots = {} as Record<FloatingPillPosition, TimelineFloatingDockSlotLayout>;
    for (const slot of TIMELINE_FLOATING_DOCK_SLOTS) {
      const candidate = rawSlots[slot];
      if (typeof candidate === "object" && candidate !== null) {
        const slotRecord = candidate as Record<string, unknown>;
        const direction = isSlotDirection(slotRecord.direction)
          ? slotRecord.direction
          : DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT.slots[slot].direction;
        const order = Array.isArray(slotRecord.order)
          ? dedupeStrings(
              slotRecord.order.filter((entry): entry is string => typeof entry === "string"),
            )
          : [...DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT.slots[slot].order];
        slots[slot] = { direction, order };
      } else {
        slots[slot] = DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT.slots[slot];
      }
    }
    const rawItemSlots =
      typeof record.itemSlots === "object" && record.itemSlots !== null
        ? (record.itemSlots as Record<string, unknown>)
        : {};
    const itemSlots: Record<string, FloatingPillPosition> = {};
    for (const [id, value] of Object.entries(rawItemSlots)) {
      if (isFloatingPillPosition(value)) {
        itemSlots[id] = value;
      }
    }
    return { slots, itemSlots };
  } catch {
    return DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT;
  }
}

export function serializeDockLayout(layout: TimelineFloatingDockLayout): string {
  return JSON.stringify({
    slots: {
      left: {
        direction: layout.slots.left.direction,
        order: dedupeStrings(layout.slots.left.order),
      },
      center: {
        direction: layout.slots.center.direction,
        order: dedupeStrings(layout.slots.center.order),
      },
      right: {
        direction: layout.slots.right.direction,
        order: dedupeStrings(layout.slots.right.order),
      },
    },
    itemSlots: layout.itemSlots,
  });
}

export function resolveDockItemSlot(input: {
  readonly itemId: string;
  readonly defaultPosition?: FloatingPillPosition | undefined;
  readonly explicitPosition?: FloatingPillPosition | undefined;
  readonly layout: TimelineFloatingDockLayout;
  readonly builtInSlots?: Readonly<Partial<Record<BuiltInFloatingPillId, FloatingPillPosition>>>;
}): FloatingPillPosition {
  if (input.explicitPosition !== undefined) return input.explicitPosition;
  if (isBuiltInFloatingPillId(input.itemId)) {
    const builtIn = input.builtInSlots?.[input.itemId];
    if (builtIn !== undefined) return builtIn;
    return input.defaultPosition ?? BUILT_IN_FLOATING_PILL_CONFIG[input.itemId].defaultPosition;
  }
  return input.layout.itemSlots[input.itemId] ?? input.defaultPosition ?? "right";
}

export function orderDockSlotItems<T extends { readonly id: string }>(
  items: ReadonlyArray<T>,
  slotLayout: TimelineFloatingDockSlotLayout,
): T[] {
  if (items.length <= 1) return [...items];
  const rank = new Map<string, number>();
  for (const [index, id] of slotLayout.order.entries()) {
    if (!rank.has(id)) rank.set(id, index);
  }
  return items
    .map((item, fallbackIndex) => ({
      item,
      rank: rank.get(item.id) ?? Number.MAX_SAFE_INTEGER,
      fallbackIndex,
    }))
    .toSorted((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.fallbackIndex - b.fallbackIndex))
    .map((entry) => entry.item);
}

export function setDockSlotDirection(
  layout: TimelineFloatingDockLayout,
  slot: FloatingPillPosition,
  direction: TimelineFloatingDockSlotDirection,
): TimelineFloatingDockLayout {
  if (layout.slots[slot].direction === direction) {
    return layout;
  }
  return {
    slots: {
      ...layout.slots,
      [slot]: {
        direction,
        order: [...layout.slots[slot].order],
      },
    },
    itemSlots: { ...layout.itemSlots },
  };
}

export function reorderDockSlotItem(
  layout: TimelineFloatingDockLayout,
  input: {
    readonly slot: FloatingPillPosition;
    readonly itemId: string;
    readonly delta: -1 | 1;
    readonly visibleSlotItemIds: ReadonlyArray<string>;
  },
): TimelineFloatingDockLayout {
  const { slot, itemId, delta, visibleSlotItemIds } = input;
  const uniqueVisibleIds = dedupeStrings(visibleSlotItemIds);
  if (uniqueVisibleIds.length < 2) return layout;

  const visibleOrdered = orderDockSlotItems(
    uniqueVisibleIds.map((id) => ({ id })),
    layout.slots[slot],
  ).map((entry) => entry.id);

  const currentVisibleIndex = visibleOrdered.indexOf(itemId);
  const targetVisibleIndex = currentVisibleIndex + delta;
  if (
    currentVisibleIndex === -1 ||
    targetVisibleIndex < 0 ||
    targetVisibleIndex >= visibleOrdered.length
  ) {
    return layout;
  }

  const neighborId = visibleOrdered[targetVisibleIndex]!;
  const mergedOrder = dedupeStrings([...layout.slots[slot].order, ...uniqueVisibleIds]);
  const currentMergedIndex = mergedOrder.indexOf(itemId);
  const neighborMergedIndex = mergedOrder.indexOf(neighborId);
  if (currentMergedIndex === -1 || neighborMergedIndex === -1) {
    return layout;
  }

  mergedOrder[currentMergedIndex] = neighborId;
  mergedOrder[neighborMergedIndex] = itemId;

  return {
    slots: {
      ...layout.slots,
      [slot]: {
        direction: layout.slots[slot].direction,
        order: mergedOrder,
      },
    },
    itemSlots: { ...layout.itemSlots },
  };
}

export function applyDockSlotChange(
  layout: TimelineFloatingDockLayout,
  itemId: string,
  targetSlot: FloatingPillPosition,
): TimelineFloatingDockLayout {
  const nextSlots = {} as Record<FloatingPillPosition, TimelineFloatingDockSlotLayout>;
  for (const slot of TIMELINE_FLOATING_DOCK_SLOTS) {
    const filtered = layout.slots[slot].order.filter((id) => id !== itemId);
    nextSlots[slot] = {
      direction: layout.slots[slot].direction,
      order: slot === targetSlot ? [...filtered, itemId] : filtered,
    };
  }
  const nextItemSlots = { ...layout.itemSlots };
  if (!isBuiltInFloatingPillId(itemId)) {
    nextItemSlots[itemId] = targetSlot;
  }
  return {
    slots: nextSlots,
    itemSlots: nextItemSlots,
  };
}

export function applyDockDrop(
  layout: TimelineFloatingDockLayout,
  input: {
    readonly itemId: string;
    readonly dropTarget: TimelineFloatingDockDropTarget;
    readonly visibleSlotItemIds: ReadonlyArray<string>;
  },
): TimelineFloatingDockLayout {
  const { itemId, dropTarget, visibleSlotItemIds } = input;
  const targetSlot = dropTarget.slot;

  const nextSlots = {} as Record<FloatingPillPosition, TimelineFloatingDockSlotLayout>;
  for (const slot of TIMELINE_FLOATING_DOCK_SLOTS) {
    const existingWithoutDragged = layout.slots[slot].order.filter((id) => id !== itemId);
    if (slot !== targetSlot) {
      nextSlots[slot] = {
        direction: layout.slots[slot].direction,
        order: existingWithoutDragged,
      };
      continue;
    }

    // Seed order with any currently visible items in the target slot that weren't in stored order yet.
    const mergedOrder = dedupeStrings([
      ...existingWithoutDragged,
      ...visibleSlotItemIds.filter((id) => id !== itemId),
    ]);

    if (dropTarget.targetItemId === null) {
      mergedOrder.push(itemId);
    } else {
      const targetIndex = mergedOrder.indexOf(dropTarget.targetItemId);
      if (targetIndex === -1) {
        mergedOrder.push(itemId);
      } else {
        const insertIndex = dropTarget.placement === "before" ? targetIndex : targetIndex + 1;
        mergedOrder.splice(insertIndex, 0, itemId);
      }
    }

    nextSlots[slot] = {
      direction: dropTarget.direction,
      order: mergedOrder,
    };
  }

  const nextItemSlots = { ...layout.itemSlots };
  if (!isBuiltInFloatingPillId(itemId)) {
    nextItemSlots[itemId] = targetSlot;
  }

  return {
    slots: nextSlots,
    itemSlots: nextItemSlots,
  };
}

function pointDistanceToRect(x: number, y: number, rect: DockRect): number {
  const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
  const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
  return Math.hypot(dx, dy);
}

const DOCK_SNAP_TOP_SLACK_PX = 96;
const DOCK_SNAP_BOTTOM_SLACK_PX = 64;
const DOCK_SNAP_SIDE_SLACK_PX = 32;

export function resolveDockDropTarget(input: {
  readonly pointerX: number;
  readonly pointerY: number;
  readonly dockRect: DockRect;
  readonly slotRects: Readonly<Record<FloatingPillPosition, DockRect>>;
  readonly targetItems: ReadonlyArray<DockTargetItemRect>;
  readonly draggedItemId: string;
}): TimelineFloatingDockDropTarget | null {
  const { pointerX, pointerY, dockRect, slotRects, targetItems, draggedItemId } = input;
  if (
    pointerY < dockRect.top - DOCK_SNAP_TOP_SLACK_PX ||
    pointerY > dockRect.bottom + DOCK_SNAP_BOTTOM_SLACK_PX ||
    pointerX < dockRect.left - DOCK_SNAP_SIDE_SLACK_PX ||
    pointerX > dockRect.right + DOCK_SNAP_SIDE_SLACK_PX
  ) {
    return null;
  }

  // Determine target slot horizontally by dividing the dock into three bands.
  // Before the first drag frame expands an empty auto-sized center slot to grid-cols-3,
  // fall back to equal thirds of the dock width so single-move drags still hit center cleanly.
  let targetSlot: FloatingPillPosition = "center";
  const leftRect = slotRects.left;
  const centerRect = slotRects.center;
  const rightRect = slotRects.right;

  const useEqualThirds = centerRect.width < 24 || leftRect.width < 24 || rightRect.width < 24;
  const leftCenterBoundary = useEqualThirds
    ? dockRect.left + dockRect.width / 3
    : (leftRect.right + centerRect.left) / 2;
  const centerRightBoundary = useEqualThirds
    ? dockRect.left + (dockRect.width * 2) / 3
    : (centerRect.right + rightRect.left) / 2;
  if (pointerX <= leftCenterBoundary) {
    targetSlot = "left";
  } else if (pointerX >= centerRightBoundary) {
    targetSlot = "right";
  } else {
    targetSlot = "center";
  }

  const othersInSlot = targetItems.filter(
    (item) => item.slot === targetSlot && item.id !== draggedItemId,
  );
  if (othersInSlot.length === 0) {
    return {
      slot: targetSlot,
      zone: "slot",
      direction: "horizontal",
      placement: "after",
      targetItemId: null,
    };
  }

  // Pick the closest target item in the slot.
  let closest = othersInSlot[0]!;
  let closestDistance = pointDistanceToRect(pointerX, pointerY, closest.rect);
  for (let index = 1; index < othersInSlot.length; index += 1) {
    const candidate = othersInSlot[index]!;
    const distance = pointDistanceToRect(pointerX, pointerY, candidate.rect);
    if (distance < closestDistance) {
      closest = candidate;
      closestDistance = distance;
    }
  }

  const centerX = closest.rect.left + closest.rect.width / 2;
  const centerY = closest.rect.top + closest.rect.height / 2;
  const normX = (pointerX - centerX) / Math.max(closest.rect.width / 2, 1);
  const normY = (pointerY - centerY) / Math.max(closest.rect.height / 2, 1);

  if (Math.abs(normY) >= Math.abs(normX)) {
    const above = normY < 0;
    return {
      slot: targetSlot,
      zone: above ? "top" : "bottom",
      direction: "vertical",
      placement: above ? "before" : "after",
      targetItemId: closest.id,
    };
  }

  const toLeft = normX < 0;
  return {
    slot: targetSlot,
    zone: toLeft ? "left" : "right",
    direction: "horizontal",
    placement: toLeft ? "before" : "after",
    targetItemId: closest.id,
  };
}
