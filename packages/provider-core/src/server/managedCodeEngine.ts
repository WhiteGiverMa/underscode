import { MANAGED_CODE_ENGINE } from "@t3tools/shared/toolActivity";
import {
  extractCodeEnginePtcMetadata,
  extractCodeEngineTraceId,
  type McpToolResultMetadata,
} from "@t3tools/shared/toolOutput";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { McpProviderSessionConfig } from "./mcpSession.ts";

// A runtime-only marker survives an inventory change without becoming part of MCP config or JSON.
export const managedCodeEngine = Symbol("managedCodeEngine");
export const isManagedCodeEngine = (server: object) =>
  managedCodeEngine in server && server[managedCodeEngine] === true;

const failure = {
  kind: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
};
const status = Schema.Literals(["ok", "error"]);
const op = Schema.Struct({
  seq: Schema.Number,
  wave: Schema.Number,
  capability: Schema.String,
  startMs: Schema.Number,
  durationMs: Schema.Number,
  status,
  bytes: Schema.Number,
  target: Schema.optionalKey(Schema.String),
  startLine: Schema.optionalKey(Schema.Number),
  endLine: Schema.optionalKey(Schema.Number),
  contentBytes: Schema.optionalKey(Schema.Number),
  server: Schema.optionalKey(Schema.String),
  tool: Schema.optionalKey(Schema.String),
  program: Schema.optionalKey(Schema.String),
  taskName: Schema.optionalKey(Schema.String),
  taskStatus: Schema.optionalKey(
    Schema.Literals(["running", "completed", "failed", "killed", "timed_out"]),
  ),
  exitCode: Schema.optionalKey(Schema.Number),
  ...failure,
});

export const ManagedTraceResult = Schema.Union([
  Schema.Struct({ found: Schema.Literal(false) }),
  Schema.Struct({
    found: Schema.Literal(true),
    traceId: Schema.String.check(Schema.isPattern(/^[0-9a-f]{16}$/)),
    status,
    durationMs: Schema.Number,
    traces: Schema.Array(op),
    truncated: Schema.Boolean,
    omittedTraces: Schema.Number,
    ...failure,
  }),
]);
export type ManagedTraceResult = typeof ManagedTraceResult.Type;
export const traceMiss = { found: false } as const;
export type ManagedTraceReader = (
  traceId: string,
  callKey: string,
) => Effect.Effect<ManagedTraceResult>;

export interface ManagedTraceCalls {
  traceReaders?: Map<string, ManagedTraceReader | undefined>;
}

// Capture on first sight of the call: a delayed completion must not borrow a newer binding.
export const managedTraceReader = Effect.fnUntraced(function* (
  session: Effect.Effect<McpProviderSessionConfig | undefined>,
  server: string,
  call?: { turn: ManagedTraceCalls; key: string; alias?: string },
) {
  if (server.replaceAll("_", "-") !== (call?.alias ?? MANAGED_CODE_ENGINE)) return undefined;
  if (!call) return (yield* session)?.tools?.managedCodeEngine?.();
  const readers = (call.turn.traceReaders ??= new Map());
  if (!readers.has(call.key)) readers.set(call.key, (yield* session)?.tools?.managedCodeEngine?.());
  return readers.get(call.key);
});

export const codeEngineSource = {
  key: `mcp:${MANAGED_CODE_ENGINE}`,
  kind: "integration",
  name: "code engine",
} as const;

export const resolveCodeEngineMetadata = Effect.fn("CodeEngine.resolveMetadata")(function* (
  read: ManagedTraceReader | undefined,
  callKey: string,
  result: unknown,
  options?: {
    readonly durationMs?: number | null | undefined;
    readonly fallback?: unknown;
  },
): Effect.fn.Return<McpToolResultMetadata | undefined> {
  const id = read && extractCodeEngineTraceId(result, options?.fallback);
  if (read && id) {
    const trace = yield* read(id, callKey);
    if (trace.found && trace.traceId === id) {
      const { found: _found, traceId: _id, ...ptc } = trace;
      return { ptc };
    }
  }
  const metadata =
    extractCodeEnginePtcMetadata(result) ??
    extractCodeEnginePtcMetadata(options?.fallback, options);
  if (!read || !metadata?.ptc) return metadata;
  // A provider can replay an old result. Only a matching private ACK authorizes detail rows.
  const { durationMs, status, opCount, traces, omittedTraces } = metadata.ptc;
  const count = opCount ?? (traces && traces.length + (omittedTraces ?? 0));
  if (durationMs === undefined && status === undefined && count === undefined) return undefined;
  return {
    ptc: {
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(count !== undefined ? { opCount: count } : {}),
    },
  };
});
