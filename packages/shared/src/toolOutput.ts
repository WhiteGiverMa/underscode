import {
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts";
import * as Predicate from "effect/Predicate";

import { splitsSurrogatePair } from "./assistantCitations.ts";
import {
  HTML_RENDER_TOOL_NAME,
  readHtmlRenderReference,
  type HtmlRenderReference,
} from "./htmlRender.ts";
import {
  claudeMcpToolName,
  MCP_APP_OUTPUT_KEY,
  readMcpAppReference,
  type McpAppReference,
} from "./mcpApp.ts";
import { resolveT3McpToolId } from "./t3McpToolPresentation.ts";

export const SEND_TO_USER_TOOL_NAME = "send_to_user";
// 4,000 UTF-16 units stay inside MAX_PARSED_BYTES even as 3-byte characters.
export const SEND_TO_USER_MAX_LENGTH = 4_000;
export const POKE_USER_TOOL_NAME = "poke_user";
export const POKE_USER_MAX_LENGTH = 500;

const MAX_PARSED_BYTES = 16_384;
const MAX_METADATA_BYTES = 8_192;
const MAX_ID_LENGTH = 256;
const MAX_THREADS = 100;
const MAX_PULL_REQUEST_ITEMS = 100;
const MAX_CONTENT_BLOCKS = 32;
const MAX_ENVELOPE_DEPTH = 4;
const MAX_ENVELOPE_NODES = 128;
const encoder = new TextEncoder();
// Antigravity's terminal tool prefixes an `acp-mcp-call` result's stdout with timestamps and exit status.
const TERMINAL_OUTPUT_MARKER = "\nCommand output:\n";

interface ResultReadBudget {
  remainingBytes: number;
  remainingNodes: number;
  exceeded: boolean;
}

interface ResultEnvelope {
  data?: Record<PropertyKey, unknown>;
  failed: boolean;
}

interface CompactToolOutput {
  isError?: true;
  threadId?: string;
  messageId?: string;
  taskId?: string;
  scheduledTaskId?: string;
  status?: "rolled_back";
  htmlRender?: HtmlRenderReference;
  [MCP_APP_OUTPUT_KEY]?: McpAppReference;
  thread?: { threadId: string; title?: string; link?: string };
  threads?: Array<{ threadId?: string; status?: "rolled_back" }>;
  linkedCount?: number;
  unlinkedCount?: number;
  created?: boolean;
  state?: "open" | "closed" | "merged";
  guides?: Array<{ outcome: "started" | "running" | "failed" }>;
  checks?: Array<{ rerun: boolean }>;
  sentMessage?: string;
  delivered?: boolean;
  reason?: "muted_by_user";
}

function readResult(value: unknown, budget: ResultReadBudget, depth = 0): ResultEnvelope {
  if (depth > MAX_ENVELOPE_DEPTH || budget.remainingNodes-- <= 0) {
    budget.exceeded = true;
    return { failed: false };
  }
  if (typeof value === "string") {
    if (value.length > budget.remainingBytes) {
      budget.exceeded = true;
      return { failed: false };
    }
    const bytes = encoder.encode(value).byteLength;
    if (bytes > budget.remainingBytes) {
      budget.exceeded = true;
      return { failed: false };
    }
    budget.remainingBytes -= bytes;
    try {
      return readResult(JSON.parse(value), budget, depth + 1);
    } catch {
      return { failed: false };
    }
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_CONTENT_BLOCKS) {
      budget.exceeded = true;
      return { failed: false };
    }
    let data: ResultEnvelope["data"];
    let failed = false;
    for (const block of value) {
      const text = Predicate.isObject(block) ? block.text : undefined;
      const result = readResult(
        Predicate.isObject(text) ? (text.text ?? text) : text,
        budget,
        depth + 1,
      );
      data ??= result.data;
      failed ||= result.failed;
      if (budget.exceeded) break;
    }
    return { ...(data === undefined ? {} : { data }), failed };
  }
  if (!Predicate.isObject(value)) return { failed: false };
  const failed =
    value.isError === true ||
    value.is_error === true ||
    value._tag === "OrchestratorMcpFailure" ||
    value.error != null;
  const terminal = typeof value.output === "string" ? value.output : "";
  const marker = terminal.indexOf(TERMINAL_OUTPUT_MARKER);
  const content =
    value.structuredContent ??
    value.content ??
    (marker === -1 ? undefined : terminal.slice(marker + TERMINAL_OUTPUT_MARKER.length));
  if (content !== undefined) {
    const nested = readResult(content, budget, depth + 1);
    return { ...nested, failed: failed || nested.failed };
  }
  return { data: value, failed };
}

