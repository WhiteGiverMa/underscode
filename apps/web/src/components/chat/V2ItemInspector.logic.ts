import type {
  OrchestrationV2FileChangeDetail,
  OrchestrationV2TurnItem,
  RunId,
} from "@t3tools/contracts";
import {
  repositoryFilePath,
  turnHasChanges,
} from "@t3tools/client-runtime/state/thread-repositories";
import { turnItemHasDetail } from "@t3tools/client-runtime/work-log/item-detail";
import { isHostPath, resolveWorkspaceFilePath } from "@t3tools/shared/path";
import { collectToolFilePaths } from "@t3tools/shared/toolActivity";
import type { TurnDiffSummary } from "../../types";

export function fileReadNotFoundText(
  item: OrchestrationV2TurnItem,
  output: string | null,
  cwd: string | undefined,
): string | null {
  if (item.type !== "dynamic_tool" || item.status !== "failed") return null;
  const match = /^(File not found:)[ \t]*([^\r\n]+)$/.exec(output?.trim() ?? "");
  const path = match?.[2]?.trim();
  if (!match || !path) return null;
  if (isHostPath(path)) return `${match[1]} ${path}`;

  const paths = collectToolFilePaths({ input: item.input });
  const [inputPath] = paths;
  const relative = path.replaceAll("\\", "/").replace(/^\.\//, "");
  const absoluteInput =
    paths.length === 1 &&
    inputPath &&
    isHostPath(inputPath) &&
    inputPath.replaceAll("\\", "/").endsWith(`/${relative}`)
      ? inputPath
      : undefined;
  const resolvedPath = absoluteInput ?? (cwd ? resolveWorkspaceFilePath(path, cwd) : path);
  return `${match[1]} ${resolvedPath}`;
}

function editPath(path: string, workspaceRoot: string | undefined): string {
  return workspaceRoot ? resolveWorkspaceFilePath(path, workspaceRoot) : path;
}

function formatFileChangeLine(
  change: OrchestrationV2FileChangeDetail,
  workspaceRoot: string | undefined,
): string {
  const path = editPath(change.path, workspaceRoot);
  const fileTypes = [change.fileType, change.mimeType].filter(Boolean).join(", ");
  const fileType = fileTypes ? ` (${fileTypes})` : "";
  const { operation, oldPath } = change;
  if (oldPath) {
    return `${operation} ${editPath(oldPath, workspaceRoot)} → ${path}${fileType}`;
  }
  return `${operation} ${path}${fileType}`;
}

export function fileChangeInspectorPaths(
  item: Pick<Extract<OrchestrationV2TurnItem, { type: "file_change" }>, "fileName" | "changes">,
  workspaceRoot: string | undefined,
) {
  const changes = item.changes ?? [];
  const change = changes.length === 1 ? changes[0] : undefined;
  if (changes.length === 0) {
    return { filePath: editPath(item.fileName, workspaceRoot), lines: [] };
  }
  if (
    change &&
    !change.oldPath &&
    !change.fileType &&
    !change.mimeType &&
    (change.operation === "update" || change.operation === "modify")
  ) {
    return { filePath: editPath(change.path, workspaceRoot), lines: [] };
  }
  return {
    filePath: null,
    lines: changes.map((change) => ({
      key: JSON.stringify([change.operation, change.oldPath, change.path]),
      text: formatFileChangeLine(change, workspaceRoot),
    })),
  };
}

/** The row label is the file's path or its workspace-relative tail, so the row names the file. */
export function labelNamesFile(label: string, filePath: string): boolean {
  const text = label.trim().replaceAll("\\", "/");
  const path = filePath.replaceAll("\\", "/");
  return text.length > 0 && (path === text || path.endsWith(`/${text}`));
}

export function inspectorRepeatsLabel(item: OrchestrationV2TurnItem, label: string): boolean {
  const text = label.trim();
  if (!text) return false;
  switch (item.type) {
    case "system_notice":
      return item.message.trim() === text;
    case "notification":
      return (
        item.detail?.trim() === text ||
        (item.source.kind === "command" && item.summary === text && !turnItemHasDetail(item))
      );
    case "approval_request":
      return item.prompt?.trim() === text;
    case "file_search":
      return !item.results?.length && item.pattern?.trim() === text;
    case "web_search":
      return !item.results?.length && item.patterns?.join("\n").trim() === text;
    default:
      return false;
  }
}

/** The row label already shows a search pattern unless the provider titled the search itself. */
export function fileSearchInspectorShowsPattern(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "file_search" }>,
): boolean {
  const pattern = item.pattern?.trim();
  return Boolean(pattern && item.title && !item.title.includes(pattern));
}

export function inspectorHasDetail(item: OrchestrationV2TurnItem): boolean {
  return item.type === "file_search"
    ? Boolean(item.results?.length) || fileSearchInspectorShowsPattern(item)
    : turnItemHasDetail(item);
}

export interface FileChangeCheckpointFallback {
  readonly turnId: RunId;
  readonly filePath: string | null;
}

