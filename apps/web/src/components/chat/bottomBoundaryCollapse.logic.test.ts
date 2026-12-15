import { describe, expect, it } from "vite-plus/test";

import {
  findBottomBoundaryCollapseTarget,
  resolveBottomBoundaryCollapsePinOffset,
  timelineBottomCollapseRowDomId,
  type BottomBoundaryCollapseAnchor,
} from "./bottomBoundaryCollapse.logic";

const anchor = (overrides: Partial<BottomBoundaryCollapseAnchor> = {}) => ({
  id: "block",
  level: 0,
  headerTop: -100,
  headerBottom: -76,
  bodyBottom: 600,
  expanded: true,
  ...overrides,
});

describe("bottomBoundaryCollapse logic", () => {
  it("resolves off/overflow/always targets, prefers outermost highest headers, and ignores invalid candidates", () => {
    expect(
      findBottomBoundaryCollapseTarget({
        mode: "off",
        viewportTop: 0,
        viewportHeight: 400,
        anchors: [anchor()],
      }),
    ).toBeUndefined();
    expect(
      findBottomBoundaryCollapseTarget({
        mode: "overflow",
        viewportTop: 0,
        viewportHeight: 400,
        anchors: [anchor()],
      }),
    ).toBe("block");
    expect(
      findBottomBoundaryCollapseTarget({
        mode: "always",
        viewportTop: 0,
        viewportHeight: 400,
        anchors: [anchor()],
      }),
    ).toBe("block");
    expect(
      findBottomBoundaryCollapseTarget({
        mode: "overflow",
        viewportTop: 0,
        viewportHeight: 400,
        anchors: [anchor({ headerTop: 0 })],
      }),
    ).toBeUndefined();
    expect(
      findBottomBoundaryCollapseTarget({
        mode: "always",
        viewportTop: 0,
        viewportHeight: 400,
        anchors: [anchor({ headerTop: 40, headerBottom: 64, bodyBottom: 399 })],
      }),
    ).toBeUndefined();
    expect(
      findBottomBoundaryCollapseTarget({
        mode: "always",
        viewportTop: 0,
        viewportHeight: 400,
        anchors: [
          anchor({ id: "collapsed", expanded: false }),
          anchor({ id: "bad", headerTop: Number.NaN }),
          anchor({ id: "below", headerTop: 400 }),
          anchor({ id: "inner", level: 2, headerTop: -200 }),
          anchor({ id: "outer-later", level: 0, headerTop: -50 }),
          anchor({ id: "outer-first", level: 0, headerTop: -100 }),
        ],
      }),
    ).toBe("outer-first");
  });

  it("computes overflow top-line pin offsets, preserves visible always-mode lines, and encodes row DOM ids", () => {
    expect(
      resolveBottomBoundaryCollapsePinOffset({
        scrollTop: 500,
        headerTop: 20,
        viewportTop: 100,
        headerVisible: false,
        previousScreenY: -80,
      }),
    ).toBe(419);
    expect(
      resolveBottomBoundaryCollapsePinOffset({
        scrollTop: 500,
        headerTop: 140,
        viewportTop: 100,
        headerVisible: true,
        previousScreenY: 40,
      }),
    ).toBe(500);
    expect(timelineBottomCollapseRowDomId("thread:one", "row:one")).toBe(
      "timeline-row-thread%3Aone-row%3Aone",
    );
  });
});
