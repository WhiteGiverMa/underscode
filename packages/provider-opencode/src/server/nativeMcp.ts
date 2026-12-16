import type { McpProviderSessionTools } from "@t3tools/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";

/** OpenCode's inventory is directory-wide and includes runtime copies from other T3 threads. */
export const resolveOpenCodeMcpServers = Effect.fn("resolveOpenCodeMcpServers")(function* <E>(
  tools: McpProviderSessionTools | undefined,
  external: boolean,
  inventory: Effect.Effect<ReadonlyArray<{ name: string; status: { status: string } }>, E>,
) {
  if (!tools || (!tools.reportNativeMcp && tools.servers.length === 0)) return [];
  const listed = yield* inventory.pipe(
    Effect.timeout("1 second"),
    Effect.orElseSucceed(() => undefined),
  );
  // An unavailable inventory cannot supersede a managed plan based on configuration files.
  if (!listed) return tools.servers;
  const native = new Set(
    listed.flatMap(({ name, status }) =>
      status.status === "disabled" || /^t3u-[a-f0-9]{8}-/u.test(name) ? [] : [name],
    ),
  );
  const servers = tools.reportNativeMcp
    ? yield* tools.reportNativeMcp([...native], external)
    : tools.servers;
  return servers.filter(({ name }) => !native.has(name));
});
