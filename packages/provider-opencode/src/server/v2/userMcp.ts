import { Mcp } from "@opencode/schema/mcp";
import { mcpServerVariableRecord, type ResolvedMcpServer } from "@t3tools/contracts";
import { isManagedCodeEngine } from "@t3tools/provider-core/server/managedCodeEngine";
import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import { resolveOpenCodeMcpServers } from "../nativeMcp.ts";

function localOnly(session: McpProviderSessionConfig, server: ResolvedMcpServer) {
  if (isManagedCodeEngine(server)) return true;
  const { transport } = server;
  const bearer = session.authorizationHeader.replace(/^Bearer\s+/i, "").trim();
  const values =
    transport.type === "http"
      ? [transport.url, ...transport.headers.map(({ value }) => value)]
      : [transport.command, ...transport.args, ...transport.env.map(({ value }) => value)];
  return values.some(
    (value) => value.includes(`${session.endpoint}/up/`) || (bearer && value.includes(bearer)),
  );
}

export function userMcpServersForConnection(
  session: McpProviderSessionConfig | undefined,
  external: boolean,
  servers = session?.tools?.servers ?? [],
) {
  return external && session ? servers.filter((server) => !localOnly(session, server)) : servers;
}

export interface Registration {
  readonly directory: string;
  readonly name: string;
  readonly key: string;
}

export interface Plan {
  readonly servers: ReadonlyArray<{ name: string; config: Mcp.ServerConfig }>;
  readonly managedAlias: string | undefined;
  readonly revision: number;
  readonly live: ReadonlySet<string> | undefined;
}

/** One registry per OpenCode instance, spanning its provider sessions and scoped to each Location. */
export const make = Effect.fn("OpenCodeUserMcp.make")(function* () {
  const crypto = yield* Digest.Digest;
  const locks = yield* KeyedLock.make<string>();
  const shared = new Map<string, { owners: Set<Registration>; added: number }>();
  let revision = 0;
  const digest = Effect.fnUntraced(function* (text: string) {
    const bytes = yield* crypto
      .digest(Digest.sha256, new TextEncoder().encode(text))
      .pipe(Effect.orDie);
    return Hex.encode(bytes).slice(0, 8);
  });
  const plan = Effect.fn("OpenCodeUserMcp.plan")(function* <E>(
    session: McpProviderSessionConfig,
    external: boolean,
    inventory: Effect.Effect<ReadonlyArray<{ name: string; status: { status: string } }>, E>,
  ): Effect.fn.Return<Plan> {
    const before = revision;
    const { servers: resolved, listed } = yield* resolveOpenCodeMcpServers(
      session.tools,
      external,
      inventory,
    );
    const live =
      listed &&
      new Set(
        listed.flatMap(({ name, status }) =>
          status.status === "connected" || status.status === "pending" ? [name] : [],
        ),
      );
    const servers = [];
    let thread: string | undefined;
    let managedAlias: string | undefined;
    for (const server of userMcpServersForConnection(session, external, resolved)) {
      const { name, transport } = server;
      const config =
        transport.type === "stdio"
          ? new Mcp.LocalConfig({
              type: "local",
              command: [transport.command, ...transport.args],
              environment: mcpServerVariableRecord(transport.env),
            })
          : new Mcp.RemoteConfig({
              type: "remote",
              url: transport.url,
              headers: mcpServerVariableRecord(transport.headers),
              ...(isManagedCodeEngine(server) ? { oauth: false as const } : {}),
            });
      const variables = transport.type === "stdio" ? transport.env : transport.headers;
      const isolated =
        localOnly(session, server) ||
        (transport.type === "http" && transport.oauth !== undefined) ||
        variables.some((v) => /thread|session|lease|private|stateful|cookie/i.test(v.name));
      // Hash the alias too, so docs_* won't allow docs_wiki. The longest shared name is 15 + 48.
      const id = isolated
        ? (thread ??= yield* digest(session.threadId))
        : `s-${yield* digest(stableStringify({ name, config }))}`;
      const alias = `t3u-${id}-${name}`;
      if (isManagedCodeEngine(server)) managedAlias = alias;
      servers.push({ name: alias, config });
    }
    return { servers, revision: before, live, managedAlias };
  });

  const register = (ref: Registration, snapshot: Plan, add: Effect.Effect<boolean>) => {
    if (!ref.name.startsWith("t3u-s-")) return Effect.as(add, false);
    return locks.withLock(
      ref.key,
      Effect.gen(function* () {
        let entry = shared.get(ref.key);
        if (!entry) {
          entry = { owners: new Set(), added: 0 };
          shared.set(ref.key, entry);
        }
        entry.owners.add(ref);
        // A missing Location needs another add, unless a concurrent turn already repaired it
        // after our list started. A timed-out list alone is not evidence of eviction.
        if (entry.added > snapshot.revision) return true;
        if (entry.added && snapshot.live?.has(ref.name) !== false) return false;
        const ok = yield* add;
        entry.added = ok ? ++revision : 0;
        return ok;
      }),
    );
  };
  const release = (ref: Registration, remove: Effect.Effect<boolean>) => {
    if (!ref.name.startsWith("t3u-s-")) return remove;
    return locks.withLock(
      ref.key,
      Effect.suspend(() => {
        const entry = shared.get(ref.key);
        entry?.owners.delete(ref);
        if (entry?.owners.size) return Effect.succeed(true);
        shared.delete(ref.key);
        return remove;
      }),
    );
  };
  return { plan, register, release };
});
