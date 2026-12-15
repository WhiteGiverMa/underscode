import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  type DeviceServiceState,
  type EnvironmentCloudLinkStateResult,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderInstanceId,
  RuntimeRequestId,
  type ScheduledTask,
  SERVER_EXIT_CODE_IDLE_SHUTDOWN,
  ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Runtime from "effect/Runtime";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "./config.ts";
import * as DesktopIdleShutdown from "./desktopIdleShutdown.ts";

const cloudState: EnvironmentCloudLinkStateResult = {
  linked: false,
  linkRevoked: false,
  cloudUserId: null,
  relayUrl: null,
  relayIssuer: null,
  managedTunnelActive: false,
  publishAgentActivity: false,
  holdWebhooksWhileOffline: false,
};

const deviceState: DeviceServiceState = {
  hostStatus: "idle",
  hostStatuses: {},
  devices: [],
  sessions: [],
  onboardingCompleted: false,
  agentAccessEnabled: false,
  hubBasePath: "",
  revision: 0,
  hosts: [],
};

const scheduledTask = {
  enabled: true,
  nextRunAt: "2026-12-10T12:00:00.000Z",
} as ScheduledTask;

type BusyReason =
  | "none"
  | "socket"
  | "completed"
  | "stale-candidate"
  | "running"
  | "request"
  | "background"
  | "terminal"
  | "preview"
  | "device"
  | "scheduled"
  | "cloud"
  | "tailscale";

const id = ThreadId.make("idle-test");
const now = DateTime.makeUnsafe("2026-12-10T12:00:00Z");
const shell = (reason: BusyReason): OrchestrationV2ThreadShell => ({
  id,
  projectId: ProjectId.make("project"),
  lineage: { rootThreadId: id, relationshipToParent: null, parentThreadId: null },
  title: "Unarchived thread",
  createdBy: "user",
  creationSource: "web",
  providerInstanceId: ProviderInstanceId.make("codex"),
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
  interactionMode: "default",
  runtimeMode: "full-access",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  forkedFrom: null,
  activeRunId: null,
  latestRunId: null,
  status: reason === "running" ? "running" : "completed",
  activityRunStatus: reason === "running" ? "running" : null,
  pendingRuntimeRequest:
    reason === "request"
      ? { id: RuntimeRequestId.make("approval"), kind: "command", createdAt: now }
      : null,
  pendingBackgroundTasks: reason === "background" ? [{ taskId: "job", kind: "command" }] : [],
  latestVisibleMessage: null,
  latestUserMessageAt: null,
  hasActionableProposedPlan: false,
  itemCount: 0,
  visibleItemCount: 0,
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  deletedAt: null,
  settledOverride: null,
  settledAt: null,
});

