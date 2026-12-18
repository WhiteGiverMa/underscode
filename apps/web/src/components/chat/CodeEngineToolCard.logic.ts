import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { extractCodeEnginePtcMetadata } from "@t3tools/shared/toolOutput";

const MAX_INLINE_PARAM_VALUE_CHARS = 96;

export const EXTERNAL_CALL_CAPABILITIES = new Set(["mcp.call", "tools.call", "host.call"]);
const SAFE_DTO_INPUT_KEYS = [
  "operation",
  "op",
  "server",
  "tool",
  "executable",
  "program",
  "taskName",
  "taskStatus",
  "startLine",
  "endLine",
  "line",
  "lines",
  "lineCount",
  "offset",
  "limit",
  "bytes",
  "contentBytes",
  "byteCount",
  "sizeBytes",
  "exitCode",
] as const;
const PRIMARY_TARGET_PARAM_KEYS = new Set([
  "path",
  "file",
  "from",
  "to",
  "src",
  "dest",
  "target",
  "pattern",
  "command",
  "commands",
  "executable",
  "program",
  "taskName",
  "query",
  "ref",
  "name",
  "key",
  "cwd",
  "args",
]);
const PTC_ANY_HEADER_PATTERN = /^\s*\[ptc\s+[^|\]]+\|[^\]]*\]/i;
const PTC_HEADER_ONLY_PATTERN = /^\s*\[ptc\s+(?:workspace error|[^|\]\r\n]+\|[^\]\r\n]*)\]\s*$/i;
const PTC_OK_HEADER_LINE_PATTERN = /^\s*\[ptc\s+ok\s*\|[^\]]*\](?:\s*(?:\r?\n)+|\s*$)/i;
const PTC_HEADER_TRACE_SEGMENT_PATTERN =
  /^(\s*\[ptc\s+[^\]\r\n]*?)\s*\|\s*trace:[0-9a-f]{16}(?=\s*(?:\]|\|))/i;
const SOLE_RESULT_PREFIX_PATTERN = /^Result:\r?\n/;
const LOGS_AND_RESULT_SPLIT_PATTERN = /^(Logs:\r?\n[\s\S]*?\r?\n\r?\nResult:\r?\n)([\s\S]+)$/;
const MAX_OUTPUT_UNWRAP_DEPTH = 3;
const MAX_ENVELOPE_UNWRAP_CHARS = 2 * 1024 * 1024;
const MAX_PRETTY_JSON_CHARS = 256 * 1024;
const SAFE_TX_PATH_CAPABILITIES = new Set([
  "t.write",
  "t.rename",
  "t.edit",
  "t.rm",
  "t.replace",
  "t.replaceSymbol",
  "t.replaceSpan",
  "t.insertSymbol",
]);

export type TraceStatus = "success" | "error" | "running";

export interface CodeEngineTrace {
  readonly seq: number | null;
  readonly capability: string;
  readonly target: string;
  readonly input: Readonly<Record<string, unknown>> | null;
  readonly startMs: number | null;
  readonly durationMs: number | null;
  readonly status: TraceStatus;
  readonly wave: number | null;
  readonly shell: string | null;
  readonly cwd: string | null;
  readonly kind: string | null;
  readonly error: string | null;
}

export interface CodeEnginePtcMetadata {
  readonly durationMs: number | null;
  readonly traces: ReadonlyArray<CodeEngineTrace>;
  readonly omittedTraces: number;
  readonly truncated?: boolean;
  readonly opCount?: number;
  readonly failed?: boolean;
  readonly kind?: string;
  readonly error?: string;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function numberValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function recordValue(value: unknown): Readonly<Record<string, unknown>> | null {
  if (!isRecord(value)) return null;
  return Object.keys(value).length > 0 ? value : null;
}

function traceStatus(value: unknown): TraceStatus {
  if (value === "error" || value === "failed" || value === "failure") return "error";
  if (
    value === "running" ||
    value === "pending" ||
    value === "inProgress" ||
    value === "in_progress"
  ) {
    return "running";
  }
  return "success";
}

export function isShellTraceCapability(capability: string): boolean {
  return capability === "sh.exec" || capability === "sh.run";
}

function isOpaqueCodeTraceCapability(capability: string): boolean {
  return capability === "py.exec" || capability.startsWith("py.");
}

function safeDtoScalarValue(key: string, value: unknown): string | number | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return key === "exitCode" || value >= 0 ? value : null;
  }
  return null;
}

