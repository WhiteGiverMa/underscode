import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopObservability from "../app/DesktopObservability.ts";
import * as DesktopBackendConfiguration from "../backend/DesktopBackendConfiguration.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopServerExposure from "../backend/DesktopServerExposure.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopWslEnvironment from "./DesktopWslEnvironment.ts";

export const WSL_INSTANCE_ID_PREFIX = "wsl:";
const WSL_DEFAULT_DISTRO_ID = `${WSL_INSTANCE_ID_PREFIX}default`;
const MAX_TCP_PORT = 65_535;

export class DesktopWslBackendNotReadyError extends Schema.TaggedError<DesktopWslBackendNotReadyError>()(
  "DesktopWslBackendNotReadyError",
  {},
) {
  override get message() {
    return "The requested WSL backend is not ready.";
  }
}

export class DesktopWslBackend extends Context.Service<
  DesktopWslBackend,
  {
    readonly reconcile: Effect.Effect<void>;
    readonly ensureRunning: (
      distro: string | null,
    ) => Effect.Effect<void, DesktopWslBackendNotReadyError>;
    readonly lastPreflightError: Effect.Effect<Option.Option<string>>;
  }
>()("@t3tools/desktop/wsl/DesktopWslBackend") {}

const { logInfo: logWslBackendInfo, logWarning: logWslBackendWarning } =
  DesktopObservability.makeComponentLogger("desktop-wsl-backend");

const resolveTargetInstanceId = (distro: string | null): DesktopBackendPool.BackendInstanceId =>
  DesktopBackendPool.BackendInstanceId(
    distro === null ? WSL_DEFAULT_DISTRO_ID : `${WSL_INSTANCE_ID_PREFIX}${distro}`,
  );

const isWslInstanceId = (id: DesktopBackendPool.BackendInstanceId): boolean =>
  id.startsWith(WSL_INSTANCE_ID_PREFIX);

export const buildWslBackendLabel = (
  distro: string | null,
  labelOverride: Option.Option<string> = Option.none(),
): string =>
  Option.getOrElse(labelOverride, () =>
    distro === null ? "WSL (default distro)" : `WSL (${distro})`,
  );

const WslBackendEnvConfig = Config.all({
  wslPortRaw: Config.String("T3CODE_WSL_PORT").pipe(Config.option),
  wslEnvironmentLabel: DesktopConfig.trimmedString("T3CODE_WSL_ENVIRONMENT_LABEL"),
});

const readWslBackendEnv = Effect.gen(function* () {
  const config = yield* WslBackendEnvConfig.pipe(
    Effect.orElseSucceed(() => ({
      wslPortRaw: Option.none<string>(),
      wslEnvironmentLabel: Option.none<string>(),
    })),
  );
  const hostEnv = yield* HostProcess.Environment;
  if (hostEnv === process.env) {
    return config;
  }
  const wslPortRaw =
    "T3CODE_WSL_PORT" in hostEnv
      ? Option.fromNullishOr(hostEnv.T3CODE_WSL_PORT)
      : config.wslPortRaw;
  const trimmedLabel = hostEnv.T3CODE_WSL_ENVIRONMENT_LABEL?.trim();
  const wslEnvironmentLabel =
    "T3CODE_WSL_ENVIRONMENT_LABEL" in hostEnv
      ? trimmedLabel && trimmedLabel.length > 0
        ? Option.some(trimmedLabel)
        : Option.none<string>()
      : config.wslEnvironmentLabel;
  return { wslPortRaw, wslEnvironmentLabel };
});

// WSL auto-forwards loopback ports, so only IPv4 loopback availability matters.
const scanForWslPort = Effect.fn("desktop.wslBackend.scanForWslPort")(function* (
  startPort: number,
  reservedPort?: number,
): Effect.fn.Return<number, NetService.NetError, NetService.NetService> {
  const net = yield* NetService.NetService;
  for (let port = startPort; port <= MAX_TCP_PORT; port += 1) {
    if (port === reservedPort) {
      continue;
    }
    if (yield* net.canListenOnHost(port, "127.0.0.1")) {
      return port;
    }
  }
  return yield* new NetService.NetError({
    message: `No loopback port available for WSL backend between ${startPort} and ${MAX_TCP_PORT}.`,
  });
});