function boundedId(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > MAX_ID_LENGTH || value.trim() === "") {
    return undefined;
  }
  return Array.from(value).join("");
}

// All or nothing: a partial list would make the summary report wrong counts.
function readEntries<T>(
  value: unknown,
  read: (entry: { readonly [key: string]: unknown }) => T | undefined,
): T[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_PULL_REQUEST_ITEMS) return undefined;
  const entries: T[] = [];
  for (const entry of value) {
    const compact = Predicate.isObject(entry) ? read(entry) : undefined;
    if (compact === undefined) return undefined;
    entries.push(compact);
  }
  return entries;
}

export function compactDynamicToolOutput(
  value: unknown,
  toolName?: string | null,
): CompactToolOutput | undefined {
  const readsThread = resolveT3McpToolId(toolName) === "t3_thread_read";
  const budget: ResultReadBudget = {
    // Thread-read pages can exceed the generic envelope budget before JSON escaping.
    remainingBytes: readsThread ? 128 * 1024 : MAX_PARSED_BYTES,
    remainingNodes: MAX_ENVELOPE_NODES,
    exceeded: false,
  };
  const result = readResult(value, budget);
  const output: CompactToolOutput = result.failed ? { isError: true } : {};
  const data = budget.exceeded ? undefined : result.data;
  if (data !== undefined) {
    for (const key of ["threadId", "messageId", "taskId", "scheduledTaskId"] as const) {
      const id = boundedId(data[key]);
      if (id !== undefined) output[key] = id;
    }
    if (data.status === "rolled_back") output.status = "rolled_back";
    for (const key of ["linkedCount", "unlinkedCount"] as const) {
      const count = data[key];
      if (typeof count === "number" && Number.isSafeInteger(count)) output[key] = count;
    }
    if (typeof data.created === "boolean") output.created = data.created;
    if (data.state === "open" || data.state === "closed" || data.state === "merged") {
      output.state = data.state;
    }
    const guides = readEntries(data.guides, (entry) =>
      entry.outcome === "started" || entry.outcome === "running" || entry.outcome === "failed"
        ? ({ outcome: entry.outcome } as const)
        : undefined,
    );
    if (guides !== undefined) output.guides = guides;
    const checks = readEntries(data.checks, (entry) =>
      typeof entry.rerun === "boolean" ? { rerun: entry.rerun } : undefined,
    );
    if (checks !== undefined) output.checks = checks;
    if (
      typeof data.sentMessage === "string" &&
      data.sentMessage.trim() !== "" &&
      data.sentMessage.length <= SEND_TO_USER_MAX_LENGTH
    ) {
      output.sentMessage = data.sentMessage;
    }
    if (typeof data.delivered === "boolean") {
      output.delivered = data.delivered;
      if (data.reason === "muted_by_user") {
        output.reason = "muted_by_user";
      }
    }
    const htmlRender = readHtmlRenderReference(data.htmlRender);
    if (htmlRender !== undefined) output.htmlRender = htmlRender;
    const mcpApp = readMcpAppReference(data[MCP_APP_OUTPUT_KEY]);
    if (mcpApp !== undefined) output[MCP_APP_OUTPUT_KEY] = mcpApp;
    const thread = Predicate.isObject(data.thread) ? data.thread : undefined;
    const nestedThreadId = boundedId(thread?.threadId);
    if (nestedThreadId !== undefined) {
      output.thread = { threadId: nestedThreadId };
      if (readsThread && !result.failed && thread !== undefined) {
        const title = typeof thread.title === "string" ? thread.title.trim() : "";
        if (title.length > 0 && title.length <= 1024) output.thread.title = title;
        if (typeof thread.link === "string" && thread.link.length <= 2048) {
          output.thread.link = thread.link;
        }
      }
    }

    if (Array.isArray(data.threads)) {
      let complete = data.threads.length <= MAX_THREADS;
      const threads: NonNullable<CompactToolOutput["threads"]> = [];
      if (complete) {
        for (const entry of data.threads) {
          if (!Predicate.isObject(entry)) {
            complete = false;
            break;
          }
          const threadId = boundedId(entry.threadId);
          const rolledBack = entry.status === "rolled_back";
          if (threadId === undefined && !rolledBack) {
            complete = false;
            break;
          }
          threads.push({
            ...(threadId === undefined ? {} : { threadId }),
            ...(rolledBack ? { status: "rolled_back" as const } : {}),
          });
        }
      }
      if (complete) output.threads = threads;
      else {
        // Partial batches or top-level ids make the summary parser report a false creation count.
        delete output.threadId;
        delete output.status;
      }
    }
  }
  const oversized = () => encoder.encode(JSON.stringify(output)).byteLength > MAX_METADATA_BYTES;
  if (oversized()) {
    delete output.threads;
    delete output.threadId;
    delete output.status;
    delete output.guides;
    delete output.checks;
  }
  const app = output[MCP_APP_OUTPUT_KEY];
  if (app?.csp !== undefined && oversized()) {
    const { csp: _csp, ...rest } = app;
    output[MCP_APP_OUTPUT_KEY] = rest;
  }
  if (oversized()) delete output[MCP_APP_OUTPUT_KEY];
  if (readsThread && output.thread && oversized()) {
    output.thread = { threadId: output.thread.threadId };
  }
  return Object.keys(output).length === 0 ? undefined : output;
}

