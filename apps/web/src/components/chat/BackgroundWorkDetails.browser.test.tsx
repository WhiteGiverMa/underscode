import "~/index.css";
import {
  EnvironmentId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import type { CommandOutputView } from "@t3tools/client-runtime/state/command-output";
import { EMPTY_TERMINAL_OUTPUT } from "@t3tools/shared/terminalOutput";
import * as DateTime from "effect/DateTime";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
vi.mock(import("./CommandOutputPanel"), () => ({
  useCommandOutputStreaming: () => true,
  CommandOutputPanel: () => {
    commandOutputRequest();
    return <div>Command output stream</div>;
  },
}));
const commandOutput = (text: string) =>
  Atom.make(
    AsyncResult.success<CommandOutputView, never>({
      output: { ...EMPTY_TERMINAL_OUTPUT, text },
      running: true,
    }),
  );
let commandOutputAtom = commandOutput("");
const commandOutputRequest = vi.fn(() => commandOutputAtom);
vi.mock(import("../../state/orchestration"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    orchestrationEnvironment: {
      ...actual.orchestrationEnvironment,
      v2: { ...actual.orchestrationEnvironment.v2, commandOutput: () => commandOutputRequest() },
    },
  };
});

import { render } from "../../../test/render";
import { BackgroundWorkDetailsContent } from "./BackgroundWorkDetails";
import { backgroundWorkNowItems } from "./ThreadActivityBanners";
import { ThreadNow } from "./ThreadNow";