function normalizeComparableFilePath(raw: string): string {
  let normalized = raw.trim().replaceAll("\\", "/");
  if (/^\/+[A-Za-z]:\//.test(normalized)) {
    normalized = normalized.replace(/^\/+/, "");
  }
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  while (normalized.length > 1 && normalized.endsWith("/")) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

function isWindowsDrivePath(normalized: string): boolean {
  return /^[A-Za-z]:(?:\/|$)/.test(normalized);
}

function comparablePathsEqual(left: string, right: string, ignoreCase: boolean): boolean {
  return ignoreCase ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function relativePathWithinFolder(
  targetPath: string,
  folderPath: string | undefined,
): string | null {
  if (!folderPath) return null;
  const normTarget = normalizeComparableFilePath(targetPath);
  const normFolder = normalizeComparableFilePath(folderPath);
  if (!normFolder || !normTarget) return null;
  const ignoreCase = isWindowsDrivePath(normFolder) || isWindowsDrivePath(normTarget);
  const prefix = normFolder === "/" ? "/" : `${normFolder}/`;
  const startsWith = ignoreCase
    ? normTarget.toLowerCase().startsWith(prefix.toLowerCase())
    : normTarget.startsWith(prefix);
  if (!startsWith) return null;
  return normTarget.slice(prefix.length);
}

function isPlainRelativeCandidate(normPath: string): boolean {
  return (
    normPath.length > 0 &&
    !normPath.startsWith("/") &&
    !isWindowsDrivePath(normPath) &&
    normPath !== ".." &&
    !normPath.startsWith("../")
  );
}

/**
 * Resolves a turn checkpoint diff fallback when a historical `file_change` item carries no
 * recorded inline `diffStr` / `oldStr` / `newStr` payload. Returns `null` when no checkpoint
 * covers the edited path (for example, an external out-of-workspace path).
 */
export function resolveFileChangeCheckpointFallback(input: {
  readonly item: Pick<
    Extract<OrchestrationV2TurnItem, { type: "file_change" }>,
    "runId" | "fileName" | "changes"
  >;
  readonly workspaceRoot: string | undefined;
  readonly checkpoints: ReadonlyArray<TurnDiffSummary>;
}): FileChangeCheckpointFallback | null {
  const { item, workspaceRoot, checkpoints } = input;
  if (item.runId === null || checkpoints.length === 0) return null;
  const summary = checkpoints.find((candidate) => candidate.runId === item.runId);
  if (!summary || !turnHasChanges(summary)) return null;

  const candidatePaths =
    item.changes && item.changes.length > 0
      ? item.changes.map((change) => change.path)
      : [item.fileName];
  const rootIgnoreCase =
    workspaceRoot !== undefined && isWindowsDrivePath(normalizeComparableFilePath(workspaceRoot));

  for (const rawCandidate of candidatePaths) {
    const normCandidate = normalizeComparableFilePath(rawCandidate);
    if (!normCandidate) continue;

    const rootRelative =
      relativePathWithinFolder(rawCandidate, workspaceRoot) ??
      (isPlainRelativeCandidate(normCandidate) ? normCandidate : null);
    if (rootRelative !== null) {
      const ignoreCase = rootIgnoreCase || isWindowsDrivePath(normCandidate);
      const matchedRoot = summary.files.find((file) =>
        comparablePathsEqual(normalizeComparableFilePath(file.path), rootRelative, ignoreCase),
      );
      if (matchedRoot) {
        return { turnId: summary.runId, filePath: matchedRoot.path };
      }
      if (
        summary.status === "ready" &&
        summary.filesTotal !== undefined &&
        summary.filesTotal.count > summary.files.length
      ) {
        return { turnId: summary.runId, filePath: rootRelative };
      }
    }

    for (const repo of summary.repositories ?? []) {
      const repoIgnoreCase =
        rootIgnoreCase ||
        isWindowsDrivePath(normalizeComparableFilePath(repo.cwd)) ||
        isWindowsDrivePath(normCandidate);
      const repoRelative =
        relativePathWithinFolder(rawCandidate, repo.cwd) ??
        (repo.relativePath && isPlainRelativeCandidate(normCandidate)
          ? relativePathWithinFolder(normCandidate, repo.relativePath)
          : null);
      if (repoRelative !== null) {
        const matchedRepoFile = repo.files.find((file) =>
          comparablePathsEqual(
            normalizeComparableFilePath(file.path),
            repoRelative,
            repoIgnoreCase,
          ),
        );
        if (matchedRepoFile) {
          return {
            turnId: summary.runId,
            filePath: repositoryFilePath(repo.relativePath ?? "", matchedRepoFile.path),
          };
        }
        if (
          !repo.baselineMissing &&
          repo.filesTotal !== undefined &&
          repo.filesTotal.count > repo.files.length
        ) {
          return {
            turnId: summary.runId,
            filePath: repositoryFilePath(repo.relativePath ?? "", repoRelative),
          };
        }
      }
    }
  }

  return null;
}
