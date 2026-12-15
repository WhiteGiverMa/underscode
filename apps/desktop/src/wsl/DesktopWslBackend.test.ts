import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as NetService from "@t3tools/shared/Net";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopBackendConfiguration from "../backend/DesktopBackendConfiguration.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import type {
  DesktopBackendSnapshot,
  DesktopBackendStartConfig,
} from "../backend/DesktopBackendManager.ts";
import * as DesktopServerExposure from "../backend/DesktopServerExposure.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopWslEnvironment from "./DesktopWslEnvironment.ts";
import * as DesktopWslBackend from "./DesktopWslBackend.ts";

function makeStubInstance(input: {
  readonly id: DesktopBackendPool.BackendInstanceId;
  readonly label: string;
  readonly snapshot: DesktopBackendSnapshot;
  readonly start?: Effect.Effect<void>;
}): DesktopBackendPool.DesktopBackendInstance {
  return {
    id: input.id,
    label: Effect.succeed(input.label),
    start: input.start ?? Effect.void,
    stop: () => Effect.void,
    currentConfig: Effect.succeed(Option.none<DesktopBackendStartConfig>()),
    snapshot: Effect.succeed(input.snapshot),
    waitForReady: (_timeout: Duration.Duration) => Effect.succeed(true),
  };
}

const idleSnapshot: DesktopBackendSnapshot = {
  desiredRunning: false,
  ready: false,
  activePid: Option.none(),
  restartAttempt: 5,
  restartScheduled: false,
};

const primarySnapshot: DesktopBackendSnapshot = {
  desiredRunning: true,
  ready: true,
  activePid: Option.some(123),
  restartAttempt: 0,
  restartScheduled: false,
};

const layerServerExposure = Layer.succeed(DesktopServerExposure.DesktopServerExposure, {
  getState: Effect.die("unexpected getState"),
  backendConfig: Effect.succeed({
    port: 3773,
    bindHost: "127.0.0.1",
    httpBaseUrl: new URL("http://127.0.0.1:3773"),
    tailscaleServeEnabled: false,
    tailscaleServePort: 443,
  }),
  configureFromSettings: () => Effect.die("unexpected configureFromSettings"),
  setMode: () => Effect.die("unexpected setMode"),
  setTailscaleServeEnabled: () => Effect.die("unexpected setTailscaleServeEnabled"),
  getAdvertisedEndpoints: Effect.succeed([]),
} satisfies DesktopServerExposure.DesktopServerExposure["Service"]);

const layerBackendConfiguration = Layer.succeed(
  DesktopBackendConfiguration.DesktopBackendConfiguration,
  {
    resolvePrimary: Effect.die("unexpected resolvePrimary"),
    resolvePrimaryLabel: Effect.succeed("Windows"),
    resolveWsl: ({ port }) =>
      Effect.succeed({
        executablePath: "wsl.exe",
        entryPath: "server",
        cwd: "/",
        args: [],
        env: {},
        extendEnv: false,
        captureOutput: true,
        preflightFailure: Option.none(),
        httpBaseUrl: new URL(`http://127.0.0.1:${port}`),
        bootstrapDelivery: "stdin" as const,
        bootstrap: {
          mode: "desktop" as const,
          port,
          host: "127.0.0.1",
          noBrowser: true,
          desktopBootstrapToken: "test",
          tailscaleServeEnabled: false,
          tailscaleServePort: 443,
        },
      }),
    currentBootstrapToken: Effect.die("unexpected currentBootstrapToken"),
  } satisfies DesktopBackendConfiguration.DesktopBackendConfiguration["Service"],
);

const layerNet = (occupied?: () => number | undefined) =>
  Layer.succeed(NetService.NetService, {
    canListenOnHost: (port) => Effect.sync(() => port !== occupied?.()),
    probeListenOnHost: () => Effect.succeed(true),
    isPortAvailableOnLoopback: () => Effect.succeed(true),
    hasListenerOnHost: () => Effect.succeed(false),
    reserveLoopbackPort: () => Effect.succeed(41773),
    findAvailablePort: (preferred) => Effect.succeed(preferred),
  } satisfies NetService.NetService["Service"]);

