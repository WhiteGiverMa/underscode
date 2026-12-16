import * as Schema from "effect/Schema";

import { McpServerName } from "./agentTools.ts";
import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const PTC_HARNESSES = [
  "antigravity",
  "claudeAgent",
  "codex",
  "cursor",
  "opencode",
  "pi",
] as const;
export const PtcHarness = Schema.Literals(PTC_HARNESSES);
export type PtcHarness = typeof PtcHarness.Type;
export const PtcHarnessMode = Schema.Literals(["fold", "direct", "off"]);
export type PtcHarnessMode = typeof PtcHarnessMode.Type;

/** Version 1 toggles controlled folding only; false still injected user servers. */
export const ptcHarnessMode = (value: PtcHarnessMode | boolean): PtcHarnessMode =>
  typeof value === "boolean" ? (value ? "fold" : "direct") : value;

export const PtcServerRef = Schema.Struct({
  projectId: Schema.NullOr(ProjectId),
  name: McpServerName,
});
export type PtcServerRef = typeof PtcServerRef.Type;

export const PtcRoute = Schema.Literals(["folded", "pinned", "native", "unavailable"]);
export type PtcRoute = typeof PtcRoute.Type;
export const PtcReason = Schema.Literals([
  "unsupported",
  "native_execute",
  "native_engine",
  "native_server",
  "external_connection",
  "engine_unavailable",
  "gateway_required",
  "sign_in_required",
  "invalid_destination",
  "disabled",
  "policy_locked",
  "restricted",
  "unresolved",
]);
export type PtcReason = typeof PtcReason.Type;

export const PtcEngine = Schema.Struct({
  status: Schema.Literals(["idle", "starting", "ready", "missing", "incompatible", "failed"]),
  version: Schema.optionalKey(Schema.String),
});
export type PtcEngine = typeof PtcEngine.Type;

export const PtcServerRoute = Schema.Struct({
  server: PtcServerRef,
  harness: PtcHarness,
  instanceId: Schema.optionalKey(ProviderInstanceId),
  route: PtcRoute,
  conflict: Schema.optionalKey(Schema.Literals(["suppressed", "skipped", "unknown"])),
  reason: Schema.optionalKey(PtcReason),
});
export type PtcServerRoute = typeof PtcServerRoute.Type;

export const PtcSnapshot = Schema.Struct({
  revision: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  harnesses: Schema.Record(
    PtcHarness,
    Schema.Struct({
      enabled: Schema.Boolean,
      mode: Schema.optionalKey(PtcHarnessMode),
      supported: Schema.Boolean,
      reason: Schema.optionalKey(PtcReason),
    }),
  ),
  pins: Schema.Array(PtcServerRef),
  engine: PtcEngine,
  routes: Schema.Array(PtcServerRoute),
  pendingReconnect: Schema.Boolean,
});
export type PtcSnapshot = typeof PtcSnapshot.Type;

export const PtcChange = Schema.Union([
  Schema.Struct({ type: Schema.Literal("setEnabled"), enabled: Schema.Boolean }),
  Schema.Struct({
    type: Schema.Literal("setHarness"),
    harness: PtcHarness,
    mode: PtcHarnessMode,
  }),
  Schema.Struct({
    type: Schema.Literal("setHarness"),
    harness: PtcHarness,
    enabled: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("setPin"),
    server: PtcServerRef,
    pinned: Schema.Boolean,
  }),
]);
export type PtcChange = typeof PtcChange.Type;
export const PtcGetInput = Schema.Struct({ projectId: Schema.optionalKey(ProjectId) });
export type PtcGetInput = typeof PtcGetInput.Type;
export const PtcUpdateInput = Schema.Struct({
  ...PtcGetInput.fields,
  expectedRevision: TrimmedNonEmptyString,
  change: PtcChange,
});
export type PtcUpdateInput = typeof PtcUpdateInput.Type;

export class PtcError extends Schema.TaggedError<PtcError>()("PtcError", {
  code: Schema.Literals([
    "revision_conflict",
    "policy_locked",
    "unsupported",
    "unknown_server",
    "settings_unavailable",
  ]),
}) {
  override get message() {
    return `underscode.ptc: ${this.code}`;
  }
}
