import type { RunAttemptId } from "@t3tools/contracts";

export const TIMELINE_DISCLOSURE_SNAPSHOT_VERSION = 1 as const;

export interface TimelineDisclosureSnapshot {
  readonly version: typeof TIMELINE_DISCLOSURE_SNAPSHOT_VERSION;
  readonly policySignature: string;
  readonly overrides: ReadonlyArray<readonly [string, boolean]>;
}

export interface TimelineDisclosureState {
  readonly policySignature: string;
  readonly overrides: ReadonlyMap<string, boolean>;
  readonly layoutRevision: number;
}

const KNOWN_DISCLOSURE_PREFIXES = [
  "attempt-group:",
  "request-turn-group:",
  "work-group:",
  "work-entry:",
  "hop-card:",
  "hop-foot:",
] as const;

export function attemptGroupDisclosureId(attemptId: RunAttemptId): string {
  return `attempt-group:${attemptId}`;
}

export function workGroupDisclosureId(groupId: string): string {
  return groupId.startsWith("work-group:") ? groupId : `work-group:${groupId}`;
}

export function workEntryDisclosureId(entryId: string): string {
  return entryId.startsWith("work-entry:") ? entryId : `work-entry:${entryId}`;
}

export function requestTurnGroupDisclosureId(groupId: string): string {
  return groupId.startsWith("request-turn-group:") ? groupId : `request-turn-group:${groupId}`;
}

export function requestHopCardDisclosureId(hopId: string): string {
  return hopId.startsWith("hop-card:") ? hopId : `hop-card:${hopId}`;
}

export function requestHopFooterDisclosureId(hopId: string): string {
  return hopId.startsWith("hop-foot:") ? hopId : `hop-foot:${hopId}`;
}

export function normalizeDisclosureNodeId(rawId: string): string {
  if (rawId.startsWith("hop-turn-group:")) {
    return rawId.slice("hop-turn-group:".length);
  }
  if (rawId.startsWith("request-hop:")) {
    return requestHopCardDisclosureId(rawId);
  }
  if (rawId.startsWith("hop-tool:")) {
    return workEntryDisclosureId(rawId.slice("hop-tool:".length));
  }
  if (rawId.startsWith("hop-thought:")) {
    return workEntryDisclosureId(rawId.slice("hop-thought:".length));
  }
  for (const prefix of KNOWN_DISCLOSURE_PREFIXES) {
    if (rawId.startsWith(prefix)) return rawId;
  }
  return workEntryDisclosureId(rawId);
}

/** Only disclosures that add or remove outer LegendList rows affect layout projection. */
export function isRowLayoutDisclosureId(nodeId: string): boolean {
  return (
    nodeId.startsWith("attempt-group:") ||
    nodeId.startsWith("request-turn-group:") ||
    nodeId.startsWith("work-group:agents:") ||
    nodeId.startsWith("work-group:collapsed-work:")
  );
}

export function createTimelineDisclosureState(
  policySignature = "default",
  initialOverrides?: Iterable<readonly [string, boolean]>,
): TimelineDisclosureState {
  const overrides = new Map<string, boolean>();
  if (initialOverrides) {
    for (const [rawId, expanded] of initialOverrides) {
      overrides.set(normalizeDisclosureNodeId(rawId), expanded);
    }
  }
  return {
    policySignature,
    overrides,
    layoutRevision: 0,
  };
}

export function isTimelineDisclosureOpen(
  state: TimelineDisclosureState | undefined,
  rawNodeId: string,
  defaultExpanded: boolean,
): boolean {
  if (state === undefined) return defaultExpanded;
  const override = state.overrides.get(normalizeDisclosureNodeId(rawNodeId));
  return override ?? defaultExpanded;
}

