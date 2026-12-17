import { describe, expect, it } from "vite-plus/test";

import {
  cleanCodeEngineOutputText,
  codeEngineCodeFromInput,
  deriveCodeEngineTraceParams,
  formatCodeEngineTraceName,
  parseCodeEnginePtcMetadata,
} from "./CodeEngineToolCard";

describe("CodeEngineToolCard metadata", () => {
  it("parses bounded PTC trace payloads and degrades safely on malformed records", () => {
    expect(parseCodeEnginePtcMetadata(undefined)).toBeNull();
    expect(
      parseCodeEnginePtcMetadata({
        ptc: {
          durationMs: 620,
          omittedTraces: 3,
          traces: [
            null,
            { capability: "" },
            {
              seq: 1,
              capability: "mcp.call",
              target: "anysearch/extract",
              input: { url: "https://opencode.ai/docs" },
              status: "ok",
              wave: 1,
              durationMs: 12,
            },
            {
              seq: 2,
              capability: "sh.exec",
              target: "vp test",
              input: {},
              status: "failed",
              durationMs: -1,
              shell: "pwsh",
              cwd: "G:/dev/t3code",
              kind: "CmdFailed",
              error: "exit status 1",
            },
          ],
        },
      }),
    ).toEqual({
      durationMs: 620,
      omittedTraces: 3,
      traces: [
        {
          seq: 1,
          capability: "mcp.call",
          target: "anysearch/extract",
          input: { url: "https://opencode.ai/docs" },
          status: "success",
          wave: 1,
          durationMs: 12,
          shell: null,
          cwd: null,
          kind: null,
          error: null,
        },
        {
          seq: 2,
          capability: "sh.exec",
          target: "vp test",
          input: null,
          status: "error",
          wave: null,
          durationMs: null,
          shell: "pwsh",
          cwd: "G:/dev/t3code",
          kind: "CmdFailed",
          error: "exit status 1",
        },
      ],
    });
  });

  it("strips PTC telemetry envelopes, unwraps Codex MCP payloads, and pretty-prints JSON results", () => {
    expect(
      cleanCodeEngineOutputText("[ptc ok | 3 host ops | 48ms]\n\nResult:\nline 1\nline 2"),
    ).toBe("line 1\nline 2");
    expect(cleanCodeEngineOutputText("[ptc ok | 0 host ops | 5ms]")).toBe("");
    expect(cleanCodeEngineOutputText("[ptc runtime error | 1 ops | 9ms]\nENOENT")).toBe(
      "[ptc runtime error | 1 ops | 9ms]\nENOENT",
    );
    expect(
      cleanCodeEngineOutputText(
        '[ptc ok | 4 host ops | 545ms]\n\nResult:\n[{"file":"a.ts","count":2},{"file":"b.ts","count":5}]',
      ),
    ).toBe(
      JSON.stringify(
        [
          { file: "a.ts", count: 2 },
          { file: "b.ts", count: 5 },
        ],
        null,
        2,
      ),
    );
    expect(
      cleanCodeEngineOutputText(
        JSON.stringify({
          content: [
            {
              type: "text",
              text: '[ptc ok | 4 host ops | 545ms]\n\nResult:\n{"ok":true,"items":["x","y"]}',
            },
          ],
        }),
      ),
    ).toBe(JSON.stringify({ ok: true, items: ["x", "y"] }, null, 2));
    expect(
      cleanCodeEngineOutputText(
        JSON.stringify(["[ptc ok | 2 host ops | 33ms]\n\nResult:\nline a\nline b"]),
      ),
    ).toBe("line a\nline b");
    expect(
      cleanCodeEngineOutputText(
        '[ptc ok | 2 host ops | 40ms]\n\nLogs:\nscan done\n\nResult:\n{"matched":2}',
      ),
    ).toBe('Logs:\nscan done\n\nResult:\n{\n  "matched": 2\n}');
    expect(
      cleanCodeEngineOutputText(
        "[ptc ok | 2 host ops | 7ms | trace:0123456789abcdef]\n\nResult:\nline 1\nline 2",
      ),
    ).toBe("line 1\nline 2");
    expect(cleanCodeEngineOutputText("[ptc ok | 2 host ops | 7ms | trace:0123456789abcdef]")).toBe(
      "",
    );
    expect(
      cleanCodeEngineOutputText(
        "[ptc ok | 2 host ops | 7ms | trace:0123456789abcdef | truncated; 128 bytes omitted]\n\nResult:\nline 1",
      ),
    ).toBe("line 1");
    expect(
      cleanCodeEngineOutputText(
        "[ptc runtime error | 2 ops | 7ms | trace:0123456789abcdef]\nENOENT",
      ),
    ).toBe("[ptc runtime error | 2 ops | 7ms]\nENOENT");
    expect(
      cleanCodeEngineOutputText(
        "[ptc runtime error | 2 ops | 7ms | trace:0123456789abcdef | truncated; 64 bytes omitted]\nENOENT",
      ),
    ).toBe("[ptc runtime error | 2 ops | 7ms | truncated; 64 bytes omitted]\nENOENT");
    expect(codeEngineCodeFromInput({ code: "const answer = 42;", timeoutMs: 1000 })).toBe(
      "const answer = 42;",
    );
    expect(codeEngineCodeFromInput({})).toBe("");
  });

  it("parses header-derived opCount and error status on metadata.ptc when traces are absent", () => {
    expect(
      parseCodeEnginePtcMetadata({
        ptc: { durationMs: 545, opCount: 4 },
      }),
    ).toEqual({
      durationMs: 545,
      traces: [],
      omittedTraces: 0,
      opCount: 4,
    });
    expect(
      parseCodeEnginePtcMetadata({
        ptc: { durationMs: 19, opCount: 2, status: "error" },
      }),
    ).toEqual({
      durationMs: 19,
      traces: [],
      omittedTraces: 0,
      opCount: 2,
      failed: true,
    });
  });

  it("parses managed safe trace DTOs without raw input and derives readable params", () => {
    const parsed = parseCodeEnginePtcMetadata({
      ptc: {
        found: true,
        traceId: "0123456789abcdef",
        status: "ok",
        durationMs: 92,
        truncated: true,
        omittedTraces: 269,
        traces: [
          {
            seq: 1,
            wave: 1,
            capability: "fs.read",
            target: "apps/web/src/App.tsx",
            operation: "read",
            startLine: 1,
            endLine: 80,
            bytes: 2048,
            status: "ok",
            startMs: 1,
            durationMs: 4,
          },
          {
            seq: 2,
            wave: 1,
            capability: "fs.write",
            target: "apps/web/src/out.ts",
            bytes: 32,
            contentBytes: 512,
            status: "ok",
            startMs: 5,
            durationMs: 2,
          },
          {
            seq: 3,
            wave: 1,
            capability: "mcp.call",
            server: "github",
            tool: "list_issues",
            status: "ok",
            startMs: 7,
            durationMs: 35,
          },
          {
            seq: 4,
            wave: 2,
            capability: "sh.run",
            program: "git",
            shell: "pwsh",
            cwd: ".",
            exitCode: 0,
            status: "ok",
            startMs: 42,
            durationMs: 18,
          },
          {
            seq: 5,
            wave: 2,
            capability: "tasks.spawn",
            program: "node",
            taskName: "dev-server",
            taskStatus: "running",
            bytes: 64,
            status: "ok",
            startMs: 60,
            durationMs: 5,
          },
          {
            seq: 6,
            wave: 3,
            capability: "tasks.status",
            taskName: "dev-server",
            taskStatus: "timed_out",
            exitCode: 124,
            bytes: 96,
            status: "ok",
            startMs: 65,
            durationMs: 3,
          },
          {
            seq: 7,
            wave: 3,
            capability: "fs.read",
            target: ".env",
            kind: "PolicyDenied",
            error: "path blocked by workspace policy",
            status: "error",
            startMs: 68,
            durationMs: 1,
          },
        ],
      },
    });

    expect(parsed).not.toBeNull();
    expect(parsed!.truncated).toBe(true);
    expect(parsed!.omittedTraces).toBe(269);
    expect(parsed!.traces).toHaveLength(7);

    const [fsRead, fsWrite, mcpCall, shRun, taskSpawn, taskStatus, denied] = parsed!.traces;
    expect(deriveCodeEngineTraceParams(fsRead!)).toEqual([
      ["path", "apps/web/src/App.tsx"],
      ["operation", "read"],
      ["startLine", 1],
      ["endLine", 80],
      ["bytes", 2048],
    ]);
    expect(deriveCodeEngineTraceParams(fsWrite!)).toEqual([
      ["path", "apps/web/src/out.ts"],
      ["bytes", 32],
      ["contentBytes", 512],
    ]);
    expect(formatCodeEngineTraceName(mcpCall!)).toBe("github.list_issues");
    expect(deriveCodeEngineTraceParams(mcpCall!)).toEqual([
      ["server", "github"],
      ["tool", "list_issues"],
    ]);
    expect(deriveCodeEngineTraceParams(shRun!)).toEqual([
      ["program", "git"],
      ["exitCode", 0],
      ["cwd", "."],
    ]);
    expect(taskSpawn!.target).toBe("dev-server");
    expect(deriveCodeEngineTraceParams(taskSpawn!)).toEqual([
      ["program", "node"],
      ["taskName", "dev-server"],
      ["taskStatus", "running"],
      ["bytes", 64],
    ]);
    expect(taskStatus!.target).toBe("dev-server");
    expect(deriveCodeEngineTraceParams(taskStatus!)).toEqual([
      ["taskName", "dev-server"],
      ["taskStatus", "timed_out"],
      ["bytes", 96],
      ["exitCode", 124],
    ]);
    expect(denied).toMatchObject({
      status: "error",
      kind: "PolicyDenied",
      error: "path blocked by workspace policy",
    });
  });

  it("parses raw OpenCode Code Mode metadata.toolCalls as a fallback when metadata.ptc is absent", () => {
    expect(
      parseCodeEnginePtcMetadata({
        toolCalls: [
          null,
          { tool: "" },
          { tool: "session.peers", status: "completed", input: { limit: 2 } },
          { tool: "lsp.status", status: "error", input: {} },
          { tool: "opencode.models", status: "running" },
        ],
      }),
    ).toEqual({
      durationMs: null,
      omittedTraces: 0,
      traces: [
        {
          seq: 1,
          capability: "tools.call",
          target: "session.peers",
          input: { limit: 2 },
          status: "success",
          wave: null,
          durationMs: null,
          shell: null,
          cwd: null,
          kind: null,
          error: null,
        },
        {
          seq: 2,
          capability: "tools.call",
          target: "lsp.status",
          input: null,
          status: "error",
          wave: null,
          durationMs: null,
          shell: null,
          cwd: null,
          kind: null,
          error: null,
        },
        {
          seq: 3,
          capability: "tools.call",
          target: "opencode.models",
          input: null,
          status: "running",
          wave: null,
          durationMs: null,
          shell: null,
          cwd: null,
          kind: null,
          error: null,
        },
      ],
    });
  });
});
