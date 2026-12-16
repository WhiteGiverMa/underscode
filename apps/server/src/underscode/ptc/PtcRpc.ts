import {
  PTC_HARNESSES,
  ProviderInstanceId,
  ptcHarnessMode,
  resolveProjectProviderInstanceEnabled,
  type ManagedPolicySummary,
  type PtcEngine,
  type PtcGetInput,
  type PtcHarness,
  type PtcServerRoute,
  type PtcSnapshot,
  type ProjectId,
  type ServerSettings,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Effect from "effect/Effect";
import type { McpClientOAuth } from "../../mcp/McpClientOAuth.ts";
import { expandEnvironmentReferences } from "../../mcp/mcpEnvironmentReferences.ts";
import { parseCredentialDestination } from "../../mcp/mcpUpstreamDestination.ts";
import type { makeInventory } from "./PtcInventory.ts";
import { plan } from "./PtcPlanner.ts";
import { locked, sameRef, type Settings } from "./PtcSettings.ts";

interface View {
  readonly doc: Settings;
  readonly current: ServerSettings;
  readonly policy: ManagedPolicySummary | undefined;
  readonly engine: PtcEngine;
  readonly scan: Effect.Success<ReturnType<typeof makeInventory>>;
  readonly oauth: McpClientOAuth["Service"];
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly entries: readonly {
    harness: PtcHarness;
    session: { providerInstanceId: ProviderInstanceId; mcpProject: { id: ProjectId } | undefined };
    routes: readonly PtcServerRoute[];
    pending: boolean;
  }[];
}

export const snapshot = Effect.fn("PtcRpc.snapshot")(function* (
  view: View,
  { projectId }: PtcGetInput,
): Effect.fn.Return<PtcSnapshot> {
  const { current, doc, policy, engine, entries, scan, oauth } = view;
  const effective = resolveProjectSettings(current, projectId ?? null).settings;
  const definitions = Object.entries(effective.mcpServers).map(([name, { transport }]) => ({
    name,
    transport,
  }));
  const resolved = new Map(
    expandEnvironmentReferences(definitions, (name) => view.environment[name]).servers.map(
      (server) => [server.name, server],
    ),
  );
  const project =
    projectId === undefined
      ? undefined
      : {
          id: projectId,
          servers: new Set(
            Object.entries(current.projectSettingsOverrides[projectId]?.mcpServers ?? {}).flatMap(
              ([name, config]) => (config.transport ? [name] : []),
            ),
          ),
        };
  const grants = new Set<string>();
  if (doc.enabled)
    for (const server of resolved.values()) {
      if (server.transport.type === "http" && (yield* oauth.holdsToken(server)))
        grants.add(server.name);
    }
  const harnesses = {} as Record<PtcHarness, PtcSnapshot["harnesses"][PtcHarness]>;
  const routes: PtcServerRoute[] = [];
  let pendingReconnect = false;
  for (const harness of PTC_HARNESSES) {
    const blocked = locked(policy, harness);
    const supported = harness !== "pi" && !blocked;
    const mode = ptcHarnessMode(doc.harnesses[harness]);
    const enabled = supported && mode === "fold";
    const reason =
      harness === "pi"
        ? "unsupported"
        : blocked
          ? "policy_locked"
          : harness === "opencode"
            ? "native_execute"
            : undefined;
    harnesses[harness] = { enabled, mode, supported, ...(reason ? { reason } : {}) };
    const sessions = entries.filter(
      (entry) =>
        entry.harness === harness && (!projectId || entry.session.mcpProject?.id === projectId),
    );
    const instances = new Set(
      Object.entries(current.providerInstances)
        .filter(([, instance]) => instance.driver === harness)
        .map(([id]) => ProviderInstanceId.make(id)),
    );
    for (const entry of sessions) instances.add(entry.session.providerInstanceId);
    // An attached thread can outlive its provider being disabled in this scope.
    for (const instanceId of instances.size ? instances : [undefined]) {
      const id = instanceId ?? ProviderInstanceId.make(harness);
      if (!resolveProjectProviderInstanceEnabled(current, projectId ?? null, id)) continue;
      const live = sessions.filter((entry) => entry.session.providerInstanceId === instanceId);
      pendingReconnect ||= live.some((entry) => entry.pending);
      const inventory =
        doc.enabled && enabled && definitions.length > 0
          ? yield* scan(harness, instanceId ? current.providerInstances[instanceId] : undefined)
          : { names: new Set<string>(), verified: false };
      const decision = plan({
        settings: doc,
        harness,
        inventory,
        servers: definitions,
        project,
        blocked: blocked ? "policy_locked" : undefined,
      });
      for (const item of decision.routes) {
        const base = instanceId ? { ...item, instanceId } : item;
        const server = resolved.get(item.server.name);
        if (!effective.mcpServers[item.server.name]!.enabled || !supported) {
          routes.push({
            ...base,
            route: "unavailable",
            reason: supported ? "disabled" : blocked ? "policy_locked" : "unsupported",
          });
          continue;
        }
        const confirmed = live
          .flatMap((entry) => entry.routes)
          .find((route) => sameRef(item.server, route.server));
        if (
          (confirmed ?? item).route === "folded" &&
          ["missing", "incompatible", "failed"].includes(engine.status)
        ) {
          routes.push({ ...base, route: "unavailable", reason: "engine_unavailable" });
        } else if (confirmed) {
          routes.push(confirmed);
        } else if (!server && (item.route === "folded" || item.route === "pinned")) {
          routes.push({ ...base, route: "unavailable", reason: "unresolved" });
        } else if (
          item.route === "folded" &&
          server?.transport.type === "http" &&
          (server.transport.oauth ||
            grants.has(item.server.name) ||
            (oauth.knownOAuth?.({ name: item.server.name, transport: server.transport }) &&
              !server.transport.headers.some(
                (header) => header.name.toLowerCase() === "authorization",
              ))) &&
          (!current.mcpGatewayEnabled || !grants.has(item.server.name))
        ) {
          routes.push({
            ...base,
            route: "unavailable",
            reason: !current.mcpGatewayEnabled
              ? "gateway_required"
              : !parseCredentialDestination(server.transport.url)
                ? "invalid_destination"
                : "sign_in_required",
          });
        } else routes.push(base);
      }
    }
  }
  return {
    revision: doc.revision ?? "0",
    enabled: doc.enabled,
    harnesses,
    pins: doc.pins,
    engine,
    routes,
    pendingReconnect,
  };
});
