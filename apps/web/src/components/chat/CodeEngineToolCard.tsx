import type { SyntaxToken } from "@t3tools/client-runtime/work-log/embedded-scripts";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { isCodeEngineExecTool } from "@t3tools/shared/toolActivity";
import { extractCodeEnginePtcMetadata } from "@t3tools/shared/toolOutput";
import { turnItemNeedsDetailFetch } from "@t3tools/client-runtime/work-log/item-detail";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, CircleAlertIcon, LoaderCircleIcon } from "lucide-react";
import {
  Suspense,
  use,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from "react";

import { useRenderedAppearance } from "~/hooks/useTheme";
import { useDiffThemeName } from "~/lib/diffRendering";
import { getSyntaxHighlighterPromise } from "~/lib/syntaxHighlighting";
import { cn } from "~/lib/utils";
import { RenderErrorBoundary } from "../RenderErrorBoundary";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { keyedLines } from "./HighlightedTokens";
import { TimelineRowCtx, type TimelineWorkEntry } from "./timelineRowContext";
import { isCodeEngineToolCardEntry, type TimelineToolCardModel } from "./timelineToolCardModel";
import type {
  ToolCardDetailProps,
  ToolCardHeaderProps,
  ToolCardRenderer,
} from "./timelineToolCardModel";
import {
  codeClipboardTarget,
  outputClipboardTarget,
  ShellNameBadge,
  ToolCardCopyButton,
  ToolCardHeaderIcon,
} from "./TimelineToolCardHeader";
import { ToolOutputImages, useFetchedTurnItem } from "./V2ItemInspector";

export const CODE_ENGINE_TOOL_CARD_PRIORITY = 200;

const DEFAULT_VISIBLE_TRACES = 10;
const MAX_INLINE_PARAM_VALUE_CHARS = 96;

const EXTERNAL_CALL_CAPABILITIES = new Set(["mcp.call", "tools.call", "host.call"]);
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
const PTC_OK_HEADER_LINE_PATTERN = /^\s*\[ptc\s+ok\s*\|[^\]]*\](?:\s*(?:\r?\n)+|\s*$)/i;
const PTC_HEADER_TRACE_SEGMENT_PATTERN =
  /^(\s*\[ptc\s+[^\]\r\n]*?)\s*\|\s*trace:[0-9a-f]{16}(?=\s*(?:\]|\|))/i;
const SOLE_RESULT_PREFIX_PATTERN = /^Result:\r?\n/;
const LOGS_AND_RESULT_SPLIT_PATTERN = /^(Logs:\r?\n[\s\S]*?\r?\n\r?\nResult:\r?\n)([\s\S]+)$/;
const MAX_OUTPUT_UNWRAP_DEPTH = 3;
const MAX_PRETTY_JSON_CHARS = 256 * 1024;

type TraceStatus = "success" | "error" | "running";

export interface CodeEngineTrace {
  readonly seq: number | null;
  readonly capability: string;
  readonly target: string;
  readonly input: Readonly<Record<string, unknown>> | null;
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

function isShellTraceCapability(capability: string): boolean {
  return capability === "sh.exec" || capability === "sh.run";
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
    durationMs: numberValue(value.durationMs),
    status: traceStatus(value.status),
    wave: numberValue(value.wave),
    shell: stringValue(value.shell),
    cwd: stringValue(value.cwd),
    kind: stringValue(value.kind) ?? stringValue(value.errorKind) ?? stringValue(value.errorCode),
    error: stringValue(value.error) ?? stringValue(value.errorSummary),
  };
}

