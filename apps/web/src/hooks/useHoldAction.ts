import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { useStableCallback } from "./useStableCallback";

export const DEFAULT_HOLD_ACTION_DURATION_MS = 850;
export const HOLD_ACTION_SHORT_PRESS_THRESHOLD_MS = 250;
export const HOLD_ACTION_HINT_DURATION_MS = 1_200;

interface ActiveHold {
  readonly view: Window;
  readonly source: "keyboard" | "pointer";
  readonly pointerId: number | null;
  readonly key: string | null;
  readonly controller: AbortController;
  short: boolean;
  completed: boolean;
  shortPressTimeout: number;
  completionTimeout: number;
}

export function useHoldAction({
  onHold,
  durationMs = DEFAULT_HOLD_ACTION_DURATION_MS,
}: {
  readonly onHold: () => void;
  readonly durationMs?: number;
}) {
  const [phase, setPhase] = useState<"completed" | "holding" | "idle">("idle");
  const [hintVisible, setHintVisible] = useState(false);
  const activeRef = useRef<ActiveHold | null>(null);
  const hintTimeoutRef = useRef<number | null>(null);
  const completeAction = useStableCallback(onHold);

  const clearHint = () => {
    if (hintTimeoutRef.current !== null) window.clearTimeout(hintTimeoutRef.current);
    hintTimeoutRef.current = null;
    setHintVisible(false);
  };

  const clearActive = (active: ActiveHold) => {
    active.controller.abort();
    active.view.clearTimeout(active.shortPressTimeout);
    active.view.clearTimeout(active.completionTimeout);
    if (activeRef.current === active) activeRef.current = null;
  };

  const cancel = (active: ActiveHold) => {
    if (activeRef.current !== active) return;
    clearActive(active);
    setPhase("idle");
  };

  const finish = (active: ActiveHold) => {
    if (activeRef.current !== active) return;
    const showShortPressHint = !active.completed && active.short;
    clearActive(active);
    setPhase("idle");
    if (!showShortPressHint) return;
    clearHint();
    setHintVisible(true);
    hintTimeoutRef.current = window.setTimeout(() => {
      hintTimeoutRef.current = null;
      setHintVisible(false);
    }, HOLD_ACTION_HINT_DURATION_MS);
  };

  const begin = (
    element: HTMLElement,
    source: ActiveHold["source"],
    pointerId: number | null = null,
    key: string | null = null,
  ) => {
    if (activeRef.current !== null) return;
    clearHint();
    const view = element.ownerDocument.defaultView ?? window;
    const active: ActiveHold = {
      view,
      source,
      pointerId,
      key,
      controller: new AbortController(),
      short: true,
      completed: false,
      shortPressTimeout: 0,
      completionTimeout: 0,
    };
    activeRef.current = active;
    active.shortPressTimeout = view.setTimeout(() => {
      if (activeRef.current === active) active.short = false;
    }, HOLD_ACTION_SHORT_PRESS_THRESHOLD_MS);
    active.completionTimeout = view.setTimeout(() => {
      if (activeRef.current !== active || active.completed) return;
      active.completed = true;
      active.short = false;
      view.clearTimeout(active.shortPressTimeout);
      setPhase("completed");
      completeAction();
    }, durationMs);
    const { signal } = active.controller;
    view.addEventListener(
      "pointerup",
      (event) => {
        if (active.source === "pointer" && event.pointerId === active.pointerId) finish(active);
      },
      { signal },
    );
    view.addEventListener(
      "pointercancel",
      (event) => {
        if (active.source === "pointer" && event.pointerId === active.pointerId) cancel(active);
      },
      { signal },
    );
    view.addEventListener("blur", () => cancel(active), { signal });
    view.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Escape" || activeRef.current !== active) return;
        event.preventDefault();
        event.stopPropagation();
        cancel(active);
      },
      { capture: true, signal },
    );
    setPhase("holding");
  };

  const dispose = useStableCallback(() => {
    const active = activeRef.current;
    if (active) clearActive(active);
    if (hintTimeoutRef.current !== null) window.clearTimeout(hintTimeoutRef.current);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the active window listeners and timers held until unmount
  useEffect(() => () => dispose(), [dispose]);

  return {
    phase,
    hintVisible,
    props: {
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
        if (event.button !== 0 || !event.isPrimary) return;
        begin(event.currentTarget, "pointer", event.pointerId);
      },
      onPointerLeave: (event: ReactPointerEvent<HTMLElement>) => {
        const active = activeRef.current;
        if (active?.source === "pointer" && active.pointerId === event.pointerId) cancel(active);
      },
      onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        if (event.repeat) return;
        begin(event.currentTarget, "keyboard", null, event.key);
      },
      onKeyUp: (event: ReactKeyboardEvent<HTMLElement>) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        const active = activeRef.current;
        if (active?.source === "keyboard" && active.key === event.key) finish(active);
      },
      onBlur: () => {
        const active = activeRef.current;
        if (active) cancel(active);
      },
      onClick: (event: React.MouseEvent<HTMLElement>) => {
        event.preventDefault();
        event.stopPropagation();
      },
      onContextMenu: (event: React.MouseEvent<HTMLElement>) => {
        if (activeRef.current !== null) event.preventDefault();
      },
    },
  };
}
