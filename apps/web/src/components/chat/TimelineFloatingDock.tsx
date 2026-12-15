import { T } from "gt-react";
import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import {
  BUILT_IN_FLOATING_PILL_CONFIG,
  DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT,
  RIGHT_DRAG_THRESHOLD_PX,
  TIMELINE_FLOATING_DOCK_LAYOUT_STORAGE_KEY,
  TIMELINE_FLOATING_DOCK_SLOTS,
  type BuiltInFloatingPillId,
  type DockRect,
  type DockTargetItemRect,
  type FloatingPillPosition,
  type TimelineFloatingDockDropTarget,
  type TimelineFloatingDockLayout,
  type TimelineFloatingDockSlotDirection,
  applyDockDrop,
  applyDockSlotChange,
  isBuiltInFloatingPillId,
  isFloatingPillPosition,
  isTouchOrPenPointer,
  orderDockSlotItems,
  parseDockLayout,
  reorderDockSlotItem,
  resolveDockDropTarget,
  resolveDockItemSlot,
  serializeDockLayout,
  setDockSlotDirection,
} from "./TimelineFloatingDock.logic";

export type {
  BuiltInFloatingPillId,
  FloatingPillPosition,
  TimelineFloatingDockDropTarget,
  TimelineFloatingDockLayout,
  TimelineFloatingDockSlotDirection,
} from "./TimelineFloatingDock.logic";
export {
  FLOATING_PILL_POSITION_STORAGE_KEYS,
  TIMELINE_FLOATING_DOCK_LAYOUT_STORAGE_KEY,
} from "./TimelineFloatingDock.logic";

const DOCK_CHANGE_EVENT = "t3:floating-pill-position-change";
const sessionValues = new Map<string, string>();

const WATCHED_STORAGE_KEYS = new Set<string>([
  TIMELINE_FLOATING_DOCK_LAYOUT_STORAGE_KEY,
  BUILT_IN_FLOATING_PILL_CONFIG["background-work"].storageKey,
  BUILT_IN_FLOATING_PILL_CONFIG["bottom-collapse"].storageKey,
  BUILT_IN_FLOATING_PILL_CONFIG["scroll-to-end"].storageKey,
]);

function readRawStorage(key: string): string | null {
  const session = sessionValues.get(key);
  if (session !== undefined) return session;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeRawStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
    sessionValues.delete(key);
  } catch {
    sessionValues.set(key, value);
  }
}

function dispatchDockChange(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(DOCK_CHANGE_EVENT));
  }
}

export interface TimelineFloatingDockStoreSnapshot {
  readonly layout: TimelineFloatingDockLayout;
  readonly builtInSlots: Readonly<Record<BuiltInFloatingPillId, FloatingPillPosition>>;
}

const SERVER_SNAPSHOT: TimelineFloatingDockStoreSnapshot = {
  layout: DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT,
  builtInSlots: {
    "background-work": BUILT_IN_FLOATING_PILL_CONFIG["background-work"].defaultPosition,
    "bottom-collapse": BUILT_IN_FLOATING_PILL_CONFIG["bottom-collapse"].defaultPosition,
    "scroll-to-end": BUILT_IN_FLOATING_PILL_CONFIG["scroll-to-end"].defaultPosition,
  },
};

let cachedRawSignature: string | null = null;
let cachedSnapshot: TimelineFloatingDockStoreSnapshot = SERVER_SNAPSHOT;

function readBuiltInSlot(id: BuiltInFloatingPillId): FloatingPillPosition {
  const config = BUILT_IN_FLOATING_PILL_CONFIG[id];
  const raw = readRawStorage(config.storageKey);
  return isFloatingPillPosition(raw) ? raw : config.defaultPosition;
}

