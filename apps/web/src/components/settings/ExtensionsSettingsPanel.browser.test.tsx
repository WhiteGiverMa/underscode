import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import {
  commitTimelineFloatingDockDrop,
  resetTimelineFloatingDockLayout,
  setFloatingPillSlot,
} from "~/components/chat/TimelineFloatingDock";
import { getClientSettings, updateClientSettings } from "~/hooks/useSettings";
import { act, render } from "../../../test/render";
import { ExtensionsSettingsPanel } from "./ExtensionsSettingsPanel";

function useCleanExtensionState(): Disposable {
  const reset = () => {
    window.localStorage.clear();
    resetTimelineFloatingDockLayout();
    updateClientSettings({
      timelineBottomCollapse: DEFAULT_CLIENT_SETTINGS.timelineBottomCollapse,
    });
  };
  reset();
  return { [Symbol.dispose]: reset };
}

describe("ExtensionsSettingsPanel", () => {
  it("renders Timeline Floating Dock as always-on with live slot summary and working Reset layout", async () => {
    using _state = useCleanExtensionState();
    await using screen = await render(<ExtensionsSettingsPanel />);
    const dockRow = screen.container.querySelector('[data-extension-id="timeline.floating-dock"]');
    expect(dockRow).not.toBeNull();
    expect(dockRow?.getAttribute("data-extension-lifecycle")).toBe("always-on");

    // No fake disabled toggle switch for always-on built-in extension.
    expect(dockRow?.querySelector('[role="switch"]')).toBeNull();
    expect(dockRow?.querySelector('input[type="checkbox"]')).toBeNull();

    // Badges and open extension point metadata.
    expect(dockRow?.textContent).toContain("Built-in");
    expect(dockRow?.textContent).toContain("Always on");
    expect(
      dockRow?.querySelector('[data-extension-provides="timeline.floating-dock.slot"]'),
    ).not.toBeNull();

    // Default 3-slot summary and disabled Reset layout button.
    const leftSlot = dockRow?.querySelector('[data-dock-summary-slot="left"]');
    const centerSlot = dockRow?.querySelector('[data-dock-summary-slot="center"]');
    const rightSlot = dockRow?.querySelector('[data-dock-summary-slot="right"]');
    expect(leftSlot?.textContent).toContain("background-work");
    expect(centerSlot?.textContent).toContain("bottom-collapse");
    expect(rightSlot?.textContent).toContain("scroll-to-end");

    const resetButton = page.getByRole("button", { name: "Reset layout" });
    await expect.element(resetButton).toBeDisabled();

    // Mutate dock layout and verify live summary updates and Reset layout enables.
    await act(() => {
      setFloatingPillSlot("bottom-collapse", "right");
      commitTimelineFloatingDockDrop({
        itemId: "background-work",
        dropTarget: {
          slot: "right",
          zone: "top",
          direction: "vertical",
          placement: "before",
          targetItemId: "scroll-to-end",
        },
        visibleSlotItemIds: ["bottom-collapse", "scroll-to-end"],
      });
    });

    await expect.element(resetButton).toBeEnabled();
    expect(
      dockRow
        ?.querySelector('[data-dock-summary-slot="right"]')
        ?.getAttribute("data-dock-summary-direction"),
    ).toBe("vertical");
    expect(dockRow?.querySelector('[data-dock-summary-slot="right"]')?.textContent).toContain(
      "background-work",
    );
    expect(dockRow?.querySelector('[data-dock-summary-slot="right"]')?.textContent).toContain(
      "scroll-to-end",
    );

    // Click Reset layout and verify persisted layout clears and UI returns to default.
    await userEvent.click(resetButton);
    await expect.element(resetButton).toBeDisabled();
    expect(dockRow?.querySelector('[data-dock-summary-slot="left"]')?.textContent).toContain(
      "background-work",
    );
    expect(dockRow?.querySelector('[data-dock-summary-slot="center"]')?.textContent).toContain(
      "bottom-collapse",
    );
    expect(dockRow?.querySelector('[data-dock-summary-slot="right"]')?.textContent).toContain(
      "scroll-to-end",
    );
    expect(
      dockRow
        ?.querySelector('[data-dock-summary-slot="right"]')
        ?.getAttribute("data-dock-summary-direction"),
    ).toBe("horizontal");
  });

  it("binds Bottom Boundary Collapse directly to settings.timelineBottomCollapse and supports reset", async () => {
    using _state = useCleanExtensionState();
    await using screen = await render(<ExtensionsSettingsPanel />);
    const collapseRow = screen.container.querySelector(
      '[data-extension-id="timeline.bottom-collapse"]',
    );
    expect(collapseRow).not.toBeNull();
    expect(collapseRow?.getAttribute("data-extension-lifecycle")).toBe("configurable");

    // No duplicate master toggle switch alongside the mode select.
    expect(collapseRow?.querySelector('[role="switch"]')).toBeNull();
    expect(
      collapseRow?.querySelector('[data-extension-provides="timeline.bottom-collapse.target"]'),
    ).not.toBeNull();
    expect(
      collapseRow?.querySelector('[data-extension-uses="timeline.floating-dock.slot"]'),
    ).not.toBeNull();

    const trigger = page.getByRole("combobox", { name: "Bottom Boundary Collapse" });
    await expect.element(trigger).toBeVisible();
    expect(getClientSettings().timelineBottomCollapse).toBe(
      DEFAULT_CLIENT_SETTINGS.timelineBottomCollapse,
    );

    // Switch to "Off"
    await userEvent.click(trigger);
    await userEvent.click(page.getByRole("option", { name: "Off" }));
    expect(getClientSettings().timelineBottomCollapse).toBe("off");
    expect(collapseRow?.querySelector('[data-extension-status="off"]')).not.toBeNull();

    // Switch to "Always"
    await userEvent.click(trigger);
    await userEvent.click(page.getByRole("option", { name: "Always" }));
    expect(getClientSettings().timelineBottomCollapse).toBe("always");
    expect(collapseRow?.querySelector('[data-extension-status="always"]')).not.toBeNull();

    // Reset button appears for non-default mode and restores default ("overflow").
    const resetButton = page.getByRole("button", {
      name: "Reset bottom boundary collapse to default",
    });
    await expect.element(resetButton).toBeVisible();
    await userEvent.click(resetButton);
    expect(getClientSettings().timelineBottomCollapse).toBe(
      DEFAULT_CLIENT_SETTINGS.timelineBottomCollapse,
    );
    expect(
      collapseRow?.querySelector(
        `[data-extension-status="${DEFAULT_CLIENT_SETTINGS.timelineBottomCollapse}"]`,
      ),
    ).not.toBeNull();
  });
});
