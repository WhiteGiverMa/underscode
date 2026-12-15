import type {
  EnvironmentId,
  OrchestrationV2PendingBackgroundTask,
  ThreadId,
} from "@t3tools/contracts";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import { presentComposerBackgroundWork } from "@t3tools/client-runtime/state/thread-execution";
import { T, useMessages } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { BackgroundWorkDetailsContent } from "./BackgroundWorkDetails";
import {
  type FloatingPillPlacement,
  useFloatingPillPlacement,
  useFloatingPillPositionMenu,
} from "./FloatingPillPlacement";

export function ComposerBackgroundWorkPill(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>;
  readonly turnItems: ThreadStructure["turnItems"];
  readonly onOpenThread: (
    threadId: ThreadId,
    environmentId?: EnvironmentId,
    intent?: SideThreadOpenIntent,
  ) => void;
  readonly onLocateTimelineEntry?: ((entryId: string) => void) | undefined;
  readonly onStop: () => void;
  readonly canStop: boolean;
  readonly placement?: FloatingPillPlacement | undefined;
}) {
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const internalPlacement = useFloatingPillPlacement("background-work");
  const placement = props.placement ?? internalPlacement;
  const { position, setPosition } = placement;
  const presentation = presentComposerBackgroundWork(props.tasks, m);
  const positionMenu = useFloatingPillPositionMenu(
    position,
    setPosition,
    undefined,
    placement.id ?? "background-work",
  );
  if (presentation === null) return null;

  const popoverAlign = position === "left" ? "start" : position === "right" ? "end" : "center";

  return (
    <div
      data-floating-pill-id="background-work"
      data-floating-pill-position={position}
      className="pointer-events-auto flex min-w-0 max-w-full items-center"
    >
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="glass"
              size="sm-pill"
              className="max-w-full min-w-0 [-webkit-touch-callout:none] select-none"
              data-floating-pill-trigger="background-work"
            />
          }
          onPointerDown={positionMenu.onPointerDown}
          onContextMenu={positionMenu.onContextMenu}
          onKeyDown={positionMenu.onKeyDown}
        >
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full bg-info motion-safe:animate-pulse"
          />
          <span className="truncate">{presentation.title}</span>
          <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        </PopoverTrigger>
        <PopoverPopup
          side="top"
          sideOffset={8}
          align={popoverAlign}
          collisionAvoidance={{ side: "none", align: "shift" }}
          width="lg"
          padding="none"
          className="max-w-[calc(100vw-2rem)] overflow-hidden"
        >
          <div className="flex max-h-[min(28rem,calc(var(--available-height,60vh)-1rem))] flex-col">
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-3">
              <PopoverTitle>
                <T>Background work</T>
              </PopoverTitle>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {presentation.title}
              </span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <BackgroundWorkDetailsContent
                environmentId={props.environmentId}
                threadId={props.threadId}
                tasks={props.tasks}
                turnItems={props.turnItems}
                onOpenThread={props.onOpenThread}
                onLocateTimelineEntry={props.onLocateTimelineEntry}
                onLocated={() => setOpen(false)}
                lineLabel={undefined}
              />
            </div>
            <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border px-4 py-3">
              <p className="text-xs text-muted-foreground">
                <T>Stop interrupts the current turn and its background work.</T>
              </p>
              <Button size="sm" variant="outline" disabled={!props.canStop} onClick={props.onStop}>
                <T>Stop</T>
              </Button>
            </div>
          </div>
        </PopoverPopup>
      </Popover>
      {positionMenu.menu}
    </div>
  );
}