function mergeSafeTraceInput(
  value: Readonly<Record<string, unknown>>,
  baseInput: Readonly<Record<string, unknown>> | null,
): Readonly<Record<string, unknown>> | null {
  let merged: Record<string, unknown> | null = baseInput ? { ...baseInput } : null;
  for (const key of SAFE_DTO_INPUT_KEYS) {
    if (merged && Object.hasOwn(merged, key)) continue;
    const scalar = safeDtoScalarValue(key, value[key]);
    if (scalar === null) continue;
    merged ??= {};
    merged[key] = scalar;
  }
  return merged;
}

function parseTrace(value: unknown): CodeEngineTrace | null {
  if (!isRecord(value)) return null;
  const capability = stringValue(value.capability);
  if (!capability) return null;
  const server = stringValue(value.server);
  const tool = stringValue(value.tool);
  const derivedTarget =
    stringValue(value.target) ??
    (server && tool ? `${server}/${tool}` : null) ??
    stringValue(value.taskName) ??
    stringValue(value.executable) ??
    stringValue(value.program) ??
    "";
  return {
    seq: numberValue(value.seq),
    capability,
    target: derivedTarget,
    input: mergeSafeTraceInput(value, recordValue(value.input)),
    startMs: numberValue(value.startMs),
    durationMs: numberValue(value.durationMs),
    status: traceStatus(value.status),
    wave: numberValue(value.wave),
    shell: stringValue(value.shell),
    cwd: stringValue(value.cwd),
    kind: stringValue(value.kind) ?? stringValue(value.errorKind) ?? stringValue(value.errorCode),
    error: stringValue(value.error) ?? stringValue(value.errorSummary),
  };
}

export function metadataIndicatesError(metadata: unknown): boolean {
  return isRecord(metadata) && metadata.error === true;
}

function parseOpenCodeToolCallTrace(value: unknown, index: number): CodeEngineTrace | null {
  if (!isRecord(value)) return null;
  const tool = stringValue(value.tool);
  if (!tool) return null;
  return {
    seq: index + 1,
    capability: "tools.call",
    target: tool,
    input: recordValue(value.input),
    startMs: null,
    durationMs: null,
    status: traceStatus(value.status),
    wave: null,
    shell: null,
    cwd: null,
    kind: null,
    error: null,
  };
}

function parseTopLevelPtcFailed(ptc: Readonly<Record<string, unknown>>): boolean | undefined {
  if (
    ptc.failed === true ||
    ptc.status === "error" ||
    ptc.status === "failed" ||
    ptc.status === "failure"
  ) {
    return true;
  }
  if (
    ptc.failed === false ||
    ptc.status === "ok" ||
    ptc.status === "success" ||
    ptc.status === "completed"
  ) {
    return false;
  }
  return undefined;
}

export function parseCodeEnginePtcMetadata(metadata: unknown): CodeEnginePtcMetadata | null {
  if (!isRecord(metadata)) return null;
  if (isRecord(metadata.ptc)) {
    const ptc = metadata.ptc;
    const traces = Array.isArray(ptc.traces)
      ? ptc.traces.map(parseTrace).filter((trace): trace is CodeEngineTrace => trace !== null)
      : [];
    const opCount = numberValue(ptc.opCount);
    const truncated = ptc.truncated === true;
    const failed = parseTopLevelPtcFailed(ptc);
    const kind = stringValue(ptc.kind) ?? stringValue(ptc.errorKind) ?? stringValue(ptc.errorCode);
    const error = stringValue(ptc.error) ?? stringValue(ptc.errorSummary);
    return {
      durationMs: numberValue(ptc.durationMs),
      traces,
      omittedTraces: numberValue(ptc.omittedTraces) ?? 0,
      ...(truncated ? { truncated: true } : {}),
      ...(opCount !== null ? { opCount } : {}),
      ...(failed !== undefined ? { failed } : {}),
      ...(kind !== null ? { kind } : {}),
      ...(error !== null ? { error } : {}),
    };
  }
  if (Array.isArray(metadata.toolCalls)) {
    const traces: CodeEngineTrace[] = [];
    for (const raw of metadata.toolCalls) {
      const trace = parseOpenCodeToolCallTrace(raw, traces.length);
      if (trace) traces.push(trace);
    }
    return {
      durationMs: null,
      traces,
      omittedTraces: 0,
    };
  }
  return null;
}

