/* oxlint-disable effecttsgo/node-builtin-import -- Test fixtures construct temporary directories and mock sockets via Node built-ins. */

import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";

import { EnvironmentId, McpServerName, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import {
  acpCommandExecutionScope,
  acpMcpContext,
  acpMcpToolCallMetadata,
  acpUnnamedTextEndsInsideCode,
} from "./adapter.ts";
import {
  acpToolDetails,
  createCodeEnginePtcBackfillStore,
  discoverCodeEngineExecutionLogPaths,
  isCodeEngineExecIdentity,
  parsePtcOutputTelemetryHeader,
} from "./codeEnginePtcBackfill.ts";
import type { AcpToolCallState } from "./runtimeModel.ts";

describe("acpMcpContext", () => {
  it("reaches gateway-routed servers over the stdio bridge when the agent takes no HTTP", () => {
    const endpoint = "http://127.0.0.1:3773/mcp";
    const context = acpMcpContext(
      {
        environmentId: EnvironmentId.make("environment"),
        threadId: ThreadId.make("thread"),
        providerSessionId: "session",
        providerInstanceId: ProviderInstanceId.make("fx"),
        endpoint,
        authorizationHeader: "Bearer session",
        browserToolsAvailable: false,
        tools: {
          servers: [
            {
              name: McpServerName.make("notes"),
              transport: {
                type: "http",
                url: `${endpoint}/up/notes`,
                headers: [{ name: "Authorization", value: "Bearer session", sensitive: true }],
              },
            },
          ],
          disabledSkills: [],
          fingerprint: "",
        },
      },
      { command: "/usr/bin/t3", entrypoint: undefined },
      true,
      undefined,
      undefined,
    );
    const bridged = context.servers.find((server) => server.name === "notes");
    expect(bridged).toMatchObject({
      command: "/usr/bin/t3",
      env: expect.arrayContaining([
        { name: "T3_ACP_MCP_ENDPOINT", value: `${endpoint}/up/notes` },
        { name: "T3_ACP_MCP_AUTHORIZATION", value: "Bearer session" },
      ]),
    });
    // An agent that takes HTTP gets the gateway address directly.
    expect(context.httpServers.find((server) => server.name === "notes")).toMatchObject({
      type: "http",
      url: `${endpoint}/up/notes`,
    });
  });
});

describe("acpMcpToolCallMetadata & acpCommandExecutionScope", () => {
  it("extracts enveloped PTC metadata and preserves non-blank shell/cwd values", () => {
    const ptc = {
      durationMs: 9,
      traces: [{ seq: 1, capability: "sh.exec", target: "pwd" }],
      omittedTraces: 0,
    };
    expect(acpMcpToolCallMetadata({ _meta: { ptc }, content: [] })).toEqual({ ptc });
    expect(acpMcpToolCallMetadata({ result: { _meta: { ptc }, content: [] } })).toEqual({ ptc });
    expect(acpMcpToolCallMetadata({ _meta: { source: { name: "other" } } })).toBeUndefined();

    const tc = (data: Record<string, unknown>): AcpToolCallState => ({ toolCallId: "cmd", data });
    expect(acpCommandExecutionScope(tc({ shell: "pwsh", cwd: "G:/dev/t3code" }))).toEqual({
      shell: "pwsh",
      cwd: "G:/dev/t3code",
    });
    expect(acpCommandExecutionScope(tc({ shell: " ", cwd: null }))).toEqual({});
  });
});

describe("acpUnnamedTextEndsInsideCode", () => {
  it("treats closed code and plain text as safe to split", () => {
    expect(acpUnnamedTextEndsInsideCode("Let me check `config.json`.")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("Use \\`escaped\\` ticks.")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("Here is the script:\n```bash\necho ok\n```\n")).toBe(
      false,
    );
    expect(acpUnnamedTextEndsInsideCode("I'll search **/*.ts for usages.")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("Checking")).toBe(false);
    expect(acpUnnamedTextEndsInsideCode("")).toBe(false);
  });
});

describe("codeEnginePtcBackfill", () => {
  it.effect(
    "keeps managed misses out of standalone CE logs even when a matching manual invocation exists",
    () =>
      Effect.gen(function* () {
        const store = { resolveMetadata: async () => ({ ptc: { durationMs: 999 } }) };
        const managed = () => Effect.succeed({ found: false } as const);
        const call = {
          mcpIdentity: { server: "code-engine", tool: "exec" },
          status: "completed",
          callKey: "a",
          rawOutput: "[ptc runtime error | 2 ops | 7ms | trace:0123456789abcdef]",
        };
        expect(yield* acpToolDetails(store, managed, call)).toMatchObject({
          toolSource: { name: "code engine" },
          metadata: { ptc: { opCount: 2, durationMs: 7, status: "error" } },
        });
        expect(yield* acpToolDetails(store, undefined, call)).toEqual({
          metadata: { ptc: { durationMs: 999 } },
        });
        expect(
          yield* acpToolDetails(store, managed, {
            ...call,
            rawOutput: {
              result: {
                _meta: {
                  ptc: {
                    traceId: "0123456789abcdef",
                    durationMs: 7,
                    omittedTraces: 1,
                    traces: [
                      { capability: "fs.read", input: { path: "private" }, target: "private" },
                    ],
                  },
                },
              },
            },
          }),
        ).toEqual({
          toolSource: { key: "mcp:code-engine", name: "code engine", kind: "integration" },
          metadata: { ptc: { opCount: 2, durationMs: 7 } },
        });
      }),
  );

  it.effect(
    "correlates concurrent identical scripts by trace ID even when every metric matches",
    () =>
      Effect.gen(function* () {
        const store = { resolveMetadata: async () => undefined };
        const read = (traceId: string) =>
          Effect.succeed({
            found: true,
            traceId,
            durationMs: 7,
            status: "ok",
            omittedTraces: 0,
            truncated: false,
            traces: [
              {
                seq: 1,
                wave: 1,
                startMs: 1,
                durationMs: 4,
                bytes: 42,
                status: "ok",
                capability: "fs.read",
                target: `${traceId}.ts`,
              },
            ],
          } as const);
        const ids = ["0123456789abcdef", "fedcba9876543210"];
        const results = yield* Effect.forEach(
          ids,
          (id, index) =>
            acpToolDetails(store, read, {
              mcpIdentity: { server: "code-engine", tool: "exec" },
              status: "completed",
              callKey: `session:${index}`,
              input: { code: "return await fs.read(chooseFile())" },
              rawOutput: `[ptc ok | 1 host ops | 7ms | trace:${id}]`,
            }),
          { concurrency: 2 },
        );
        expect(results).toMatchObject(
          ids.map((id) => ({
            metadata: { ptc: { traces: [{ target: `${id}.ts` }] } },
          })),
        );
      }),
  );

  it("recognizes code-engine identities and backfills stripped _meta.ptc from executions.jsonl without cross-call collisions", async () => {
    expect(
      discoverCodeEngineExecutionLogPaths({ env: { APPDATA: "/other", HOME: "/other" } }),
    ).toEqual([]);
    expect(isCodeEngineExecIdentity({ server: "code-engine", tool: "exec" })).toBe(true);
    expect(isCodeEngineExecIdentity({ server: "agy-ptc", tool: "vm_exec" })).toBe(true);
    expect(isCodeEngineExecIdentity({ server: "anysearch", tool: "extract" })).toBe(false);
    expect(
      parsePtcOutputTelemetryHeader("[ptc ok | 7 host ops | 1585ms | spilled]\n\nResult:\nok"),
    ).toEqual({
      statusKind: "ok",
      hostOps: 7,
      durationMs: 1585,
    });

    const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-ptc-backfill-"));
    try {
      const logFile = NodePath.join(tempDir, "executions.jsonl");
      const sharedCode =
        'return await mcp.call("anysearch/extract", { url: "https://opencode.ai/docs" });';
      const entries = [
        {
          id: "ptc_1",
          resultPreview: "first",
          timestamp: "2026-12-12T17:00:01Z",
          cwd: "G:/dev/t3ux",
          title: "Fetch docs",
          status: "ok",
          durationMs: 312,
          hostOps: 1,
          code: sharedCode,
          traces: [
            {
              seq: 1,
              wave: 1,
              capability: "mcp.call",
              target: "anysearch/extract",
              input: { url: "https://opencode.ai/docs" },
              startMs: 2,
              durationMs: 280,
              status: "ok",
              bytes: 4096,
            },
          ],
        },
        {
          id: "ptc_2",
          errorMessage: "boom",
          input: { title: "Fetch docs", code: sharedCode },
          timestamp: "2026-12-12T17:00:05Z",
          cwd: "G:/dev/t3ux",
          title: "Fetch docs",
          status: "runtime_error",
          durationMs: 95,
          hostOps: 1,
          code: sharedCode,
          traces: [
            {
              seq: 1,
              wave: 1,
              capability: "fs.read",
              target: "missing.ts",
              status: "error",
              kind: "NotFound",
              error: `ENOENT: ${"x".repeat(300)}`,
            },
          ],
        },
      ];
      NodeFS.writeFileSync(logFile, `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`);
      const store = createCodeEnginePtcBackfillStore({ logFilePaths: [logFile] });

      expect(
        await store.resolveMetadata({
          callKey: "sess:call_1",
          mcpIdentity: { server: "code-engine", tool: "exec" },
          status: "running",
          input: { title: "Fetch docs", code: sharedCode },
          rawOutput: undefined,
        }),
      ).toBeUndefined();

      const firstMeta = await store.resolveMetadata({
        callKey: "sess:call_1",
        toolMeta: { ptc: { invocationId: "ptc_1" } },
        mcpIdentity: { server: "code-engine", tool: "exec" },
        status: "completed",
        input: { title: "Fetch docs", code: sharedCode, cwd: "G:/dev/t3ux" },
        rawOutput: "[ptc ok | 1 host ops | 312ms]\n\nResult:\nfirst",
      });
      expect(firstMeta).toMatchObject({
        ptc: { durationMs: 312, traces: [{ target: "anysearch/extract" }] },
      });
      expect(JSON.stringify(firstMeta)).not.toContain("https://");

      const secondMeta = await store.resolveMetadata({
        callKey: "sess:call_2",
        cwd: "G:/dev/t3ux",
        startedAtMs: Date.parse("2026-12-12T17:00:05Z"),
        mcpIdentity: { server: "code-engine", tool: "exec" },
        status: "failed",
        input: { title: "Fetch docs", code: sharedCode },
        rawOutput: "[ptc runtime error | 1 ops | 95ms]\nError: boom",
      });
      expect(secondMeta).toMatchObject({
        ptc: { durationMs: 95, traces: [{ capability: "fs.read" }] },
      });
      expect(JSON.stringify(secondMeta)).not.toMatch(/missing\.ts|ENOENT/u);

      expect(
        await store.resolveMetadata({
          callKey: "sess:call_zero",
          mcpIdentity: { server: "code-engine", tool: "exec" },
          status: "completed",
          input: { title: "Pure JS", code: "return 2;" },
          rawOutput: "[ptc ok | 0 host ops | 4ms]\n\nResult:\n2",
        }),
      ).toEqual({ ptc: { durationMs: 4, traces: [] } });
    } finally {
      NodeFS.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("refuses ambiguous, conflicting and unfinished audit matches across instances sharing code", async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-ptc-isolation-"));
    try {
      const log = NodePath.join(dir, "executions.jsonl");
      const timestamp = "2026-12-12T17:00:05Z";
      const input = { code: "return payloads.x", payloads: { x: "one" } };
      const entry = {
        id: "one",
        cwd: "/repo",
        timestamp,
        input,
        status: "ok",
        resultPreview: "one",
        traces: [
          { capability: "fs.read", input: { token: "secret" }, cwd: "/private", error: "private" },
        ],
      };
      const other = {
        ...entry,
        id: "two",
        cwd: "/other",
        input: { ...input, payloads: { x: "two" } },
        resultPreview: "two",
      };
      NodeFS.writeFileSync(log, [entry, other].map((row) => JSON.stringify(row)).join("\n"));
      const first = createCodeEnginePtcBackfillStore({ logFilePaths: [log] });
      const second = createCodeEnginePtcBackfillStore({ logFilePaths: [log] });
      const call = {
        callKey: "shared-local-id",
        mcpIdentity: { server: "mcplex", tool: "exec" },
        status: "completed",
        cwd: "/repo",
        startedAtMs: Date.parse(timestamp),
        input,
        rawOutput: "one",
      };
      expect(await first.resolveMetadata(call)).toEqual({
        ptc: { traces: [{ capability: "fs.read" }] },
      });
      for (const conflict of [
        { status: "running" },
        { status: "running", rawOutput: { _meta: { ptc: { traces: [] } } } },
        { cwd: "/Repo" },
        { rawOutput: "two" },
        { input: other.input },
        { startedAtMs: call.startedAtMs - 60_000 },
        { invocationId: "missing" },
        { invocationId: "two" },
        { invocationId: "one", toolMeta: { invocationId: "two" } },
        { invocationId: "one", input: other.input },
        { invocationId: "one", rawOutput: "two" },
      ]) {
        for (const store of [first, second])
          expect(await store.resolveMetadata({ ...call, ...conflict })).toBeUndefined();
      }
      NodeFS.appendFileSync(log, "\n" + JSON.stringify({ ...entry, id: "duplicate" }));
      expect(await second.resolveMetadata(call)).toBeUndefined();
      expect(await second.resolveMetadata({ ...call, invocationId: "one" })).toBeDefined();
      NodeFS.appendFileSync(log, "\n" + JSON.stringify(entry));
      expect(await second.resolveMetadata({ ...call, invocationId: "one" })).toBeUndefined();
      NodeFS.writeFileSync(log, JSON.stringify({ ...entry, status: { toString: null } }));
      expect(await second.resolveMetadata({ ...call, status: "failed" })).toBeUndefined();
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});
