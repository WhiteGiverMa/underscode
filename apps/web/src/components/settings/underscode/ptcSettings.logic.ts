import {
  isManagedDriverAllowed,
  isManagedSettingPath,
  PTC_HARNESSES,
  ProviderDriverKind,
  ptcHarnessMode,
  type ManagedPolicySummary,
  type PtcEngine,
  type PtcError,
  type PtcHarness,
  type PtcHarnessMode,
  type PtcReason,
  type PtcServerRef,
  type PtcServerRoute,
  type PtcSnapshot,
  type ServerConfig,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { msg, type Msg } from "gt-react";

import type { MessageResolver } from "../../../i18n/messages";

export const PTC_HARNESS_LABELS: Readonly<Record<PtcHarness, string>> = {
  antigravity: "Antigravity",
  claudeAgent: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  opencode: "OpenCode",
  pi: "Pi",
};

export const PTC_MODE_LABELS = {
  fold: msg("PTC folded"),
  direct: msg("Direct (missing only)"),
  off: msg("Skip user MCP servers"),
} satisfies Record<PtcHarnessMode, string | Msg>;

export const harnessMode = (state: PtcSnapshot["harnesses"][PtcHarness]) =>
  ptcHarnessMode(state.mode ?? state.enabled);

export function isPtcSupported(
  serverConfig: Pick<ServerConfig, "underscodePtc"> | null | undefined,
): boolean {
  return serverConfig?.underscodePtc === 1;
}

export function isPtcPolicyLocked(
  policy: ManagedPolicySummary | undefined,
  harness?: PtcHarness,
): boolean {
  return (
    ["mcpServers", "disabledAgentMcpServers", "projectSettingsOverrides", "underscodePtc"].some(
      (key) => isManagedSettingPath(policy, key),
    ) ||
    (harness !== undefined && !isManagedDriverAllowed(policy, ProviderDriverKind.make(harness)))
  );
}

export function isSamePtcServerRef(a: PtcServerRef, b: PtcServerRef): boolean {
  return a.projectId === b.projectId && a.name === b.name;
}

export function isPtcServerPinned(snapshot: PtcSnapshot, server: PtcServerRef): boolean {
  return snapshot.pins.some((pin) => isSamePtcServerRef(pin, server));
}

export function isPtcEngineUnhealthy(status: PtcEngine["status"]): boolean {
  return status === "missing" || status === "incompatible" || status === "failed";
}

export function countEnabledPtcHarnesses(snapshot: PtcSnapshot): number {
  let count = 0;
  for (const harness of PTC_HARNESSES) {
    const state = snapshot.harnesses[harness];
    if (state.supported && harnessMode(state) === "fold") count += 1;
  }
  return count;
}

export type PtcServerBadgeKind = "unavailable" | "conflict" | "pinned" | "folded";

export function isRealPtcConflict(conflict: PtcServerRoute["conflict"]): boolean {
  return conflict === "suppressed" || conflict === "skipped";
}

export interface PtcServerRouteSummary {
  readonly pinned: boolean;
  readonly badge: PtcServerBadgeKind | null;
  readonly activeRoutes: ReadonlyArray<PtcServerRoute>;
}

/**
 * Summarizes the effective PTC route state for one MCP server across enabled harnesses.
 * Separates configured intent from actual runtime state: an unhealthy/blocked route never
 * appears as normally folded.
 */
export function summarizePtcServerRoute(
  snapshot: PtcSnapshot,
  server: PtcServerRef,
): PtcServerRouteSummary {
  const pinned = isPtcServerPinned(snapshot, server);
  const matching = snapshot.routes.filter((route) => isSamePtcServerRef(route.server, server));
  if (!snapshot.enabled) {
    return { pinned, badge: null, activeRoutes: [] };
  }

  const activeRoutes = matching.filter((route) => {
    const harness = snapshot.harnesses[route.harness];
    return harness.supported && harnessMode(harness) === "fold";
  });

  if (activeRoutes.length === 0) {
    return { pinned, badge: pinned ? "pinned" : null, activeRoutes: [] };
  }

  if (activeRoutes.some((route) => route.route === "unavailable")) {
    return { pinned, badge: "unavailable", activeRoutes };
  }
  if (activeRoutes.some((route) => isRealPtcConflict(route.conflict))) {
    return { pinned, badge: "conflict", activeRoutes };
  }
  if (pinned || activeRoutes.every((route) => route.route === "pinned")) {
    return { pinned, badge: "pinned", activeRoutes };
  }
  if (activeRoutes.some((route) => route.route === "folded")) {
    return { pinned, badge: "folded", activeRoutes };
  }
  return { pinned, badge: null, activeRoutes };
}

export function ptcEngineStatusMessage(status: PtcEngine["status"]): string | Msg {
  switch (status) {
    case "idle":
      return msg("Idle");
    case "starting":
      return msg("Starting…");
    case "ready":
      return msg("Ready");
    case "missing":
      return msg("Code Engine binary not found");
    case "incompatible":
      return msg("Code Engine version incompatible");
    case "failed":
      return msg("Code Engine failed to start");
  }
}

export function ptcReasonMessage(reason: PtcReason): string | Msg {
  switch (reason) {
    case "unsupported":
      return msg("Not supported yet");
    case "native_execute":
      return msg("Built-in native Code Mode (execute)");
    case "native_engine":
      return msg("Native Code Engine already configured");
    case "native_server":
      return msg("Same-name native MCP server detected");
    case "external_connection":
      return msg("Excluded from external OpenCode connections");
    case "engine_unavailable":
      return msg("Code Engine unavailable");
    case "gateway_required":
      return msg("Requires MCP gateway in Labs");
    case "sign_in_required":
      return msg("Sign-in required");
    case "invalid_destination":
      return msg("Unsupported sign-in address");
    case "disabled":
      return msg("Turned off in settings");
    case "policy_locked":
      return msg("Locked by organization policy");
    case "restricted":
      return msg("Restricted by runtime policy");
    case "unresolved":
      return msg("Unresolved environment variable");
  }
}

export function formatPtcRouteDetailLine(route: PtcServerRoute, resolve: MessageResolver): string {
  const harness = PTC_HARNESS_LABELS[route.harness];
  if (route.route === "unavailable") {
    const detail = route.reason
      ? resolve(ptcReasonMessage(route.reason))
      : resolve(msg("Unavailable"));
    return `${harness}: ${detail}`;
  }
  if (route.conflict === "suppressed") {
    return `${harness}: ${resolve(msg("Native copy suppressed"))}`;
  }
  if (route.conflict === "skipped") {
    const detail =
      route.reason === "native_engine"
        ? resolve(msg("Native Code Engine kept"))
        : resolve(msg("Native version kept"));
    return `${harness}: ${detail}`;
  }

  if (route.route === "pinned") {
    return `${harness}: ${resolve(msg("Top-level direct"))}`;
  }
  if (route.route === "folded") {
    return `${harness}: ${resolve(PTC_MODE_LABELS.fold)}`;
  }
  return `${harness}: ${resolve(msg("Native injection"))}`;
}

export function formatPtcRouteTooltip(
  routes: ReadonlyArray<PtcServerRoute>,
  resolve: MessageResolver,
): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const route of routes) {
    const line = formatPtcRouteDetailLine(route, resolve);
    if (!seen.has(line)) {
      seen.add(line);
      lines.push(line);
    }
  }
  return lines.join("\n");
}

export function extractPtcErrorCode(cause: Cause.Cause<unknown>): PtcError["code"] | null {
  const error = Option.getOrNull(Cause.findErrorOption(cause));
  if (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "PtcError" &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error.code as PtcError["code"];
  }
  return null;
}

export function ptcErrorMessage(code: PtcError["code"]): string | Msg {
  switch (code) {
    case "revision_conflict":
      return msg("Code Mode settings changed elsewhere. Refreshed to the latest state.");
    case "policy_locked":
      return msg("Code Mode settings are locked by your organization's policy.");
    case "unsupported":
      return msg("This harness does not support underscode Code Mode yet.");
    case "unknown_server":
      return msg("This MCP server definition is no longer available.");
    case "settings_unavailable":
      return msg("Couldn't access Code Mode settings on this environment.");
  }
}
