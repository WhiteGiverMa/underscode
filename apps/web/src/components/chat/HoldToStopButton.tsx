import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { T } from "gt-react";

import { DEFAULT_HOLD_ACTION_DURATION_MS, useHoldAction } from "~/hooks/useHoldAction";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";

// JSX in a destructuring default bails the React Compiler out of this component.
const defaultRender = <Button variant="ghost-destructive" size="xs" />;

const progressRectProps = {
  x: 1,
  y: 1,
  width: "calc(100% - 2px)",
  height: "calc(100% - 2px)",
  rx: "calc(var(--control-radius, var(--radius-md)) - 1px)",
  pathLength: "100",
  fill: "none",
  stroke: "currentColor",
  vectorEffect: "non-scaling-stroke",
} as const;

export function HoldToStopButton({
  onStop,
  holdDurationMs = DEFAULT_HOLD_ACTION_DURATION_MS,
  render,
  children,
  className,
  ...props
}: Omit<useRender.ComponentProps<"button">, "onClick"> & {
  readonly onStop: () => void;
  readonly holdDurationMs?: number;
}) {
  const hold = useHoldAction({ onHold: onStop, durationMs: holdDurationMs });
  const active = hold.phase !== "idle";
  const progress = active ? 100 : 0;
  const transitionStyle = {
    transitionProperty: "stroke-dashoffset",
    transitionDuration: hold.phase === "holding" ? `${holdDurationMs}ms` : "160ms",
    transitionTimingFunction: hold.phase === "holding" ? "linear" : "ease-out",
  } as const;
  const defaultProps = {
    ...hold.props,
    className: cn("relative", className),
    "data-hold-state": hold.phase,
  };

  return useRender({
    defaultTagName: "button",
    render: render === undefined ? defaultRender : render,
    props: {
      ...mergeProps<"button">(defaultProps, props),
      children: (
        <>
          {children}
          <svg
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute -inset-px z-10 !mx-0 size-[calc(100%+2px)] overflow-visible transition-opacity duration-150 motion-reduce:transition-none",
              active ? "opacity-100" : "opacity-0",
            )}
            data-slot="hold-to-stop-progress"
          >
            <rect {...progressRectProps} strokeWidth="1.5" className="text-destructive/20" />
            <rect
              {...progressRectProps}
              strokeWidth="1.5"
              strokeDasharray="100 100"
              strokeDashoffset={100 - progress}
              className="text-destructive"
              data-slot="hold-to-stop-progress-fill"
              style={transitionStyle}
            />
            <rect
              {...progressRectProps}
              strokeWidth="2.25"
              strokeLinecap="round"
              strokeDasharray="16 84"
              strokeDashoffset={16 - progress}
              className="text-destructive drop-shadow-sm motion-reduce:hidden"
              data-slot="hold-to-stop-progress-knight"
              style={transitionStyle}
            />
          </svg>
          <span
            role="status"
            aria-atomic="true"
            aria-live="polite"
            className={
              hold.hintVisible
                ? "pointer-events-none absolute bottom-[calc(100%+6px)] left-1/2 z-20 -translate-x-1/2 rounded-md border border-border bg-popover px-1.5 py-0.5 text-xs whitespace-nowrap text-popover-foreground shadow-md"
                : "sr-only"
            }
          >
            {hold.hintVisible ? <T>Hold to stop</T> : null}
          </span>
        </>
      ),
    },
  });
}
