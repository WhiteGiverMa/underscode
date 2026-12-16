import {
  McpServerName,
  ProjectId,
  PtcError,
  type ManagedPolicySummary,
  type PtcSnapshot,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { describe, expect, it } from "vite-plus/test";

import type { MessageResolver } from "../../../i18n/messages";
import { serverConfigSupportsToolsPage } from "../useAvailableSettingsSearchItems";
import {
  countEnabledPtcHarnesses,
  extractPtcErrorCode,
  formatPtcRouteTooltip,
  harnessMode,
  isPtcPolicyLocked,
  isPtcSupported,
  summarizePtcServerRoute,
} from "./ptcSettings.logic";

const resolveMessage = ((message: unknown) => {
  if (typeof message === "string") return message;
  if (typeof message === "object" && message !== null && "message" in message) {
    return String((message as { message: unknown }).message);
  }
  return String(message);
}) as MessageResolver;

function makeSnapshot(overrides: Partial<PtcSnapshot> = {}): PtcSnapshot {
  return {
    revision: "rev-1",
    enabled: true,
    harnesses: {
      antigravity: { enabled: true, supported: true },
      claudeAgent: { enabled: true, supported: true },
      codex: { enabled: true, supported: true },
      cursor: { enabled: true, supported: true },
      opencode: { enabled: false, supported: true, reason: "native_execute" },
      pi: { enabled: false, supported: false, reason: "unsupported" },
    },
    pins: [],
    engine: { status: "ready", version: "1.2.3" },
    routes: [],
    pendingReconnect: false,
    ...overrides,
  };
}

describe("ptcSettings.logic", () => {
  it("detects underscodePtc support from serverConfig and keeps Tools reachable with zero MCPs", () => {
    expect(isPtcSupported({ underscodePtc: 1 })).toBe(true);
    expect(isPtcSupported({})).toBe(false);
    expect(isPtcSupported(null)).toBe(false);
    expect(isPtcSupported(undefined)).toBe(false);

    const emptySettings = {
      mcpGatewayEnabled: false,
      disabledAgentMcpServers: [],
      mcpServers: {},
    };
    expect(serverConfigSupportsToolsPage({ underscodePtc: 1, settings: emptySettings })).toBe(true);
    expect(serverConfigSupportsToolsPage({ settings: emptySettings })).toBe(false);
    expect(serverConfigSupportsToolsPage(null)).toBe(false);
  });

  it("checks managed policy locks at root and harness level", () => {
    const lockedRoot = {
      organization: "Acme",
      lockedSettings: ["underscodePtc"],
    } as unknown as ManagedPolicySummary;
    expect(isPtcPolicyLocked(lockedRoot)).toBe(true);

    const allowedSubset = {
      organization: "Acme",
      lockedSettings: [],
      limits: { providers: { allowedDrivers: ["codex"] } },
    } as unknown as ManagedPolicySummary;
    expect(isPtcPolicyLocked(allowedSubset)).toBe(false);
    expect(isPtcPolicyLocked(allowedSubset, "codex")).toBe(false);
    expect(isPtcPolicyLocked(allowedSubset, "claudeAgent")).toBe(true);
  });

  it("reads legacy toggles and excludes direct and opted-out harnesses from fold status", () => {
    const server = { projectId: null, name: McpServerName.make("files") };
    const { harnesses } = makeSnapshot();
    expect(harnessMode(harnesses.codex)).toBe("fold");
    expect(harnessMode(harnesses.opencode)).toBe("direct");
    const current = makeSnapshot({
      harnesses: {
        ...harnesses,
        codex: { enabled: false, supported: true, mode: "off" },
        opencode: { enabled: false, supported: true, mode: "direct" },
        cursor: { enabled: true, supported: true, mode: "fold" },
      },
      routes: [
        { harness: "codex", server, route: "unavailable", reason: "disabled" },
        { harness: "opencode", server, route: "native" },
        { harness: "cursor", server, route: "folded" },
      ],
    });
    expect(harnessMode(current.harnesses.codex)).toBe("off");
    expect(countEnabledPtcHarnesses(current)).toBe(3);
    expect(summarizePtcServerRoute(current, server)).toMatchObject({
      badge: "folded",
      activeRoutes: [{ harness: "cursor" }],
    });
  });

  it("summarizes folded, pinned, conflict, and unavailable routes without masking errors", () => {
    const github = { projectId: null, name: McpServerName.make("github") };
    const anysearch = { projectId: null, name: McpServerName.make("anysearch") };
    const context7 = { projectId: null, name: McpServerName.make("context7") };
    const broken = { projectId: null, name: McpServerName.make("broken") };

    const snapshot = makeSnapshot({
      pins: [anysearch],
      routes: [
        { server: github, harness: "codex", route: "folded" },
        { server: anysearch, harness: "codex", route: "pinned" },
        {
          server: context7,
          harness: "codex",
          route: "folded",
          conflict: "suppressed",
          reason: "native_server",
        },
        {
          server: context7,
          harness: "antigravity",
          route: "native",
          conflict: "skipped",
          reason: "native_server",
        },
        {
          server: broken,
          harness: "codex",
          route: "unavailable",
          reason: "engine_unavailable",
        },
      ],
    });

    expect(countEnabledPtcHarnesses(snapshot)).toBe(4);
    expect(summarizePtcServerRoute(snapshot, github)).toMatchObject({
      pinned: false,
      badge: "folded",
    });
    expect(summarizePtcServerRoute(snapshot, anysearch)).toMatchObject({
      pinned: true,
      badge: "pinned",
    });

    const conflictSummary = summarizePtcServerRoute(snapshot, context7);
    expect(conflictSummary.badge).toBe("conflict");
    expect(formatPtcRouteTooltip(conflictSummary.activeRoutes, resolveMessage)).toBe(
      "Codex: Native copy suppressed\nAntigravity: Native version kept",
    );

    const unavailableSummary = summarizePtcServerRoute(snapshot, broken);
    expect(unavailableSummary.badge).toBe("unavailable");
    expect(formatPtcRouteTooltip(unavailableSummary.activeRoutes, resolveMessage)).toBe(
      "Codex: Code Engine unavailable",
    );

    const unverifiedSnapshot = makeSnapshot({
      routes: [
        { server: github, harness: "codex", route: "folded", conflict: "unknown" },
        { server: github, harness: "antigravity", route: "folded", conflict: "unknown" },
        // A native route from an opted-out harness must not turn the badge yellow.
        { server: github, harness: "opencode", route: "native", conflict: "skipped" },
      ],
    });
    const unverifiedSummary = summarizePtcServerRoute(unverifiedSnapshot, github);
    expect(unverifiedSummary.badge).toBe("folded");
    expect(formatPtcRouteTooltip(unverifiedSummary.activeRoutes, resolveMessage)).toBe(
      "Codex: PTC folded\nAntigravity: PTC folded",
    );

    const disabledSnapshot = makeSnapshot({
      enabled: false,
      pins: [anysearch],
      routes: [{ server: anysearch, harness: "codex", route: "native" }],
    });
    expect(summarizePtcServerRoute(disabledSnapshot, anysearch)).toEqual({
      pinned: true,
      badge: null,
      activeRoutes: [],
    });
  });

  it("distinguishes environment vs project server refs and extracts PtcError codes", () => {
    const projectRef = { projectId: ProjectId.make("proj-1"), name: McpServerName.make("github") };
    const envRef = { projectId: null, name: McpServerName.make("github") };
    const snapshot = makeSnapshot({ pins: [projectRef] });
    expect(summarizePtcServerRoute(snapshot, projectRef).pinned).toBe(true);
    expect(summarizePtcServerRoute(snapshot, envRef).pinned).toBe(false);

    const cause = Cause.fail(new PtcError({ code: "revision_conflict" }));
    expect(extractPtcErrorCode(cause)).toBe("revision_conflict");
  });
});
