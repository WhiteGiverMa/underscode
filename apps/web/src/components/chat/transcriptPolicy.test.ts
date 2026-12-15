import { RunId, RuntimeRequestId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { TimelineEntry, WorkLogEntry } from "../../session-logic";
import {
  isCommentaryGrouped,
  isProcessContentDefaultCollapsed,
  isProcessGrouped,
  isWorkEntryPolicyDefaultExpanded,
  resolveTimelineDetailPolicy,
  resolveTimelineEntryPolicy,
  timelineDetailPolicySignature,
} from "./transcriptPolicy";
import {
  cycleTimelineProcessMode,
  isTimelineDetailCustomized,
  resetTimelineDetailPatch,
  selectTimelineCommentaryPatch,
  selectTimelineProcessModePatch,
} from "./transcriptSettings";

function makeWorkEntry(overrides: Partial<WorkLogEntry> = {}): WorkLogEntry {
  return {
    id: "work-1",
    createdAt: "2026-04-01T10:00:00.000Z",
    label: "Run command",
    tone: "tool",
    itemType: "command_execution",
    ...overrides,
  };
}

describe("transcriptPolicy (2-primitive model)", () => {
  it("defaults to grouped process mode, visible commentary, flat view, overflow bottom collapse", () => {
    const policy = resolveTimelineDetailPolicy({});
    expect(policy).toEqual({
      processMode: "grouped",
      commentary: "visible",
      requestCards: false,
      bottomCollapse: "overflow",
    });
    expect(isProcessGrouped(policy)).toBe(true);
    expect(isProcessContentDefaultCollapsed(policy)).toBe(true);
    expect(isCommentaryGrouped(policy)).toBe(false);
    expect(timelineDetailPolicySignature(policy)).toBe("grouped:visible:flat");
  });

  it("maps grouped / expanded / full cleanly to group and collapse primitives", () => {
    const cmdEntry: TimelineEntry = {
      kind: "work",
      id: "work-cmd",
      createdAt: "2026-04-01T10:00:00.000Z",
      entry: makeWorkEntry(),
    };
    const grouped = resolveTimelineDetailPolicy({ timelineProcessMode: "grouped" });
    const expanded = resolveTimelineDetailPolicy({ timelineProcessMode: "expanded" });
    const full = resolveTimelineDetailPolicy({ timelineProcessMode: "full" });

    expect(resolveTimelineEntryPolicy(grouped, cmdEntry)).toEqual({
      grouped: true,
      collapsed: true,
      pinnedBySafetyInvariant: false,
    });
    expect(resolveTimelineEntryPolicy(expanded, cmdEntry)).toEqual({
      grouped: false,
      collapsed: true,
      pinnedBySafetyInvariant: false,
    });
    expect(resolveTimelineEntryPolicy(full, cmdEntry)).toEqual({
      grouped: false,
      collapsed: false,
      pinnedBySafetyInvariant: false,
    });

    expect(isWorkEntryPolicyDefaultExpanded(cmdEntry.entry, grouped)).toBe(false);
    expect(isWorkEntryPolicyDefaultExpanded(cmdEntry.entry, expanded)).toBe(false);
    expect(isWorkEntryPolicyDefaultExpanded(cmdEntry.entry, full)).toBe(true);
  });

  it("always keeps subagents ungrouped and safety-required items ungrouped", () => {
    const grouped = resolveTimelineDetailPolicy({ timelineProcessMode: "grouped" });
    const subagentWork: TimelineEntry = {
      kind: "work",
      id: "work-sub",
      createdAt: "2026-04-01T10:00:00.000Z",
      entry: makeWorkEntry({ itemType: "subagent" }),
    };
    expect(resolveTimelineEntryPolicy(grouped, subagentWork)).toEqual({
      grouped: false,
      collapsed: false,
      pinnedBySafetyInvariant: false,
    });

    const pendingApproval: TimelineEntry = {
      kind: "work",
      id: "work-approval",
      createdAt: "2026-04-01T10:00:00.000Z",
      entry: makeWorkEntry({
        itemType: "approval_request",
        toolLifecycleStatus: "inProgress",
      }),
    };
    expect(
      resolveTimelineEntryPolicy(grouped, pendingApproval, {
        pendingApprovalRequestIds: new Set([RuntimeRequestId.make("req-1")]),
      }),
    ).toMatchObject({ grouped: false, pinnedBySafetyInvariant: true });

    const errorWork: TimelineEntry = {
      kind: "work",
      id: "work-err",
      createdAt: "2026-04-01T10:00:00.000Z",
      entry: makeWorkEntry({ tone: "error", itemType: "error" }),
    };
    expect(resolveTimelineEntryPolicy(grouped, errorWork)).toMatchObject({
      grouped: false,
      pinnedBySafetyInvariant: true,
    });
  });

  it("groups commentary only when both processMode and commentary are grouped", () => {
    const commentaryEntry: TimelineEntry = {
      kind: "message",
      id: "msg-c1",
      createdAt: "2026-04-01T10:00:00.000Z",
      message: {
        id: "m1" as never,
        role: "assistant",
        text: "Checking files...",
        createdAt: "2026-04-01T10:00:00.000Z",
        updatedAt: "2026-04-01T10:00:00.000Z",
        streaming: false,
        runId: RunId.make("run-1"),
      },
    };
    const groupedVisible = resolveTimelineDetailPolicy({
      timelineProcessMode: "grouped",
      timelineCommentary: "visible",
    });
    const groupedGrouped = resolveTimelineDetailPolicy({
      timelineProcessMode: "grouped",
      timelineCommentary: "grouped",
    });
    const expandedGrouped = resolveTimelineDetailPolicy({
      timelineProcessMode: "expanded",
      timelineCommentary: "grouped",
    });

    expect(resolveTimelineEntryPolicy(groupedVisible, commentaryEntry).grouped).toBe(false);
    expect(resolveTimelineEntryPolicy(groupedGrouped, commentaryEntry).grouped).toBe(true);
    expect(resolveTimelineEntryPolicy(expandedGrouped, commentaryEntry).grouped).toBe(false);
  });

  it("cycles process modes in order grouped -> expanded -> full -> grouped", () => {
    let settings = {};
    expect(isTimelineDetailCustomized(settings)).toBe(false);

    const step1 = cycleTimelineProcessMode(settings);
    expect(step1.nextMode).toBe("expanded");
    settings = { ...settings, ...step1.patch };
    expect(isTimelineDetailCustomized(settings)).toBe(true);

    const step2 = cycleTimelineProcessMode(settings);
    expect(step2.nextMode).toBe("full");
    settings = { ...settings, ...step2.patch };

    const step3 = cycleTimelineProcessMode(settings);
    expect(step3.nextMode).toBe("grouped");
    settings = { ...settings, ...step3.patch };
    expect(isTimelineDetailCustomized(settings)).toBe(false);

    settings = { ...settings, ...selectTimelineCommentaryPatch("grouped") };
    expect(isTimelineDetailCustomized(settings)).toBe(true);

    settings = {
      ...settings,
      ...selectTimelineProcessModePatch("full"),
      ...resetTimelineDetailPatch(),
    };
    expect(isTimelineDetailCustomized(settings)).toBe(false);
  });
});
