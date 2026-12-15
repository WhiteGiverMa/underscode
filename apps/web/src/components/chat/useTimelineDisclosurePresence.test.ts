import { describe, expect, it, vi } from "vite-plus/test";

import { waitForTimelineDisclosureExit } from "./TimelineDisclosurePanel";

function createMockDisclosureElement(options: {
  readonly reducedMotion?: boolean;
  readonly animations?: ReadonlyArray<{
    readonly playState: AnimationPlayState;
    readonly finished: Promise<unknown>;
  }>;
}) {
  const listeners = new Map<string, Set<EventListener>>();
  const getAnimations = vi.fn(() => options.animations ?? []);
  const element = {
    ownerDocument: {
      defaultView: {
        matchMedia: (query: string) => ({
          matches: options.reducedMotion === true && query === "(prefers-reduced-motion: reduce)",
        }),
      },
    },
    getAnimations,
    addEventListener: (type: string, listener: EventListener) => {
      const set = listeners.get(type) ?? new Set<EventListener>();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, listener: EventListener) => {
      listeners.get(type)?.delete(listener);
    },
    dispatchTransitionEnd: (propertyName: string, target?: unknown) => {
      for (const listener of listeners.get("transitionend") ?? []) {
        listener({
          target: target ?? element,
          propertyName,
        } as unknown as Event);
      }
    },
  } as unknown as HTMLElement & {
    dispatchTransitionEnd: (propertyName: string, target?: unknown) => void;
  };
  return { element, getAnimations };
}

describe("waitForTimelineDisclosureExit", () => {
  it("waits for active self transitions (subtree: false) before invoking onComplete", async () => {
    let resolveGrid!: () => void;
    const gridFinished = new Promise<void>((resolve) => {
      resolveGrid = resolve;
    });
    const { element, getAnimations } = createMockDisclosureElement({
      animations: [{ playState: "running", finished: gridFinished }],
    });
    const onComplete = vi.fn();

    waitForTimelineDisclosureExit(element, onComplete, 1_000);
    expect(getAnimations).toHaveBeenCalledWith({ subtree: false });
    expect(onComplete).not.toHaveBeenCalled();

    resolveGrid();
    await gridFinished;
    await Promise.resolve();
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("settles on self grid-template-rows transitionend while ignoring bubbled child transitions", () => {
    const never = new Promise<void>(() => {});
    const { element } = createMockDisclosureElement({
      animations: [{ playState: "running", finished: never }],
    });
    const onComplete = vi.fn();

    waitForTimelineDisclosureExit(element, onComplete, 1_000);
    element.dispatchTransitionEnd("grid-template-rows", {});
    expect(onComplete).not.toHaveBeenCalled();

    element.dispatchTransitionEnd("opacity", element);
    expect(onComplete).not.toHaveBeenCalled();

    element.dispatchTransitionEnd("grid-template-rows", element);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("cancels completion cleanly when reopened mid-transition", async () => {
    vi.useFakeTimers();
    try {
      let resolveTransition!: () => void;
      const finished = new Promise<void>((resolve) => {
        resolveTransition = resolve;
      });
      const { element } = createMockDisclosureElement({
        animations: [{ playState: "running", finished }],
      });
      const onComplete = vi.fn();

      const cancel = waitForTimelineDisclosureExit(element, onComplete, 50);
      cancel();
      resolveTransition();
      await finished;
      vi.advanceTimersByTime(100);
      await Promise.resolve();
      expect(onComplete).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("completes synchronously under prefers-reduced-motion: reduce or when getAnimations() returns empty", () => {
    const never = new Promise<void>(() => {});
    const reduced = createMockDisclosureElement({
      reducedMotion: true,
      animations: [{ playState: "running", finished: never }],
    });
    const onReducedComplete = vi.fn();
    waitForTimelineDisclosureExit(reduced.element, onReducedComplete, 1_000);
    expect(onReducedComplete).toHaveBeenCalledTimes(1);

    const empty = createMockDisclosureElement({ animations: [] });
    const onEmptyComplete = vi.fn();
    waitForTimelineDisclosureExit(empty.element, onEmptyComplete, 1_000);
    expect(onEmptyComplete).toHaveBeenCalledTimes(1);

    const finished = createMockDisclosureElement({
      animations: [{ playState: "finished", finished: Promise.resolve() }],
    });
    const onFinishedComplete = vi.fn();
    waitForTimelineDisclosureExit(finished.element, onFinishedComplete, 1_000);
    expect(onFinishedComplete).toHaveBeenCalledTimes(1);
  });

  it("settles via failsafe timeout if a transition never resolves", () => {
    vi.useFakeTimers();
    try {
      const never = new Promise<void>(() => {});
      const { element } = createMockDisclosureElement({
        animations: [{ playState: "running", finished: never }],
      });
      const onComplete = vi.fn();

      waitForTimelineDisclosureExit(element, onComplete, 120);
      expect(onComplete).not.toHaveBeenCalled();

      vi.advanceTimersByTime(120);
      expect(onComplete).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
