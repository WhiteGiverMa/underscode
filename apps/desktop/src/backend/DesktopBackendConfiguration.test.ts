import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { currentDesktopBootstrapToken } from "@t3tools/shared/desktopBootstrapToken";
import {
  DESKTOP_READINESS_CHALLENGE_PARAM,
  DESKTOP_READINESS_PROOF_PATH,
  desktopReadinessProof,
} from "@t3tools/shared/desktopReadinessProof";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as Sink from "effect/Sink";
import { ChildProcessSpawner } from "effect/process";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopManagedPolicy from "../app/DesktopManagedPolicy.ts";
import * as DesktopBackendConfiguration from "./DesktopBackendConfiguration.ts";
import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopServerExposure from "./DesktopServerExposure.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopWslEnvironment from "../wsl/DesktopWslEnvironment.ts";
import * as DesktopWslServerTree from "../wsl/DesktopWslServerTree.ts";

const layerShellEnvironment = (prepared = true) =>
  Layer.succeed(DesktopShellEnvironment.DesktopShellEnvironment, {
    installIntoProcess: Effect.succeed(prepared),
    awaitDiscovery: Effect.succeed(prepared),
    awaitUserShellDiscovery: Effect.succeed(prepared),
    discoveryFinished: Effect.succeed(true),
    updates: Stream.empty,
  });

const layerBackendConfiguration = (prepared = true) =>
  DesktopBackendConfiguration.layer.pipe(
    Layer.provide(layerShellEnvironment(prepared)),
    Layer.provide(DesktopState.layer),
  );

const layerServerExposure = Layer.succeed(DesktopServerExposure.DesktopServerExposure, {
  getState: Effect.die("unexpected getState"),
  backendConfig: Effect.succeed({
    port: 4888,
    bindHost: "0.0.0.0",
    httpBaseUrl: new URL("http://127.0.0.1:4888"),
    tailscaleServeEnabled: true,
    tailscaleServePort: 8443,
  }),
  configureFromSettings: () => Effect.die("unexpected configureFromSettings"),
  setMode: () => Effect.die("unexpected setMode"),
  setTailscaleServeEnabled: () => Effect.die("unexpected setTailscaleServeEnabled"),
  getAdvertisedEndpoints: Effect.succeed([]),
} satisfies DesktopServerExposure.DesktopServerExposure["Service"]);

function layerEnvironment(
  baseDir: string,
  options?: {
    readonly appPath?: string;
    readonly underscode?: boolean | undefined;
    readonly dirname?: string;
    readonly isPackaged?: boolean;
    readonly devServerUrl?: string;
    readonly platform?: NodeJS.Platform;
    readonly resourcesPath?: string;
    readonly appVersion?: string;
    readonly processArch?: NodeJS.Architecture;
    readonly otlpTracesUrl?: string;
    readonly otlpMetricsUrl?: string;
    readonly otlpLogsUrl?: string;
    readonly wslHomeOverride?: string | undefined;
    readonly wslIdleShutdownMs?: string;
    readonly wslEnvironmentLabelOverride?: string | undefined;
    readonly desktopBackendPort?: string | undefined;
    readonly wslBackendPort?: string | undefined;
  },
) {
  return DesktopEnvironment.layer({
    underscode: options?.underscode ? { baseDir, userDataDir: baseDir + "-profile" } : undefined,
    dirname: options?.dirname ?? "/repo/apps/desktop/src",
    homeDirectory: baseDir,
    platform: options?.platform ?? "darwin",
    processArch: options?.processArch ?? "x64",
    appVersion: options?.appVersion ?? "1.2.3",
    appPath: options?.appPath ?? "/repo",
    isPackaged: options?.isPackaged ?? true,
    resourcesPath: options?.resourcesPath ?? "/missing/resources",
    runningUnderArm64Translation: false,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        DesktopConfig.layerTest({
          T3CODE_HOME: baseDir,
          T3CODE_PORT: "9999",
          T3CODE_MODE: "desktop",
          T3CODE_DESKTOP_LAN_HOST: "192.168.1.50",
          VITE_DEV_SERVER_URL: options?.devServerUrl,
          T3CODE_OTLP_TRACES_URL: options?.otlpTracesUrl,
          T3CODE_OTLP_METRICS_URL: options?.otlpMetricsUrl,
          T3CODE_OTLP_LOGS_URL: options?.otlpLogsUrl,
          T3CODE_WSL_HOME: options?.wslHomeOverride,
          T3CODE_WSL_IDLE_SHUTDOWN_MS: options?.wslIdleShutdownMs,
          T3CODE_WSL_ENVIRONMENT_LABEL: options?.wslEnvironmentLabelOverride,
          T3CODE_DESKTOP_PORT: options?.desktopBackendPort,
          T3CODE_WSL_PORT: options?.wslBackendPort,
        }),
      ),
    ),
  );
}