// OpenCode 2 Code Mode reports a script's nested T3 tool calls as one item with the script's result.
const OPENCODE_CODE_MODE_TOOL_NAME = "execute";

export function htmlRenderFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): HtmlRenderReference | undefined {
  if (
    item.toolName !== OPENCODE_CODE_MODE_TOOL_NAME &&
    resolveT3McpToolId(item.toolName) !== HTML_RENDER_TOOL_NAME
  ) {
    return undefined;
  }
  const output = compactDynamicToolOutput(item.output);
  return output?.isError ? undefined : output?.htmlRender;
}

/** The text `send_to_user` showed the user, which clients render as the agent's own words. */
export function sentMessageFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): string | undefined {
  if (
    item.toolName !== OPENCODE_CODE_MODE_TOOL_NAME &&
    resolveT3McpToolId(item.toolName) !== SEND_TO_USER_TOOL_NAME
  ) {
    return undefined;
  }
  const output = compactDynamicToolOutput(item.output);
  return output?.isError ? undefined : output?.sentMessage;
}

/** The thread-owned file `preview_recording_stop` stored for the agent. */
export function previewRecordingIdFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): string | undefined {
  if (resolveT3McpToolId(item.toolName) !== "preview_recording_stop") return undefined;
  const budget: ResultReadBudget = {
    remainingBytes: MAX_PARSED_BYTES,
    remainingNodes: MAX_ENVELOPE_NODES,
    exceeded: false,
  };
  const result = readResult(item.output, budget);
  return result.failed || budget.exceeded ? undefined : boundedId(result.data?.id);
}

/**
 * Compact structured result a T3 MCP tool carries on its turn item.
 * Preserves every metadata field clients, summaries, and attachment retention read.
 */
export function compactT3McpToolOutput(
  toolName: string | null | undefined,
  value: unknown,
): Record<string, unknown> | undefined {
  const resolved = resolveT3McpToolId(toolName);
  if (resolved === null) return undefined;
  const compact = compactDynamicToolOutput(value, resolved);
  if (resolved === "preview_recording_stop" && !compact?.isError) {
    const recordingId = previewRecordingIdFromToolItem({ toolName: resolved, output: value });
    if (recordingId !== undefined) {
      return { ...compact, id: recordingId };
    }
  }
  return compact === undefined ? undefined : { ...compact };
}

/** Accept app references only when server and tool match the item, so tools cannot impersonate another app source. */
export function mcpAppFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): McpAppReference | undefined {
  // Valid MCP app tool names always carry a server qualifier (`server.tool` or `mcp__server__tool`).
  const toolName = item.toolName;
  if (
    item.output == null ||
    !toolName ||
    (!toolName.includes(".") && !toolName.startsWith("mcp__"))
  ) {
    return undefined;
  }
  const app = compactDynamicToolOutput(item.output)?.[MCP_APP_OUTPUT_KEY];
  return app !== undefined &&
    (toolName === `${app.server}.${app.tool}` ||
      toolName === claudeMcpToolName(app.server, app.tool))
    ? app
    : undefined;
}

// A superset of every needle below, so most outputs are rejected by this single scan.
const FAILURE_HINT =
  /enoent|no such|no files found|not found|commandnotfound|not recognized|cannot (?:find path|be found)|exit/i;

