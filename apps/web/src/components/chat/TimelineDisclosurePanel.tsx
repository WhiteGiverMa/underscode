import { useSyncLayout } from "@legendapp/list/react";
import {
  use,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

import { normalizeDisclosureNodeId } from "./timelineDisclosureStore";
import {
  TimelineRowCtx,
  WorkGroupViewCtx,
  type TimelineDisclosureToggleOptions,
} from "./timelineRowContext";
import { timelineDetailPolicySignature } from "./transcriptPolicy";

const HEIGHT_EPSILON = 0.05;
export const TIMELINE_TRANSITION_WARMUP_FRAMES = 2;

export interface TimelineTransitionParticipant {
  element: () => HTMLElement | null;
  triggerLayout: () => void;
  refreshBottom: (() => void) | undefined;
  height: number;
  warmup: number;
  active: boolean;
}

export interface TimelineTransitionScheduler {
  participate: (participant: TimelineTransitionParticipant) => () => void;
  activate: (participant: TimelineTransitionParticipant, warmupFrames: number) => void;
  geometryChanged: (participant: TimelineTransitionParticipant) => void;
  syncNow: (triggerLayout: () => void, refreshBottom?: (() => void) | undefined) => void;
  reset: () => void;
}

export function hasActiveTimelineGridTransition(element: HTMLElement): boolean {
  return (
    typeof element.getAnimations === "function" &&
    element
      .getAnimations({ subtree: false })
      .some((animation) => animation.playState !== "finished" && animation.playState !== "idle")
  );
}

function createTimelineTransitionScheduler(): TimelineTransitionScheduler {
  const participants = new Set<TimelineTransitionParticipant>();
  let frame: number | null = null;
  let pendingTriggers = new Set<() => void>();
  let pendingRefreshes = new Set<() => void>();
  let flushQueued = false;
  let flushedThisTask = false;

  const requestFrame = () => {
    if (frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      flushSync(runFrame);
    });
  };

  const runFrame = () => {
    const triggers = new Set<() => void>();
    const refreshes = new Set<() => void>();
    let anyActive = false;
    for (const participant of participants) {
      if (!participant.active && participant.warmup === 0) continue;
      const element = participant.element();
      if (!element?.isConnected) {
        participant.active = false;
        participant.warmup = 0;
        continue;
      }
      const next = element.getBoundingClientRect().height;
      if (Math.abs(next - participant.height) > HEIGHT_EPSILON) {
        participant.height = next;
        participant.warmup = 0;
        triggers.add(participant.triggerLayout);
        if (participant.refreshBottom) refreshes.add(participant.refreshBottom);
      } else if (participant.warmup > 0) {
        participant.warmup -= 1;
      }
      if (participant.active && !hasActiveTimelineGridTransition(element)) {
        participant.active = false;
      }
      if (participant.active || participant.warmup > 0) anyActive = true;
    }
    for (const trigger of triggers) trigger();
    for (const refresh of refreshes) refresh();
    if (anyActive) requestFrame();
  };

  const flushPending = () => {
    const triggers = pendingTriggers;
    const refreshes = pendingRefreshes;
    pendingTriggers = new Set();
    pendingRefreshes = new Set();
    for (const trigger of triggers) trigger();
    for (const refresh of refreshes) refresh();
  };

  const queueFlush = () => {
    if (flushQueued) return;
    flushQueued = true;
    queueMicrotask(() => {
      flushQueued = false;
      flushSync(flushPending);
    });
  };

  return {
    participate(participant) {
      participants.add(participant);
      return () => {
        participants.delete(participant);
        participant.active = false;
        participant.warmup = 0;
        if (participants.size === 0 && frame !== null) {
          cancelAnimationFrame(frame);
          frame = null;
        }
      };
    },
    activate(participant, warmupFrames) {
      participants.add(participant);
      participant.warmup = Math.max(participant.warmup, warmupFrames);
      participant.active = true;
      requestFrame();
    },
    geometryChanged(participant) {
      const element = participant.element();
      if (!element?.isConnected) return;
      const next = element.getBoundingClientRect().height;
      if (Math.abs(next - participant.height) <= HEIGHT_EPSILON) return;
      participant.height = next;
      participant.warmup = 0;
      pendingTriggers.add(participant.triggerLayout);
      if (participant.refreshBottom) pendingRefreshes.add(participant.refreshBottom);
      queueFlush();
    },
    syncNow(triggerLayout, refreshBottom) {
      if (!flushedThisTask) {
        flushedThisTask = true;
        queueMicrotask(() => {
          flushedThisTask = false;
        });
        triggerLayout();
        refreshBottom?.();
        return;
      }
      pendingTriggers.add(triggerLayout);
      if (refreshBottom) pendingRefreshes.add(refreshBottom);
      queueFlush();
    },
    reset() {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      participants.clear();
      pendingTriggers = new Set();
      pendingRefreshes = new Set();
      flushQueued = false;
      flushedThisTask = false;
    },
  };
}

