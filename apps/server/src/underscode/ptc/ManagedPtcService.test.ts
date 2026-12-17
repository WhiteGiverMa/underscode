// oxlint-disable-next-line effecttsgo/node-builtin-import -- Real child handles exercise the control pipe and its Windows job.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  PtcChange,
  ThreadId,
  type PtcHarnessMode,
  type ResolvedMcpServer,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isManagedCodeEngine, traceMiss } from "@t3tools/provider-core/server/managedCodeEngine";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as Config from "../../config.ts";
import { McpClientOAuth } from "../../mcp/McpClientOAuth.ts";
import * as Gateway from "../../mcp/McpGateway.ts";
import { agentTools } from "../../mcp/resolveAgentTools.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import {
  compatible,
  controlChannel,
  type Engine,
  type Challenge,
  type Binding,
} from "./CodeEngineSupervisor.ts";
import { make } from "./ManagedPtcService.ts";
import { defaults } from "./PtcSettings.ts";
import { grants, plan } from "./PtcPlanner.ts";
import * as CE from "./ManagedTrace.testkit.ts";

const local: ResolvedMcpServer = {
  name: "files",
  transport: {
    type: "stdio",
    command: "files-mcp",
    args: ["--stdio"],
    env: [{ name: "API_KEY", value: "s$ecret", sensitive: true }],
  },
};
const remote: ResolvedMcpServer = {
  name: "github",
  transport: { type: "http", url: "https://api.example/mcp", headers: [] },
};
const policy = {
  cwd: process.cwd(),
  interactionMode: "default",
  runtimeMode: "full-access",
} as const;
const project = ProjectId.make("project");
const instance = ProviderInstanceId.make("custom");
const threadId = ThreadId.make("t1");
const driver = ProviderDriverKind.make("claudeAgent");
const decodeChange = Schema.decodeEffect(PtcChange);
const settings = { ...defaults, enabled: true, pins: [{ name: "files", projectId: null }] };

it("overrides a native code-engine only where the harness can replace its config", () => {
  for (const harness of ["antigravity", "opencode", "claudeAgent", "codex"] as const) {
    const decision = plan({
      harness,
      inventory: { names: new Set(["code-engine"]), verified: true },
      servers: [remote],
      settings: { ...settings, harnesses: { ...settings.harnesses, opencode: true } },
    });
    expect(decision.blocked).toBe(harness === "codex" ? undefined : "native_engine");
    expect(decision.folded.has("github")).toBe(harness === "codex");
    expect(decision.disabled.has("code-engine")).toBe(false);
  }
});

it("separates an inherited pin from a transport override and never denies a Claude pin by name", () => {
  const inventory = { names: new Set(["files", "github", "mcplex"]), verified: true };
  const input = {
    servers: [local, remote],
    settings,
    inventory,
    project: { id: project, servers: new Set<string>() },
  };
  const claude = plan({ ...input, harness: "claudeAgent" });
  expect(claude.disabled).toEqual(new Set(["mcplex", "github"]));
  expect(claude.routes.map(({ route, conflict }) => [route, conflict])).toEqual([
    ["native", "skipped"],
    ["folded", "suppressed"],
  ]);
  const codex = plan({ ...input, harness: "codex" });
  expect([...codex.pins]).toEqual(["files"]);
  expect(codex.disabled.has("files")).toBe(false);
  const overridden = plan({
    ...input,
    harness: "codex",
    project: { id: project, servers: new Set(["files"]) },
  });
  expect([...overridden.folded]).toEqual(["files", "github"]);
  expect(overridden.routes[0]?.server.projectId).toBe(project);
  for (const harness of ["antigravity", "cursor"] as const) {
    const native = plan({ ...input, harness });
    expect(native.blocked).toBe("native_engine");
    expect(native.folded.size).toBe(0);
    expect(native.disabled.size).toBe(0);
  }
  expect(plan({ ...input, harness: "pi" }).active).toBe(false);
  expect(plan({ ...input, harness: "opencode" }).active).toBe(false);
  const off = plan({
    ...input,
    settings: { ...settings, harnesses: { ...settings.harnesses, codex: "off" } },
    harness: "codex",
  });
  expect(off.active).toBe(false);
  expect(off.disabled.size).toBe(0);
  expect(off.routes.map(({ route, reason }) => [route, reason])).toEqual([
    ["unavailable", "disabled"],
    ["unavailable", "disabled"],
  ]);
});