/** Some providers report completion even when command output describes a failure. */
export function toolOutputIndicatesFailure(text: string): boolean {
  return (
    FAILURE_HINT.test(text) &&
    (/file not found|no files found|enoent|no such file|commandnotfoundexception|command not found|is not recognized as the name of a cmdlet|a parameter cannot be found that matches parameter name/i.test(
      text,
    ) ||
      (/cannot find path/i.test(text) && /because it does not exist/i.test(text)) ||
      (/is not recognized/i.test(text) && /the term '/i.test(text)) ||
      /exit(?:ed)? with exit code\s+[1-9]\d*/i.test(text) ||
      /^[ \t]*(?:(?:command|process)[ \t]+)?exit(?:ed)? with code[ \t]+[1-9]\d*\.?[ \t]*\r?$/im.test(
        text,
      ) ||
      /exit code\s*[:\s]\s*[1-9]\d*\b/i.test(text))
  );
}

/** Whether a command failed. A reported exit code outranks text in its output. */
export function commandIndicatesFailure(command: {
  readonly exitCode?: number | undefined;
  readonly outputIndicatesFailure?: boolean | undefined;
  readonly output?: string | undefined;
}): boolean {
  if (command.exitCode !== undefined) return command.exitCode !== 0;
  const output = command.output ?? "";
  // Exit markers print last, so check the tail as well as the head.
  return (
    command.outputIndicatesFailure === true ||
    toolOutputIndicatesFailure(output.slice(0, 32_768)) ||
    (output.length > 32_768 && toolOutputIndicatesFailure(output.slice(-32_768)))
  );
}

export interface ToolOutputImage {
  readonly mimeType: string;
  readonly data?: string;
}

/** Raster types only, so agent SVG/HTML cannot be served inline. */
export function readToolOutputImage(block: unknown): ToolOutputImage | null {
  if (!Predicate.isObject(block) || block.type !== "image") return null;
  const source = Predicate.isObject(block.source) ? block.source : undefined;
  if (source !== undefined && source.type !== "base64") return null;
  const mimeType = source === undefined ? block.mimeType : source.media_type;
  const data = source === undefined ? block.data : source.data;
  if (typeof mimeType !== "string" || !isProviderSendTurnSupportedImageMimeType(mimeType)) {
    return null;
  }
  const image = { mimeType: mimeType.toLowerCase() };
  return typeof data === "string" ? { ...image, data } : image;
}

function outputBlocks(value: unknown): ReadonlyArray<unknown> {
  if (Array.isArray(value)) return value;
  if (Predicate.isObject(value) && Array.isArray(value.content)) return value.content;
  return [value];
}

export const MAX_TOOL_OUTPUT_IMAGES = 8;

export const MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH =
  Math.ceil(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES / 3) * 4;

export function toolOutputImageBlocks(value: unknown): ReadonlyArray<unknown> {
  const blocks: unknown[] = [];
  for (const block of outputBlocks(value)) {
    if (readToolOutputImage(block) === null) continue;
    blocks.push(block);
    if (blocks.length === MAX_TOOL_OUTPUT_IMAGES) break;
  }
  return blocks;
}

/** Order defines the shared tool-output-image asset index. */
export function toolOutputImages(value: unknown): ReadonlyArray<ToolOutputImage> {
  return toolOutputImageBlocks(value).flatMap((block) => readToolOutputImage(block) ?? []);
}

export const MAX_PTC_TRACES = 200;
const MAX_PTC_TRACE_STRING_CHARS = 256;
const MAX_PTC_TRACE_INPUT_KEYS = 16;
const MAX_PTC_TRACE_INPUT_ITEMS = 12;
const MAX_PTC_TRACE_INPUT_DEPTH = 3;
const MAX_PTC_TRACE_INPUT_KEY_CHARS = 80;
const MAX_PTC_METADATA_BYTES = 128 * 1024;
const SENSITIVE_PTC_INPUT_KEY =
  /(?:authorization|auth|cookies?|credentials?|password|passwd|passphrase|secret|token|(?:api|access|private|secret)[-_ ]?key|bearer|__proto__)$/iu;

export type McpToolResultPtcTrace = Readonly<Record<string, unknown>>;

export interface McpToolResultPtcMetadata {
  readonly durationMs?: number;
  readonly traces?: ReadonlyArray<McpToolResultPtcTrace>;
  readonly omittedTraces?: number;
  readonly truncated?: boolean;
  readonly kind?: string;
  readonly error?: string;
  readonly opCount?: number;
  readonly status?: "ok" | "error";
}

export interface McpToolResultMetadata {
  readonly ptc?: McpToolResultPtcMetadata;
}

function finiteNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function safeNonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function boundedPtcTraceText(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_PTC_TRACE_STRING_CHARS
    ? value
    : undefined;
}

function truncatePtcInputText(value: string): string {
  if (value.length <= MAX_PTC_TRACE_STRING_CHARS) return value;
  const end = MAX_PTC_TRACE_STRING_CHARS - 3;
  return `${value.slice(0, splitsSurrogatePair(value, end) ? end - 1 : end)}...`;
}

function compactPtcTraceInputValue(value: unknown, depth: number): unknown {
  if (value === null || value === undefined || depth > MAX_PTC_TRACE_INPUT_DEPTH + 1) {
    return undefined;
  }
  if (typeof value === "string") {
    return truncatePtcInputText(value);
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (Array.isArray(value)) {
    if (depth > MAX_PTC_TRACE_INPUT_DEPTH) {
      return value.length;
    }
    const items: unknown[] = [];
    for (const item of value.slice(0, MAX_PTC_TRACE_INPUT_ITEMS)) {
      const compacted = compactPtcTraceInputValue(item, depth + 1);
      if (compacted !== undefined) {
        items.push(compacted);
      }
    }
    return items;
  }
  if (Predicate.isObject(value)) {
    if (depth > MAX_PTC_TRACE_INPUT_DEPTH) {
      return undefined;
    }
    return compactPtcTraceInputRecord(value, depth);
  }
  return undefined;
}

function compactPtcTraceInputRecord(
  value: unknown,
  depth = 0,
): Record<string, unknown> | undefined {
  if (!Predicate.isObject(value) || Array.isArray(value) || depth > MAX_PTC_TRACE_INPUT_DEPTH) {
    return undefined;
  }
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const key of Object.keys(value)) {
    if (
      key.length === 0 ||
      key.length > MAX_PTC_TRACE_INPUT_KEY_CHARS ||
      SENSITIVE_PTC_INPUT_KEY.test(key.trim())
    ) {
      continue;
    }
    const compacted = compactPtcTraceInputValue(value[key], depth + 1);
    if (compacted === undefined) {
      continue;
    }
    out[key] = compacted;
    count += 1;
    if (count >= MAX_PTC_TRACE_INPUT_KEYS) {
      break;
    }
  }
  return count === 0 ? undefined : out;
}

function compactPtcTrace(value: unknown): McpToolResultPtcTrace | undefined {
  if (!Predicate.isObject(value)) return undefined;
  const trace: Record<string, unknown> = {};
  for (const key of [
    "seq",
    "wave",
    "startMs",
    "durationMs",
    "bytes",
    "startLine",
    "endLine",
    "contentBytes",
  ] as const) {
    const number = finiteNonNegativeNumber(value[key]);
    if (number !== undefined) trace[key] = number;
  }
  if (typeof value.exitCode === "number" && Number.isSafeInteger(value.exitCode))
    trace.exitCode = value.exitCode;
  for (const key of [
    "capability",
    "target",
    "status",
    "shell",
    "cwd",
    "kind",
    "error",
    "server",
    "tool",
    "program",
    "taskName",
    "taskStatus",
  ] as const) {
    const text = boundedPtcTraceText(value[key]);
    if (text !== undefined) trace[key] = text;
  }
  const input = compactPtcTraceInputRecord(value.input);
  if (input !== undefined) {
    trace.input = input;
  }
  return Object.keys(trace).length === 0 ? undefined : trace;
}

/**
 * Extract the bounded, display-safe subset of MCP result metadata T3 retains.
 * Unknown `_meta` keys and arbitrary nested values never cross the provider boundary.
 */
export function extractMcpToolResultMeta(result: unknown): McpToolResultMetadata | undefined {
  if (!Predicate.isObject(result) || !Predicate.isObject(result._meta)) return undefined;
  return compactToolResultPtcMetadata(result._meta.ptc);
}

export function compactToolResultPtcMetadata(rawPtc: unknown, hasError = false) {
  if (!Predicate.isObject(rawPtc)) return undefined;

  const ptc: {
    durationMs?: number;
    traces?: Array<McpToolResultPtcTrace>;
    omittedTraces?: number;
    truncated?: boolean;
    kind?: string;
    error?: string;
    opCount?: number;
    status?: "ok" | "error";
  } = {};
  const durationMs = finiteNonNegativeNumber(rawPtc.durationMs);
  if (durationMs !== undefined) ptc.durationMs = durationMs;
  const opCount = safeNonNegativeInteger(rawPtc.opCount);
  if (opCount !== undefined) ptc.opCount = opCount;
  if (rawPtc.status === "ok" || rawPtc.status === "error") {
    ptc.status = rawPtc.status;
  }
  if (typeof rawPtc.truncated === "boolean") ptc.truncated = rawPtc.truncated;
  for (const key of ["kind", "error"] as const) {
    const text = boundedPtcTraceText(rawPtc[key]);
    if (text !== undefined) ptc[key] = text;
  }

  const reportedOmittedTraces = safeNonNegativeInteger(rawPtc.omittedTraces);
  if (Array.isArray(rawPtc.traces)) {
    const retained = rawPtc.traces.slice(0, MAX_PTC_TRACES);
    ptc.traces = retained.flatMap((trace) => {
      const compact = compactPtcTrace(trace);
      return compact === undefined ? [] : [compact];
    });
    const overflow = Math.max(0, rawPtc.traces.length - MAX_PTC_TRACES);
    if (reportedOmittedTraces !== undefined || overflow > 0) {
      ptc.omittedTraces = Math.min(
        Number.MAX_SAFE_INTEGER,
        (reportedOmittedTraces ?? 0) + overflow,
      );
    }
  } else if (reportedOmittedTraces !== undefined) {
    ptc.omittedTraces = reportedOmittedTraces;
  }

  const metadata = hasError ? { error: true, ptc } : { ptc };
  const oversized = () =>
    encoder.encode(JSON.stringify(metadata)).byteLength > MAX_PTC_METADATA_BYTES;
  if (oversized()) {
    if (ptc.traces !== undefined) {
      ptc.traces = ptc.traces.map(({ input: _omitted, ...rest }) => rest);
    }
    if (ptc.traces !== undefined && oversized()) {
      ptc.omittedTraces = Math.min(
        Number.MAX_SAFE_INTEGER,
        (ptc.omittedTraces ?? 0) + ptc.traces.length,
      );
      delete ptc.traces;
    }
  }
  return Object.keys(ptc).length === 0 ? undefined : metadata;
}

const PTC_TELEMETRY_HEADER_PATTERN = /^\s*\[ptc\s+([^|\]]+)\|([^\]]+)\]/i;
const PTC_OPS_SEGMENT_PATTERN = /^(\d+)\s+(?:host\s+)?ops?$/i;
const PTC_DURATION_SEGMENT_PATTERN = /^(\d+(?:\.\d+)?)\s*(ms|s)$/i;
const MAX_PTC_TEXT_SCAN_CHARS = 512;
const MAX_PTC_TEXT_DEPTH = 8;

