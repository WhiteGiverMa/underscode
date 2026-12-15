import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_TIMELINE_COMMENTARY,
  DEFAULT_TIMELINE_PROCESS_MODE,
  TIMELINE_PROCESS_MODES,
  type ClientSettingsPatch,
  type TimelineBottomCollapse,
  type TimelineCommentaryMode,
  type TimelineProcessMode,
} from "@t3tools/contracts/settings";
import { msg, type Msg } from "gt-react";
import { resolveTimelineDetailPolicy, type TimelinePolicySettingsInput } from "./transcriptPolicy";

export const TIMELINE_PROCESS_MODE_LABELS: Readonly<Record<TimelineProcessMode, string | Msg>> = {
  grouped: msg("Grouped"),
  expanded: msg("Expanded"),
  full: msg("Full"),
};

export const TIMELINE_PROCESS_MODE_DESCRIPTIONS: Readonly<
  Record<TimelineProcessMode, string | Msg>
> = {
  grouped: msg("Group thinking and tool calls into collapsible activity blocks."),
  expanded: msg("Show thinking and tool calls inline with outputs collapsed."),
  full: msg("Show all activity inline with shell output, edits, and thinking expanded."),
};

export const TIMELINE_COMMENTARY_MODE_LABELS: Readonly<
  Record<TimelineCommentaryMode, string | Msg>
> = {
  visible: msg("Visible"),
  grouped: msg("Grouped"),
};

export const TIMELINE_BOTTOM_COLLAPSE_LABELS: Readonly<
  Record<TimelineBottomCollapse, string | Msg>
> = {
  off: msg({ context: "timeline bottom collapse mode" })`Off`,
  overflow: msg("Overflow"),
  always: msg("Always"),
};

export function isTimelineDetailCustomized(settings: TimelinePolicySettingsInput): boolean {
  const processMode = settings.timelineProcessMode ?? DEFAULT_TIMELINE_PROCESS_MODE;
  const commentary = settings.timelineCommentary ?? DEFAULT_TIMELINE_COMMENTARY;
  return (
    processMode !== DEFAULT_TIMELINE_PROCESS_MODE || commentary !== DEFAULT_TIMELINE_COMMENTARY
  );
}

export function selectTimelineProcessModePatch(mode: TimelineProcessMode): ClientSettingsPatch {
  return { timelineProcessMode: mode };
}

export function selectTimelineCommentaryPatch(mode: TimelineCommentaryMode): ClientSettingsPatch {
  return { timelineCommentary: mode };
}

export function resetTimelineDetailPatch(): ClientSettingsPatch {
  return {
    timelineProcessMode: DEFAULT_TIMELINE_PROCESS_MODE,
    timelineCommentary: DEFAULT_TIMELINE_COMMENTARY,
  };
}

export function cycleTimelineProcessMode(settings: TimelinePolicySettingsInput): {
  readonly nextMode: TimelineProcessMode;
  readonly patch: ClientSettingsPatch;
} {
  const policy = resolveTimelineDetailPolicy(settings);
  const currentIndex = TIMELINE_PROCESS_MODES.indexOf(policy.processMode);
  const nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % TIMELINE_PROCESS_MODES.length;
  const nextMode = TIMELINE_PROCESS_MODES[nextIndex]!;
  return {
    nextMode,
    patch: selectTimelineProcessModePatch(nextMode),
  };
}

export function toggleTimelineRequestCardsPatch(
  settings: Pick<TimelinePolicySettingsInput, "timelineRequestCards">,
): {
  readonly nextRequestCards: boolean;
  readonly patch: ClientSettingsPatch;
} {
  const current = settings.timelineRequestCards ?? DEFAULT_CLIENT_SETTINGS.timelineRequestCards;
  const nextRequestCards = !current;
  return {
    nextRequestCards,
    patch: { timelineRequestCards: nextRequestCards },
  };
}

export function setTimelineBottomCollapsePatch(mode: TimelineBottomCollapse): ClientSettingsPatch {
  return { timelineBottomCollapse: mode };
}
