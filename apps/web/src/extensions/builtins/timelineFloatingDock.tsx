import { msg, T, useGT } from "gt-react";

import {
  isTimelineFloatingDockDefaultLayout,
  resetTimelineFloatingDockLayout,
  useTimelineFloatingDockStore,
} from "~/components/chat/TimelineFloatingDock";
import {
  BUILT_IN_FLOATING_PILL_CONFIG,
  TIMELINE_FLOATING_DOCK_SLOTS,
  orderDockSlotItems,
  resolveDockItemSlot,
  type BuiltInFloatingPillId,
  type FloatingPillPosition,
  type TimelineFloatingDockSlotDirection,
} from "~/components/chat/TimelineFloatingDock.logic";
import { Button } from "~/components/ui/button";
import type { ExtensionDefinition } from "../types";

const BUILT_IN_PILL_IDS = Object.keys(BUILT_IN_FLOATING_PILL_CONFIG) as BuiltInFloatingPillId[];

function SlotName(props: { readonly slot: FloatingPillPosition }) {
  if (props.slot === "left") return <T context="floating pill position">Left</T>;
  if (props.slot === "center") return <T context="floating pill position">Center</T>;
  return <T context="floating pill position">Right</T>;
}

function DirectionLabel(props: { readonly direction: TimelineFloatingDockSlotDirection }) {
  if (props.direction === "vertical") return <T context="dock stacking direction">Vertical</T>;
  return <T context="dock stacking direction">Horizontal</T>;
}

function TimelineFloatingDockControls() {
  const gt = useGT();
  const store = useTimelineFloatingDockStore();
  const isDefault = isTimelineFloatingDockDefaultLayout(store);

  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={isDefault}
      onClick={() => resetTimelineFloatingDockLayout()}
    >
      {gt`Reset layout`}
    </Button>
  );
}

function TimelineFloatingDockDetails() {
  const store = useTimelineFloatingDockStore();

  const knownIds = new Set<string>([...BUILT_IN_PILL_IDS, ...Object.keys(store.layout.itemSlots)]);
  const grouped: Record<FloatingPillPosition, Array<{ readonly id: string }>> = {
    left: [],
    center: [],
    right: [],
  };

  for (const id of knownIds) {
    const slot = resolveDockItemSlot({
      itemId: id,
      layout: store.layout,
      builtInSlots: store.builtInSlots,
    });
    grouped[slot].push({ id });
  }

  return (
    <div
      data-extension-dock-summary="true"
      className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground"
    >
      {TIMELINE_FLOATING_DOCK_SLOTS.map((slot) => {
        const ordered = orderDockSlotItems(grouped[slot], store.layout.slots[slot]);
        const direction = store.layout.slots[slot].direction;

        return (
          <span
            key={slot}
            data-dock-summary-slot={slot}
            data-dock-summary-direction={direction}
            className="inline-flex items-center gap-1"
          >
            <span className="font-medium text-foreground/85">
              <SlotName slot={slot} />:
            </span>
            <span className="font-mono text-2xs text-muted-foreground">
              {ordered.length > 0 ? (
                ordered.map((item) => item.id).join(", ")
              ) : (
                <T context="empty dock slot">Empty</T>
              )}
            </span>
            <span className="text-2xs text-muted-foreground/75">
              (<DirectionLabel direction={direction} />)
            </span>
          </span>
        );
      })}
    </div>
  );
}

export const timelineFloatingDockExtension: ExtensionDefinition = {
  id: "timeline.floating-dock",
  lifecycle: "always-on",
  scope: "device",
  title: msg("Timeline Floating Dock"),
  description: msg(
    "Manages the left, center, and right floating pill slots, stacking direction, and persisted layout at the bottom of the timeline.",
  ),
  provides: ["timeline.floating-dock.slot"],
  renderControls: TimelineFloatingDockControls,
  renderDetails: TimelineFloatingDockDetails,
};
