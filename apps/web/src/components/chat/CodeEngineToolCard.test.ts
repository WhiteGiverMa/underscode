import { turnItemOutputText } from "@t3tools/client-runtime/work-log/item-detail";
import { ProviderDriverKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeStreamingTimelineFixture } from "../../test-fixtures";
import {
  cleanCodeEngineOutputText,
  codeEngineCodeFromInput,
  deriveCodeEngineTraceInlineParams,
  deriveCodeEngineTraceParams,
  formatCodeEngineFailureSummary,
  formatCodeEngineTraceInlineParams,
  formatCodeEngineTraceName,
  isCodeEngineExecutionFailed,
  parseCodeEnginePtcMetadata,
  resolveCodeEngineDisplayOutput,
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
          startMs: null,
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
          startMs: null,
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
    expect(
      cleanCodeEngineOutputText(
        "[ptc ok | 4 host ops | 262ms | trace:0123456789abcdef]\n[Earlier output truncated]\n\nline 1\nline 2",
      ),
    ).toBe("[Earlier output truncated]\n\nline 1\nline 2");
    expect(
      cleanCodeEngineOutputText(
        "[ptc runtime error | 2 ops | 7ms | trace:0123456789abcdef]\n[Earlier output truncated]\n\nENOENT",
      ),
    ).toBe("[ptc runtime error | 2 ops | 7ms]\n[Earlier output truncated]\n\nENOENT");
    expect(codeEngineCodeFromInput({ code: "const answer = 42;", timeoutMs: 1000 })).toBe(
      "const answer = 42;",
    );
    expect(
      codeEngineCodeFromInput({
        Arguments: { code: "const nested = 1;" },
        toolSummary: "Nested Arguments code",
      }),
    ).toBe("const nested = 1;");
    expect(
      codeEngineCodeFromInput({
        arguments: { code: "const lower = 2;" },
      }),
    ).toBe("const lower = 2;");
    expect(codeEngineCodeFromInput({})).toBe("");
  });

  it("cleans only the first telemetry header, handles error wrappers, and preserves real Go spill metadata", () => {
    // Pure print() output without a Result: prefix must not have its body lines stripped.
    expect(
      cleanCodeEngineOutputText(
        "[ptc ok | 1 host ops | 5ms | trace:0123456789abcdef]\n\n[ptc runtime error | 0 ops | 1ms | trace:fedcba9876543210]",
      ),
    ).toBe("[ptc runtime error | 0 ops | 1ms | trace:fedcba9876543210]");

    // Single-field Codex error wrapper { error: ... } cleans embedded engine header trace IDs.
    expect(
      cleanCodeEngineOutputText(
        JSON.stringify({
          error: "[ptc runtime error | 2 ops | 7ms | trace:0123456789abcdef]\nENOENT",
        }),
      ),
    ).toBe("[ptc runtime error | 2 ops | 7ms]\nENOENT");

    // Codex MCP failure wrapper { error: "MCP call failed", result: [...] } cleans result text before joining.
    expect(
      cleanCodeEngineOutputText(
        JSON.stringify({
          error: "MCP call failed",
          result: [
            {
              type: "text",
              text: "[ptc runtime error | 2 ops | 7ms | trace:0123456789abcdef]\nENOENT",
            },
          ],
        }),
      ),
    ).toBe("MCP call failed\n\n[ptc runtime error | 2 ops | 7ms]\nENOENT");

    // Real Go auto-spill header preserves Shape: and Largest results: while stripping the ok header & trace ID.
    expect(
      cleanCodeEngineOutputText(
        [
          "[ptc ok | 4 host ops | 85ms | trace:0123456789abcdef | truncated; full value: state.get('_spill_1')]",
          "Shape: array(120) of {id: number, path: string}",
          "Largest results: fs.read(apps/web/src/App.tsx) 18.4KB, search.rg(@extra/src) 6.2KB",
          "",
          "Result:",
          '[{"id":1,"path":"a.ts"}]',
        ].join("\n"),
      ),
    ).toBe(
      [
        "Shape: array(120) of {id: number, path: string}",
        "Largest results: fs.read(apps/web/src/App.tsx) 18.4KB, search.rg(@extra/src) 6.2KB",
        "",
        "Result:",
        '[{"id":1,"path":"a.ts"}]',
      ].join("\n"),
    );

    // Oversized (>256 KiB) error wrappers still strip the first engine header trace ID and keep the body intact.
    const largeBody = "x".repeat(300_000);
    const largeSingleError = cleanCodeEngineOutputText(
      JSON.stringify({
        error: `[ptc runtime error | 2 ops | 7ms | trace:0123456789abcdef]\n${largeBody}`,
      }),
    );
    expect(largeSingleError).toBe(`[ptc runtime error | 2 ops | 7ms]\n${largeBody}`);

    const largeMcpError = cleanCodeEngineOutputText(
      JSON.stringify({
        error: "MCP call failed",
        result: [
          {
            type: "text",
            text: `[ptc runtime error | 2 ops | 7ms | trace:0123456789abcdef]\n${largeBody}`,
          },
        ],
      }),
    );
    expect(largeMcpError).toBe(
      `MCP call failed\n\n[ptc runtime error | 2 ops | 7ms]\n${largeBody}`,
    );

    const quotedHeader = JSON.stringify({
      error: "",
      result: [{ type: "text", text: `${largeBody}\n[ptc ok | 1 host ops | 5ms]` }],
    });
    expect(cleanCodeEngineOutputText(quotedHeader)).toBe(quotedHeader);
  });

  it("preserves OpenCode business results even when client formatting expands them past 256 KiB", () => {
    const fixture = makeStreamingTimelineFixture();
    const report = {
      error: "",
      result: { matrix: Array.from({ length: 120 }, () => Array<number>(200).fill(0)) },
    };
    const projected = turnItemOutputText({
      ...fixture.base("opencode-matrix", fixture.runId, 1),
      type: "dynamic_tool",
      toolName: "execute",
      nativeItemRef: {
        driver: ProviderDriverKind.make("opencode"),
        nativeId: "oc-matrix",
        strength: "strong",
      },
      input: { code: "return report;" },
      output: JSON.stringify(report),
    })!;
    expect(projected.length).toBeGreaterThan(265_000);
    expect(resolveCodeEngineDisplayOutput(projected, null)).toBe(projected);

    for (const result of [{ count: 3 }, 0, "plain text", ["first\nsecond"]]) {
      const smallReport = JSON.stringify({ error: "partial", result }, null, 2);
      expect(cleanCodeEngineOutputText(smallReport)).toBe(smallReport);
    }
  });

  it("parses header-derived opCount, top-level status, and top-level failure summaries when traces are absent", () => {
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

    const compileFailure = parseCodeEnginePtcMetadata({
      ptc: {
        status: "error",
        durationMs: 0,
        traces: [],
        truncated: false,
        omittedTraces: 0,
        kind: "Compile",
        error: "Compilation failed",
      },
    });
    expect(compileFailure).toEqual({
      durationMs: 0,
      traces: [],
      omittedTraces: 0,
      failed: true,
      kind: "Compile",
      error: "Compilation failed",
    });
    expect(formatCodeEngineFailureSummary(compileFailure)).toBe("[Compile] Compilation failed");
    expect(resolveCodeEngineDisplayOutput("", compileFailure)).toBe("[Compile] Compilation failed");
    expect(
      resolveCodeEngineDisplayOutput(
        "[ptc compile error | 0 ops | 0ms | trace:0123456789abcdef]",
        compileFailure,
      ),
    ).toBe("[ptc compile error | 0 ops | 0ms]\n[Compile] Compilation failed");
    expect(
      resolveCodeEngineDisplayOutput(
        "[ptc compile error | 0 ops | 0ms | trace:0123456789abcdef]\nline 2: syntax error",
        compileFailure,
      ),
    ).toBe("[ptc compile error | 0 ops | 0ms]\nline 2: syntax error");

    const workspaceFailure = parseCodeEnginePtcMetadata({
      ptc: { status: "error", kind: "BadArgs", error: "Invalid arguments or workspace" },
    });
    const workspaceHeader = "[ptc workspace error | trace:0123456789abcdef]";
    expect(resolveCodeEngineDisplayOutput(workspaceHeader, workspaceFailure)).toBe(
      "[ptc workspace error]\n[BadArgs] Invalid arguments or workspace",
    );
    expect(
      resolveCodeEngineDisplayOutput(`${workspaceHeader}\nUnknown workspace`, workspaceFailure),
    ).toBe("[ptc workspace error]\nUnknown workspace");
  });

  it("parses real managed private DTOs without fake fields and derives accurate, deduplicated params", () => {
    const parsed = parseCodeEnginePtcMetadata({
      ptc: {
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
            startLine: 1,
            endLine: 80,
            bytes: 2048,
            status: "ok",
            startMs: 0,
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
            capability: "search.rg",
            target: "@extra/src",
            bytes: 0,
            status: "ok",
            startMs: 7,
            durationMs: 6,
          },
          {
            seq: 4,
            wave: 1,
            capability: "search.glob",
            target: ".",
            bytes: 0,
            status: "ok",
            startMs: 13,
            durationMs: 2,
          },
          {
            seq: 5,
            wave: 1,
            capability: "mcp.call",
            server: "github",
            tool: "list_issues",
            bytes: 120,
            status: "ok",
            startMs: 15,
            durationMs: 35,
          },
          {
            seq: 6,
            wave: 2,
            capability: "sh.run",
            program: "git",
            bytes: 256,
            exitCode: 0,
            status: "ok",
            startMs: 42,
            durationMs: 18,
          },
          {
            seq: 7,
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
            seq: 8,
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
            seq: 9,
            wave: 3,
            capability: "fs.read",
            target: ".env",
            bytes: 0,
            kind: "Denied",
            error: "Operation denied",
            status: "error",
            startMs: 1012,
            durationMs: 1,
          },
          {
            seq: 10,
            wave: 3,
            capability: "t.write",
            target: "demo.ts",
            bytes: 28,
            contentBytes: 31,
            status: "ok",
            startMs: 1015,
            durationMs: 2,
          },
          {
            seq: 11,
            wave: 3,
            capability: "t.rename",
            target: "a.ts",
            bytes: 28,
            status: "ok",
            startMs: 1017,
            durationMs: 1,
          },
          {
            seq: 12,
            wave: 3,
            capability: "t.edit",
            target: "a.ts",
            startLine: 1,
            bytes: 28,
            status: "ok",
            startMs: 1018,
            durationMs: 1,
          },
          {
            seq: 13,
            wave: 3,
            capability: "t.rm",
            target: "b.ts",
            bytes: 28,
            status: "ok",
            startMs: 1019,
            durationMs: 1,
          },
          {
            seq: 14,
            wave: 3,
            capability: "t.replaceSymbol",
            target: "c.ts",
            bytes: 40,
            status: "ok",
            startMs: 1020,
            durationMs: 2,
          },
        ],
      },
    });

    expect(parsed).not.toBeNull();
    expect(parsed!.failed).toBe(false);
    expect(parsed!.truncated).toBe(true);
    expect(parsed!.omittedTraces).toBe(269);
    expect(parsed!.traces).toHaveLength(14);

    // Explicit top-level status: "ok" must not mark the whole card failed when a child error was caught.
    expect(
      isCodeEngineExecutionFailed({
        modelFailed: false,
        itemStatus: "completed",
        ptc: parsed,
      }),
    ).toBe(false);

    const [
      fsRead,
      fsWrite,
      searchRg,
      searchGlob,
      mcpCall,
      shRun,
      taskSpawn,
      taskStatus,
      denied,
      txWrite,
      txRename,
      txEdit,
      txRm,
      txReplaceSymbol,
    ] = parsed!.traces;
    expect(fsRead!.startMs).toBe(0);
    expect(shRun!.startMs).toBe(42);
    expect(denied!.startMs).toBe(1012);

    expect(deriveCodeEngineTraceParams(fsRead!)).toEqual([
      ["path", "apps/web/src/App.tsx"],
      ["startLine", 1],
      ["endLine", 80],
      ["bytes", 2048],
    ]);
    expect(deriveCodeEngineTraceParams(fsWrite!)).toEqual([
      ["path", "apps/web/src/out.ts"],
      ["bytes", 32],
      ["contentBytes", 512],
    ]);
    expect(deriveCodeEngineTraceParams(searchRg!)).toEqual([
      ["path", "@extra/src"],
      ["bytes", 0],
    ]);
    expect(deriveCodeEngineTraceParams(searchGlob!)).toEqual([
      ["path", "."],
      ["bytes", 0],
    ]);
    expect(formatCodeEngineTraceName(mcpCall!)).toBe("github.list_issues");
    expect(deriveCodeEngineTraceParams(mcpCall!)).toEqual([
      ["server", "github"],
      ["tool", "list_issues"],
      ["bytes", 120],
    ]);
    expect(formatCodeEngineTraceInlineParams(deriveCodeEngineTraceInlineParams(mcpCall!))).toBe(
      "[bytes=120]",
    );
    expect(deriveCodeEngineTraceParams(shRun!)).toEqual([
      ["program", "git"],
      ["bytes", 256],
      ["exitCode", 0],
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
      kind: "Denied",
      error: "Operation denied",
    });
    expect(deriveCodeEngineTraceParams(txWrite!)).toEqual([
      ["path", "demo.ts"],
      ["bytes", 28],
      ["contentBytes", 31],
    ]);
    expect(deriveCodeEngineTraceParams(txRename!)).toEqual([
      ["path", "a.ts"],
      ["bytes", 28],
    ]);
    expect(deriveCodeEngineTraceParams(txEdit!)).toEqual([
      ["path", "a.ts"],
      ["startLine", 1],
      ["bytes", 28],
    ]);
    expect(deriveCodeEngineTraceParams(txRm!)).toEqual([
      ["path", "b.ts"],
      ["bytes", 28],
    ]);
    expect(deriveCodeEngineTraceParams(txReplaceSymbol!)).toEqual([
      ["path", "c.ts"],
      ["bytes", 40],
    ]);
  });

  it("never leaks historical py.exec target source, preserves legacy search/rename semantics, and infers failure only when top-level status is absent", () => {
    const legacy = parseCodeEnginePtcMetadata({
      ptc: {
        durationMs: 30,
        omittedTraces: 0,
        traces: [
          {
            seq: 1,
            capability: "py.exec",
            target: "_result = CANARY_SECRET_BODY",
            input: { codeBytes: 28 },
            bytes: 12,
            status: "ok",
            durationMs: 5,
          },
          {
            seq: 2,
            capability: "py.exec",
            target: "_result = CANARY_NO_INPUT",
            status: "ok",
            durationMs: 2,
          },
          {
            seq: 3,
            capability: "search.rg",
            target: "needle",
            input: { pattern: "needle" },
            status: "ok",
            durationMs: 4,
          },
          {
            seq: 4,
            capability: "fs.rename",
            target: "a.ts",
            input: { from: "a.ts", to: "b.ts" },
            bytes: 2,
            status: "ok",
            durationMs: 1,
          },
          {
            seq: 5,
            capability: "fs.read",
            target: "missing.ts",
            status: "error",
            durationMs: 1,
          },
        ],
      },
    });

    expect(legacy).not.toBeNull();
    expect(legacy!.failed).toBeUndefined();
    expect(
      isCodeEngineExecutionFailed({
        modelFailed: false,
        itemStatus: "completed",
        ptc: legacy,
      }),
    ).toBe(true);

    const [pyWithInput, pyNoInput, legacySearch, legacyRename] = legacy!.traces;
    expect(deriveCodeEngineTraceParams(pyWithInput!)).toEqual([
      ["codeBytes", 28],
      ["bytes", 12],
    ]);
    expect(
      formatCodeEngineTraceInlineParams(deriveCodeEngineTraceParams(pyWithInput!)),
    ).not.toContain("CANARY");
    expect(deriveCodeEngineTraceParams(pyNoInput!)).toEqual([]);
    expect(deriveCodeEngineTraceParams(legacySearch!)).toEqual([["pattern", "needle"]]);
    expect(deriveCodeEngineTraceParams(legacyRename!)).toEqual([
      ["from", "a.ts"],
      ["to", "b.ts"],
      ["bytes", 2],
    ]);

    // Non-matching external call display name must preserve real server/tool business params inline.
    const openCodeTools = parseCodeEnginePtcMetadata({
      toolCalls: [
        {
          tool: "opencode.tools",
          status: "completed",
          input: { server: "docs", tool: "find", query: "item" },
        },
      ],
    })!.traces[0]!;
    expect(formatCodeEngineTraceName(openCodeTools)).toBe("opencode.tools");
    expect(
      formatCodeEngineTraceInlineParams(deriveCodeEngineTraceInlineParams(openCodeTools)),
    ).toBe("[server=docs, tool=find, query=item]");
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
          startMs: null,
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
          startMs: null,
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
          startMs: null,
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
