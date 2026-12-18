import type { OrchestrationV2Notification, ToolLifecycleItemType } from "@t3tools/contracts";

export function truncatedCommandNotificationPrefix(
  notification: Pick<OrchestrationV2Notification, "source" | "summary">,
): string | undefined {
  if (notification.source.kind !== "command") return undefined;
  // Match the single-command summary written by backgroundWorkNotification.
  return /^Command "(.+)…" (?:finished|failed|was stopped|updated)(?: \(exit -?\d+\))?$/u.exec(
    notification.summary,
  )?.[1];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

const MAX_SKILL_NAME_BYTES = 256;
const skillNameEncoder = new TextEncoder();

export function boundedSkillName(value: unknown): string | undefined {
  if (
    typeof value !== "string" ||
    value.length > MAX_SKILL_NAME_BYTES ||
    /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)
  ) {
    return undefined;
  }
  const name = value.trim();
  return name && skillNameEncoder.encode(name).byteLength <= MAX_SKILL_NAME_BYTES
    ? name
    : undefined;
}

function extractTextFromSkillOutput(output: unknown): string | undefined {
  if (typeof output === "string") {
    return output;
  }
  const record = asRecord(output);
  if (!record) {
    return undefined;
  }
  if (typeof record.text === "string") {
    return record.text;
  }
  if (Array.isArray(record.content)) {
    for (const part of record.content.slice(0, 16)) {
      const partRecord = asRecord(part);
      if (partRecord?.type === "text" && typeof partRecord.text === "string") {
        return partRecord.text;
      }
    }
  }
  return undefined;
}

export function extractSkillNameFromOutput(output: unknown): string | undefined {
  const text = extractTextFromSkillOutput(output);
  if (!text) {
    return undefined;
  }
  const match = /<skill_content\b[^>]*\sname=(?:"([^"]+)"|'([^']+)')/iu.exec(text.slice(0, 4096));
  return boundedSkillName(match?.[1] ?? match?.[2]);
}

export function isSkillFilePath(path: string): boolean {
  const trimmed = path.trim();
  if (!trimmed) {
    return false;
  }
  const baseName = trimmed.split(/[\\/]/u).at(-1);
  return baseName?.toLowerCase() === "skill.md";
}

export function claudeSkillInvocation(
  toolName: string | null | undefined,
  input: unknown,
  output?: unknown,
): { readonly name: string; readonly args: string | undefined } | undefined {
  if (toolName !== "Skill" && toolName !== "skill") return undefined;
  const record = asRecord(input);
  const name =
    boundedSkillName(record?.skill) ??
    boundedSkillName(record?.name) ??
    extractSkillNameFromOutput(output) ??
    boundedSkillName(record?.id);
  return name === undefined ? undefined : { name, args: asTrimmedString(record?.args) };
}

export function isJavaScriptReplTool(toolName: string | null | undefined): boolean {
  return toolName === "js" || toolName === "cua_repl.js" || toolName === "node_repl.js";
}

export function isOpenCodeCodeModeTool(
  toolName: string | null | undefined,
  driver?: string | null,
): boolean {
  return (
    typeof toolName === "string" && toolName.toLowerCase() === "execute" && driver === "opencode"
  );
}

export const MANAGED_CODE_ENGINE = "code-engine";

export function isCodeEngineServer(name: string): boolean {
  return /^(?:t3u[-_](?:s[-_])?[a-f0-9]{8}[-_])?(?:underscode[-_]ce|code[-_]?engine|mcplex|agy[-_]?ptc)$/iu.test(
    name,
  );
}

export function codeEngineToolIdentity(name: string) {
  const match =
    /^(?:Run(?:ning)?\s+)?(?:mcp__?)?(.+?)(?:__|[./_])(exec|vm_exec|docs|read|spawn|task)\??$/iu.exec(
      name,
    );
  return match?.[1] && match[2] && isCodeEngineServer(match[1])
    ? { server: match[1], tool: match[2].toLowerCase() }
    : undefined;
}

