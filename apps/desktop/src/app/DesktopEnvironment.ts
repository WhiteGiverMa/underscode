// oxlint-disable-next-line effecttsgo/node-builtin-import -- WSL home paths are POSIX on every desktop host.
import * as NodePath from "node:path";

import type {
  DesktopAppBranding,
  DesktopAppStageLabel,
  DesktopRuntimeArch,
  DesktopRuntimeInfo,
} from "@t3tools/contracts";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopConfig from "./DesktopConfig.ts";
import type { UnderscodePaths } from "./Underscode.ts";
import distribution from "../../package.json" with { type: "json" };
import { resolveLinuxDesktopEntryName } from "./DesktopEarlyElectronStartup.ts";
import { resolveDesktopBaseDir, resolveDesktopStateDir } from "./DesktopStatePaths.ts";
import { isNightlyDesktopVersion } from "../updates/updateChannels.ts";
import type { OtlpProtocol } from "@t3tools/shared/observability";

export interface MakeDesktopEnvironmentInput {
  readonly underscode?: UnderscodePaths | undefined;
  readonly dirname: string;
  readonly homeDirectory: string;
  readonly platform: NodeJS.Platform;
  readonly processArch: string;
  readonly appVersion: string;
  readonly appPath: string;
  readonly isPackaged: boolean;
  readonly resourcesPath: string;
  readonly runningUnderArm64Translation: boolean;
}

export class DesktopWslHomeOverrideError extends Schema.TaggedError<DesktopWslHomeOverrideError>()(
  "DesktopWslHomeOverrideError",
  {
    reason: Schema.Literals(["not-absolute", "root-directory", "contains-control-character"]),
  },
) {
  override get message(): string {
    return `Invalid T3CODE_WSL_HOME: ${this.reason}.`;
  }
}

export class DesktopEnvironment extends Context.Service<
  DesktopEnvironment,
  {
    readonly path: Path.Path;
    readonly underscode?: UnderscodePaths | undefined;
    readonly dirname: string;
    readonly platform: NodeJS.Platform;
    readonly processArch: string;
    readonly isPackaged: boolean;
    readonly isDevelopment: boolean;
    readonly appVersion: string;
    readonly appPath: string;
    readonly resourcesPath: string;
    readonly homeDirectory: string;
    readonly wslHomeOverride: Option.Option<string>;
    readonly wslIdleShutdownMs: number;
    readonly wslHomeOverrideInvalid?: boolean;
    readonly wslEnvironmentLabelOverride: Option.Option<string>;
    readonly appDataDirectory: string;
    readonly userDataDirectoryOverride: Option.Option<string>;
    readonly baseDir: string;
    readonly stateDir: string;
    readonly desktopSettingsPath: string;
    readonly clientSettingsPath: string;
    readonly savedEnvironmentRegistryPath: string;
    readonly serverSettingsPath: string;
    readonly logDir: string;
    readonly browserArtifactsDir: string;
    readonly rootDir: string;
    readonly appRoot: string;
    readonly serverRoot: string;
    readonly backendEntryPath: string;
    readonly clientAssetsDir: string;
    readonly backendCwd: string;
    readonly preloadPath: string;
    readonly previewPickPreloadPath: string;
    readonly compileCachePath: string;
    readonly appUpdateYmlPath: string;
    readonly devServerUrl: Option.Option<URL>;
    readonly devRemoteT3ServerEntryPath: Option.Option<string>;
    readonly configuredBackendPort: Option.Option<number>;
    readonly desktopBackendPortRaw: Option.Option<string>;
    readonly preferredBackendPort: Option.Option<number>;
    readonly wslBackendPortRaw: Option.Option<string>;
    readonly preferredWslBackendPort: Option.Option<number>;
    readonly commitHashOverride: Option.Option<string>;
    readonly otlpTracesUrl: Option.Option<string>;
    readonly otlpMetricsUrl: Option.Option<string>;
    readonly otlpLogsUrl: Option.Option<string>;
    readonly otlpExportIntervalMs: number;
    readonly otlpHeaders: Option.Option<Record<string, string>>;
    readonly otlpProtocol: OtlpProtocol;
    readonly branding: DesktopAppBranding;
    readonly displayName: string;
    readonly disableCliInstall?: boolean;
    readonly appUserModelId: string;
    readonly linuxDesktopEntryName: string;
    readonly linuxApplicationsDir: string;
    readonly desktopLauncherPath: Option.Option<string>;
    readonly appImagePath: Option.Option<string>;
    readonly defaultDesktopSettings: DesktopAppSettings.DesktopSettings;
    readonly runtimeInfo: DesktopRuntimeInfo;
    readonly resolvePickFolderDefaultPath: (rawOptions: unknown) => Option.Option<string>;
    readonly resolveResourcePathCandidates: (fileName: string) => readonly string[];
  }
>()("@t3tools/desktop/app/DesktopEnvironment") {}

const APP_BASE_NAME = "T3 Code";

function resolveDesktopAppStageLabel(input: {
  readonly isDevelopment: boolean;
  readonly appVersion: string;
}): DesktopAppStageLabel {
  if (input.isDevelopment) {
    return "Dev";
  }

  return isNightlyDesktopVersion(input.appVersion) ? "Nightly" : "Beta";
}

