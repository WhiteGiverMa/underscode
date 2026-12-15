/* oxlint-disable effecttsgo/node-builtin-import -- Use the native pre-ready API and real Windows junctions under a disposable home. */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodePathLayer from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopConfig from "./DesktopConfig.ts";
import { lockUnderscodePaths } from "./Underscode.ts";
import { resolveDesktopProfile } from "./DesktopUserData.ts";

const defaultInput = {
  dirname: "/repo/apps/desktop/dist-electron",
  homeDirectory: "/Users/alice",
  platform: "darwin",
  processArch: "arm64",
  appVersion: "0.0.22",
  appPath: "/Applications/T3 Code.app/Contents/Resources/app.asar",
  isPackaged: false,
  resourcesPath: "/Applications/T3 Code.app/Contents/Resources",
  runningUnderArm64Translation: false,
} satisfies DesktopEnvironment.MakeDesktopEnvironmentInput;

const layerEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) =>
  DesktopEnvironment.layer({
    ...defaultInput,
    ...overrides,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(NodeServices.layer, NodePathLayer.layerPosix, DesktopConfig.layerTest(env)),
    ),
  );

const makeEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) => DesktopEnvironment.DesktopEnvironment.pipe(Effect.provide(layerEnvironment(overrides, env)));

describe("DesktopEnvironment", () => {
  it.effect("pins both packaged paths and policies on a bare or partially configured launch", () =>
    Effect.gen(function* () {
      using fixture = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "underscode-"));
      const home = NodeFS.realpathSync.native(fixture.path);
      const appData = NodePath.join(home, "AppData", "Roaming");
      const portableHome = NodePath.join(home, "runtime", "t3-home");
      const portableProfile = NodePath.join(home, "runtime", "appdata", "t3code-v2");
      for (const [base, profile] of [
        [undefined, undefined],
        [portableHome, undefined],
        [undefined, portableProfile],
        [portableHome, portableProfile],
      ] as const) {
        const env: NodeJS.ProcessEnv = {
          APPDATA: appData,
          T3CODE_HOME: base,
          T3CODE_USER_DATA_DIR: profile,
          T3CODE_DESKTOP_APP_USER_MODEL_ID: "com.t3tools.t3code",
          T3CODE_DISABLE_AUTO_UPDATE: "false",
          T3CODE_DISABLE_CLI_INSTALL: "false",
        };
        const underscode = lockUnderscodePaths({ home, appData, env });
        const environment = yield* makeEnvironment(
          { homeDirectory: home, platform: "win32", isPackaged: true, underscode },
          env,
        );
        assert.equal(environment.baseDir, base ?? NodePath.join(home, ".underscode"));
        assert.equal(environment.baseDir, env.T3CODE_HOME);
        assert.equal(
          yield* resolveDesktopProfile(environment),
          profile ?? NodePath.join(appData, "underscode"),
        );
        assert.equal(env.T3CODE_USER_DATA_DIR, underscode.userDataDir);
        assert.equal(env.APPDATA, appData);
        assert.equal(environment.branding.baseName, "underscode");
        assert.equal(environment.appUserModelId, "com.underscode.app");
        assert.isTrue(environment.disableCliInstall);
        assert.equal(env.T3CODE_DISABLE_AUTO_UPDATE, "true");
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it("refuses official roots, missing descendants, junctions and aliased state before opening either profile", () => {
    using fixture = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "underscode-"));
    const home = fixture.path;
    const appData = NodePath.join(home, "AppData", "Roaming");
    const refuse = (env: NodeJS.ProcessEnv) => {
      assert.throws(() => lockUnderscodePaths({ home, appData, env }), /Refusing|Invalid/);
    };
    for (const [name, official] of [
      ["T3CODE_HOME", NodePath.join(home, ".t3")],
      ["T3CODE_USER_DATA_DIR", NodePath.join(appData, "t3code-v2")],
    ] as const) {
      refuse({ [name]: official });
      refuse({ [name]: official.toUpperCase() });
      const alias = NodePath.join(home, name);
      NodeFS.mkdirSync(official, { recursive: true });
      NodeFS.symlinkSync(official, alias, "junction");
      refuse({ [name]: alias });
      refuse({ [name]: NodePath.join(alias, "missing") });
      assert.deepEqual(NodeFS.readdirSync(official), []);
    }
    const privateHome = NodePath.join(home, ".underscode");
    NodeFS.mkdirSync(privateHome);
    NodeFS.symlinkSync(
      NodePath.join(home, ".t3"),
      NodePath.join(privateHome, "userdata"),
      "junction",
    );
    refuse({});
  });

  it.effect("uses the packaged Windows server sidecar as the backend root", () =>
    Effect.gen(function* () {
      const environment = yield* makeEnvironment({
        platform: "win32",
        isPackaged: true,
        appPath: "/install/resources/app.asar",
        resourcesPath: "/install/resources",
      });

      assert.equal(environment.appRoot, "/install/resources/app.asar");
      assert.equal(environment.serverRoot, "/install/resources/server.asar");
      assert.equal(
        environment.backendEntryPath,
        "/install/resources/server.asar/apps/server/dist/bin.mjs",
      );
      assert.equal(
        environment.clientAssetsDir,
        "/install/resources/server.asar/apps/server/dist/client",
      );
    }),
  );

  it.effect("keeps implicit development state separate from production state", () =>
    Effect.gen(function* () {
      const development = yield* makeEnvironment(
        {},
        { VITE_DEV_SERVER_URL: "http://localhost:5173" },
      );
      const production = yield* makeEnvironment();

      assert.equal(development.stateDir, "/Users/alice/.t3/dev");
      assert.equal(production.stateDir, "/Users/alice/.t3/userdata");
    }),
  );

  it.effect.each([
    {
      name: "trimmed absolute path",
      value: "  /tmp/T3 Code Profile  ",
      expected: Option.some("/tmp/T3 Code Profile"),
    },
    { name: "blank value", value: "   ", expected: Option.none() },
    { name: "missing value", value: undefined, expected: Option.none() },
  ])("normalizes the user data directory override for a $name", ({ value, expected }) =>
    Effect.gen(function* () {
      const environment = yield* makeEnvironment({}, { T3CODE_USER_DATA_DIR: value });

      assert.deepStrictEqual(environment.userDataDirectoryOverride, expected);
    }),
  );

  it.effect("keeps secondary WSL idle shutdown opt-in", () =>
    Effect.gen(function* () {
      assert.equal((yield* makeEnvironment()).wslIdleShutdownMs, 0);
      assert.equal(
        (yield* makeEnvironment({}, { T3CODE_WSL_IDLE_SHUTDOWN_MS: "600000" })).wslIdleShutdownMs,
        600_000,
      );
    }),
  );

  it.effect(
    "normalizes valid WSL home / port / branding overrides and fail-closes invalid WSL homes",
    () =>
      Effect.gen(function* () {
        const configured = yield* makeEnvironment(
          {},
          {
            T3CODE_WSL_HOME: "/home//celestia/./.underscore/../.underscode/",
            T3CODE_DESKTOP_PORT: " 3884 ",
            T3CODE_WSL_PORT: "3885",
            T3CODE_WSL_ENVIRONMENT_LABEL: " Ayame WSL (underscode) ",
            T3CODE_DESKTOP_APP_NAME: " underscode ",
            T3CODE_DISABLE_CLI_INSTALL: "true",
          },
        );
        assert.deepEqual(configured.wslHomeOverride, Option.some("/home/celestia/.underscode"));
        assert.deepEqual(configured.preferredBackendPort, Option.some(3884));
        assert.deepEqual(configured.preferredWslBackendPort, Option.some(3885));
        assert.deepEqual(
          configured.wslEnvironmentLabelOverride,
          Option.some("Ayame WSL (underscode)"),
        );
        assert.equal(configured.branding.baseName, "underscode");
        assert.equal(configured.disableCliInstall, true);

        const blank = yield* makeEnvironment(
          {},
          { T3CODE_WSL_HOME: "  ", T3CODE_DESKTOP_PORT: "invalid", T3CODE_WSL_PORT: "70000" },
        );
        assert.deepEqual(blank.wslHomeOverride, Option.none());
        assert.deepEqual(blank.preferredBackendPort, Option.none());
        assert.deepEqual(blank.preferredWslBackendPort, Option.none());

        for (const [value, reason] of [
          ["home/celestia/.underscode", "not-absolute"],
          ["/home/../../", "root-directory"],
          ["/home/celestia/.underscode\n/injected", "contains-control-character"],
        ] as const) {
          const err = yield* makeEnvironment({}, { T3CODE_WSL_HOME: value }).pipe(Effect.flip);
          assert.equal(err._tag, "DesktopWslHomeOverrideError");
          assert.propertyVal(err, "reason", reason);
        }
      }),
  );
});