export function setTimelineDisclosure(
  state: TimelineDisclosureState,
  rawNodeId: string,
  expanded: boolean,
): TimelineDisclosureState {
  const nodeId = normalizeDisclosureNodeId(rawNodeId);
  if (state.overrides.get(nodeId) === expanded) return state;
  const overrides = new Map(state.overrides);
  overrides.delete(nodeId);
  overrides.set(nodeId, expanded);
  return {
    policySignature: state.policySignature,
    overrides,
    layoutRevision: state.layoutRevision + (isRowLayoutDisclosureId(nodeId) ? 1 : 0),
  };
}

export function toggleTimelineDisclosure(
  state: TimelineDisclosureState,
  rawNodeId: string,
  currentExpanded: boolean,
): TimelineDisclosureState {
  return setTimelineDisclosure(state, rawNodeId, !currentExpanded);
}

export function clearTimelineDisclosure(
  state: TimelineDisclosureState,
  rawNodeId: string,
): TimelineDisclosureState {
  const nodeId = normalizeDisclosureNodeId(rawNodeId);
  if (!state.overrides.has(nodeId)) return state;
  const overrides = new Map(state.overrides);
  overrides.delete(nodeId);
  return {
    policySignature: state.policySignature,
    overrides,
    layoutRevision: state.layoutRevision + (isRowLayoutDisclosureId(nodeId) ? 1 : 0),
  };
}

export function resetTimelineDisclosureForPolicyChange(
  state: TimelineDisclosureState,
  nextPolicySignature: string,
): TimelineDisclosureState {
  if (state.policySignature === nextPolicySignature) return state;
  if (state.overrides.size === 0) {
    return { ...state, policySignature: nextPolicySignature };
  }
  return {
    policySignature: nextPolicySignature,
    overrides: new Map(),
    layoutRevision: state.layoutRevision + 1,
  };
}

export function expandTimelineDisclosuresForLocate(
  state: TimelineDisclosureState,
  rawNodeIds: Iterable<string>,
): TimelineDisclosureState {
  let overrides: Map<string, boolean> | null = null;
  let layoutChanged = false;
  for (const rawId of rawNodeIds) {
    const nodeId = normalizeDisclosureNodeId(rawId);
    const current = (overrides ?? state.overrides).get(nodeId);
    if (current === true) continue;
    overrides ??= new Map(state.overrides);
    overrides.delete(nodeId);
    overrides.set(nodeId, true);
    if (isRowLayoutDisclosureId(nodeId)) layoutChanged = true;
  }
  if (overrides === null) return state;
  return {
    policySignature: state.policySignature,
    overrides,
    layoutRevision: state.layoutRevision + (layoutChanged ? 1 : 0),
  };
}

export function sameTimelineDisclosureLayoutState(
  left: TimelineDisclosureState | undefined,
  right: TimelineDisclosureState | undefined,
): boolean {
  if (left === right) return true;
  const leftSig = left?.policySignature ?? "default";
  const rightSig = right?.policySignature ?? "default";
  if (leftSig !== rightSig) return false;
  // Restoring a thread starts its revision counter over. Only a shared map proves identity.
  if (left?.overrides === right?.overrides) return true;
  let leftCount = 0;
  if (left) {
    for (const [k, v] of left.overrides) {
      if (!isRowLayoutDisclosureId(k)) continue;
      if (right?.overrides.get(k) !== v) return false;
      leftCount += 1;
    }
  }
  let rightCount = 0;
  if (right) {
    for (const k of right.overrides.keys()) {
      if (isRowLayoutDisclosureId(k)) rightCount += 1;
    }
  }
  return leftCount === rightCount;
}

export function serializeTimelineDisclosureState(
  state: TimelineDisclosureState,
): TimelineDisclosureSnapshot {
  return {
    version: TIMELINE_DISCLOSURE_SNAPSHOT_VERSION,
    policySignature: state.policySignature,
    overrides: [...state.overrides.entries()],
  };
}

export function restoreTimelineDisclosureState(
  snapshot: TimelineDisclosureSnapshot | null | undefined,
  currentPolicySignature: string,
): TimelineDisclosureState {
  if (
    !snapshot ||
    snapshot.version !== TIMELINE_DISCLOSURE_SNAPSHOT_VERSION ||
    snapshot.policySignature !== currentPolicySignature
  ) {
    return createTimelineDisclosureState(currentPolicySignature);
  }
  return createTimelineDisclosureState(currentPolicySignature, snapshot.overrides);
}

