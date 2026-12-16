import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  commitTimelineFloatingDockDrop,
  isTimelineFloatingDockDefaultLayout,
  resetTimelineFloatingDockLayout,
  setFloatingPillSlot,
} from "~/components/chat/TimelineFloatingDock";
import {
  BUILT_IN_FLOATING_PILL_CONFIG,
  DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT,
  TIMELINE_FLOATING_DOCK_LAYOUT_STORAGE_KEY,
} from "~/components/chat/TimelineFloatingDock.logic";
import { BUILT_IN_EXTENSION_DEFINITIONS } from "./builtins";
import {
  BUILT_IN_EXTENSIONS,
  BUILT_IN_EXTENSION_IDS,
  getExtensionById,
  isBuiltInExtensionId,
  isRegistrableExtensionId,
  listExtensions,
} from "./registry";
import { canUninstallExtension, extensionSearchAnchorId } from "./types";

function installMockWindowStorage() {
  const store = new Map<string, string>();
  const dispatched: Array<string> = [];
  const mockWindow = {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    },
    dispatchEvent: (event: Event) => {
      dispatched.push(event.type);
      return true;
    },
  };
  vi.stubGlobal("window", mockWindow);
  return { store, dispatched };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("extensions registry", () => {
  it("host-stamps built-in extensions and registers the built-in modules", () => {
    expect(BUILT_IN_EXTENSIONS.map((extension) => extension.id)).toEqual([
      "timeline.floating-dock",
      "timeline.bottom-collapse",
      "underscode.ptc",
    ]);

    for (const definition of BUILT_IN_EXTENSION_DEFINITIONS) {
      expect("builtin" in definition).toBe(false);
      expect("tier" in definition).toBe(false);
    }

    for (const extension of BUILT_IN_EXTENSIONS) {
      expect(extension.tier).toBe("builtin");
      expect(extension.builtin).toBe(true);
      expect(canUninstallExtension(extension)).toBe(false);
      expect(isBuiltInExtensionId(extension.id)).toBe(true);
      expect(getExtensionById(extension.id)).toBe(extension);
    }

    expect(listExtensions()).toEqual(BUILT_IN_EXTENSIONS);
    expect(listExtensions({ tier: "builtin" })).toEqual(BUILT_IN_EXTENSIONS);
    expect(listExtensions({ tier: "declarative" })).toEqual([]);
    expect(listExtensions({ tier: "external" })).toEqual([]);
  });

  it("declares expected lifecycles and extension point metadata", () => {
    const dock = getExtensionById("timeline.floating-dock");
    const collapse = getExtensionById("timeline.bottom-collapse");
    const ptc = getExtensionById("underscode.ptc");

    expect(dock).toMatchObject({
      id: "timeline.floating-dock",
      lifecycle: "always-on",
      scope: "device",
      provides: ["timeline.floating-dock.slot"],
    });
    expect(dock?.uses).toBeUndefined();

    expect(collapse).toMatchObject({
      id: "timeline.bottom-collapse",
      lifecycle: "configurable",
      scope: "device",
      provides: ["timeline.bottom-collapse.target"],
      uses: ["timeline.floating-dock.slot"],
    });

    expect(ptc).toMatchObject({
      id: "underscode.ptc",
      lifecycle: "configurable",
      scope: "environment",
    });

    expect(extensionSearchAnchorId("timeline.floating-dock")).toBe(
      "extension-timeline-floating-dock",
    );
    expect(extensionSearchAnchorId("timeline.bottom-collapse")).toBe(
      "extension-timeline-bottom-collapse",
    );
    expect(extensionSearchAnchorId("underscode.ptc")).toBe("extension-underscode-ptc");
  });

  it("guards reserved namespaces, built-in IDs, dotted sub-IDs, and invalid formats", () => {
    const rejectedIds = [
      "",
      "   ",
      "Timeline.Custom",
      "bad id",
      "bad_id",
      "underscode",
      "underscode.wallpaper",
      "t3code",
      "t3code.theme",
      "builtin",
      "builtin.dock",
      "timeline.floating-dock",
      "timeline.floating-dock.extra",
      "timeline.bottom-collapse",
      "timeline.bottom-collapse.v2",
    ];
    for (const id of rejectedIds) {
      expect(isRegistrableExtensionId(id), id).toBe(false);
    }

    const allowedIds = [
      "community.wallpaper",
      "acme.timeline-helper",
      "timeline.minimap",
      "appearance.wallpaper",
    ];
    for (const id of allowedIds) {
      expect(BUILT_IN_EXTENSION_IDS.has(id), id).toBe(false);
      expect(isRegistrableExtensionId(id), id).toBe(true);
    }
    expect(canUninstallExtension({ builtin: false })).toBe(true);
  });
});

describe("TimelineFloatingDock layout helpers", () => {
  it("detects default vs customized layout snapshots", () => {
    const defaultSnapshot = {
      builtInSlots: {
        "background-work": BUILT_IN_FLOATING_PILL_CONFIG["background-work"].defaultPosition,
        "bottom-collapse": BUILT_IN_FLOATING_PILL_CONFIG["bottom-collapse"].defaultPosition,
        "scroll-to-end": BUILT_IN_FLOATING_PILL_CONFIG["scroll-to-end"].defaultPosition,
      },
      layout: DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT,
    };
    expect(isTimelineFloatingDockDefaultLayout(defaultSnapshot)).toBe(true);

    expect(
      isTimelineFloatingDockDefaultLayout({
        ...defaultSnapshot,
        builtInSlots: { ...defaultSnapshot.builtInSlots, "scroll-to-end": "left" },
      }),
    ).toBe(false);

    expect(
      isTimelineFloatingDockDefaultLayout({
        ...defaultSnapshot,
        layout: {
          ...DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT,
          slots: {
            ...DEFAULT_TIMELINE_FLOATING_DOCK_LAYOUT.slots,
            left: { direction: "vertical", order: ["background-work"] },
          },
        },
      }),
    ).toBe(false);
  });

  it("clears all persisted dock storage keys and dispatches a dock change event on reset", () => {
    const { store, dispatched } = installMockWindowStorage();

    setFloatingPillSlot("scroll-to-end", "left");
    commitTimelineFloatingDockDrop({
      itemId: "background-work",
      dropTarget: {
        slot: "right",
        zone: "top",
        direction: "vertical",
        placement: "before",
        targetItemId: "scroll-to-end",
      },
      visibleSlotItemIds: ["scroll-to-end"],
    });

    expect(store.get(BUILT_IN_FLOATING_PILL_CONFIG["scroll-to-end"].storageKey)).toBe("left");
    expect(store.has(TIMELINE_FLOATING_DOCK_LAYOUT_STORAGE_KEY)).toBe(true);

    dispatched.length = 0;
    resetTimelineFloatingDockLayout();

    expect(store.size).toBe(0);
    expect(dispatched).toEqual(["t3:floating-pill-position-change"]);
  });
});