it("bounds roots and rejects an incompatible or redirected managed endpoint", () => {
  const grant = grants(
    {
      ...policy,
      interactionMode: "plan",
      workspace: { folders: [], extraRoots: ["relative", policy.cwd] },
    },
    (s) => s === policy.cwd,
  );
  expect(grant?.roots).toEqual([{ alias: "workspace", path: policy.cwd, readOnly: true }]);
  expect(grant?.policy).toMatchObject({
    allowNetwork: false,
    allowShell: false,
    allowWrite: false,
    strictWorkspace: true,
    commandGuard: "ask",
  });
  expect(grants(policy, () => true)?.policy).toMatchObject({
    readOnly: false,
    allowWrite: true,
    allowShell: true,
    allowNetwork: true,
    strictWorkspace: false,
    commandGuard: "off",
  });
  expect(grants({ ...policy, runtimeMode: "auto-accept-edits" }, () => true)?.policy).toMatchObject(
    {
      readOnly: false,
      allowWrite: true,
      allowShell: false,
      allowNetwork: false,
      strictWorkspace: true,
      commandGuard: "ask",
    },
  );
  expect(
    grants({ ...policy, maxRuntimeMode: "approval-required" }, () => true)?.policy,
  ).toMatchObject({
    readOnly: true,
    strictWorkspace: true,
    commandGuard: "ask",
  });
  expect(grants({ ...policy, cwd: null }, () => true)).toBeUndefined();
  const hello = {
    type: "ready",
    protocolVersion: 1,
    listenAddr: "127.0.0.1:33855",
    endpointUrl: "http://127.0.0.1:33855/mcp",
    version: "1",
    capabilities: ["managed-v1", "gateway-loopback", "workspace-policy"],
  } as const;
  expect(compatible(hello)).toBe(true);
  expect(compatible({ ...hello, capabilities: [...hello.capabilities, "managed-tasks"] })).toBe(
    true,
  );
  expect(compatible({ ...hello, capabilities: ["managed-v1"] })).toBe(false);
  expect(compatible({ ...hello, endpointUrl: `${hello.endpointUrl}?redirect` })).toBe(false);
});

const fixture = Effect.gen(function* () {
  const { baseDir } = yield* Config.ServerConfig;
  const paths = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  let signedIn = false;
  const oauth = Layer.succeed(
    McpClientOAuth,
    McpClientOAuth.of({
      start: () => Effect.die("unused"),
      complete: () => Effect.void,
      accessToken: () => Effect.undefined,
      holdsToken: () => Effect.succeed(signedIn),
      status: () => Effect.succeed(signedIn ? "signedIn" : "signedOut"),
      signOut: () => Effect.void,
    }),
  );
  const app = Layer.mergeAll(
    Gateway.layer.pipe(Layer.provideMerge(oauth)),
    ServerSettingsService.layerTest({
      providerInstances: { [instance]: { driver, enabled: true } },
      mcpServers: {
        files: { enabled: true, transport: local.transport },
        github: { enabled: true, transport: remote.transport },
      },
      mcpGatewayEnabled: true,
    }),
  );
  const services = yield* Layer.build(app);
  const gateway = yield* Gateway.McpGateway.pipe(Effect.provide(services));
  const config = yield* ServerSettingsService.pipe(Effect.provide(services));
  const commands: Parameters<Engine["send"]>[0][] = [];
  const grants = new Map<string, Binding>();
  const lookups: Parameters<Engine["getTrace"]>[0][] = [];
  let generation = 1;
  let running = true;
  let emit: ((event: Challenge) => void) | undefined;
  const service = yield* make((publish) => {
    emit = publish;
    return Effect.succeed({
      generation: () => generation,
      status: () => ({ status: running ? "ready" : "failed" }),
      endpoint: () => (running ? "http://127.0.0.1:44991/mcp" : undefined),
      getTrace: (query) =>
        Effect.sync(() => {
          lookups.push(query);
          return {
            found: true,
            traceId: query.traceId,
            status: "ok",
            durationMs: 1,
            truncated: false,
            omittedTraces: 0,
            traces: [],
          } as const;
        }),
      send: (command) =>
        Effect.sync(() => {
          commands.push(command);
          if (!running) return false;
          if (command.op === "bind") {
            if (grants.has(command.binding.leaseId)) return false;
            grants.set(command.binding.leaseId, command.binding);
          }
          if (command.op === "revoke") grants.delete(command.leaseId);
          return true;
        }),
      stop: Effect.void,
    });
  }).pipe(
    Effect.provide(services),
    Effect.provideService(HostProcess.HomeDirectory, baseDir),
    Effect.provideService(HostProcess.Environment, {}),
  );
  const notice = yield* Deferred.make<string>();
  const open = (
    credentialId: string,
    servers: readonly ResolvedMcpServer[],
    id = threadId,
    provider = driver,
  ) => {
    const effective = {
      tools: agentTools(servers, ["off"]),
      mcpProject: { id: project, servers: new Set<string>() },
    };
    return service.route({
      driver: provider,
      providerInstanceId: instance,
      threadId: id,
      credentialId,
      runtimePolicy: policy,
      enabled: true,
      endpoint: "http://127.0.0.1:3884/mcp",
      authorizationHeader: `Bearer ${credentialId}`,
      ...effective,
      refresh: Effect.succeed(effective),
      announce: (name) => Deferred.succeed(notice, name).pipe(Effect.asVoid),
    });
  };
  const update = (change: PtcChange) =>
    service
      .get({})
      .pipe(
        Effect.flatMap(({ revision }) => service.update({ expectedRevision: revision, change })),
      );
  return {
    grants,
    commands,
    lookups,
    restart: () => {
      generation++;
    },
    open,
    update,
    service,
    gateway,
    config,
    notice,
    challenge: (event: Challenge) => emit?.(event),
    login: (value: boolean) => {
      signedIn = value;
    },
    crash: () => {
      running = false;
    },
    saved: fs.readFileString(paths.join(baseDir, "underscode", "ptc.json")),
  };
});

