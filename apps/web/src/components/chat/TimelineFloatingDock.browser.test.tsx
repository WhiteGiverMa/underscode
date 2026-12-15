/* oxlint-disable t3code/no-frame-waits-in-browser-tests, t3code/no-real-time-wait-in-tests -- touch long-press and iOS 400ms contextmenu deduplication tests exercise real browser pointer timers */
import "~/index.css";
import { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { ComposerBackgroundWorkPill } from "./ComposerBackgroundWorkPill";
import {
  FLOATING_PILL_POSITION_STORAGE_KEYS,
  SCROLL_TO_END_BUTTON_STYLE_STORAGE_KEY,
  TIMELINE_FLOATING_DOCK_LAYOUT_STORAGE_KEY,
  useFloatingPillPlacement,
} from "./FloatingPillPlacement";
import { TimelineBottomCollapse } from "./TimelineBottomCollapse";
import { TimelineFloatingDock, type TimelineFloatingDockItem } from "./TimelineFloatingDock";
import { TOUCH_LONG_PRESS_MS, TOUCH_LONG_PRESS_SLOP_PX } from "./TimelineFloatingDock.logic";
import { ScrollToEndButton } from "./TimelineOverlays";

const environmentId = EnvironmentId.make("test-env");
const threadId = ThreadId.make("test-thread");
const now = DateTime.makeUnsafe("2026-12-10T00:00:00Z");

function resetDockStorage() {
  for (const key of Object.values(FLOATING_PILL_POSITION_STORAGE_KEYS)) {
    localStorage.removeItem(key);
  }
  localStorage.removeItem(SCROLL_TO_END_BUTTON_STYLE_STORAGE_KEY);
  localStorage.removeItem(TIMELINE_FLOATING_DOCK_LAYOUT_STORAGE_KEY);
}

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  const tolerance = 0.5;
  return !(
    a.right <= b.left + tolerance ||
    b.right <= a.left + tolerance ||
    a.bottom <= b.top + tolerance ||
    b.bottom <= a.top + tolerance
  );
}

function ThreePillDockHarness(props: {
  readonly onCollapse?: (id: string) => void;
  readonly onScrollToEnd?: () => void;
  readonly onStop?: () => void;
  readonly includeBackground?: boolean;
  readonly containerClassName?: string;
}) {
  const bgPlacement = useFloatingPillPlacement("background-work");
  const collapsePlacement = useFloatingPillPlacement("bottom-collapse");
  const scrollPlacement = useFloatingPillPlacement("scroll-to-end");

  const items: TimelineFloatingDockItem[] = [];
  if (props.includeBackground !== false) {
    items.push({
      id: "background-work",
      position: bgPlacement.position,
      dragLabel: "1 command",
      content: (
        <ComposerBackgroundWorkPill
          environmentId={environmentId}
          threadId={threadId}
          placement={bgPlacement}
          tasks={[
            {
              taskId: "shell-1",
              itemId: TurnItemId.make("shell-item-1"),
              kind: "command",
              description: "vp test",
            },
          ]}
          turnItems={[
            {
              id: TurnItemId.make("shell-item-1"),
              threadId,
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "running",
              title: null,
              startedAt: now,
              completedAt: null,
              updatedAt: now,
              type: "command_execution",
              input: "vp test",
            },
          ]}
          onOpenThread={() => {}}
          onStop={props.onStop ?? (() => {})}
          canStop
        />
      ),
    });
  }
  items.push({
    id: "bottom-collapse",
    position: collapsePlacement.position,
    dragLabel: "Collapse t3ux/patch",
    content: (
      <TimelineBottomCollapse
        target={{ id: "hop-1", label: "t3ux/patch", bodyDomId: "body-hop-1" }}
        onCollapse={props.onCollapse ?? (() => {})}
        placement={collapsePlacement}
        inDock
      />
    ),
  });
  items.push({
    id: "scroll-to-end",
    position: scrollPlacement.position,
    dragLabel: "Scroll to end",
    content: (
      <ScrollToEndButton
        summary={null}
        onScrollToEnd={props.onScrollToEnd ?? (() => {})}
        placement={scrollPlacement}
        inDock
      />
    ),
  });

  return (
    <div className={props.containerClassName ?? "relative h-64 w-[640px] bg-background"}>
      <div className="absolute inset-x-0 bottom-0 h-16">
        <TimelineFloatingDock items={items} />
      </div>
    </div>
  );
}

