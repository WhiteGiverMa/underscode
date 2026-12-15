import { describe, expect, it } from "vite-plus/test";

import {
  cleanCodeEngineOutputText,
  codeEngineCodeFromInput,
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
