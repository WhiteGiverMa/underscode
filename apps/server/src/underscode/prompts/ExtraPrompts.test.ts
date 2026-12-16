import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ExtraPrompts from "./ExtraPrompts.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const makeFixture = Effect.fn("ExtraPrompts.makeFixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-extra-prompts-" });
  const directory = path.join(baseDir, "underscode");
  const home = path.join(baseDir, "home");
  yield* fs.makeDirectory(directory);
  yield* fs.makeDirectory(home);
  const configPath = path.join(directory, "extra-prompts.json");
  const warnings: unknown[] = [];
  const logger = Logger.make(({ logLevel, message }) => {
    if (logLevel === "Warn") warnings.push(message);
  });
  const load = ExtraPrompts.load(baseDir, "antigravity").pipe(
    Effect.provideService(HostProcess.HomeDirectory, home),
    Effect.provideService(HostProcess.Environment, { PROMPTS: baseDir }),
    Effect.withLogger(logger),
  );
  return {
    load,
    warnings,
    writeConfig: (text: string) => fs.writeFileString(configPath, text),
    write: (name: string, text: string) => fs.writeFileString(path.join(baseDir, name), text),
  };
});

it.layer(NodeServices.layer)("ExtraPrompts", (it) => {
  it.effect("warns and skips missing, malformed or unsupported configuration", () =>
    Effect.gen(function* () {
      const { load, writeConfig, warnings } = yield* makeFixture();
      assert.isUndefined(yield* load);
      yield* writeConfig("{");
      assert.isUndefined(yield* load);
      yield* writeConfig(encodeJson({ version: 2, enabled: true, entries: [] }));
      assert.isUndefined(yield* load);
      assert.lengthOf(warnings, 3);
    }),
  );

  it.effect("respects the global switch, entry switches and provider filters", () =>
    Effect.gen(function* () {
      const { load, writeConfig, write, warnings } = yield* makeFixture();
      yield* write("home/rules.md", "rules");
      const entries = [
        { path: "~/rules.md", providers: ["codex", "antigravity"] },
        { path: "~/disabled.md", enabled: false },
        { path: "~/other.md", providers: ["codex"] },
      ];
      yield* writeConfig(encodeJson({ version: 1, enabled: false, entries }));
      assert.isUndefined(yield* load);
      yield* writeConfig(encodeJson({ version: 1, enabled: true, entries }));
      assert.equal(yield* load, "rules");
      yield* write("home/rules.md", " \r\n");
      assert.isUndefined(yield* load);
      assert.isEmpty(warnings);
    }),
  );

  it.effect("expands host paths and joins nonblank files in configuration order", () =>
    Effect.gen(function* () {
      const { load, writeConfig, write, warnings } = yield* makeFixture();
      yield* write("home/first.md", "  first\n");
      yield* write("empty.md", " \r\n");
      yield* write("third.md", "\nthird");
      yield* write("second.md", "second\r\n");
      const entries = [
        { path: "~/first.md" },
        { path: "%PROMPTS%/second.md", providers: [] },
        { path: "$PROMPTS/empty.md" },
        { path: "${PROMPTS}/third.md", enabled: true },
      ];
      yield* writeConfig(encodeJson({ version: 1, enabled: true, entries }));
      assert.equal(yield* load, "first\n\nsecond\n\nthird");
      assert.isEmpty(warnings);
    }),
  );

  it.effect("isolates invalid entries, missing variables and unreadable files", () =>
    Effect.gen(function* () {
      const { load, writeConfig, write, warnings } = yield* makeFixture();
      yield* write("underscode/before.md", "before");
      yield* write("underscode/after.md", "after");
      const entries = [
        { path: "before.md" },
        { path: 42 },
        { path: "$UNSET/after.md" },
        { path: "missing.md" },
        { path: "~" },
        { path: "after.md" },
      ];
      yield* writeConfig(encodeJson({ version: 1, enabled: true, entries }));
      assert.equal(yield* load, "before\n\nafter");
      assert.lengthOf(warnings, 4);
    }),
  );
});