export interface ParsedPtcTelemetryHeader {
  readonly status: "ok" | "error";
  readonly opCount?: number;
  readonly durationMs?: number;
}

/**
 * Parse a leading code-engine telemetry header such as `[ptc ok | 4 host ops | 545ms]`
 * or `[ptc runtime error | 1 ops | 9ms]`.
 */
export function parsePtcTelemetryHeader(text: string): ParsedPtcTelemetryHeader | undefined {
  const head = text.slice(0, MAX_PTC_TEXT_SCAN_CHARS);
  const match = PTC_TELEMETRY_HEADER_PATTERN.exec(head);
  if (!match?.[1] || !match[2]) return undefined;
  const rawStatus = match[1].trim().toLowerCase();
  const status: "ok" | "error" = rawStatus === "ok" ? "ok" : "error";
  let opCount: number | undefined;
  let durationMs: number | undefined;
  for (const segment of match[2].split("|")) {
    const trimmed = segment.trim();
    if (!trimmed) continue;
    if (opCount === undefined) {
      const opsMatch = PTC_OPS_SEGMENT_PATTERN.exec(trimmed);
      if (opsMatch?.[1]) {
        const parsedOps = Number(opsMatch[1]);
        if (Number.isSafeInteger(parsedOps) && parsedOps >= 0) {
          opCount = parsedOps;
          continue;
        }
      }
    }
    if (durationMs === undefined) {
      const durationMatch = PTC_DURATION_SEGMENT_PATTERN.exec(trimmed);
      if (durationMatch?.[1] && durationMatch[2]) {
        const parsedDuration = Number(durationMatch[1]);
        if (Number.isFinite(parsedDuration) && parsedDuration >= 0) {
          durationMs =
            durationMatch[2].toLowerCase() === "s"
              ? Math.round(parsedDuration * 1_000)
              : Math.round(parsedDuration);
        }
      }
    }
  }
  if (opCount === undefined && durationMs === undefined) return undefined;
  return {
    status,
    ...(opCount !== undefined ? { opCount } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
}

function extractLeadingMcpText(
  value: unknown,
  mode: "summary" | "trace" = "summary",
  depth = 0,
): string | undefined {
  if (depth > MAX_PTC_TEXT_DEPTH || value == null) return undefined;
  if (typeof value === "string") {
    // A summary can unwrap JSON. A correlation header must start the actual first text block.
    if (mode === "trace") return value;
    const trimmed = value.trimStart();
    if (trimmed.length === 0) return undefined;
    if (
      (trimmed[0] === "[" || trimmed[0] === "{" || trimmed[0] === '"') &&
      !PTC_TELEMETRY_HEADER_PATTERN.test(trimmed) &&
      trimmed.length <= MAX_PTC_METADATA_BYTES
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        const unwrapped = extractLeadingMcpText(parsed, mode, depth + 1);
        if (unwrapped !== undefined) return unwrapped;
      } catch {
        // Not a JSON envelope; fall through to raw text.
      }
    }
    return value;
  }
  if (Array.isArray(value)) {
    for (const block of value.slice(0, MAX_CONTENT_BLOCKS)) {
      const text = extractLeadingMcpText(block, mode, depth + 1);
      if (text !== undefined) return text;
    }
    return undefined;
  }
  if (!Predicate.isObject(value)) return undefined;
  if ((value.type === "text" || value.type === undefined) && typeof value.text === "string") {
    return extractLeadingMcpText(value.text, mode, depth + 1);
  }
  if (Predicate.isObject(value.text) && typeof value.text.text === "string") {
    return extractLeadingMcpText(value.text.text, mode, depth + 1);
  }
  if (value.content !== undefined) {
    const fromContent = extractLeadingMcpText(value.content, mode, depth + 1);
    if (fromContent !== undefined) return fromContent;
  }
  if (value.result !== undefined) {
    const fromResult = extractLeadingMcpText(value.result, mode, depth + 1);
    if (fromResult !== undefined) return fromResult;
  }
  if (value.output !== undefined) return extractLeadingMcpText(value.output, mode, depth + 1);
  return undefined;
}

const PTC_TRACE_HEADER = /^\[ptc [^\]\r\n]*? \| trace:([0-9a-f]{16})(?:\]| \| truncated;)/;
const LEADING_PTC_HEADER_LINE = /^(\[ptc [^\]\r\n]{1,500}\])(?:\r?\n|$)/;

