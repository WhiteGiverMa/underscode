import { managedCodeEngine, traceMiss } from "@t3tools/provider-core/server/managedCodeEngine";
import type { McpProviderSessionTools } from "@t3tools/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";

const traceId = "0123456789abcdef";
export const header = `[ptc ok | 1 host ops | 7ms | trace:${traceId}]`;
export const input = { code: 'return await fs.read("a.ts", {startLine: 2, endLine: 3})' };
export const ptc = {
  status: "ok",
  durationMs: 7,
  traces: [
    {
      seq: 1,
      wave: 1,
      capability: "fs.read",
      startMs: 1,
      durationMs: 2,
      status: "ok",
      bytes: 48,
      target: "a.ts",
      startLine: 2,
      endLine: 3,
    },
  ],
  truncated: false,
  omittedTraces: 0,
} as const;
export const server = {
  [managedCodeEngine]: true,
  name: "code-engine",
  transport: { type: "http", url: "http://127.0.0.1:4444/mcp", headers: [] },
} as const;
export const tools: McpProviderSessionTools = {
  servers: [server],
  disabledSkills: [],
  fingerprint: "managed",
  managedCodeEngine: () => (id) =>
    Effect.succeed(id === traceId ? { found: true, traceId, ...ptc } : traceMiss),
};