const layerConfig = (
  tailscale = false,
  overrides?: Partial<ServerConfig.ServerConfig["Service"]>,
) =>
  Layer.effect(
    ServerConfig.ServerConfig,
    Effect.map(ServerConfig.ServerConfig, (config) =>
      ServerConfig.make({
        ...config,
        mode: "desktop",
        desktopBootstrapToken: "desktop-token",
        desktopIdleShutdownMs: 30_000,
        tailscaleServeEnabled: tailscale,
        ...overrides,
      }),
    ),
  ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-idle-shutdown-" })));

const layerIdleShutdown = (
  reason: BusyReason,
  terminalBusy?: Ref.Ref<boolean>,
  configOverrides?: Partial<ServerConfig.ServerConfig["Service"]>,
) =>
  Layer.effect(
    DesktopIdleShutdown.DesktopIdleShutdown,
    Effect.map(ServerConfig.ServerConfig, (config) =>
      DesktopIdleShutdown.make(config, {
        connectedSocketCount: Effect.succeed(reason === "socket" ? 1 : 0),
        listActiveShellIndex: () =>
          Effect.succeed([
            {
              ...shell(reason),
              mayBeLive: ["stale-candidate", "running", "request", "background"].includes(reason),
              hasRemoteTasks: false,
            },
          ]),
        getThreadShell: () =>
          reason === "completed"
            ? Effect.die("Hydrated inactive history")
            : Effect.succeed(shell(reason)),
        terminalCount:
          terminalBusy === undefined
            ? Effect.succeed(reason === "terminal" ? 1 : 0)
            : Ref.get(terminalBusy).pipe(Effect.map((busy) => (busy ? 1 : 0))),
        hasOpenPreviews: Effect.succeed(reason === "preview"),
        deviceState: Effect.succeed({
          ...deviceState,
          sessions: reason === "device" ? [{} as never] : [],
        }),
        listTasks: () => Effect.succeed({ tasks: reason === "scheduled" ? [scheduledTask] : [] }),
        linkState: () =>
          Effect.succeed({
            ...cloudState,
            linked: reason === "cloud",
            managedTunnelActive: reason === "cloud",
          }),
      }),
    ),
  ).pipe(
    Layer.provide(layerConfig(reason === "tailscale", configOverrides)),
    Layer.provide(NodeServices.layer),
  );

describe("DesktopIdleShutdown", () => {
  it.live("releases the server scope and exits the real desktop CLI with code 79", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-idle-cli-" });
      const port = yield* (yield* NetService.NetService).reserveLoopbackPort();
      const node = yield* HostProcess.ExecutablePath;
      const { SystemRoot, ComSpec } = yield* HostProcess.Environment;
      const bootstrap = {
        mode: "desktop",
        port,
        host: "127.0.0.1",
        t3Home: home,
        noBrowser: true,
        shellEnvironmentPrepared: true,
        desktopBootstrapToken: "idle-test",
        desktopIdleShutdownMs: 1,
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
      };
      const child = yield* spawner.spawn(
        ChildProcess.make(node, [path.join(import.meta.dirname, "bin.ts"), "--bootstrap-fd", "0"], {
          cwd: home,
          extendEnv: false,
          env: {
            SystemRoot,
            ComSpec,
            PATH: path.dirname(node),
            HOME: home,
            USERPROFILE: home,
            T3CODE_HOME: home,
            T3CODE_USER_DATA_DIR: path.join(home, "profile"),
            TMPDIR: home,
            TEMP: home,
            TMP: home,
            DO_NOT_TRACK: "1",
            T3CODE_TELEMETRY_ENABLED: "false",
            NODE_DISABLE_COMPILE_CACHE: "1",
          },
          stdin: Stream.encodeText(Stream.make(`${JSON.stringify(bootstrap)}\n`)),
          stdout: "ignore",
          stderr: "pipe",
        }),
      );
      const stderr = yield* child.stderr.pipe(Stream.decodeText(), Stream.mkString);
      assert.equal(Number(yield* child.exitCode), SERVER_EXIT_CODE_IDLE_SHUTDOWN, stderr);
      assert.isTrue(yield* fs.exists(path.join(home, "userdata", "statev2.sqlite")));
      assert.isFalse(yield* fs.exists(path.join(home, "userdata", "server-runtime.json")));
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeServices.layer, NetService.layer))),
  );

  it.effect("preserves the exit codes of a user interrupt and a failed finalizer", () =>
    Effect.gen(function* () {
      const run = (awaitIdle: Effect.Effect<void>) =>
        DesktopIdleShutdown.run.pipe(
          Effect.provideService(DesktopIdleShutdown.DesktopIdleShutdown, { awaitIdle }),
        );
      const interrupted = yield* Effect.exit(run(Effect.interrupt));
      Runtime.defaultTeardown(interrupted, (code) => assert.equal(code, 130));
      const failed = yield* Effect.exit(
        run(Effect.void).pipe(Effect.ensuring(Effect.die("failed to release server"))),
      );
      Runtime.defaultTeardown(failed, (code) => assert.equal(code, 1));
    }),
  );

  it.effect("exits after full idle timeout and resets the idle window when busy work arrives", () =>
    Effect.gen(function* () {
      const terminalBusy = yield* Ref.make(false);
      yield* Effect.gen(function* () {
        const timer = yield* Effect.forkChild(DesktopIdleShutdown.run);

        yield* TestClock.adjust("20 seconds");
        yield* Ref.set(terminalBusy, true);
        yield* TestClock.adjust("20 seconds");
        yield* Ref.set(terminalBusy, false);
        yield* TestClock.adjust("25 seconds");
        assert.isUndefined(timer.pollUnsafe());
        yield* TestClock.adjust("10 seconds");
        assert.isDefined(timer.pollUnsafe());
        Runtime.defaultTeardown(yield* Fiber.await(timer), (code) =>
          assert.equal(code, SERVER_EXIT_CODE_IDLE_SHUTDOWN),
        );
      }).pipe(Effect.provide(layerIdleShutdown("none", terminalBusy)));
    }),
  );

  it.effect.each(["completed", "stale-candidate"] as const)(
    "allows idle shutdown with an unarchived %s thread",
    (reason) =>
      Effect.gen(function* () {
        const timer = yield* Effect.forkChild(DesktopIdleShutdown.run);
        yield* TestClock.adjust("29 seconds");
        assert.isUndefined(timer.pollUnsafe());
        yield* TestClock.adjust("1 second");
        assert.isDefined(timer.pollUnsafe());
        Runtime.defaultTeardown(yield* Fiber.await(timer), (code) =>
          assert.equal(code, SERVER_EXIT_CODE_IDLE_SHUTDOWN),
        );
      }).pipe(Effect.provide(layerIdleShutdown(reason))),
  );

  it.effect.each(["running", "request", "background"] as const)(
    "keeps a disconnected backend alive for a %s thread",
    (reason) =>
      Effect.gen(function* () {
        const timer = yield* Effect.forkChild(DesktopIdleShutdown.run);
        yield* TestClock.adjust("2 minutes");
        assert.isUndefined(timer.pollUnsafe());
      }).pipe(Effect.provide(layerIdleShutdown(reason))),
  );

  it.effect(
    "stays disabled outside token-backed desktop mode or while active sessions/tasks exist",
    () =>
      Effect.gen(function* () {
        for (const layer of [
          layerIdleShutdown("none", undefined, { mode: "web" }),
          layerIdleShutdown("none", undefined, { desktopIdleShutdownMs: 0 }),
          layerIdleShutdown("none", undefined, { desktopBootstrapToken: undefined }),
          layerIdleShutdown("socket"),
          layerIdleShutdown("terminal"),
          layerIdleShutdown("preview"),
          layerIdleShutdown("device"),
          layerIdleShutdown("scheduled"),
          layerIdleShutdown("cloud"),
          layerIdleShutdown("tailscale"),
        ]) {
          yield* Effect.gen(function* () {
            const timer = yield* Effect.forkChild(DesktopIdleShutdown.run);
            yield* TestClock.adjust("2 minutes");
            assert.isUndefined(timer.pollUnsafe());
            yield* Fiber.interrupt(timer);
          }).pipe(Effect.provide(layer));
        }
      }),
  );
});
