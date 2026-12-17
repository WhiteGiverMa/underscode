/* oxlint-disable effecttsgo/node-builtin-import -- Verify audit file identity on the same handle as the bounded read. */

import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { hashToolInput } from "@t3tools/provider-core/server/McpProviderSessions";
import {
  codeEngineSource,
  type ManagedTraceReader,
  resolveCodeEngineMetadata,
} from "@t3tools/provider-core/server/managedCodeEngine";
import { isCodeEngineServer } from "@t3tools/shared/toolActivity";
import { extractCodeEnginePtcMetadata, extractMcpToolResultMeta } from "@t3tools/shared/toolOutput";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

const CODE_ENGINE_EXEC_TOOL_PATTERN = /^(?:exec|vm_exec)$/i;

const PTC_HEADER_PATTERN =
  /^\s*\[ptc\s+(ok|(?:compile|runtime|timeout|canceled)\s+error)\s*\|\s*(\d+)\s+(?:host\s+)?ops\s*\|\s*(\d+)ms(?:\s*\|[^\]]*)?\]/i;

const DEFAULT_MAX_TAIL_BYTES = 512 * 1024;
const CLOCK_SKEW_MS = 2_000;

export interface PtcOutputTelemetryHeader {
  readonly statusKind: "ok" | "error";
  readonly hostOps: number;
  readonly durationMs: number;
}

export interface ResolveCodeEnginePtcMetadataInput {
  readonly invocationId?: string | undefined;
  readonly toolMeta?: unknown;
  readonly signal?: AbortSignal;
  readonly cwd?: string | null | undefined;
  readonly startedAtMs?: number | undefined;
  readonly completedAtMs?: number | undefined;
  readonly callKey?: string | undefined;
  readonly mcpIdentity?:
    | {
        readonly server: string;
        readonly tool: string;
      }
    | undefined;
  readonly status?: string | undefined;
  readonly input?: unknown;
  readonly rawOutput?: unknown;
  readonly content?: unknown;
}

export interface CodeEnginePtcBackfillStoreOptions {
  readonly logFilePaths?: ReadonlyArray<string> | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly maxTailBytes?: number | undefined;
  readonly maxCachedCalls?: number | undefined;
}

export interface CodeEnginePtcBackfillStore {
  readonly resolveMetadata: (
    params: ResolveCodeEnginePtcMetadataInput,
  ) => Promise<Record<string, unknown> | undefined>;
}

export const acpToolDetails = Effect.fn("CodeEngine.acpToolDetails")(function* (
  store: CodeEnginePtcBackfillStore,
  reader: ManagedTraceReader | undefined,
  params: ResolveCodeEnginePtcMetadataInput & { callKey: string },
) {
  const identity = params.mcpIdentity;
  if (reader) {
    const source = { toolSource: codeEngineSource };
    if (
      !isCodeEngineExecIdentity(identity) ||
      (params.status !== "completed" && params.status !== "failed")
    )
      return source;
    const result = asRecord(params.rawOutput)?.result ?? params.rawOutput;
    const metadata = yield* resolveCodeEngineMetadata(
      reader,
      params.callKey,
      {
        _meta: asRecord(result)?._meta ?? params.toolMeta,
        content: result,
        structuredContent: asRecord(result)?.structuredContent,
      },
      { fallback: params.content },
    );
    return metadata ? { ...source, metadata: { ...metadata } } : source;
  }
  const metadata = yield* Effect.promise((signal) =>
    store.resolveMetadata({ ...params, signal }),
  ).pipe(Effect.timeoutOption("250 millis"), Effect.map(Option.getOrUndefined));
  return metadata ? { metadata } : {};
});

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function extractDirectMcpMetadata(rawOutput: unknown): Record<string, unknown> | undefined {
  const record = asRecord(rawOutput);
  const result = asRecord(record?.result) ?? record;
  const metadata = extractMcpToolResultMeta(result);
  return metadata === undefined ? undefined : { ...metadata };
}

function extractTextPreview(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    const parts = value
      .map((item) => extractTextPreview(item))
      .filter((item): item is string => typeof item === "string" && item.length > 0);
    return parts.length > 0 ? parts.join("\n") : undefined;
  }
  const record = asRecord(value);
  if (record === undefined) {
    return undefined;
  }
  for (const key of ["text", "content", "output", "stdout", "message", "result"]) {
    if (key in record) {
      const extracted = extractTextPreview(record[key]);
      if (extracted !== undefined && extracted.length > 0) {
        return extracted;
      }
    }
  }
  return undefined;
}

