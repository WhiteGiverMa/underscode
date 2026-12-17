import { describe, expect, it } from "vite-plus/test";

import {
  commandIndicatesFailure,
  compactDynamicToolOutput,
  compactT3McpToolOutput,
  extractCodeEnginePtcMetadata,
  extractCodeEngineTraceId,
  extractLeadingPtcHeaderLine,
  extractMcpToolResultMeta,
  formatRetainedTail,
  mcpToolResultOutput,
  parsePtcTelemetryHeader,
  retainTailPreservingPtcHeader,
  SEND_TO_USER_MAX_LENGTH,
  sentMessageFromToolItem,
  toolOutputImages,
  toolOutputIndicatesFailure,
} from "./toolOutput.ts";

describe("compactDynamicToolOutput", () => {
  it("extracts IDs through the MCP result envelopes used by T3 summaries", () => {
    const metadata = { threadId: "thread-1", messageId: "message-1" };
    const json = JSON.stringify({ ...metadata, response: "Private response body" });
    for (const value of [
      { ...metadata, response: "Private response body" },
      { structuredContent: JSON.parse(json), content: "Ignored alternative body" },
      [{ type: "text", text: json }],
      { content: [{ text: { text: json } }], isError: false },
      json,
    ]) {
      expect(compactDynamicToolOutput(value)).toEqual(metadata);
    }
  });

  it("keeps a send_to_user message up to its limit, even in 3-byte characters", () => {
    const longest = "界".repeat(SEND_TO_USER_MAX_LENGTH);
    for (const sentMessage of ["Draft:\n\n> Hi Sam,", longest]) {
      const json = JSON.stringify({ sentMessage, message: "Shown to the user." });
      expect(compactDynamicToolOutput([{ type: "text", text: json }])).toEqual({ sentMessage });
    }
    expect(compactDynamicToolOutput({ sentMessage: `${longest}界` })).toBeUndefined();
    // OpenCode 2 Code Mode reports a script's nested send_to_user call as one `execute` item.
    const output = JSON.stringify({ sentMessage: "Draft", message: "Shown to the user." });
    expect(sentMessageFromToolItem({ toolName: "execute", output })).toBe("Draft");
    expect(compactT3McpToolOutput("t3-code.send_to_user", output)).toEqual({
      sentMessage: "Draft",
    });
    expect(
      compactT3McpToolOutput("t3-code.preview_recording_stop", {
        structuredContent: { id: "thread-rec-1", path: "/tmp/rec.webm" },
      }),
    ).toEqual({ id: "thread-rec-1" });
    expect(
      compactT3McpToolOutput("t3-code.preview_recording_stop", { isError: true, id: "ignored" }),
    ).toEqual({ isError: true });
    expect(compactT3McpToolOutput("other.send_to_user", output)).toBeUndefined();
  });

  it("keeps explicit envelope failure while dropping error text and arbitrary output", () => {
    for (const failure of [
      { isError: true },
      { is_error: true },
      { _tag: "OrchestratorMcpFailure" },
      { error: { message: "Private error" } },
    ]) {
      expect(
        compactDynamicToolOutput({
          ...failure,
          structuredContent: { threadId: "thread-1", error: "Private details" },
        }),
      ).toEqual({ isError: true, threadId: "thread-1" });
    }
    expect(compactDynamicToolOutput("Private plain text")).toBeUndefined();
    expect(compactDynamicToolOutput({ result: { body: "Private result" } })).toBeUndefined();
  });

  it("bounds parsing and envelope scanning while preserving an outer failure marker", () => {
    const oversizedJson = JSON.stringify({ threadId: "hidden", body: "😄".repeat(5_000) });
    for (const content of [
      "x".repeat(1_000_000),
      oversizedJson,
      Array.from({ length: 33 }, () => ({ text: JSON.stringify({ threadId: "hidden" }) })),
      { content: { content: { content: { content: { threadId: "too-deep" } } } } },
    ]) {
      expect(compactDynamicToolOutput({ isError: true, content })).toEqual({ isError: true });
    }
    expect(compactDynamicToolOutput({ threadId: "known", body: "x".repeat(1_000_000) })).toEqual({
      threadId: "known",
    });
  });
});

