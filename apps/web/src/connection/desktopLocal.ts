import type { ConnectionTarget } from "@t3tools/client-runtime/connection";
import {
  EnvironmentId,
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  type DesktopBridge,
  type DesktopEnvironmentBootstrap,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const DESKTOP_LOCAL_CONNECTION_ID_PREFIX = "local:";
const DESKTOP_LOCAL_ENVIRONMENT_STORE_KEY = "t3code:desktop-local-environments:v1";

const StoredDesktopLocalEnvironment = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  httpBaseUrl: Schema.String,
  wsBaseUrl: Schema.String,
  runningDistro: Schema.NullOr(Schema.String),
});
const DesktopLocalEnvironmentStore = Schema.Record(Schema.String, StoredDesktopLocalEnvironment);
const decodeDesktopLocalEnvironmentStore = Schema.decodeUnknownSync(
  Schema.fromJsonString(DesktopLocalEnvironmentStore),
);

export interface StoredDesktopLocalEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly httpBaseUrl: string;
  readonly wsBaseUrl: string;
  readonly runningDistro: string | null;
}

function readDesktopLocalEnvironmentStore(): Record<string, StoredDesktopLocalEnvironment> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(DESKTOP_LOCAL_ENVIRONMENT_STORE_KEY);
    return raw === null ? {} : decodeDesktopLocalEnvironmentStore(raw);
  } catch {
    return {};
  }
}

export function readStoredDesktopLocalEnvironment(
  backendId: string,
): StoredDesktopLocalEnvironment | null {
  return readDesktopLocalEnvironmentStore()[backendId] ?? null;
}

export function rememberDesktopLocalEnvironment(input: {
  readonly bootstrap: DesktopEnvironmentBootstrap;
  readonly environmentId: EnvironmentId;
  readonly label: string;
}): void {
  if (typeof window === "undefined") return;
  if (input.bootstrap.httpBaseUrl === null || input.bootstrap.wsBaseUrl === null) return;
  const store = readDesktopLocalEnvironmentStore();
  store[input.bootstrap.id] = {
    environmentId: input.environmentId,
    label: input.label,
    httpBaseUrl: input.bootstrap.httpBaseUrl,
    wsBaseUrl: input.bootstrap.wsBaseUrl,
    runningDistro: input.bootstrap.runningDistro ?? null,
  };
  try {
    window.localStorage.setItem(DESKTOP_LOCAL_ENVIRONMENT_STORE_KEY, JSON.stringify(store));
  } catch {}
}

export function desktopLocalConnectionId(backendId: string): string {
  return `${DESKTOP_LOCAL_CONNECTION_ID_PREFIX}${backendId}`;
}

export function isDesktopLocalConnectionTarget(
  target: ConnectionTarget,
): target is Extract<ConnectionTarget, { readonly _tag: "BearerConnectionTarget" }> {
  return (
    target._tag === "BearerConnectionTarget" &&
    target.connectionId.startsWith(DESKTOP_LOCAL_CONNECTION_ID_PREFIX)
  );
}

export function desktopLocalBackendId(target: ConnectionTarget): string | null {
  return isDesktopLocalConnectionTarget(target)
    ? target.connectionId.slice(DESKTOP_LOCAL_CONNECTION_ID_PREFIX.length)
    : null;
}

export function desktopLocalWslBackendId(connectionId: string): string | null {
  if (!connectionId.startsWith(`${DESKTOP_LOCAL_CONNECTION_ID_PREFIX}wsl:`)) return null;
  return connectionId.slice(DESKTOP_LOCAL_CONNECTION_ID_PREFIX.length);
}

export type DesktopBootstrapsRead =
  | {
      readonly _tag: "Success";
      readonly primary: DesktopEnvironmentBootstrap | null;
      readonly secondaries: ReadonlyArray<DesktopEnvironmentBootstrap>;
    }
  | {
      readonly _tag: "Failure";
      readonly cause: unknown;
    };

/** Empty reads clear the snapshot; failed reads retain platform registrations. */
export function createDesktopBootstrapsReader(
  resolveBridge: () => Pick<DesktopBridge, "getLocalEnvironmentBootstraps"> | undefined,
) {
  let snapshot: ReadonlyArray<DesktopEnvironmentBootstrap> = [];

  const readResult = (): DesktopBootstrapsRead => {
    try {
      const bridge = resolveBridge();
      const bootstraps = bridge === undefined ? [] : bridge.getLocalEnvironmentBootstraps();
      const primary = bootstraps.find((entry) => entry.id === PRIMARY_LOCAL_ENVIRONMENT_ID) ?? null;
      const next = bootstraps.filter((entry) => entry.id !== PRIMARY_LOCAL_ENVIRONMENT_ID);
      if (
        next.length !== snapshot.length ||
        next.some((entry, index) => {
          const previous = snapshot[index];
          return (
            previous === undefined ||
            entry.id !== previous.id ||
            entry.label !== previous.label ||
            entry.runningDistro !== previous.runningDistro ||
            entry.httpBaseUrl !== previous.httpBaseUrl ||
            entry.wsBaseUrl !== previous.wsBaseUrl ||
            entry.bootstrapToken !== previous.bootstrapToken
          );
        })
      ) {
        snapshot = next;
      }
      return { _tag: "Success", primary, secondaries: snapshot };
    } catch (cause) {
      return { _tag: "Failure", cause };
    }
  };

  return {
    readResult,
    readSecondarySnapshot: () => {
      readResult();
      return snapshot;
    },
  };
}

export const {
  readResult: readDesktopBootstrapsResult,
  readSecondarySnapshot: readDesktopSecondaryBootstraps,
} = createDesktopBootstrapsReader(() => window.desktopBridge);

export type DesktopSecondaryBootstrapsRead = DesktopBootstrapsRead;
export const readDesktopSecondaryBootstrapsResult = readDesktopBootstrapsResult;
