import { describe, expect, it } from "vite-plus/test";

import { sessionCacheHitDisplay } from "./usageBreakdown";

describe("sessionCacheHitDisplay", () => {
  it("distinguishes measured, missing, and partially reported session cache usage", () => {
    expect(sessionCacheHitDisplay({ cacheHitRate: 0 })).toBe("0.0%");
    expect(sessionCacheHitDisplay({ cacheHitRate: null })).toBe("–");
    expect(sessionCacheHitDisplay({ cacheHitRate: null, cacheHitRateLowerBound: 0.76998 })).toBe(
      "77.0%",
    );
    expect(sessionCacheHitDisplay({ cacheHitRate: 0.0002 })).toBe("0.0%");
  });
});