export function formatCodeEngineFailureSummary(
  failure: { readonly kind?: string | null; readonly error?: string | null } | null | undefined,
): string | null {
  if (!failure) return null;
  const kind = failure.kind?.trim() || null;
  const error = failure.error?.trim() || null;
  if (error) {
    return kind ? `[${kind}] ${error}` : error;
  }
  return kind ? `[${kind}]` : null;
}

export function ptcForItem(
  item: OrchestrationV2TurnItem | undefined,
): CodeEnginePtcMetadata | null {
  if (item?.type !== "dynamic_tool") return null;
  const fromMetadata = parseCodeEnginePtcMetadata(item.metadata);
  if (fromMetadata) return fromMetadata;
  const fromOutput = extractCodeEnginePtcMetadata(item.output);
  return fromOutput ? parseCodeEnginePtcMetadata(fromOutput) : null;
}

export function hasExpandableCodeEnginePtc(item: OrchestrationV2TurnItem | undefined): boolean {
  const ptc = ptcForItem(item);
  if (!ptc) return false;
  return ptc.traces.length > 0 || formatCodeEngineFailureSummary(ptc) !== null;
}

export function isCodeEngineExecutionFailed(options: {
  readonly modelFailed: boolean;
  readonly itemStatus?: OrchestrationV2TurnItem["status"] | undefined;
  readonly metadata?: unknown;
  readonly outputError?: string | null | undefined;
  readonly ptc: CodeEnginePtcMetadata | null;
}): boolean {
  if (
    options.modelFailed ||
    options.itemStatus === "failed" ||
    metadataIndicatesError(options.metadata) ||
    Boolean(options.outputError)
  ) {
    return true;
  }
  if (!options.ptc) return false;
  if (options.ptc.failed !== undefined) {
    return options.ptc.failed;
  }
  return options.ptc.traces.some((trace) => trace.status === "error");
}

export function codeEngineCodeFromInput(input: unknown): string {
  if (typeof input === "string") return input;
  if (isRecord(input)) {
    const code = typeof input.code === "string" && input.code.trim().length > 0 ? input.code : null;
    if (code) return code;
    const nested = isRecord(input.Arguments)
      ? input.Arguments
      : isRecord(input.arguments)
        ? input.arguments
        : null;
    const nestedCode =
      nested && typeof nested.code === "string" && nested.code.trim().length > 0
        ? nested.code
        : null;
    if (nestedCode) return nestedCode;
  }
  if (input === undefined || input === null) return "";
  if (isRecord(input) && Object.keys(input).length === 0) return "";
  return JSON.stringify(input, null, 2) ?? "";
}

export function formatCodeEngineTraceName(
  trace: Pick<CodeEngineTrace, "capability" | "target">,
): string {
  if (EXTERNAL_CALL_CAPABILITIES.has(trace.capability) && trace.target.length > 0) {
    const stripped = trace.target.replace(/^mcp\./i, "").trim();
    if (stripped.length > 0) {
      return stripped.replace(/[/:]+/g, ".");
    }
  }
  return trace.capability;
}

function safePathTargetParamKey(capability: string): string | null {
  if (capability === "git.status") return "cwd";
  if (
    capability === "search.rg" ||
    capability === "search.glob" ||
    capability === "git.blame" ||
    SAFE_TX_PATH_CAPABILITIES.has(capability) ||
    capability.startsWith("fs.") ||
    capability.startsWith("ast.") ||
    capability.startsWith("edit.") ||
    (capability.startsWith("tx.") && capability !== "tx.verify")
  ) {
    return "path";
  }
  return null;
}