describe("DesktopWslBackend", () => {
  it.effect("lets settings stop a pending wake and reports it as retryable to the caller", () =>
    Effect.gen(function* () {
      const waiting = yield* Deferred.make<void>();
      const stopped = yield* Deferred.make<void>();
      const instance = {
        ...makeStubInstance({
          id: DesktopBackendPool.BackendInstanceId("wsl:Ubuntu"),
          label: "WSL",
          snapshot: idleSnapshot,
        }),
        waitForReady: () =>
          Deferred.succeed(waiting, undefined).pipe(
            Effect.andThen(Deferred.await(stopped)),
            Effect.as(false),
          ),
      };
      yield* Effect.gen(function* () {
        const backend = yield* DesktopWslBackend.DesktopWslBackend;
        const wake = yield* backend.ensureRunning("Ubuntu").pipe(Effect.flip, Effect.forkChild);
        yield* Deferred.await(waiting);
        yield* (yield* DesktopAppSettings.DesktopAppSettings).setWslBackendEnabled(false);
        yield* backend.reconcile;
        assert.equal((yield* Fiber.join(wake))._tag, "DesktopWslBackendNotReadyError");
      }).pipe(
        Effect.provide(
          DesktopWslBackend.layer.pipe(
            Layer.provideMerge(
              Layer.succeed(DesktopBackendPool.DesktopBackendPool, {
                list: Effect.succeed([instance]),
                get: (id) =>
                  Effect.succeed(id === instance.id ? Option.some(instance) : Option.none()),
                primary: Effect.succeed(
                  makeStubInstance({
                    id: DesktopBackendPool.PRIMARY_INSTANCE_ID,
                    label: "Windows",
                    snapshot: primarySnapshot,
                  }),
                ),
                register: () => Effect.die("The wake must reuse the registered WSL instance"),
                unregister: () => Deferred.succeed(stopped, undefined).pipe(Effect.asVoid),
              }),
            ),
            Layer.provideMerge(layerBackendConfiguration),
            Layer.provideMerge(layerServerExposure),
            Layer.provideMerge(layerNet()),
            Layer.provideMerge(
              DesktopAppSettings.layerTest({
                ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
                wslBackendEnabled: true,
                wslDistro: "Ubuntu",
                wslOnly: false,
              }),
            ),
            Layer.provideMerge(DesktopWslEnvironment.layerTest({ isAvailable: true })),
          ),
        ),
      );
    }),
  );

  it.effect("clears the stored preflight error when a registered WSL backend becomes ready", () => {
    let registeredSpec: DesktopBackendPool.BackendInstanceSpec | undefined;
    let registeredWsl: DesktopBackendPool.DesktopBackendInstance | undefined;
    const ports: number[] = [];
    let occupiedPort: number | undefined;
    const primary = makeStubInstance({
      id: DesktopBackendPool.PRIMARY_INSTANCE_ID,
      label: "Windows",
      snapshot: primarySnapshot,
    });
    const layerPool = Layer.succeed(DesktopBackendPool.DesktopBackendPool, {
      get: (id) =>
        Effect.succeed(
          id === DesktopBackendPool.PRIMARY_INSTANCE_ID
            ? Option.some(primary)
            : Option.none<DesktopBackendPool.DesktopBackendInstance>(),
        ),
      list: Effect.sync(() => (registeredWsl === undefined ? [primary] : [primary, registeredWsl])),
      primary: Effect.succeed(primary),
      register: (spec) =>
        Effect.sync(() => {
          registeredSpec = spec;
          registeredWsl = makeStubInstance({
            id: spec.id,
            label: "WSL",
            snapshot: idleSnapshot,
            start: spec.configResolve.pipe(
              Effect.orDie,
              Effect.map((config) => void ports.push(config.bootstrap.port)),
            ),
          });
          return registeredWsl;
        }),
      unregister: () =>
        Effect.sync(() => {
          registeredWsl = undefined;
        }),
    } satisfies DesktopBackendPool.DesktopBackendPool["Service"]);

    return Effect.gen(function* () {
      const backend = yield* DesktopWslBackend.DesktopWslBackend;

      yield* backend.reconcile;
      const spec = registeredSpec;
      assert.isDefined(spec);
      if (spec === undefined) {
        throw new Error("Expected WSL backend registration");
      }
      const recordFailure = spec.onPreflightFailed;
      const recordOwnershipFailure = spec.onStateDirOwned;
      const clearFailure = spec.onReady;
      assert.isDefined(recordFailure);
      assert.isDefined(recordOwnershipFailure);
      assert.isDefined(clearFailure);
      if (
        recordFailure === undefined ||
        recordOwnershipFailure === undefined ||
        clearFailure === undefined
      ) {
        throw new Error("Expected WSL backend callbacks");
      }

      assert.isFalse(yield* recordFailure({ reason: "Node.js not found", fatal: true }));
      assert.deepEqual(yield* backend.lastPreflightError, Option.some("Node.js not found"));

      yield* recordOwnershipFailure();
      const refusal = yield* backend.lastPreflightError;
      assert.include(Option.getOrThrow(refusal), "Another T3 Code server");
      yield* backend.reconcile;
      assert.lengthOf(ports, 1);
      assert.deepEqual(yield* backend.lastPreflightError, refusal);

      yield* clearFailure(new URL("http://127.0.0.1:41773"), 123);
      assert.deepEqual(yield* backend.lastPreflightError, Option.none());
      yield* recordOwnershipFailure();
      const settings = yield* DesktopAppSettings.DesktopAppSettings;
      yield* settings.setWslDistro("Debian");
      yield* backend.reconcile;
      assert.lengthOf(ports, 2);
      assert.deepEqual(yield* backend.lastPreflightError, Option.none());
      const nextSpec = registeredSpec;
      if (!nextSpec?.onStartupFailure) throw new Error("Expected startup failure callback");
      yield* nextSpec.onStartupFailure({
        kind: "incompatible-database",
        reason: "Incompatible database",
        output: "",
      });
      yield* backend.reconcile;
      assert.lengthOf(ports, 2);
      assert.deepEqual(yield* backend.lastPreflightError, Option.some("Incompatible database"));
      yield* settings.setWslBackendEnabled(false);
      yield* backend.reconcile;
      yield* settings.setWslBackendEnabled(true);
      yield* backend.reconcile;
      assert.lengthOf(ports, 3);
      assert.deepEqual(yield* backend.lastPreflightError, Option.none());

      assert.isDefined(registeredSpec!.onIdleShutdown);
      yield* registeredSpec!.onIdleShutdown!();
      occupiedPort = ports.at(-1);
      yield* backend.reconcile;
      assert.lengthOf(ports, 3);
      yield* backend.ensureRunning("Debian");
      assert.deepEqual(ports.slice(-2), [3774, 3775]);

      yield* registeredSpec!.onIdleShutdown!();
      yield* backend.reconcile;
      assert.lengthOf(ports, 4);
      yield* settings.setWslDistro("Ubuntu");
      yield* backend.reconcile;
      assert.lengthOf(ports, 5);
    }).pipe(
      Effect.provide(
        DesktopWslBackend.layer.pipe(
          Layer.provideMerge(layerPool),
          Layer.provideMerge(layerBackendConfiguration),
          Layer.provideMerge(layerServerExposure),
          Layer.provideMerge(layerNet(() => occupiedPort)),
          Layer.provideMerge(
            DesktopAppSettings.layerTest({
              ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
              wslBackendEnabled: true,
              wslDistro: "Ubuntu",
              wslOnly: false,
            }),
          ),
          Layer.provideMerge(DesktopWslEnvironment.layerTest({ isAvailable: true })),
          Layer.provideMerge(DesktopConfig.layerTest({})),
        ),
      ),
    );
  });

  const runPortAndLabelScenario = (input: {
    readonly env?: Record<string, string | undefined>;
    readonly primaryPort?: number;
    readonly canListenOnLoopback?: (port: number) => boolean;
  }) =>
    Effect.gen(function* () {
      const resolvedWslInputs: Array<{ readonly port: number; readonly distro: string | null }> =
        [];
      let registeredLabel: string | undefined;
      const primary = makeStubInstance({
        id: DesktopBackendPool.PRIMARY_INSTANCE_ID,
        label: "Windows",
        snapshot: primarySnapshot,
      });
      const primaryPort = input.primaryPort ?? 3773;

      yield* Effect.gen(function* () {
        yield* (yield* DesktopWslBackend.DesktopWslBackend).reconcile;
      }).pipe(
        Effect.provide(
          DesktopWslBackend.layer.pipe(
            Layer.provideMerge(
              Layer.succeed(DesktopBackendPool.DesktopBackendPool, {
                get: (id) =>
                  Effect.succeed(
                    id === DesktopBackendPool.PRIMARY_INSTANCE_ID
                      ? Option.some(primary)
                      : Option.none(),
                  ),
                list: Effect.succeed([primary]),
                primary: Effect.succeed(primary),
                register: (spec) =>
                  Effect.gen(function* () {
                    registeredLabel = yield* spec.label;
                    yield* Effect.exit(spec.configResolve);
                    return makeStubInstance({
                      id: spec.id,
                      label: registeredLabel,
                      snapshot: idleSnapshot,
                    });
                  }),
                unregister: () => Effect.void,
              } satisfies DesktopBackendPool.DesktopBackendPool["Service"]),
            ),
            Layer.provideMerge(
              Layer.succeed(DesktopBackendConfiguration.DesktopBackendConfiguration, {
                resolvePrimary: Effect.die("unused"),
                resolvePrimaryLabel: Effect.succeed("Windows"),
                resolveWsl: (w) => {
                  resolvedWslInputs.push(w);
                  return Effect.die("unused");
                },
                currentBootstrapToken: Effect.die("unused"),
              } satisfies DesktopBackendConfiguration.DesktopBackendConfiguration["Service"]),
            ),
            Layer.provideMerge(
              Layer.succeed(DesktopServerExposure.DesktopServerExposure, {
                getState: Effect.die("unused"),
                backendConfig: Effect.succeed({
                  port: primaryPort,
                  bindHost: "127.0.0.1",
                  httpBaseUrl: new URL(`http://127.0.0.1:${primaryPort}`),
                  tailscaleServeEnabled: false,
                  tailscaleServePort: 443,
                }),
                configureFromSettings: () => Effect.die("unused"),
                setMode: () => Effect.die("unused"),
                setTailscaleServeEnabled: () => Effect.die("unused"),
                getAdvertisedEndpoints: Effect.succeed([]),
              } satisfies DesktopServerExposure.DesktopServerExposure["Service"]),
            ),
            Layer.provideMerge(
              Layer.succeed(NetService.NetService, {
                canListenOnHost: (port) =>
                  Effect.sync(() =>
                    input.canListenOnLoopback ? input.canListenOnLoopback(port) : true,
                  ),
                probeListenOnHost: () => Effect.succeed(true),
                isPortAvailableOnLoopback: () => Effect.succeed(true),
                hasListenerOnHost: () => Effect.succeed(false),
                reserveLoopbackPort: () => Effect.succeed(41773),
                findAvailablePort: (p) => Effect.succeed(p),
              } satisfies NetService.NetService["Service"]),
            ),
            Layer.provideMerge(
              DesktopAppSettings.layerTest({
                ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
                wslBackendEnabled: true,
                wslDistro: "Ubuntu",
                wslOnly: false,
              }),
            ),
            Layer.provideMerge(DesktopWslEnvironment.layerTest({ isAvailable: true })),
            Layer.provideMerge(DesktopConfig.layerTest(input.env ?? {})),
          ),
        ),
      );
      return { resolvedWslInputs, registeredLabel };
    });

  it.effect(
    "resolves T3CODE_WSL_PORT / label overrides, advances past occupied or primary ports, and falls back on invalid values",
    () =>
      Effect.gen(function* () {
        const configured = yield* runPortAndLabelScenario({
          primaryPort: 3884,
          env: { T3CODE_WSL_PORT: "3885", T3CODE_WSL_ENVIRONMENT_LABEL: "Ayame WSL (underscode)" },
        });
        assert.deepEqual(configured.resolvedWslInputs, [{ port: 3885, distro: "Ubuntu" }]);
        assert.equal(configured.registeredLabel, "Ayame WSL (underscode)");

        const collision = yield* runPortAndLabelScenario({
          primaryPort: 3885,
          env: { T3CODE_WSL_PORT: "3885" },
          canListenOnLoopback: (port) => port !== 3886,
        });
        assert.deepEqual(collision.resolvedWslInputs, [{ port: 3887, distro: "Ubuntu" }]);

        const invalid = yield* runPortAndLabelScenario({
          primaryPort: 3773,
          env: { T3CODE_WSL_PORT: "invalid" },
        });
        assert.deepEqual(invalid.resolvedWslInputs, [{ port: 3774, distro: "Ubuntu" }]);
        assert.equal(invalid.registeredLabel, "WSL (Ubuntu)");
      }),
  );
});