export function isCodeEngineExecIdentity(
  identity: { readonly server: string; readonly tool: string } | undefined,
): boolean {
  if (identity === undefined) {
    return false;
  }
  return (
    isCodeEngineServer(identity.server.trim()) &&
    CODE_ENGINE_EXEC_TOOL_PATTERN.test(identity.tool.trim())
  );
}

export function parsePtcOutputTelemetryHeader(
  rawOutput: unknown,
): PtcOutputTelemetryHeader | undefined {
  const text = extractTextPreview(rawOutput);
  if (text === undefined) {
    return undefined;
  }
  const match = PTC_HEADER_PATTERN.exec(text);
  if (!match) {
    return undefined;
  }
  const kindRaw = (match[1] ?? "").trim().toLowerCase();
  const hostOps = Number.parseInt(match[2] ?? "", 10);
  const durationMs = Number.parseInt(match[3] ?? "", 10);
  if (!Number.isFinite(hostOps) || hostOps < 0 || !Number.isFinite(durationMs) || durationMs < 0) {
    return undefined;
  }
  return {
    statusKind: kindRaw === "ok" ? "ok" : "error",
    hostOps,
    durationMs,
  };
}

function comparableCwd(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  if (/^[a-z]:[\\/]/iu.test(value))
    return NodePath.win32.normalize(value).replace(/\\$/u, "").toLowerCase();
  return value.startsWith("/")
    ? NodePath.posix.normalize(value).replace(/(.)\/$/u, "$1")
    : undefined;
}

export function discoverCodeEngineExecutionLogPaths(
  options: {
    readonly explicitPaths?: ReadonlyArray<string> | undefined;
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  } = {},
): ReadonlyArray<string> {
  const override = options.env?.T3_CODE_ENGINE_AUDIT_LOG_PATH?.trim();
  const dataDir = options.env?.MCPLEX_DATA_DIR?.trim();
  const paths =
    options.explicitPaths ??
    (override ? [override] : dataDir ? [NodePath.join(dataDir, "logs", "executions.jsonl")] : []);
  return [
    ...new Set(
      paths.filter((path) => NodePath.isAbsolute(path)).map((path) => NodePath.resolve(path)),
    ),
  ];
}

