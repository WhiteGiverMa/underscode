import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { shellCommandFromItem, shellScopeFromItem } from "./ShellToolCard";

describe("ShellToolCard metadata", () => {
  it("resolves trimmed shell scope and raw command text across native and dynamic shell items", () => {
    const command = {
      type: "command_execution",
      input: "git status --short",
      shell: " pwsh ",
      cwd: " G:/dev/t3code ",
    } as OrchestrationV2TurnItem;
    expect(shellScopeFromItem(command)).toEqual({ shell: "pwsh", cwd: "G:/dev/t3code" });
    expect(shellCommandFromItem(command, "fallback")).toBe("git status --short");

    const dynamic = {
      type: "dynamic_tool",
      toolName: "shell",
      input: { command: "pwd", shell: " ", cwd: "/repo" },
      metadata: { shell: "bash", cwd: "/fallback" },
    } as unknown as OrchestrationV2TurnItem;
    expect(shellScopeFromItem(dynamic)).toEqual({ shell: "bash", cwd: "/repo" });
    expect(shellCommandFromItem(dynamic, "fallback")).toBe("pwd");
  });
});
