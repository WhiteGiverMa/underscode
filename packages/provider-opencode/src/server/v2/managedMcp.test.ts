import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { userMcpServersForConnection } from "./adapter.ts";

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
    server("underscode-ce", "Bearer lease"),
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
  const session = {
    providerInstanceId: ProviderInstanceId.make("custom"),
    threadId: ThreadId.make("t1"),
    environmentId: EnvironmentId.make("env"),
    providerSessionId: "provider",
    endpoint: "http://127.0.0.1:3884/mcp",
    authorizationHeader: "Bearer gateway",
    browserToolsAvailable: false,
    tools: { servers, disabledSkills: [], fingerprint: "" },
  };
  expect(userMcpServersForConnection(session, false)).toEqual(servers);
  expect(userMcpServersForConnection(session, true)).toEqual([servers[2]]);
});