async function readRecentAuditEntries(
  filePath: string,
  maxTailBytes: number,
): Promise<ReadonlyArray<Record<string, unknown>>> {
  let handle: NodeFSP.FileHandle | undefined;
  try {
    const expected = await NodeFSP.lstat(filePath);
    if (!expected.isFile() || (process.getuid && expected.uid !== process.getuid())) return [];
    if ((await NodeFSP.realpath(filePath)) !== filePath) return [];
    handle = await NodeFSP.open(
      filePath,
      NodeFS.constants.O_RDONLY |
        (NodeFS.constants.O_NOFOLLOW ?? 0) |
        (NodeFS.constants.O_NONBLOCK ?? 0),
    );
    const stat = await handle.stat();
    if (
      !stat.isFile() ||
      stat.dev !== expected.dev ||
      stat.ino !== expected.ino ||
      stat.size <= 0
    ) {
      return [];
    }
    const readBytes = Math.min(stat.size, maxTailBytes);
    const startOffset = Math.max(0, stat.size - readBytes);
    const buffer = Buffer.allocUnsafe(readBytes);
    const { bytesRead } = await handle.read(buffer, 0, readBytes, startOffset);
    if (bytesRead <= 0) {
      return [];
    }
    let text = buffer.subarray(0, bytesRead).toString("utf8");
    if (startOffset > 0) {
      const firstNewline = text.indexOf("\n");
      if (firstNewline === -1) {
        return [];
      }
      text = text.slice(firstNewline + 1);
    }
    const entries: Record<string, unknown>[] = [];
    for (const rawLine of text.split("\n")) {
      const line = rawLine.trim();
      if (line.length === 0) continue;
      try {
        const parsed = JSON.parse(line) as unknown;
        if (asRecord(parsed) !== undefined) {
          entries.push(parsed as Record<string, unknown>);
        }
      } catch {
        // Ignore truncated or malformed lines.
      }
    }
    return entries;
  } catch {
    return [];
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function invocationIdentity(params: ResolveCodeEnginePtcMetadataInput): string | undefined | null {
  const output = asRecord(params.rawOutput);
  const result = asRecord(output?.result) ?? output;
  const ids = new Set<unknown>([params.invocationId]);
  for (const source of [asRecord(params.toolMeta), asRecord(result?._meta), result]) {
    const ptc = asRecord(source?.ptc);
    for (const id of [
      source?.invocationId,
      source?.executionId,
      ptc?.invocationId,
      ptc?.executionId,
      ptc?.id,
    ]) {
      if (id !== undefined) ids.add(id);
    }
  }
  ids.delete(undefined);
  if (ids.size === 0) return undefined;
  const id = ids.values().next().value;
  return ids.size === 1 && typeof id === "string" && id.trim().length > 0 ? id : null;
}

function auditMatcher(
  params: ResolveCodeEnginePtcMetadataInput,
  invocationId: string | undefined,
  header: PtcOutputTelemetryHeader | undefined,
): ((entry: Record<string, unknown>) => boolean) | undefined {
  const input = asRecord(params.input);
  const cwd = comparableCwd(params.cwd ?? input?.cwd);
  if (
    (params.cwd != null && cwd === undefined) ||
    (input?.cwd !== undefined && comparableCwd(input.cwd) !== cwd)
  )
    return undefined;
  const failed = params.status === "failed";
  if (header && (header.statusKind === "error") !== failed) return undefined;
  const result = extractTextPreview(params.rawOutput)?.replace(/\r\n/g, "\n");
  const actual =
    header === undefined
      ? result
      : result?.replace(PTC_HEADER_PATTERN, "").replace(/^\n+(?:Result:\n|Error: )?/u, "");
  const start = params.startedAtMs;
  const end = params.completedAtMs ?? start;
  if (
    invocationId === undefined &&
    (cwd === undefined ||
      !actual?.trim() ||
      start === undefined ||
      end === undefined ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      end < start ||
      !input ||
      typeof input.code !== "string" ||
      !input.code.trim())
  )
    return undefined;
  const digest = input === undefined ? undefined : inputDigest(input);
  return (entry) => {
    if (entry.cwd !== undefined && (cwd === undefined || comparableCwd(entry.cwd) !== cwd))
      return false;
    if (entry.code !== undefined && input?.code !== undefined && entry.code !== input.code)
      return false;
    if (entry.title !== undefined && input?.title !== undefined && entry.title !== input.title)
      return false;
    if (typeof entry.status !== "string") return false;
    if (
      failed
        ? !["runtime_error", "compile_error", "timeout", "canceled"].includes(entry.status)
        : entry.status !== "ok" && entry.status !== "partial_op_error"
    )
      return false;
    if (
      header &&
      ((entry.hostOps !== undefined && entry.hostOps !== header.hostOps) ||
        (entry.durationMs !== undefined && entry.durationMs !== header.durationMs))
    )
      return false;
    const expected = failed ? (entry.errorMessage ?? entry.resultPreview) : entry.resultPreview;
    if (
      expected !== undefined &&
      (typeof expected !== "string" || expected.replace(/\r\n/g, "\n") !== actual)
    )
      return false;
    const recorded = asRecord(entry.input) ?? asRecord(entry.arguments);
    if (
      digest !== undefined &&
      ((entry.inputHash !== undefined && digest !== entry.inputHash) ||
        (recorded && inputDigest(recorded) !== digest))
    )
      return false;
    if (invocationId !== undefined) return true;

    // Code alone cannot prove which payloads the caller supplied.
    const timestamp = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
    return (
      entry.cwd !== undefined &&
      expected !== undefined &&
      digest !== undefined &&
      (entry.inputHash !== undefined || recorded !== undefined) &&
      start !== undefined &&
      end !== undefined &&
      timestamp >= start - CLOCK_SKEW_MS &&
      timestamp <= end + CLOCK_SKEW_MS
    );
  };
}

function inputDigest(input: Record<string, unknown>): string | undefined {
  try {
    return hashToolInput(input);
  } catch {
    return undefined;
  }
}

function sanitizeAuditTraceForMeta(raw: unknown): Record<string, unknown> | undefined {
  const trace = asRecord(raw);
  if (trace === undefined) return undefined;
  const out: Record<string, unknown> = {};
  for (const key of ["seq", "wave", "startMs", "durationMs", "bytes"] as const) {
    const value = trace[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) out[key] = value;
  }
  // Audit targets can be commands, absolute paths or URLs. Keep only MCP tool identifiers.
  for (const key of ["capability", "status"] as const) {
    const value = trace[key];
    if (typeof value === "string" && /^[a-z][\w.-]{0,63}$/iu.test(value)) out[key] = value;
  }
  if (
    trace.capability === "mcp.call" &&
    typeof trace.target === "string" &&
    /^[\w-]{1,64}\/[\w.-]{1,96}$/u.test(trace.target)
  )
    out.target = trace.target;
  return Object.keys(out).length ? out : undefined;
}

function buildMetadataFromAuditEntry(
  entry: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const rawTraces = Array.isArray(entry.traces) ? entry.traces : [];
  const sanitizedTraces = rawTraces
    .map((trace) => sanitizeAuditTraceForMeta(trace))
    .filter((trace): trace is Record<string, unknown> => trace !== undefined);
  const hostOps =
    typeof entry.hostOps === "number" && Number.isFinite(entry.hostOps) && entry.hostOps >= 0
      ? entry.hostOps
      : rawTraces.length;
  const omittedTraces = Math.max(0, hostOps - sanitizedTraces.length);
  const durationMs =
    typeof entry.durationMs === "number" &&
    Number.isFinite(entry.durationMs) &&
    entry.durationMs >= 0
      ? entry.durationMs
      : undefined;

  const extracted = extractMcpToolResultMeta({
    _meta: {
      ptc: {
        ...(durationMs === undefined ? {} : { durationMs }),
        traces: sanitizedTraces,
        ...(omittedTraces > 0 ? { omittedTraces } : {}),
      },
    },
  });
  return extracted === undefined ? undefined : { ...extracted };
}

export function createCodeEnginePtcBackfillStore(
  options: CodeEnginePtcBackfillStoreOptions = {},
): CodeEnginePtcBackfillStore {
  const logPaths = discoverCodeEngineExecutionLogPaths({
    explicitPaths: options.logFilePaths,
    env: options.env,
  });
  const maxTailBytes = Math.min(
    options.maxTailBytes ?? DEFAULT_MAX_TAIL_BYTES,
    DEFAULT_MAX_TAIL_BYTES,
  );
  const claims = new Map<string, string>();
  return {
    async resolveMetadata(params) {
      if (params.status !== "completed" && params.status !== "failed") return undefined;
      const direct = extractDirectMcpMetadata(params.rawOutput);
      if (direct !== undefined) return direct;
      if (!isCodeEngineExecIdentity(params.mcpIdentity)) return undefined;
      const header = parsePtcOutputTelemetryHeader(params.rawOutput);
      if (header?.hostOps === 0) return { ptc: { durationMs: header.durationMs, traces: [] } };
      if (logPaths.length === 0) {
        const meta = extractCodeEnginePtcMetadata(
          asRecord(params.rawOutput)?.result ?? params.rawOutput,
        );
        return meta && { ...meta };
      }
      const invocationId = invocationIdentity(params);
      if (invocationId === null) return undefined;
      const matches = auditMatcher(params, invocationId, header);
      if (matches === undefined) return undefined;
      let match: Record<string, unknown> | undefined;
      for (const path of logPaths) {
        const entries = await readRecentAuditEntries(path, maxTailBytes);
        if (params.signal?.aborted) return undefined;
        for (const entry of entries) {
          if (
            invocationId !== undefined &&
            (entry.invocationId ?? entry.executionId ?? entry.id) !== invocationId
          )
            continue;
          if (!matches(entry)) {
            if (invocationId !== undefined) return undefined;
            continue;
          }
          if (match !== undefined) return undefined;
          match = entry;
        }
      }
      if (match === undefined || params.signal?.aborted) return undefined;
      const entryId = match.invocationId ?? match.executionId ?? match.id;
      if (typeof entryId !== "string" || !entryId.trim()) return undefined;
      const owner = claims.get(entryId);
      if (owner !== undefined && owner !== params.callKey) return undefined;
      const metadata = buildMetadataFromAuditEntry(match);
      if (metadata !== undefined && params.callKey) {
        claims.set(entryId, params.callKey);
        if (claims.size > (options.maxCachedCalls ?? 1024)) {
          const first = claims.keys().next().value;
          if (first !== undefined) claims.delete(first);
        }
      }
      return metadata;
    },
  };
}
