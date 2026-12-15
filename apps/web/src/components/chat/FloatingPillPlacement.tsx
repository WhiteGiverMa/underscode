import { T } from "gt-react";
import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
} from "../ui/menu";
import {
  FLOATING_PILL_POSITION_STORAGE_KEYS,
  TIMELINE_FLOATING_DOCK_LAYOUT_STORAGE_KEY,
  type BuiltInFloatingPillId,
  type FloatingPillPosition,
  type TimelineFloatingDockSlotDirection,
  moveFloatingPillInSlot,
  setFloatingPillSlot,
  setFloatingPillSlotDirection,
  useTimelineFloatingDockSlotItems,
  useTimelineFloatingDockStore,
} from "./TimelineFloatingDock";
import {
  TOUCH_LONG_PRESS_MS,
  TOUCH_LONG_PRESS_SLOP_PX,
  TOUCH_MENU_DEDUP_WINDOW_MS,
  isFloatingPillPosition,
  isTouchOrPenPointer,
  resolveDockItemSlot,
} from "./TimelineFloatingDock.logic";

export type { BuiltInFloatingPillId, FloatingPillPosition };
export { FLOATING_PILL_POSITION_STORAGE_KEYS, TIMELINE_FLOATING_DOCK_LAYOUT_STORAGE_KEY };
export type ScrollToEndButtonStyle = "compact" | "pill";

export const SCROLL_TO_END_BUTTON_STYLE_STORAGE_KEY = "t3.chat.scrollToEndButton.style.v1";

const STYLE_CHANGE_EVENT = "t3:scroll-to-end-button-style-change";
const sessionValues = new Map<string, string>();

const isScrollToEndButtonStyle = (v: unknown): v is ScrollToEndButtonStyle =>
  v === "compact" || v === "pill";

function readStored<T extends string>(key: string, fallback: T, guard: (v: unknown) => v is T): T {
  const session = sessionValues.get(key);
  if (guard(session)) return session;
  if (typeof window === "undefined") return fallback;
  try {
    const stored = window.localStorage.getItem(key);
    return guard(stored) ? stored : fallback;
  } catch {
    return fallback;
  }
}

function writeStored(key: string, value: string, eventName: string): void {
  try {
    window.localStorage.setItem(key, value);
    sessionValues.delete(key);
  } catch {
    sessionValues.set(key, value);
  }
  window.dispatchEvent(new Event(eventName));
}

function subscribeStored(key: string, eventName: string, onStoreChange: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== key) return;
    sessionValues.delete(key);
    onStoreChange();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(eventName, onStoreChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(eventName, onStoreChange);
  };
}

function useStoredPreference<T extends string>(
  key: string,
  fallback: T,
  guard: (v: unknown) => v is T,
  eventName: string,
) {
  const value = useSyncExternalStore(
    (onStoreChange) => subscribeStored(key, eventName, onStoreChange),
    () => readStored(key, fallback, guard),
    () => fallback,
  );
  const setValue = (next: T) => writeStored(key, next, eventName);
  return [value, setValue] as const;
}

export function useScrollToEndButtonStyle() {
  return useStoredPreference(
    SCROLL_TO_END_BUTTON_STYLE_STORAGE_KEY,
    "compact",
    isScrollToEndButtonStyle,
    STYLE_CHANGE_EVENT,
  );
}

export type FloatingPillPlacement = {
  readonly id?: string | undefined;
  readonly position: FloatingPillPosition;
  readonly setPosition: (position: FloatingPillPosition) => void;
};

export function useFloatingPillPlacement(
  id: BuiltInFloatingPillId | (string & {}),
  defaultPosition?: FloatingPillPosition,
): FloatingPillPlacement {
  const store = useTimelineFloatingDockStore();
  const position = resolveDockItemSlot({
    itemId: id,
    defaultPosition,
    layout: store.layout,
    builtInSlots: store.builtInSlots,
  });
  const setPosition = (next: FloatingPillPosition) => setFloatingPillSlot(id, next);
  return { id, position, setPosition };
}

type MenuAnchor = { readonly getBoundingClientRect: () => DOMRect };

type FloatingPillStyleMenu = {
  readonly value: ScrollToEndButtonStyle;
  readonly onValueChange: (value: ScrollToEndButtonStyle) => void;
};

type FloatingPillSlotMenu = {
  readonly direction: TimelineFloatingDockSlotDirection;
  readonly onDirectionChange: (direction: TimelineFloatingDockSlotDirection) => void;
  readonly canMoveEarlier: boolean;
  readonly canMoveLater: boolean;
  readonly onMoveEarlier: () => void;
  readonly onMoveLater: () => void;
};

function RadioOption(props: { readonly value: string; readonly children: ReactNode }) {
  return (
    <MenuRadioItem value={props.value} closeOnClick>
      <span className="flex items-center gap-2">
        <span className="flex-1">{props.children}</span>
        <MenuRadioItemIndicator />
      </span>
    </MenuRadioItem>
  );
}