function getDockStoreSnapshot(): TimelineFloatingDockStoreSnapshot {
  if (typeof window === "undefined") return SERVER_SNAPSHOT;
  const rawLayout = readRawStorage(TIMELINE_FLOATING_DOCK_LAYOUT_STORAGE_KEY) ?? "";
  const bg = readRawStorage(BUILT_IN_FLOATING_PILL_CONFIG["background-work"].storageKey) ?? "";
  const bc = readRawStorage(BUILT_IN_FLOATING_PILL_CONFIG["bottom-collapse"].storageKey) ?? "";
  const se = readRawStorage(BUILT_IN_FLOATING_PILL_CONFIG["scroll-to-end"].storageKey) ?? "";
  const signature = `${rawLayout}\0${bg}\0${bc}\0${se}`;
  if (signature === cachedRawSignature) return cachedSnapshot;
  cachedRawSignature = signature;
  cachedSnapshot = {
    layout: parseDockLayout(rawLayout || null),
    builtInSlots: {
      "background-work": readBuiltInSlot("background-work"),
      "bottom-collapse": readBuiltInSlot("bottom-collapse"),
      "scroll-to-end": readBuiltInSlot("scroll-to-end"),
    },
  };
  return cachedSnapshot;
}

function subscribeDockStore(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && !WATCHED_STORAGE_KEYS.has(event.key)) return;
    if (event.key === null) {
      sessionValues.clear();
    } else {
      sessionValues.delete(event.key);
    }
    onStoreChange();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(DOCK_CHANGE_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(DOCK_CHANGE_EVENT, onStoreChange);
  };
}

export function useTimelineFloatingDockStore(): TimelineFloatingDockStoreSnapshot {
  return useSyncExternalStore(subscribeDockStore, getDockStoreSnapshot, () => SERVER_SNAPSHOT);
}

export function setFloatingPillSlot(itemId: string, position: FloatingPillPosition): void {
  const current = getDockStoreSnapshot();
  if (isBuiltInFloatingPillId(itemId)) {
    writeRawStorage(BUILT_IN_FLOATING_PILL_CONFIG[itemId].storageKey, position);
  }
  const nextLayout = applyDockSlotChange(current.layout, itemId, position);
  writeRawStorage(TIMELINE_FLOATING_DOCK_LAYOUT_STORAGE_KEY, serializeDockLayout(nextLayout));
  dispatchDockChange();
}

export function setFloatingPillSlotDirection(
  slot: FloatingPillPosition,
  direction: TimelineFloatingDockSlotDirection,
): void {
  const current = getDockStoreSnapshot();
  const nextLayout = setDockSlotDirection(current.layout, slot, direction);
  if (nextLayout === current.layout) return;
  writeRawStorage(TIMELINE_FLOATING_DOCK_LAYOUT_STORAGE_KEY, serializeDockLayout(nextLayout));
  dispatchDockChange();
}

export function moveFloatingPillInSlot(input: {
  readonly slot: FloatingPillPosition;
  readonly itemId: string;
  readonly delta: -1 | 1;
  readonly visibleSlotItemIds: ReadonlyArray<string>;
}): void {
  const current = getDockStoreSnapshot();
  const nextLayout = reorderDockSlotItem(current.layout, input);
  if (nextLayout === current.layout) return;
  writeRawStorage(TIMELINE_FLOATING_DOCK_LAYOUT_STORAGE_KEY, serializeDockLayout(nextLayout));
  dispatchDockChange();
}

interface TimelineFloatingDockContextValue {
  readonly visibleSlotItemIds: Readonly<Record<FloatingPillPosition, ReadonlyArray<string>>>;
}

const TimelineFloatingDockContext = createContext<TimelineFloatingDockContextValue | null>(null);

export function useTimelineFloatingDockSlotItems(
  slot: FloatingPillPosition,
): ReadonlyArray<string> {
  const context = useContext(TimelineFloatingDockContext);
  return context?.visibleSlotItemIds[slot] ?? [];
}

export function commitTimelineFloatingDockDrop(input: {
  readonly itemId: string;
  readonly dropTarget: TimelineFloatingDockDropTarget;
  readonly visibleSlotItemIds: ReadonlyArray<string>;
}): void {
  const current = getDockStoreSnapshot();
  if (isBuiltInFloatingPillId(input.itemId)) {
    writeRawStorage(BUILT_IN_FLOATING_PILL_CONFIG[input.itemId].storageKey, input.dropTarget.slot);
  }
  const nextLayout = applyDockDrop(current.layout, input);
  writeRawStorage(TIMELINE_FLOATING_DOCK_LAYOUT_STORAGE_KEY, serializeDockLayout(nextLayout));
  dispatchDockChange();
}

export function resetTimelineFloatingDockLayout(): void {
  for (const key of WATCHED_STORAGE_KEYS) {
    sessionValues.delete(key);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.removeItem(key);
      } catch {
        // Ignore storage errors in restricted environments.
      }
    }
  }
  dispatchDockChange();
}

