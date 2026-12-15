/* oxlint-disable effecttsgo/node-builtin-import -- Test isolation path helpers directly against Node path/fs primitives. */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { lockUnderscodePaths } from "./Underscode.ts";

describe("lockUnderscodePaths", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  const makeSandbox = () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "underscode-lock-test-"));
    tempDirs.push(root);
    const home = NodePath.join(root, "home");
    const appData = NodePath.join(home, "AppData", "Roaming");
    NodeFS.mkdirSync(appData, { recursive: true });
    return { root, home, appData };
  };

  it("defaults bare launches to .underscode and AppData\\Roaming\\underscode with auto-update and CLI install disabled", () => {
    const { home, appData } = makeSandbox();
    const env: NodeJS.ProcessEnv = {
      USERPROFILE: home,
      APPDATA: appData,
      VITE_DEV_SERVER_URL: "http://127.0.0.1:5173",
      T3CODE_CLI_PATH: "C:\\fake\\t3.exe",
    };

    const locked = lockUnderscodePaths({ home, appData, env });
    expect(locked.baseDir).toBe(NodePath.join(home, ".underscode"));
    expect(locked.userDataDir).toBe(NodePath.join(appData, "underscode"));
    expect(env.T3CODE_HOME).toBe(locked.baseDir);
    expect(env.T3CODE_USER_DATA_DIR).toBe(locked.userDataDir);
    expect(env.T3CODE_DESKTOP_APP_NAME).toBe("underscode");
    expect(env.T3CODE_DESKTOP_APP_USER_MODEL_ID).toBe("com.underscode.app");
    expect(env.T3CODE_DISABLE_AUTO_UPDATE).toBe("true");
    expect(env.T3CODE_DISABLE_CLI_INSTALL).toBe("true");
    expect(env.VITE_DEV_SERVER_URL).toBeUndefined();
    expect(env.T3CODE_CLI_PATH).toBeUndefined();
  });

  it("rejects all official T3 Code home and Electron profile directories", () => {
    const { home, appData } = makeSandbox();
    for (const officialProfile of [
      "t3code-v2",
      "t3code-dev",
      "T3 Code (Dev)",
      "t3code",
      "T3 Code (Alpha)",
      "T3 Code (Beta)",
      "T3 Code (Nightly)",
    ]) {
      expect(() =>
        lockUnderscodePaths({
          home,
          appData,
          env: {
            USERPROFILE: home,
            APPDATA: appData,
            T3CODE_USER_DATA_DIR: NodePath.join(appData, officialProfile),
          },
        }),
      ).toThrow(/Refusing to share an official T3 Code directory/);
    }
    expect(() =>
      lockUnderscodePaths({
        home,
        appData,
        env: {
          USERPROFILE: home,
          APPDATA: appData,
          T3CODE_HOME: NodePath.join(home, ".t3"),
        },
      }),
    ).toThrow(/Refusing to share an official T3 Code directory/);
  });
});
