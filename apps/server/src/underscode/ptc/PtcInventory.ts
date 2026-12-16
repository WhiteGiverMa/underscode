import type { ProviderInstanceConfig, PtcHarness } from "@t3tools/contracts";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import { parse as parseJsonc } from "jsonc-parser";

import {
  configFiles,
  parseMcpServersJson,
  type FoundMcpServer,
} from "../../mcp/AgentMcpServers.ts";
import type { Inventory } from "./PtcPlanner.ts";

const parseOpenCode = (text: string) => {
  const root: unknown = parseJsonc(text);
  if (!Predicate.isObject(root) || !Predicate.isObject(root.mcp)) return [];
  return Object.entries(root.mcp).map(([name, entry]) => ({
    name,
    disabled: Predicate.isObject(entry) && entry.enabled === false,
  }));
};

export const makeInventory = Effect.fn("PtcInventory.make")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const base = yield* HostProcess.Environment;
  return Effect.fn("PtcInventory.scan")(function* (
    harness: PtcHarness,
    instance: ProviderInstanceConfig | undefined,
    cwd?: string | null,
  ): Effect.fn.Return<Inventory> {
    const names = new Set<string>();
    const env = yield* mergeProviderInstanceEnvironment(instance?.environment, base).pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
    );
    const files = yield* configFiles.pipe(
      Effect.provideService(HostProcess.Environment, env),
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(Path.Path, path),
    );
    const config = instance?.config;
    const external =
      harness === "opencode" &&
      Predicate.isObject(config) &&
      typeof config.serverUrl === "string" &&
      config.serverUrl.trim().length > 0;
    type Entry = Pick<FoundMcpServer, "name" | "disabled" | "project">;
    const sources: { path: string; parse: (text: string) => readonly Entry[] }[] = files.filter(
      (file) => file.driver === harness,
    );
    if (cwd && harness === "claudeAgent")
      sources.push({ path: path.join(cwd, ".mcp.json"), parse: parseMcpServersJson });
    if (cwd && harness === "cursor")
      sources.push({ path: path.join(cwd, ".cursor", "mcp.json"), parse: parseMcpServersJson });
    if (harness === "opencode" && !external) {
      for (const dir of [
        path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "opencode"),
        env.OPENCODE_CONFIG_DIR,
        cwd,
      ]) {
        if (dir)
          for (const file of ["opencode.json", "opencode.jsonc"]) {
            sources.push({ path: path.join(dir, file), parse: parseOpenCode });
          }
      }
      if (env.OPENCODE_CONFIG) sources.push({ path: env.OPENCODE_CONFIG, parse: parseOpenCode });
    }
    for (const source of sources) {
      const entries = yield* fs.readFileString(source.path).pipe(
        Effect.flatMap((text) =>
          Effect.try({ try: () => source.parse(text), catch: () => "unreadable" as const }),
        ),
        Effect.orElseSucceed(() => []),
      );
      for (const entry of entries) {
        if (entry.project && (!cwd || path.resolve(entry.project) !== path.resolve(cwd))) continue;
        if (entry.disabled) names.delete(entry.name);
        else names.add(entry.name);
      }
    }
    // Files cannot prove what a plugin, a separate profile or an SDK ultimately loaded.
    return { names, verified: false, external };
  });
});