const environment = Config.layerTest(policy.cwd, { prefix: "managed-ptc-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(NodeCrypto.layer),
);

it.live.each([false, true])(
  "negotiates trace support (%s) without disrupting lease ACKs",
  (supportsTraces) =>
    Effect.gen(function* () {
      const windows = yield* HostProcess.isWindows;
      const child = NodeChildProcess.spawn(
        process.execPath,
        [
          "-e",
          String.raw`
      const managed = process.argv[1] === "true";
      let late, held;
      const write = (value) => process.stdout.write(JSON.stringify(value) + "\n");
      write({ type: "ready", protocolVersion: 1, listenAddr: "127.0.0.1:35444",
        endpointUrl: "http://127.0.0.1:35444/mcp", version: "1.0.0",
        capabilities: ["managed-v1","gateway-loopback","workspace-policy",...(managed ? ["managed-traces"] : [])] });
      const commands = require("node:readline").createInterface({input: process.stdin});
      commands.on("line", (line) => {
        const {id,op,binding,leaseId,serverNames,revision,traceId} = JSON.parse(line);
        if (op === "bind") {
          if ((managed ? binding.revision !== "1" : "revision" in binding) ||
              binding.leaseSecret !== "secret" || binding.servers.github.kind !== "http") process.exit(2);
          write({type:"event", event:"auth_challenge", leaseId:binding.leaseId,
            serverName:"github", status:401, wwwAuthenticate:"Bearer"});
        }
        if (op === "trace/get") {
          if (!managed || leaseId !== "a" || revision !== "1") process.exit(3);
          const reply = {type:"ack", id, ok:true, result:{
            found:true, traceId, status:"ok", durationMs:7, truncated:false, omittedTraces:0,
            traces:[{seq:1, wave:1, capability:"fs.read", startMs:1, durationMs:2, status:"ok",
              bytes:48, target:traceId+".ts", startLine:2, endLine:3, input:{secret:"private"}, cwd:"private"}]
          }};
          if (traceId === "0000000000000000") return void (late = reply);
          if (!held) return void (held = reply);
          write(late);
          write(reply);
          write(held);
          return;
        }
        write({type:"ack", id, ok:op !== "invalidate" || (serverNames[0] === "github" && leaseId === "a")});
        if (op === "shutdown") process.exitCode = 0;
      });
    `,
          String(supportsTraces),
        ],
        { stdio: "pipe", detached: !windows, windowsHide: true },
      );
      const events: Challenge[] = [];
      const states: string[] = [];
      const pipe = controlChannel(
        child,
        (event) => events.push(event),
        (state) => states.push(state),
        windows,
      );
      yield* Effect.addFinalizer(() => pipe.shutdown);
      expect(yield* pipe.send()).toBe(true);
      expect(
        yield* pipe.send({
          op: "bind",
          binding: {
            ...grants(policy, () => true)!,
            leaseId: "a",
            leaseSecret: "secret",
            revision: "1",
            servers: { github: { kind: "http", url: "https://api.example/mcp", headers: {} } },
          },
        }),
      ).toBe(true);
      expect(events).toMatchObject([{ leaseId: "a", serverName: "github" }]);
      const query = (traceId: string) => pipe.getTrace({ leaseId: "a", revision: "1", traceId });
      expect(yield* query("0000000000000000")).toEqual(traceMiss);
      if (supportsTraces) {
        const ids = ["0123456789abcdef", "fedcba9876543210"];
        const results = yield* Effect.forEach(ids, query, { concurrency: 2 });
        expect(results).toEqual(
          ids.map((traceId) => ({
            ...CE.ptc,
            found: true,
            traceId,
            traces: [{ ...CE.ptc.traces[0], target: `${traceId}.ts` }],
          })),
        );
      }
      expect(yield* pipe.send({ op: "invalidate", leaseId: "a", serverNames: ["missing"] })).toBe(
        false,
      );
      expect(yield* pipe.send({ op: "invalidate", leaseId: "a", serverNames: ["github"] })).toBe(
        true,
      );
      expect(yield* pipe.send({ op: "revoke", leaseId: "a" })).toBe(true);
      yield* pipe.shutdown;
      expect(child.exitCode).toBe(0);
      expect(states).toEqual(["idle"]);
    }).pipe(Effect.scoped),
);

it.live("isolates trace lookups by thread, credential, lease revision and engine generation", () =>
  Effect.gen(function* () {
    const { grants, open, update, service, lookups, restart } = yield* fixture;
    const manual = { ...remote, name: "code-engine" };
    const direct = yield* open("direct", [manual]);
    expect(direct.managedCodeEngine).toBeUndefined();
    expect(direct.servers.some(isManagedCodeEngine)).toBe(false);
    yield* update({ type: "setEnabled", enabled: true });
    const tools = yield* open("active", [remote]);
    const first = tools.managedCodeEngine!()!;
    const binding = [...grants.values()].find(({ servers }) => "github" in servers)!;
    const traceId = "0123456789abcdef";
    expect((yield* first(traceId, "call-a")).found).toBe(true);
    expect(lookups).toEqual([{ leaseId: binding.leaseId, revision: binding.revision, traceId }]);
    expect(yield* first(traceId, "call-b")).toEqual(traceMiss);
    expect((yield* first(traceId, "call-a")).found).toBe(true);
    yield* service.refresh(threadId, { ...policy, interactionMode: "plan" });
    const next = grants.get(binding.leaseId)!;
    expect(next.revision).not.toBe(binding.revision);
    expect(yield* first(traceId, "call-a")).toEqual(traceMiss);
    const second = tools.managedCodeEngine!()!;
    expect((yield* second(traceId, "call-b")).found).toBe(true);
    expect(lookups.at(-1)?.revision).toBe(next.revision);
    const replaced = yield* open("other", [remote]);
    expect(yield* second(traceId, "call-b")).toEqual(traceMiss);
    const current = replaced.managedCodeEngine!()!;
    restart();
    expect(yield* current(traceId, "call-c")).toEqual(traceMiss);
    expect(lookups).toHaveLength(3);
  }).pipe(Effect.scoped, Effect.provide(environment)),
);

it.live(
  "isolates effective mappings, narrows a live lease and restores native tools on explicit opt-out",
  () =>
    Effect.gen(function* () {
      const { grants, open, update, service, gateway, saved } = yield* fixture;
      expect((yield* service.get({})).enabled).toBe(false);
      yield* update({ type: "setEnabled", enabled: true });
      const stale = yield* service
        .update({ expectedRevision: "0", change: { type: "setEnabled", enabled: false } })
        .pipe(Effect.flip);
      expect(stale.code).toBe("revision_conflict");
      const sandbox = yield* open("empty", [], ThreadId.make("other"));
      expect(sandbox.servers.map((server) => server.name)).toEqual(["code-engine"]);
      expect([...grants.values()][0]?.servers).toEqual({});
      const tools = yield* open("credential-a", [local, remote]);
      expect(tools.disabledSkills).toEqual(["off"]);
      expect(tools.servers.map((server) => server.name)).toEqual(["code-engine"]);
      expect(tools.servers).not.toEqual(sandbox.servers);
      expect(JSON.stringify(tools)).not.toContain("credential-a");
      const lease = [...grants.values()][1]!;
      expect(lease.servers.files).toMatchObject({
        kind: "stdio",
        env: { API_KEY: "s$ecret" },
        shared: true,
      });
      expect(lease.servers.github).toMatchObject({ kind: "http", url: "https://api.example/mcp" });
      expect(lease.gateway).toBeUndefined();
      expect(yield* service.refresh(threadId, { ...policy, interactionMode: "plan" })).toBe(false);
      expect(grants.get(lease.leaseId)?.policy).toMatchObject({
        readOnly: true,
        allowWrite: false,
        allowShell: false,
        allowNetwork: false,
      });
      expect([...grants.values()][0]?.policy.readOnly).toBe(false);
      const result = yield* update({
        type: "setPin",
        server: { name: "files", projectId: null },
        pinned: true,
      });
      expect(result.pendingReconnect).toBe(true);
      expect(Object.keys(grants.get(lease.leaseId)!.servers)).toEqual(["github"]);
      expect(JSON.stringify(result)).not.toMatch(
        /credential-a|files-mcp|api\.example|s\$ecret|Bearer/,
      );
      expect(yield* saved).not.toMatch(/credential-a|files-mcp|api\.example|s\$ecret|Bearer/);
      const replaced = yield* open("credential-b", [local, remote]);
      expect(replaced.servers.map(({ name }) => name)).toEqual(["files", "code-engine"]);
      expect(grants.has(lease.leaseId)).toBe(false);
      const unpinned = yield* update({
        type: "setPin",
        server: { name: "files", projectId: null },
        pinned: false,
      });
      expect(unpinned.pendingReconnect).toBe(true);
      expect([...grants.values()].every(({ servers }) => !servers.files)).toBe(true);
      yield* open("credential-b", [local, remote]);
      expect([...grants.values()].some(({ servers }) => servers.files?.kind === "stdio")).toBe(
        true,
      );
      yield* gateway.revokeCredential("credential-a");
      expect(grants.size).toBe(2);
      yield* update({ type: "setEnabled", enabled: false });
      expect(grants.size).toBe(0);
      expect((yield* open("credential-c", [local, remote])).servers).toEqual([local, remote]);
    }).pipe(Effect.scoped, Effect.provide(environment)),
);

it.live("drops orphan pins on removal before a new definition reuses the name", () =>
  Effect.gen(function* () {
    const { update, config, service, gateway } = yield* fixture;
    const pinned = yield* update({
      type: "setPin",
      server: { projectId: null, name: "files" },
      pinned: true,
    });
    yield* config.updateSettings({ mcpServers: { files: null } });
    yield* gateway.policyChanged;
    yield* config.updateSettings({
      mcpServers: { files: { enabled: true, transport: remote.transport } },
    });
    const current = yield* service.get({});
    expect(current.pins).toEqual([]);
    expect(current.revision).not.toBe(pinned.revision);
  }).pipe(Effect.scoped, Effect.provide(environment)),
);

it.live(
  "rebinds a verified challenge and invalidates on sign-in, sign-out, policy and detach",
  () =>
    Effect.gen(function* () {
      const { grants, commands, open, update, service, gateway, notice, challenge, login } =
        yield* fixture;
      yield* update({ type: "setEnabled", enabled: true });
      yield* open("credential-a", [remote, local]);
      const binding = [...grants.values()][0]!;
      const { leaseId } = binding;
      challenge({
        type: "event",
        event: "auth_challenge",
        leaseId,
        serverName: "github",
        status: 401,
        wwwAuthenticate: "Bearer",
      });
      expect(yield* Deferred.await(notice)).toBe("github");
      expect(grants.get(leaseId)?.servers.github).toEqual({ kind: "gateway", name: "github" });
      expect(grants.get(leaseId)?.gateway).toEqual({
        port: 3884,
        authorization: "Bearer credential-a",
      });
      const route = () =>
        service
          .get({ projectId: project })
          .pipe(
            Effect.map(({ routes }) =>
              routes.find(
                (route) => route.instanceId === instance && route.server.name === "github",
              ),
            ),
          );
      expect(yield* route()).toMatchObject({ reason: "sign_in_required" });
      login(true);
      yield* service.signedIn("github");
      expect(yield* route()).toMatchObject({ route: "folded" });
      expect(yield* gateway.signInRequired(threadId, "github")).toBe(false);
      login(false);
      yield* gateway.serverChanged("github");
      expect(yield* route()).toMatchObject({ reason: "sign_in_required" });
      expect(yield* gateway.signInRequired(threadId, "github")).toBe(true);
      yield* gateway.policyChanged;
      expect(
        commands.flatMap((command) => (command.op === "invalidate" ? [command.serverNames] : [])),
      ).toEqual([["github"], ["github"], ["github"], ["github"]]);
      expect(grants.get(leaseId)?.leaseSecret).toBe(binding.leaseSecret);
      yield* gateway.forgetThread(threadId);
      expect(grants.size).toBe(0);
      expect(service.folded(threadId, "github")).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(environment)),
);

it.live("keeps only pins when CE fails, and never exposes the folded gateway credential", () =>
  Effect.gen(function* () {
    const { crash, open, update, login, service } = yield* fixture;
    yield* update({ type: "setEnabled", enabled: true });
    yield* update({ type: "setPin", server: { projectId: null, name: "files" }, pinned: true });
    login(true);
    crash();
    const tools = yield* open("credential-a", [local, remote]);
    expect(tools.servers).toEqual([local]);
    expect(JSON.stringify(tools)).not.toContain("credential-a");
    expect((yield* service.get({})).engine.status).toBe("failed");
  }).pipe(Effect.scoped, Effect.provide(environment)),
);

it.live("reads v1 toggles as direct or folded and reconciles native OpenCode names", () =>
  Effect.gen(function* () {
    const { config, update, service, open, grants, saved } = yield* fixture;
    const opencode = ProviderDriverKind.make("opencode");
    yield* config.updateSettings({
      providerInstances: { [instance]: { driver: opencode, enabled: true } },
    });
    yield* update({ type: "setEnabled", enabled: true });
    expect(JSON.parse(yield* saved).harnesses).toMatchObject({ opencode: false, codex: true });
    yield* update({ type: "setPin", server: { projectId: null, name: "files" }, pinned: true });
    const direct = yield* open("direct", [local, remote], threadId, opencode);
    expect(direct.servers).toEqual([local, remote]);
    const snapshot = yield* service.get({});
    expect(snapshot.harnesses.opencode).toMatchObject({
      enabled: false,
      mode: "direct",
      reason: "native_execute",
    });
    expect(snapshot.harnesses.codex.mode).toBe("fold");
    expect(
      snapshot.routes
        .filter((route) => route.harness === "opencode")
        .map(({ route, conflict }) => [route, conflict]),
    ).toEqual([
      ["native", undefined],
      ["native", undefined],
    ]);
    expect(grants.size).toBe(0);

    const legacy = yield* decodeChange({
      type: "setHarness",
      harness: "opencode",
      enabled: true,
    });
    expect((yield* update(legacy)).harnesses.opencode.mode).toBe("fold");
    const managed = yield* open("managed", [local, remote], threadId, opencode);
    const localServers = yield* managed.reportNativeMcp!(["files"], false);
    expect(localServers.map(({ name }) => name)).toEqual(["code-engine"]);
    expect(Object.keys([...grants.values()][0]!.servers)).toEqual(["github"]);
    expect(yield* managed.reportNativeMcp!(["github"], true)).toEqual([local]);
    expect(grants.size).toBe(0);
  }).pipe(Effect.scoped, Effect.provide(environment)),
);

it.live("direct mode fills gaps without overriding an enabled native server", () =>
  Effect.gen(function* () {
    const { open, update, commands } = yield* fixture;
    const home = (yield* Config.ServerConfig).baseDir;
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    yield* fs.writeFileString(
      path.join(home, ".claude.json"),
      JSON.stringify({
        mcpServers: {
          files: { command: "native" },
          github: { url: "https://native.example/mcp", disabled: true },
        },
      }),
    );
    yield* update({ type: "setEnabled", enabled: true });
    yield* update({ type: "setHarness", harness: "claudeAgent", mode: "direct" });
    expect((yield* open("direct", [local, remote])).servers).toEqual([remote]);
    expect(commands).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(environment)),
);

it.live("revokes only the opted-out harness, including pins and direct gateway routes", () =>
  Effect.gen(function* () {
    const { open, update, service, grants, login, gateway, saved, commands } = yield* fixture;
    const change = (mode: PtcHarnessMode) =>
      decodeChange({ type: "setHarness", harness: "claudeAgent", mode }).pipe(
        Effect.flatMap(update),
      );
    login(true);
    yield* update({ type: "setEnabled", enabled: true });
    yield* update({ type: "setPin", server: { projectId: null, name: "files" }, pinned: true });
    yield* open("second", [local], ThreadId.make("second"), ProviderDriverKind.make("codex"));
    const folded = yield* open("first", [local, remote]);
    expect(grants.size).toBe(2);
    expect(yield* gateway.routes(threadId, "github")).toBe(true);
    const off = yield* change("off");
    expect(off.harnesses.claudeAgent).toMatchObject({ enabled: false, mode: "off" });
    expect(off.pendingReconnect).toBe(true);
    expect(grants.size).toBe(1);
    expect(yield* gateway.routes(threadId, "github")).toBe(false);
    expect(yield* folded.reportNativeMcp!([])).toEqual([]);
    expect(JSON.parse(yield* saved).harnesses.claudeAgent).toBe("off");
    const before = commands.length;
    const none = yield* open("first", [local, remote]);
    expect(none.servers).toEqual([]);
    expect(none.disabledSkills).toEqual(["off"]);
    expect(none.reportNativeMcp).toBeUndefined();
    expect(commands).toHaveLength(before);
    yield* update({ type: "setEnabled", enabled: false });
    expect((yield* open("first", [local, remote])).servers).toEqual([]);
    expect((yield* change("direct")).pendingReconnect).toBe(true);
    expect((yield* open("first", [local, remote])).servers.map(({ name }) => name)).toEqual([
      "files",
      "github",
    ]);
    expect(yield* gateway.routes(threadId, "github")).toBe(true);
    yield* change("off");
    expect(yield* gateway.routes(threadId, "github")).toBe(false);
    expect(yield* service.refresh(threadId)).toBe(true);
    yield* update({ type: "setEnabled", enabled: true });
    yield* change("fold");
    expect((yield* open("first", [local, remote])).servers.map(({ name }) => name)).toEqual([
      "files",
      "code-engine",
    ]);
  }).pipe(Effect.scoped, Effect.provide(environment)),
);

it.live("omits disabled provider instances from PTC snapshot routes", () =>
  Effect.gen(function* () {
    const { config, update, service, open } = yield* fixture;
    yield* open("still-attached", [local, remote]);
    const disabledCursor = ProviderInstanceId.make("cursor");
    yield* config.updateSettings({
      providerInstances: {
        [instance]: { driver, enabled: false },
        [disabledCursor]: { driver: ProviderDriverKind.make("cursor"), enabled: false },
      },
    });
    yield* update({ type: "setEnabled", enabled: true });
    const snap = yield* service.get({});
    expect(snap.pendingReconnect).toBe(false);
    expect(snap.routes.some((route) => route.harness === "claudeAgent")).toBe(false);
    expect(snap.routes.some((route) => route.harness === "cursor")).toBe(false);
    expect(snap.routes.some((route) => route.harness === "codex" && route.route === "folded")).toBe(
      true,
    );

    // Project-level override disabling a machine-enabled instance also omits it in project scope.
    yield* config.updateSettings({
      providerInstances: {
        [instance]: { driver, enabled: true },
      },
      projectSettingsOverrides: {
        [project]: {
          providerInstances: {
            [instance]: { enabled: false },
          },
        },
      },
    });
    const machineSnap = yield* service.get({});
    expect(machineSnap.routes.some((route) => route.instanceId === instance)).toBe(true);
    const projectSnap = yield* service.get({ projectId: project });
    expect(projectSnap.routes.some((route) => route.instanceId === instance)).toBe(false);
    expect(projectSnap.pendingReconnect).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(environment)),
);
