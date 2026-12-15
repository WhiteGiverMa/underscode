import { RunAttemptId } from "@t3tools/contracts";
import { describe, expect, it, onTestFinished } from "vite-plus/test";
import {
  attemptGroupDisclosureId,
  clearRememberedThreadDisclosureSnapshots,
  clearTimelineDisclosure,
  createTimelineDisclosureRuntime,
  createTimelineDisclosureState,
  expandTimelineDisclosuresForLocate,
  isRowLayoutDisclosureId,
  isTimelineDisclosureOpen,
  normalizeDisclosureNodeId,
  readThreadDisclosureSnapshot,
  rememberThreadDisclosureSnapshot,
  requestHopCardDisclosureId,
  requestHopFooterDisclosureId,
  requestTurnGroupDisclosureId,
  resetTimelineDisclosureForPolicyChange,
  restoreTimelineDisclosureState,
  sameTimelineDisclosureLayoutState,
  serializeTimelineDisclosureState,
  setTimelineDisclosure,
  toggleTimelineDisclosure,
  workEntryDisclosureId,
  workGroupDisclosureId,
} from "./timelineDisclosureStore";

describe("timelineDisclosureStore", () => {
  it.each(["attempt-group:a", "request-turn-group:r"])(
    "detects the first collapse after restoring %s even when the cached revision matches",
    (id) => {
      const cached = setTimelineDisclosure(createTimelineDisclosureState("grouped"), id, true);
      const restored = restoreTimelineDisclosureState(
        serializeTimelineDisclosureState(cached),
        "grouped",
      );
      expect(sameTimelineDisclosureLayoutState(cached, restored)).toBe(true);
      const collapsed = toggleTimelineDisclosure(restored, id, true);
      expect(collapsed.layoutRevision).toBe(cached.layoutRevision);
      expect(sameTimelineDisclosureLayoutState(cached, collapsed)).toBe(false);
      expect(
        sameTimelineDisclosureLayoutState(
          restored,
          setTimelineDisclosure(restored, "hop-card:c", true),
        ),
      ).toBe(true);
    },
  );

  it("normalizes prefixes and restricts layout revisions to attempt-group and request-turn-group", () => {
    expect(normalizeDisclosureNodeId("hop-turn-group:request-turn-group:run-1")).toBe(
      "request-turn-group:run-1",
    );
    expect(normalizeDisclosureNodeId("request-hop:hop-1")).toBe("hop-card:request-hop:hop-1");
    expect(normalizeDisclosureNodeId("hop-tool:tool-1")).toBe("work-entry:tool-1");
    expect(normalizeDisclosureNodeId("hop-thought:thought-1")).toBe("work-entry:thought-1");
    expect(normalizeDisclosureNodeId("raw-tool-id")).toBe("work-entry:raw-tool-id");

    expect(isRowLayoutDisclosureId("attempt-group:a-1")).toBe(true);
    expect(isRowLayoutDisclosureId("request-turn-group:run-1")).toBe(true);
    expect(isRowLayoutDisclosureId("work-group:block-1")).toBe(false);
    expect(isRowLayoutDisclosureId("work-entry:tool-1")).toBe(false);
    expect(isRowLayoutDisclosureId("hop-card:request-hop:1")).toBe(false);
    expect(isRowLayoutDisclosureId("hop-foot:request-hop:1")).toBe(false);

    const initial = createTimelineDisclosureState("sig-grouped");
    const afterWorkGroup = toggleTimelineDisclosure(
      initial,
      workGroupDisclosureId("block-1"),
      false,
    );
    expect(afterWorkGroup.layoutRevision).toBe(0);
    expect(sameTimelineDisclosureLayoutState(initial, afterWorkGroup)).toBe(true);

    const afterWorkEntry = setTimelineDisclosure(
      afterWorkGroup,
      workEntryDisclosureId("tool-1"),
      true,
    );
    expect(afterWorkEntry.layoutRevision).toBe(0);
    expect(setTimelineDisclosure(afterWorkEntry, workEntryDisclosureId("tool-1"), true)).toBe(
      afterWorkEntry,
    );

    const afterLayout = setTimelineDisclosure(
      afterWorkEntry,
      requestTurnGroupDisclosureId("run-1"),
      true,
    );
    expect(afterLayout.layoutRevision).toBe(1);
    expect(sameTimelineDisclosureLayoutState(afterWorkEntry, afterLayout)).toBe(false);

    const runtime = createTimelineDisclosureRuntime(initial);
    let notifications = 0;
    const unsubscribe = runtime.subscribe(() => {
      notifications += 1;
    });
    runtime.update((s) => setTimelineDisclosure(s, "work-entry:rt", true));
    runtime.publish();
    expect(notifications).toBe(1);
    expect(runtime.readOverride("work-entry:rt")).toBe(true);
    expect(runtime.getLayoutState()).toBe(initial);
    unsubscribe();
  });

  it("resets on policy change, expands locate targets, and caps remembered thread snapshots layout-first", () => {
    onTestFinished(() => {
      clearRememberedThreadDisclosureSnapshots();
    });

    const attempt1 = RunAttemptId.make("attempt-1");
    const attempt2 = RunAttemptId.make("attempt-2");
    let state = createTimelineDisclosureState("sig-grouped");
    for (const [nodeId, expanded] of [
      [attemptGroupDisclosureId(attempt1), true],
      [attemptGroupDisclosureId(attempt2), true],
      [workGroupDisclosureId("block-1"), false],
      [workEntryDisclosureId("shell-1"), true],
      [requestTurnGroupDisclosureId("run-2"), true],
      [requestHopCardDisclosureId("request-hop:2"), true],
      [requestHopFooterDisclosureId("request-hop:2"), true],
    ] as const) {
      state = setTimelineDisclosure(state, nodeId, expanded);
    }

    const capped = rememberThreadDisclosureSnapshot("env:thread-0", state, { maxOverrides: 4 });
    expect(capped.overrides).toEqual([
      ["attempt-group:attempt-1", true],
      ["attempt-group:attempt-2", true],
      ["request-turn-group:run-2", true],
      ["hop-foot:request-hop:2", true],
    ]);

    const restored = restoreTimelineDisclosureState(
      readThreadDisclosureSnapshot("env:thread-0"),
      "sig-grouped",
    );
    expect(isTimelineDisclosureOpen(restored, "attempt-group:attempt-1", false)).toBe(true);
    expect(
      restoreTimelineDisclosureState(serializeTimelineDisclosureState(state), "sig-full").overrides
        .size,
    ).toBe(0);

    const reset = resetTimelineDisclosureForPolicyChange(state, "sig-full");
    expect(reset.policySignature).toBe("sig-full");
    expect(reset.overrides.size).toBe(0);

    const located = expandTimelineDisclosuresForLocate(reset, [
      requestTurnGroupDisclosureId("run-9"),
      "work-entry:tool-9",
    ]);
    expect(isTimelineDisclosureOpen(located, "request-turn-group:run-9", false)).toBe(true);
    expect(isTimelineDisclosureOpen(located, "work-entry:tool-9", false)).toBe(true);

    const cleared = clearTimelineDisclosure(located, "work-entry:tool-9");
    expect(isTimelineDisclosureOpen(cleared, "work-entry:tool-9", false)).toBe(false);
  });
});
