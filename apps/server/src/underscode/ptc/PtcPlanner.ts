import {
  isRuntimeModeAbove,
  mcpServerVariableRecord,
  type ProjectId,
  type PtcHarness,
  type PtcReason,
  type PtcServerRef,
  type PtcServerRoute,
  type ResolvedMcpServer,
} from "@t3tools/contracts";
import type { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import { isCodeEngineServer, MANAGED_CODE_ENGINE } from "@t3tools/shared/toolActivity";
import type { Binding, Downstream } from "./CodeEngineSupervisor.ts";
import { effectiveMode, sameRef, type Settings } from "./PtcSettings.ts";

export interface Inventory {
  readonly names: ReadonlySet<string>;
  readonly verified: boolean;
  readonly external?: boolean;
}

interface PlanInput {
  readonly harness: PtcHarness;
  readonly settings: Settings;
  readonly inventory: Inventory;
  readonly servers: readonly ResolvedMcpServer[];
  readonly project?: { id: ProjectId; servers: ReadonlySet<string> } | undefined;
  readonly blocked?: PtcReason | undefined;
}

export function plan(input: PlanInput) {
  const { harness, inventory, settings } = input;
  const mode = effectiveMode(settings, harness);
  const active = mode === "fold";
  const suppress = harness === "codex" || harness === "claudeAgent";
  const nativeEngine = [...inventory.names].filter(isCodeEngineServer);
  const blocked =
    input.blocked ??
    (inventory.external
      ? "external_connection"
      : nativeEngine.some(
            (name) => !suppress || (harness === "claudeAgent" && name === MANAGED_CODE_ENGINE),
          )
        ? "native_engine"
        : undefined);
  const disabled = new Set<string>(
    active && suppress ? nativeEngine.filter((name) => name !== MANAGED_CODE_ENGINE) : [],
  );
  const folded = new Set<string>();
  const pins = new Set<string>();
  const routes = input.servers.map(({ name, transport }): PtcServerRoute => {
    const server: PtcServerRef = {
      name,
      projectId: input.project?.servers.has(name) ? input.project.id : null,
    };
    const base = { server, harness };
    if (mode === "off") return { ...base, route: "unavailable", reason: "disabled" };
    if (!active)
      return { ...base, route: "native", reason: harness === "pi" ? "unsupported" : "disabled" };
    const collision = inventory.names.has(name);
    const pinned = settings.pins.some((pin) => sameRef(pin, server));
    if (
      isCodeEngineServer(name) ||
      (transport.type === "stdio" &&
        /(?:^|[\\/])(?:code-engine|mcplex|agy-ptc)(?:\.exe)?$/i.test(transport.command))
    ) {
      return { ...base, route: "unavailable", reason: "native_engine", conflict: "skipped" };
    }
    if (collision && (!suppress || (pinned && harness !== "codex"))) {
      return { ...base, route: "native", reason: "native_server", conflict: "skipped" };
    }
    const conflict = collision
      ? { conflict: "suppressed" as const }
      : inventory.verified
        ? {}
        : { conflict: "unknown" as const };
    if (pinned) {
      pins.add(name);
      return { ...base, ...conflict, route: "pinned" };
    }
    if (suppress) disabled.add(name);
    if (blocked) return { ...base, ...conflict, route: "unavailable", reason: blocked };
    folded.add(name);
    return { ...base, ...conflict, route: "folded" };
  });
  return { active, blocked, routes, folded, pins, disabled };
}

export function grants(
  runtime: ProviderAdapterRuntimePolicy,
  isAbsolute: (path: string) => boolean,
) {
  if (!runtime.cwd || !isAbsolute(runtime.cwd)) return undefined;
  const sandbox = runtime.sandboxPolicy;
  const mode =
    sandbox === undefined
      ? undefined
      : sandbox !== null && typeof sandbox === "object" && "type" in sandbox
        ? sandbox.type
        : "unknown";
  const full =
    runtime.runtimeMode === "full-access" &&
    (mode === undefined || mode === "dangerFullAccess") &&
    (runtime.approvalPolicy === undefined || runtime.approvalPolicy === "never");
  const readOnly =
    runtime.interactionMode === "plan" ||
    runtime.runtimeMode === "approval-required" ||
    isRuntimeModeAbove(runtime.runtimeMode, runtime.maxRuntimeMode) ||
    (runtime.approvalPolicy !== undefined && runtime.approvalPolicy !== "never") ||
    (mode !== undefined && mode !== "dangerFullAccess" && mode !== "workspaceWrite");
  const paths = new Set([
    runtime.cwd,
    ...(runtime.workspace?.folders.map((folder) => folder.path) ?? []),
    ...(runtime.workspace?.extraRoots ?? []),
  ]);
  const roots = [...paths].filter(isAbsolute).map((path, index) => ({
    alias: index === 0 ? "workspace" : `folder${index}`,
    path,
    readOnly,
  }));
  const unrestricted = full && !readOnly;
  const policy: Binding["policy"] = {
    readOnly,
    allowWrite: !readOnly,
    allowShell: unrestricted,
    allowNetwork: unrestricted,
    strictWorkspace: !unrestricted,
    commandGuard: unrestricted ? "off" : "ask",
  };
  return { roots, policy };
}

export function downstream(server: ResolvedMcpServer, cwd: string, gateway: boolean): Downstream {
  const { name, transport } = server;
  if (gateway) return { kind: "gateway", name };
  if (transport.type === "http")
    return {
      kind: "http",
      url: transport.url,
      headers: mcpServerVariableRecord(transport.headers),
    };
  const env = mcpServerVariableRecord(transport.env);
  return {
    kind: "stdio",
    command: transport.command,
    args: transport.args,
    cwd,
    env,
    shared: !Object.keys(env).some((key) => /(?:thread|session|lease|private|stateful)/i.test(key)),
  };
}