it("offers to open a subagent running in a linked environment", async () => {
  const remoteItemId = TurnItemId.make("subagent-item-1");
  await using screen = await render(
    <ThreadNow
      attention={null}
      goal={null}
      work={
        backgroundWorkNowItems({
          environmentId: EnvironmentId.make("mac"),
          threadId: ThreadId.make("parent"),
          tasks: [
            {
              taskId: "remote-task",
              itemId: remoteItemId,
              kind: "subagent",
              description: "Implement Anzen",
            },
          ],
          turnItems: [
            {
              id: remoteItemId,
              threadId: ThreadId.make("parent"),
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "running",
              title: "Implement Anzen",
              startedAt: DateTime.makeUnsafe("2026-11-09T00:00:00Z"),
              completedAt: null,
              updatedAt: DateTime.makeUnsafe("2026-11-09T00:00:00Z"),
              type: "subagent",
              subagentId: NodeId.make("subagent-1"),
              origin: "app_owned",
              driver: ProviderDriverKind.make("remote"),
              providerInstanceId: ProviderInstanceId.make("remote"),
              childThreadId: null,
              remoteChild: {
                environmentId: EnvironmentId.make("boat"),
                threadId: ThreadId.make("remote-child"),
                label: "Boat",
              },
              prompt: "",
              result: null,
            },
          ],
          stopDisabled: false,
          stopping: false,
          onStop: async () => undefined,
          onOpenThread: () => undefined,
        }).background
      }
    />,
  );
  await screen.getByRole("button", { name: "Details", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("heading", { name: "Subagents" })).toBeVisible();
  const agent = dialog.getByRole("button", { name: "Open subagent: Implement Anzen" });
  await expect.element(agent).toBeVisible();
  await expect.element(agent).toHaveAttribute("aria-description", "Running");
  await expect.element(agent.getByText("Running")).not.toBeInTheDocument();
});

it("offers Details for a task the line already shows only when the line is cut off", async () => {
  const view = (width: number) => (
    <div style={{ width }}>
      <ThreadNow
        attention={null}
        goal={null}
        work={
          backgroundWorkNowItems({
            environmentId: EnvironmentId.make("test"),
            threadId: ThreadId.make("thread"),
            tasks: [
              {
                taskId: "shell-task",
                itemId: TurnItemId.make("shell-item"),
                kind: "command",
                description: "sleep 600 && echo done",
                command: "sleep 600 && echo done",
                awaited: true,
              },
            ],
            // A running command whose output can stream, as OpenCode reports a background shell.
            turnItems: [
              {
                id: TurnItemId.make("shell-item"),
                threadId: ThreadId.make("thread"),
                runId: null,
                nodeId: null,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 1,
                status: "running",
                title: null,
                startedAt: null,
                completedAt: null,
                updatedAt: DateTime.makeUnsafe("2026-11-09T00:00:00Z"),
                type: "command_execution",
                input: "sleep 600 && echo done",
              },
            ],
            stopDisabled: false,
            stopping: false,
            onStop: async () => undefined,
            onOpenThread: () => undefined,
          }).background
        }
      />
    </div>
  );
  await using screen = await render(view(600));
  await expect.element(page.getByText("Waiting · sleep 600 && echo done")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Details", exact: true }))
    .not.toBeInTheDocument();

  await screen.rerender(view(160));
  await screen.getByRole("button", { name: "Details", exact: true }).click();
  await expect.element(page.getByRole("dialog").getByText("sleep 600 && echo done")).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();

  // Once the command prints, Details shows its output even when the line fits.
  commandOutputAtom = commandOutput("ready\n");
  await screen.rerender(view(600));
  commandOutputAtom = commandOutput("");
  await screen.rerender(view(601));
  await screen.getByRole("button", { name: "Details", exact: true }).click();
  await expect.element(page.getByText("Command output stream")).toBeVisible();
});

it("never streams command output for a running subagent and routes virtualized locate via onLocateTimelineEntry", async () => {
  commandOutputRequest.mockClear();
  const subagentItemId = TurnItemId.make("subagent-output-item");
  const cmdItemId = TurnItemId.make("item-virtualized-cmd");
  const onOpenThread = vi.fn();
  const onLocateTimelineEntry = vi.fn();
  const onLocated = vi.fn();

  await using screen = await render(
    <BackgroundWorkDetailsContent
      environmentId={EnvironmentId.make("test")}
      threadId={ThreadId.make("thread")}
      tasks={[
        {
          taskId: "subagent-output",
          itemId: subagentItemId,
          kind: "subagent",
          description: "Review changes",
          childThreadId: ThreadId.make("child"),
        },
        {
          taskId: "cmd-virtualized-locate",
          itemId: cmdItemId,
          kind: "command",
          description: "Run background check",
          command: "node scripts/check.js",
        },
      ]}
      turnItems={[
        {
          id: subagentItemId,
          threadId: ThreadId.make("thread"),
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "running",
          title: "Review changes",
          startedAt: null,
          completedAt: null,
          updatedAt: DateTime.makeUnsafe("2026-11-09T00:00:00Z"),
          type: "subagent",
          subagentId: NodeId.make("subagent-1"),
          origin: "app_owned",
          driver: ProviderDriverKind.make("opencode"),
          providerInstanceId: ProviderInstanceId.make("test"),
          childThreadId: ThreadId.make("child"),
          prompt: "Act as the reviewer and inspect every file",
          result: null,
        },
      ]}
      onOpenThread={onOpenThread}
      onLocateTimelineEntry={onLocateTimelineEntry}
      onLocated={onLocated}
      lineLabel={undefined}
    />,
  );

  expect(commandOutputRequest).not.toHaveBeenCalled();
  const subagentButton = page.getByRole("button", { name: /Review changes/ });
  await expect.element(subagentButton).toHaveAttribute("aria-description", "Running");
  await expect.element(subagentButton.getByText("Running")).not.toBeInTheDocument();
  await expect.element(subagentButton.getByText(/Act as the reviewer/)).not.toBeInTheDocument();
  expect(subagentButton.element().querySelector("svg")).not.toBeNull();
  await subagentButton.click();
  expect(onOpenThread).toHaveBeenCalledWith(ThreadId.make("child"), undefined, "primary");

  await screen.getByRole("button", { name: "Run background check", exact: true }).click();
  expect(onLocateTimelineEntry).toHaveBeenCalledWith(cmdItemId);
  expect(onLocated).toHaveBeenCalledTimes(2);
});

it("shows trailing status text for a failed background subagent while keeping avatar and hiding prompt detail", async () => {
  const failedItemId = TurnItemId.make("subagent-failed-item");
  await using _screen = await render(
    <BackgroundWorkDetailsContent
      environmentId={EnvironmentId.make("test")}
      threadId={ThreadId.make("thread")}
      tasks={[
        {
          taskId: "subagent-failed",
          itemId: failedItemId,
          kind: "subagent",
          description: "Run nightly audit",
          childThreadId: ThreadId.make("child-failed"),
        },
      ]}
      turnItems={[
        {
          id: failedItemId,
          threadId: ThreadId.make("thread"),
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "failed",
          title: "Run nightly audit",
          startedAt: DateTime.makeUnsafe("2026-11-09T00:00:00Z"),
          completedAt: DateTime.makeUnsafe("2026-11-09T00:01:00Z"),
          updatedAt: DateTime.makeUnsafe("2026-11-09T00:01:00Z"),
          type: "subagent",
          subagentId: NodeId.make("subagent-failed-1"),
          origin: "app_owned",
          driver: ProviderDriverKind.make("opencode"),
          providerInstanceId: ProviderInstanceId.make("test"),
          childThreadId: ThreadId.make("child-failed"),
          prompt: "Act as the auditor and check all logs",
          result: "Process exited with code 1",
        },
      ]}
      onOpenThread={() => undefined}
      lineLabel={undefined}
    />,
  );

  const failedButton = page.getByRole("button", { name: /Run nightly audit/ });
  await expect.element(failedButton).toBeVisible();
  await expect.element(failedButton.getByText("Failed")).toBeVisible();
  await expect.element(failedButton.getByText(/Act as the auditor/)).not.toBeInTheDocument();
  expect(failedButton.element().querySelector("svg")).not.toBeNull();
});

it("shows Waiting for awaited running commands and Running for unawaited running commands", async () => {
  const awaitedItemId = TurnItemId.make("cmd-awaited-item");
  const unawaitedItemId = TurnItemId.make("cmd-unawaited-item");
  await using _screen = await render(
    <BackgroundWorkDetailsContent
      environmentId={EnvironmentId.make("test")}
      threadId={ThreadId.make("thread")}
      tasks={[
        {
          taskId: "sh-awaited",
          itemId: awaitedItemId,
          kind: "command",
          description: "Run test suite",
          command: "pnpm test",
          awaited: true,
        },
        {
          taskId: "sh-dev-server",
          itemId: unawaitedItemId,
          kind: "command",
          description: "Start dev server",
          command: "pnpm dev",
        },
      ]}
      turnItems={[
        {
          id: awaitedItemId,
          threadId: ThreadId.make("thread"),
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "running",
          title: null,
          startedAt: null,
          completedAt: null,
          updatedAt: DateTime.makeUnsafe("2026-11-09T00:00:00Z"),
          type: "command_execution",
          input: "pnpm test",
        },
        {
          id: unawaitedItemId,
          threadId: ThreadId.make("thread"),
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 2,
          status: "running",
          title: null,
          startedAt: null,
          completedAt: null,
          updatedAt: DateTime.makeUnsafe("2026-11-09T00:00:00Z"),
          type: "command_execution",
          input: "pnpm dev",
        },
      ]}
      onOpenThread={() => undefined}
      lineLabel={undefined}
    />,
  );

  const awaitedLabel = page.getByText("Run test suite");
  await expect.element(awaitedLabel).toBeVisible();
  expect(awaitedLabel.element().parentElement?.textContent).toContain("Waiting");
  expect(awaitedLabel.element().parentElement?.textContent).not.toContain("Running");

  const unawaitedLabel = page.getByText("Start dev server");
  await expect.element(unawaitedLabel).toBeVisible();
  expect(unawaitedLabel.element().parentElement?.textContent).toContain("Running");
  expect(unawaitedLabel.element().parentElement?.textContent).not.toContain("Waiting");
});