function fallbackParamKeyForCapability(capability: string): string {
  const safePathKey = safePathTargetParamKey(capability);
  if (safePathKey !== null) return safePathKey;
  switch (capability) {
    case "sh.exec":
    case "sh.run":
      return "command";
    case "sh.checks":
    case "tx.verify":
      return "commands";
    case "tools.search":
      return "query";
    case "tools.describe":
      return "ref";
    case "host.describe":
      return "name";
    case "state.get":
    case "state.set":
    case "state.delete":
    case "state.page":
      return "key";
    case "git.query":
      return "args";
    default:
      return "target";
  }
}

export function deriveCodeEngineTraceParams(
  trace: CodeEngineTrace,
): ReadonlyArray<readonly [string, unknown]> {
  if (trace.input && Object.keys(trace.input).length > 0) {
    const inputEntries = Object.entries(trace.input);
    const entries: Array<readonly [string, unknown]> = [];
    const safeTargetKey = safePathTargetParamKey(trace.capability);
    if (safeTargetKey !== null && trace.target.length > 0) {
      const hasPrimaryTarget = inputEntries.some(
        ([key]) => key === safeTargetKey || PRIMARY_TARGET_PARAM_KEYS.has(key),
      );
      if (!hasPrimaryTarget) {
        entries.push([safeTargetKey, trace.target]);
      }
    }
    entries.push(...inputEntries);
    if (
      trace.cwd &&
      isShellTraceCapability(trace.capability) &&
      !entries.some(([key]) => key === "cwd")
    ) {
      entries.push(["cwd", trace.cwd]);
    }
    return entries;
  }

  const fallback: Array<readonly [string, unknown]> = [];
  if (
    !EXTERNAL_CALL_CAPABILITIES.has(trace.capability) &&
    !isOpaqueCodeTraceCapability(trace.capability) &&
    trace.target.length > 0
  ) {
    fallback.push([fallbackParamKeyForCapability(trace.capability), trace.target]);
  }
  if (trace.cwd) {
    fallback.push(["cwd", trace.cwd]);
  }
  return fallback;
}

export function deriveCodeEngineTraceInlineParams(
  trace: CodeEngineTrace,
): ReadonlyArray<readonly [string, unknown]> {
  const params = deriveCodeEngineTraceParams(trace);
  if (!EXTERNAL_CALL_CAPABILITIES.has(trace.capability)) {
    return params;
  }
  const displayName = formatCodeEngineTraceName(trace);
  if (displayName === trace.capability) {
    return params;
  }
  const serverEntry = params.find(([key]) => key === "server");
  const toolEntry = params.find(([key]) => key === "tool");
  const server = serverEntry ? stringValue(serverEntry[1]) : null;
  const tool = toolEntry ? stringValue(toolEntry[1]) : null;
  if (
    server &&
    tool &&
    formatCodeEngineTraceName({ capability: trace.capability, target: `${server}/${tool}` }) ===
      displayName
  ) {
    return params.filter(([key]) => key !== "server" && key !== "tool");
  }
  return params;
}

function compactInlineParamValue(value: unknown): string {
  let raw: string;
  if (typeof value === "string") {
    raw = value.replace(/\s+/g, " ").trim();
  } else {
    try {
      raw = JSON.stringify(value) ?? String(value);
    } catch {
      raw = String(value);
    }
  }
  if (raw.length <= MAX_INLINE_PARAM_VALUE_CHARS) {
    return raw;
  }
  return `${raw.slice(0, MAX_INLINE_PARAM_VALUE_CHARS - 3)}...`;
}

export function formatCodeEngineTraceInlineParams(
  params: ReadonlyArray<readonly [string, unknown]>,
): string {
  if (params.length === 0) return "";
  return `[${params.map(([key, value]) => `${key}=${compactInlineParamValue(value)}`).join(", ")}]`;
}

