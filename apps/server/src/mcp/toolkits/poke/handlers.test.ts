import { expect, it } from "@effect/vitest";
import {
  type AgentPokeStreamEvent,
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { McpSchema, McpServer } from "effect/ai";

import * as ServerSettings from "../../../serverSettings.ts";
import * as AgentPokeEvents from "../../AgentPokeEvents.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";

const threadId = ThreadId.make("thread:poke-test");
const scope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("environment:poke-test"),
  requestNamespace: "session:poke-test",
  thread: {
    threadId,
    providerSessionId: "session:poke-test",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(),
  issuedAt: 1,
};
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

it.effect(
  "keeps poke_user schema permanently registered while switching between muted_by_user and delivered",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const testLayer = McpHttpServer.layerPokeToolkit.pipe(
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.provideMerge(McpProviderSessions.layer),
          Layer.provideMerge(AgentPokeEvents.layer),
          Layer.provideMerge(ServerSettings.layerTest()),
          Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
        );

        yield* Effect.gen(function* () {
          const server = yield* McpServer.McpServer;
          const pokeEvents = yield* AgentPokeEvents.AgentPokeEvents;
          const received = yield* Queue.unbounded<AgentPokeStreamEvent>();
          const collector = yield* Effect.forkScoped(
            pokeEvents.stream.pipe(Stream.runForEach((event) => Queue.offer(received, event))),
            { startImmediately: true },
          );
          const schemaSnapshot = () =>
            JSON.stringify(
              server.tools.map(({ tool }) => ({
                name: tool.name,
                description: tool.description,
                inputSchema: tool.inputSchema,
              })),
            );
          const before = schemaSnapshot();
          const callPoke = (args: Record<string, unknown>) =>
            server
              .callTool({ name: "poke_user", arguments: args })
              .pipe(
                Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
                Effect.provideService(McpSchema.McpServerClient, client),
              );

          const muted = yield* callPoke({ message: "Need eyes" });
          expect(muted.structuredContent).toEqual({ delivered: false, reason: "muted_by_user" });
          expect(yield* Queue.size(received)).toBe(0);

          const settings = yield* ServerSettings.ServerSettingsService;
          yield* settings.updateSettings({ agentPokeEnabled: true });
          expect(schemaSnapshot()).toBe(before);

          const delivered = yield* callPoke({ message: "Migration ready" });
          expect(delivered.structuredContent).toEqual({ delivered: true });
          expect(yield* Queue.take(received)).toMatchObject({
            version: 1,
            threadId,
            message: "Migration ready",
            urgency: "attention",
          });

          yield* settings.updateSettings({ agentPokeEnabled: false });
          expect((yield* callPoke({ message: "Muted again" })).structuredContent).toEqual({
            delivered: false,
            reason: "muted_by_user",
          });
          yield* Fiber.interrupt(collector);
        }).pipe(Effect.provide(testLayer));
      }),
    ),
);
