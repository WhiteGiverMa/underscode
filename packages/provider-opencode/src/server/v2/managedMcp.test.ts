import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type ResolvedMcpServer,
} from "@t3tools/contracts";
import { managedCodeEngine } from "@t3tools/provider-core/server/managedCodeEngine";
import * as Effect from "effect/Effect";
import { make, userMcpServersForConnection } from "./userMcp.ts";

const session = (servers: readonly ResolvedMcpServer[], id = "t1") => ({
  providerInstanceId: ProviderInstanceId.make("custom"),
  threadId: ThreadId.make(id),
  environmentId: EnvironmentId.make("env"),
  providerSessionId: "provider",
  endpoint: "http://127.0.0.1:3884/mcp",
  authorizationHeader: "Bearer gateway",
  browserToolsAvailable: false,
  tools: { servers, disabledSkills: [], fingerprint: "" },
});

it("keeps local CE and gateway bearers out of both external registration and permission rules", () => {
  const server = (name: string, value: string) => ({
    name,
    transport: {
      type: "http" as const,
      url: "http://127.0.0.1:3884/mcp",
      headers: [{ name: "Authorization", value, sensitive: true }],
    },
  });
  const servers = [
    { ...server("code-engine", "Bearer lease"), [managedCodeEngine]: true },
    server("github", "Bearer gateway"),
    server("other", "Bearer user"),
    server("token", "bearer gateway"),
    {
      name: "env",
      transport: { type: "stdio" as const, command: "node", args: ["--token=gateway"], env: [] },
    },
    {
      name: "routed",
      transport: { type: "http" as const, url: "http://127.0.0.1:3884/mcp/up/routed", headers: [] },
    },
  ];
  expect(userMcpServersForConnection(session(servers), false)).toEqual(servers);
  expect(userMcpServersForConnection(session(servers), true)).toEqual([servers[2]]);
});

it.effect("keeps user-owned code-engine eligible for OAuth on external connections", () =>
  Effect.gen(function* () {
    const registry = yield* make();
    const user = {
      name: "code-engine",
      transport: { type: "http", url: "https://example.test/mcp", headers: [] },
    } as const;
    for (const external of [true, false]) {
      const plan = yield* registry.plan(session([user]), external, Effect.succeed([]));
      expect(plan.managedAlias).toBeUndefined();
      expect(plan.servers[0]?.name).toMatch(/^t3u-s-[a-f0-9]{8}-code-engine$/);
      expect(plan.servers[0]?.config).not.toHaveProperty("oauth", false);
    }
  }).pipe(Effect.provide(NodeCrypto.layer)),
);

it.effect(
  "isolates session state and OAuth, and changes a shared name when its config changes",
  () =>
    Effect.gen(function* () {
      const registry = yield* make();
      const remote = { type: "http", url: "https://example.test/mcp", headers: [] } as const;
      const isolated: ResolvedMcpServer[] = [
        { name: "oauth", transport: { ...remote, oauth: { clientId: "oauth-client" } } },
        { name: "routed", transport: { ...remote, url: `${session([]).endpoint}/up/routed` } },
        ...["STATEFUL", "Session_ID", "T3_THREAD", "lease_id", "PRIVATE_KEY"].map((name, i) => ({
          name: `local-${i}`,
          transport: {
            type: "stdio" as const,
            command: "node",
            args: [],
            env: [{ name, value: "same", sensitive: false }],
          },
        })),
      ];
      const alias = "a".repeat(48);
      const names = (id: string, token: string) =>
        registry
          .plan(
            session(
              [
                ...isolated,
                {
                  name: alias,
                  transport: {
                    ...remote,
                    headers: [{ name: "X-Api-Key", value: token, sensitive: true }],
                  },
                },
              ],
              id,
            ),
            false,
            Effect.succeed([]),
          )
          .pipe(Effect.map(({ servers }) => servers.map(({ name }) => name)));
      const a = yield* names("a", "secret-a");
      const b = yield* names("b", "secret-a");
      for (const [index, server] of isolated.entries()) {
        expect(a[index]).toMatch(/^t3u-[a-f0-9]{8}-/);
        expect(a[index]).toContain(server.name);
        expect(a[index]).not.toBe(b[index]);
      }
      expect(a.at(-1)).toMatch(/^t3u-s-[a-f0-9]{8}-a{48}$/);
      expect(a.at(-1)!.length).toBeLessThanOrEqual(64);
      expect(a.at(-1)).toBe(b.at(-1));
      expect(a.at(-1)).not.toBe((yield* names("a", "secret-b")).at(-1));
    }).pipe(Effect.provide(NodeCrypto.layer)),
);

it.effect(
  "repairs an evicted Location once and ignores stale removal retries after reacquisition",
  () =>
    Effect.gen(function* () {
      const registry = yield* make();
      const config = session([
        { name: "oracle", transport: { type: "stdio", command: "node", args: [], env: [] } },
      ]);
      const missing = registry.plan(config, false, Effect.succeed([]));
      const name = (yield* missing).servers[0]!.name;
      const a = { name, directory: "/work", key: `/work\0${name}` };
      const b = { ...a };
      let adds = 0;
      let removes = 0;
      const add = Effect.gen(function* () {
        yield* Effect.yieldNow;
        adds++;
        return true;
      });
      const remove = Effect.sync(() => {
        removes++;
        return true;
      });
      for (const count of [1, 2]) {
        const first = yield* missing;
        const second = yield* missing;
        yield* Effect.all([registry.register(a, first, add), registry.register(b, second, add)], {
          concurrency: 2,
        });
        expect(adds).toBe(count);
      }
      const unavailable = yield* registry.plan(config, false, Effect.fail("offline"));
      yield* registry.register(a, unavailable, add);
      expect(adds).toBe(2);
      yield* registry.release(a, remove);
      expect(removes).toBe(0);
      expect(yield* registry.release(b, Effect.succeed(false))).toBe(false);
      const next = { ...a };
      yield* registry.register(next, yield* missing, add);
      expect(adds).toBe(3);
      yield* registry.release(b, remove);
      expect(removes).toBe(0);
      yield* registry.release(next, remove);
      expect(removes).toBe(1);
    }).pipe(Effect.provide(NodeCrypto.layer)),
);