/**
 * Extract a validated leading code-engine `[ptc ...]` correlation/telemetry header line so
 * tail-retaining truncators can keep it intact ahead of `[Earlier output truncated]`.
 */
export function extractLeadingPtcHeaderLine(text: string): string | undefined {
  if (!text.startsWith("[ptc ")) return undefined;
  const match = LEADING_PTC_HEADER_LINE.exec(text.slice(0, MAX_PTC_TEXT_SCAN_CHARS));
  const header = match?.[1];
  if (header === undefined) return undefined;
  return PTC_TRACE_HEADER.test(header) || parsePtcTelemetryHeader(header) !== undefined
    ? header
    : undefined;
}

export interface RetainedTailResult {
  readonly header?: string | undefined;
  readonly tail: string;
}

/**
 * Compute the retained tail when `text` exceeds `limit` chars, preserving any leading
 * `[ptc ...]` header line within `limit` so downstream `trace:<id>` and telemetry parsing
 * survive truncation. Returns `undefined` when `text` already fits or was already bounded
 * within `limit + marker.length` (idempotent across layered truncators).
 */
export function retainTailPreservingPtcHeader(
  text: string,
  limit: number,
  marker: string,
  options?: { readonly stripLeadingLowSurrogate?: boolean },
): RetainedTailResult | undefined {
  if (text.length <= limit) {
    return undefined;
  }
  const stripSurrogate = options?.stripLeadingLowSurrogate ?? true;
  const header = extractLeadingPtcHeaderLine(text);
  const headerPrefix = header !== undefined ? `${header}\n` : "";
  const fullPrefix = `${headerPrefix}${marker}`;
  const alreadyBounded = text.startsWith(fullPrefix);
  if (alreadyBounded && text.length <= limit + marker.length) {
    return undefined;
  }
  if (header !== undefined && limit > headerPrefix.length) {
    const body = alreadyBounded
      ? text.slice(fullPrefix.length)
      : text.slice(header.length).replace(/^\r?\n/, "");
    const tailLimit = limit - headerPrefix.length;
    const rawTail = body.slice(-tailLimit);
    const tail = stripSurrogate ? rawTail.replace(/^[\uDC00-\uDFFF]/u, "") : rawTail;
    return { header, tail };
  }
  const body = alreadyBounded ? text.slice(marker.length) : text;
  const rawTail = body.slice(-limit);
  const tail = stripSurrogate ? rawTail.replace(/^[\uDC00-\uDFFF]/u, "") : rawTail;
  return { tail };
}