function FloatingPillPositionMenu(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly anchor: MenuAnchor | undefined;
  readonly position: FloatingPillPosition;
  readonly onPositionChange: (position: FloatingPillPosition) => void;
  readonly slotMenu?: FloatingPillSlotMenu | undefined;
  readonly styleMenu?: FloatingPillStyleMenu | undefined;
  readonly finalFocus: RefObject<HTMLElement | null>;
}) {
  const labelId = useId();
  const layoutLabelId = useId();
  const styleLabelId = useId();
  return (
    <Menu open={props.open} onOpenChange={props.onOpenChange} modal={false}>
      <MenuPopup
        anchor={props.anchor}
        align="start"
        side="top"
        sideOffset={4}
        collisionAvoidance={{ side: "flip", align: "shift" }}
        finalFocus={props.finalFocus}
        className="min-w-40"
      >
        <MenuGroup aria-labelledby={labelId}>
          <MenuGroupLabel id={labelId}>
            <T context="floating pill position menu">Show at:</T>
          </MenuGroupLabel>
          <MenuRadioGroup
            value={props.position}
            onValueChange={(value: string) => {
              if (isFloatingPillPosition(value)) props.onPositionChange(value);
            }}
          >
            <RadioOption value="left">
              <T context="floating pill position">Left</T>
            </RadioOption>
            <RadioOption value="center">
              <T context="floating pill position">Center</T>
            </RadioOption>
            <RadioOption value="right">
              <T context="floating pill position">Right</T>
            </RadioOption>
          </MenuRadioGroup>
        </MenuGroup>
        {props.slotMenu === undefined ? null : (
          <>
            <MenuSeparator />
            <MenuGroup aria-labelledby={layoutLabelId}>
              <MenuGroupLabel id={layoutLabelId}>
                <T context="floating pill position menu">Layout:</T>
              </MenuGroupLabel>
              <MenuRadioGroup
                value={props.slotMenu.direction}
                onValueChange={(value: string) => {
                  if (value === "horizontal" || value === "vertical") {
                    props.slotMenu?.onDirectionChange(value);
                  }
                }}
              >
                <RadioOption value="horizontal">
                  <T context="floating pill layout">Horizontal</T>
                </RadioOption>
                <RadioOption value="vertical">
                  <T context="floating pill layout">Vertical</T>
                </RadioOption>
              </MenuRadioGroup>
            </MenuGroup>
            <MenuSeparator />
            <MenuGroup>
              <MenuItem
                disabled={!props.slotMenu.canMoveEarlier}
                onClick={props.slotMenu.onMoveEarlier}
              >
                <T context="floating pill order">Move earlier</T>
              </MenuItem>
              <MenuItem
                disabled={!props.slotMenu.canMoveLater}
                onClick={props.slotMenu.onMoveLater}
              >
                <T context="floating pill order">Move later</T>
              </MenuItem>
            </MenuGroup>
          </>
        )}
        {props.styleMenu === undefined ? null : (
          <>
            <MenuSeparator />
            <MenuGroup aria-labelledby={styleLabelId}>
              <MenuGroupLabel id={styleLabelId}>
                <T>Style:</T>
              </MenuGroupLabel>
              <MenuRadioGroup
                value={props.styleMenu.value}
                onValueChange={(value: string) => {
                  if (isScrollToEndButtonStyle(value)) props.styleMenu?.onValueChange(value);
                }}
              >
                <RadioOption value="compact">
                  <T>Compact</T>
                </RadioOption>
                <RadioOption value="pill">
                  <T>Pill</T>
                </RadioOption>
              </MenuRadioGroup>
            </MenuGroup>
          </>
        )}
      </MenuPopup>
    </Menu>
  );
}