export interface TimelineDisclosureRuntime {
  readonly subscribe: (onChange: () => void) => () => void;
  readonly readOverride: (normalizedNodeId: string) => boolean | undefined;
  readonly getPolicySignature: () => string;
  readonly getState: () => TimelineDisclosureState;
  readonly getLayoutState: () => TimelineDisclosureState;
  readonly update: (mutate: (current: TimelineDisclosureState) => TimelineDisclosureState) => void;
  readonly publish: () => void;
}

export function createTimelineDisclosureRuntime(
  initial: TimelineDisclosureState,
): TimelineDisclosureRuntime {
  let state = initial;
  let layoutState = initial;
  const listeners = new Set<() => void>();
  return {
    subscribe(onChange) {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    readOverride: (normalizedNodeId) => state.overrides.get(normalizedNodeId),
    getPolicySignature: () => state.policySignature,
    getState: () => state,
    getLayoutState: () => layoutState,
    update(mutate) {
      const next = mutate(state);
      if (next === state) return;
      state = next;
      if (
        next.layoutRevision !== layoutState.layoutRevision ||
        next.policySignature !== layoutState.policySignature
      ) {
        layoutState = next;
      }
    },
    publish() {
      for (const listener of listeners) listener();
    },
  };
}

const rememberedThreadDisclosures = new Map<string, TimelineDisclosureSnapshot>();
const MAX_REMEMBERED_THREAD_DISCLOSURES = 100;
export const MAX_INACTIVE_THREAD_DISCLOSURE_OVERRIDES = 512;

function capTimelineDisclosureSnapshot(
  snapshot: TimelineDisclosureSnapshot,
  maxOverrides: number,
): TimelineDisclosureSnapshot {
  if (snapshot.overrides.length <= maxOverrides) return snapshot;
  if (maxOverrides <= 0) return { ...snapshot, overrides: [] };
  const layout = snapshot.overrides.filter(([key]) => isRowLayoutDisclosureId(key));
  const nonLayout = snapshot.overrides.filter(([key]) => !isRowLayoutDisclosureId(key));
  const kept = layout.slice(-maxOverrides);
  const remaining = maxOverrides - kept.length;
  if (remaining > 0) kept.push(...nonLayout.slice(-remaining));
  const keptKeys = new Set(kept.map(([key]) => key));
  return {
    ...snapshot,
    overrides: snapshot.overrides.filter(([key]) => keptKeys.has(key)),
  };
}

export function rememberThreadDisclosureSnapshot(
  threadKey: string,
  state: TimelineDisclosureState,
  options?: { readonly maxOverrides?: number },
): TimelineDisclosureSnapshot {
  const serialized = serializeTimelineDisclosureState(state);
  const snapshot =
    options?.maxOverrides === undefined
      ? serialized
      : capTimelineDisclosureSnapshot(serialized, options.maxOverrides);
  rememberedThreadDisclosures.delete(threadKey);
  rememberedThreadDisclosures.set(threadKey, snapshot);
  if (rememberedThreadDisclosures.size > MAX_REMEMBERED_THREAD_DISCLOSURES) {
    const oldest = rememberedThreadDisclosures.keys().next().value;
    if (oldest !== undefined) {
      rememberedThreadDisclosures.delete(oldest);
    }
  }
  return snapshot;
}

export function readThreadDisclosureSnapshot(
  threadKey: string,
): TimelineDisclosureSnapshot | undefined {
  const existing = rememberedThreadDisclosures.get(threadKey);
  if (existing !== undefined) {
    rememberedThreadDisclosures.delete(threadKey);
    rememberedThreadDisclosures.set(threadKey, existing);
  }
  return existing;
}

export function clearRememberedThreadDisclosureSnapshots(): void {
  rememberedThreadDisclosures.clear();
}