function extractTextFromMcpEnvelope(value: unknown, depth: number): string | null {
  if (depth > MAX_OUTPUT_UNWRAP_DEPTH || value == null) return null;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    if (value.every((entry) => typeof entry === "string")) {
      const strings = value as ReadonlyArray<string>;
      if (strings.some((entry) => entry.includes("\n") || PTC_ANY_HEADER_PATTERN.test(entry))) {
        return strings.join("\n");
      }
      return null;
    }
    const parts: string[] = [];
    for (const block of value) {
      if (!isRecord(block)) return null;
      if (block.type === "text" && typeof block.text === "string") {
        parts.push(block.text);
      } else if (isRecord(block.text) && typeof block.text.text === "string") {
        parts.push(block.text.text);
      } else if (block.type === "content" && isRecord(block.content)) {
        const nested = extractTextFromMcpEnvelope(block.content, depth + 1);
        if (nested === null) return null;
        parts.push(nested);
      } else {
        return null;
      }
    }
    return parts.join("\n");
  }
  if (!isRecord(value)) return null;
  if (value.type === "text" && typeof value.text === "string") {
    return value.text;
  }
  if (Array.isArray(value.content)) {
    const keys = Object.keys(value).filter(
      (key) =>
        key !== "isError" && key !== "is_error" && key !== "_meta" && key !== "structuredContent",
    );
    if (keys.length === 1 && keys[0] === "content") {
      return extractTextFromMcpEnvelope(value.content, depth + 1);
    }
  }
  return null;
}

function unwrapErrorEnvelope(
  value: Readonly<Record<string, unknown>>,
  depth: number,
  requireHeader: boolean,
): string | null {
  if (depth > MAX_OUTPUT_UNWRAP_DEPTH || typeof value.error !== "string") return null;
  const keys = Object.keys(value).filter(
    (key) => key !== "isError" && key !== "is_error" && key !== "_meta",
  );
  if (keys.includes("result") && keys.every((key) => key === "error" || key === "result")) {
    const resultText = extractTextFromMcpEnvelope(value.result, depth + 1);
    if (value.result != null && resultText === null) return null;
    const bareText =
      typeof value.result === "string" ||
      (Array.isArray(value.result) && typeof value.result[0] === "string");
    if (
      (requireHeader || (bareText && resultText?.trim())) &&
      !PTC_ANY_HEADER_PATTERN.test(unwrapNonErrorOutputText(value.error, depth + 1)) &&
      !PTC_ANY_HEADER_PATTERN.test(unwrapNonErrorOutputText(resultText ?? "", depth + 1))
    ) {
      return null;
    }
    const cleanedError = cleanCodeEngineOutputTextInternal(value.error, depth + 1);
    const cleanedResult =
      resultText !== null && resultText.trim().length > 0
        ? cleanCodeEngineOutputTextInternal(resultText, depth + 1)
        : "";
    if (cleanedResult.length > 0) {
      return cleanedError.length === 0 || cleanedResult.includes(cleanedError)
        ? cleanedResult
        : `${cleanedError}\n\n${cleanedResult}`;
    }
    return cleanedError;
  }
  if (keys.length === 1 && keys[0] === "error") {
    const unwrappedError = unwrapNonErrorOutputText(value.error, depth + 1);
    if (PTC_ANY_HEADER_PATTERN.test(unwrappedError)) {
      return cleanUnwrappedCodeEngineOutputText(unwrappedError);
    }
  }
  return null;
}

function canUnwrapOutput(text: string): boolean {
  const first = text[0];
  if (first !== "[" && first !== "{" && first !== '"') return false;
  // The larger parse budget is only for telemetry. Verify the decoded header before unwrapping.
  return (
    text.length <= MAX_ENVELOPE_UNWRAP_CHARS &&
    !PTC_ANY_HEADER_PATTERN.test(text) &&
    (text.length <= MAX_PRETTY_JSON_CHARS || /\[ptc\s/i.test(text))
  );
}

function unwrapNonErrorOutputText(rawOutput: string, startDepth: number): string {
  let current = rawOutput;
  for (let depth = startDepth; depth < MAX_OUTPUT_UNWRAP_DEPTH; depth += 1) {
    const trimmed = current.trim();
    if (!canUnwrapOutput(trimmed)) break;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      break;
    }
    if (typeof parsed === "string") {
      if (parsed.includes("\n") || PTC_ANY_HEADER_PATTERN.test(parsed)) {
        current = parsed;
        continue;
      }
      break;
    }
    const unwrapped = extractTextFromMcpEnvelope(parsed, depth + 1);
    if (unwrapped !== null && unwrapped !== current) {
      current = unwrapped;
      continue;
    }
    break;
  }
  return current;
}