export function isTimelineFloatingDockDefaultLayout(
  snapshot: TimelineFloatingDockStoreSnapshot,
): boolean {
  for (const [id, config] of Object.entries(BUILT_IN_FLOATING_PILL_CONFIG) as Array<
    [BuiltInFloatingPillId, (typeof BUILT_IN_FLOATING_PILL_CONFIG)[BuiltInFloatingPillId]]
  >) {
    if (snapshot.builtInSlots[id] !== config.defaultPosition) return false;
  }
  if (Object.keys(snapshot.layout.itemSlots).length > 0) return false;
  for (const slot of TIMELINE_FLOATING_DOCK_SLOTS) {
    const current = snapshot.layout.slots[slot];
    const defaults = DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT.slots[slot];
    if (current.direction !== defaults.direction) return false;
    if (current.order.length !== defaults.order.length) return false;
    for (let index = 0; index < defaults.order.length; index += 1) {
      if (current.order[index] !== defaults.order[index]) return false;
    }
  }
  return true;
}

export interface TimelineFloatingDockItem {
  readonly id: string;
  readonly defaultPosition?: FloatingPillPosition | undefined;
  readonly position?: FloatingPillPosition | undefined;
  readonly dragLabel?: string | undefined;
  readonly content: ReactNode;
}

const SLOT_JUSTIFY_CLASSES = {
  left: "justify-start",
  center: "justify-center",
  right: "justify-end",
} as const satisfies Record<FloatingPillPosition, string>;

const VERTICAL_ALIGN_CLASSES = {
  left: "items-start",
  center: "items-center",
  right: "items-end",
} as const satisfies Record<FloatingPillPosition, string>;

function toDockRect(rect: DOMRect): DockRect {
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  };
}

interface ActiveDragState {
  readonly itemId: string;
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly currentX: number;
  readonly currentY: number;
  readonly dragging: boolean;
  readonly dragLabel: string;
  readonly dropTarget: TimelineFloatingDockDropTarget | null;
}

function SlotLabel(props: { readonly slot: FloatingPillPosition }) {
  if (props.slot === "left") return <T context="floating pill position">Left</T>;
  if (props.slot === "center") return <T context="floating pill position">Center</T>;
  return <T context="floating pill position">Right</T>;
}

function DropIndicatorBar(props: { readonly zone: "top" | "bottom" | "left" | "right" }) {
  const positionClass =
    props.zone === "top"
      ? "inset-x-0 -top-1.5 h-1"
      : props.zone === "bottom"
        ? "inset-x-0 -bottom-1.5 h-1"
        : props.zone === "left"
          ? "inset-y-0 -left-1.5 w-1"
          : "inset-y-0 -right-1.5 w-1";

  return (
    <span
      aria-hidden="true"
      data-dock-drop-preview-indicator={props.zone}
      className={cn(
        "pointer-events-none absolute z-20 rounded-full bg-primary/75 ring-2 ring-primary/25",
        positionClass,
      )}
    />
  );
}

function measureDropTargetFromDock(
  dockEl: HTMLElement | null,
  pointerX: number,
  pointerY: number,
  draggedItemId: string,
): TimelineFloatingDockDropTarget | null {
  if (!dockEl) return null;
  const leftEl = dockEl.querySelector<HTMLElement>('[data-floating-pill-slot="left"]');
  const centerEl = dockEl.querySelector<HTMLElement>('[data-floating-pill-slot="center"]');
  const rightEl = dockEl.querySelector<HTMLElement>('[data-floating-pill-slot="right"]');
  if (!leftEl || !centerEl || !rightEl) return null;

  const targetItems: DockTargetItemRect[] = [];
  for (const node of dockEl.querySelectorAll<HTMLElement>("[data-dock-item-id]")) {
    const id = node.dataset.dockItemId;
    const slot = node.dataset.dockItemSlot;
    if (!id || !isFloatingPillPosition(slot)) continue;
    targetItems.push({
      id,
      slot,
      rect: toDockRect(node.getBoundingClientRect()),
    });
  }

  return resolveDockDropTarget({
    pointerX,
    pointerY,
    dockRect: toDockRect(dockEl.getBoundingClientRect()),
    slotRects: {
      left: toDockRect(leftEl.getBoundingClientRect()),
      center: toDockRect(centerEl.getBoundingClientRect()),
      right: toDockRect(rightEl.getBoundingClientRect()),
    },
    targetItems,
    draggedItemId,
  });
}