const allocateWslPort = Effect.fn("desktop.wslBackend.allocateWslPort")(function* (input: {
  readonly primaryPort: number;
  readonly wslPortRaw: Option.Option<string>;
}): Effect.fn.Return<number, NetService.NetError, NetService.NetService> {
  const parsedPreferredPort = DesktopConfig.parseOptionalTcpPort(
    Option.getOrUndefined(input.wslPortRaw),
  );
  if (Option.isSome(parsedPreferredPort.invalidRaw)) {
    yield* logWslBackendWarning(
      "ignoring invalid T3CODE_WSL_PORT; falling back to primary port + 1",
      {
        value: parsedPreferredPort.invalidRaw.value,
        fallbackStartPort: input.primaryPort + 1,
      },
    );
  }
  const startPort = Option.getOrElse(parsedPreferredPort.port, () => input.primaryPort + 1);
  const allocatedPort = yield* scanForWslPort(startPort, input.primaryPort);
  if (Option.isSome(parsedPreferredPort.port) && allocatedPort !== parsedPreferredPort.port.value) {
    yield* logWslBackendWarning(
      "configured T3CODE_WSL_PORT is unavailable; falling back to next available port",
      {
        preferredPort: parsedPreferredPort.port.value,
        port: allocatedPort,
      },
    );
  }
  return allocatedPort;
});

