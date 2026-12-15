import { ProviderDriverKind } from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { describe, expect, it } from "vite-plus/test";

import { openCodeBackgroundShellTask } from "./adapter.ts";

const driver = ProviderDriverKind.make("opencode");

describe("openCodeBackgroundShellTask", () => {
  it("binds a tool-launched shell to its scoped command row", () => {
    const task = openCodeBackgroundShellTask({
      taskId: "shell-1",
      command: "sleep 600",
      driver,
      nativeToolItemId: "turn-1:tool-1",
      awaited: true,
      needsUserAction: true,
      parentTaskId: "subagent-1",
    });

    expect(task).toEqual({
      taskId: "shell-1",
      kind: "command",
      command: "sleep 600",
      description: "sleep 600",
      itemId: IdAllocator.derive.turnItemFromProviderItem({
        driver,
        nativeItemId: "turn-1:tool-1",
      }),
      nativeItemId: "shell-1",
      awaited: true,
      needsUserAction: true,
      parentTaskId: "subagent-1",
    });
  });

  it("binds a recovered session shell to its session-scoped command row", () => {
    const task = openCodeBackgroundShellTask({
      taskId: "shell-2",
      command: "pnpm dev",
      driver,
    });

    expect(task).toMatchObject({
      taskId: "shell-2",
      kind: "command",
      itemId: IdAllocator.derive.turnItemFromProviderItem({
        driver,
        nativeItemId: "shell-2",
      }),
      nativeItemId: "shell-2",
    });
  });
});
