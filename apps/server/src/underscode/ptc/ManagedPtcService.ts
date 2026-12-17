import {
  PtcHarness,
  type ProjectId,
  type ProviderDriverKind,
  type PtcError,
  type PtcGetInput,
  type PtcHarnessMode,
  type PtcServerRoute,
  type PtcSnapshot,
  type PtcUpdateInput,
  type ServerSettings,
  type ThreadId,
} from "@t3tools/contracts";
import type { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import { isManagedCodeEngine, traceMiss } from "@t3tools/provider-core/server/managedCodeEngine";
import type { McpProviderSessionTools } from "@t3tools/provider-core/server/mcpSession";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { McpClientOAuth } from "../../mcp/McpClientOAuth.ts";
import { McpGateway, type GatewayChange, type McpGatewayRouteInput } from "../../mcp/McpGateway.ts";
import { parseCredentialDestination } from "../../mcp/mcpUpstreamDestination.ts";
import { agentTools } from "../../mcp/resolveAgentTools.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import {
  makeEngine,
  type Challenge,
  type Downstream,
  type Engine,
} from "./CodeEngineSupervisor.ts";
import { makeBindings } from "./PtcBindings.ts";
import { makeInventory } from "./PtcInventory.ts";
import { downstream, grants, plan, type Inventory } from "./PtcPlanner.ts";
import { snapshot } from "./PtcRpc.ts";
import { effectiveMode, locked, makeSettings, unavailable, type Settings } from "./PtcSettings.ts";

interface Effective {
  readonly tools: McpProviderSessionTools;
  readonly mcpProject: { id: ProjectId; servers: ReadonlySet<string> } | undefined;
}
interface Session extends McpGatewayRouteInput {
  readonly driver: ProviderDriverKind;
  readonly runtimePolicy: ProviderAdapterRuntimePolicy | undefined;
  readonly mcpProject: Effective["mcpProject"];
  readonly refresh: Effect.Effect<Effective>;
  readonly announce: (server: string) => Effect.Effect<void>;
}

interface Entry {
  session: Session;
  harness: PtcHarness;
  inventory: Inventory;
  mode: PtcHarnessMode;
  published: McpProviderSessionTools;
  pending: boolean;
  routes: readonly PtcServerRoute[];
  folded: ReadonlySet<string>;
  oauth: Map<string, string>;
}

export class ManagedPtcService extends Context.Service<
  ManagedPtcService,
  {
    readonly route: (session: Session) => Effect.Effect<McpProviderSessionTools>;
    readonly refresh: (
      threadId: ThreadId,
      policy?: ProviderAdapterRuntimePolicy,
    ) => Effect.Effect<boolean>;
    readonly folded: (threadId: ThreadId, name: string) => boolean;
    readonly signedIn: (name: string) => Effect.Effect<void>;
    readonly get: (input: PtcGetInput) => Effect.Effect<PtcSnapshot, PtcError>;
    readonly update: (input: PtcUpdateInput) => Effect.Effect<PtcSnapshot, PtcError>;
  }
>()("t3/underscode/ptc/ManagedPtcService") {}

