// oxlint-disable effecttsgo/node-builtin-import -- the tool-call normalizer is synchronous
import * as NodeFS from "node:fs";

import { PositiveInt } from "@t3tools/contracts";
import { FILE_HEADERS_ONLY, formatPatch, structuredPatch, type StructuredPatchHunk } from "diff";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const PRE_EDIT_FILE_LIMIT = 1024 * 1024;
// The live preview runs synchronously. One budget covers every chunk in a call: the generic
// ACP formatter's edit-distance limit, plus a size limit that skips diffing entirely.
const EDIT_DIFF_BUDGET = 1_000;
const EDIT_TEXT_BUDGET = 256 * 1024;

/** The edit is too large to preview cheaply; the turn's checkpoint diff still shows it. */
export const ANTIGRAVITY_EDIT_DIFF_OMITTED = Symbol("AntigravityEditDiffOmitted");
const SNIPPET_LABEL = " snippet, line unknown";

/** True when no chunk could be placed; a patch never mixes placed and unplaced chunks. */
export function isAntigravitySnippetPatch(patch: string): boolean {
  return /^@@ .* @@.*$/m.exec(patch)?.[0].endsWith(SNIPPET_LABEL) === true;
}

// The runtime reads a missing, 0 or invalid line as unspecified.
const Line = Schema.optional(Schema.Unknown);
const decodeLine = Schema.decodeUnknownOption(PositiveInt);
const lineOf = (value: unknown) => Option.getOrUndefined(decodeLine(value));

export interface AntigravityEditChunk {
  readonly TargetContent: string;
  readonly ReplacementContent: string;
  readonly StartLine?: unknown;
  readonly EndLine?: unknown;
}

const ReplacementChunk = Schema.Struct({
  TargetContent: Schema.String,
  ReplacementContent: Schema.String,
  StartLine: Line,
  EndLine: Line,
});
const TargetReplacementChunk = Schema.Struct({
  Target: Schema.String,
  Replacement: Schema.String,
  StartLine: Line,
  EndLine: Line,
});
const OldNewStrChunk = Schema.Struct({
  OldStr: Schema.String,
  NewStr: Schema.String,
  StartLine: Line,
  EndLine: Line,
});
const OldNewStringChunk = Schema.Struct({
  OldString: Schema.String,
  NewString: Schema.String,
  StartLine: Line,
  EndLine: Line,
});
const OldNewTextChunk = Schema.Struct({
  OldText: Schema.String,
  NewText: Schema.String,
  StartLine: Line,
  EndLine: Line,
});
const AnyEditChunk = Schema.Union([
  ReplacementChunk,
  TargetReplacementChunk,
  OldNewStrChunk,
  OldNewStringChunk,
  OldNewTextChunk,
]);
type RawEditChunk = typeof AnyEditChunk.Type;

// replace_file_content / edit_file sends one chunk at top level; multi_replace_file_content / edit_file Edits sends a list.
const decodeEditInput = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({ ReplacementChunks: Schema.NonEmptyArray(AnyEditChunk) }),
    Schema.Struct({ Edits: Schema.NonEmptyArray(AnyEditChunk) }),
    AnyEditChunk,
  ]),
);
const decodeWholeFileInput = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({ Content: Schema.String }),
    Schema.Struct({ CodeContent: Schema.String }),
  ]),
);
const decodeLocations = Schema.decodeUnknownOption(Schema.Array(Schema.Struct({ line: Line })));
// The runtime accepts edit arguments in either casing.
const PASCAL_KEYS: Readonly<Record<string, string>> = {
  replacement_chunks: "ReplacementChunks",
  replacementChunks: "ReplacementChunks",
  edits: "Edits",
  target_content: "TargetContent",
  targetContent: "TargetContent",
  replacement_content: "ReplacementContent",
  replacementContent: "ReplacementContent",
  target: "Target",
  replacement: "Replacement",
  old_str: "OldStr",
  oldStr: "OldStr",
  new_str: "NewStr",
  newStr: "NewStr",
  old_string: "OldString",
  oldString: "OldString",
  new_string: "NewString",
  newString: "NewString",
  old_text: "OldText",
  oldText: "OldText",
  new_text: "NewText",
  newText: "NewText",
  content: "Content",
  code_content: "CodeContent",
  codeContent: "CodeContent",
  start_line: "StartLine",
  startLine: "StartLine",
  end_line: "EndLine",
  endLine: "EndLine",
};
const pascalKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(pascalKeys);
  if (typeof value !== "object" || value === null) return value;
  const fields: Record<string, unknown> = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(fields)) {
    const pascal = PASCAL_KEYS[key];
    // Like the runtime, a present PascalCase value wins over its snake_case alias.
    if (pascal === undefined) result[key] ??= pascalKeys(entry);
    else if (fields[pascal] == null) result[pascal] ??= pascalKeys(entry);
  }
  return result;
};

