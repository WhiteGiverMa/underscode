import { BearerConnectionTarget } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { environmentCatalog } from "../../connection/catalog";
import { useSystemComposerBanners } from "./useSystemComposerBanners";

const environmentId = EnvironmentId.make("ubuntu");
const target = new BearerConnectionTarget({
  environmentId,
  connectionId: "local:wsl:Ubuntu",
  label: "Ubuntu",
});

function Chat({ state }: { state: "suspended" | "connected" | "away" }) {
  const suspended = state === "suspended";
  useSystemComposerBanners({
    activeEnvironment:
      state === "away"
        ? null
        : {
            environmentId,
            label: target.label,
            displayUrl: null,
            relayManaged: false,
            pinned: false,
            entry: { target, enabled: true, suspended, profile: Option.none() },
            connection: {
              phase: suspended ? "available" : "connected",
              error: null,
              traceId: null,
            },
            refusedRouteIds: [],
            serverConfig: null,
          },
    activeEnvironmentUnavailable: suspended,
    activeEnvironmentUnavailableState: null,
    activeThreadEnvironmentId: state === "away" ? null : environmentId,
    serverConfig: null,
    hasMultipleRegisteredEnvironments: true,
    automaticEnvironment: false,
    autoUpdateEnvironments: [],
  });
  return null;
}

it("wakes the same WSL environment once per suspension or return to the mounted chat", async () => {
  using retry = vi.spyOn(environmentCatalog.retryNow, "run").mockReturnValue(Effect.void);
  await using screen = await render(<Chat state="suspended" />);
  await screen.rerender(<Chat state="suspended" />);
  expect(retry).toHaveBeenCalledTimes(1);
  await screen.rerender(<Chat state="connected" />);
  await screen.rerender(<Chat state="suspended" />);
  expect(retry).toHaveBeenCalledTimes(2);
  await screen.rerender(<Chat state="away" />);
  await screen.rerender(<Chat state="suspended" />);
  expect(retry.mock.calls.map(([, id]) => id)).toEqual([
    environmentId,
    environmentId,
    environmentId,
  ]);
});
