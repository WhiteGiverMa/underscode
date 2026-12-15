import { DEFAULT_CLIENT_SETTINGS, TimelineBottomCollapse } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { msg, useGT, useMessages } from "gt-react";

import {
  setTimelineBottomCollapsePatch,
  TIMELINE_BOTTOM_COLLAPSE_LABELS,
} from "~/components/chat/transcriptSettings";
import { SettingResetButton } from "~/components/settings/settingsLayout";
import { Badge } from "~/components/ui/badge";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";
import type { ExtensionDefinition } from "../types";

const isTimelineBottomCollapse = Schema.is(TimelineBottomCollapse);

function TimelineBottomCollapseStatus() {
  const messages = useMessages();
  const mode = useClientSettings((settings) => settings.timelineBottomCollapse);
  const active = mode !== "off";

  return (
    <Badge size="sm" variant={active ? "info" : "secondary"} data-extension-status={mode}>
      {messages(TIMELINE_BOTTOM_COLLAPSE_LABELS[mode])}
    </Badge>
  );
}

function TimelineBottomCollapseControls() {
  const gt = useGT();
  const messages = useMessages();
  const mode = useClientSettings((settings) => settings.timelineBottomCollapse);
  const isCustomized = mode !== DEFAULT_CLIENT_SETTINGS.timelineBottomCollapse;

  return (
    <div className="flex w-full items-center justify-end gap-1.5 sm:w-auto">
      {isCustomized ? (
        <SettingResetButton
          ariaLabel={gt`Reset bottom boundary collapse to default`}
          onClick={() =>
            updateClientSettings({
              timelineBottomCollapse: DEFAULT_CLIENT_SETTINGS.timelineBottomCollapse,
            })
          }
        />
      ) : null}
      <Select
        value={mode}
        onValueChange={(value) => {
          if (isTimelineBottomCollapse(value)) {
            updateClientSettings(setTimelineBottomCollapsePatch(value));
          }
        }}
      >
        <SelectTrigger
          size="sm"
          className="w-full sm:w-40"
          aria-label={gt`Bottom Boundary Collapse`}
        >
          <SelectValue>{messages(TIMELINE_BOTTOM_COLLAPSE_LABELS[mode])}</SelectValue>
        </SelectTrigger>
        <SelectPopup align="end" alignItemWithTrigger={false}>
          {TimelineBottomCollapse.literals.map((value) => (
            <SelectItem key={value} value={value}>
              {messages(TIMELINE_BOTTOM_COLLAPSE_LABELS[value])}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

export const timelineBottomCollapseExtension: ExtensionDefinition = {
  id: "timeline.bottom-collapse",
  lifecycle: "configurable",
  scope: "device",
  title: msg("Bottom Boundary Collapse"),
  description: msg(
    "Shows a quick collapse pill in the floating dock when an expanded activity block spans past the bottom edge of the viewport.",
  ),
  provides: ["timeline.bottom-collapse.target"],
  uses: ["timeline.floating-dock.slot"],
  renderStatus: TimelineBottomCollapseStatus,
  renderControls: TimelineBottomCollapseControls,
};