describe("TimelineFloatingDock", () => {
  it("renders all three pills without overlap across default slots and when sharing one slot, preserving left-click actions", async () => {
    resetDockStorage();
    onTestFinished(resetDockStorage);

    const onCollapse = vi.fn();
    const onScrollToEnd = vi.fn();
    await using screen = await render(
      <ThreePillDockHarness onCollapse={onCollapse} onScrollToEnd={onScrollToEnd} />,
    );

    const bgEl = screen.container.querySelector<HTMLElement>(
      '[data-dock-item-id="background-work"]',
    )!;
    const collapseEl = screen.container.querySelector<HTMLElement>(
      '[data-dock-item-id="bottom-collapse"]',
    )!;
    const scrollEl = screen.container.querySelector<HTMLElement>(
      '[data-dock-item-id="scroll-to-end"]',
    )!;

    expect(bgEl.dataset.dockItemSlot).toBe("left");
    expect(collapseEl.dataset.dockItemSlot).toBe("center");
    expect(scrollEl.dataset.dockItemSlot).toBe("right");

    const rects = [
      bgEl.getBoundingClientRect(),
      collapseEl.getBoundingClientRect(),
      scrollEl.getBoundingClientRect(),
    ];
    expect(rectsOverlap(rects[0]!, rects[1]!)).toBe(false);
    expect(rectsOverlap(rects[1]!, rects[2]!)).toBe(false);
    expect(rectsOverlap(rects[0]!, rects[2]!)).toBe(false);

    // Left-clicks still work normally.
    await screen.getByRole("button", { name: "Collapse t3ux/patch" }).click();
    expect(onCollapse).toHaveBeenCalledWith("hop-1");
    await screen.getByRole("button", { name: "Scroll to end" }).click();
    expect(onScrollToEnd).toHaveBeenCalledOnce();

    // Move all three into the center slot via storage and verify zero overlap.
    await act(async () => {
      localStorage.setItem(FLOATING_PILL_POSITION_STORAGE_KEYS.backgroundWork, "center");
      localStorage.setItem(FLOATING_PILL_POSITION_STORAGE_KEYS.bottomCollapse, "center");
      localStorage.setItem(FLOATING_PILL_POSITION_STORAGE_KEYS.scrollToEnd, "center");
      window.dispatchEvent(new Event("t3:floating-pill-position-change"));
    });

    const sharedRects = [
      screen.container
        .querySelector<HTMLElement>('[data-dock-item-id="background-work"]')!
        .getBoundingClientRect(),
      screen.container
        .querySelector<HTMLElement>('[data-dock-item-id="bottom-collapse"]')!
        .getBoundingClientRect(),
      screen.container
        .querySelector<HTMLElement>('[data-dock-item-id="scroll-to-end"]')!
        .getBoundingClientRect(),
    ];
    expect(rectsOverlap(sharedRects[0]!, sharedRects[1]!)).toBe(false);
    expect(rectsOverlap(sharedRects[1]!, sharedRects[2]!)).toBe(false);
    expect(rectsOverlap(sharedRects[0]!, sharedRects[2]!)).toBe(false);
  });

  it("opens the unified right-click menu on TimelineBottomCollapse when pointer movement stays below the drag threshold", async () => {
    resetDockStorage();
    onTestFinished(resetDockStorage);

    await using screen = await render(<ThreePillDockHarness />);
    const trigger = screen.container.querySelector<HTMLElement>(
      '[data-floating-pill-trigger="bottom-collapse"]',
    )!;
    const rect = trigger.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;

    await act(async () => {
      trigger.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 2,
          pointerId: 1,
          clientX: x,
          clientY: y,
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          button: 2,
          pointerId: 1,
          clientX: x + 2,
          clientY: y + 1,
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          button: 2,
          pointerId: 1,
          clientX: x + 2,
          clientY: y + 1,
        }),
      );
      trigger.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: x + 2,
          clientY: y + 1,
        }),
      );
    });

    await page.getByRole("menuitemradio", { name: "Left" }).click();
    expect(localStorage.getItem(FLOATING_PILL_POSITION_STORAGE_KEYS.bottomCollapse)).toBe("left");
  });

  it("cancels stale drop previews and consumes only the dragged pointer's menu over the transcript", async () => {
    resetDockStorage();
    onTestFinished(resetDockStorage);
    await using screen = await render(<ThreePillDockHarness includeBackground={false} />);
    const dock = screen.container.querySelector<HTMLElement>("[data-timeline-floating-dock]")!;
    const item = screen.container.querySelector<HTMLElement>(
      '[data-dock-item-id="scroll-to-end"]',
    )!;
    const bounds = dock.getBoundingClientRect();
    const target = screen.container;
    const pointer = (type: string, x: number, pointerId = 20) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 2,
        pointerId,
        clientX: x,
        clientY: bounds.top + bounds.height / 2,
      });
    for (const cancel of ["outside", "Escape", "lostpointercapture", "pointercancel"]) {
      await act(async () => {
        item.dispatchEvent(pointer("pointerdown", bounds.right - 20));
        target.dispatchEvent(pointer("pointermove", bounds.left + 20));
      });
      expect(dock.dataset.dockDropPreviewSlot).toBe("left");
      const releaseX = cancel === "outside" ? bounds.left - 100 : bounds.left + 20;
      await act(async () => {
        if (cancel === "Escape") {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
        } else if (cancel !== "outside") {
          item.dispatchEvent(pointer(cancel, releaseX));
        }
        target.dispatchEvent(pointer("pointerup", releaseX));
      });
      expect(dock.dataset.dockDragging).toBeUndefined();
      expect(localStorage.getItem(FLOATING_PILL_POSITION_STORAGE_KEYS.scrollToEnd)).toBeNull();
      expect(target.dispatchEvent(pointer("contextmenu", releaseX, 21))).toBe(true);
      expect(target.dispatchEvent(pointer("contextmenu", releaseX))).toBe(false);
      expect(target.dispatchEvent(pointer("contextmenu", releaseX))).toBe(true);
    }
  });

  it("supports right-drag cross-slot move, same-slot vertical/horizontal drop preview & persistence, and Esc cancellation", async () => {
    resetDockStorage();
    onTestFinished(resetDockStorage);
    await page.viewport(1024, 720);

    const screen1 = await render(<ThreePillDockHarness includeBackground={false} />);
    const dock = screen1.container.querySelector<HTMLElement>(
      '[data-timeline-floating-dock="true"]',
    )!;
    const scrollItem = screen1.container.querySelector<HTMLElement>(
      '[data-dock-item-id="scroll-to-end"]',
    )!;
    const scrollRect = scrollItem.getBoundingClientRect();
    const dockRect = dock.getBoundingClientRect();

    // 1. Right-drag scroll-to-end to the empty left slot -> shows preview, suppresses contextmenu, persists.
    const startX = scrollRect.left + scrollRect.width / 2;
    const startY = scrollRect.top + scrollRect.height / 2;
    const leftSlotX = dockRect.left + 40;
    const leftSlotY = dockRect.top + dockRect.height / 2;

    await act(async () => {
      scrollItem.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 2,
          pointerId: 10,
          clientX: startX,
          clientY: startY,
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          button: 2,
          pointerId: 10,
          clientX: leftSlotX,
          clientY: leftSlotY,
        }),
      );
    });

    expect(dock.dataset.dockDragging).toBe("true");
    expect(dock.dataset.dockDropPreviewSlot).toBe("left");
    expect(dock.dataset.dockDropPreviewZone).toBe("slot");
    expect(screen1.container.querySelector('[data-dock-drag-ghost="true"]')).not.toBeNull();

    let contextMenuDefaultPrevented = false;
    await act(async () => {
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          button: 2,
          pointerId: 10,
          clientX: leftSlotX,
          clientY: leftSlotY,
        }),
      );
      const cmEvent = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: leftSlotX,
        clientY: leftSlotY,
      });
      screen1.container.dispatchEvent(cmEvent);
      contextMenuDefaultPrevented = cmEvent.defaultPrevented;
    });

    expect(contextMenuDefaultPrevented).toBe(true);
    expect(localStorage.getItem(FLOATING_PILL_POSITION_STORAGE_KEYS.scrollToEnd)).toBe("left");
    expect(
      screen1.container.querySelector<HTMLElement>('[data-dock-item-id="scroll-to-end"]')?.dataset
        .dockItemSlot,
    ).toBe("left");

    // 2. Right-drag scroll-to-end onto the TOP edge of bottom-collapse (center slot) -> vertical stack!
    const movedScroll = screen1.container.querySelector<HTMLElement>(
      '[data-dock-item-id="scroll-to-end"]',
    )!;
    const collapseItem = screen1.container.querySelector<HTMLElement>(
      '[data-dock-item-id="bottom-collapse"]',
    )!;
    const movedScrollRect = movedScroll.getBoundingClientRect();
    const collapseRect = collapseItem.getBoundingClientRect();
    const topTargetX = collapseRect.left + collapseRect.width / 2;
    const topTargetY = collapseRect.top + 1;

    await act(async () => {
      movedScroll.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 2,
          pointerId: 11,
          clientX: movedScrollRect.left + movedScrollRect.width / 2,
          clientY: movedScrollRect.top + movedScrollRect.height / 2,
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          button: 2,
          pointerId: 11,
          clientX: topTargetX,
          clientY: topTargetY,
        }),
      );
    });

    expect(dock.dataset.dockDropPreviewSlot).toBe("center");
    expect(dock.dataset.dockDropPreviewDirection).toBe("vertical");
    expect(dock.dataset.dockDropPreviewZone).toBe("top");
    expect(
      screen1.container.querySelector('[data-dock-drop-preview-indicator="top"]'),
    ).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          button: 2,
          pointerId: 11,
          clientX: topTargetX,
          clientY: topTargetY,
        }),
      );
    });

    const centerGroup = screen1.container.querySelector<HTMLElement>(
      '[data-floating-pill-group="center"]',
    )!;
    expect(centerGroup.dataset.floatingPillGroupDirection).toBe("vertical");
    const stackedScrollRect = screen1.container
      .querySelector<HTMLElement>('[data-dock-item-id="scroll-to-end"]')!
      .getBoundingClientRect();
    const stackedCollapseRect = screen1.container
      .querySelector<HTMLElement>('[data-dock-item-id="bottom-collapse"]')!
      .getBoundingClientRect();
    expect(stackedScrollRect.bottom).toBeLessThanOrEqual(stackedCollapseRect.top + 0.5);
    expect(rectsOverlap(stackedScrollRect, stackedCollapseRect)).toBe(false);

    // 3. Remount and confirm vertical layout persisted from localStorage.
    await screen1[Symbol.asyncDispose]();
    await using screen2 = await render(<ThreePillDockHarness includeBackground={false} />);
    expect(
      screen2.container.querySelector<HTMLElement>('[data-floating-pill-group="center"]')?.dataset
        .floatingPillGroupDirection,
    ).toBe("vertical");

    // 4. Right-drag scroll-to-end onto the RIGHT edge of bottom-collapse -> switches to horizontal side-by-side!
    const scrollItem2 = screen2.container.querySelector<HTMLElement>(
      '[data-dock-item-id="scroll-to-end"]',
    )!;
    const collapseItem2 = screen2.container.querySelector<HTMLElement>(
      '[data-dock-item-id="bottom-collapse"]',
    )!;
    const s2Rect = scrollItem2.getBoundingClientRect();
    const c2Rect = collapseItem2.getBoundingClientRect();
    const rightEdgeX = c2Rect.right - 2;
    const rightEdgeY = c2Rect.top + c2Rect.height / 2;

    await act(async () => {
      scrollItem2.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 2,
          pointerId: 12,
          clientX: s2Rect.left + s2Rect.width / 2,
          clientY: s2Rect.top + s2Rect.height / 2,
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          button: 2,
          pointerId: 12,
          clientX: rightEdgeX,
          clientY: rightEdgeY,
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          button: 2,
          pointerId: 12,
          clientX: rightEdgeX,
          clientY: rightEdgeY,
        }),
      );
    });

    expect(
      screen2.container.querySelector<HTMLElement>('[data-floating-pill-group="center"]')?.dataset
        .floatingPillGroupDirection,
    ).toBe("horizontal");
    const sideScrollRect = screen2.container
      .querySelector<HTMLElement>('[data-dock-item-id="scroll-to-end"]')!
      .getBoundingClientRect();
    const sideCollapseRect = screen2.container
      .querySelector<HTMLElement>('[data-dock-item-id="bottom-collapse"]')!
      .getBoundingClientRect();
    expect(sideCollapseRect.right).toBeLessThanOrEqual(sideScrollRect.left + 0.5);
    expect(rectsOverlap(sideCollapseRect, sideScrollRect)).toBe(false);

    // 5. Right-drag and cancel with Escape -> no layout mutation.
    const dock2 = screen2.container.querySelector<HTMLElement>(
      '[data-timeline-floating-dock="true"]',
    )!;
    const dock2Rect = dock2.getBoundingClientRect();
    await act(async () => {
      scrollItem2.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 2,
          pointerId: 13,
          clientX: sideScrollRect.left + sideScrollRect.width / 2,
          clientY: sideScrollRect.top + sideScrollRect.height / 2,
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          button: 2,
          pointerId: 13,
          clientX: dock2Rect.right - 20,
          clientY: dock2Rect.top + dock2Rect.height / 2,
        }),
      );
      window.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Escape" }),
      );
    });

    expect(dock2.dataset.dockDragging).toBeUndefined();
    expect(localStorage.getItem(FLOATING_PILL_POSITION_STORAGE_KEYS.scrollToEnd)).toBe("center");
  });

  it("opens the menu after a 450ms touch long-press without triggering dock drag or synthetic child button click", async () => {
    resetDockStorage();
    onTestFinished(resetDockStorage);

    const onCollapse = vi.fn();
    await using screen = await render(<ThreePillDockHarness onCollapse={onCollapse} />);
    const dock = screen.container.querySelector<HTMLElement>("[data-timeline-floating-dock]")!;
    const trigger = screen.container.querySelector<HTMLElement>(
      '[data-floating-pill-trigger="bottom-collapse"]',
    )!;
    const rect = trigger.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;

    let pointerDownDefaultPrevented = false;
    await act(async () => {
      const down = new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerId: 31,
        pointerType: "touch",
        clientX: x,
        clientY: y,
      });
      trigger.dispatchEvent(down);
      pointerDownDefaultPrevented = down.defaultPrevented;
    });

    expect(pointerDownDefaultPrevented).toBe(false);
    expect(dock.dataset.dockDragging).toBeUndefined();

    // Wait past TOUCH_LONG_PRESS_MS so the iOS Safari fallback timer fires.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, TOUCH_LONG_PRESS_MS + 60));
    });

    await expect.element(page.getByRole("menuitemradio", { name: "Left" })).toBeVisible();
    expect(dock.dataset.dockDragging).toBeUndefined();

    // Synthetic click fired on finger-up must be swallowed so onCollapse is NOT invoked.
    await act(async () => {
      trigger.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          button: 0,
          pointerId: 31,
          pointerType: "touch",
          clientX: x,
          clientY: y,
        }),
      );
      trigger.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
        }),
      );
    });
    expect(onCollapse).not.toHaveBeenCalled();

    // Selecting a menu item right away still works normally.
    await page.getByRole("menuitemradio", { name: "Left" }).click();
    expect(localStorage.getItem(FLOATING_PILL_POSITION_STORAGE_KEYS.bottomCollapse)).toBe("left");
  });

  it("cancels touch long-press when finger moves past the 10px slop threshold so scrolling and gestures stay unobstructed", async () => {
    resetDockStorage();
    onTestFinished(resetDockStorage);

    await using screen = await render(<ThreePillDockHarness />);
    const dock = screen.container.querySelector<HTMLElement>("[data-timeline-floating-dock]")!;
    const trigger = screen.container.querySelector<HTMLElement>(
      '[data-floating-pill-trigger="bottom-collapse"]',
    )!;
    const rect = trigger.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;

    await act(async () => {
      trigger.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          pointerId: 32,
          pointerType: "touch",
          clientX: x,
          clientY: y,
        }),
      );
      window.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          cancelable: true,
          button: 0,
          pointerId: 32,
          pointerType: "touch",
          clientX: x,
          clientY: y - (TOUCH_LONG_PRESS_SLOP_PX + 2),
        }),
      );
    });

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, TOUCH_LONG_PRESS_MS + 60));
    });

    expect(dock.dataset.dockDragging).toBeUndefined();
    expect(document.querySelector('[data-slot="menu-popup"]')).toBeNull();
  });

  it("deduplicates native Android contextmenu and 450ms long-press in both arrival orders without double-opening", async () => {
    resetDockStorage();
    onTestFinished(resetDockStorage);

    await using screen = await render(<ThreePillDockHarness />);
    const trigger = screen.container.querySelector<HTMLElement>(
      '[data-floating-pill-trigger="bottom-collapse"]',
    )!;
    const rect = trigger.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;

    // Path A: Android Chrome native contextmenu arrives before 450ms -> clears fallback timer, opens once.
    await act(async () => {
      trigger.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          pointerId: 33,
          pointerType: "touch",
          clientX: x,
          clientY: y,
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 120));
      trigger.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
        }),
      );
    });

    await expect.element(page.getByRole("menuitemradio", { name: "Left" })).toBeVisible();
    // Dismiss the menu before 450ms elapses; if the timer were NOT cleared, it would re-open!
    await page.getByRole("menuitemradio", { name: "Center" }).click();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, TOUCH_LONG_PRESS_MS + 60));
    });
    expect(document.querySelector('[data-slot="menu-popup"]')).toBeNull();

    // Path B: 450ms long-press fires first, then a late native contextmenu arrives within 400ms -> swallowed.
    await act(async () => {
      trigger.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          pointerId: 34,
          pointerType: "touch",
          clientX: x,
          clientY: y,
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, TOUCH_LONG_PRESS_MS + 60));
    });
    await expect.element(page.getByRole("menuitemradio", { name: "Left" })).toBeVisible();

    let lateContextMenuPrevented = false;
    await act(async () => {
      const lateCm = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
      });
      trigger.dispatchEvent(lateCm);
      lateContextMenuPrevented = lateCm.defaultPrevented;
    });
    expect(lateContextMenuPrevented).toBe(true);
    expect(document.querySelectorAll('[data-slot="menu-popup"]').length).toBe(1);
  });

  it("exposes same-slot direction and reorder controls in the menu when 2+ pills share a slot and persists changes", async () => {
    resetDockStorage();
    onTestFinished(resetDockStorage);

    // Put bottom-collapse and scroll-to-end into the center slot.
    localStorage.setItem(FLOATING_PILL_POSITION_STORAGE_KEYS.bottomCollapse, "center");
    localStorage.setItem(FLOATING_PILL_POSITION_STORAGE_KEYS.scrollToEnd, "center");

    const screen1 = await render(<ThreePillDockHarness includeBackground={false} />);
    const scrollTrigger = screen1.container.querySelector<HTMLElement>(
      '[data-floating-pill-trigger="scroll-to-end"]',
    )!;
    const rect = scrollTrigger.getBoundingClientRect();

    // Open menu on scroll-to-end (second item in center slot).
    await act(async () => {
      scrollTrigger.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
        }),
      );
    });

    await expect.element(page.getByRole("menuitemradio", { name: "Horizontal" })).toBeVisible();
    await expect.element(page.getByRole("menuitemradio", { name: "Vertical" })).toBeVisible();
    const moveEarlier = page.getByRole("menuitem", { name: "Move earlier" });
    const moveLater = page.getByRole("menuitem", { name: "Move later" });
    await expect.element(moveEarlier).toBeVisible();
    await expect.element(moveLater).toHaveAttribute("aria-disabled", "true");

    // Switch center slot direction to Vertical.
    await page.getByRole("menuitemradio", { name: "Vertical" }).click();
    expect(
      screen1.container.querySelector<HTMLElement>('[data-floating-pill-group="center"]')?.dataset
        .floatingPillGroupDirection,
    ).toBe("vertical");

    // Re-open menu on scroll-to-end and move it earlier (before bottom-collapse).
    await act(async () => {
      scrollTrigger.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
        }),
      );
    });
    await page.getByRole("menuitem", { name: "Move earlier" }).click();

    const orderedIds = Array.from(
      screen1.container.querySelectorAll<HTMLElement>('[data-dock-item-slot="center"]'),
    ).map((node) => node.dataset.dockItemId);
    expect(orderedIds).toEqual(["scroll-to-end", "bottom-collapse"]);

    // Remount and confirm both direction and order persisted.
    await screen1[Symbol.asyncDispose]();
    await using screen2 = await render(<ThreePillDockHarness includeBackground={false} />);
    expect(
      screen2.container.querySelector<HTMLElement>('[data-floating-pill-group="center"]')?.dataset
        .floatingPillGroupDirection,
    ).toBe("vertical");
    const persistedIds = Array.from(
      screen2.container.querySelectorAll<HTMLElement>('[data-dock-item-slot="center"]'),
    ).map((node) => node.dataset.dockItemId);
    expect(persistedIds).toEqual(["scroll-to-end", "bottom-collapse"]);
  });

  it("stacks multi-pill slots vertically on narrow (<640px) viewports to prevent squishing", async () => {
    resetDockStorage();
    onTestFinished(async () => {
      resetDockStorage();
      await page.viewport(1280, 720);
    });

    await page.viewport(390, 844);
    localStorage.setItem(FLOATING_PILL_POSITION_STORAGE_KEYS.bottomCollapse, "center");
    localStorage.setItem(FLOATING_PILL_POSITION_STORAGE_KEYS.scrollToEnd, "center");

    await using screen = await render(
      <ThreePillDockHarness
        includeBackground={false}
        containerClassName="relative h-64 w-full bg-background"
      />,
    );

    const centerGroup = screen.container.querySelector<HTMLElement>(
      '[data-floating-pill-group="center"]',
    )!;
    // Stored preference is still horizontal, but computed layout degrades to column below 640px.
    expect(centerGroup.dataset.floatingPillGroupDirection).toBe("horizontal");
    expect(getComputedStyle(centerGroup).flexDirection).toBe("column");

    const collapseRect = screen.container
      .querySelector<HTMLElement>('[data-dock-item-id="bottom-collapse"]')!
      .getBoundingClientRect();
    const scrollRect = screen.container
      .querySelector<HTMLElement>('[data-dock-item-id="scroll-to-end"]')!
      .getBoundingClientRect();
    expect(collapseRect.bottom).toBeLessThanOrEqual(scrollRect.top + 0.5);
    expect(rectsOverlap(collapseRect, scrollRect)).toBe(false);

    // At >= 640px viewport width, the same horizontal preference renders side-by-side again.
    await page.viewport(768, 844);
    expect(getComputedStyle(centerGroup).flexDirection).toBe("row");
  });
});
