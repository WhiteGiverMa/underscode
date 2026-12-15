#!/usr/bin/env node
/* oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Synchronous CLI guard around git and the catalogs. */
// Guards the GT catalogs against silent key reordering: the generator may append keys, but existing
// keys must keep the order they had at the branch's merge base with upstream. It also pins the
// upstream tail key so restoring the baseline order never reintroduces the trailing-comma diff, and
// checks that every locale shares en.json's key set and added-key order.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const CATALOG_DIR = "apps/web/src/i18n/translations";
const LOCALES = ["de", "en", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv", "zh"];
const REFERENCE_LOCALE = "en";
// Upstream's last catalog key. While it stays last, new catalog keys must be inserted before it.
const TAIL_KEY = "0bbbf11cb77ddc50";

const root = NodePath.resolve(import.meta.dirname, "..");
const errors: Array<string> = [];

const readCatalog = (locale: string): string =>
  NodeFS.readFileSync(NodePath.join(root, CATALOG_DIR, `${locale}.json`), "utf8");

const readKeys = (text: string): ReadonlyArray<string> =>
  [...text.matchAll(/^  "([0-9a-f]{16})":/gm)].map((match) => match[1]!);

const git = (args: ReadonlyArray<string>): string =>
  NodeChildProcess.execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });

const BASELINE_CANDIDATES = [
  "origin/main",
  "main",
  "v0.1.17-nightly.20261215.6253",
  "v0.1.16",
] as const;

const isAncestor = (ancestor: string, descendant: string): boolean => {
  try {
    git(["merge-base", "--is-ancestor", ancestor, descendant]);
    return true;
  } catch {
    return false;
  }
};

// Compare against the branch point rather than a moving origin/main: upstream additions after the
// fork must not invalidate a catalog order this branch still matches. I18N_ORDER_BASELINE overrides.
const resolveBaseline = (): string | undefined => {
  const override = process.env.I18N_ORDER_BASELINE?.trim();
  if (override) return override;
  let best: string | undefined;
  for (const candidate of BASELINE_CANDIDATES) {
    try {
      const mergeBase = git(["merge-base", "HEAD", candidate]).trim();
      if (mergeBase === "") continue;
      if (best === undefined || (mergeBase !== best && isAncestor(best, mergeBase))) {
        best = mergeBase;
      }
    } catch {
      // candidate ref not present locally
    }
  }
  return best;
};

const describeMismatch = (
  locale: string,
  expected: ReadonlyArray<string>,
  actual: ReadonlyArray<string>,
): string => {
  const index = expected.findIndex((key, i) => key !== actual[i]);
  const at = index === -1 ? Math.min(expected.length, actual.length) : index;
  return `${locale}: key order differs at position ${at + 1}: expected ${expected[at] ?? "<end>"}, found ${actual[at] ?? "<end>"}. Restore the baseline order instead of rerunning \`gt generate\`.`;
};

const catalogs = new Map<string, ReadonlyArray<string>>();
for (const locale of LOCALES) {
  const text = readCatalog(locale);
  try {
    JSON.parse(text);
  } catch (error) {
    errors.push(`${locale}: catalog is not valid JSON: ${(error as Error).message}`);
    continue;
  }
  catalogs.set(locale, readKeys(text));
}

const reference = catalogs.get(REFERENCE_LOCALE) ?? [];
const referenceSet = new Set(reference);

if (reference.at(-1) !== TAIL_KEY) {
  errors.push(
    `${REFERENCE_LOCALE}: expected "${TAIL_KEY}" to stay the last catalog key, found "${reference.at(-1) ?? "<empty>"}". If upstream changed the catalog baseline, update TAIL_KEY in ${NodePath.relative(root, import.meta.filename)}.`,
  );
}

const baseline = resolveBaseline();
const baselineCatalogs = new Map<string, ReadonlyArray<string>>();
if (baseline !== undefined) {
  for (const locale of LOCALES) {
    try {
      baselineCatalogs.set(
        locale,
        readKeys(git(["show", `${baseline}:${CATALOG_DIR}/${locale}.json`])),
      );
    } catch (error) {
      errors.push(
        `${locale}: could not read the baseline ${baseline}: ${(error as Error).message}`,
      );
    }
  }
}

const referenceBaselineSet = new Set(baselineCatalogs.get(REFERENCE_LOCALE) ?? []);
const referenceAdded = reference.filter((key) => !referenceBaselineSet.has(key));

for (const locale of LOCALES) {
  const keys = catalogs.get(locale);
  if (keys === undefined || locale === REFERENCE_LOCALE) continue;
  if (keys.length !== reference.length) {
    errors.push(
      `${locale}: catalog has ${keys.length} keys, ${REFERENCE_LOCALE}.json has ${reference.length}.`,
    );
    continue;
  }
  if (keys.at(-1) !== TAIL_KEY) {
    errors.push(
      `${locale}: expected "${TAIL_KEY}" to stay the last catalog key, found "${keys.at(-1) ?? "<empty>"}".`,
    );
  }
  const missing = reference.find((key) => !keys.includes(key));
  if (missing !== undefined) {
    errors.push(`${locale}: missing key ${missing} present in ${REFERENCE_LOCALE}.json.`);
    continue;
  }
  const extra = keys.find((key) => !referenceSet.has(key));
  if (extra !== undefined) {
    errors.push(`${locale}: unexpected key ${extra} absent from ${REFERENCE_LOCALE}.json.`);
    continue;
  }
  if (baseline === undefined) {
    const mismatch = reference.findIndex((key, i) => key !== keys[i]);
    if (mismatch !== -1) {
      errors.push(
        `${locale}: key ${keys[mismatch] ?? "<end>"} is at position ${mismatch + 1}; ${REFERENCE_LOCALE}.json has ${reference[mismatch] ?? "<end>"} there.`,
      );
    }
  } else {
    const added = keys.filter((key) => !referenceBaselineSet.has(key));
    const addedMismatch = referenceAdded.findIndex((key, i) => key !== added[i]);
    if (addedMismatch !== -1) {
      errors.push(
        `${locale}: added key ${added[addedMismatch] ?? "<end>"} differs from ${REFERENCE_LOCALE}.json (${referenceAdded[addedMismatch] ?? "<end>"}).`,
      );
    }
  }
}

if (baseline === undefined) {
  console.warn(
    "i18n-order-check: no upstream baseline available; checked intra-locale order and the tail key only.",
  );
} else {
  for (const locale of LOCALES) {
    const keys = catalogs.get(locale);
    const baselineKeys = baselineCatalogs.get(locale);
    if (keys === undefined || baselineKeys === undefined) continue;
    const baselineSet = new Set(baselineKeys);
    const currentSet = new Set(keys);
    const expected = baselineKeys.filter((key) => currentSet.has(key));
    const actual = keys.filter((key) => baselineSet.has(key));
    const mismatch = expected.findIndex((key, i) => key !== actual[i]);
    if (mismatch !== -1) errors.push(describeMismatch(locale, expected, actual));
  }
}

if (errors.length > 0) {
  for (const error of errors) console.error(error);
  console.error(
    "\nGT regenerated the catalogs in a different key order. New keys may be appended, but existing keys must keep their baseline order.",
  );
  process.exitCode = 1;
} else {
  const baselineLabel = baseline === undefined ? "no baseline" : baseline.slice(0, 12);
  console.log(
    `i18n key order is stable across ${LOCALES.length} locales (${baselineLabel}); "${TAIL_KEY}" is still last.`,
  );
}