export const timelineTransitionScheduler = createTimelineTransitionScheduler();

export function resetTimelineTransitionSchedulerForTests(): void {
  timelineTransitionScheduler.reset();
}

const noopSubscribe = () => () => {};
const noOverride = () => undefined;

export interface UseTimelineNodeDisclosureOptions {
  readonly nodeId: string;
  readonly defaultExpanded: boolean;
  readonly anchorKey?: string | undefined;
  readonly revealNonce?: number | undefined;
}

export function useTimelineNodeDisclosure(options: UseTimelineNodeDisclosureOptions) {
  const ctx = use(TimelineRowCtx);
  const groupView = use(WorkGroupViewCtx);
  const syncLayout = useSyncLayout();
  const runtime = ctx?.disclosureRuntime;
  const fallbackPolicySignature = timelineDetailPolicySignature(ctx?.detailPolicy);
  const policySignature = useSyncExternalStore(
    runtime?.subscribe ?? noopSubscribe,
    runtime ? () => runtime.getPolicySignature() : () => fallbackPolicySignature,
    () => fallbackPolicySignature,
  );
  const normalizedId = normalizeDisclosureNodeId(options.nodeId);
  const revealNonce = options.revealNonce ?? 0;

  const [fallbackOverride, setFallbackOverride] = useState<{
    readonly policySignature: string;
    readonly defaultExpanded: boolean;
    readonly revealNonce: number;
    readonly expanded: boolean;
  } | null>(null);

  const controlled = runtime !== undefined && ctx.onToggleDisclosure !== undefined;
  const storeOverride = useSyncExternalStore(
    runtime?.subscribe ?? noopSubscribe,
    runtime ? () => runtime.readOverride(normalizedId) : noOverride,
    noOverride,
  );
  const activeFallback =
    !controlled &&
    fallbackOverride !== null &&
    fallbackOverride.policySignature === policySignature &&
    fallbackOverride.defaultExpanded === options.defaultExpanded &&
    fallbackOverride.revealNonce === revealNonce
      ? fallbackOverride.expanded
      : undefined;

  const expanded = storeOverride ?? activeFallback ?? (options.defaultExpanded || revealNonce > 0);

  const previousPolicyRef = useRef({
    policySignature,
    defaultExpanded: options.defaultExpanded,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notifies LegendList after policy-driven disclosure changes
  useLayoutEffect(() => {
    const previous = previousPolicyRef.current;
    if (
      previous.policySignature === policySignature &&
      previous.defaultExpanded === options.defaultExpanded
    ) {
      return;
    }
    previousPolicyRef.current = {
      policySignature,
      defaultExpanded: options.defaultExpanded,
    };
    timelineTransitionScheduler.syncNow(syncLayout, ctx?.refreshBottomBoundaryCollapse);
    ctx?.refreshBottomBoundaryCollapse?.();
  }, [ctx, options.defaultExpanded, policySignature, syncLayout]);

  const toggle = (toggleOptions?: TimelineDisclosureToggleOptions) => {
    const effectiveOptions = { ...toggleOptions, collapsing: expanded };
    if (controlled) {
      if (groupView) {
        groupView.onToggleEntry(effectiveOptions);
      }
      ctx.onToggleDisclosure!(
        normalizedId,
        expanded,
        groupView ? undefined : options.anchorKey,
        effectiveOptions,
      );
      timelineTransitionScheduler.syncNow(syncLayout, ctx?.refreshBottomBoundaryCollapse);
      return;
    }
    if (groupView) {
      groupView.onToggleEntry(effectiveOptions);
    } else if (options.anchorKey !== undefined) {
      ctx?.onToggleWorkEntry(options.anchorKey, effectiveOptions);
    }
    setFallbackOverride({
      policySignature,
      defaultExpanded: options.defaultExpanded,
      revealNonce,
      expanded: !expanded,
    });
    timelineTransitionScheduler.syncNow(syncLayout, ctx?.refreshBottomBoundaryCollapse);
  };

  return { expanded, policySignature, toggle, syncLayout };
}

export const TIMELINE_DISCLOSURE_EXIT_FAILSAFE_MS = 240;

export function timelineDisclosurePrefersReducedMotion(
  win: Pick<Window, "matchMedia"> | undefined = typeof window === "undefined" ? undefined : window,
): boolean {
  return Boolean(win?.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

export function waitForTimelineDisclosureExit(
  element: HTMLElement,
  onComplete: () => void,
  failsafeMs = TIMELINE_DISCLOSURE_EXIT_FAILSAFE_MS,
): () => void {
  if (timelineDisclosurePrefersReducedMotion(element.ownerDocument.defaultView ?? undefined)) {
    onComplete();
    return () => {};
  }
  const transitions =
    typeof element.getAnimations === "function"
      ? element.getAnimations({ subtree: false }).filter((animation) => {
          if (typeof CSSAnimation !== "undefined" && animation instanceof CSSAnimation) {
            return false;
          }
          return animation.playState !== "finished" && animation.playState !== "idle";
        })
      : null;
  if (transitions !== null && transitions.length === 0) {
    onComplete();
    return () => {};
  }
  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    element.removeEventListener?.("transitionend", onTransitionEnd);
    onComplete();
  };
  const onTransitionEnd = (event: TransitionEvent) => {
    if (event.target === element && event.propertyName === "grid-template-rows") {
      finish();
    }
  };
  element.addEventListener?.("transitionend", onTransitionEnd);
  const timer = setTimeout(finish, failsafeMs);
  if (transitions !== null) {
    void Promise.allSettled(transitions.map((transition) => transition.finished)).then(finish);
  }
  return () => {
    settled = true;
    clearTimeout(timer);
    element.removeEventListener?.("transitionend", onTransitionEnd);
  };
}

export interface TimelineDisclosurePresenceOptions {
  readonly resetKey?: string | undefined;
  readonly panelRef?: RefObject<HTMLDivElement | null> | undefined;
}

export interface TimelineDisclosurePresence {
  readonly open: boolean;
  readonly shouldRenderContent: boolean;
  readonly isGridOpen: boolean;
  readonly isClosing: boolean;
  readonly reducedMotion: boolean;
  readonly gridRef: RefObject<HTMLDivElement | null>;
}

export function useTimelineDisclosurePresence(
  open: boolean,
  options?: TimelineDisclosurePresenceOptions,
): TimelineDisclosurePresence {
  const internalGridRef = useRef<HTMLDivElement | null>(null);
  const gridRef = options?.panelRef ?? internalGridRef;
  const prefersReducedMotionHook = useMediaQuery("(prefers-reduced-motion: reduce)");
  const prefersReducedMotion = prefersReducedMotionHook || timelineDisclosurePrefersReducedMotion();
  const resetKey = options?.resetKey;

  const [state, setState] = useState(() => ({
    prevOpen: open,
    prevResetKey: resetKey,
    mounted: open,
    gridOpen: open,
  }));

  const resetChanged = state.prevResetKey !== resetKey;
  let nextMounted = state.mounted;
  let nextGridOpen = state.gridOpen;

  if (resetChanged) {
    nextMounted = open;
    nextGridOpen = open;
  } else if (open !== state.prevOpen) {
    if (open) {
      nextGridOpen = prefersReducedMotion || state.mounted;
      nextMounted = true;
    } else {
      nextGridOpen = false;
      nextMounted = !prefersReducedMotion && state.mounted;
    }
  } else if (open && prefersReducedMotion && !state.gridOpen) {
    nextGridOpen = true;
    nextMounted = true;
  } else if (!open && prefersReducedMotion && state.mounted) {
    nextMounted = false;
    nextGridOpen = false;
  }

  if (
    state.prevOpen !== open ||
    resetChanged ||
    state.mounted !== nextMounted ||
    state.gridOpen !== nextGridOpen
  ) {
    setState({
      prevOpen: open,
      prevResetKey: resetKey,
      mounted: nextMounted,
      gridOpen: nextGridOpen,
    });
  }

  const shouldRenderContent = open || nextMounted;
  const isGridOpen = open && nextGridOpen;
  const isClosing = !open && nextMounted;

  const finishClose = useStableCallback(() => {
    setState((current) =>
      !current.prevOpen && current.mounted
        ? { ...current, mounted: false, gridOpen: false }
        : current,
    );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- commits initial 0fr box before transitioning newly mounted disclosures to 1fr
  useLayoutEffect(() => {
    if (!open || !nextMounted || nextGridOpen || prefersReducedMotion) return;
    const node = gridRef.current;
    if (node) {
      void node.getBoundingClientRect().height;
    }
    const rafId = requestAnimationFrame(() => {
      setState((current) =>
        current.prevOpen && !current.gridOpen ? { ...current, gridOpen: true } : current,
      );
    });
    return () => cancelAnimationFrame(rafId);
  }, [gridRef, nextGridOpen, nextMounted, open, prefersReducedMotion]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- unmounts the disclosure subtree once the 1fr -> 0fr CSS grid transition finishes
  useLayoutEffect(() => {
    if (open || !nextMounted) return;
    const node = gridRef.current;
    if (!node) {
      finishClose();
      return;
    }
    return waitForTimelineDisclosureExit(node, finishClose);
  }, [finishClose, gridRef, nextMounted, open]);

  return {
    open,
    shouldRenderContent,
    isGridOpen,
    isClosing,
    reducedMotion: prefersReducedMotion,
    gridRef,
  };
}

export interface TimelineDisclosurePanelProps extends Omit<
  ComponentProps<"div">,
  "children" | "ref"
> {
  readonly presence: TimelineDisclosurePresence;
  readonly children: ReactNode;
}

export function TimelineDisclosurePanel({
  presence,
  className,
  children,
  ...divProps
}: TimelineDisclosurePanelProps) {
  const ctx = use(TimelineRowCtx);
  const syncLayout = useSyncLayout();
  const refreshBottomBoundaryCollapse = ctx?.refreshBottomBoundaryCollapse;
  const { gridRef, shouldRenderContent, isGridOpen, isClosing, open, reducedMotion } = presence;
  const participantRef = useRef<TimelineTransitionParticipant | null>(null);
  const gridElementRef = useRef<HTMLElement | null>(null);
  const wasRenderedRef = useRef(shouldRenderContent);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notifies the outer list once after an exiting disclosure unmounts
  useLayoutEffect(() => {
    const wasRendered = wasRenderedRef.current;
    wasRenderedRef.current = shouldRenderContent;
    if (wasRendered && !shouldRenderContent) {
      timelineTransitionScheduler.syncNow(syncLayout, refreshBottomBoundaryCollapse);
    }
  }, [refreshBottomBoundaryCollapse, shouldRenderContent, syncLayout]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pumps LegendList row layout once per frame while disclosure geometry changes
  useLayoutEffect(() => {
    if (!shouldRenderContent) {
      const participant = participantRef.current;
      if (participant) {
        participant.active = false;
        participant.warmup = 0;
      }
      return;
    }
    const grid = gridRef.current;
    if (!grid) return;
    let participant = participantRef.current;
    if (participant === null) {
      participant = {
        element: () => gridRef.current,
        triggerLayout: syncLayout,
        refreshBottom: refreshBottomBoundaryCollapse,
        height: 0,
        warmup: 0,
        active: false,
      };
      participantRef.current = participant;
    }
    participant.triggerLayout = syncLayout;
    participant.refreshBottom = refreshBottomBoundaryCollapse;
    if (!isGridOpen && !isClosing) participant.active = false;

    if (gridElementRef.current !== grid) {
      gridElementRef.current = grid;
      participant.height = grid.getBoundingClientRect().height;
      participant.warmup = 0;
      participant.active = false;
    }

    timelineTransitionScheduler.syncNow(syncLayout, refreshBottomBoundaryCollapse);
    if (reducedMotion) return;

    const unregister = timelineTransitionScheduler.participate(participant);
    if (hasActiveTimelineGridTransition(grid)) {
      timelineTransitionScheduler.activate(participant, TIMELINE_TRANSITION_WARMUP_FRAMES);
    }
    const onTransitionStart = () =>
      timelineTransitionScheduler.activate(participant, TIMELINE_TRANSITION_WARMUP_FRAMES);
    grid.addEventListener("transitionrun", onTransitionStart);
    grid.addEventListener("transitionstart", onTransitionStart);
    const stopObserving = observeResize(grid, () => {
      timelineTransitionScheduler.geometryChanged(participant);
    });
    return () => {
      grid.removeEventListener("transitionrun", onTransitionStart);
      grid.removeEventListener("transitionstart", onTransitionStart);
      stopObserving();
      unregister();
    };
  }, [
    gridRef,
    isClosing,
    isGridOpen,
    reducedMotion,
    refreshBottomBoundaryCollapse,
    shouldRenderContent,
    syncLayout,
  ]);

  if (!shouldRenderContent) return null;

  return (
    <div
      {...divProps}
      ref={gridRef}
      className={cn("timeline-disclosure-grid", className)}
      data-open={isGridOpen ? "true" : "false"}
      data-closing={isClosing ? "" : undefined}
      onTransitionEnd={(event) => {
        if (event.target === event.currentTarget) {
          timelineTransitionScheduler.syncNow(syncLayout, refreshBottomBoundaryCollapse);
        }
      }}
    >
      <div className="timeline-disclosure-inner" inert={!open}>
        {children}
      </div>
    </div>
  );
}