export function useFloatingPillPositionMenu(
  position: FloatingPillPosition,
  onPositionChange: (position: FloatingPillPosition) => void,
  styleMenu?: FloatingPillStyleMenu,
  itemId?: string,
) {
  const store = useTimelineFloatingDockStore();
  const visibleSlotItemIds = useTimelineFloatingDockSlotItems(position);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<MenuAnchor | undefined>(undefined);
  const triggerRef = useRef<HTMLElement | null>(null);
  const longPressCleanupRef = useRef<(() => void) | null>(null);
  const suppressCleanupRef = useRef<(() => void) | null>(null);
  const lastMenuTriggerRef = useRef<{
    readonly source: "contextmenu" | "longpress";
    readonly at: number;
  } | null>(null);

  const cancelLongPress = () => {
    longPressCleanupRef.current?.();
    longPressCleanupRef.current = null;
  };

  const clearSuppression = () => {
    suppressCleanupRef.current?.();
    suppressCleanupRef.current = null;
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cleans up touch long-press timers and window capture listeners on unmount
  useEffect(
    () => () => {
      longPressCleanupRef.current?.();
      suppressCleanupRef.current?.();
    },
    [],
  );

  const openAt = (target: HTMLElement, x: number, y: number) => {
    triggerRef.current = target;
    setAnchor({ getBoundingClientRect: () => new DOMRect(x, y, 0, 0) });
    setOpen(true);
  };

  const installPostLongPressSuppression = (
    view: Window,
    target: HTMLElement,
    triggeredAt: number,
  ) => {
    clearSuppression();
    const cleanup = () => {
      view.clearTimeout(expireTimer);
      view.removeEventListener("click", onClickCapture, true);
      view.removeEventListener("contextmenu", onContextMenuCapture, true);
      if (suppressCleanupRef.current === cleanup) {
        suppressCleanupRef.current = null;
      }
    };
    const onClickCapture = (event: globalThis.MouseEvent) => {
      if (performance.now() - triggeredAt >= TOUCH_MENU_DEDUP_WINDOW_MS) {
        cleanup();
        return;
      }
      if (event.target instanceof Node && target.contains(event.target)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const onContextMenuCapture = (event: globalThis.MouseEvent) => {
      if (performance.now() - triggeredAt >= TOUCH_MENU_DEDUP_WINDOW_MS) {
        cleanup();
        return;
      }
      if (event.target instanceof Node && target.contains(event.target)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const expireTimer = view.setTimeout(cleanup, TOUCH_MENU_DEDUP_WINDOW_MS);
    view.addEventListener("click", onClickCapture, true);
    view.addEventListener("contextmenu", onContextMenuCapture, true);
    suppressCleanupRef.current = cleanup;
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (!isTouchOrPenPointer(event.pointerType)) return;
    cancelLongPress();

    const target = event.currentTarget;
    const view = target.ownerDocument.defaultView ?? window;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;

    const cleanup = () => {
      view.clearTimeout(timer);
      view.removeEventListener("pointermove", onPointerMove, true);
      view.removeEventListener("pointerup", onPointerEnd, true);
      view.removeEventListener("pointercancel", onPointerEnd, true);
      view.removeEventListener("scroll", onScroll, true);
      if (longPressCleanupRef.current === cleanup) {
        longPressCleanupRef.current = null;
      }
    };

    const onPointerMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      if (
        Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) >=
        TOUCH_LONG_PRESS_SLOP_PX
      ) {
        cleanup();
      }
    };

    const onPointerEnd = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== pointerId) return;
      cleanup();
    };

    const onScroll = () => {
      cleanup();
    };

    const timer = view.setTimeout(() => {
      cleanup();
      const now = performance.now();
      const last = lastMenuTriggerRef.current;
      if (last?.source === "contextmenu" && now - last.at < TOUCH_MENU_DEDUP_WINDOW_MS) {
        return;
      }
      lastMenuTriggerRef.current = { source: "longpress", at: now };
      installPostLongPressSuppression(view, target, now);
      if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
        try {
          navigator.vibrate(10);
        } catch {
          // Ignore environments where vibrate is blocked.
        }
      }
      const rect = target.getBoundingClientRect();
      openAt(target, rect.left + rect.width / 2, rect.top);
    }, TOUCH_LONG_PRESS_MS);

    view.addEventListener("pointermove", onPointerMove, true);
    view.addEventListener("pointerup", onPointerEnd, true);
    view.addEventListener("pointercancel", onPointerEnd, true);
    view.addEventListener("scroll", onScroll, { capture: true, passive: true });
    longPressCleanupRef.current = cleanup;
  };

  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    cancelLongPress();

    const now = performance.now();
    const last = lastMenuTriggerRef.current;
    if (last?.source === "longpress" && now - last.at < TOUCH_MENU_DEDUP_WINDOW_MS) {
      return;
    }
    lastMenuTriggerRef.current = { source: "contextmenu", at: now };

    const rect = event.currentTarget.getBoundingClientRect();
    const atOrigin = event.clientX === 0 && event.clientY === 0;
    openAt(
      event.currentTarget,
      atOrigin ? rect.left : event.clientX,
      atOrigin ? rect.bottom : event.clientY,
    );
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    openAt(event.currentTarget, rect.left, rect.bottom);
  };

  const onOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) setAnchor(undefined);
  };

  const itemIndex = itemId !== undefined ? visibleSlotItemIds.indexOf(itemId) : -1;
  const slotMenu: FloatingPillSlotMenu | undefined =
    itemId !== undefined && visibleSlotItemIds.length >= 2 && itemIndex !== -1
      ? {
          direction: store.layout.slots[position].direction,
          onDirectionChange: (direction) => setFloatingPillSlotDirection(position, direction),
          canMoveEarlier: itemIndex > 0,
          canMoveLater: itemIndex < visibleSlotItemIds.length - 1,
          onMoveEarlier: () =>
            moveFloatingPillInSlot({
              slot: position,
              itemId,
              delta: -1,
              visibleSlotItemIds,
            }),
          onMoveLater: () =>
            moveFloatingPillInSlot({
              slot: position,
              itemId,
              delta: 1,
              visibleSlotItemIds,
            }),
        }
      : undefined;

  const menu = (
    <FloatingPillPositionMenu
      open={open}
      onOpenChange={onOpenChange}
      anchor={anchor}
      position={position}
      onPositionChange={onPositionChange}
      slotMenu={slotMenu}
      styleMenu={styleMenu}
      finalFocus={triggerRef}
    />
  );

  return { onPointerDown, onContextMenu, onKeyDown, menu };
}