export const layer = Layer.effect(
  DesktopWslBackend,
  Effect.gen(function* () {
    const pool = yield* DesktopBackendPool.DesktopBackendPool;
    const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
    const serverExposure = yield* DesktopServerExposure.DesktopServerExposure;
    const wslEnvironment = yield* DesktopWslEnvironment.DesktopWslEnvironment;
    const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
    const net = yield* NetService.NetService;
    // Serialize bootstrap and IPC reconciles so concurrent reads cannot register competing WSL instances.
    const reconcileMutex = yield* Semaphore.make(1);

    const preflightErrorRef = yield* Ref.make(Option.none<string>());
    const refusedInstanceRef = yield* Ref.make(Option.none<DesktopBackendPool.BackendInstanceId>());
    const idleSuspendedRef = yield* Ref.make(Option.none<DesktopBackendPool.BackendInstanceId>());

    const findExistingWslInstance = pool.list.pipe(
      Effect.map((instances) => instances.find((instance) => isWslInstanceId(instance.id))),
      Effect.map(Option.fromNullishOr),
    );

    const stopExisting = (id: DesktopBackendPool.BackendInstanceId) =>
      pool.unregister(id).pipe(
        Effect.catchTags({
          DesktopBackendPoolCannotUnregisterPrimaryError: (cause) =>
            logWslBackendWarning("refusing to unregister primary as wsl instance", {
              id,
              error: cause.message,
            }),
        }),
      );

    const startNew = Effect.fn("desktop.wslBackend.startNew")(function* (input: {
      readonly distro: string | null;
    }) {
      yield* Ref.set(idleSuspendedRef, Option.none());
      const targetId = resolveTargetInstanceId(input.distro);
      const initialWslBackendEnv = yield* readWslBackendEnv;
      // A suspended instance stays registered, but the port is free for others to take.
      const configResolve = Effect.gen(function* () {
        const primaryConfig = yield* serverExposure.backendConfig;
        const wslBackendEnv = yield* readWslBackendEnv;
        const port = yield* allocateWslPort({
          primaryPort: primaryConfig.port,
          wslPortRaw: wslBackendEnv.wslPortRaw,
        }).pipe(Effect.provideService(NetService.NetService, net));
        yield* logWslBackendInfo("starting WSL backend", {
          id: targetId,
          port,
          distro: input.distro,
        });
        return yield* configuration.resolveWsl({ port, distro: input.distro });
      });

      const recordRefusal = (reason: string) =>
        Ref.set(refusedInstanceRef, Option.some(targetId)).pipe(
          Effect.andThen(Ref.set(preflightErrorRef, Option.some(reason))),
        );
      const instance = yield* pool
        .register({
          id: targetId,
          label: Effect.succeed(
            buildWslBackendLabel(input.distro, initialWslBackendEnv.wslEnvironmentLabel),
          ),
          configResolve,
          onPreflightFailed: (failure) =>
            Ref.set(preflightErrorRef, Option.some(failure.reason)).pipe(Effect.as(false)),
          onStartupFailure: (failure) =>
            failure.kind === "incompatible-database" ? recordRefusal(failure.reason) : Effect.void,
          onStateDirOwned: () =>
            recordRefusal(
              "Another T3 Code server is using this distro's T3 home, or an older background service is set up for it. Stop that server or pair with it, or try `t3 update` in the distro. If the older launcher cannot update, run `t3 service uninstall` and optionally reinstall with `t3 service install` from a current CLI in the distro. Use `npx t3@latest` if `t3` is missing or outdated, and pass `--base-dir` with the service's T3 home to each command.",
            ),
          onReady: () =>
            Ref.set(refusedInstanceRef, Option.none()).pipe(
              Effect.andThen(Ref.set(preflightErrorRef, Option.none())),
            ),
          onIdleShutdown: () => Ref.set(idleSuspendedRef, Option.some(targetId)),
        })
        .pipe(
          Effect.asSome,
          Effect.catch((error) =>
            logWslBackendWarning("WSL backend already registered, skipping start", {
              id: targetId,
              error: error.message,
            }).pipe(Effect.as(Option.none<DesktopBackendPool.DesktopBackendInstance>())),
          ),
        );

      yield* Option.match(instance, {
        onNone: () => Effect.void,
        onSome: (registered) => registered.start,
      });
      return Option.getOrUndefined(instance);
    });

    const reconcileBody = Effect.gen(function* () {
      const settings = yield* appSettings.get;
      if (!settings.localEnvironmentEnabled) return;
      const available = yield* wslEnvironment.isAvailable;
      const existing = yield* findExistingWslInstance;
      const existingId = Option.map(existing, (instance) => instance.id);

      // In wsl-only mode WSL is already primary; do not start a second backend on the same distro.
      const shouldRun = settings.wslBackendEnabled && available && !settings.wslOnly;
      const targetId = shouldRun
        ? Option.some(resolveTargetInstanceId(settings.wslDistro))
        : Option.none<DesktopBackendPool.BackendInstanceId>();

      if (Option.isNone(targetId)) {
        yield* Ref.set(idleSuspendedRef, Option.none());
      }
      if (Option.isNone(targetId) && Option.isNone(existingId)) {
        return;
      }
      if (
        Option.isSome(targetId) &&
        Option.isSome(existing) &&
        targetId.value === existing.value.id
      ) {
        const existingInstance = existing.value;
        const snapshot = yield* existingInstance.snapshot;
        // The manager clears the PID before publishing the exit reason or scheduling a restart.
        const isIdle =
          !snapshot.desiredRunning &&
          !snapshot.ready &&
          Option.isNone(snapshot.activePid) &&
          !snapshot.restartScheduled;
        if (isIdle) {
          const suspended = yield* Ref.get(idleSuspendedRef);
          if (Option.isSome(suspended) && suspended.value === existingInstance.id) return;
          const refused = yield* Ref.get(refusedInstanceRef);
          if (Option.isSome(refused) && refused.value === existingInstance.id) return;
          yield* logWslBackendInfo("retrying idle WSL backend", { id: existingInstance.id });
          yield* Ref.set(preflightErrorRef, Option.none());
          yield* existingInstance.start;
        }
        return;
      }

      yield* Ref.set(preflightErrorRef, Option.none());
      yield* Ref.set(refusedInstanceRef, Option.none());
      yield* Ref.set(idleSuspendedRef, Option.none());

      if (Option.isSome(existingId)) {
        yield* logWslBackendInfo("tearing down WSL backend", { id: existingId.value });
        yield* stopExisting(existingId.value);
      }

      if (Option.isSome(targetId)) {
        // Pre-warm WSL so readiness cannot race its cold start.
        yield* wslEnvironment.preWarm(settings.wslDistro);
        yield* startNew({ distro: settings.wslDistro });
      }
    });

    const ensureRunning = Effect.fn("desktop.wslBackend.ensureRunning")(function* (
      distro: string | null,
    ) {
      const instance = yield* reconcileMutex.withPermits(1)(
        Effect.gen(function* () {
          const settings = yield* appSettings.get;
          if (
            !settings.localEnvironmentEnabled ||
            !settings.wslBackendEnabled ||
            settings.wslOnly ||
            settings.wslDistro !== distro ||
            !(yield* wslEnvironment.isAvailable)
          ) {
            return;
          }
          const existing = yield* findExistingWslInstance;
          const targetId = resolveTargetInstanceId(distro);
          yield* Ref.set(idleSuspendedRef, Option.none());
          yield* Ref.set(preflightErrorRef, Option.none());
          if (Option.isSome(existing) && existing.value.id === targetId) {
            const snapshot = yield* existing.value.snapshot;
            if (
              !snapshot.ready &&
              Option.isNone(snapshot.activePid) &&
              !snapshot.restartScheduled
            ) {
              yield* existing.value.start;
            }
            return existing.value;
          }
          if (Option.isSome(existing)) {
            yield* stopExisting(existing.value.id);
          }
          yield* wslEnvironment.preWarm(distro);
          return yield* startNew({ distro });
        }),
      );
      // Settings changes and other waiters must be able to reconcile while WSL is booting.
      if (instance === undefined || !(yield* instance.waitForReady(Duration.minutes(3)))) {
        return yield* new DesktopWslBackendNotReadyError();
      }
    });

    const reconcile = reconcileMutex
      .withPermits(1)(reconcileBody)
      .pipe(
        Effect.catchCause((cause) =>
          logWslBackendWarning("reconcile failed", { cause: Cause.pretty(cause) }),
        ),
        Effect.withSpan("desktop.wslBackend.reconcile"),
      );

    return DesktopWslBackend.of({
      reconcile,
      ensureRunning,
      lastPreflightError: Ref.get(preflightErrorRef),
    });
  }),
);
