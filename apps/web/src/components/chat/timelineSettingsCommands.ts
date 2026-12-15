import type { GT } from "gt-react";

import { getClientSettings, updateClientSettings } from "../../hooks/useSettings";
import type { MessageResolver } from "../../i18n/messages";
import { toastManager } from "../ui/toast";
import {
  cycleTimelineProcessMode,
  TIMELINE_PROCESS_MODE_LABELS,
  toggleTimelineRequestCardsPatch,
} from "./transcriptSettings";

export function applyTimelineDetailCycle(gt: GT, messages: MessageResolver): void {
  const { nextMode, patch } = cycleTimelineProcessMode(getClientSettings());
  void updateClientSettings(patch);
  const presetLabel = messages(TIMELINE_PROCESS_MODE_LABELS[nextMode]);
  toastManager.add({
    id: "timeline-detail-cycle",
    title: gt`Timeline detail: ${{ preset: presetLabel }}`,
    timeout: 1500,
  });
}

export function applyTimelineRequestCardsToggle(gt: GT): void {
  const { nextRequestCards, patch } = toggleTimelineRequestCardsPatch(getClientSettings());
  void updateClientSettings(patch);
  toastManager.add({
    id: "timeline-request-cards-toggle",
    title: nextRequestCards ? gt`Request cards: On` : gt`Request cards: Off`,
    timeout: 1500,
  });
}
