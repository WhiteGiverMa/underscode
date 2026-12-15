import { isLiveSubagentShell, SERVER_EXIT_CODE_IDLE_SHUTDOWN } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Runtime from "effect/Runtime";
import * as Schedule from "effect/Schedule";

import * as SessionStore from "./auth/SessionStore.ts";
import * as CloudLink from "./cloud/CloudLink.ts";
import * as ServerConfig from "./config.ts";
import * as DeviceService from "./device/DeviceService.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as PreviewManager from "./preview/Manager.ts";
import * as ScheduledTaskService from "./scheduledTasks/ScheduledTaskService.ts";
import * as TerminalManager from "./terminal/Manager.ts";

const POLL_INTERVAL = Duration.seconds(15);

export class DesktopIdleShutdown extends Context.Service<
  DesktopIdleShutdown,
  {
    readonly awaitIdle: Effect.Effect<void>;
  }
>()("t3/desktopIdleShutdown") {}

const readActivity = Effect.gen(function* () {
  const sessions = yield* SessionStore.SessionStore;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const terminals = yield* TerminalManager.TerminalManager;
  const previews = yield* PreviewManager.PreviewManager;
  const devices = yield* DeviceService.DeviceService;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const cloudLink = yield* CloudLink.CloudLink;
  return {
    connectedSocketCount: sessions.connectedSocketCount,
    terminalCount: Effect.map(terminals.listMetadata, (list) => list.length),
    hasOpenPreviews: previews.hasOpenSessions,
    deviceState: devices.state,
    listTasks: () => scheduledTasks.list(),
    linkState: () => cloudLink.linkState(),
    listActiveShellIndex: () => orchestrator.listActiveShellIndex(),
    getThreadShell: orchestrator.getThreadShell,
  };
});

export function make(
  config: ServerConfig.ServerConfig["Service"],
  activity: Effect.Success<typeof readActivity>,
) {
  const isBusy = Effect.gen(function* () {
    if (config.tailscaleServeEnabled || (yield* activity.connectedSocketCount) > 0) return true;
    const [terminalCount, hasPreviews, deviceState, taskList, cloudState] = yield* Effect.all(
      [
        activity.terminalCount,
        activity.hasOpenPreviews,
        activity.deviceState,
        activity.listTasks(),
        activity.linkState(),
      ],
      { concurrency: "unbounded" },
    );
    if (
      terminalCount > 0 ||
      hasPreviews ||
      deviceState.sessions.length > 0 ||
      (deviceState.bootingDevices?.length ?? 0) > 0 ||
      taskList.tasks.some((task) => task.enabled && task.nextRunAt !== null) ||
      cloudState.linked ||
      cloudState.managedTunnelActive
    ) {
      return true;
    }

    // The index includes all unarchived history. Only hydrate candidates, and stop at the first
    // live run, pending request or unfinished background task.
    for (const entry of yield* activity.listActiveShellIndex()) {
      if (!entry.mayBeLive) continue;
      const shell = yield* activity.getThreadShell(entry.id);
      if (shell !== null && isLiveSubagentShell(shell)) return true;
    }
    return false;
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not read desktop idle activity; keeping the backend running.", {
        cause: Cause.pretty(cause),
      }).pipe(Effect.as(true)),
    ),
  );

  const awaitIdle = Effect.gen(function* () {
    const timeout = config.desktopIdleShutdownMs ?? 0;
    if (config.mode !== "desktop" || !config.desktopBootstrapToken || timeout <= 0) {
      return yield* Effect.never;
    }
    let idleSince: number | undefined;
    yield* Effect.gen(function* () {
      if (yield* isBusy) {
        idleSince = undefined;
        return false;
      }
      const now = yield* Clock.currentTimeMillis;
      idleSince ??= now;
      return now - idleSince >= timeout;
    }).pipe(Effect.repeat({ until: (done) => done, schedule: Schedule.spaced(POLL_INTERVAL) }));
  });

  return DesktopIdleShutdown.of({ awaitIdle });
}

export const layer = Layer.effect(
  DesktopIdleShutdown,
  Effect.gen(function* () {
    return make(yield* ServerConfig.ServerConfig, yield* readActivity);
  }),
);

export const run = Effect.gen(function* () {
  yield* (yield* DesktopIdleShutdown).awaitIdle;
  // NodeRuntime's default teardown reads this annotation after the server scope closes.
  // An unannotated user interrupt still wins with 130, and defects retain their own exit codes.
  return yield* Effect.failCause(
    Cause.annotate(
      Cause.interrupt(yield* Effect.fiberId),
      Context.make(Runtime.InterruptExitCode, SERVER_EXIT_CODE_IDLE_SHUTDOWN),
    ),
  );
});