export function formatRetainedTail(result: RetainedTailResult, marker: string): string {
  return result.header !== undefined
    ? `${result.header}\n${marker}${result.tail}`
    : `${marker}${result.tail}`;
}

/** Only the leading MCP text block carries the engine's correlation header. */
export function extractCodeEngineTraceId(
  result: unknown,
  fallbackContent?: unknown,
): string | undefined {
  const nested = Predicate.isObject(result) ? result.result : undefined;
  const meta =
    (Predicate.isObject(result) ? result._meta : undefined) ??
    (Predicate.isObject(nested) ? nested._meta : undefined);
  const id =
    Predicate.isObject(meta) && Predicate.isObject(meta.ptc) ? meta.ptc.traceId : undefined;
  if (id !== undefined) return typeof id === "string" && /^[0-9a-f]{16}$/.test(id) ? id : undefined;
  const text =
    extractLeadingMcpText(result, "trace") ?? extractLeadingMcpText(fallbackContent, "trace");
  return text === undefined
    ? undefined
    : PTC_TRACE_HEADER.exec(text.slice(0, MAX_PTC_TEXT_SCAN_CHARS))?.[1];
}

/**
 * Extract bounded PTC summary metadata for a code-engine execution result, preferring
 * structured MCP `_meta.ptc` (or `structuredContent.ptc`) and falling back to the
 * leading `[ptc ...]` telemetry header and optional provider-reported duration.
 */
