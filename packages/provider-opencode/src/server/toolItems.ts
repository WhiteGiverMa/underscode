import { FileDiff } from "@opencode/schema/file-diff";
import { DateTime } from "effect";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import { parseGrepOutput } from "@t3tools/shared/grepOutput";
import {
  codeEngineSource,
  managedTraceReader,
  resolveCodeEngineMetadata,
  type ManagedTraceCalls,
} from "@t3tools/provider-core/server/managedCodeEngine";
import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import { HTML_RENDER_TOOL_NAME } from "@t3tools/shared/htmlRender";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import {
  boundedSkillName,
  codeEngineToolIdentity,
  dynamicToolTitle,
  extractSkillNameFromOutput,
  formatReadToolLabel,
  formatSearchToolLabel,
  isCodeEngineExecTool,
} from "@t3tools/shared/toolActivity";
import {
  compactToolResultPtcMetadata,
  extractCodeEnginePtcMetadata,
  MAX_PTC_TRACES,
  MAX_TOOL_OUTPUT_IMAGES,
  readToolOutputImage,
  SEND_TO_USER_TOOL_NAME,
  sentMessageFromToolItem,
  type ToolOutputImage,
} from "@t3tools/shared/toolOutput";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export function openCodeToolOutput(
  output: string | undefined,
  files: ReadonlyArray<{ readonly uri: string; readonly mime: string }> = [],
) {
  const images: Array<ToolOutputImage & { type: "image" }> = [];
  for (const file of files) {
    const match = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(file.uri);
    if (match?.[1]?.toLowerCase() !== file.mime.toLowerCase()) continue;
    const image = readToolOutputImage({ type: "image", mimeType: file.mime, data: match?.[2] });
    if (image === null) continue;
    images.push({ type: "image", ...image });
    if (images.length === MAX_TOOL_OUTPUT_IMAGES) break;
  }
  return images.length === 0
    ? output
    : { content: [...(output ? [{ type: "text", text: output }] : []), ...images] };
}

// Search results stay on the timeline wire, so keep their text a preview.
const SEARCH_PREVIEW_MAX_CHARS = 8_000;

const searchPreview = (output: string) =>
  output.slice(
    0,
    splitsSurrogatePair(output, SEARCH_PREVIEW_MAX_CHARS)
      ? SEARCH_PREVIEW_MAX_CHARS - 1
      : SEARCH_PREVIEW_MAX_CHARS,
  );

type ToolItemBase = Omit<
  Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>,
  "type" | "toolName" | "input" | "output" | "metadata"
>;

function openCodeToolProjectionKind(
  toolName: string,
): "command_execution" | "file_change" | "file_search" | "web_search" | "dynamic_tool" {
  if (toolName.startsWith("mcp__") || resolveT3McpToolId(toolName) !== null) return "dynamic_tool";
  const normalized = toolName.toLowerCase();
  if (normalized === "todowrite") {
    return "dynamic_tool";
  }
  if (normalized.includes("bash") || normalized.includes("shell")) {
    return "command_execution";
  }
  if (normalized.includes("edit") || normalized.includes("write") || normalized.includes("patch")) {
    return "file_change";
  }
  if (normalized.includes("web") || normalized === "codesearch" || normalized === "code_search") {
    return "web_search";
  }
  if (normalized === "read") {
    return "dynamic_tool";
  }
  if (
    normalized.includes("glob") ||
    normalized.includes("grep") ||
    normalized.includes("search") ||
    normalized.includes("lsp")
  ) {
    return "file_search";
  }
  return "dynamic_tool";
}

function recordString(input: unknown, ...keys: ReadonlyArray<string>): string | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  for (const key of keys) {
    const value = (input as Record<string, unknown>)[key];
    if (typeof value === "string" && value.trim().length > 0) return value;
  }
  return undefined;
}

function recordText(input: Record<string, unknown>, ...keys: ReadonlyArray<string>) {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string") return value;
  }
  return undefined;
}

function applyPatchChanges(files: ReadonlyArray<unknown>) {
  return files.flatMap((file) => {
    const operation = recordString(file, "type")?.trim();
    const path = recordString(file, "filePath")?.trim();
    if (operation === undefined || path === undefined) return [];
    const movePath = recordString(file, "movePath")?.trim();
    return [movePath ? { operation, path: movePath, oldPath: path } : { operation, path }];
  });
}

const isFileDiff = Schema.is(FileDiff.Info);
const fileOperations = { added: "add", deleted: "delete", modified: "update" };