export function resolveDesktopAppBranding(input: {
  readonly isDevelopment: boolean;
  readonly appVersion: string;
  readonly baseNameOverride?: string | undefined;
}): DesktopAppBranding {
  const stageLabel = resolveDesktopAppStageLabel(input);
  const baseName = input.baseNameOverride?.trim() || APP_BASE_NAME;
  return {
    baseName,
    stageLabel,
    displayName: `${baseName} (${stageLabel})`,
  };
}

function normalizeDesktopArch(arch: string): DesktopRuntimeArch {
  if (arch === "arm64") return "arm64";
  if (arch === "x64") return "x64";
  return "other";
}

function resolveDesktopRuntimeInfo(input: {
  readonly platform: NodeJS.Platform;
  readonly processArch: string;
  readonly runningUnderArm64Translation: boolean;
}): DesktopRuntimeInfo {
  const appArch = normalizeDesktopArch(input.processArch);

  if (input.platform !== "darwin") {
    return {
      hostArch: appArch,
      appArch,
      runningUnderArm64Translation: false,
    };
  }

  const hostArch = appArch === "arm64" || input.runningUnderArm64Translation ? "arm64" : appArch;

  return {
    hostArch,
    appArch,
    runningUnderArm64Translation: input.runningUnderArm64Translation,
  };
}

const resolveWslHomeOverride = Effect.fn("desktop.environment.resolveWslHomeOverride")(function* (
  override: Option.Option<string>,
  rawOverride: Option.Option<string>,
): Effect.fn.Return<Option.Option<string>, DesktopWslHomeOverrideError> {
  if (
    Option.isSome(rawOverride) &&
    rawOverride.value.trim().length > 0 &&
    /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(rawOverride.value)
  ) {
    return yield* new DesktopWslHomeOverrideError({ reason: "contains-control-character" });
  }
  if (Option.isNone(override)) return Option.none();
  const value = override.value;
  if (!value.startsWith("/")) {
    return yield* new DesktopWslHomeOverrideError({ reason: "not-absolute" });
  }
  const normalized = NodePath.posix.normalize(value);
  if (normalized === "/") {
    return yield* new DesktopWslHomeOverrideError({ reason: "root-directory" });
  }
  return Option.some(normalized.replace(/\/+$/, ""));
});

