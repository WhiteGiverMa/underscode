import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const decodeConfig = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(1),
      enabled: Schema.Boolean,
      entries: Schema.Array(Schema.Unknown),
    }),
  ),
);

const isEntry = Schema.is(
  Schema.Struct({
    path: Schema.NonEmptyString,
    providers: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
    enabled: Schema.optionalKey(Schema.Boolean),
  }),
);

const variable = /%([A-Za-z_]\w*)%|\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g;

function expandPath(value: string, home: string, env: NodeJS.ProcessEnv) {
  let missing = false;
  const expanded = value.replace(variable, (_, win?: string, braced?: string, bare?: string) => {
    const replacement = env[win ?? braced ?? bare!];
    if (typeof replacement === "string" && replacement.length > 0) return replacement;
    missing = true;
    return "";
  });
  return missing ? undefined : expandHomePath(expanded, home);
}

export const load = Effect.fn("ExtraPrompts.load")(function* (baseDir: string, provider: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(baseDir, "underscode");
  const config = yield* fs.readFileString(path.join(directory, "extra-prompts.json")).pipe(
    Effect.flatMap(decodeConfig),
    Effect.catch((error) =>
      Effect.logWarning("Ignoring underscode/extra-prompts.json", {
        reason: error._tag === "PlatformError" ? error.reason._tag : "InvalidConfig",
      }).pipe(Effect.as(undefined)),
    ),
  );
  if (!config?.enabled) return undefined;

  const home = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const prompts: string[] = [];
  for (const [index, entry] of config.entries.entries()) {
    if (!isEntry(entry)) {
      yield* Effect.logWarning("Skipping invalid extra prompt entry", { index });
      continue;
    }
    if (
      entry.enabled === false ||
      (entry.providers?.length && !entry.providers.includes(provider))
    ) {
      continue;
    }
    const expanded = expandPath(entry.path, home, env);
    if (expanded === undefined) {
      yield* Effect.logWarning("Skipping extra prompt with an unset path variable", { index });
      continue;
    }
    const text = yield* fs.readFileString(path.resolve(directory, expanded)).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Skipping unreadable extra prompt", {
          index,
          reason: error.reason._tag,
        }).pipe(Effect.as("")),
      ),
    );
    const prompt = text.trim();
    if (prompt) prompts.push(prompt);
  }
  return prompts.length > 0 ? prompts.join("\n\n") : undefined;
});