describe("extractMcpToolResultMeta", () => {
  it("preserves bounded PTC traces, drops invalid/overflow fields, and truncates oversized input strings", () => {
    const longUrl = `https://example.com/${"a".repeat(300)}`;
    const valid = {
      _meta: {
        ptc: {
          durationMs: 18,
          traces: [
            {
              seq: 1,
              wave: 2,
              capability: "mcp.call",
              target: "anysearch/extract",
              status: "ok",
              input: { url: longUrl, max_chars: 16_000, include_links: false, fn: () => "ignored" },
            },
          ],
          omittedTraces: 1,
        },
        ignored: "dropped",
      },
      content: [{ type: "text", text: "done" }],
    };
    expect(extractMcpToolResultMeta(valid)).toEqual({
      ptc: {
        durationMs: 18,
        traces: [
          {
            seq: 1,
            wave: 2,
            capability: "mcp.call",
            target: "anysearch/extract",
            status: "ok",
            input: { url: `${longUrl.slice(0, 253)}...`, max_chars: 16_000, include_links: false },
          },
        ],
        omittedTraces: 1,
      },
    });
    expect(mcpToolResultOutput(valid)).toBe(valid.content);

    const overflow = {
      _meta: {
        ptc: {
          durationMs: 5,
          traces: [
            { seq: 1, capability: "sh.exec", target: "x".repeat(300), durationMs: -1, nested: {} },
            ...Array.from({ length: 200 }, () => ({ seq: -1 })),
          ],
          omittedTraces: 2,
        },
      },
    };
    expect(extractMcpToolResultMeta(overflow)).toEqual({
      ptc: { durationMs: 5, traces: [{ seq: 1, capability: "sh.exec" }], omittedTraces: 3 },
    });
    expect(extractMcpToolResultMeta({ _meta: { ptc: { durationMs: -1 } } })).toBeUndefined();
  });
});

