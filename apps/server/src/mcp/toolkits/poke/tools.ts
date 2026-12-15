import { AgentPokeUrgency, OrchestratorMcpFailure } from "@t3tools/contracts";
import { POKE_USER_MAX_LENGTH, POKE_USER_TOOL_NAME } from "@t3tools/shared/toolOutput";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as AgentPokeEvents from "../../AgentPokeEvents.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

// Schema stays permanently registered regardless of `agentPokeEnabled` so toggling the user's
// mute switch never mutates the tool list or invalidates provider prompt caches.
const PokeUserTool = Tool.make(POKE_USER_TOOL_NAME, {
  description:
    "Actively notify the user (desktop alert, sound, and taskbar attention flash) when you need their attention or reach an important milestone without blocking your turn. Respects the user's notification switch.",
  parameters: Schema.Struct({
    message: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(POKE_USER_MAX_LENGTH),
    ).annotate({ description: "Short notification message shown to the user." }),
    urgency: Schema.optionalKey(
      AgentPokeUrgency.annotate({
        description: "Alert urgency; defaults to 'attention'.",
      }),
    ),
  }),
  success: Schema.Struct({
    delivered: Schema.Boolean,
    reason: Schema.optionalKey(Schema.Literal("muted_by_user")),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerSettings.ServerSettingsService,
    AgentPokeEvents.AgentPokeEvents,
  ],
})
  .annotate(Tool.Title, "Notify the user")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const PokeToolkit = Toolkit.make(PokeUserTool);
