import { RunAttemptId, RunId } from "@t3tools/contracts";

import type { TimelineDisclosureState } from "../src/components/chat/timelineDisclosureStore";

export function deriveExpandedRunIdsFromDisclosureState(
  state: TimelineDisclosureState,
): ReadonlySet<RunId> {
  const result = new Set<RunId>();
  for (const [key, expanded] of state.overrides) {
    if (expanded && key.startsWith("turn-fold:")) {
      result.add(RunId.make(key.slice("turn-fold:".length)));
    }
  }
  return result;
}

export function deriveExpandedAttemptIdsFromDisclosureState(
  state: TimelineDisclosureState,
): ReadonlySet<RunAttemptId> {
  const result = new Set<RunAttemptId>();
  for (const [key, expanded] of state.overrides) {
    if (expanded && key.startsWith("attempt-group:")) {
      result.add(RunAttemptId.make(key.slice("attempt-group:".length)));
    }
  }
  return result;
}

export function deriveExpandedTurnGroupIdsFromDisclosureState(
  state: TimelineDisclosureState,
): ReadonlySet<string> {
  const result = new Set<string>();
  for (const [key, expanded] of state.overrides) {
    if (expanded && key.startsWith("request-turn-group:")) {
      result.add(key);
    }
  }
  return result;
}

export function deriveWorkGroupOverridesFromDisclosureState(
  state: TimelineDisclosureState,
): ReadonlyMap<string, boolean> {
  const result = new Map<string, boolean>();
  for (const [key, expanded] of state.overrides) {
    if (key.startsWith("work-group:")) {
      result.set(key, expanded);
    }
  }
  return result;
}
