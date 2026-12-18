// oxlint-disable effecttsgo/global-date -- A fixed instant keeps calendar-window assertions deterministic.
import { describe, expect, it } from "vite-plus/test";
import type { UsageSource } from "@t3tools/contracts";

import {
  formatTokens,
  makeBillingCycleWindow,
  makeWindow,
  usageSourceMessages,
} from "./usageFormat.ts";

function malformedSource(count: number, overrides: Partial<UsageSource> = {}): UsageSource {
  return {
    fingerprint: {
      hostId: "demo-host",
      provider: "codex",
      resolvedHomePath: "/demo/codex",
      volumeId: "demo-volume",
    },
    status: "partial",
    scannedFiles: 1,
    skippedFiles: 0,
    malformedRecords: count,
    distinctSessions: 1,
    message: `${count} malformed or inconsistent usage record(s) were skipped; usage may be incomplete.`,
    ...overrides,
  };
}

describe("usage source messages", () => {
  it("combines different skipped-record counts into one warning", () => {
    const codex = malformedSource(1);
    const claude = malformedSource(11, {
      fingerprint: { ...codex.fingerprint, provider: "claude", resolvedHomePath: "/demo/claude" },
    });

    expect(usageSourceMessages([codex, claude])).toEqual([
      "12 malformed or inconsistent usage record(s) were skipped; usage may be incomplete.",
    ]);
  });
});

describe("token formatting", () => {
  it("uses the app language's decimal separator and keeps English unchanged", () => {
    expect([1_500, 1_250_000, 12_300, 999_999].map((n) => formatTokens(n))).toEqual([
      "1.50K",
      "1.25M",
      "12.3K",
      "1M",
    ]);
    expect([1_500, 1_250_000, 12_300, 999_999].map((n) => formatTokens(n, "de"))).toEqual([
      "1,50K",
      "1,25M",
      "12,3K",
      "1M",
    ]);
  });
});

describe("hourly usage formatting", () => {
  it("builds an exact minute-aligned 24-hour request", () => {
    const window = makeWindow(1, new Date("2026-08-11T12:37:42.123Z"), "hour");

    expect(window.resolution).toBe("hour");
    expect(window.sinceTime).toBe("2026-08-10T12:37:00.000Z");
    expect(window.untilTime).toBe("2026-08-11T12:37:00.000Z");
  });
});

describe("billing cycle window resolution", () => {
  it("anchors multi-day active reset windows to exact [resetsAt - duration, now) with day resolution", () => {
    const window = makeBillingCycleWindow(
      new Date("2026-12-18T14:22:45.000Z"),
      {
        resetsAt: "2026-12-20T00:00:00.000Z",
        windowDurationMins: 10080,
        kind: "weekly",
      },
      "UTC",
    );

    expect(window).toEqual({
      sinceDay: "2026-12-13",
      untilDay: "2026-12-18",
      timeZone: "UTC",
      resolution: "day",
      sinceTime: "2026-12-13T00:00:00.000Z",
      untilTime: "2026-12-18T14:22:00.000Z",
    });
  });

  it("uses hour resolution when less than 24 hours have elapsed since cycle start", () => {
    const window = makeBillingCycleWindow(
      new Date("2026-12-13T08:15:10.000Z"),
      {
        resetsAt: "2026-12-20T00:00:00.000Z",
        windowDurationMins: 10080,
        kind: "weekly",
      },
      "UTC",
    );

    expect(window.resolution).toBe("hour");
    expect(window.sinceTime).toBe("2026-12-13T00:00:00.000Z");
    expect(window.untilTime).toBe("2026-12-13T08:15:00.000Z");
  });

  it("falls back to calendar month-to-date when no cycle reset anchor is available", () => {
    const window = makeBillingCycleWindow(
      new Date("2026-12-18T22:00:00.000Z"),
      null,
      "Asia/Shanghai",
    );

    expect(window).toEqual({
      sinceDay: "2026-12-01",
      untilDay: "2026-12-19",
      timeZone: "Asia/Shanghai",
      resolution: "day",
    });
  });
});