function normalizeRawEditChunk(chunk: RawEditChunk): AntigravityEditChunk {
  if ("TargetContent" in chunk) {
    return {
      TargetContent: chunk.TargetContent,
      ReplacementContent: chunk.ReplacementContent,
      StartLine: chunk.StartLine,
      EndLine: chunk.EndLine,
    };
  }
  if ("Target" in chunk) {
    return {
      TargetContent: chunk.Target,
      ReplacementContent: chunk.Replacement,
      StartLine: chunk.StartLine,
      EndLine: chunk.EndLine,
    };
  }
  if ("OldStr" in chunk) {
    return {
      TargetContent: chunk.OldStr,
      ReplacementContent: chunk.NewStr,
      StartLine: chunk.StartLine,
      EndLine: chunk.EndLine,
    };
  }
  if ("OldString" in chunk) {
    return {
      TargetContent: chunk.OldString,
      ReplacementContent: chunk.NewString,
      StartLine: chunk.StartLine,
      EndLine: chunk.EndLine,
    };
  }
  return {
    TargetContent: chunk.OldText,
    ReplacementContent: chunk.NewText,
    StartLine: chunk.StartLine,
    EndLine: chunk.EndLine,
  };
}

/** Normalizes single-chunk (`Target`/`Replacement`, `TargetContent`, `OldStr`) and multi-chunk (`Edits`, `ReplacementChunks`) edit inputs. */
export function extractAntigravityEditChunks(
  rawInput: unknown,
): ReadonlyArray<AntigravityEditChunk> | undefined {
  const edit = Option.getOrUndefined(decodeEditInput(pascalKeys(rawInput)));
  if (edit === undefined) return undefined;
  const rawChunks =
    "ReplacementChunks" in edit ? edit.ReplacementChunks : "Edits" in edit ? edit.Edits : [edit];
  return rawChunks.map(normalizeRawEditChunk);
}

/** Synthesizes `oldText`/`newText` from normalized single-chunk, multi-chunk (`Edits`), or whole-file (`Content`/`CodeContent`) edit arguments. */
export function extractAntigravityRawEditTexts(
  rawInput: unknown,
): { readonly oldText?: string | undefined; readonly newText: string } | undefined {
  const chunks = extractAntigravityEditChunks(rawInput);
  if (chunks !== undefined) {
    if (chunks.length === 1) {
      const only = chunks[0]!;
      return {
        oldText: only.TargetContent,
        newText: only.ReplacementContent,
      };
    }
    const ensureTrailingNewline = (value: string) =>
      value === "" || value.endsWith("\n") ? value : `${value}\n`;
    return {
      oldText: chunks.map((chunk) => ensureTrailingNewline(chunk.TargetContent)).join("...\n"),
      newText: chunks.map((chunk) => ensureTrailingNewline(chunk.ReplacementContent)).join("...\n"),
    };
  }
  const wholeFile = Option.getOrUndefined(decodeWholeFileInput(pascalKeys(rawInput)));
  if (wholeFile === undefined) return undefined;
  return {
    newText: "Content" in wholeFile ? wholeFile.Content : wholeFile.CodeContent,
  };
}

/** Reads a small file for snippet matching; edits to large or unreadable files stay unlocated. */
export function readAntigravityPreEditFile(path: string): string | undefined {
  try {
    const stat = NodeFS.statSync(path);
    return stat.isFile() && stat.size <= PRE_EDIT_FILE_LIMIT
      ? NodeFS.readFileSync(path, "utf8")
      : undefined;
  } catch {
    return undefined;
  }
}

/** The line of the snippet's only match starting within `from`..`to`, if it spans whole lines. */
function uniqueStartLine(
  text: string | undefined,
  snippet: string,
  from = 1,
  to = Number.POSITIVE_INFINITY,
): number | undefined {
  if (text === undefined || snippet === "") return undefined;
  let found: { readonly line: number; readonly whole: boolean } | undefined;
  let line = 1;
  let lineStart = 0;
  let nextBreak = text.indexOf("\n");
  for (let index = text.indexOf(snippet); index !== -1; index = text.indexOf(snippet, index + 1)) {
    while (nextBreak !== -1 && nextBreak < index) {
      line++;
      lineStart = nextBreak + 1;
      nextBreak = text.indexOf("\n", lineStart);
    }
    if (line > to) break;
    if (line < from) continue;
    if (found !== undefined) return undefined;
    const end = index + snippet.length;
    // A hunk replaces whole lines.
    const whole =
      index === lineStart && (end === text.length || snippet.endsWith("\n") || text[end] === "\n");
    found = { line, whole };
  }
  return found?.whole === true ? found.line : undefined;
}

function snippetHunks(
  oldText: string,
  newText: string,
  maxEditLength: number,
): StructuredPatchHunk[] | undefined {
  const before = oldText.replaceAll("\r\n", "\n");
  const after = newText.replaceAll("\r\n", "\n");
  // A target without its newline keeps the line's own newline, on both sides.
  const eol = before.endsWith("\n") ? "" : "\n";
  return structuredPatch("", "", before + eol, after + eol, undefined, undefined, {
    maxEditLength,
  })?.hunks;
}

