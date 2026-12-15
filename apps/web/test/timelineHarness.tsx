import { EnvironmentId } from "@t3tools/contracts";
import {
  DEFAULT_CLIENT_SETTINGS,
  type ClientSettings,
  type TimelineBottomCollapse,
  type TimelineCommentaryMode,
  type TimelineProcessMode,
  type ToolCallVisibility,
} from "@t3tools/contracts/settings";
import { type LegendListRef } from "@legendapp/list/react";
import { createRef, type ComponentProps } from "react";
import { onTestFinished, vi } from "vite-plus/test";

import { FLOATING_PILL_POSITION_STORAGE_KEYS } from "../src/components/chat/FloatingPillPlacement";
import { MessagesTimeline } from "../src/components/chat/MessagesTimeline";
import { __setClientSettingsForTests } from "../src/hooks/useSettings";
import { act } from "./render";

export type TimelineProps = ComponentProps<typeof MessagesTimeline>;
export type TimelinePropsFixture = Omit<TimelineProps, "timelineEntries">;

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");

/**
 * The props all three timeline browser suites pass. Optional callbacks are left out on
 * purpose: the suites that pass them add them through `overrides`, and defaulting them
 * could surface UI the other suites assert against.
 */
export function makeTimelinePropsFixture(
  overrides: Partial<TimelinePropsFixture> = {},
): TimelinePropsFixture {
  return {
    isWorking: false,
    listRef: createRef<LegendListRef | null>(),
    latestRun: null,
    turnDiffSummaries: [],
    runs: [],
    routeThreadKey: `environment-local:thread-${Math.random().toString(36).slice(2)}`,
    onOpenThread: () => {},
    onForkFromRun: async () => {},
    supportsConversationRollback: false,
    onRevertToTurnCount: () => {},
    isRevertingCheckpoint: false,
    onImageExpand: () => {},
    activeThreadEnvironmentId: ENVIRONMENT_ID,
    markdownCwd: undefined,
    resolvedTheme: "light",
    timestampFormat: "locale",
    workspaceRoot: undefined,
    anchorMessageId: null,
    onAnchorReady: () => {},
    onAnchorSizeChanged: () => {},
    contentInsetEndAdjustment: 0,
    emptyPlaceholderInset: 0,
    liveFollowEnabled: true,
    onIsAtEndChange: () => {},
    ...overrides,
  };
}

export interface TimelineTestSettingsPatch {
  readonly processMode?: TimelineProcessMode;
  readonly commentary?: TimelineCommentaryMode;
  readonly preset?:
    | TimelineProcessMode
    | "compact"
    | "detailed"
    | "everything"
    | "quiet"
    | "text-only";
  readonly overrides?: {
    readonly commentary?: { readonly grouped?: boolean; readonly visible?: boolean };
  };
  readonly requestCards?: boolean;
  readonly toolCallVisibility?: ToolCallVisibility;
  readonly bottomCollapse?: TimelineBottomCollapse;
  readonly settings?: Partial<ClientSettings>;
}

function mapTestProcessMode(patch: TimelineTestSettingsPatch): TimelineProcessMode {
  if (patch.processMode !== undefined) return patch.processMode;
  if (patch.preset === "full" || patch.preset === "everything") return "full";
  if (patch.preset === "expanded" || patch.preset === "detailed") return "expanded";
  return "grouped";
}

/** Reset client settings to one mode, leaving unmentioned keys at their defaults. */
export function setTimelineTestSettings(patch: TimelineTestSettingsPatch): void {
  const commentary: TimelineCommentaryMode =
    patch.commentary ?? (patch.overrides?.commentary?.grouped === true ? "grouped" : "visible");
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    timelineProcessMode: mapTestProcessMode(patch),
    timelineCommentary: commentary,
    timelineRequestCards: patch.requestCards ?? DEFAULT_CLIENT_SETTINGS.timelineRequestCards,
    ...(patch.toolCallVisibility === undefined
      ? {}
      : { toolCallVisibility: patch.toolCallVisibility }),
    ...(patch.bottomCollapse === undefined ? {} : { timelineBottomCollapse: patch.bottomCollapse }),
    ...patch.settings,
  });
}

export async function rightClick(element: HTMLElement): Promise<void> {
  const rect = element.getBoundingClientRect();
  await act(async () => {
    element.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + 8,
        clientY: rect.top + 8,
      }),
    );
  });
}

export function resetFloatingPillPositions(
  keys: ReadonlyArray<string> = Object.values(FLOATING_PILL_POSITION_STORAGE_KEYS),
): void {
  for (const key of keys) {
    localStorage.removeItem(key);
  }
}

/** A mounted timeline row with a spied `scrollIntoView`, removed when the test finishes. */
export function mountTimelineRow(rowId: string): {
  readonly row: HTMLDivElement;
  readonly scrollIntoView: ReturnType<typeof vi.fn>;
} {
  const row = document.createElement("div");
  row.dataset.timelineRowId = rowId;
  const scrollIntoView = vi.fn();
  row.scrollIntoView = scrollIntoView;
  document.body.append(row);
  onTestFinished(() => row.remove());
  return { row, scrollIntoView };
}

/** Opens every request-turn fold and request-hop summary, optionally the usage footers too. */
export async function expandRequestCardDisclosures(
  container: HTMLElement,
  options: { readonly footer?: boolean } = {},
): Promise<void> {
  for (const fold of container.querySelectorAll<HTMLButtonElement>(".request-turn-fold-bar")) {
    if (fold.getAttribute("aria-expanded") === "false") {
      await act(async () => fold.click());
    }
  }
  for (const summary of container.querySelectorAll<HTMLButtonElement>(".request-hop-summary-bar")) {
    if (summary.getAttribute("aria-expanded") === "false") {
      await act(async () => summary.click());
    }
  }
  if (options.footer === true) {
    for (const footer of container.querySelectorAll<HTMLButtonElement>(".request-hop-foot-row")) {
      if (footer.getAttribute("aria-expanded") === "false") {
        await act(async () => footer.click());
      }
    }
  }
}