const withHarness = <A, E, R>(
  effect: Effect.Effect<
    A,
    E,
    | R
    | DesktopEnvironment.DesktopEnvironment
    | FileSystem.FileSystem
    | DesktopBackendConfiguration.DesktopBackendConfiguration
  >,
  prepared = true,
  settings?: Partial<DesktopAppSettings.DesktopSettings>,
  environmentOptions?: Parameters<typeof layerEnvironment>[1],
  wslStub?: DesktopWslEnvironment.DesktopWslEnvironmentTestStub,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t3-desktop-backend-config-test-",
    });

    return yield* effect.pipe(
      Effect.provide(
        layerBackendConfiguration(prepared).pipe(
          Layer.provideMerge(layerServerExposure),
          Layer.provideMerge(
            DesktopAppSettings.layerTest({
              ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
              ...settings,
            }),
          ),
          Layer.provideMerge(DesktopWslEnvironment.layerTest(wslStub)),
          Layer.provideMerge(DesktopWslServerTree.layerTest()),
          Layer.provideMerge(layerEnvironment(baseDir, environmentOptions)),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

interface PackagedWslHarnessContext {
  readonly baseDir: string;
  readonly archivePath: string;
  readonly hashPath: string;
  readonly archiveHash: string;
  readonly mountedAppRoot: string;
  readonly mountedEntryPath: string;
}

const withPackagedWslHarness = <A, E, R>(
  input: {
    readonly underscode?: boolean;
    readonly archiveHash: string;
    readonly wsl: (
      context: PackagedWslHarnessContext,
    ) => DesktopWslEnvironment.DesktopWslEnvironmentTestStub;
    readonly forbidFallback?: string;
    readonly cleanupLegacy?: Effect.Effect<void>;
    readonly forbidCleanup?: string;
    readonly wslHomeOverride?: string | undefined;
  },
  effect: (
    context: PackagedWslHarnessContext,
  ) => Effect.Effect<
    A,
    E,
    R | FileSystem.FileSystem | Path.Path | DesktopBackendConfiguration.DesktopBackendConfiguration
  >,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t3-desktop-backend-config-test-",
    });
    const archivePath = path.join(baseDir, "wsl-runtime.tar.gz");
    const hashPath = `${archivePath}.sha256`;
    const mountedAppRoot = "/mnt/c/app.asar.unpacked";
    const mountedEntryPath = path.join(baseDir, "app.asar.unpacked/apps/server/dist/bin.mjs");
    yield* fileSystem.makeDirectory(path.dirname(mountedEntryPath), { recursive: true });
    yield* fileSystem.writeFileString(mountedEntryPath, "");
    yield* fileSystem.writeFileString(archivePath, "archive");
    yield* fileSystem.writeFileString(hashPath, `${input.archiveHash}\n`);

    const context = {
      baseDir,
      archivePath,
      hashPath,
      archiveHash: input.archiveHash,
      mountedAppRoot,
      mountedEntryPath,
    } satisfies PackagedWslHarnessContext;
    const layerServerTree = input.forbidFallback
      ? Layer.succeed(
          DesktopWslServerTree.DesktopWslServerTree,
          DesktopWslServerTree.DesktopWslServerTree.of({
            ensure: Effect.die(input.forbidFallback),
            cleanupLegacy: input.forbidCleanup
              ? Effect.die(input.forbidCleanup)
              : (input.cleanupLegacy ?? Effect.void),
          }),
        )
      : DesktopWslServerTree.layerTest({
          result: { ok: true, root: path.join(baseDir, "app.asar.unpacked") },
          cleanupLegacy: input.cleanupLegacy ?? Effect.void,
        });

    return yield* effect(context).pipe(
      Effect.provide(
        layerBackendConfiguration().pipe(
          Layer.provideMerge(layerServerExposure),
          Layer.provideMerge(DesktopAppSettings.layerTest()),
          Layer.provideMerge(layerServerTree),
          Layer.provideMerge(
            DesktopWslEnvironment.layerTest({
              isAvailable: true,
              distros: [{ name: "Ubuntu", isDefault: true, version: 2 }],
              windowsToWslPath: () => Option.some(mountedAppRoot),
              getDistroIp: () => Option.some("172.27.0.99"),
              ...input.wsl(context),
            }),
          ),
          Layer.provideMerge(
            layerEnvironment(baseDir, {
              appPath: baseDir,
              underscode: input.underscode,
              platform: "win32",
              resourcesPath: baseDir,
              wslHomeOverride: input.wslHomeOverride,
            }),
          ),
        ),
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

describe("DesktopBackendConfiguration", () => {
  it.effect(
    "keeps Windows usable but refuses unsafe underscode WSL homes before staging or mounted fallback",
    () =>
      Effect.gen(function* () {
        for (const wslHomeOverride of [
          undefined,
          "  ",
          "relative",
          "/home/test/.t3",
          "/home/test/.underscode/../.t3",
          "/home/test/../test/.underscode",
          " /home/test/.underscode ",
          "/home/other/.underscode",
          "/home/test/.underscode",
        ]) {
          yield* withPackagedWslHarness(
            {
              archiveHash: "c".repeat(64),
              underscode: true,
              wslHomeOverride,
              forbidFallback: "rejected home must not use the mounted server",
              wsl: () => ({
                getUserHome: () => Option.none(),
                validateUnderscodeHome: (_distro, home) => {
                  assert.include(["/home/test/.underscode", "/home/other/.underscode"], home);
                  assert.equal(home, wslHomeOverride);
                  return false;
                },
                probeRuntime: () => {
                  throw new Error("rejected home must not reach the runtime probe");
                },
              }),
            },
            ({ baseDir }) =>
              Effect.gen(function* () {
                const configuration =
                  yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
                const primary = yield* configuration.resolvePrimary;
                assert.equal(primary.bootstrap.t3Home, baseDir);
                assert.equal(primary.env.T3CODE_HOME, baseDir);
                const config = yield* configuration.resolveWsl({ port: 5000, distro: null });
                assert.isTrue(Option.getOrThrow(config.preflightFailure).fatal);
                assert.isUndefined(config.bootstrap.t3Home);
                assert.isUndefined(config.wslT3Home);
                assert.notInclude(config.args, "--bootstrap-fd");
              }),
          );
        }
      }),
  );

  it.effect(
    "auto-resolves /home/<user>/.underscode for bare-launch underscode WSL without T3CODE_WSL_HOME",
    () =>
      Effect.gen(function* () {
        const archiveHash = "d".repeat(64);
        const runtimeId = `sha256-${archiveHash}`;
        let validatedHome: string | null = null;
        let preparedHome: string | null = null;
        yield* withPackagedWslHarness(
          {
            archiveHash,
            underscode: true,
            wslHomeOverride: undefined,
            forbidFallback: "bare-launch underscode must not fall back to mounted tree",
            wsl: () => ({
              getUserHome: () => Option.some("/home/friend"),
              validateUnderscodeHome: (_distro, home) => {
                validatedHome = home;
                return home === "/home/friend/.underscode";
              },
              probeRuntime: () => ({
                ok: true,
                resolvedPath: "/usr/local/bin:/usr/bin",
                t3Home: "/home/friend/.t3",
              }),
              prepareRuntime: (_distro, _archive, t3Home) => {
                preparedHome = t3Home;
                return {
                  ok: true,
                  linuxAppRoot: `/home/friend/.underscode/wsl-runtime/${runtimeId}`,
                };
              },
            }),
          },
          () =>
            Effect.gen(function* () {
              const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
              const config = yield* configuration.resolveWsl({ port: 3874, distro: null });
              assert.isTrue(Option.isNone(config.preflightFailure));
              assert.equal(validatedHome, "/home/friend/.underscode");
              assert.equal(preparedHome, "/home/friend/.underscode");
              assert.equal(config.bootstrap.t3Home, "/home/friend/.underscode");
              assert.equal(config.wslT3Home, "/home/friend/.underscode");
              assert.include(config.args, "T3CODE_HOME=/home/friend/.underscode");
            }),
        );
      }),
  );

  it.effect("stops underscode when staging fails or returns a different runtime root", () =>
    Effect.gen(function* () {
      for (const result of [
        { ok: false, reason: "Unsafe T3CODE_WSL_HOME or WSL runtime path" },
        { ok: true, linuxAppRoot: "/home/test/.t3/wsl-runtime/other" },
      ] as const) {
        let staged = false;
        yield* withPackagedWslHarness(
          {
            archiveHash: "c".repeat(64),
            underscode: true,
            wslHomeOverride: "/home/test/.underscode",
            forbidFallback: "staging failure must not switch to the mounted server",
            forbidCleanup: "a rejected installation must not trigger cleanup",
            wsl: () => ({
              validateUnderscodeHome: () => true,
              prepareRuntime: () => {
                staged = true;
                return result;
              },
            }),
          },
          () =>
            Effect.gen(function* () {
              const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
              const config = yield* configuration.resolveWsl({ port: 5000, distro: "Ubuntu" });
              assert.isTrue(staged);
              assert.isTrue(Option.getOrThrow(config.preflightFailure).fatal);
              assert.isUndefined(config.bootstrap.t3Home);
              assert.isUndefined(config.wslT3Home);
              assert.notInclude(config.args, "--bootstrap-fd");
            }),
        );
      }
    }),
  );

  it.effect("resolvePrimary produces a stable scoped bootstrap token", () =>
    withHarness(
      Effect.gen(function* () {
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;

        const first = yield* configuration.resolvePrimary;
        const second = yield* configuration.resolvePrimary;

        assert.equal(first.executablePath, process.execPath);
        assert.deepEqual(first.args.slice(0, 3), [
          "--require",
          environment.compileCachePath,
          environment.backendEntryPath,
        ]);
        assert.equal(first.entryPath, environment.backendEntryPath);
        assert.equal(first.cwd, environment.backendCwd);
        assert.equal(first.captureOutput, true);
        assert.equal(first.env.ELECTRON_RUN_AS_NODE, "1");
        assert.equal(first.env.T3CODE_DESKTOP_SHELL_DISCOVERY_PENDING, "1");
        assert.isUndefined(first.env.T3CODE_PORT);
        assert.isUndefined(first.env.T3CODE_DESKTOP_PORT);
        assert.isUndefined(first.env.T3CODE_WSL_PORT);
        assert.isUndefined(first.env.T3CODE_WSL_ENVIRONMENT_LABEL);
        assert.isUndefined(first.env.T3CODE_MODE);
        assert.isUndefined(first.env.T3CODE_DESKTOP_LAN_HOST);

        assert.equal(first.bootstrap.mode, "desktop");
        assert.equal(first.bootstrap.noBrowser, true);
        assert.equal(first.bootstrap.port, 4888);
        assert.equal(first.bootstrap.host, "0.0.0.0");
        assert.equal(first.bootstrap.t3Home, environment.baseDir);
        assert.equal(first.bootstrap.tailscaleServeEnabled, true);
        assert.equal(first.bootstrap.tailscaleServePort, 8443);
        assert.match(first.bootstrap.desktopBootstrapSecret ?? "", /^[0-9a-f]{64}$/i);
        assert.equal(
          second.bootstrap.desktopBootstrapSecret,
          first.bootstrap.desktopBootstrapSecret,
        );
        assert.equal(
          first.bootstrap.desktopBootstrapToken,
          yield* currentDesktopBootstrapToken(
            first.bootstrap.desktopBootstrapSecret ?? "",
            yield* Clock.currentTimeMillis,
          ).pipe(Effect.provide(NodeCrypto.layerMac)),
        );
        assert.equal(
          yield* configuration.currentBootstrapToken,
          first.bootstrap.desktopBootstrapToken,
        );
      }),
    ),
  );

  it.effect("resolveWsl pins a default-tracking run to the concrete default distro", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-desktop-backend-config-test-",
      });
      const entryPath = path.join(baseDir, "apps/server/dist/bin.mjs");
      yield* fileSystem.makeDirectory(path.dirname(entryPath), { recursive: true });
      yield* fileSystem.writeFileString(entryPath, "");

      const observedDistros: Array<string | null> = [];
      const config = yield* Effect.gen(function* () {
        const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
        return yield* configuration.resolveWsl({ port: 5000, distro: null });
      }).pipe(
        Effect.provide(
          layerBackendConfiguration().pipe(
            Layer.provideMerge(layerServerExposure),
            Layer.provideMerge(DesktopAppSettings.layerTest()),
            Layer.provideMerge(DesktopWslServerTree.layerTest()),
            Layer.provideMerge(
              DesktopWslEnvironment.layerTest({
                isAvailable: true,
                distros: [
                  { name: "Debian", isDefault: false, version: 2 },
                  { name: "Ubuntu", isDefault: true, version: 2 },
                ],
                windowsToWslPath: (distro) => {
                  observedDistros.push(distro);
                  return Option.some("/repo");
                },
                ensureNodePty: (distro) => {
                  observedDistros.push(distro);
                  return {
                    ok: true,
                    nodePath: "/usr/bin/node",
                    resolvedPath: "/usr/bin:/bin",
                    t3Home: null,
                  };
                },
                getDistroIp: (distro) => {
                  observedDistros.push(distro);
                  return Option.some("172.27.0.99");
                },
              }),
            ),
            Layer.provideMerge(
              layerEnvironment(baseDir, {
                appPath: baseDir,
                platform: "win32",
                resourcesPath: baseDir,
              }),
            ),
          ),
        ),
      );

      assert.equal(config.runningDistro, "Ubuntu");
      assert.deepEqual(config.args.slice(0, 5), ["-d", "Ubuntu", "--cd", "~", "--exec"]);
      assert.deepEqual(observedDistros, ["Ubuntu", "Ubuntu", "Ubuntu"]);
      assert.isTrue(Option.isNone(config.preflightFailure));
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("resolveWsl launches a packaged backend from the WSL-local runtime cache", () => {
    const observedArchives: Array<{
      windowsArchivePath: string;
      runtimeId: string;
      sha256: string;
      t3Home: string | null;
    }> = [];
    let probeCount = 0;
    let legacyCleanupCount = 0;
    const t3Home = "/home/test/.config/t3";
    const linuxAppRoot = `${t3Home}/wsl-runtime/1.2.3-x64`;
    const resolvedPath = "/home/test/.local/bin:/usr/bin:/bin";

    return withPackagedWslHarness(
      {
        archiveHash: "a".repeat(64),
        forbidFallback: "A valid WSL archive must not extract the Windows fallback",
        cleanupLegacy: Effect.sync(() => {
          legacyCleanupCount += 1;
        }),
        wsl: () => ({
          prepareRuntime: (_distro, archive, archiveT3Home) => {
            observedArchives.push({
              windowsArchivePath: archive.windowsPath,
              runtimeId: archive.runtimeId,
              sha256: archive.sha256,
              t3Home: archiveT3Home,
            });
            return { ok: true, linuxAppRoot };
          },
          probeRuntime: () => {
            probeCount += 1;
            return { ok: true, resolvedPath, t3Home };
          },
          ensureNodePty: () => {
            throw new Error("the staged runtime must not probe for node-pty");
          },
        }),
      },
      ({ archiveHash, archivePath, baseDir }) =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
          const config = yield* configuration.resolveWsl({ port: 5000, distro: "Ubuntu" });

          assert.deepEqual(observedArchives, [
            {
              windowsArchivePath: archivePath,
              runtimeId: `sha256-${archiveHash}`,
              sha256: archiveHash,
              t3Home,
            },
          ]);
          assert.equal(probeCount, 1);
          assert.equal(
            config.entryPath,
            path.join(baseDir, "server.asar/apps/server/dist/bin.mjs"),
          );
          assert.deepEqual(config.args, [
            "-d",
            "Ubuntu",
            "--cd",
            "~",
            "--exec",
            "env",
            `PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${resolvedPath}`,
            `T3CODE_HOME=${t3Home}`,
            `${linuxAppRoot}/t3`,
            "--bootstrap-fd",
            "0",
          ]);
          assert.notInclude(config.args, "/usr/bin/node");
          assert.equal(config.wslRuntimeId, `sha256-${archiveHash}`);
          assert.equal(config.wslT3Home, t3Home);
          assert.equal(legacyCleanupCount, 1);
          assert.isTrue(Option.isNone(config.preflightFailure));
        }),
    );
  });

  it.effect(
    "resolveWsl isolates the staged runtime and bootstrap under a WSL home override",
    () => {
      const archiveHash = "a".repeat(64);
      const wslHomeOverride = "/home/test/.underscode";
      const normalizedWslHome = "/home/test/.underscode";
      const linuxAppRoot = `${normalizedWslHome}/wsl-runtime/sha256-${archiveHash}`;
      const officialT3Home = "/home/celestia/.t3";
      const observedRuntimeHomes: Array<string | null> = [];

      return withPackagedWslHarness(
        {
          archiveHash,
          underscode: true,
          wslHomeOverride,
          forbidFallback: "A valid WSL archive must not extract the Windows fallback",
          wsl: () => ({
            validateUnderscodeHome: (distro, home) =>
              distro === "Ubuntu" && home === wslHomeOverride,
            prepareRuntime: (_distro, _archive, t3Home) => {
              observedRuntimeHomes.push(t3Home);
              return { ok: true, linuxAppRoot };
            },
            probeRuntime: () => ({
              ok: true,
              resolvedPath: "/usr/bin:/bin",
              t3Home: officialT3Home,
            }),
            ensureNodePty: () => {
              throw new Error("the staged runtime must not probe for node-pty");
            },
          }),
        },
        () =>
          Effect.gen(function* () {
            const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
            const config = yield* configuration.resolveWsl({ port: 5000, distro: "Ubuntu" });

            assert.deepEqual(observedRuntimeHomes, [normalizedWslHome]);
            assert.equal(config.bootstrap.t3Home, normalizedWslHome);
            assert.include(config.args, `T3CODE_HOME=${normalizedWslHome}`);
            assert.include(config.args, `${linuxAppRoot}/t3`);
            assert.include(config.args, "/bin/sh");
            assert.notInclude(config.args, `T3CODE_HOME=${officialT3Home}`);
            assert.equal(config.wslT3Home, normalizedWslHome);
            assert.isTrue(Option.isNone(config.preflightFailure));
          }),
      );
    },
  );

  it.effect("resolveWsl keeps the override when the login-shell runtime probe fails", () => {
    const archiveHash = "b".repeat(64);
    const wslHomeOverride = "/home/test/.underscode";
    const officialT3Home = "/home/celestia/.t3";

    return withPackagedWslHarness(
      {
        archiveHash,
        underscode: true,
        wslHomeOverride,
        wsl: () => ({
          validateUnderscodeHome: (distro, home) => distro === "Ubuntu" && home === wslHomeOverride,
          prepareRuntime: () => {
            throw new Error("a failed runtime probe must not stage the archive");
          },
          probeRuntime: () => ({ ok: false, reason: "login shell probe failed" }),
          ensureNodePty: () => ({
            ok: true,
            nodePath: "/usr/bin/node",
            resolvedPath: "/usr/bin:/bin",
            t3Home: officialT3Home,
          }),
        }),
      },
      ({ mountedAppRoot, mountedEntryPath }) =>
        Effect.gen(function* () {
          const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
          const config = yield* configuration.resolveWsl({ port: 5000, distro: "Ubuntu" });

          assert.equal(config.entryPath, mountedEntryPath);
          assert.equal(config.bootstrap.t3Home, wslHomeOverride);
          assert.include(config.args, `T3CODE_HOME=${wslHomeOverride}`);
          assert.include(config.args, `${mountedAppRoot}/apps/server/dist/bin.mjs`);
          assert.notInclude(config.args, `T3CODE_HOME=${officialT3Home}`);
          assert.isUndefined(config.wslRuntimeId);
          assert.isTrue(Option.isNone(config.preflightFailure));
        }),
    );
  });

  it.effect("resolveWsl rejects an invalid home override before probing WSL", () =>
    withPackagedWslHarness(
      {
        archiveHash: "c".repeat(64),
        wslHomeOverride: "relative/.underscode",
        wsl: () => ({
          probeRuntime: () => {
            throw new Error("an invalid override must fail before the runtime probe");
          },
          ensureNodePty: () => {
            throw new Error("an invalid override must fail before the node-pty probe");
          },
        }),
      },
      () => Effect.die("an invalid override must fail during environment construction"),
    ).pipe(
      Effect.flip,
      Effect.map((error) => {
        assert.equal(error._tag, "DesktopWslHomeOverrideError");
        assert.propertyVal(error, "reason", "not-absolute");
      }),
    ),
  );

  it.effect("resolveWsl changes the cache id when the packaged archive changes", () => {
    const firstHash = "a".repeat(64);
    const secondHash = "b".repeat(64);
    const observedRuntimeIds: string[] = [];
    return withPackagedWslHarness(
      {
        archiveHash: firstHash,
        wsl: () => ({
          prepareRuntime: (_distro, archive) => {
            observedRuntimeIds.push(archive.runtimeId);
            return { ok: true, linuxAppRoot: `/runtime/${archive.runtimeId}` };
          },
          ensureNodePty: () => ({
            ok: true,
            nodePath: "/usr/bin/node",
            resolvedPath: "/usr/bin:/bin",
            t3Home: null,
          }),
        }),
      },
      ({ hashPath, mountedAppRoot }) =>
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
          const first = yield* configuration.resolveWsl({ port: 5000, distro: "Ubuntu" });
          yield* fileSystem.writeFileString(hashPath, secondHash);
          const second = yield* configuration.resolveWsl({ port: 5000, distro: "Ubuntu" });
          yield* fileSystem.writeFileString(hashPath, "not-a-sha256");
          const invalidIdentity = yield* configuration.resolveWsl({ port: 5000, distro: "Ubuntu" });

          assert.deepEqual(observedRuntimeIds, [`sha256-${firstHash}`, `sha256-${secondHash}`]);
          assert.equal(first.wslRuntimeId, observedRuntimeIds[0]);
          assert.include(first.args, `/runtime/sha256-${firstHash}/t3`);
          assert.equal(second.wslRuntimeId, observedRuntimeIds[1]);
          assert.include(second.args, `/runtime/sha256-${secondHash}/t3`);
          assert.isUndefined(invalidIdentity.wslRuntimeId);
          assert.include(invalidIdentity.args, "/usr/bin/node");
          assert.include(invalidIdentity.args, `${mountedAppRoot}/apps/server/dist/bin.mjs`);
        }),
    );
  });

  it.effect("resolveWsl falls back to the mounted runtime when archive staging fails", () => {
    const observedNodePtyRoots: string[] = [];
    return withPackagedWslHarness(
      {
        archiveHash: "b".repeat(64),
        wsl: () => ({
          prepareRuntime: () => ({ ok: false, reason: "archive is corrupt" }),
          ensureNodePty: (_distro, root) => {
            observedNodePtyRoots.push(root);
            return {
              ok: true,
              nodePath: "/usr/bin/node",
              resolvedPath: "/usr/bin:/bin",
              t3Home: null,
            };
          },
        }),
      },
      ({ mountedAppRoot, mountedEntryPath }) =>
        Effect.gen(function* () {
          const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
          const config = yield* configuration.resolveWsl({ port: 5000, distro: "Ubuntu" });

          assert.deepEqual(observedNodePtyRoots, [mountedAppRoot]);
          assert.equal(config.entryPath, mountedEntryPath);
          assert.include(config.args, "/usr/bin/node");
          assert.include(config.args, `${mountedAppRoot}/apps/server/dist/bin.mjs`);
          assert.isUndefined(config.wslRuntimeId);
          assert.isTrue(Option.isNone(config.preflightFailure));
        }),
    );
  });

  it.effect("opts only the secondary WSL backend into idle shutdown", () =>
    withHarness(
      Effect.gen(function* () {
        const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
        const secondary = yield* configuration.resolveWsl({ port: 5000, distro: "Ubuntu" });
        assert.equal(secondary.bootstrap.desktopIdleShutdownMs, 600_000);
      }),
      true,
      undefined,
      { wslIdleShutdownMs: "600000" },
      { isAvailable: true },
    ),
  );

  it.effect("never opts the wsl-only primary into idle shutdown", () =>
    withHarness(
      Effect.gen(function* () {
        const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
        const primary = yield* configuration.resolvePrimary;
        assert.isUndefined(primary.bootstrap.desktopIdleShutdownMs);
      }),
      true,
      { wslBackendEnabled: true, wslOnly: true, wslDistro: "Ubuntu" },
      { wslIdleShutdownMs: "600000" },
      { isAvailable: true },
    ),
  );

  it.effect("resolvePrimary and resolveWsl share one token under concurrent resolution", () =>
    withHarness(
      Effect.gen(function* () {
        const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;

        const [primary, wsl] = yield* Effect.all(
          [configuration.resolvePrimary, configuration.resolveWsl({ port: 5000, distro: null })],
          { concurrency: "unbounded" },
        );

        assert.equal(wsl.bootstrap.desktopBootstrapToken, primary.bootstrap.desktopBootstrapToken);
      }),
    ),
  );

  it.effect("resolveWsl gives each launch a readiness probe only its own backend passes", () =>
    withHarness(
      Effect.gen(function* () {
        const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;

        const primary = yield* configuration.resolvePrimary;
        const first = yield* configuration.resolveWsl({ port: 5000, distro: null });
        const second = yield* configuration.resolveWsl({ port: 5000, distro: null });
        const firstSecret = first.bootstrap.desktopReadinessSecret;
        const secondSecret = second.bootstrap.desktopReadinessSecret;
        assert.isDefined(firstSecret);
        assert.isDefined(secondSecret);
        assert.notEqual(firstSecret, secondSecret);
        assert.notEqual(firstSecret, first.bootstrap.desktopBootstrapSecret);
        assert.isUndefined(first.bootstrap.desktopTelemetryControlFd);
        assert.isUndefined(primary.readinessProbe);
        assert.isDefined(first.readinessProbe);

        const probe = yield* first.readinessProbe!;
        const laterProbe = yield* first.readinessProbe!;
        assert.notEqual(probe.path, laterProbe.path);
        const url = new URL(probe.path, first.httpBaseUrl);
        assert.equal(url.pathname, DESKTOP_READINESS_PROOF_PATH);
        const challenge = url.searchParams.get(DESKTOP_READINESS_CHALLENGE_PARAM)!;
        const answerWith = (secret: string) =>
          desktopReadinessProof(secret, challenge).pipe(Effect.provide(NodeCrypto.layerMac));

        assert.isTrue(yield* probe.accept(yield* answerWith(firstSecret!)));
        assert.isFalse(yield* probe.accept(yield* answerWith(secondSecret!)));
        assert.isFalse(
          yield* probe.accept(yield* answerWith(first.bootstrap.desktopBootstrapSecret!)),
        );
        assert.isFalse(yield* laterProbe.accept(yield* answerWith(firstSecret!)));
        assert.isFalse(yield* probe.accept("{}"));
      }),
    ),
  );

  it.effect("gives the Windows and WSL backends one host scope that survives a restart", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-desktop-backend-config-test-",
      });
      const launch = Effect.gen(function* () {
        const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
        const primary = yield* configuration.resolvePrimary;
        const wsl = yield* configuration.resolveWsl({ port: 5050, distro: null });
        assert.equal(wsl.env.T3CODE_DESKTOP_HOST_SCOPE, primary.env.T3CODE_DESKTOP_HOST_SCOPE);
        assert.include((wsl.env.WSLENV ?? "").split(":"), "T3CODE_DESKTOP_HOST_SCOPE");
        return primary.env.T3CODE_DESKTOP_HOST_SCOPE;
      }).pipe(
        Effect.provide(
          layerBackendConfiguration().pipe(
            Layer.provideMerge(layerServerExposure),
            Layer.provideMerge(DesktopAppSettings.layerTest()),
            Layer.provideMerge(DesktopWslServerTree.layerTest()),
            Layer.provideMerge(
              DesktopWslEnvironment.layerTest({
                isAvailable: true,
                windowsToWslPath: () => Option.some("/mnt/c/repo/apps/server/src/index.ts"),
                getDistroIp: () => Option.some("172.27.0.99"),
              }),
            ),
            Layer.provideMerge(layerEnvironment(baseDir, { platform: "win32" })),
          ),
        ),
      );

      const first = yield* launch;
      assert.match(first ?? "", /^[0-9a-f]{32}$/);
      assert.equal(yield* launch, first);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect("resolveWsl preserves existing WSLENV entries when forwarding backend secrets", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const baseDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-desktop-backend-config-test-",
      });

      yield* Effect.gen(function* () {
        const configuration = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
        const config = yield* configuration.resolveWsl({ port: 5050, distro: null });

        assert.equal(config.executablePath, "wsl.exe");
        assert.equal(config.bootstrap.port, 5050);
        assert.equal(config.bootstrap.host, "0.0.0.0");
        assert.equal(config.bootstrap.tailscaleServeEnabled, false);
        assert.notProperty(config.bootstrap, "desktopTelemetryFd");
        assert.notProperty(config.bootstrap, "resourceMonitorPath");
        assert.equal(config.httpBaseUrl.href, "http://172.27.0.99:5050/");
        assert.equal(config.env.OPENAI_API_KEY, "openai-key");
        assert.equal(config.env.ANTHROPIC_API_KEY, "anthropic-key");
        assert.equal(config.env.T3CODE_OTLP_PROTOCOL, "http/protobuf");
        assert.equal(
          config.env.WSLENV,
          "GOPATH/p:OPENAI_API_KEY/u:EMPTY::AZURE_DEVOPS_EXT_PAT/u:T3CODE_DESKTOP_HOST_SCOPE:ANTHROPIC_API_KEY:T3CODE_OTLP_HEADERS:T3CODE_OTLP_PROTOCOL",
        );
      }).pipe(
        Effect.provide(
          layerBackendConfiguration().pipe(
            Layer.provideMerge(layerServerExposure),
            Layer.provideMerge(DesktopAppSettings.layerTest()),
            Layer.provideMerge(DesktopWslServerTree.layerTest()),
            Layer.provideMerge(
              DesktopWslEnvironment.layerTest({
                isAvailable: true,
                windowsToWslPath: () => Option.some("/mnt/c/repo/apps/server/src/index.ts"),
                getDistroIp: () => Option.some("172.27.0.99"),
              }),
            ),
            Layer.provideMerge(layerEnvironment(baseDir, { platform: "win32" })),
          ),
        ),
        Effect.provideService(HostProcess.Environment, {
          WSLENV: "GOPATH/p:OPENAI_API_KEY/u:EMPTY::AZURE_DEVOPS_EXT_PAT/u",
          OPENAI_API_KEY: "openai-key",
          ANTHROPIC_API_KEY: "anthropic-key",
          T3CODE_OTLP_HEADERS: 'authorization="Bearer%20my-token"',
          T3CODE_OTLP_PROTOCOL: "http/protobuf",
        }),
      );
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "resolveWsl strips Windows T3CODE_ENVIRONMENT_LABEL when unset and maps T3CODE_WSL_ENVIRONMENT_LABEL when configured",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const baseDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-desktop-backend-config-test-",
        });
        const runWithLabel = (wslLabel: string, wslOnly: boolean, wslEnv: string) =>
          Effect.gen(function* () {
            const cfg = yield* DesktopBackendConfiguration.DesktopBackendConfiguration;
            return {
              primary: yield* cfg.resolvePrimary,
              wsl: yield* cfg.resolveWsl({ port: 3885, distro: "Ubuntu" }),
              primaryLabel: yield* cfg.resolvePrimaryLabel,
            };
          }).pipe(
            Effect.provide(
              layerBackendConfiguration().pipe(
                Layer.provideMerge(layerServerExposure),
                Layer.provideMerge(
                  DesktopAppSettings.layerTest({
                    ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
                    wslBackendEnabled: true,
                    wslDistro: "Ubuntu",
                    wslOnly,
                  }),
                ),
                Layer.provideMerge(DesktopWslServerTree.layerTest()),
                Layer.provideMerge(
                  DesktopWslEnvironment.layerTest({
                    isAvailable: true,
                    distros: [{ name: "Ubuntu", isDefault: true, version: 2 }],
                    windowsToWslPath: () => Option.some("/mnt/c/repo/apps/server/src/index.ts"),
                    getDistroIp: () => Option.some("172.27.0.99"),
                  }),
                ),
                Layer.provideMerge(
                  layerEnvironment(baseDir, {
                    platform: "win32",
                    ...(wslLabel.trim() ? { wslEnvironmentLabelOverride: wslLabel } : {}),
                  }),
                ),
              ),
            ),
            Effect.provideService(HostProcess.Environment, {
              WSLENV: wslEnv,
              T3CODE_ENVIRONMENT_LABEL: "Ayame (underscode)",
              T3CODE_WSL_ENVIRONMENT_LABEL: wslLabel,
              T3CODE_DESKTOP_PORT: "3884",
              T3CODE_WSL_PORT: "3885",
            }),
          );

        const unset = yield* runWithLabel("   ", false, "GOPATH/p:T3CODE_ENVIRONMENT_LABEL/u");
        assert.isUndefined(unset.wsl.env.T3CODE_ENVIRONMENT_LABEL);
        assert.notInclude((unset.wsl.env.WSLENV ?? "").split(":"), "T3CODE_ENVIRONMENT_LABEL/u");

        const mapped = yield* runWithLabel(" Ayame WSL (underscode) ", true, "GOPATH/p");
        assert.equal(mapped.wsl.env.T3CODE_ENVIRONMENT_LABEL, "Ayame WSL (underscode)");
        assert.include((mapped.wsl.env.WSLENV ?? "").split(":"), "T3CODE_ENVIRONMENT_LABEL");
        assert.equal(mapped.primaryLabel, "Ayame WSL (underscode)");
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it("resolvePrimaryLabel is runSync-safe against the real WSL availability probe", async () => {
    let spawnCount = 0;
    const spawner = ChildProcessSpawner.make(() => {
      spawnCount += 1;
      return Effect.succeed(
        ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          stdout: Stream.empty,
          stderr: Stream.empty,
          all: Stream.empty,
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(1)),
          exitStatus: Effect.succeed({
            _tag: "Exited",
            code: ChildProcessSpawner.ExitCode(1),
          }),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          stdin: Sink.drain,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
          unref: Effect.succeed(Effect.void),
        }),
      );
    });
    // oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests -- This test intentionally replicates the sync IPC handler's runSync path to catch a regression to async-only resolution; it.effect would mask it.
    const runtime = ManagedRuntime.make(
      layerBackendConfiguration().pipe(
        Layer.provideMerge(layerServerExposure),
        Layer.provideMerge(DesktopAppSettings.layerTest()),
        Layer.provideMerge(DesktopWslServerTree.layerTest()),
        Layer.provideMerge(DesktopWslEnvironment.layer),
        Layer.provideMerge(DesktopManagedPolicy.layerTest()),
        Layer.provideMerge(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner)),
        Layer.provideMerge(layerEnvironment("/tmp/t3-wsl-isavailable", { platform: "win32" })),
        // A WINDIR with no wsl.exe keeps the probe off the host's real System32 on Windows.
        Layer.provideMerge(
          Layer.succeed(HostProcess.Environment, { WINDIR: "/tmp/t3-wsl-isavailable/Windows" }),
        ),
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    );
    try {
      const configuration = await runtime.runPromise(
        DesktopBackendConfiguration.DesktopBackendConfiguration,
      );
      const spawnsAfterAvailabilityProbe = spawnCount;
      // oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests -- Same reason: this is the synchronous resolution the IPC handler performs.
      const label = Effect.runSync(configuration.resolvePrimaryLabel);
      assert.equal(typeof label, "string");
      assert.equal(spawnCount, spawnsAfterAvailabilityProbe);
    } finally {
      await runtime.dispose();
    }
  });
});
