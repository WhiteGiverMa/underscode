/* oxlint-disable effecttsgo/node-builtin-import -- Plain source guard that snapshots index.css once. */
import * as NodeFS from "node:fs";

import { describe, expect, it } from "vite-plus/test";

const css = NodeFS.readFileSync(new URL("../../index.css", import.meta.url), "utf8");

function requestHopCardBlock(): string {
  const start = css.indexOf(".request-turn-fold-bar");
  const end = css.indexOf(".request-hop-model", start);
  if (start === -1 || end === -1) throw new Error("Request-hop card block not found in index.css");
  const endOfRule = css.indexOf("}", end);
  return css.slice(start, endOfRule + 1);
}

describe("timeline request-hop card CSS", () => {
  const block = requestHopCardBlock();

  it("covers the fold bar, cards, rows and footer without nested group summary selectors", () => {
    expect(block).toContain(".request-turn-fold-bar");
    expect(block).toContain(".request-hop-card");
    expect(block).toContain(".request-hop-summary-bar");
    expect(block).not.toContain(".request-hop-group-summary");
    expect(block).toContain(".request-hop-item");
    expect(block).toContain(".request-hop-foot-row");
    expect(block).toContain(".request-hop-model");
  });

  it("consumes semantic tokens instead of literal colors", () => {
    expect(block).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(block).not.toMatch(/\b(?:rgba?|hsla?)\s*\(/);
  });

  it("does not fork the theme into dark-mode overrides", () => {
    expect(block).not.toContain("@variant dark");
  });

  it("uses font-size tokens instead of hard-coded pixels", () => {
    expect(block).not.toMatch(/font-size:[^;]*\d+(?:\.\d+)?px/);
    const foldBarRule = block.match(/\.request-turn-fold-bar\s*\{[^}]*\}/)?.[0] ?? "";
    expect(foldBarRule).toContain("font-size: var(--text-sm)");
    const foldMetaRule = block.match(/\.request-turn-fold-meta\s*\{[^}]*\}/)?.[0] ?? "";
    expect(foldMetaRule).toContain("font-size: var(--text-xs)");
    const summaryBarRule = block.match(/\.request-hop-summary-bar\s*\{[^}]*\}/)?.[0] ?? "";
    expect(summaryBarRule).toContain("font-size: var(--text-xs)");
  });

  it("does not restore fractional opacity for metadata emphasis", () => {
    expect(block).not.toMatch(/opacity:\s*0?\.\d+/);
  });

  it("aligns rows and details without negative margins", () => {
    expect(block).not.toContain("-0.375rem");
    const itemRule = block.match(/\.request-hop-item\s*\{[^}]*\}/)?.[0] ?? "";
    expect(itemRule).not.toMatch(/margin-inline:\s*-/);
    expect(itemRule).toContain("calc(var(--radius) - 0.25rem)");
  });

  it("keeps text surfaces free of resting will-change or transform promotion", () => {
    expect(block).not.toContain("will-change");
    expect(block).not.toMatch(/\btranslate(?:[XYZ]|3d)?\s*[:(]/);
    const rulesWithoutChevron = block.replace(/\.request-hop-chevron[^{]*\{[^}]*\}/g, "");
    expect(rulesWithoutChevron).not.toMatch(/\btransform\s*:/);
  });
});
