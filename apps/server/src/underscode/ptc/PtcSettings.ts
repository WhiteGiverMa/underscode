import {
  isManagedDriverAllowed,
  isManagedSettingPath,
  ProviderDriverKind,
  PtcError,
  PtcHarness,
  PtcHarnessMode,
  ptcHarnessMode,
  PtcServerRef,
  type ManagedPolicySummary,
  type PtcUpdateInput,
  type ServerSettings,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ServerConfig } from "../../config.ts";

const Document = Schema.Struct({
  version: Schema.Literal(1),
  revision: Schema.optionalKey(Schema.NonEmptyString),
  enabled: Schema.Boolean,
  harnesses: Schema.Record(PtcHarness, Schema.Union([Schema.Boolean, PtcHarnessMode])),
  pins: Schema.Array(PtcServerRef),
});
export type Settings = typeof Document.Type;

export const defaults: Settings = {
  version: 1,
  enabled: false,
  harnesses: {
    antigravity: true,
    claudeAgent: true,
    codex: true,
    cursor: true,
    opencode: false,
    pi: false,
  },
  pins: [],
};

export const sameRef = (a: PtcServerRef, b: PtcServerRef) =>
  a.projectId === b.projectId && a.name === b.name;

export function effectiveMode(doc: Settings, harness: PtcHarness): PtcHarnessMode {
  const mode = ptcHarnessMode(doc.harnesses[harness]);
  // The master switch only controls folding. An explicit opt-out survives it.
  return mode === "fold" && (!doc.enabled || harness === "pi") ? "direct" : mode;
}

export const hasDefinition = (settings: ServerSettings, { projectId, name }: PtcServerRef) =>
  projectId === null
    ? Object.hasOwn(settings.mcpServers, name)
    : settings.projectSettingsOverrides[projectId]?.mcpServers?.[name]?.transport !== undefined;

export function locked(policy: ManagedPolicySummary | undefined, harness?: PtcHarness) {
  return (
    ["mcpServers", "disabledAgentMcpServers", "projectSettingsOverrides", "underscodePtc"].some(
      (key) => isManagedSettingPath(policy, key),
    ) ||
    (harness !== undefined && !isManagedDriverAllowed(policy, ProviderDriverKind.make(harness)))
  );
}

export const unavailable = () => new PtcError({ code: "settings_unavailable" });
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Document));
const encode = Schema.encodeEffect(Schema.fromJsonString(Document));

export const makeSettings = Effect.fn("PtcSettings.make")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const filePath = path.join((yield* ServerConfig).baseDir, "underscode", "ptc.json");
  const read = fs.readFileString(filePath).pipe(
    Effect.flatMap(decode),
    Effect.catchTags({
      PlatformError: (error) =>
        error.reason._tag === "NotFound" ? Effect.succeed(defaults) : Effect.fail(error),
    }),
    Effect.mapError(unavailable),
  );
  const save = Effect.fn("PtcSettings.save")(function* (doc: Settings) {
    const next = { ...doc, revision: yield* random.uuidV4() };
    const text = yield* encode(next).pipe(Effect.mapError(unavailable));
    yield* writeFileStringAtomically({ filePath, contents: text + "\n" }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(unavailable),
    );
    return next;
  });
  const prune = Effect.fn("PtcSettings.prune")(function* (settings: ServerSettings) {
    const doc = yield* read;
    const pins = doc.pins.filter((pin) => hasDefinition(settings, pin));
    return pins.length === doc.pins.length ? doc : yield* save({ ...doc, pins });
  });
  const update = Effect.fn("PtcSettings.update")(function* (
    settings: ServerSettings,
    policy: ManagedPolicySummary | undefined,
    input: PtcUpdateInput,
  ) {
    const doc = yield* prune(settings);
    if ((doc.revision ?? "0") !== input.expectedRevision)
      return yield* new PtcError({ code: "revision_conflict" });
    const { change } = input;
    if (locked(policy, change.type === "setHarness" ? change.harness : undefined)) {
      return yield* new PtcError({ code: "policy_locked" });
    }
    switch (change.type) {
      case "setEnabled":
        return yield* save({ ...doc, enabled: change.enabled });
      case "setHarness":
        if (change.harness === "pi") return yield* new PtcError({ code: "unsupported" });
        return yield* save({
          ...doc,
          harnesses: {
            ...doc.harnesses,
            [change.harness]: "mode" in change ? change.mode : change.enabled,
          },
        });
      case "setPin": {
        if (
          change.server.projectId !== (input.projectId ?? null) ||
          !hasDefinition(settings, change.server)
        ) {
          return yield* new PtcError({ code: "unknown_server" });
        }
        const pins = doc.pins.filter((pin) => !sameRef(pin, change.server));
        if (change.pinned)
          pins.push({ name: change.server.name, projectId: change.server.projectId });
        return yield* save({ ...doc, pins });
      }
    }
  });
  return { read, prune, update };
});
