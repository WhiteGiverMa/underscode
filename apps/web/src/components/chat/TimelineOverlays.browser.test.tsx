import "~/index.css";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import {
  FLOATING_PILL_POSITION_STORAGE_KEYS,
  SCROLL_TO_END_BUTTON_STYLE_STORAGE_KEY,
} from "./FloatingPillPlacement";
import { ScrollToEndButton } from "./TimelineOverlays";

function resetScrollToEndPreferences() {
  localStorage.removeItem(FLOATING_PILL_POSITION_STORAGE_KEYS.scrollToEnd);
  localStorage.removeItem(SCROLL_TO_END_BUTTON_STYLE_STORAGE_KEY);
}

it("handles scroll-to-end clicks and persists placement and button style choices", async () => {
  resetScrollToEndPreferences();
  onTestFinished(resetScrollToEndPreferences);
  const onScrollToEnd = vi.fn();
  await using screen = await render(
    <div className="relative h-64 w-[360px]">
      <ScrollToEndButton bottom={64} summary={null} onScrollToEnd={onScrollToEnd} />
    </div>,
  );

  const element = screen.container.querySelector<HTMLElement>(
    '[data-floating-pill-trigger="scroll-to-end"]',
  )!;
  expect(element.dataset.floatingPillPosition).toBe("right");
  expect(element.dataset.scrollToEndStyle).toBe("compact");

  await screen.getByRole("button", { name: "Scroll to end" }).click();
  expect(onScrollToEnd).toHaveBeenCalledOnce();

  await act(async () => {
    element.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 16, clientY: 16 }),
    );
  });
  await page.getByRole("menuitemradio", { name: "Left" }).click();
  expect(localStorage.getItem(FLOATING_PILL_POSITION_STORAGE_KEYS.scrollToEnd)).toBe("left");

  await act(async () => {
    element.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 16, clientY: 16 }),
    );
  });
  await page.getByRole("menuitemradio", { name: "Pill" }).click();
  expect(localStorage.getItem(SCROLL_TO_END_BUTTON_STYLE_STORAGE_KEY)).toBe("pill");
  await expect.element(element).toHaveAttribute("data-scroll-to-end-style", "pill");
});