function fileChangeMetadata(toolName: string, metadata: unknown) {
  const raw = (metadata as { readonly files?: unknown } | null | undefined)?.files;
  const files: ReadonlyArray<unknown> = Array.isArray(raw) ? raw : [];
  const diffs = files.filter(
    (file): file is FileDiff.Info => isFileDiff(file) && file.file.trim().length > 0,
  );
  // OpenCode 2 records one unified patch per file; 1.x apply_patch reports a single diff.
  if (diffs.length > 0) {
    return {
      files: diffs.map(({ file, status }) => ({
        operation: fileOperations[status],
        path: file.trim(),
      })),
      diff: diffs.map(({ patch }) => patch).join("\n"),
      counts: {
        additions: diffs.reduce((sum, file) => sum + file.additions, 0),
        deletions: diffs.reduce((sum, file) => sum + file.deletions, 0),
      },
    };
  }
  return {
    files: toolName === "apply_patch" ? applyPatchChanges(files) : [],
    diff: recordString(metadata, "diff", "patch"),
  };
}

function firstPatchTextPath(patchText: unknown) {
  if (typeof patchText !== "string") return undefined;
  return /^\*\*\* (?:Add|Update|Delete) File:[ \t]*(\S.*)/m.exec(patchText)?.[1]?.trimEnd();
}

function recordNumber(input: unknown, ...keys: ReadonlyArray<string>): number | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  for (const key of keys) {
    const value = (input as Record<string, unknown>)[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
}

function stableJson(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function nativeReadOutput(output: string): string {
  const header = /^<path>[^\r\n]+<\/path>\r?\n<type>(directory|file)<\/type>\r?\n/.exec(output);
  if (header === null) return output;
  const body = output.slice(header[0].length);
  // File lines are numbered; only a closing tag on its own line ends the envelope.
  const envelope =
    header[1] === "directory"
      ? /^<entries>\r?\n([\s\S]*?)\r?\n<\/entries>(?=\r?\n|$)/.exec(body)
      : /^<content>(?:\r?\n)?([\s\S]*?)\r?\n<\/content>(?=\r?\n|$)/.exec(body);
  // OpenCode can append instructions after the envelope; keep that suffix verbatim.
  return envelope === null ? output : envelope[1] + body.slice(envelope[0].length);
}

/** OpenCode's shell tool succeeds when the command exits non-zero. */
export function openCodeCommandFailed(toolName: string, completedMetadata: unknown): boolean {
  const exitCode = recordNumber(completedMetadata, "exit", "exitCode");
  return (
    openCodeToolProjectionKind(toolName) === "command_execution" &&
    exitCode !== undefined &&
    exitCode !== 0
  );
}

function openCodeCodeModeToolCalls(
  completedMetadata: unknown,
  mcpServerName: string,
  toolName: string,
): ReadonlyArray<{ readonly index: number; readonly input: Record<string, unknown> }> {
  if (typeof completedMetadata !== "object" || completedMetadata === null) return [];
  const toolCalls = (completedMetadata as Record<string, unknown>)["toolCalls"];
  if (!Array.isArray(toolCalls)) return [];
  return toolCalls.flatMap((call: unknown, index) => {
    if (typeof call !== "object" || call === null) return [];
    const { tool, status, input } = call as Record<string, unknown>;
    return tool === `${mcpServerName}.${toolName}` &&
      status === "completed" &&
      typeof input === "object" &&
      input !== null
      ? [{ index, input: input as Record<string, unknown> }]
      : [];
  });
}

/** Code Mode reports nested calls with their input but no result, so pages are found by input. */
export function openCodeCodeModeHtmlRenders(
  completedMetadata: unknown,
  mcpServerName: string,
): ReadonlyArray<{ readonly index: number; readonly input: Record<string, unknown> }> {
  return openCodeCodeModeToolCalls(completedMetadata, mcpServerName, HTML_RENDER_TOOL_NAME);
}

/** Code Mode reports nested calls with their input but no result, so sent messages are found by input. */
export function openCodeCodeModeSentMessages(
  completedMetadata: unknown,
  mcpServerName: string,
): ReadonlyArray<{ readonly index: number; readonly input: Record<string, unknown> }> {
  return openCodeCodeModeToolCalls(completedMetadata, mcpServerName, SEND_TO_USER_TOOL_NAME);
}

const MAX_JSON_STRING_UNWRAP_DEPTH = 4;

function stripSentMessageFromJsonText(
  text: string,
  seen: ReadonlySet<string>,
  depth = 0,
): { readonly changed: false } | { readonly changed: true; readonly text: string | undefined } {
  if (depth >= MAX_JSON_STRING_UNWRAP_DEPTH) return { changed: false };
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[") && !trimmed.startsWith('"')) {
    return { changed: false };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed === "string") {
      const inner = stripSentMessageFromJsonText(parsed, seen, depth + 1);
      if (!inner.changed) return { changed: false };
      return {
        changed: true,
        text: inner.text === undefined ? undefined : JSON.stringify(inner.text),
      };
    }
    const stripped = stripSentMessageFromValue(parsed, seen, depth + 1);
    if (stripped === parsed) return { changed: false };
    return {
      changed: true,
      text: stripped === undefined ? undefined : JSON.stringify(stripped),
    };
  } catch {
    return { changed: false };
  }
}

function stripSentMessageFromValue(value: unknown, seen: ReadonlySet<string>, depth = 0): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) {
    const next = value
      .map((entry) => stripSentMessageFromValue(entry, seen, depth))
      .filter((entry) => entry !== undefined);
    if (next.length === value.length && next.every((entry, index) => entry === value[index])) {
      return value;
    }
    return next.length === 0 ? undefined : next;
  }
  const record = value as Record<string, unknown>;
  if (record.type === "text" && typeof record.text === "string") {
    const strippedText = stripSentMessageFromJsonText(record.text, seen, depth);
    if (strippedText.changed) {
      if (strippedText.text !== undefined) {
        return Object.fromEntries(
          Object.entries(record).map(([key, entry]) => [
            key,
            key === "text" ? strippedText.text : entry,
          ]),
        );
      }
      const hasSiblings = Object.keys(record).some((key) => key !== "type" && key !== "text");
      if (!hasSiblings) return undefined;
      return Object.fromEntries(
        Object.entries(record).map(([key, entry]) => [key, key === "text" ? "" : entry]),
      );
    }
    return value;
  }
  let changed = false;
  const entries: Array<readonly [string, unknown]> = [];
  for (const [key, entry] of Object.entries(record)) {
    if (key === "sentMessage" && typeof entry === "string" && seen.has(entry)) {
      changed = true;
      continue;
    }
    const isEnvelopeKey = key === "structuredContent" || key === "result" || key === "content";
    // compactDynamicToolOutput decodes JSON strings under these keys, so suppression must too.
    const strippedText =
      isEnvelopeKey && typeof entry === "string"
        ? stripSentMessageFromJsonText(entry, seen, depth + 1)
        : undefined;
    const stripped = strippedText?.changed
      ? strippedText.text
      : isEnvelopeKey
        ? stripSentMessageFromValue(entry, seen, depth)
        : entry;
    if (stripped !== entry) changed = true;
    if (stripped !== undefined) {
      entries.push([key, stripped]);
    }
  }
  if (!changed) return value;
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