describe("extractCodeEnginePtcMetadata", () => {
  it("uses the private correlation id or the first text block's exact Go header", () => {
    const id = "0123456789abcdef";
    const header = `[ptc ok | 2 host ops | 7ms | trace:${id}]`;
    const content = [{ type: "text", text: header }];
    expect(
      extractCodeEngineTraceId({ _meta: { ptc: { traceId: "ffffffffffffffff" } }, content }),
    ).toBe("ffffffffffffffff");
    expect(
      extractCodeEngineTraceId({
        result: { _meta: { ptc: { traceId: "ffffffffffffffff" } }, content },
      }),
    ).toBe("ffffffffffffffff");
    expect(extractCodeEngineTraceId({ content })).toBe(id);
    expect(
      extractCodeEngineTraceId({ _meta: { ptc: { traceId: "bad" } }, content }),
    ).toBeUndefined();
    expect(
      extractCodeEngineTraceId({ _meta: { ptc: { traceId: "bad" } } }, content),
    ).toBeUndefined();
    expect(
      extractCodeEngineTraceId([
        {
          type: "content",
          content: { type: "text", text: `[ptc runtime error | 2 ops | 7ms | trace:${id}]` },
        },
      ]),
    ).toBe(id);
    expect(
      extractCodeEngineTraceId(`[ptc ok | 1 host op | 9ms | trace:${id} | truncated; more]`),
    ).toBe(id);
    expect(extractCodeEngineTraceId([{ type: "text", text: "other" }, ...content])).toBeUndefined();
    expect(extractCodeEngineTraceId([{ type: "text", text: "" }, ...content])).toBeUndefined();
    for (const text of [
      ` ${header}`,
      `\n${header}`,
      `Result: ${header}`,
      JSON.stringify(header),
      header.toUpperCase(),
      header.replace(id, id + "0"),
      header.replace("7ms", "7\nms"),
    ])
      expect(extractCodeEngineTraceId(text)).toBeUndefined();
  });

  it("preserves leading code-engine PTC headers across tail truncation and layered re-bounding", () => {
    const marker = "[Earlier output truncated]\n\n";
    const id = "0123456789abcdef";
    const okHeader = `[ptc ok | 4 host ops | 262ms | trace:${id}]`;
    const errHeader = `[ptc runtime error | 2 ops | 7ms | trace:${id} | truncated; 128 bytes omitted]`;
    const wsHeader = `[ptc workspace error | trace:${id}]`;
    const telemetryHeader = "[ptc ok | 4 host ops | 545ms]";

    expect(extractLeadingPtcHeaderLine(`${okHeader}\n\nResult:\nok`)).toBe(okHeader);
    expect(extractLeadingPtcHeaderLine(`${errHeader}\nENOENT`)).toBe(errHeader);
    expect(extractLeadingPtcHeaderLine(`${wsHeader}\nmissing cwd`)).toBe(wsHeader);
    expect(extractLeadingPtcHeaderLine(`${telemetryHeader}\nbody`)).toBe(telemetryHeader);
    expect(extractLeadingPtcHeaderLine("[ptc not a header]\nbody")).toBeUndefined();
    expect(extractLeadingPtcHeaderLine(` ${okHeader}\nbody`)).toBeUndefined();
    expect(
      extractLeadingPtcHeaderLine(`[ptc ok | ${"x".repeat(600)} | trace:${id}]\nbody`),
    ).toBeUndefined();

    const tailSentinel = "FINAL_LINE_SENTINEL";
    const oversized = `${okHeader}\n\nResult:\n${"a".repeat(9_400)}${tailSentinel}`;
    const first = retainTailPreservingPtcHeader(oversized, 8_000, marker);
    expect(first).toBeDefined();
    const bounded = formatRetainedTail(first!, marker);
    expect(bounded.length).toBeLessThanOrEqual(8_000 + marker.length);
    expect(bounded.startsWith(`${okHeader}\n${marker}`)).toBe(true);
    expect(bounded.endsWith(tailSentinel)).toBe(true);
    expect(extractCodeEngineTraceId(bounded)).toBe(id);

    // Same limit is strictly idempotent.
    expect(retainTailPreservingPtcHeader(bounded, 8_000, marker)).toBeUndefined();

    // Tighter downstream limit keeps the header once without duplicating the truncation marker.
    const tightened = retainTailPreservingPtcHeader(bounded, 4_000, marker);
    expect(tightened).toBeDefined();
    const rebounded = formatRetainedTail(tightened!, marker);
    expect(rebounded.length).toBeLessThanOrEqual(4_000 + marker.length);
    expect(rebounded.startsWith(`${okHeader}\n${marker}`)).toBe(true);
    expect(rebounded.split(marker)).toHaveLength(2);
    expect(rebounded.endsWith(tailSentinel)).toBe(true);
    expect(extractCodeEngineTraceId(rebounded)).toBe(id);

    // Tiny limit smaller than the header falls back to bounded tail without overflowing.
    const tiny = retainTailPreservingPtcHeader(oversized, 20, marker);
    expect(tiny).toBeDefined();
    expect(tiny?.header).toBeUndefined();
    expect(formatRetainedTail(tiny!, marker).length).toBeLessThanOrEqual(20 + marker.length);
  });

  it("keeps safe operation fields and omission counts when compacting a private trace", () => {
    const ptc = {
      durationMs: 7,
      status: "error",
      kind: "Runtime",
      error: "Execution failed",
      truncated: true,
      omittedTraces: 3,
      traces: [
        { capability: "fs.read", target: "a.ts", startLine: 1, endLine: 3, bytes: 50 },
        { capability: "fs.write", target: "b.ts", contentBytes: 10 },
        { capability: "mcp.call", server: "github", tool: "list" },
        { capability: "sh.exec", program: "node", exitCode: -1 },
        {
          capability: "tasks.start",
          taskName: "build",
          taskStatus: "failed",
          kind: "NotFound",
          error: "Target not found",
        },
      ],
    };
    expect(
      extractCodeEnginePtcMetadata({ _meta: { ptc: { ...ptc, traceId: "0123456789abcdef" } } }),
    ).toEqual({ ptc });
  });

  it("parses PTC telemetry headers across ok/error statuses, ops variants, and ms/s units", () => {
    expect(parsePtcTelemetryHeader("[ptc ok | 4 host ops | 545ms]\n\nResult:\nok")).toEqual({
      status: "ok",
      opCount: 4,
      durationMs: 545,
    });
    expect(parsePtcTelemetryHeader("[ptc ok | 1 host op | 1.25s]\n\nResult:\ndone")).toEqual({
      status: "ok",
      opCount: 1,
      durationMs: 1250,
    });
    expect(parsePtcTelemetryHeader("[ptc runtime error | 2 ops | 19ms]\nENOENT")).toEqual({
      status: "error",
      opCount: 2,
      durationMs: 19,
    });
    expect(parsePtcTelemetryHeader("[ptc ok | unrelated]")).toBeUndefined();
  });

  it("extracts bounded PTC metadata from Codex MCP content blocks, _meta, structuredContent, and fallback duration", () => {
    expect(
      extractCodeEnginePtcMetadata({
        content: [{ type: "text", text: "[ptc ok | 4 host ops | 545ms]\n\nResult:\n[1,2]" }],
      }),
    ).toEqual({ ptc: { durationMs: 545, opCount: 4 } });

    expect(
      extractCodeEnginePtcMetadata({
        content: [
          {
            type: "text",
            text: JSON.stringify([
              { type: "text", text: "[ptc runtime error | 3 host ops | 88ms]\nboom" },
            ]),
          },
        ],
      }),
    ).toEqual({ ptc: { durationMs: 88, opCount: 3, status: "error" } });

    expect(
      extractCodeEnginePtcMetadata({
        _meta: {
          ptc: {
            durationMs: 42,
            traces: [{ seq: 1, capability: "fs.read", target: "a.ts", status: "ok" }],
          },
        },
        content: [{ type: "text", text: "[ptc ok | 1 host op | 99ms]\n\nResult:\nok" }],
      }),
    ).toEqual({
      ptc: {
        durationMs: 42,
        traces: [{ seq: 1, capability: "fs.read", target: "a.ts", status: "ok" }],
      },
    });

    expect(
      extractCodeEnginePtcMetadata(
        { content: [{ type: "text", text: "plain output" }] },
        { durationMs: 310 },
      ),
    ).toEqual({ ptc: { durationMs: 310 } });

    expect(extractCodeEnginePtcMetadata(undefined)).toBeUndefined();
  });
});