const changedLines = (hunks: ReadonlyArray<StructuredPatchHunk>) =>
  hunks.reduce(
    (total, hunk) =>
      total + hunk.lines.filter((line) => line.startsWith("+") || line.startsWith("-")).length,
    0,
  );

/**
 * Antigravity reports replacements as bare old/new snippets. `StartLine` only starts the
 * runtime's search range, so a chunk is placed at its unique match in the pre-edit file within
 * that range. All-unplaced chunks get hunks labeled as snippets; a mix is omitted.
 */
export function antigravityEditPatch(input: {
  readonly path: string;
  readonly rawInput: unknown;
  readonly locations?: unknown;
  /** Pass only while the edit is pending, when the file still holds the old text. */
  readonly readPreEditFile?: ((path: string) => string | undefined) | undefined;
}): string | typeof ANTIGRAVITY_EDIT_DIFF_OMITTED | undefined {
  const listed = extractAntigravityEditChunks(input.rawInput);
  if (listed === undefined) return undefined;
  const announced = lineOf(Option.getOrUndefined(decodeLocations(input.locations))?.[0]?.line);
  const chunks = listed.map((chunk) => ({
    ...chunk,
    StartLine: lineOf(chunk.StartLine) ?? (listed.length === 1 ? announced : undefined),
    EndLine: lineOf(chunk.EndLine),
  }));
  let file: string | undefined;
  let fileRead = false;
  const textSize = chunks.reduce(
    (total, chunk) => total + chunk.TargetContent.length + chunk.ReplacementContent.length,
    0,
  );
  if (textSize > EDIT_TEXT_BUDGET) return ANTIGRAVITY_EDIT_DIFF_OMITTED;
  let budget = EDIT_DIFF_BUDGET;
  const placed: Array<{ readonly start: number; readonly hunks: StructuredPatchHunk[] }> = [];
  const snippets: StructuredPatchHunk[] = [];
  for (const chunk of chunks) {
    // Whether a changed final line break, or a cleared line, splits, joins or removes lines
    // depends on what follows the match. Only a whole-line delete is certain.
    const targetEndsLine = chunk.TargetContent.endsWith("\n");
    if (
      chunk.ReplacementContent === ""
        ? !targetEndsLine
        : targetEndsLine !== chunk.ReplacementContent.endsWith("\n")
    )
      return ANTIGRAVITY_EDIT_DIFF_OMITTED;
    const hunks = snippetHunks(chunk.TargetContent, chunk.ReplacementContent, budget);
    // A change to the line ending alone leaves no LF hunk to show.
    if (
      hunks === undefined ||
      (hunks.length === 0 && chunk.TargetContent !== chunk.ReplacementContent)
    )
      return ANTIGRAVITY_EDIT_DIFF_OMITTED;
    budget -= changedLines(hunks);
    if (budget < 0) return ANTIGRAVITY_EDIT_DIFF_OMITTED;
    let start: number | undefined;
    if (input.readPreEditFile !== undefined) {
      // Line numbers do not depend on CRLF, so search with LF on both sides.
      if (!fileRead) file = input.readPreEditFile(input.path)?.replaceAll("\r\n", "\n");
      fileRead = true;
      start = uniqueStartLine(
        file,
        chunk.TargetContent.replaceAll("\r\n", "\n"),
        chunk.StartLine,
        chunk.EndLine,
      );
    }
    if (start === undefined) snippets.push(...hunks);
    else placed.push({ start, hunks });
  }
  // A placed hunk beside an unplaced one would still number the unplaced one from line 1.
  if (placed.length > 0 && snippets.length > 0) return ANTIGRAVITY_EDIT_DIFF_OMITTED;
  let shift = 0;
  const placedHunks = placed
    .toSorted((left, right) => left.start - right.start)
    .flatMap(({ start, hunks }) => {
      const shifted = hunks.map((hunk) => ({
        ...hunk,
        oldStart: hunk.oldStart + start - 1,
        newStart: hunk.newStart + start - 1 + shift,
      }));
      for (const hunk of hunks) shift += hunk.newLines - hunk.oldLines;
      return shifted;
    });
  const section = (hunks: StructuredPatchHunk[]) =>
    hunks.length === 0
      ? ""
      : formatPatch(
          {
            oldFileName: input.path,
            newFileName: input.path,
            oldHeader: undefined,
            newHeader: undefined,
            hunks,
          },
          FILE_HEADERS_ONLY,
        );
  const patch = [
    section(placedHunks),
    section(snippets).replace(/^@@ .* @@$/gm, `$&${SNIPPET_LABEL}`),
  ]
    .filter(Boolean)
    .join("\n");
  return patch || undefined;
}