/** Remove a duplicate returned sentMessage from Code Mode text output while preserving other fields/images. */
export function stripOpenCodeReturnedSentMessage(
  toolName: string,
  output: string | undefined,
  seenSentMessages: ReadonlySet<string>,
): string | undefined {
  if (output === undefined || seenSentMessages.size === 0) return output;
  const returned = sentMessageFromToolItem({ toolName, output });
  if (returned === undefined || !seenSentMessages.has(returned)) return output;
  const stripped = stripSentMessageFromJsonText(output, seenSentMessages);
  return stripped.changed ? stripped.text : output;
}

function openCodeExecutePtcMetadata(
  base: {
    readonly startedAt: DateTime.Utc | null;
    readonly completedAt: DateTime.Utc | null;
  },
  metadata: unknown,
  previous: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> | undefined {
  const record =
    typeof metadata === "object" && metadata !== null && !Array.isArray(metadata)
      ? (metadata as Record<string, unknown>)
      : {};
  const rawCalls = Array.isArray(record.toolCalls) ? record.toolCalls : null;
  const hasError =
    record.error === true ||
    (rawCalls === null && record.error === undefined && previous?.error === true);
  if (rawCalls === null && !hasError && previous === undefined) return undefined;

  const traces: Array<Record<string, unknown>> = [];
  let omittedTraces =
    typeof record.omittedTraces === "number" &&
    Number.isSafeInteger(record.omittedTraces) &&
    record.omittedTraces >= 0
      ? record.omittedTraces
      : 0;
  if (rawCalls !== null) {
    for (const raw of rawCalls) {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
      const call = raw as Record<string, unknown>;
      const target = typeof call.tool === "string" ? call.tool.trim() : "";
      if (!target) continue;
      if (traces.length >= MAX_PTC_TRACES) {
        omittedTraces = Math.min(Number.MAX_SAFE_INTEGER, omittedTraces + 1);
        continue;
      }
      const rawStatus = typeof call.status === "string" ? call.status : undefined;
      const status =
        rawStatus === "error" || rawStatus === "failed"
          ? "error"
          : rawStatus === "running" || rawStatus === "pending"
            ? "running"
            : "ok";
      traces.push({
        seq: traces.length + 1,
        capability: "tools.call",
        target,
        input: call.input,
        error: call.error,
        status,
      });
    }
  }

  const durationMs =
    base.startedAt !== null && base.completedAt !== null
      ? Math.max(
          0,
          DateTime.toEpochMillis(base.completedAt) - DateTime.toEpochMillis(base.startedAt),
        )
      : undefined;

  // An explicit empty toolCalls replaces progress. A text-only settlement retains it.
  const ptc =
    rawCalls === null && typeof previous?.ptc === "object"
      ? previous.ptc
      : { traces, omittedTraces };
  return compactToolResultPtcMetadata({ ...ptc, durationMs }, hasError);
}

export const withManagedEngineDetails = Effect.fn("OpenCode.withManagedEngineDetails")(function* (
  item: OrchestrationV2TurnItem,
  alias: string,
  turn: ManagedTraceCalls,
  session: Effect.Effect<McpProviderSessionConfig | undefined>,
  metadata: unknown,
  content: unknown,
): Effect.fn.Return<OrchestrationV2TurnItem> {
  if (item.type !== "dynamic_tool" || !item.toolName) return item;
  const identity = codeEngineToolIdentity(item.toolName);
  if (identity?.server.replaceAll("_", "-") !== alias) return item;
  const managed = { ...item, toolSource: codeEngineSource };
  if (identity.tool !== "exec" && identity.tool !== "vm_exec") return managed;
  const read = yield* managedTraceReader(session, identity.server, { turn, key: item.id, alias });
  if (!read || (item.status !== "completed" && item.status !== "failed")) return managed;
  const meta = typeof metadata === "object" && metadata !== null ? metadata : {};
  const result = "result" in meta ? meta.result : "_meta" in meta ? meta : { _meta: meta };
  const details = yield* resolveCodeEngineMetadata(read, item.id, result, { fallback: content });
  const { metadata: previous, ...base } = managed;
  return details ? { ...base, metadata: { ...previous, ...details } } : base;
});

export function openCodeToolTurnItem(
  base: ToolItemBase,
  tool: {
    readonly name: string;
    readonly input: Record<string, unknown>;
    readonly output: string | undefined;
    readonly completedMetadata: unknown;
    readonly previousExecuteMetadata?: Readonly<Record<string, unknown>> | undefined;
    readonly files?: ReadonlyArray<{ readonly uri: string; readonly mime: string }> | undefined;
    /** Provider-session directory fallback when the tool input does not name one. */
    readonly cwd?: string | undefined;
  },
): OrchestrationV2TurnItem {
  const { input, output } = tool;
  switch (openCodeToolProjectionKind(tool.name)) {
    case "command_execution": {
      const exitCode = recordNumber(tool.completedMetadata, "exit", "exitCode");
      const shell = recordString(tool.completedMetadata, "shell") ?? recordString(input, "shell");
      const cwd = recordString(input, "cwd", "workdir") ?? tool.cwd;
      return {
        ...base,
        type: "command_execution",
        input: recordString(input, "command", "cmd") ?? stableJson(input),
        ...(shell === undefined ? {} : { shell }),
        ...(cwd === undefined ? {} : { cwd }),
        ...(output === undefined ? {} : { output }),
        ...(exitCode === undefined ? {} : { exitCode }),
      };
    }
    case "file_change": {
      const oldStr = recordText(input, "oldString", "oldText");
      const newStr = recordText(input, "newString", "content", "newText");
      const { files, diff, counts } = fileChangeMetadata(tool.name, tool.completedMetadata);
      const diffStr = diff ?? (base.status === "failed" && output?.trim() ? output : undefined);
      // Clients read the diff of a lone add or delete change as raw file contents.
      const lone = files.length === 1 && ["add", "delete"].includes(files[0]?.operation ?? "");
      const changes = lone ? [] : files;
      return {
        ...base,
        type: "file_change",
        fileName:
          recordString(input, "filePath", "path", "file") ??
          files[0]?.path ??
          firstPatchTextPath(input.patchText) ??
          tool.name,
        ...counts,
        ...(oldStr === undefined ? {} : { oldStr }),
        ...(newStr === undefined ? {} : { newStr }),
        ...(diffStr === undefined ? {} : { diffStr }),
        ...(changes.length === 0 ? {} : { changes }),
      };
    }
    case "file_search": {
      const query = recordString(input, "pattern", "query");
      const path = recordString(input, "path", "filePath");
      const pattern = query ?? path;
      const searchRoot = (path ?? pattern)?.trim();
      // Glob lists paths, and a filename like `rules:12:strict.ts` reads as a grep match.
      const isListing = tool.name.toLowerCase().includes("glob");
      return {
        ...base,
        title:
          formatSearchToolLabel(
            isListing && query !== undefined
              ? { globPattern: query, path }
              : { input, ...(pattern === undefined ? {} : { pattern }) },
          ) ?? base.title,
        type: "file_search",
        ...(pattern === undefined ? {} : { pattern }),
        ...(!output?.trim() || searchRoot === undefined
          ? {}
          : {
              results: [
                ...((isListing ? undefined : parseGrepOutput(output, searchRoot)) ?? [
                  { fileName: searchRoot, preview: searchPreview(output) },
                ]),
              ],
            }),
      };
    }
    case "web_search": {
      const pattern = recordString(input, "query", "url", "pattern");
      const url = recordString(input, "url")?.trim();
      return {
        ...base,
        type: "web_search",
        ...(pattern === undefined ? {} : { patterns: [pattern] }),
        ...(!output?.trim()
          ? {}
          : {
              results: [
                {
                  ...(url === undefined ? {} : { url }),
                  snippet: searchPreview(output),
                },
              ],
            }),
      };
    }
    case "dynamic_tool": {
      const normalizedToolName = tool.name.toLowerCase();
      const readPath = recordString(input, "filePath", "path", "file");
      const cleanedOutput =
        tool.name === "read" && output !== undefined ? nativeReadOutput(output) : output;
      const isSkillTool = normalizedToolName === "skill";
      const isCodeModeExecute = isCodeEngineExecTool(tool.name, "opencode");
      const skillName = isSkillTool
        ? (boundedSkillName(recordString(tool.completedMetadata, "name")) ??
          extractSkillNameFromOutput(output) ??
          boundedSkillName(input.name) ??
          boundedSkillName(input.id))
        : undefined;
      const normalizedInput =
        isSkillTool && skillName !== undefined ? { ...input, name: skillName } : input;
      const executeMetadata = !isCodeModeExecute
        ? undefined
        : normalizedToolName === "execute"
          ? openCodeExecutePtcMetadata(base, tool.completedMetadata, tool.previousExecuteMetadata)
          : openCodeEngineMetadata(tool.completedMetadata, output, tool.previousExecuteMetadata);
      return {
        ...base,
        title:
          normalizedToolName === "read" && readPath !== undefined
            ? formatReadToolLabel(readPath)
            : isSkillTool
              ? (dynamicToolTitle(tool.name, normalizedInput, base.title, cleanedOutput) ??
                boundedSkillName(base.title) ??
                tool.name)
              : isCodeModeExecute
                ? (dynamicToolTitle(
                    tool.name,
                    normalizedInput,
                    base.title,
                    cleanedOutput,
                    "opencode",
                  ) ?? "Execute")
                : base.title,
        type: "dynamic_tool",
        toolName: tool.name,
        input: normalizedInput,
        ...(cleanedOutput === undefined && !tool.files?.length
          ? {}
          : { output: openCodeToolOutput(cleanedOutput, tool.files) }),
        ...(executeMetadata === undefined ? {} : { metadata: executeMetadata }),
      };
    }
  }
}

function openCodeEngineMetadata(
  metadata: unknown,
  output: string | undefined,
  previous: Readonly<Record<string, unknown>> | undefined,
) {
  const source = typeof metadata === "object" && metadata !== null ? metadata : {};
  const result = "result" in source ? source.result : undefined;
  const ptc =
    extractCodeEnginePtcMetadata(source)?.ptc ??
    extractCodeEnginePtcMetadata(result)?.ptc ??
    extractCodeEnginePtcMetadata({ _meta: source })?.ptc ??
    previous?.ptc;
  const combined = extractCodeEnginePtcMetadata({ _meta: { ptc }, content: output });
  return compactToolResultPtcMetadata(combined?.ptc, combined?.ptc?.status === "error");
}