function collectVisibleSlotItemIds(
  dockEl: HTMLElement | null,
  slot: FloatingPillPosition,
): string[] {
  if (!dockEl) return [];
  const ids: string[] = [];
  for (const node of dockEl.querySelectorAll<HTMLElement>(`[data-dock-item-slot="${slot}"]`)) {
    const id = node.dataset.dockItemId;
    if (id) ids.push(id);
  }
  return ids;
}

// Windows can dispatch contextmenu to the underlying transcript after pointerup.
// Escape ends the preview earlier, so the guard waits for the same pointer's release.
function suppressDragContextMenu(view: Window, pointerId: number) {
  let timer: number | undefined;
  const cleanup = () => {
    view.clearTimeout(timer);
    view.removeEventListener("contextmenu", onMenu, true);
    view.removeEventListener("pointerdown", cleanup, true);
    view.removeEventListener("pointerup", onRelease, true);
    view.removeEventListener("pointercancel", onRelease, true);
    view.removeEventListener("blur", expire);
  };
  const expire = () => {
    view.clearTimeout(timer);
    timer = view.setTimeout(cleanup, 250);
  };
  const onRelease = (event: PointerEvent) => {
    if (event.pointerId === pointerId) expire();
  };
  const onMenu = (event: MouseEvent) => {
    if ("pointerId" in event && event.pointerId !== pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    cleanup();
  };
  view.addEventListener("contextmenu", onMenu, true);
  view.addEventListener("pointerdown", cleanup, true);
  view.addEventListener("pointerup", onRelease, true);
  view.addEventListener("pointercancel", onRelease, true);
  view.addEventListener("blur", expire);
  return cleanup;
}

export function TimelineFloatingDock(props: {
  readonly items: ReadonlyArray<TimelineFloatingDockItem>;
  readonly variant?: "composer" | "overlay";
  readonly bottom?: number;
  readonly className?: string;
  readonly style?: CSSProperties;
}) {
  const store = useTimelineFloatingDockStore();
  const dockRef = useRef<HTMLDivElement | null>(null);
  const [dragState, setDragState] = useState<ActiveDragState | null>(null);
  const dragStateRef = useRef<ActiveDragState | null>(null);
  const cleanupDragListenersRef = useRef<(() => void) | null>(null);
  const cleanupContextMenuRef = useRef<(() => void) | null>(null);

  const grouped: Record<FloatingPillPosition, TimelineFloatingDockItem[]> = {
    left: [],
    center: [],
    right: [],
  };
  for (const item of props.items) {
    const slot = resolveDockItemSlot({
      itemId: item.id,
      defaultPosition: item.defaultPosition,
      explicitPosition: item.position,
      layout: store.layout,
      builtInSlots: store.builtInSlots,
    });
    grouped[slot].push(item);
  }
  const orderedBySlot: Record<FloatingPillPosition, TimelineFloatingDockItem[]> = {
    left: orderDockSlotItems(grouped.left, store.layout.slots.left),
    center: orderDockSlotItems(grouped.center, store.layout.slots.center),
    right: orderDockSlotItems(grouped.right, store.layout.slots.right),
  };
  const visibleSlotItemIds: Readonly<Record<FloatingPillPosition, ReadonlyArray<string>>> = {
    left: orderedBySlot.left.map((item) => item.id),
    center: orderedBySlot.center.map((item) => item.id),
    right: orderedBySlot.right.map((item) => item.id),
  };

  const clearDrag = useStableCallback(() => {
    cleanupDragListenersRef.current?.();
    cleanupDragListenersRef.current = null;
    dragStateRef.current = null;
    setDragState(null);
  });

  const attachDragListeners = useStableCallback((view: Window) => {
    cleanupDragListenersRef.current?.();
    cleanupContextMenuRef.current?.();

    const handlePointerMove = (event: PointerEvent) => {
      const current = dragStateRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      const distance = Math.hypot(event.clientX - current.startX, event.clientY - current.startY);
      const dragging = current.dragging || distance >= RIGHT_DRAG_THRESHOLD_PX;
      if (!dragging) return;
      if (!current.dragging) {
        cleanupContextMenuRef.current = suppressDragContextMenu(view, current.pointerId);
      }
      const dropTarget = measureDropTargetFromDock(
        dockRef.current,
        event.clientX,
        event.clientY,
        current.itemId,
      );
      const next: ActiveDragState = {
        ...current,
        currentX: event.clientX,
        currentY: event.clientY,
        dragging: true,
        dropTarget,
      };
      dragStateRef.current = next;
      setDragState(next);
    };

    const handlePointerUp = (event: PointerEvent) => {
      const current = dragStateRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      if (current.dragging) {
        const finalDropTarget = measureDropTargetFromDock(
          dockRef.current,
          event.clientX,
          event.clientY,
          current.itemId,
        );
        if (finalDropTarget !== null) {
          commitTimelineFloatingDockDrop({
            itemId: current.itemId,
            dropTarget: finalDropTarget,
            visibleSlotItemIds: collectVisibleSlotItemIds(dockRef.current, finalDropTarget.slot),
          });
        }
      }
      clearDrag();
    };

    const handlePointerCancel = (event: PointerEvent) => {
      const current = dragStateRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      clearDrag();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      const current = dragStateRef.current;
      if (!current?.dragging) return;
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      clearDrag();
    };

    view.addEventListener("pointermove", handlePointerMove, true);
    view.addEventListener("pointerup", handlePointerUp, true);
    view.addEventListener("pointercancel", handlePointerCancel, true);
    view.addEventListener("lostpointercapture", handlePointerCancel, true);
    view.addEventListener("keydown", handleKeyDown, true);
    view.addEventListener("blur", clearDrag);

    cleanupDragListenersRef.current = () => {
      view.removeEventListener("pointermove", handlePointerMove, true);
      view.removeEventListener("pointerup", handlePointerUp, true);
      view.removeEventListener("pointercancel", handlePointerCancel, true);
      view.removeEventListener("lostpointercapture", handlePointerCancel, true);
      view.removeEventListener("keydown", handleKeyDown, true);
      view.removeEventListener("blur", clearDrag);
    };
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cleans up window drag listeners and suppression timers on unmount
  useEffect(
    () => () => {
      cleanupDragListenersRef.current?.();
      cleanupDragListenersRef.current = null;
      cleanupContextMenuRef.current?.();
      cleanupContextMenuRef.current = null;
    },
    [],
  );

  if (props.items.length === 0) return null;

  const isDragging = dragState?.dragging === true;
  const activeDropTarget = isDragging ? dragState.dropTarget : null;

  const handleItemPointerDown = (
    item: TimelineFloatingDockItem,
    event: ReactPointerEvent<HTMLDivElement>,
  ) => {
    if (isTouchOrPenPointer(event.pointerType) || event.button !== 2) return;
    const label = item.dragLabel?.trim() || event.currentTarget.textContent?.trim() || item.id;
    const candidate: ActiveDragState = {
      itemId: item.id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      currentX: event.clientX,
      currentY: event.clientY,
      dragging: false,
      dragLabel: label,
      dropTarget: null,
    };
    dragStateRef.current = candidate;
    attachDragListeners(event.currentTarget.ownerDocument.defaultView ?? window);
    setDragState(candidate);
  };

  const dockContent = (
    <div
      ref={dockRef}
      data-floating-pill-dock="true"
      data-timeline-floating-dock="true"
      data-dock-dragging={isDragging ? "true" : undefined}
      data-dock-dragged-id={isDragging ? dragState.itemId : undefined}
      data-dock-drop-preview-slot={activeDropTarget?.slot}
      data-dock-drop-preview-direction={activeDropTarget?.direction}
      data-dock-drop-preview-zone={activeDropTarget?.zone}
      data-dock-drop-preview-target={activeDropTarget?.targetItemId ?? undefined}
      className={cn(
        "pointer-events-none grid items-end gap-1.5 px-2",
        isDragging ? "grid-cols-3" : "grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]",
        props.variant === "overlay"
          ? "mx-auto w-full max-w-(--chat-content-max-width)"
          : "absolute inset-x-0 bottom-full z-30 mb-2",
        props.className,
      )}
      style={props.variant === "overlay" ? undefined : props.style}
    >
      {TIMELINE_FLOATING_DOCK_SLOTS.map((slot) => {
        const slotItems = orderedBySlot[slot];
        const slotDirection: TimelineFloatingDockSlotDirection = store.layout.slots[slot].direction;
        const isEmptySlotHighlighted =
          activeDropTarget !== null &&
          activeDropTarget.slot === slot &&
          activeDropTarget.zone === "slot";
        const isSlotTargeted = activeDropTarget !== null && activeDropTarget.slot === slot;
        const hasVisibleNonDraggedItem = slotItems.some(
          (item) => !isDragging || item.id !== dragState.itemId,
        );

        return (
          <div
            key={slot}
            data-floating-pill-slot={slot}
            data-floating-pill-direction={slotDirection}
            data-dock-slot-preview={
              isDragging
                ? isEmptySlotHighlighted
                  ? "active"
                  : isSlotTargeted
                    ? "targeted"
                    : "idle"
                : undefined
            }
            className={cn(
              "flex min-w-0 items-end",
              SLOT_JUSTIFY_CLASSES[slot],
              isDragging &&
                "min-h-10 rounded-lg border border-dashed px-1.5 py-1 transition-colors",
              isDragging &&
                (isEmptySlotHighlighted
                  ? "border-primary/60 bg-primary/10"
                  : isSlotTargeted
                    ? "border-primary/40 bg-primary/5"
                    : "border-border/60 bg-muted/20"),
            )}
          >
            {slotItems.length === 0 ? (
              isDragging ? (
                <span className="self-center px-1.5 text-2xs font-medium text-muted-foreground/80 select-none">
                  <SlotLabel slot={slot} />
                </span>
              ) : null
            ) : (
              <div
                data-floating-pill-group={slot}
                data-floating-pill-group-direction={slotDirection}
                className={cn(
                  "flex min-w-0 max-w-full gap-1.5",
                  slotDirection === "vertical"
                    ? cn("flex-col", VERTICAL_ALIGN_CLASSES[slot])
                    : slotItems.length >= 2
                      ? cn("flex-col sm:flex-row sm:items-center", VERTICAL_ALIGN_CLASSES[slot])
                      : "flex-row items-center",
                )}
              >
                {slotItems.map((item) => {
                  const isDraggedItem = isDragging && dragState.itemId === item.id;
                  const targetZone =
                    activeDropTarget !== null &&
                    activeDropTarget.slot === slot &&
                    activeDropTarget.targetItemId === item.id &&
                    activeDropTarget.zone !== "slot"
                      ? activeDropTarget.zone
                      : null;

                  return (
                    <div
                      key={item.id}
                      data-dock-item-id={item.id}
                      data-dock-item-slot={slot}
                      data-dock-item-dragging={isDraggedItem ? "true" : undefined}
                      onPointerDown={(event) => handleItemPointerDown(item, event)}
                      className={cn(
                        "pointer-events-auto relative flex min-w-0 max-w-full items-center [-webkit-touch-callout:none] select-none",
                        isDraggedItem && "opacity-45",
                      )}
                    >
                      {targetZone !== null ? <DropIndicatorBar zone={targetZone} /> : null}
                      {item.content}
                    </div>
                  );
                })}
                {isDragging && !hasVisibleNonDraggedItem ? (
                  <span className="sr-only">
                    <SlotLabel slot={slot} />
                  </span>
                ) : null}
              </div>
            )}
          </div>
        );
      })}
      {isDragging ? (
        <div
          aria-hidden="true"
          data-dock-drag-ghost="true"
          className="pointer-events-none fixed z-50 max-w-52 truncate rounded-full border border-primary/45 bg-popover/95 px-2.5 py-1 text-xs font-medium text-foreground shadow-md select-none"
          style={{
            left: dragState.currentX + 12,
            top: dragState.currentY - 14,
          }}
        >
          {dragState.dragLabel}
        </div>
      ) : null}
    </div>
  );

  const providedContent = (
    <TimelineFloatingDockContext.Provider value={{ visibleSlotItemIds }}>
      {dockContent}
    </TimelineFloatingDockContext.Provider>
  );

  if (props.variant === "overlay") {
    return (
      <div
        data-timeline-floating-dock-overlay="true"
        className="chat-scroll-to-bottom pointer-events-none absolute z-30 flex px-3 py-1.5 sm:px-12"
        style={{ bottom: props.bottom ?? 4, ...props.style }}
      >
        {providedContent}
      </div>
    );
  }

  return providedContent;
}
