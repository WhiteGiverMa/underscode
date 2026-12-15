/* oxlint-disable effecttsgo/node-builtin-import -- Plain source guard that snapshots index.css once. */
import * as NodeFS from "node:fs";

import { describe, expect, it } from "vite-plus/test";

const css = NodeFS.readFileSync(new URL("../../index.css", import.meta.url), "utf8");

function timelineDisclosureBlock(): string {
  const start = css.indexOf("/* Shared ClearType-safe disclosure primitive");
  if (start === -1) {
    throw new Error("Shared timeline disclosure motion block not found in index.css");
  }
  return css.slice(start);
}

describe("shared timeline disclosure CSS (ClearType compositing safety)", () => {
  const block = timelineDisclosureBlock();

  it("animates height via 0fr -> 1fr CSS grid with unified 180ms curve and gates opacity/pointer-events strictly to closing/closed state", () => {
    expect(block).toContain(".timeline-disclosure-grid");
    expect(block).toContain("display: grid");
    expect(block).toContain("grid-template-rows: 0fr");
    expect(block).toContain("transition: grid-template-rows 180ms cubic-bezier(0.22, 1, 0.36, 1)");
    expect(block).toContain('.timeline-disclosure-grid[data-open="true"]');
    expect(block).toContain("grid-template-rows: 1fr");
    expect(block).toContain(".timeline-disclosure-inner");
    expect(block).toContain("min-height: 0");
    expect(block).toContain("overflow: hidden");
    expect(block).toContain(
      '.timeline-disclosure-grid[data-open="false"] > .timeline-disclosure-inner',
    );
    expect(block).toContain("opacity: 0");
    expect(block).toContain("pointer-events: none");
    expect(block).not.toContain(".flat-disclosure-enter");
    expect(block).not.toContain(".request-hop-accordion");
  });

  it("never sets permanent will-change, resting translate/transform, filter, or contain that would disable ClearType LCD antialiasing", () => {
    expect(block).not.toMatch(/\bwill-change\s*:/);
    expect(block).not.toMatch(/\btranslate\s*:/);
    expect(block).not.toMatch(/\btransform\s*:/);
    expect(block).not.toMatch(/\bcontain\s*:/);
    expect(block).not.toMatch(/\bfilter\s*:/);
    expect(block).not.toMatch(/\bbackdrop-filter\s*:/);
    expect(block).not.toMatch(/opacity:\s*0?\.\d+/);
  });

  it("disables transitions under prefers-reduced-motion: reduce and avoids literal colors or pixel font sizes", () => {
    expect(block).toContain("@media (prefers-reduced-motion: reduce)");
    expect(block).toContain("transition: none");
    expect(block).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(block).not.toMatch(/\b(?:rgba?|hsla?)\s*\(/);
    expect(block).not.toMatch(/font-size:[^;]*\d+(?:\.\d+)?px/);
  });
});
