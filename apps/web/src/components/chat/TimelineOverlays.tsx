import { T, useGT } from "gt-react";
import { ChevronDownIcon, PaperclipIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import {
  type FloatingPillPlacement,
  type FloatingPillPosition,
  useFloatingPillPlacement,
  useFloatingPillPositionMenu,
  useScrollToEndButtonStyle,
} from "./FloatingPillPlacement";
import { isTouchOrPenPointer } from "./TimelineFloatingDock.logic";

const STANDALONE_JUSTIFY: Record<FloatingPillPosition, string> = {
  left: "justify-start",
  center: "justify-center",
  right: "justify-end",
};

export function WorkspaceFileDropOverlay() {
  return (
    <div
      className="pointer-events-none absolute inset-2 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary/60 bg-primary/[0.035]"
      data-chat-workspace-drop-overlay="true"
    >
      <div
        role="status"
        className="flex items-center gap-2 rounded-full border border-primary/25 bg-background/95 px-4 py-2.5 text-sm font-medium text-foreground shadow-lg"
      >
        <PaperclipIcon className="size-4 text-primary" aria-hidden="true" />
        <T>Drop files to attach</T>
      </div>
    </div>
  );
}

/**
 * Sits `bottom` pixels up, clear of the composer and its attached banners. The summary names
 * what waits at the end of the timeline, which is out of view while it shows.
 */
export function ScrollToEndButton(props: {
  readonly bottom?: number;
  readonly summary: string | null;
  readonly onScrollToEnd: () => void;
  readonly placement?: FloatingPillPlacement | undefined;
  readonly inDock?: boolean;
}) {
  const gt = useGT();
  const internalPlacement = useFloatingPillPlacement("scroll-to-end");
  const placement = props.placement ?? internalPlacement;
  const { position, setPosition } = placement;
  const [style, setStyle] = useScrollToEndButtonStyle();
  const positionMenu = useFloatingPillPositionMenu(
    position,
    setPosition,
    {
      value: style,
      onValueChange: setStyle,
    },
    placement.id ?? "scroll-to-end",
  );
  const label = gt`Scroll to end`;
  const compact = style === "compact";

  const item = (
    <div
      data-floating-pill-id="scroll-to-end"
      data-floating-pill-position={position}
      data-scroll-to-end-style={style}
      className="pointer-events-auto flex min-w-0 max-w-full items-center"
    >
      <Button
        data-scroll-to-end="true"
        data-floating-pill-trigger="scroll-to-end"
        data-floating-pill-position={position}
        data-scroll-to-end-style={style}
        aria-label={label}
        title={label}
        onPointerDown={(event) => {
          if (!isTouchOrPenPointer(event.pointerType)) {
            event.preventDefault();
          }
          positionMenu.onPointerDown(event);
        }}
        onClick={props.onScrollToEnd}
        onContextMenu={positionMenu.onContextMenu}
        onKeyDown={positionMenu.onKeyDown}
        className="pointer-events-auto [-webkit-touch-callout:none] select-none"
        size={compact ? "icon-compact" : "xs"}
        variant={compact ? "glass-compact" : "glass"}
      >
        {compact ? (
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden="true"
            className="size-4"
          >
            <path
              d="M12.3333 8.66665L8 13L3.66667 8.66665M8 12.6667V2.83332"
              stroke="currentColor"
              strokeLinecap="square"
            />
          </svg>
        ) : (
          <>
            <ChevronDownIcon aria-hidden="true" className="size-3.5" />
            <T>Scroll to end</T>
            {props.summary === null ? null : (
              <span className="text-muted-foreground">
                <span aria-hidden>· </span>
                {props.summary}
              </span>
            )}
          </>
        )}
      </Button>
      {positionMenu.menu}
    </div>
  );

  if (props.inDock) return item;

  return (
    <div
      data-floating-pill-wrapper="scroll-to-end"
      className="chat-scroll-to-bottom pointer-events-none absolute z-30 flex px-3 py-1.5 sm:px-12"
      style={{ bottom: props.bottom ?? 4 }}
    >
      <div
        data-scroll-to-end-alignment
        className={cn(
          "mx-auto flex w-full min-w-0 max-w-(--chat-content-max-width) px-2",
          STANDALONE_JUSTIFY[position],
        )}
      >
        {item}
      </div>
    </div>
  );
}