const make = Effect.fn("desktop.environment.make")(function* (
  input: MakeDesktopEnvironmentInput,
): Effect.fn.Return<
  DesktopEnvironment["Service"],
  Config.ConfigError | DesktopWslHomeOverrideError,
  Path.Path
> {
  const path = yield* Path.Path;
  const config = yield* DesktopConfig.DesktopConfig;
  // A bad secondary configuration must not prevent the Windows primary from starting.
  const hasExplicitWslHomeOverride = Option.exists(
    config.wslHomeOverrideRaw,
    (value) => value.trim().length > 0,
  );
  const wslHomeOverride = input.underscode
    ? Option.filter(
        config.wslHomeOverrideRaw,
        (value) =>
          /^\/(?:[^/\s\x00-\x1f\x7f-\x9f]+\/)+\.underscode$/u.test(value) &&
          NodePath.posix.normalize(value) === value,
      )
    : yield* resolveWslHomeOverride(config.wslHomeOverride, config.wslHomeOverrideRaw);
  const wslHomeOverrideInvalid =
    Boolean(input.underscode) && hasExplicitWslHomeOverride && Option.isNone(wslHomeOverride);
  const preferredBackendPort = DesktopConfig.parseOptionalTcpPort(
    Option.getOrUndefined(config.desktopBackendPortRaw),
  ).port;
  const preferredWslBackendPort = DesktopConfig.parseOptionalTcpPort(
    Option.getOrUndefined(config.wslBackendPortRaw),
  ).port;
  const homeDirectory = input.homeDirectory;
  const devServerUrl = input.underscode ? Option.none<URL>() : config.devServerUrl;
  const isDevelopment = Option.isSome(devServerUrl);
  const appDataDirectory =
    input.platform === "win32"
      ? Option.getOrElse(config.appDataDirectory, () =>
          path.join(homeDirectory, "AppData", "Roaming"),
        )
      : input.platform === "darwin"
        ? path.join(homeDirectory, "Library", "Application Support")
        : Option.getOrElse(config.xdgConfigHome, () => path.join(homeDirectory, ".config"));
  const baseDir =
    input.underscode?.baseDir ??
    resolveDesktopBaseDir({
      homeDirectory,
      joinPath: path.join,
      t3Home: config.t3Home,
    });
  const rootDir = path.resolve(input.dirname, "../../..");
  const appRoot = input.isPackaged ? input.appPath : rootDir;
  const serverRoot =
    input.isPackaged && input.platform === "win32"
      ? path.join(input.resourcesPath, "server.asar")
      : appRoot;
  const branding = resolveDesktopAppBranding({
    isDevelopment,
    appVersion: input.appVersion,
    baseNameOverride: input.underscode
      ? distribution.productName
      : Option.getOrUndefined(config.appNameOverride),
  });
  const displayName = branding.displayName;
  const stateDir = resolveDesktopStateDir({
    baseDir,
    isDevelopment,
    joinPath: path.join,
    t3Home: config.t3Home,
  });
  const linuxApplicationsDir = path.join(
    Option.getOrElse(config.xdgDataHome, () => path.join(homeDirectory, ".local", "share")),
    "applications",
  );
  const resourcesPath = input.resourcesPath;

  return DesktopEnvironment.of({
    underscode: input.underscode,
    path,
    dirname: input.dirname,
    platform: input.platform,
    processArch: input.processArch,
    isPackaged: input.isPackaged,
    isDevelopment,
    appVersion: input.appVersion,
    appPath: input.appPath,
    resourcesPath,
    homeDirectory,
    wslHomeOverride,
    wslIdleShutdownMs: config.wslIdleShutdownMs,
    wslHomeOverrideInvalid,
    wslEnvironmentLabelOverride: config.wslEnvironmentLabelOverride,
    appDataDirectory,
    userDataDirectoryOverride: config.userDataDirectoryOverride,
    baseDir,
    stateDir,
    desktopSettingsPath: path.join(stateDir, "desktop-settings.json"),
    clientSettingsPath: path.join(stateDir, "client-settings.json"),
    savedEnvironmentRegistryPath: path.join(stateDir, "saved-environments.json"),
    serverSettingsPath: path.join(stateDir, "settings.json"),
    logDir: path.join(stateDir, "logs"),
    browserArtifactsDir: path.join(stateDir, "browser-artifacts"),
    rootDir,
    appRoot,
    serverRoot,
    backendEntryPath: path.join(serverRoot, "apps/server/dist/bin.mjs"),
    clientAssetsDir: path.join(serverRoot, "apps/server/dist/client"),
    backendCwd: input.isPackaged ? homeDirectory : appRoot,
    preloadPath: path.join(input.dirname, "preload.cjs"),
    previewPickPreloadPath: path.join(input.dirname, "preview-pick-preload.cjs"),
    compileCachePath: path.join(input.dirname, "compileCache.cjs"),
    appUpdateYmlPath: input.isPackaged
      ? path.join(resourcesPath, "app-update.yml")
      : path.join(input.appPath, "dev-app-update.yml"),
    devServerUrl,
    devRemoteT3ServerEntryPath: config.devRemoteT3ServerEntryPath,
    configuredBackendPort: config.configuredBackendPort,
    desktopBackendPortRaw: config.desktopBackendPortRaw,
    preferredBackendPort,
    wslBackendPortRaw: config.wslBackendPortRaw,
    preferredWslBackendPort,
    commitHashOverride: config.commitHashOverride,
    otlpTracesUrl: config.otlpTracesUrl,
    otlpMetricsUrl: config.otlpMetricsUrl,
    otlpLogsUrl: config.otlpLogsUrl,
    otlpExportIntervalMs: config.otlpExportIntervalMs,
    otlpHeaders: config.otlpHeaders,
    otlpProtocol: config.otlpProtocol,
    branding,
    displayName,
    disableCliInstall: !!input.underscode || config.disableCliInstall,
    appUserModelId: input.underscode
      ? distribution.appId
      : Option.getOrElse(config.appUserModelIdOverride, () =>
          isDevelopment ? "com.t3tools.t3code.dev" : "com.t3tools.t3code",
        ),
    linuxDesktopEntryName: resolveLinuxDesktopEntryName(isDevelopment, !!input.underscode),
    linuxApplicationsDir,
    desktopLauncherPath: config.desktopLauncherPath,
    appImagePath: config.appImagePath,
    defaultDesktopSettings: DesktopAppSettings.resolveDefaultDesktopSettings(input.appVersion),
    runtimeInfo: resolveDesktopRuntimeInfo({
      platform: input.platform,
      processArch: input.processArch,
      runningUnderArm64Translation: input.runningUnderArm64Translation,
    }),
    resolvePickFolderDefaultPath: (rawOptions) => {
      if (typeof rawOptions !== "object" || rawOptions === null) {
        return Option.none();
      }

      const { initialPath } = rawOptions as { initialPath?: unknown };
      if (typeof initialPath !== "string") {
        return Option.none();
      }

      const trimmedPath = initialPath.trim();
      if (trimmedPath.length === 0) {
        return Option.none();
      }

      if (trimmedPath === "~") {
        return Option.some(homeDirectory);
      }

      if (trimmedPath.startsWith("~/") || trimmedPath.startsWith("~\\")) {
        return Option.some(path.join(homeDirectory, trimmedPath.slice(2)));
      }

      return Option.some(path.resolve(trimmedPath));
    },
    resolveResourcePathCandidates: (fileName) => [
      path.join(input.dirname, "../resources", fileName),
      path.join(input.dirname, "../prod-resources", fileName),
      path.join(resourcesPath, "resources", fileName),
      path.join(resourcesPath, fileName),
    ],
  });
});

export const layer = (input: MakeDesktopEnvironmentInput) =>
  Layer.effect(DesktopEnvironment, make(input));
