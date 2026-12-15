import { toServerClock } from "@t3tools/client-runtime/clock";
import type { EnvironmentId } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { type M, mSource, msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";

export function formatWorkGroupDuration(
  durationMs: number | undefined,
  resolve: MessageResolver = mSource,
): string | null {
  if (durationMs === undefined || !Number.isFinite(durationMs)) return null;
  const elapsedSeconds = Math.floor(durationMs / 1_000);
  if (elapsedSeconds < 1) return null;
  if (elapsedSeconds < 60) {
    return resolve(msg`${{ seconds: elapsedSeconds }}s`);
  }
  return formatDuration(elapsedSeconds * 1_000, resolve);
}

export function formatLiveWorkGroupDurationNow(
  startIso: string,
  environmentId: EnvironmentId,
  nowMs = Date.now(),
  resolve: MessageResolver = mSource,
): string {
  const startedAtMs = Date.parse(startIso);
  if (!Number.isFinite(startedAtMs)) return "";
  const formatted = formatWorkGroupDuration(
    toServerClock(environmentId, nowMs) - startedAtMs,
    resolve,
  );
  return formatted === null ? "" : ` · ${formatted}`;
}

export function formatWorkingTimerNow(
  startIso: string,
  environmentId: EnvironmentId,
  m: M,
): string {
  const startedAtMs = Date.parse(startIso);
  if (!Number.isFinite(startedAtMs)) {
    return m(msg`${{ seconds: 0 }}s`);
  }

  const elapsedSeconds = Math.max(
    0,
    Math.floor((toServerClock(environmentId, Date.now()) - startedAtMs) / 1000),
  );
  if (elapsedSeconds < 60) {
    return m(msg`${{ seconds: elapsedSeconds }}s`);
  }

  return formatDuration(elapsedSeconds * 1_000, m);
}
