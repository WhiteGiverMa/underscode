import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT,
  TOUCH_LONG_PRESS_MS,
  TOUCH_LONG_PRESS_SLOP_PX,
  TOUCH_MENU_DEDUP_WINDOW_MS,
  applyDockDrop,
  applyDockSlotChange,
  isTouchOrPenPointer,
  orderDockSlotItems,
  parseDockLayout,
  reorderDockSlotItem,
  resolveDockDropTarget,
  resolveDockItemSlot,
  serializeDockLayout,
  setDockSlotDirection,
  type DockRect,
} from "./TimelineFloatingDock.logic";

function rect(left: number, top: number, width: number, height: number): DockRect {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
  };
}

describe("TimelineFloatingDock.logic", () => {
  it("resolves built-in defaults, legacy slot overrides, and arbitrary plugin items", () => {
    expect(
      resolveDockItemSlot({
        itemId: "background-work",
        layout: DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT,
      }),
    ).toBe("left");
    expect(
      resolveDockItemSlot({
        itemId: "bottom-collapse",
        layout: DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT,
      }),
    ).toBe("center");
    expect(
      resolveDockItemSlot({
        itemId: "scroll-to-end",
        layout: DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT,
      }),
    ).toBe("right");

    // Legacy localStorage override for built-in pill takes effect seamlessly.
    expect(
      resolveDockItemSlot({
        itemId: "scroll-to-end",
        layout: DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT,
        builtInSlots: { "scroll-to-end": "left" },
      }),
    ).toBe("left");

    // Future 4th/plugin item resolves from itemSlots or defaultPosition.
    const withPlugin = applyDockSlotChange(
      DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT,
      "plugin:metrics-pill",
      "center",
    );
    expect(
      resolveDockItemSlot({
        itemId: "plugin:metrics-pill",
        defaultPosition: "right",
        layout: withPlugin,
      }),
    ).toBe("center");
  });

  it("round-trips serialized layout and falls back safely on malformed JSON", () => {
    const updated = applyDockDrop(DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT, {
      itemId: "scroll-to-end",
      dropTarget: {
        slot: "center",
        zone: "top",
        direction: "vertical",
        placement: "before",
        targetItemId: "bottom-collapse",
      },
      visibleSlotItemIds: ["bottom-collapse"],
    });
    const parsed = parseDockLayout(serializeDockLayout(updated));
    expect(parsed.slots.center).toEqual({
      direction: "vertical",
      order: ["scroll-to-end", "bottom-collapse"],
    });
    expect(parseDockLayout("not-json")).toEqual(DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT);
    expect(parseDockLayout(null)).toEqual(DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT);
  });

  it("resolves empty slot hits (including collapsed auto center) and 4-way occupied slot hits", () => {
    const dockRect = rect(0, 200, 600, 40);
    const slotRects = {
      left: rect(0, 200, 200, 40),
      center: rect(200, 200, 200, 40),
      right: rect(400, 200, 200, 40),
    };
    const centerPill = {
      id: "bottom-collapse",
      slot: "center" as const,
      rect: rect(240, 206, 120, 28),
    };

    expect(
      resolveDockDropTarget({
        pointerX: -100,
        pointerY: 220,
        dockRect,
        slotRects,
        targetItems: [centerPill],
        draggedItemId: "background-work",
      }),
    ).toBeNull();

    // Empty right slot hit
    expect(
      resolveDockDropTarget({
        pointerX: 500,
        pointerY: 220,
        dockRect,
        slotRects,
        targetItems: [centerPill],
        draggedItemId: "background-work",
      }),
    ).toEqual({
      slot: "right",
      zone: "slot",
      direction: "horizontal",
      placement: "after",
      targetItemId: null,
    });

    // Occupied center slot: top -> vertical before
    expect(
      resolveDockDropTarget({
        pointerX: 300,
        pointerY: 204,
        dockRect,
        slotRects,
        targetItems: [centerPill],
        draggedItemId: "scroll-to-end",
      }),
    ).toEqual({
      slot: "center",
      zone: "top",
      direction: "vertical",
      placement: "before",
      targetItemId: "bottom-collapse",
    });

    // Occupied center slot: bottom -> vertical after
    expect(
      resolveDockDropTarget({
        pointerX: 300,
        pointerY: 236,
        dockRect,
        slotRects,
        targetItems: [centerPill],
        draggedItemId: "scroll-to-end",
      }),
    ).toEqual({
      slot: "center",
      zone: "bottom",
      direction: "vertical",
      placement: "after",
      targetItemId: "bottom-collapse",
    });

    // Occupied center slot: left -> horizontal before
    expect(
      resolveDockDropTarget({
        pointerX: 244,
        pointerY: 220,
        dockRect,
        slotRects,
        targetItems: [centerPill],
        draggedItemId: "scroll-to-end",
      }),
    ).toEqual({
      slot: "center",
      zone: "left",
      direction: "horizontal",
      placement: "before",
      targetItemId: "bottom-collapse",
    });

    // Occupied center slot: right -> horizontal after
    expect(
      resolveDockDropTarget({
        pointerX: 356,
        pointerY: 220,
        dockRect,
        slotRects,
        targetItems: [centerPill],
        draggedItemId: "scroll-to-end",
      }),
    ).toEqual({
      slot: "center",
      zone: "right",
      direction: "horizontal",
      placement: "after",
      targetItemId: "bottom-collapse",
    });

    // Far above dock returns null
    expect(
      resolveDockDropTarget({
        pointerX: 300,
        pointerY: 20,
        dockRect,
        slotRects,
        targetItems: [centerPill],
        draggedItemId: "scroll-to-end",
      }),
    ).toBeNull();

    // Collapsed auto center slot before first drag re-render still resolves center cleanly
    expect(
      resolveDockDropTarget({
        pointerX: 300,
        pointerY: 220,
        dockRect,
        slotRects: {
          left: rect(0, 200, 300, 40),
          center: rect(300, 200, 0, 40),
          right: rect(300, 200, 300, 40),
        },
        targetItems: [],
        draggedItemId: "scroll-to-end",
      })?.slot,
    ).toBe("center");
  });

  it("orders items by stored order while appending newly introduced plugin items", () => {
    const ordered = orderDockSlotItems(
      [{ id: "plugin-a" }, { id: "bottom-collapse" }, { id: "scroll-to-end" }],
      { direction: "horizontal", order: ["scroll-to-end", "bottom-collapse"] },
    );
    expect(ordered.map((item) => item.id)).toEqual([
      "scroll-to-end",
      "bottom-collapse",
      "plugin-a",
    ]);
  });

  it("updates slot direction via setDockSlotDirection and returns same reference on no-op", () => {
    const vertical = setDockSlotDirection(
      DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT,
      "center",
      "vertical",
    );
    expect(vertical.slots.center).toEqual({
      direction: "vertical",
      order: ["bottom-collapse"],
    });
    expect(vertical.slots.left).toEqual(DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT.slots.left);
    expect(setDockSlotDirection(vertical, "center", "vertical")).toBe(vertical);
    expect(setDockSlotDirection(vertical, "center", "horizontal").slots.center.direction).toBe(
      "horizontal",
    );
  });

  it("reorders visible items within a slot while respecting boundaries and preserving hidden items", () => {
    const base = {
      slots: {
        left: { direction: "horizontal" as const, order: ["background-work"] },
        center: {
          direction: "horizontal" as const,
          order: ["background-work", "hidden-pill", "bottom-collapse"],
        },
        right: { direction: "horizontal" as const, order: ["scroll-to-end"] },
      },
      itemSlots: { "hidden-pill": "center" as const },
    };

    // Move second visible item earlier -> swaps around hidden item cleanly.
    const movedEarlier = reorderDockSlotItem(base, {
      slot: "center",
      itemId: "bottom-collapse",
      delta: -1,
      visibleSlotItemIds: ["background-work", "bottom-collapse"],
    });
    expect(movedEarlier.slots.center.order).toEqual([
      "bottom-collapse",
      "hidden-pill",
      "background-work",
    ]);

    // Move first visible item later -> restores order.
    const movedLater = reorderDockSlotItem(movedEarlier, {
      slot: "center",
      itemId: "bottom-collapse",
      delta: 1,
      visibleSlotItemIds: ["bottom-collapse", "background-work"],
    });
    expect(movedLater.slots.center.order).toEqual([
      "background-work",
      "hidden-pill",
      "bottom-collapse",
    ]);

    // Seeds newly visible item not yet listed in stored order.
    const seeded = reorderDockSlotItem(DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT, {
      slot: "center",
      itemId: "scroll-to-end",
      delta: -1,
      visibleSlotItemIds: ["bottom-collapse", "scroll-to-end"],
    });
    expect(seeded.slots.center.order).toEqual(["scroll-to-end", "bottom-collapse"]);

    // Boundary & invalid cases are safe no-ops.
    expect(
      reorderDockSlotItem(seeded, {
        slot: "center",
        itemId: "scroll-to-end",
        delta: -1,
        visibleSlotItemIds: ["scroll-to-end", "bottom-collapse"],
      }),
    ).toBe(seeded);
    expect(
      reorderDockSlotItem(seeded, {
        slot: "center",
        itemId: "bottom-collapse",
        delta: 1,
        visibleSlotItemIds: ["scroll-to-end", "bottom-collapse"],
      }),
    ).toBe(seeded);
    expect(
      reorderDockSlotItem(seeded, {
        slot: "center",
        itemId: "scroll-to-end",
        delta: 1,
        visibleSlotItemIds: ["scroll-to-end"],
      }),
    ).toBe(seeded);
    expect(
      reorderDockSlotItem(seeded, {
        slot: "center",
        itemId: "missing-pill",
        delta: -1,
        visibleSlotItemIds: ["scroll-to-end", "bottom-collapse"],
      }),
    ).toBe(seeded);
  });

  it("classifies touch/pen pointers and exports touch long-press constants", () => {
    expect(TOUCH_LONG_PRESS_MS).toBe(450);
    expect(TOUCH_LONG_PRESS_SLOP_PX).toBe(10);
    expect(TOUCH_MENU_DEDUP_WINDOW_MS).toBe(400);
    expect(isTouchOrPenPointer("touch")).toBe(true);
    expect(isTouchOrPenPointer("pen")).toBe(true);
    expect(isTouchOrPenPointer("mouse")).toBe(false);
    expect(isTouchOrPenPointer("")).toBe(false);
  });
});