const isHarness = Schema.is(PtcHarness);
const empty = agentTools([], []);
export const make = Effect.fn("ManagedPtcService.make")(function* (
  factory: (
    onChallenge: (event: Challenge) => void,
  ) => Effect.Effect<Engine, never, Effect.Services<ReturnType<typeof makeEngine>>> = makeEngine,
) {
  const events = yield* Queue.make<Challenge>();
  const engine = yield* factory((event) => {
    Queue.offerUnsafe(events, event);
  });
  const bindings = yield* makeBindings(engine);
  const store = yield* makeSettings();
  const scan = yield* makeInventory();
  const gateway = yield* McpGateway;
  const oauth = yield* McpClientOAuth;
  const settings = yield* ServerSettingsService;
  const environment = yield* HostProcess.Environment;
  const path = yield* Path.Path;
  const policy = settings.managedPolicy;
  const entries = new Map<ThreadId, Entry>();
  const lock = (yield* Semaphore.make(1)).withPermits(1);
  let closing = false;
  const read = settings.getSettings.pipe(Effect.mapError(unavailable));
  const modeFor = (doc: Settings, harness: PtcHarness) => {
    const mode = effectiveMode(doc, harness);
    return mode === "fold" && locked(policy, harness) ? "direct" : mode;
  };
  const revoke = (entry: Entry) => bindings.revoke(entry.session.credentialId);

  const apply = Effect.fn("ManagedPtcService.apply")(function* (
    entry: Entry,
    doc: Settings,
    current: ServerSettings,
    changed?: readonly string[],
  ): Effect.fn.Return<McpProviderSessionTools> {
    const { session, harness, inventory } = entry;
    const { credentialId, runtimePolicy, tools } = session;
    const enabled = current.mcpGatewayEnabled;
    entry.mode = modeFor(doc, harness);
    if (entry.mode !== "fold") {
      yield* revoke(entry);
      entry.folded = new Set();
      entry.routes = [];
      if (entry.mode === "off") {
        entry.oauth.clear();
        // Displace any previous gateway binding without revoking the control-plane credential.
        return yield* gateway.route({
          ...session,
          enabled: false,
          tools: agentTools([], tools.disabledSkills, tools.disabledAgentMcpServers),
        });
      }
      // OpenCode has a live directory inventory, including native servers absent from files.
      if (harness === "opencode" || tools.servers.length === 0)
        return yield* gateway.route({ ...session, enabled });
      const native = yield* scan(
        harness,
        current.providerInstances[session.providerInstanceId],
        runtimePolicy?.cwd,
      );
      return yield* gateway.route({
        ...session,
        enabled,
        tools: agentTools(
          tools.servers.filter(({ name }) => !native.names.has(name)),
          tools.disabledSkills,
          tools.disabledAgentMcpServers,
        ),
      });
    }
    const workspace =
      runtimePolicy && session.mcpProject ? grants(runtimePolicy, path.isAbsolute) : undefined;
    const decision = plan({
      harness,
      inventory,
      settings: doc,
      servers: tools.servers,
      project: session.mcpProject,
      blocked: workspace ? undefined : "restricted",
    });
    // An unpinned server is still visible to a busy provider until it reloads.
    // Adding it to that same lease now would expose both paths at once.
    const folded = new Set(decision.folded);
    for (const server of entry.published.servers) folded.delete(server.name);
    entry.folded = folded;
    const selected = tools.servers.filter(
      ({ name }) => decision.pins.has(name) || decision.folded.has(name),
    );
    const challenged = new Set<string>();
    for (const { name, transport } of selected) {
      if (transport.type === "http" && entry.oauth.get(name) === transport.url)
        challenged.add(name);
    }
    const routed = yield* gateway.route({
      ...session,
      enabled,
      tools: agentTools(selected, tools.disabledSkills, tools.disabledAgentMcpServers),
      managed: { folded, challenged },
    });
    const pins = routed.servers.filter(({ name }) => decision.pins.has(name));
    const servers = new Map<string, Downstream>();
    let usesGateway = false;
    for (const server of selected) {
      if (!folded.has(server.name)) continue;
      const disposition = routed.disposition?.get(server.name);
      if (disposition === "gateway_required" || disposition === "invalid_destination") continue;
      const throughGateway = disposition === "gateway" || disposition === "sign_in_required";
      if (throughGateway && server.transport.type === "http") {
        usesGateway = true;
        entry.oauth.set(server.name, server.transport.url);
      }
      servers.set(server.name, downstream(server, runtimePolicy!.cwd!, throughGateway));
    }
    const port = Number(URL.parse(session.endpoint)?.port);
    const canBind = !decision.blocked && (!usesGateway || (port > 0 && port <= 65535));
    const virtual =
      canBind && workspace
        ? yield* bindings.bind(
            credentialId,
            {
              ...workspace,
              ...(usesGateway
                ? { gateway: { port, authorization: session.authorizationHeader } }
                : {}),
              servers: Object.fromEntries(servers),
            },
            changed,
          )
        : undefined;
    if (!virtual) yield* revoke(entry);
    entry.routes = decision.routes.map((route): PtcServerRoute => {
      const base = { ...route, instanceId: session.providerInstanceId };
      if (route.route !== "folded") return base;
      if (!folded.has(route.server.name)) return { ...base, route: "pinned" };
      if (!virtual) return { ...base, route: "unavailable", reason: "engine_unavailable" };
      const reason = routed.disposition?.get(route.server.name);
      if (!reason || reason === "gateway") return base;
      return { ...base, route: "unavailable", reason };
    });
    return agentTools(virtual ? [...pins, virtual] : pins, tools.disabledSkills, [
      ...(tools.disabledAgentMcpServers ?? []),
      ...decision.disabled,
    ]);
  });

  const failClosed = Effect.fn("ManagedPtcService.failClosed")(function* (entry: Entry) {
    yield* revoke(entry);
    entry.pending = true;
    entry.folded = new Set();
    entry.routes = entry.routes.map((route) => ({
      ...route,
      route: "unavailable",
      reason: "unresolved",
    }));
    return agentTools(
      [],
      entry.session.tools.disabledSkills,
      entry.session.tools.disabledAgentMcpServers,
    );
  });

  const refreshEntry = Effect.fn("ManagedPtcService.refreshEntry")(function* (
    entry: Entry,
    doc: Settings,
    current: ServerSettings,
    changed?: readonly string[],
  ) {
    if (entry.mode !== "fold" && entry.mode === modeFor(doc, entry.harness) && !entry.pending)
      return;
    const effective = yield* entry.session.refresh;
    entry.session = { ...entry.session, ...effective };
    const tools = yield* apply(entry, doc, current, changed);
    entry.pending = tools.fingerprint !== entry.published.fingerprint;
  });

  const refreshAll = Effect.fn("ManagedPtcService.refreshAll")(function* (
    doc: Settings,
    current: ServerSettings,
    change?: GatewayChange,
  ) {
    for (const entry of entries.values()) {
      if (change?.type === "server" && !entry.folded.has(change.name)) continue;
      // Policy epochs end gateway sessions even when their transport is identical.
      // A change to an unrelated setting must not tear down ordinary downstreams.
      const invalidate =
        change?.type === "server"
          ? [change.name]
          : change?.type === "policy"
            ? Object.entries(
                bindings.current(entry.session.credentialId)?.binding.servers ?? {},
              ).flatMap(([name, server]) => (server.kind === "gateway" ? [name] : []))
            : undefined;
      yield* refreshEntry(entry, doc, current, invalidate);
    }
  });
  const end = Effect.fn("ManagedPtcService.end")(function* (entry: Entry) {
    entries.delete(entry.session.threadId);
    yield* revoke(entry);
  });
  const signedIn = Effect.fn("ManagedPtcService.signedIn")(
    function* (name: string) {
      const affected = [...entries.values()].filter((entry) => entry.folded.has(name));
      if (!affected.length) return;
      const doc = yield* store.read;
      const current = yield* read;
      for (const entry of affected) {
        const { threadId, providerInstanceId } = entry.session;
        const server = yield* gateway.signInTarget(threadId, providerInstanceId, name);
        if (!server || !(yield* oauth.holdsToken(server))) continue;
        yield* refreshEntry(entry, doc, current, [name]);
      }
    },
    (effect) => lock(effect.pipe(Effect.ignore, Effect.uninterruptible)),
  );
  const gatewayChanged = Effect.fn("ManagedPtcService.gatewayChanged")(
    function* (change: GatewayChange) {
      if (change.type === "thread" || change.type === "credential") {
        for (const entry of entries.values()) {
          if (
            change.type === "thread"
              ? change.threadId === entry.session.threadId
              : change.credentialId === entry.session.credentialId
          )
            yield* end(entry);
        }
        return;
      }
      const current = yield* read;
      yield* refreshAll(yield* store.prune(current), current, change);
    },
    (effect) =>
      lock(
        effect.pipe(
          Effect.catch(() => Effect.forEach(entries.values(), failClosed, { discard: true })),
          Effect.uninterruptible,
        ),
      ),
  );
  const unsubscribe = gateway.observe?.(gatewayChanged);
  yield* Effect.addFinalizer(() =>
    lock(
      Effect.gen(function* () {
        closing = true;
        unsubscribe?.();
        entries.clear();
        yield* bindings.close;
      }),
    ),
  );

  const challenge = Effect.fn("ManagedPtcService.challenge")(
    function* (event: Challenge) {
      if (!/\bBearer\b/i.test(event.wwwAuthenticate)) return;
      for (const entry of entries.values()) {
        const { session } = entry;
        const lease = bindings.current(session.credentialId)?.binding;
        if (!lease || lease.leaseId !== event.leaseId) continue;
        const target = lease.servers[event.serverName];
        if (
          target?.kind !== "http" ||
          !parseCredentialDestination(target.url) ||
          Object.keys(target.headers).some((key) => key.toLowerCase() === "authorization")
        )
          return;
        entry.oauth.set(event.serverName, target.url);
        const current = yield* read;
        yield* refreshEntry(entry, yield* store.read, current, [event.serverName]);
        if (
          current.mcpGatewayEnabled &&
          entry.folded.has(event.serverName) &&
          (yield* gateway.routes(session.threadId, event.serverName))
        ) {
          yield* session.announce(event.serverName);
        }
        return;
      }
    },
    (effect) => lock(effect.pipe(Effect.ignore)),
  );
  yield* Stream.fromQueue(events).pipe(Stream.runForEach(challenge), Effect.forkScoped);

  const route = Effect.fn("ManagedPtcService.route")(
    function* (session: Session) {
      if (closing) return empty;
      const previous = entries.get(session.threadId);
      const harness = session.driver as string;
      if (
        previous &&
        (previous.session.credentialId !== session.credentialId || previous.harness !== harness)
      ) {
        yield* end(previous);
      }
      if (!isHarness(harness) || harness === "pi") return yield* gateway.route(session);
      const entry: Entry = {
        session,
        harness,
        inventory: { names: new Set(), verified: false },
        published: empty,
        mode: "direct",
        pending: false,
        routes: [],
        folded: new Set(),
        oauth: previous?.oauth ?? new Map(),
      };
      entries.set(session.threadId, entry);
      const prepare = Effect.gen(function* () {
        const doc = yield* store.read;
        const current = yield* read;
        if (modeFor(doc, harness) === "fold" && harness !== "antigravity" && harness !== "cursor") {
          entry.inventory = yield* scan(
            harness,
            current.providerInstances[session.providerInstanceId],
            session.runtimePolicy?.cwd,
          );
        }
        const tools = yield* apply(entry, doc, current);
        entry.published = tools;
        if (entry.mode !== "fold") return tools;
        const reportNativeMcp = (names: readonly string[], external = false) =>
          lock(
            Effect.gen(function* () {
              if (entries.get(session.threadId) !== entry || closing || entry.mode === "off")
                return [];
              if (entry.pending) return entry.published.servers;
              // Workspace files don't enumerate Cursor's SDK plugins.
              const next = { names: new Set(names), verified: harness !== "cursor", external };
              if (
                entry.inventory.verified === next.verified &&
                entry.inventory.external === external &&
                next.names.size === entry.inventory.names.size &&
                names.every((name) => entry.inventory.names.has(name))
              ) {
                return entry.published.servers;
              }
              entry.inventory = next;
              const updated = yield* apply(entry, yield* store.read, yield* read);
              entry.published = updated;
              return updated.servers;
            }).pipe(
              Effect.catch(() => failClosed(entry).pipe(Effect.map((tools) => tools.servers))),
              Effect.uninterruptible,
            ),
          );
        const managedCodeEngine = () => {
          const live = () => {
            const current = entries.get(session.threadId);
            return (
              !closing &&
              current?.session.credentialId === session.credentialId &&
              current.mode === "fold" &&
              current.published.servers.some(isManagedCodeEngine)
            );
          };
          if (!live()) return undefined;
          const readTrace = bindings.reader(session.credentialId);
          return Effect.fnUntraced(function* (traceId: string, callKey: string) {
            if (!live()) return traceMiss;
            const result = yield* readTrace(traceId, callKey);
            return live() ? result : traceMiss;
          });
        };
        return { ...tools, reportNativeMcp, managedCodeEngine };
      });
      return yield* prepare.pipe(Effect.catch(() => failClosed(entry)));
    },
    (effect) => lock(Effect.uninterruptible(effect)),
  );

  const refresh = Effect.fn("ManagedPtcService.refresh")(
    function* (threadId: ThreadId, runtimePolicy?: ProviderAdapterRuntimePolicy) {
      const entry = entries.get(threadId);
      if (!entry) return false;
      if (runtimePolicy) entry.session = { ...entry.session, runtimePolicy };
      if (entry.mode === "fold" || entry.pending) {
        yield* Effect.gen(function* () {
          yield* refreshEntry(entry, yield* store.read, yield* read);
        }).pipe(Effect.catch(() => failClosed(entry)));
      }
      return entry.pending;
    },
    (effect) => lock(Effect.uninterruptible(effect)),
  );

  const view = (doc: Settings, current: ServerSettings, input: PtcGetInput) => {
    const live = [...entries.values()].map((entry) => {
      const stale =
        entry.mode === "fold" &&
        entry.published.servers.some(isManagedCodeEngine) &&
        !bindings.current(entry.session.credentialId);
      return {
        harness: entry.harness,
        session: entry.session,
        pending: entry.pending || stale,
        routes: stale
          ? entry.routes.map((route): PtcServerRoute =>
              route.route === "folded"
                ? { ...route, route: "unavailable", reason: "engine_unavailable" }
                : route,
            )
          : entry.routes,
      };
    });
    return snapshot(
      { doc, current, policy, engine: engine.status(), entries: live, scan, oauth, environment },
      input,
    );
  };
  const get = Effect.fn("ManagedPtcService.get")(function* (input: PtcGetInput) {
    const current = yield* read;
    return yield* view(yield* store.prune(current), current, input);
  }, lock);
  const update = Effect.fn("ManagedPtcService.update")(
    function* (input: PtcUpdateInput) {
      const current = yield* read;
      const doc = yield* store.update(current, policy, input);
      yield* refreshAll(doc, current);
      return yield* view(doc, current, input);
    },
    (effect) => lock(Effect.uninterruptible(effect)),
  );
  return ManagedPtcService.of({
    route,
    refresh,
    signedIn,
    get,
    update,
    folded: (threadId, name) => entries.get(threadId)?.folded.has(name) === true,
  });
});

export const layer = Layer.effect(ManagedPtcService, make());