function metadataIndicatesError(metadata: unknown): boolean {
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
    durationMs: null,
    status: traceStatus(value.status),
    wave: null,
    shell: null,
    cwd: null,
    kind: null,
    error: null,
  };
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
    const failed =
      ptc.failed === true ||
      ptc.status === "error" ||
      ptc.status === "failed" ||
      ptc.status === "failure";
    return {
      durationMs: numberValue(ptc.durationMs),
      traces,
      omittedTraces: numberValue(ptc.omittedTraces) ?? 0,
      ...(truncated ? { truncated: true } : {}),
      ...(opCount !== null ? { opCount } : {}),
      ...(failed ? { failed: true } : {}),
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

export function codeEngineCodeFromInput(input: unknown): string {
  if (typeof input === "string") return input;
  if (isRecord(input)) {
    const code = typeof input.code === "string" && input.code.trim().length > 0 ? input.code : null;
    if (code) return code;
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

function fallbackParamKeyForCapability(capability: string): string {
  switch (capability) {
    case "search.rg":
    case "search.glob":
      return "pattern";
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
    case "git.status":
      return "cwd";
    case "git.query":
      return "args";
    default:
      if (
        capability.startsWith("fs.") ||
        capability.startsWith("ast.") ||
        capability.startsWith("edit.") ||
        capability.startsWith("tx.") ||
        capability === "git.blame"
      ) {
        return "path";
      }
      return "target";
  }
}

export function deriveCodeEngineTraceParams(
  trace: CodeEngineTrace,
): ReadonlyArray<readonly [string, unknown]> {
  if (trace.input && Object.keys(trace.input).length > 0) {
    const inputEntries = Object.entries(trace.input);
    const entries: Array<readonly [string, unknown]> = [];
    if (!EXTERNAL_CALL_CAPABILITIES.has(trace.capability) && trace.target.length > 0) {
      const primaryKey = fallbackParamKeyForCapability(trace.capability);
      const hasPrimaryTarget = inputEntries.some(
        ([key]) => key === primaryKey || PRIMARY_TARGET_PARAM_KEYS.has(key),
      );
      if (!hasPrimaryTarget) {
        entries.push([primaryKey, trace.target]);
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
  if (!EXTERNAL_CALL_CAPABILITIES.has(trace.capability) && trace.target.length > 0) {
    fallback.push([fallbackParamKeyForCapability(trace.capability), trace.target]);
  }
  if (trace.cwd) {
    fallback.push(["cwd", trace.cwd]);
  }
  return fallback;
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
  if (typeof value.error === "string" && "result" in value) {
    const resultText = extractTextFromMcpEnvelope(value.result, depth + 1);
    if (resultText !== null && resultText.trim().length > 0) {
      return resultText.includes(value.error) ? resultText : `${value.error}\n\n${resultText}`;
    }
    return value.error;
  }
  return null;
}

function unwrapCodeEngineOutputText(rawOutput: string): string {
  let current = rawOutput;
  for (let depth = 0; depth < MAX_OUTPUT_UNWRAP_DEPTH; depth += 1) {
    const trimmed = current.trim();
    if (
      trimmed.length === 0 ||
      trimmed.length > MAX_PRETTY_JSON_CHARS ||
      PTC_ANY_HEADER_PATTERN.test(trimmed)
    ) {
      break;
    }
    const first = trimmed[0];
    if (first !== "[" && first !== "{" && first !== '"') {
      break;
    }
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

export function cleanCodeEngineOutputText(rawOutput: string): string {
  if (rawOutput.length === 0) return "";
  const unwrapped = unwrapCodeEngineOutputText(rawOutput);
  const withoutOkHeader = unwrapped
    .replace(PTC_OK_HEADER_LINE_PATTERN, "")
    .replace(PTC_HEADER_TRACE_SEGMENT_PATTERN, "$1");
  if (withoutOkHeader.length === 0) {
    return "";
  }
  if (!withoutOkHeader.startsWith("Logs:\n") && SOLE_RESULT_PREFIX_PATTERN.test(withoutOkHeader)) {
    return prettyPrintJsonBody(withoutOkHeader.replace(SOLE_RESULT_PREFIX_PATTERN, ""));
  }
  const logsAndResult = LOGS_AND_RESULT_SPLIT_PATTERN.exec(withoutOkHeader);
  if (logsAndResult?.[1] && logsAndResult[2]) {
    return `${logsAndResult[1]}${prettyPrintJsonBody(logsAndResult[2])}`;
  }
  return prettyPrintJsonBody(withoutOkHeader);
}

export function countCodeEngineLines(text: string): number {
  if (text.length === 0) return 0;
  const normalized = text.replace(/\r\n/g, "\n").replace(/\n$/, "");
  return normalized.length === 0 ? 1 : normalized.split("\n").length;
}

function splitDisplayLines(text: string): ReadonlyArray<string> {
  if (text.length === 0) return [];
  return text.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
}

function hasActiveSelectionWithin(container: HTMLElement): boolean {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return false;
  return (
    (selection.anchorNode !== null && container.contains(selection.anchorNode)) ||
    (selection.focusNode !== null && container.contains(selection.focusNode))
  );
}

function inlineOutputPreviewFromItem(item: OrchestrationV2TurnItem | undefined): boolean {
  if (!item) return false;
  if (turnItemNeedsDetailFetch(item)) return true;
  if (item.type !== "dynamic_tool") return false;
  if (typeof item.output === "string") return item.output.trim().length > 0;
  return item.output !== undefined && item.output !== null;
}

function canOpenCodeEngineModal(entry: TimelineWorkEntry): boolean {
  const item = entry.projectedItem?.item;
  if (!item) return false;
  const code = item.type === "dynamic_tool" ? codeEngineCodeFromInput(item.input) : "";
  if (code.trim().length > 0) return true;
  if (inlineOutputPreviewFromItem(item)) return true;
  return item.status === "failed" || item.status === "running" || item.status === "pending";
}

function syntaxTokenStyle(token: SyntaxToken): CSSProperties {
  const fontStyle = token.fontStyle ?? 0;
  return {
    ...(token.color ? { color: token.color } : {}),
    ...(fontStyle & 1 ? { fontStyle: "italic" } : {}),
    ...(fontStyle & 2 ? { fontWeight: 700 } : {}),
    ...(fontStyle & 4 ? { textDecoration: "underline" } : {}),
  };
}

function NumberedPlainLines({
  lines,
  tone = "default",
}: {
  readonly lines: ReadonlyArray<string>;
  readonly tone?: "default" | "danger";
}) {
  return (
    <div className="py-2 font-mono text-xs leading-6 select-text">
      {lines.map((line, index) => (
        <div
          key={`${index + 1}:${line.slice(0, 24)}`}
          className="grid grid-cols-[var(--code-engine-gutter,2.75rem)_minmax(0,1fr)]"
        >
          <span
            aria-hidden
            className="border-e border-border/50 pe-2.5 ps-2 text-end text-muted-foreground/60 tabular-nums select-none"
          >
            {index + 1}
          </span>
          <span
            className={cn(
              "min-w-0 ps-3 pe-3 whitespace-pre-wrap wrap-anywhere",
              tone === "danger" ? "text-destructive" : "text-foreground/90",
            )}
          >
            {line.length > 0 ? line : "\u200b"}
          </span>
        </div>
      ))}
    </div>
  );
}

function HighlightedNumberedTypeScript({ code }: { readonly code: string }) {
  const theme = useRenderedAppearance();
  const themeName = useDiffThemeName(theme);
  const highlighter = use(getSyntaxHighlighterPromise("typescript"));
  const trimmedCode = code.replace(/\r?\n$/, "");
  const tokenLines = keyedLines(
    trimmedCode,
    highlighter.codeToTokens(trimmedCode, { lang: "typescript", theme: themeName }).tokens,
  );

  return (
    <div className="py-2 font-mono text-xs leading-6 select-text">
      {tokenLines.map(({ key, tokens }, index) => (
        <div key={key} className="grid grid-cols-[var(--code-engine-gutter,2.75rem)_minmax(0,1fr)]">
          <span
            aria-hidden
            className="border-e border-border/50 pe-2.5 ps-2 text-end text-muted-foreground/60 tabular-nums select-none"
          >
            {index + 1}
          </span>
          <span className="min-w-0 ps-3 pe-3 whitespace-pre-wrap wrap-anywhere text-foreground/90">
            {tokens.length > 0
              ? tokens.map((token) => (
                  <span key={`${token.offset}:${token.content}`} style={syntaxTokenStyle(token)}>
                    {token.content}
                  </span>
                ))
              : "\u200b"}
          </span>
        </div>
      ))}
    </div>
  );
}

function NumberedTypeScriptCode({ code }: { readonly code: string }) {
  const fallback = <NumberedPlainLines lines={splitDisplayLines(code)} />;
  return (
    <RenderErrorBoundary fallback={fallback} resetKeys={[code]}>
      <Suspense fallback={fallback}>
        <HighlightedNumberedTypeScript code={code} />
      </Suspense>
    </RenderErrorBoundary>
  );
}

function ptcForItem(item: OrchestrationV2TurnItem | undefined): CodeEnginePtcMetadata | null {
  if (item?.type !== "dynamic_tool") return null;
  const fromMetadata = parseCodeEnginePtcMetadata(item.metadata);
  if (fromMetadata) return fromMetadata;
  const fromOutput = extractCodeEnginePtcMetadata(item.output);
  return fromOutput ? parseCodeEnginePtcMetadata(fromOutput) : null;
}

function ptcForEntry(entry: ToolCardHeaderProps["entry"]): CodeEnginePtcMetadata | null {
  return ptcForItem(entry.projectedItem?.item);
}

function CodeEngineToolCardHeader({
  entry,
  model,
  density,
  leadingIconRendered,
}: ToolCardHeaderProps) {
  const gt = useGT();
  const m = useMessages();
  const ptc = ptcForEntry(entry);
  const item = entry.projectedItem?.item;
  const opsCount = ptc ? Math.max(ptc.opCount ?? 0, ptc.traces.length + ptc.omittedTraces) : 0;
  const failed =
    model.failed ||
    metadataIndicatesError(item?.type === "dynamic_tool" ? item.metadata : undefined) ||
    ptc?.failed === true ||
    ptc?.traces.some((trace) => trace.status === "error") === true;
  const summary =
    ptc && (opsCount > 0 || ptc.durationMs !== null)
      ? [
          opsCount > 0 ? gt`${{ count: opsCount }} ops` : null,
          ptc.durationMs !== null ? formatDuration(ptc.durationMs, m) : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : null;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <ToolCardHeaderIcon
        model={model}
        density={density}
        leadingIconRendered={leadingIconRendered}
      />
      <span
        data-code-engine-label
        className={cn(
          "min-w-0 truncate",
          density === "compact" ? "request-hop-tool-target" : "text-sm leading-6 text-foreground",
        )}
      >
        {model.label}
      </span>
      {summary ? (
        <span
          data-code-engine-summary
          data-failed={failed ? "true" : undefined}
          className={cn(
            "inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 font-mono text-2xs tabular-nums",
            failed
              ? "border-destructive/25 bg-destructive/5 text-destructive"
              : "border-border/70 bg-muted/40 text-muted-foreground",
          )}
        >
          {summary}
        </span>
      ) : null}
    </span>
  );
}

function CodeEngineDetailsDialogBody({
  entry,
  model,
}: {
  readonly entry: TimelineWorkEntry;
  readonly model: TimelineToolCardModel;
}) {
  const gt = useGT();
  const ctx = use(TimelineRowCtx);
  const projectedItem = entry.projectedItem!;
  const { item, output } = useFetchedTurnItem(
    projectedItem,
    ctx.activeThreadEnvironmentId,
    ctx.turnItemSource,
  );
  const ptc = ptcForItem(item);
  const code = item.type === "dynamic_tool" ? codeEngineCodeFromInput(item.input) : "";
  const rawOutputText = output.output ?? "";
  const displayOutput = cleanCodeEngineOutputText(rawOutputText);

  const running = item.status === "running" || item.status === "pending";
  const failed =
    model.failed ||
    item.status === "failed" ||
    metadataIndicatesError(item.type === "dynamic_tool" ? item.metadata : undefined) ||
    Boolean(output.error) ||
    ptc?.failed === true ||
    ptc?.traces.some((trace) => trace.status === "error") === true;

  const statusTone = failed ? "failed" : running ? "running" : "completed";
  const statusLabel = failed ? gt`Failed` : running ? gt`Running` : gt`Completed`;

  const codeLines = splitDisplayLines(code);
  const outputLines = splitDisplayLines(
    output.error ? gt`Couldn't load output: ${{ error: output.error }}` : displayOutput,
  );
  const gutterDigits = Math.max(
    2,
    String(Math.max(codeLines.length, outputLines.length, 1)).length,
  );
  const gutterStyle = {
    "--code-engine-gutter": `calc(${gutterDigits}ch + 1.25rem)`,
  } as CSSProperties;

  const showSubtitle =
    model.label.trim().length > 0 &&
    model.label.trim().toLowerCase() !== "execute" &&
    !model.label.trim().toLowerCase().endsWith(".exec") &&
    !isCodeEngineExecTool(model.label.trim());

  return (
    <>
      <DialogHeader>
        <div className="flex min-w-0 flex-wrap items-center gap-2 pe-8">
          <DialogTitle>{gt`Execute`}</DialogTitle>
          <span
            data-code-engine-dialog-status={statusTone}
            className={cn(
              "inline-flex shrink-0 items-center rounded-md border px-2 py-0.5 text-2xs font-medium",
              statusTone === "failed"
                ? "border-destructive/30 bg-destructive/10 text-destructive"
                : statusTone === "running"
                  ? "border-warning/30 bg-warning/10 text-warning"
                  : "border-border/80 bg-muted/60 text-muted-foreground",
            )}
          >
            {statusLabel}
          </span>
        </div>
        {showSubtitle ? (
          <p className="truncate text-xs text-muted-foreground">{model.label}</p>
        ) : null}
      </DialogHeader>
      <DialogPanel style={gutterStyle}>
        {code.length > 0 ? (
          <section
            data-code-engine-dialog-code
            aria-label={gt`Code engine source`}
            className="group/card min-w-0 overflow-hidden rounded-lg border border-border/80 bg-code"
          >
            <div className="flex items-center justify-between border-b border-border/60 bg-muted/25 px-3 py-1.5 text-xs font-medium text-muted-foreground">
              <span>{gt`Code`}</span>
              <ToolCardCopyButton text={code} label={gt`Copy code`} target={codeClipboardTarget} />
            </div>
            <div className="max-h-80 overflow-y-auto">
              <NumberedTypeScriptCode code={code} />
            </div>
          </section>
        ) : null}

        {outputLines.length > 0 ||
        output.images.length > 0 ||
        output.pending ||
        code.length === 0 ? (
          <section
            data-code-engine-dialog-output
            data-tone={failed ? "danger" : "default"}
            aria-label={gt`Code engine output`}
            className={cn(
              "group/card min-w-0 overflow-hidden rounded-lg border bg-code",
              failed ? "border-destructive/35" : "border-border/80",
            )}
          >
            <div
              className={cn(
                "flex items-center justify-between border-b px-3 py-1.5 text-xs font-medium",
                failed
                  ? "border-destructive/25 bg-destructive/10 text-destructive"
                  : "border-border/60 bg-muted/25 text-muted-foreground",
              )}
            >
              <span>{failed ? gt`Error` : gt`Output`}</span>
              <ToolCardCopyButton
                text={displayOutput}
                label={gt`Copy output`}
                target={outputClipboardTarget}
              />
            </div>
            <div className="max-h-80 overflow-y-auto">
              {outputLines.length > 0 ? (
                <NumberedPlainLines lines={outputLines} tone={failed ? "danger" : "default"} />
              ) : output.pending ? (
                <div className="px-3 py-2.5 text-xs text-muted-foreground italic">
                  {gt`Loading output…`}
                </div>
              ) : output.images.length === 0 ? (
                <div className="px-3 py-2.5 font-mono text-xs text-muted-foreground italic">
                  {gt`(no output)`}
                </div>
              ) : null}
              <ToolOutputImages {...output} onImageExpand={ctx.onImageExpand} />
            </div>
          </section>
        ) : null}
      </DialogPanel>
    </>
  );
}

function CodeEngineDetailsDialog({
  open,
  onOpenChange,
  entry,
  model,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly entry: TimelineWorkEntry;
  readonly model: TimelineToolCardModel;
}) {
  if (!entry.projectedItem) return null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup
        data-code-engine-dialog
        closeButtonSize="icon-sm"
        className="max-w-3xl sm:max-w-3xl"
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
      >
        {open ? <CodeEngineDetailsDialogBody entry={entry} model={model} /> : null}
      </DialogPopup>
    </Dialog>
  );
}

function CodeEngineToolCardHeaderActions({ entry, model }: ToolCardHeaderProps) {
  const gt = useGT();
  const [dialogOpen, setDialogOpen] = useState(false);
  const label = gt`View code`;
  return (
    <>
      <SharedTooltipTrigger
        label={label}
        render={
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={label}
            aria-haspopup="dialog"
            aria-expanded={dialogOpen}
            data-code-engine-view-code
            data-code-engine-source-toggle
            onPointerDown={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              setDialogOpen(true);
            }}
          />
        }
      >
        <span aria-hidden className="font-mono text-2xs leading-none">
          {"</>"}
        </span>
      </SharedTooltipTrigger>
      <CodeEngineDetailsDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        entry={entry}
        model={model}
      />
    </>
  );
}

function TraceLeadingMarker({
  status,
  canExpand,
  expanded,
}: {
  readonly status: TraceStatus;
  readonly canExpand: boolean;
  readonly expanded: boolean;
}) {
  if (status === "error") {
    return <CircleAlertIcon aria-hidden className="size-3.5 shrink-0 text-destructive" />;
  }
  if (status === "running") {
    return (
      <LoaderCircleIcon
        aria-hidden
        className="size-3.5 shrink-0 animate-spin text-warning motion-reduce:animate-none"
      />
    );
  }
  if (canExpand) {
    return expanded ? (
      <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
    ) : (
      <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
    );
  }
  return (
    <span aria-hidden className="flex size-3.5 shrink-0 items-center justify-center">
      <span className="size-1 rounded-full bg-muted-foreground/60" />
    </span>
  );
}

function formatExpandedParamValue(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function CodeEngineTraceRow({ trace }: { readonly trace: CodeEngineTrace }) {
  const gt = useGT();
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
  const displayName = formatCodeEngineTraceName(trace);
  const params = deriveCodeEngineTraceParams(trace);
  const inlineSummary = formatCodeEngineTraceInlineParams(params);
  const errorText = trace.error
    ? trace.kind
      ? `[${trace.kind}] ${trace.error}`
      : trace.error
    : trace.status === "error" && trace.kind
      ? `[${trace.kind}]`
      : null;
  const canExpand = params.length > 0 || Boolean(errorText);

  const handleRowToggle = (event: ReactMouseEvent<HTMLElement>) => {
    if (!canExpand) return;
    if (hasActiveSelectionWithin(event.currentTarget)) return;
    setExpanded((open) => !open);
  };

  const rowBody = (
    <>
      <TraceLeadingMarker status={trace.status} canExpand={canExpand} expanded={expanded} />
      <span
        data-code-engine-trace-name
        className={cn(
          "shrink-0 font-mono text-2xs font-medium",
          trace.status === "error" ? "text-destructive" : "text-foreground",
        )}
      >
        {displayName}
      </span>
      {isShellTraceCapability(trace.capability) && trace.shell ? (
        <ShellNameBadge shell={trace.shell} />
      ) : null}
      {inlineSummary ? (
        <span
          data-code-engine-trace-summary
          className="min-w-0 flex-1 truncate font-mono text-2xs text-muted-foreground"
        >
          {inlineSummary}
        </span>
      ) : (
        <span className="min-w-0 flex-1" />
      )}
      {isShellTraceCapability(trace.capability) && trace.cwd ? (
        <span className="hidden max-w-48 truncate font-mono text-2xs text-muted-foreground/80 md:inline">
          {trace.cwd}
        </span>
      ) : null}
      {trace.wave !== null ? (
        <span className="shrink-0 rounded-sm bg-muted/50 px-1 py-0.5 font-mono text-2xs text-muted-foreground">
          {gt`wave ${{ wave: trace.wave }}`}
        </span>
      ) : null}
      {trace.durationMs !== null ? (
        <span className="w-14 shrink-0 text-end font-mono text-2xs text-muted-foreground tabular-nums">
          {formatDuration(trace.durationMs, m)}
        </span>
      ) : null}
    </>
  );

  return (
    <li
      data-code-engine-trace
      data-status={trace.status}
      data-wave={trace.wave ?? undefined}
      data-expanded={expanded ? "true" : undefined}
      className="min-w-0"
    >
      {canExpand ? (
        <button
          type="button"
          data-code-engine-trace-toggle
          aria-expanded={expanded}
          onClick={handleRowToggle}
          className={cn(
            "flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
            trace.status === "error"
              ? "bg-destructive/5 hover:bg-destructive/10"
              : "hover:bg-muted/35",
          )}
        >
          {rowBody}
        </button>
      ) : (
        <div
          className={cn(
            "flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1",
            trace.status === "error" && "bg-destructive/5",
          )}
        >
          {rowBody}
        </div>
      )}
      {expanded && canExpand ? (
        <div
          data-code-engine-trace-details
          className="ms-3.5 mt-0.5 mb-1 space-y-1.5 border-s border-border/60 ps-2.5 py-0.5 select-text"
        >
          {errorText ? (
            <div
              data-code-engine-trace-error
              className="rounded-e-md border-s-2 border-destructive/60 bg-destructive/5 ps-2.5 pe-2 py-1 font-mono text-2xs leading-relaxed whitespace-pre-wrap wrap-anywhere text-destructive"
            >
              {errorText}
            </div>
          ) : null}
          {params.length > 0 ? (
            <dl
              data-code-engine-trace-params
              className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 font-mono text-2xs leading-relaxed"
            >
              {params.map(([key, value]) => (
                <div key={key} className="col-span-2 grid grid-cols-subgrid items-baseline">
                  <dt className="text-muted-foreground select-text">{`${key}:`}</dt>
                  <dd className="m-0 min-w-0 whitespace-pre-wrap wrap-anywhere text-foreground/90 select-text">
                    {formatExpandedParamValue(value)}
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function CodeEngineOutputDisclosureRow({
  outputText,
  output,
  failed,
  defaultOpen,
  density,
}: {
  readonly outputText: string;
  readonly output: ReturnType<typeof useFetchedTurnItem>["output"];
  readonly failed: boolean;
  readonly defaultOpen: boolean;
  readonly density: ToolCardDetailProps["density"];
}) {
  const gt = useGT();
  const [open, setOpen] = useState(defaultOpen);
  const lineCount = countCodeEngineLines(outputText);
  const { pending, error } = output;
  const { onImageExpand } = use(TimelineRowCtx);

  return (
    <div data-code-engine-output-section className="min-w-0">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <button
          type="button"
          data-code-engine-output-toggle
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-start font-mono text-2xs transition-colors hover:bg-muted/35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
        >
          {open ? (
            <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className={cn("font-medium", failed ? "text-destructive" : "text-foreground/90")}>
            {pending && lineCount === 0
              ? gt`Loading output…`
              : error
                ? gt`Error`
                : lineCount === 0
                  ? gt`Output`
                  : gt`Output ${{ count: lineCount }} lines`}
          </span>
        </button>
        {outputText.length > 0 ? (
          <ToolCardCopyButton
            text={outputText}
            label={gt`Copy output`}
            target={outputClipboardTarget}
          />
        ) : null}
      </div>
      {open ? (
        <div className="ms-3.5 mt-0.5 mb-1 border-s border-border/60 ps-2.5 py-0.5">
          {error ? (
            <div className="rounded-e-md border-s-2 border-destructive/60 bg-destructive/5 ps-2.5 pe-2 py-1 font-mono text-2xs leading-relaxed whitespace-pre-wrap wrap-anywhere text-destructive select-text">
              {gt`Couldn't load output: ${{ error }}`}
            </div>
          ) : outputText.length > 0 ? (
            <pre
              tabIndex={0}
              role="region"
              data-code-engine-inline-output
              aria-label={gt`Code engine output`}
              className={cn(
                "m-0 max-h-80 overflow-auto py-0.5 font-mono text-2xs leading-relaxed whitespace-pre-wrap wrap-anywhere select-text",
                failed ? "text-destructive" : "text-foreground/85",
                density === "compact" && "max-h-60",
              )}
            >
              {outputText}
            </pre>
          ) : pending ? (
            <div className="py-0.5 text-2xs text-muted-foreground italic">
              {gt`Loading output…`}
            </div>
          ) : null}
          <ToolOutputImages {...output} onImageExpand={onImageExpand} />
        </div>
      ) : null}
    </div>
  );
}

function CodeEngineToolCardDetailsContent(props: ToolCardDetailProps) {
  const gt = useGT();
  const ctx = use(TimelineRowCtx);
  const [showAllTraces, setShowAllTraces] = useState(false);
  const projectedItem = props.entry.projectedItem!;
  const { item, output } = useFetchedTurnItem(
    projectedItem,
    ctx.activeThreadEnvironmentId,
    ctx.turnItemSource,
  );
  const ptc = ptcForItem(item);
  const rawOutputText = output.output ?? "";
  const displayOutput = cleanCodeEngineOutputText(rawOutputText);
  const hasTraces = Boolean(ptc && ptc.traces.length > 0);
  const failed =
    props.model.failed ||
    item.status === "failed" ||
    metadataIndicatesError(item.type === "dynamic_tool" ? item.metadata : undefined) ||
    Boolean(output.error) ||
    ptc?.failed === true ||
    ptc?.traces.some((trace) => trace.status === "error") === true;

  const outputSection =
    displayOutput.length > 0 || output.images.length > 0 || output.pending || output.error ? (
      <CodeEngineOutputDisclosureRow
        outputText={displayOutput}
        output={output}
        failed={failed}
        defaultOpen={!hasTraces}
        density={props.density}
      />
    ) : null;
  if (!hasTraces) {
    return (
      <div
        data-code-engine-tool-card
        data-view="output"
        data-density={props.density}
        className="min-w-0"
      >
        {outputSection ?? (
          <div className="px-1.5 py-1 font-mono text-2xs text-muted-foreground italic">
            {gt`(no output)`}
          </div>
        )}
      </div>
    );
  }

  const traces = ptc!.traces;
  const omittedTraces = ptc!.omittedTraces;
  const visibleTraces = showAllTraces ? traces : traces.slice(-DEFAULT_VISIBLE_TRACES);
  const hiddenCount = traces.length - visibleTraces.length;

  return (
    <div
      data-code-engine-tool-card
      data-view="traces"
      data-density={props.density}
      data-truncated={ptc?.truncated ? "true" : undefined}
      className="min-w-0"
    >
      {hiddenCount > 0 || showAllTraces ? (
        <div className="py-0.5">
          <Button
            type="button"
            size="micro"
            variant="ghost-muted"
            aria-expanded={showAllTraces}
            onClick={() => setShowAllTraces((open) => !open)}
          >
            {showAllTraces ? (
              <ChevronDownIcon aria-hidden className="size-3" />
            ) : (
              <ChevronRightIcon aria-hidden className="size-3" />
            )}
            {showAllTraces
              ? gt`Collapse traces`
              : gt`Expand other ${{ count: hiddenCount }} traces`}
          </Button>
        </div>
      ) : null}
      <ol role="list" className="m-0 flex list-none flex-col gap-px p-0">
        {visibleTraces.map((trace) => (
          <CodeEngineTraceRow
            key={
              trace.seq !== null
                ? `seq-${trace.seq}`
                : `${trace.wave ?? "none"}:${trace.capability}:${trace.target}:${trace.durationMs ?? "none"}:${trace.status}`
            }
            trace={trace}
          />
        ))}
      </ol>
      {omittedTraces > 0 ? (
        <div className="px-1.5 py-1 text-2xs text-muted-foreground">
          {gt`${{ count: omittedTraces }} earlier traces omitted`}
        </div>
      ) : null}
      {outputSection}
    </div>
  );
}

function CodeEngineToolCardDetails(props: ToolCardDetailProps) {
  return props.entry.projectedItem ? <CodeEngineToolCardDetailsContent {...props} /> : null;
}

export const codeEngineToolCardRenderer: ToolCardRenderer = {
  id: "code-engine",
  priority: CODE_ENGINE_TOOL_CARD_PRIORITY,
  matches: isCodeEngineToolCardEntry,
  renderHeader: (props) => <CodeEngineToolCardHeader {...props} />,
  renderHeaderActions: (props) =>
    canOpenCodeEngineModal(props.entry) ? <CodeEngineToolCardHeaderActions {...props} /> : null,
  renderDetails: (props) => <CodeEngineToolCardDetails {...props} />,
};
