import * as Effect from "effect/Effect";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as AgentPokeEvents from "../../AgentPokeEvents.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { PokeToolkit } from "./tools.ts";

const handlers = {
  poke_user: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const message = input.message.trim();
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const enabled = yield* serverSettings.getSettings.pipe(
        Effect.map((settings) => settings.agentPokeEnabled),
        Effect.orElseSucceed(() => false),
      );
      if (!enabled || message.length === 0) {
        return {
          delivered: false,
          reason: "muted_by_user" as const,
        };
      }
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const threadId = scope.thread!.threadId;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const shell = yield* threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));
      const pokeEvents = yield* AgentPokeEvents.AgentPokeEvents;
      yield* pokeEvents.publish({
        threadId,
        threadTitle: shell?.title ?? "",
        message,
        urgency: input.urgency ?? "attention",
      });
      return {
        delivered: true,
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof PokeToolkit.tools>;

export const layer = McpToolAccess.toLayer(PokeToolkit, handlers);
