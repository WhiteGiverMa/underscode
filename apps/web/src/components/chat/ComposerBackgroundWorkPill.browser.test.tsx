import "~/index.css";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type { ComponentProps } from "react";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { ComposerBackgroundWorkPill } from "./ComposerBackgroundWorkPill";
import {
  FLOATING_PILL_POSITION_STORAGE_KEYS,
  SCROLL_TO_END_BUTTON_STYLE_STORAGE_KEY,
  useFloatingPillPlacement,
} from "./FloatingPillPlacement";

const environmentId = EnvironmentId.make("test");
const threadId = ThreadId.make("thread");
const now = DateTime.makeUnsafe("2026-12-10T00:00:00Z");

function commandItem(id: string, command: string) {
  return {
    id: TurnItemId.make(id),
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "running" as const,
    title: null,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
    type: "command_execution" as const,
    input: command,
  };
}

function resetFloatingPillPreferences() {
  for (const key of Object.values(FLOATING_PILL_POSITION_STORAGE_KEYS)) {
    localStorage.removeItem(key);
  }
  localStorage.removeItem(SCROLL_TO_END_BUTTON_STYLE_STORAGE_KEY);
}

function PillHarness(props: {
  readonly onOpenThread: ComponentProps<typeof ComposerBackgroundWorkPill>["onOpenThread"];
  readonly onStop: () => void;
}) {
  const placement = useFloatingPillPlacement("background-work");
  return (
    <div className="relative h-64 w-[360px]">
      <div className="absolute inset-x-0 bottom-0 h-12">
        <ComposerBackgroundWorkPill
          environmentId={environmentId}
          threadId={threadId}
          placement={placement}
          tasks={[
            {
              taskId: "shell-1",
              itemId: TurnItemId.make("shell-item-1"),
              kind: "command",
              description: "sleep 600",
            },
            {
              taskId: "subagent-1",
              itemId: TurnItemId.make("subagent-item-1"),
              kind: "subagent",
              description: "Review changes",
              childThreadId: ThreadId.make("child"),
            },
            {
              taskId: "shell-2",
              itemId: TurnItemId.make("shell-item-2"),
              kind: "command",
              description: "pnpm dev",
            },
          ]}
          turnItems={[
            commandItem("shell-item-1", "sleep 600"),
            commandItem("shell-item-2", "pnpm dev"),
            {
              id: TurnItemId.make("subagent-item-1"),
              threadId,
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 2,
              status: "running",
              title: "Review changes",
              startedAt: now,
              completedAt: null,
              updatedAt: now,
              type: "subagent",
              subagentId: "subagent-node" as never,
              origin: "app_owned",
              driver: ProviderDriverKind.make("opencode"),
              providerInstanceId: ProviderInstanceId.make("test"),
              childThreadId: ThreadId.make("child"),
              prompt: "Review changes",
              result: null,
            },
          ]}
          onOpenThread={props.onOpenThread}
          onStop={props.onStop}
          canStop
        />
      </div>
    </div>
  );
}

it("exposes active commands, subagent opening, timeline locate, whole-turn Stop, and placement persistence", async () => {
  resetFloatingPillPreferences();
  onTestFinished(resetFloatingPillPreferences);
  const row = document.createElement("div");
  row.dataset.timelineRowId = `server:${threadId}:shell-item-1`;
  const scrollIntoView = vi.fn();
  row.scrollIntoView = scrollIntoView;
  document.body.append(row);
  onTestFinished(() => row.remove());

  const onOpenThread = vi.fn();
  const onStop = vi.fn();
  await using _screen = await render(<PillHarness onOpenThread={onOpenThread} onStop={onStop} />);

  const triggerBtn = page.getByRole("button", { name: "1 subagent · 2 commands" });
  await expect.element(triggerBtn).toBeVisible();
  await triggerBtn.click();

  // The details panel owns output streaming. Exercise the real command rows and their actions here.
  await expect.element(page.getByText("sleep 600").first()).toBeVisible();
  await expect.element(page.getByText("pnpm dev").first()).toBeVisible();
  await page.getByRole("button", { name: /Review changes/ }).click();
  expect(onOpenThread).toHaveBeenCalledWith(ThreadId.make("child"), undefined, "primary");

  await triggerBtn.click();
  await page.getByText("sleep 600").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Locate in timeline" }).click();
  expect(scrollIntoView).toHaveBeenCalledOnce();

  await triggerBtn.click();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  expect(onStop).toHaveBeenCalledOnce();

  const triggerEl = document.querySelector<HTMLElement>(
    '[data-floating-pill-trigger="background-work"]',
  )!;
  await act(async () => {
    triggerEl.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 16, clientY: 16 }),
    );
  });
  await page.getByRole("menuitemradio", { name: "Center" }).click();
  expect(localStorage.getItem(FLOATING_PILL_POSITION_STORAGE_KEYS.backgroundWork)).toBe("center");
});
