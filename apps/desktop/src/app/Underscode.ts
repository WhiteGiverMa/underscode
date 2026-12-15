/* oxlint-disable effecttsgo/node-builtin-import -- This guard must run synchronously before any desktop layer or Electron profile opens. */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import distribution from "../../package.json" with { type: "json" };

export interface UnderscodePaths {
  readonly baseDir: string;
  readonly userDataDir: string;
}

// Resolve even a missing leaf through its nearest existing ancestor. A dangling
// junction, access failure or loop is not evidence that a directory is safe.
function canonicalPath(path: string): string {
  let current = NodePath.resolve(path);
  const tail: string[] = [];
  while (!NodeFS.lstatSync(current, { throwIfNoEntry: false })) {
    const parent = NodePath.dirname(current);
    if (current === parent) throw new Error(`Cannot resolve ${path}`);
    tail.unshift(NodePath.basename(current));
    current = parent;
  }
  return NodePath.join(NodeFS.realpathSync.native(current), ...tail);
}

const contains = (root: string, path: string) => {
  const relative = NodePath.relative(root.toLowerCase(), path.toLowerCase());
  return (
    !NodePath.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${NodePath.sep}`)
  );
};

export function lockUnderscodePaths(input: {
  readonly home: string;
  readonly appData: string;
  readonly env: NodeJS.ProcessEnv;
}): UnderscodePaths {
  const { home, appData, env } = input;
  const officialProfileDirs = [
    "t3code-v2",
    "t3code-dev",
    "T3 Code (Dev)",
    "t3code",
    "T3 Code (Alpha)",
    "T3 Code (Beta)",
    "T3 Code (Nightly)",
  ];
  const reserved = new Set<string>([NodePath.join(home, ".t3")]);
  for (const dir of officialProfileDirs) {
    reserved.add(NodePath.join(appData, dir));
    reserved.add(NodePath.join(home, "AppData", "Roaming", dir));
    if (env.APPDATA) reserved.add(NodePath.join(env.APPDATA, dir));
  }
  if (env.USERPROFILE) reserved.add(NodePath.join(env.USERPROFILE, ".t3"));
  const officialPaths = [...reserved, ...Array.from(reserved, canonicalPath)];

  const check = (path: string) => {
    for (const root of officialPaths) {
      if (contains(root, path) || contains(path, root)) {
        throw new Error(`Refusing to share an official T3 Code directory: ${path}`);
      }
    }
  };
  const privatePath = (path: string) => {
    const root = NodePath.parse(path).root;
    if (
      !NodePath.isAbsolute(path) ||
      NodePath.resolve(path) === root ||
      (NodePath.sep === "\\" &&
        (!/^[a-z]:[\\/]/i.test(path) ||
          path.slice(2).includes(":") ||
          path.split(/[\\/]/).some((part) => part !== ".." && part !== "." && /[. ]$/.test(part))))
    ) {
      throw new Error(`Invalid underscode directory: ${path}`);
    }
    check(NodePath.resolve(path));
    const canonical = canonicalPath(path);
    check(canonical);
    return canonical;
  };
  const baseDir = privatePath(env.T3CODE_HOME?.trim() || NodePath.join(home, ".underscode"));
  const userDataDir = privatePath(
    env.T3CODE_USER_DATA_DIR?.trim() || NodePath.join(appData, distribution.productName),
  );
  if (contains(baseDir, userDataDir) || contains(userDataDir, baseDir)) {
    throw new Error("underscode needs separate server and Electron directories.");
  }
  const stateDir = NodePath.join(baseDir, "userdata");
  check(canonicalPath(stateDir));
  for (const name of [
    "logs",
    "desktop-settings.json",
    "client-settings.json",
    "settings.json",
    "saved-environments.json",
    "server-owner.sqlite",
    "server-runtime.json",
    "statev2.sqlite",
  ]) {
    check(canonicalPath(NodePath.join(stateDir, name)));
  }
  Object.assign(env, {
    T3CODE_HOME: baseDir,
    T3CODE_USER_DATA_DIR: userDataDir,
    T3CODE_DESKTOP_APP_NAME: distribution.productName,
    T3CODE_DESKTOP_APP_USER_MODEL_ID: distribution.appId,
    T3CODE_DISABLE_AUTO_UPDATE: "true",
    T3CODE_DISABLE_CLI_INSTALL: "true",
  });
  delete env.VITE_DEV_SERVER_URL;
  delete env.T3CODE_CLI_PATH;
  return { baseDir, userDataDir };
}
