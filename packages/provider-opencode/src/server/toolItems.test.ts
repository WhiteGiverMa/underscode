import { ThreadId, TurnItemId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import {
  MAX_TOOL_OUTPUT_IMAGES,
  MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH,
  toolOutputImages,
} from "@t3tools/shared/toolOutput";

import { openCodeToolOutput, openCodeToolTurnItem } from "./toolItems.ts";

describe("openCodeToolOutput", () => {
  it("preserves inline raster file content and leaves other files unserved", () => {
    const output = openCodeToolOutput("Preview complete", [
      { uri: "https://example.com/preview.png", mime: "image/png" },
      { uri: "file:///tmp/preview.png", mime: "image/png" },
      { uri: "data:image/svg+xml;base64,AAAA", mime: "image/svg+xml" },
      { uri: "data:image/png;base64,AAAA", mime: "image/jpeg" },
      { uri: "data:image/png;base64,", mime: "image/png" },
      { uri: "data:image/png;base64,iVBORw0KGgo=", mime: "image/png" },
    ]);
    expect(toolOutputImages(output)).toEqual([{ mimeType: "image/png", data: "iVBORw0KGgo=" }]);
    expect(output).toEqual({
      content: [
        { type: "text", text: "Preview complete" },
        { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
      ],
    });
    expect(openCodeToolOutput("Text result")).toBe("Text result");
    const oversized = "A".repeat(MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH + 4);
    const bounded = openCodeToolOutput(
      "Preview complete",
      Array.from({ length: MAX_TOOL_OUTPUT_IMAGES + 2 }, (_, index) => ({
        uri: `data:image/png;base64,${index === 0 ? oversized : "AQ=="}`,
        mime: "image/png",
      })),
    );
    expect(typeof bounded === "object" ? bounded.content.length : 0).toBe(
      MAX_TOOL_OUTPUT_IMAGES + 1,
    );
    const images = toolOutputImages(bounded);
    expect(images[0]?.data?.length).toBe(oversized.length);
    expect(images[1]?.data).toBe("AQ==");
  });
});

describe("openCodeToolTurnItem", () => {
  it("projects command shell and cwd precedence while omitting unknown scope", () => {
    const baseItem = {
      id: TurnItemId.make("command-item"),
      threadId: ThreadId.make("thread"),
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed" as const,
      title: "bash",
      startedAt: null,
      completedAt: null,
      updatedAt: DateTime.makeUnsafe("2026-11-04T00:00:00Z"),
    };
    expect(
      openCodeToolTurnItem(baseItem, {
        name: "bash",
        input: { command: "vp test", shell: "bash", workdir: "/repo" },
        output: "ok",
        completedMetadata: { shell: "pwsh", exit: 0 },
        cwd: "/fallback",
      }),
    ).toMatchObject({ shell: "pwsh", cwd: "/repo" });
    const bare = openCodeToolTurnItem(baseItem, {
      name: "bash",
      input: { command: "vp test" },
      output: "ok",
      completedMetadata: undefined,
    });
    expect(bare).not.toHaveProperty("shell");
    expect(bare).not.toHaveProperty("cwd");
  });

  it.each([
    {
      name: "deletion",
      toolName: "edit",
      input: { oldString: "old\n", newString: "", newText: "fallback" },
      expected: { oldStr: "old\n", newStr: "" },
    },
  ])("preserves exact file content for $name", ({ toolName, input, expected }) => {
    const item = openCodeToolTurnItem(
      {
        id: TurnItemId.make("tool-item"),
        threadId: ThreadId.make("thread"),
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status: "completed",
        title: toolName,
        startedAt: null,
        completedAt: null,
        updatedAt: DateTime.makeUnsafe("2026-11-04T00:00:00Z"),
      },
      {
        name: toolName,
        input: { filePath: "src/index.ts", ...input },
        output: undefined,
        completedMetadata: undefined,
      },
    );
    expect(item).toMatchObject({ type: "file_change", fileName: "src/index.ts", ...expected });
  });

  const patchBase = {
    id: TurnItemId.make("patch-item"),
    threadId: ThreadId.make("thread"),
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "completed",
    title: "patch",
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-11-04T00:00:00Z"),
  } as const;
  const filePatch = (file: string, hunk: string) =>
    `Index: /workspace/${file}\n${"=".repeat(67)}\n--- /workspace/${file}\n+++ /workspace/${file}\n${hunk}\n`;

  it.each([
    { names: ["first", "second"], listed: true },
    { names: ["first"], listed: false },
  ])("names the files an apply_patch added: $names", ({ names, listed }) => {
    const patch = (name: string) => filePatch(`${name}.txt`, `@@ -0,0 +1,1 @@\n+${name}`);
    const diff = `${names.map(patch).join("\n")}\n`;
    const item = openCodeToolTurnItem(
      { ...patchBase, title: "apply_patch" },
      // Captured from OpenCode 1.19.4.
      {
        name: "apply_patch",
        input: { patchText: names.map((name) => `*** Add File: ${name}.txt\n+${name}`).join("\n") },
        output: "Success. Updated the following files",
        completedMetadata: {
          diff,
          files: names.map((name) => ({ filePath: `/workspace/${name}.txt`, type: "add" })),
        },
      },
    );
    const changes = names.map((name) => ({ operation: "add", path: `/workspace/${name}.txt` }));
    expect(item).toMatchObject({ fileName: "/workspace/first.txt", diffStr: diff });
    expect(item.type === "file_change" && item.changes).toEqual(listed ? changes : undefined);
  });

  const added = {
    file: "new.txt",
    status: "added",
    additions: 1,
    deletions: 0,
    patch: filePatch("new.txt", "@@ -0,0 +1,1 @@\n+new"),
  };
  const modified = {
    file: "src/a.ts",
    status: "modified",
    additions: 1,
    deletions: 1,
    patch: filePatch("src/a.ts", "@@ -1 +1 @@\n-old\n+changed"),
  };
  const deleted = {
    file: "gone.txt",
    status: "deleted",
    additions: 0,
    deletions: 1,
    patch: filePatch("gone.txt", "@@ -1,1 +0,0 @@\n-gone"),
  };
  const add = "*** Add File: new.txt\n+new";
  const update = "*** Update File: src/a.ts\n@@\n-old\n+changed";
  const remove = "*** Delete File: gone.txt";
  const patchInput = (...changes: string[]) => ({
    patchText: ["*** Begin Patch", ...changes, "*** End Patch"].join("\n"),
  });

  it.each([
    { name: "patch", file: added, input: patchInput(add) },
    { name: "patch", file: deleted, input: patchInput(remove) },
    { name: "patch", file: modified, input: patchInput(update) },
    {
      name: "edit",
      file: modified,
      input: { path: "src/a.ts", oldString: "old", newString: "changed" },
    },
  ])("keeps the OpenCode 2 $name diff for one $file.status file", ({ name, file, input }) => {
    const item = openCodeToolTurnItem(
      { ...patchBase, title: name },
      {
        name,
        input,
        output: undefined,
        completedMetadata: { files: [file] },
      },
    );
    expect(item).toMatchObject({
      type: "file_change",
      fileName: file.file,
      additions: file.additions,
      deletions: file.deletions,
      diffStr: expect.stringContaining(file.patch),
    });
    expect(item.type === "file_change" && item.changes).toEqual(
      file.status === "modified" ? [{ operation: "update", path: "src/a.ts" }] : undefined,
    );
  });

  it("lists and totals all files in an OpenCode 2 patch in order", () => {
    const item = openCodeToolTurnItem(patchBase, {
      name: "patch",
      input: patchInput(add, update, remove),
      output: undefined,
      completedMetadata: { files: [added, modified, deleted] },
    });
    expect(item).toMatchObject({
      type: "file_change",
      fileName: "new.txt",
      additions: 2,
      deletions: 2,
      changes: [
        { operation: "add", path: "new.txt" },
        { operation: "update", path: "src/a.ts" },
        { operation: "delete", path: "gone.txt" },
      ],
      diffStr: expect.stringContaining(`${added.patch}\n${modified.patch}\n${deleted.patch}`),
    });
  });

  it.each([
    { status: "running", input: patchInput(add, update), path: "new.txt", output: undefined },
    {
      status: "failed",
      input: {
        patchText:
          "*** Begin Patch\r\n*** Update File: src/file with spaces.ts\r\n@@\r\n-old\r\n+new\r\n*** End Patch",
      },
      path: "src/file with spaces.ts",
      output: "Failed to find expected lines",
    },
  ] as const)(
    "names the first target of a $status patch without metadata",
    ({ status, input, path, output }) => {
      const item = openCodeToolTurnItem(
        { ...patchBase, status },
        { name: "patch", input, output, completedMetadata: undefined },
      );
      expect(item).toMatchObject({ type: "file_change", fileName: path });
      expect(item.type === "file_change" && item.diffStr).toBe(output);
    },
  );

  it("splits grep output into one result per matched line", () => {
    const item = openCodeToolTurnItem(
      {
        id: TurnItemId.make("grep-item"),
        threadId: ThreadId.make("thread"),
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status: "completed",
        title: "grep",
        startedAt: null,
        completedAt: null,
        updatedAt: DateTime.makeUnsafe("2026-11-04T00:00:00Z"),
      },
      {
        name: "grep",
        input: { pattern: "export const \\w+", path: "/repo/src" },
        // Captured from OpenCode 2.4.1.
        output:
          'Found 2 matches\n/repo/src/one.ts:\n  Line 1: export const heading = "intro";\n\n\n/repo/src/two.ts:\n  Line 1: export const second = 2;',
        completedMetadata: undefined,
      },
    );
    expect(item).toMatchObject({
      type: "file_search",
      pattern: "export const \\w+",
      results: [
        { fileName: "/repo/src/one.ts", line: 1, preview: 'export const heading = "intro";' },
        { fileName: "/repo/src/two.ts", line: 1, preview: "export const second = 2;" },
      ],
    });
  });

  it("extracts skill YAML name in precedence completedMetadata.name > output > input.id", () => {
    const base = {
      id: TurnItemId.make("skill-item"),
      threadId: ThreadId.make("thread"),
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed" as const,
      title: "skill",
      startedAt: null,
      completedAt: null,
      updatedAt: DateTime.makeUnsafe("2026-11-04T00:00:00Z"),
    };

    const fromMetadata = openCodeToolTurnItem(base, {
      name: "skill",
      input: { id: "celestia-vibemode", name: "celestia-vibemode" },
      output: '<skill_content name="Output Name">\nbody\n</skill_content>',
      completedMetadata: { name: "Vibe Mode", dir: "/skills/celestia-vibemode" },
    });
    expect(fromMetadata).toMatchObject({
      type: "dynamic_tool",
      toolName: "skill",
      title: "Skill: Vibe Mode",
      input: { id: "celestia-vibemode", name: "Vibe Mode" },
    });

    const fromOutput = openCodeToolTurnItem(base, {
      name: "skill",
      input: { id: "celestia-vibemode" },
      output: '<skill_content name="Vibe Mode">\nbody\n</skill_content>',
      completedMetadata: { name: "长".repeat(90) },
    });
    expect(fromOutput).toMatchObject({
      type: "dynamic_tool",
      title: "Skill: Vibe Mode",
      input: { id: "celestia-vibemode", name: "Vibe Mode" },
    });

    const fromInputId = openCodeToolTurnItem(base, {
      name: "skill",
      input: { id: "celestia-vibemode" },
      output: '<skill_content name="' + "a".repeat(70_000) + '">',
      completedMetadata: { name: "bad\nlabel" },
    });
    expect(fromInputId).toMatchObject({
      type: "dynamic_tool",
      title: "Skill: celestia-vibemode",
      input: { id: "celestia-vibemode", name: "celestia-vibemode" },
    });
  });

  const executeBase = {
    id: TurnItemId.make("execute-item"),
    threadId: ThreadId.make("thread"),
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "completed" as const,
    title: "execute",
    startedAt: DateTime.makeUnsafe("2026-11-04T00:00:00.000Z"),
    completedAt: DateTime.makeUnsafe("2026-11-04T00:00:00.250Z"),
    updatedAt: DateTime.makeUnsafe("2026-11-04T00:00:00.250Z"),
  };

  it("prefers managed CE traces and falls back to telemetry for thread-prefixed calls", () => {
    const project = (completedMetadata?: Record<string, unknown>) =>
      openCodeToolTurnItem(executeBase, {
        name: "t3u-0123abcd-underscode-ce_exec",
        input: { code: "// inspect workspace\nreturn 1;" },
        output: "[ptc ok | 4 host ops | 545ms]\nResult: 1",
        completedMetadata,
      });
    expect(project()).toMatchObject({
      title: "inspect workspace",
      metadata: { ptc: { durationMs: 545, opCount: 4 } },
    });
    const item = project({
      result: {
        _meta: {
          ptc: {
            durationMs: 12,
            traces: [{ seq: 1, capability: "fs.read", target: "a.ts", status: "ok" }],
          },
          secret: "discard-me",
        },
      },
    });
    expect(item).toMatchObject({
      metadata: { ptc: { durationMs: 12, traces: [{ capability: "fs.read" }] } },
    });
    expect(JSON.stringify(item)).not.toContain("discard-me");
  });

  it("normalizes OpenCode Code Mode execute toolCalls metadata into PTC traces and derives title", () => {
    const item = openCodeToolTurnItem(executeBase, {
      name: "execute",
      input: {
        code: "const { currentSessionID } = await tools.session.peers({});\nreturn currentSessionID;",
      },
      output: '{"ok":true}',
      completedMetadata: {
        toolCalls: [
          { tool: "session.peers", status: "completed", input: {} },
          { tool: "lsp.status", status: "error", input: { path: "src/index.ts" } },
        ],
        error: true,
      },
    });

    expect(item).toMatchObject({
      type: "dynamic_tool",
      toolName: "execute",
      title: "const { currentSessionID } = await tools.session.peers({});",
      output: '{"ok":true}',
      metadata: {
        error: true,
        ptc: {
          durationMs: 250,
          omittedTraces: 0,
          traces: [
            {
              seq: 1,
              capability: "tools.call",
              target: "session.peers",
              status: "ok",
            },
            {
              seq: 2,
              capability: "tools.call",
              target: "lsp.status",
              input: { path: "src/index.ts" },
              status: "error",
            },
          ],
        },
      },
    });

    const emptyCodeItem = openCodeToolTurnItem(executeBase, {
      name: "execute",
      input: {},
      output: undefined,
      completedMetadata: undefined,
    });
    expect(emptyCodeItem).toMatchObject({
      type: "dynamic_tool",
      toolName: "execute",
      title: "Execute",
    });
  });

  it("bounds Code Mode traces by count and UTF-8 bytes and filters nested sensitive inputs", () => {
    const project = (toolCalls: unknown[], omittedTraces = 0) => {
      const result = openCodeToolTurnItem(executeBase, {
        name: "execute",
        input: {},
        output: undefined,
        completedMetadata: { toolCalls, error: true, omittedTraces },
      });
      if (result.type !== "dynamic_tool") throw new Error("Expected execute");
      expect(result.metadata?.error).toBe(true);
      expect(Buffer.byteLength(JSON.stringify(result.metadata))).toBeLessThanOrEqual(128 * 1024);
      return result.metadata?.ptc;
    };
    const input = {
      apiKey: "private",
      headers: {
        Authorization: "private",
        cookie: "private",
        "X-Api-Key": "private",
        accept: "json",
      },
      secret_key: "private",
      nested: [{ access_token: "private", keep: true, more: { deep: { value: "hidden" } } }],
      text: "🧪".repeat(1_000),
      list: Array.from({ length: 20 }, (_, i) => i),
    };
    expect(project([{ tool: "fetch", input, status: "failed", error: "offline" }], 2)).toEqual({
      durationMs: 250,
      omittedTraces: 2,
      traces: [
        {
          seq: 1,
          capability: "tools.call",
          target: "fetch",
          status: "error",
          error: "offline",
          input: {
            headers: { accept: "json" },
            nested: [{ keep: true }],
            text: "🧪".repeat(126) + "...",
            list: input.list.slice(0, 12),
          },
        },
      ],
    });
    const calls = Array.from({ length: 201 }, () => ({
      tool: "fetch",
      input: { text: "测".repeat(1_024) },
    }));
    expect(project(calls)).toEqual({
      durationMs: 250,
      omittedTraces: 1,
      traces: calls.slice(0, 200).map((_, index) => ({
        seq: index + 1,
        target: "fetch",
        capability: "tools.call",
        status: "ok",
      })),
    });
    expect(
      project(
        calls.map((call) => ({ ...call, tool: "测".repeat(256) })),
        2,
      ),
    ).toEqual({
      durationMs: 250,
      omittedTraces: 203,
    });
  });
});