export function isCodeEngineExecTool(
  toolName: string | null | undefined,
  driver?: string | null,
): boolean {
  if (isOpenCodeCodeModeTool(toolName, driver)) return true;
  if (!toolName) return false;
  const tool = codeEngineToolIdentity(toolName)?.tool;
  return (
    tool === "exec" ||
    tool === "vm_exec" ||
    /^(?:(?:mcp__)?remote[-_]pc[-_]mcp[-_]gateway(?:__|\.|\/))?code_exec$/iu.test(toolName)
  );
}

export const COMPUTER_USE_TOOL_SOURCE = {
  key: "computer-use",
  name: "Computer Use",
  kind: "computer",
} as const;

export function dynamicToolSurface(toolName: string | null | undefined, input: unknown) {
  if (toolName === "cua_repl.js") return "computer" as const;
  const code = asRecord(input)?.code;
  return isJavaScriptReplTool(toolName) &&
    typeof code === "string" &&
    (/\bsky\s*\./u.test(code) || /["']@oai\/sky["']/u.test(code))
    ? ("computer" as const)
    : undefined;
}

export type DynamicToolTitle =
  | { readonly kind: "title"; readonly title: string }
  | { readonly kind: "computer-use" }
  | { readonly kind: "run-javascript" }
  | { readonly kind: "skill"; readonly name: string };

function normalizeToolTitlePreview(value: string): string | undefined {
  const normalized = value.trim().replace(/\s+/gu, " ");
  return normalized.length > 0 ? normalized.replace(/^(.{119}).{2,}$/u, "$1…") : undefined;
}

function codeEngineExecInputFields(input: unknown): {
  readonly title: string | undefined;
  readonly code: string | undefined;
  readonly toolSummary: string | undefined;
} {
  const record = asRecord(input);
  const nested = asRecord(record?.Arguments) ?? asRecord(record?.arguments);
  const title = asTrimmedString(record?.title) ?? asTrimmedString(nested?.title);
  const code =
    typeof record?.code === "string" && record.code.trim().length > 0
      ? record.code
      : typeof nested?.code === "string" && nested.code.trim().length > 0
        ? nested.code
        : undefined;
  const toolSummary = asTrimmedString(record?.toolSummary) ?? asTrimmedString(nested?.toolSummary);
  return { title, code, toolSummary };
}

export function describeDynamicToolTitle(
  toolName: string | null | undefined,
  input: unknown,
  retainedTitle?: string | null,
  output?: unknown,
  driver?: string | null,
): DynamicToolTitle | undefined {
  if (toolName && isCodeEngineExecTool(toolName, driver)) {
    const { title: intent, code, toolSummary } = codeEngineExecInputFields(input);
    if (intent) return { kind: "title", title: intent };
    const firstLine = code !== undefined ? /\S[^\r\n]*/u.exec(code)?.[0] : undefined;
    const isLineComment = firstLine?.startsWith("//") ?? false;
    if (isLineComment && firstLine !== undefined) {
      const commentPreview = normalizeToolTitlePreview(firstLine.replace(/^\/\/\s*/u, ""));
      if (commentPreview) return { kind: "title", title: commentPreview };
    }
    if (toolSummary) {
      const summaryPreview = normalizeToolTitlePreview(toolSummary);
      if (summaryPreview) return { kind: "title", title: summaryPreview };
    }
    if (!isLineComment && firstLine !== undefined) {
      const codePreview = normalizeToolTitlePreview(firstLine);
      if (codePreview) return { kind: "title", title: codePreview };
    }
    const retained = asTrimmedString(retainedTitle);
    const retainedLower = retained?.toLowerCase();
    const fallbackTitle = isOpenCodeCodeModeTool(toolName, driver) ? "Execute" : toolName;
    return {
      kind: "title",
      title:
        retained &&
        retainedLower !== "exec" &&
        retainedLower !== "execute" &&
        !isCodeEngineExecTool(retained, driver)
          ? retained
          : fallbackTitle,
    };
  }
  if (isJavaScriptReplTool(toolName)) {
    const title = asTrimmedString(retainedTitle);
    const meaningfulTitle =
      title && title.toLowerCase() !== "js" && title.toLowerCase() !== toolName?.toLowerCase()
        ? title
        : undefined;
    const shown = asTrimmedString(asRecord(input)?.title) ?? meaningfulTitle;
    if (shown) return { kind: "title", title: shown };
    return dynamicToolSurface(toolName, input) === "computer"
      ? { kind: "computer-use" }
      : { kind: "run-javascript" };
  }
  const skill = claudeSkillInvocation(toolName, input, output);
  return skill === undefined ? undefined : { kind: "skill", name: skill.name };
}

export function dynamicToolTitle(
  toolName: string | null | undefined,
  input: unknown,
  retainedTitle?: string | null,
  output?: unknown,
  driver?: string | null,
): string | undefined {
  const title = describeDynamicToolTitle(toolName, input, retainedTitle, output, driver);
  switch (title?.kind) {
    case undefined:
      return undefined;
    case "title":
      return title.title;
    case "computer-use":
      return "Computer use";
    case "run-javascript":
      return "Run JavaScript";
    case "skill":
      return `Skill: ${title.name}`;
  }
}

function recordHasKeys(
  value: Record<string, unknown> | undefined,
): value is Record<string, unknown> {
  return value !== undefined && Object.keys(value).length > 0;
}

function normalizeCommandValue(value: unknown): string | undefined {
  const direct = asTrimmedString(value);
  if (direct) {
    return direct;
  }
  if (!Array.isArray(value)) {
    return undefined;
  }
  const parts: string[] = [];
  for (const entry of value) {
    const part = asTrimmedString(entry);
    if (part !== undefined) {
      parts.push(part);
    }
  }
  return parts.length > 0 ? parts.join(" ") : undefined;
}

function stripTrailingExitCode(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) {
    return undefined;
  }
  const match = /^(?<output>[\s\S]*?)(?:\s*<exited with exit code \d+>)\s*$/iu.exec(trimmed);
  const output = match?.groups?.output?.trim() ?? trimmed;
  return output.length > 0 ? output : undefined;
}

function extractCommandFromTitle(title: string | undefined): string | undefined {
  if (!title) {
    return undefined;
  }
  const backtickMatch = /`([^`]+)`/u.exec(title);
  return backtickMatch?.[1]?.trim() || undefined;
}

function extractToolCommand(data: Record<string, unknown> | undefined, title: string | undefined) {
  const item = asRecord(data?.item);
  const itemInput = asRecord(item?.input);
  const itemResult = asRecord(item?.result);
  const rawInput = asRecord(data?.rawInput);
  const candidates = [
    normalizeCommandValue(item?.command),
    normalizeCommandValue(itemInput?.command),
    normalizeCommandValue(itemResult?.command),
    normalizeCommandValue(data?.command),
    normalizeCommandValue(rawInput?.command),
  ];
  const direct = candidates.find((candidate) => candidate !== undefined);
  if (direct) {
    return direct;
  }
  const executable = asTrimmedString(rawInput?.executable);
  const args = normalizeCommandValue(rawInput?.args);
  if (executable && args) {
    return `${executable} ${args}`;
  }
  if (executable) {
    return executable;
  }
  return extractCommandFromTitle(title);
}

const PATH_KEYS = [
  "path",
  "filePath",
  "file_path",
  "relativePath",
  "filename",
  "fileName",
  "newPath",
  "oldPath",
] as const;

function collectPaths(value: unknown, paths: string[], seen: Set<string>, depth: number): void {
  if (depth > 4 || paths.length >= 8) {
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      collectPaths(entry, paths, seen, depth + 1);
      if (paths.length >= 8) {
        return;
      }
    }
    return;
  }
  const record = asRecord(value);
  if (!record) {
    return;
  }
  for (const key of PATH_KEYS) {
    const candidate = record[key];
    if (typeof candidate !== "string" || !candidate.trim() || seen.has(candidate)) {
      continue;
    }
    seen.add(candidate);
    paths.push(candidate);
    if (paths.length >= 8) {
      return;
    }
  }
  for (const nestedKey of ["locations", "item", "input", "result", "rawInput", "data", "changes"]) {
    if (!(nestedKey in record)) {
      continue;
    }
    collectPaths(record[nestedKey], paths, seen, depth + 1);
    if (paths.length >= 8) {
      return;
    }
  }
}

export function collectToolFilePaths(data: unknown): string[] {
  const paths: string[] = [];
  collectPaths(data, paths, new Set<string>(), 0);
  return paths;
}

function extractPrimaryPath(data: Record<string, unknown> | undefined): string | undefined {
  return collectToolFilePaths(data)[0];
}

/**
 * A null field clears it (ACP v2) and a nonempty rawInput replaces the previous one.
 * An empty rawInput keeps the previous one; later ACP updates often resend an empty object.
 */
export function mergeToolActivityData(
  previous: unknown,
  next: unknown,
): Record<string, unknown> | undefined {
  const previousRecord = asRecord(previous);
  const nextRecord = asRecord(next);
  if (!nextRecord) {
    return previousRecord;
  }
  const merged = { ...previousRecord, ...nextRecord };
  for (const [key, value] of Object.entries(merged)) {
    if (value === null) {
      delete merged[key];
    }
  }
  if (!previousRecord || nextRecord.rawInput === null) {
    return merged;
  }
  const previousInput = asRecord(previousRecord.rawInput);
  const nextInput = asRecord(nextRecord.rawInput);
  const rawInput = recordHasKeys(nextInput) ? nextInput : (previousInput ?? nextInput);
  if (recordHasKeys(rawInput)) {
    merged.rawInput = rawInput;
  } else {
    delete merged.rawInput;
  }
  return merged;
}

function normalizeEquivalentValue(value: string | undefined): string | undefined {
  const trimmed = asTrimmedString(value);
  if (!trimmed) {
    return undefined;
  }
  return trimmed
    .replace(/\s+/gu, " ")
    .replace(/\s+(?:complete|completed|started)\s*$/iu, "")
    .trim();
}

function isEquivalent(left: string | undefined, right: string | undefined): boolean {
  const normalizedLeft = normalizeEquivalentValue(left)?.toLowerCase();
  const normalizedRight = normalizeEquivalentValue(right)?.toLowerCase();
  return normalizedLeft !== undefined && normalizedLeft === normalizedRight;
}

export type ToolActivityAction = "command" | "read" | "file_change" | "search" | "other";

function toolNameToken(value: string | undefined): string | undefined {
  const trimmed = asTrimmedString(value);
  if (!trimmed || /__|[./]/u.test(trimmed)) {
    return undefined;
  }
  return trimmed.replace(/[_\s-]/gu, "").toLowerCase();
}

export function classifyToolActivity(input: {
  readonly itemType?: ToolLifecycleItemType | string | null | undefined;
  readonly requestKind?: string | null | undefined;
  readonly title?: string | undefined;
  readonly data?: Record<string, unknown> | undefined;
}): ToolActivityAction {
  const itemType = input.itemType ?? undefined;
  const requestKind = asTrimmedString(input.requestKind)?.toLowerCase();
  const kind = asTrimmedString(input.data?.kind)?.toLowerCase();
  const toolName = toolNameToken(
    asTrimmedString(input.data?.toolName) ?? asTrimmedString(asRecord(input.data?.item)?.tool),
  );

  if (itemType === "command_execution") {
    return "command";
  }
  if (itemType === "image_view") {
    return "read";
  }
  if (itemType === "file_change") {
    return "file_change";
  }
  if (itemType === "web_search") {
    return "search";
  }
  if (requestKind === "command" || kind === "execute") {
    return "command";
  }
  if (
    requestKind === "file-change" ||
    kind === "edit" ||
    kind === "move" ||
    kind === "delete" ||
    kind === "write"
  ) {
    return "file_change";
  }
  if (
    kind === "search" ||
    toolName === "find" ||
    toolName === "grep" ||
    toolName === "glob" ||
    toolName === "rg" ||
    toolName === "ls"
  ) {
    return "search";
  }
  if (requestKind === "file-read" || kind === "read") {
    return "read";
  }
  if (toolName === "terminal" || toolName === "bash" || toolName === "shell") {
    return "command";
  }
  if (toolName === "read" || toolName === "readfile") {
    return "read";
  }
  return "other";
}

const SEARCH_QUERY_KEYS = ["pattern", "query", "searchTerm", "regex", "grep", "needle"] as const;
const SEARCH_GLOB_KEYS = [
  "glob",
  "globPattern",
  "glob_pattern",
  "include",
  "filePattern",
  "file_pattern",
] as const;
const SEARCH_TARGET_KEYS = [
  "path",
  "target_directory",
  "targetDirectory",
  "directory",
  "cwd",
  "root",
] as const;

function firstInputString(
  record: Record<string, unknown> | undefined,
  keys: readonly string[],
): string | undefined {
  if (!record) {
    return undefined;
  }
  for (const key of keys) {
    const value = asTrimmedString(record[key]);
    if (value) {
      return value;
    }
  }
  return undefined;
}

function searchInputRecord(
  data: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  return (
    [data?.rawInput, data?.input, asRecord(data?.item)?.input]
      .map(asRecord)
      .find((record) => recordHasKeys(record ?? undefined)) ?? data
  );
}

function searchTargetName(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  return value.split(/[\\/]/u).findLast((part) => part.length > 0 && part !== ".");
}

export function searchToolLabelParts(data: Record<string, unknown> | undefined) {
  const input = searchInputRecord(data);
  return {
    query: firstInputString(input, SEARCH_QUERY_KEYS),
    glob: firstInputString(input, SEARCH_GLOB_KEYS),
    target: searchTargetName(firstInputString(input, SEARCH_TARGET_KEYS)),
  };
}

export function formatSearchToolLabel(
  data: Record<string, unknown> | undefined,
): string | undefined {
  const { query, glob, target } = searchToolLabelParts(data);
  if (query && target) {
    return `Searched ${query} in ${target}`;
  }
  if (glob && target) {
    return `Searched files ${glob} in ${target}`;
  }
  if (glob) {
    return `Searched files ${glob}`;
  }
  if (query) {
    return `Searched ${query}`;
  }
  if (target) {
    return `Searched in ${target}`;
  }
  return undefined;
}

export function formatReadToolLabel(path: string, extraCount = 0): string {
  const trimmed = path.trim();
  const suffix = extraCount > 0 ? ` +${extraCount} more` : "";
  if (!trimmed) {
    return `Read file${suffix}`;
  }
  return isSkillFilePath(trimmed) ? `Read skill ${trimmed}${suffix}` : `Read ${trimmed}${suffix}`;
}

export interface ToolActivityPresentationInput {
  readonly itemType?: ToolLifecycleItemType | null | undefined;
  readonly title?: string | null | undefined;
  readonly detail?: string | null | undefined;
  readonly data?: unknown;
  readonly fallbackSummary?: string | null | undefined;
}

export interface ToolActivityPresentation {
  readonly summary: string;
  readonly detail?: string | undefined;
}

export function deriveToolActivityPresentation(
  input: ToolActivityPresentationInput,
): ToolActivityPresentation {
  const title = asTrimmedString(input.title);
  const detail = stripTrailingExitCode(asTrimmedString(input.detail));
  const fallbackSummary = asTrimmedString(input.fallbackSummary) ?? "Tool";
  const data = asRecord(input.data);
  const command = extractToolCommand(data, title);
  const primaryPath = extractPrimaryPath(data);
  const action = classifyToolActivity({
    itemType: input.itemType,
    title,
    data,
  });

  if (action === "command") {
    return {
      summary: "Ran command",
      ...(command ? { detail: command } : {}),
    };
  }

  if (action === "read") {
    if (primaryPath) {
      return {
        summary: formatReadToolLabel(primaryPath),
      };
    }
    return {
      summary: "Read file",
    };
  }

  if (action === "file_change") {
    return {
      summary: "Changed files",
      ...(primaryPath ? { detail: primaryPath } : {}),
    };
  }

  if (action === "search") {
    const searchLabel = formatSearchToolLabel(data);
    if (searchLabel) {
      return { summary: searchLabel };
    }
    return {
      summary: "Searched files",
    };
  }

  if (detail && !isEquivalent(detail, title) && !isEquivalent(detail, fallbackSummary)) {
    return {
      summary: title ?? fallbackSummary,
      detail,
    };
  }

  return {
    summary: title ?? fallbackSummary,
  };
}