function prettyPrintJsonBody(text: string): string {
  const trimmed = text.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_PRETTY_JSON_CHARS ||
    (trimmed[0] !== "{" && trimmed[0] !== "[")
  ) {
    return text;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== "object" || parsed === null) {
      return text;
    }
    return JSON.stringify(parsed, null, 2);
  } catch {
    return text;
  }
}

function stripFirstCodeEngineTelemetryHeader(text: string): string {
  if (PTC_OK_HEADER_LINE_PATTERN.test(text)) {
    return text.replace(PTC_OK_HEADER_LINE_PATTERN, "");
  }
  return text.replace(PTC_HEADER_TRACE_SEGMENT_PATTERN, "$1");
}

function cleanUnwrappedCodeEngineOutputText(unwrapped: string): string {
  const withoutHeader = stripFirstCodeEngineTelemetryHeader(unwrapped);
  if (withoutHeader.length === 0) {
    return "";
  }
  if (!withoutHeader.startsWith("Logs:\n") && SOLE_RESULT_PREFIX_PATTERN.test(withoutHeader)) {
    return prettyPrintJsonBody(withoutHeader.replace(SOLE_RESULT_PREFIX_PATTERN, ""));
  }
  const logsAndResult = LOGS_AND_RESULT_SPLIT_PATTERN.exec(withoutHeader);
  if (logsAndResult?.[1] && logsAndResult[2]) {
    return `${logsAndResult[1]}${prettyPrintJsonBody(logsAndResult[2])}`;
  }
  return prettyPrintJsonBody(withoutHeader);
}

function cleanCodeEngineOutputTextInternal(rawOutput: string, startDepth: number): string {
  if (rawOutput.length === 0) return "";
  const requireHeader = rawOutput.length > MAX_PRETTY_JSON_CHARS;
  let current = rawOutput;
  for (let depth = startDepth; depth < MAX_OUTPUT_UNWRAP_DEPTH; depth += 1) {
    const trimmed = current.trim();
    if (!canUnwrapOutput(trimmed)) break;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      break;
    }
    if (typeof parsed === "string") {
      if (parsed.includes("\n") || PTC_ANY_HEADER_PATTERN.test(parsed)) {
        current = parsed;
        continue;
      }
      break;
    }
    if (isRecord(parsed)) {
      const cleanedErrorEnvelope = unwrapErrorEnvelope(parsed, depth, requireHeader);
      if (cleanedErrorEnvelope !== null) {
        return cleanedErrorEnvelope;
      }
    }
    const unwrapped = extractTextFromMcpEnvelope(parsed, depth + 1);
    if (unwrapped !== null && unwrapped !== current) {
      current = unwrapped;
      continue;
    }
    break;
  }
  if (requireHeader && current !== rawOutput && !PTC_ANY_HEADER_PATTERN.test(current)) {
    return rawOutput;
  }
  return cleanUnwrappedCodeEngineOutputText(current);
}

export function cleanCodeEngineOutputText(rawOutput: string): string {
  return cleanCodeEngineOutputTextInternal(rawOutput, 0);
}

export function resolveCodeEngineDisplayOutput(
  rawOutput: string,
  ptc: CodeEnginePtcMetadata | null,
): string {
  const cleanedOutput = cleanCodeEngineOutputText(rawOutput);
  const failureSummary = formatCodeEngineFailureSummary(ptc);
  if (cleanedOutput.length === 0) {
    return failureSummary ?? "";
  }
  if (failureSummary !== null && PTC_HEADER_ONLY_PATTERN.test(cleanedOutput)) {
    return `${cleanedOutput}\n${failureSummary}`;
  }
  return cleanedOutput;
}

export function countCodeEngineLines(text: string): number {
  if (text.length === 0) return 0;
  const normalized = text.replace(/\r\n/g, "\n").replace(/\n$/, "");
  return normalized.length === 0 ? 1 : normalized.split("\n").length;
}