describe("toolOutputIndicatesFailure", () => {
  it("preserves the command failure phrases across shells without copying the output", () => {
    for (const text of [
      "FILE NOT FOUND",
      "No files found",
      "ENOENT",
      "No such file or directory",
      "CommandNotFoundException",
      "command not found",
      "Cannot find path 'a' because it does not exist",
      "The term 'example' is not recognized",
      "is not recognized as the name of a cmdlet",
      "A parameter cannot be found that matches parameter name",
      "<exited with exit code 2>",
      "Exited with exit code 1",
      "Command exited with code 1.",
      "exit with code 2",
      "exit code: 127",
      "clean exit first, then ExIt CoDe: 3",
    ])
      expect(toolOutputIndicatesFailure(text)).toBe(true);
  });

  it("does not mark successful exit codes or incomplete failure phrases", () => {
    for (const text of [
      "Done",
      "exit code: 0",
      "Exited with exit code 0",
      "Command exited with code 0.",
      "exit with code\n2\n",
      "243:  // A backend started while another server holds this home's lock can only exit with code 78.",
      "cannot find path",
      "is not recognized",
      "exit",
      "not found",
      "the path cannot be found",
    ]) {
      expect(toolOutputIndicatesFailure(text)).toBe(false);
    }
  });
});

describe("commandIndicatesFailure", () => {
  it("reads a failure at the end of long output without an exit code", () => {
    const log = "compiling module\n".repeat(4_000);
    expect(commandIndicatesFailure({ output: `${log}<exited with exit code 1>` })).toBe(true);
    expect(commandIndicatesFailure({ output: `${log}<exited with exit code 0>` })).toBe(false);
  });
});

describe("toolOutputImages", () => {
  const mcpImage = { type: "image", data: "AAAA", mimeType: "image/png" };
  const claudeImage = {
    type: "image",
    source: { type: "base64", media_type: "image/JPEG", data: "BBBB" },
  };
  const text = { type: "text", text: "{}" };

  it("finds images in each place providers store them, in order", () => {
    expect(toolOutputImages({ content: [text, claudeImage, mcpImage] })).toEqual([
      { mimeType: "image/jpeg", data: "BBBB" },
      { mimeType: "image/png", data: "AAAA" },
    ]);
    expect(toolOutputImages([mcpImage])).toEqual([{ mimeType: "image/png", data: "AAAA" }]);
    expect(toolOutputImages(mcpImage)).toEqual([{ mimeType: "image/png", data: "AAAA" }]);
    const structuredContent = { screenshot: { mimeType: "image/png", width: 728, height: 354 } };
    const content = [text, mcpImage];
    const output = mcpToolResultOutput({ content, structuredContent });
    expect(toolOutputImages(output)).toEqual([{ mimeType: "image/png", data: "AAAA" }]);
    expect(output).toEqual({ content, structuredContent });
    expect(mcpToolResultOutput({ content: [text], structuredContent })).toBe(structuredContent);
    expect(mcpToolResultOutput({ content })).toBe(content);
    expect(mcpToolResultOutput({ content: [text], structuredContent: {} })).toEqual([text]);
    expect(mcpToolResultOutput({ content: [text], structuredContent: [] })).toEqual([text]);
  });

  it("skips types the server must not serve inline", () => {
    expect(
      toolOutputImages([
        { ...mcpImage, mimeType: "image/svg+xml" },
        { ...mcpImage, mimeType: "text/html" },
        { type: "image", source: { type: "url", url: "https://example.com/a.png" } },
      ]),
    ).toEqual([]);
  });
});