export function extractCodeEnginePtcMetadata(
  result: unknown,
  options?: { readonly durationMs?: number | null | undefined },
): McpToolResultMetadata | undefined {
  const fromMeta = extractMcpToolResultMeta(result)?.ptc;
  const fromStructured =
    fromMeta === undefined &&
    Predicate.isObject(result) &&
    Predicate.isObject(result.structuredContent) &&
    Predicate.isObject(result.structuredContent.ptc)
      ? extractMcpToolResultMeta({ _meta: { ptc: result.structuredContent.ptc } })?.ptc
      : undefined;
  const base = fromMeta ?? fromStructured;
  const leadingText = extractLeadingMcpText(result);
  const header = leadingText !== undefined ? parsePtcTelemetryHeader(leadingText) : undefined;
  const fallbackDurationMs = finiteNonNegativeNumber(options?.durationMs);

  const durationMs = base?.durationMs ?? header?.durationMs ?? fallbackDurationMs;
  const hasTraces = base?.traces !== undefined && base.traces.length > 0;
  const opCount = base?.opCount ?? (hasTraces ? undefined : header?.opCount);
  const status = base?.status ?? (header?.status === "error" ? "error" : undefined);

  const ptc: McpToolResultPtcMetadata = {
    ...base,
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(opCount !== undefined ? { opCount } : {}),
    ...(status !== undefined ? { status } : {}),
  };

  return Object.keys(ptc).length === 0 ? undefined : { ptc };
}

export function mcpToolResultOutput(result: {
  readonly content?: unknown;
  readonly structuredContent?: unknown;
}): unknown {
  const structuredContent =
    (Array.isArray(result.structuredContent) || Predicate.isObject(result.structuredContent)) &&
    Object.keys(result.structuredContent).length === 0
      ? undefined
      : result.structuredContent;
  if (structuredContent != null && toolOutputImages(result.content).length > 0) {
    return { content: result.content, structuredContent };
  }
  return structuredContent ?? result.content;
}

export function omitToolOutputImageData(value: unknown): unknown {
  const omit = (block: unknown) => {
    const image = readToolOutputImage(block);
    return image?.data === undefined ? block : { type: "image", mimeType: image.mimeType };
  };
  if (Array.isArray(value)) return value.map(omit);
  if (Predicate.isObject(value) && Array.isArray(value.content)) {
    return { ...value, content: value.content.map(omit) };
  }
  return omit(value);
}
