import { T, useGT } from "gt-react";

import { Button } from "../ui/button";
import {
  type FloatingPillPlacement,
  useFloatingPillPlacement,
  useFloatingPillPositionMenu,
} from "./FloatingPillPlacement";
import { TimelineFloatingDock } from "./TimelineFloatingDock";
import { isTouchOrPenPointer } from "./TimelineFloatingDock.logic";
import type { BottomBoundaryCollapseTarget } from "./useBottomBoundaryCollapse";

export function TimelineBottomCollapse({
  target,
  bottom,
  onCollapse,
  placement: externalPlacement,
  inDock,
}: {
  readonly target: BottomBoundaryCollapseTarget | null;
  readonly bottom?: number;
  readonly onCollapse: (id: string) => void;
  readonly placement?: FloatingPillPlacement | undefined;
  readonly inDock?: boolean;
}) {
  const gt = useGT();
  const internalPlacement = useFloatingPillPlacement("bottom-collapse");
  const placement = externalPlacement ?? internalPlacement;
  const { position, setPosition } = placement;
  const positionMenu = useFloatingPillPositionMenu(
    position,
    setPosition,
    undefined,
    placement.id ?? "bottom-collapse",
  );
  if (!target) return null;

  const ariaLabel = gt`Collapse ${{ label: target.label }}`;
  const item = (
    <div
      data-bottom-boundary-collapse="true"
      data-floating-pill-id="bottom-collapse"
      data-floating-pill-position={position}
      className="pointer-events-auto flex min-w-0 max-w-full items-center"
    >
      <Button
        type="button"
        aria-label={ariaLabel}
        aria-controls={target.bodyDomId}
        aria-expanded="true"
        data-bottom-collapse-target={target.id}
        data-floating-pill-trigger="bottom-collapse"
        data-floating-pill-position={position}
        onPointerDown={(event) => {
          if (!isTouchOrPenPointer(event.pointerType)) {
            event.preventDefault();
          }
          positionMenu.onPointerDown(event);
        }}
        onClick={() => onCollapse(target.id)}
        onContextMenu={positionMenu.onContextMenu}
        onKeyDown={positionMenu.onKeyDown}
        className="pointer-events-auto max-w-full [-webkit-touch-callout:none] select-none"
        size="xs"
        variant="glass"
      >
        <span aria-hidden="true">−</span>
        <span>
          <T>Collapse</T>
        </span>
        <span className="min-w-0 truncate text-muted-foreground">{target.label}</span>
      </Button>
      {positionMenu.menu}
    </div>
  );

  if (inDock) return item;

  return (
    <TimelineFloatingDock
      variant="overlay"
      bottom={bottom ?? 8}
      items={[
        {
          id: "bottom-collapse",
          position,
          dragLabel: ariaLabel,
          content: item,
        },
      ]}
    />
  );
}
