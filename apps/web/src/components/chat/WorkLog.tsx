import { useSyncLayout } from "@legendapp/list/react";
import {
  createContext,
  use,
  useId,
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type ReactNode,
} from "react";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";

const GroupedRows = createContext(false);

/** Each top-level WorkLog row owns its full disclosure container and trailing space. */
export function WorkLogBlock({
  continues = false,
  children,
}: {
  continues?: boolean | undefined;
  children: ReactNode;
}) {
  return <div className={continues ? "pb-0" : "pb-1"}>{children}</div>;
}

export function WorkLogList({
  indent = true,
  children,
}: {
  indent?: boolean | undefined;
  children: ReactNode;
}) {
  return (
    <GroupedRows value>
      <div className={cn("flex min-w-0 flex-col", indent && "ps-4")}>{children}</div>
    </GroupedRows>
  );
}

type RowContent = {
  icon?: ReactNode;
  label: ReactNode;
  trailing?: ReactNode;
  wrapLabel?: boolean;
};

const focusRingClassName =
  "rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70";

type LineProps = Omit<ComponentProps<"div">, "className" | "style" | "children">;

function WorkLogLine({ icon, label, trailing, wrapLabel, ...lineProps }: RowContent & LineProps) {
  return (
    <div
      {...lineProps}
      className={cn(
        "flex min-h-6 min-w-0 gap-1.5 text-sm leading-6 select-none [&_*]:select-none",
        wrapLabel ? "items-start" : "items-center",
        lineProps.role === "button" && focusRingClassName,
      )}
    >
      <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
        {icon ? (
          <span className="relative w-5 shrink-0 leading-0">
            <span className="inline-block size-5 overflow-hidden align-[calc(0.5cap_-_0.625rem)]">
              <span className="flex size-full items-center justify-center">{icon}</span>
            </span>
          </span>
        ) : null}
        <div
          className={cn(
            "min-w-0 flex-1 text-secondary-label",
            // A wrapped label with no spaces still has to break, or the lane clips it unmarked.
            wrapLabel ? "wrap-anywhere" : "truncate [&_*]:whitespace-nowrap",
          )}
        >
          {label}
        </div>
      </div>
      {trailing}
    </div>
  );
}

function useRowClassName(interactive: boolean, focusable = interactive) {
  const grouped = use(GroupedRows);
  return cn(
    "group/timeline-row relative w-full min-w-0 rounded-md px-1 text-left transition-colors",
    grouped ? "py-0" : "py-0.5",
    interactive && "cursor-pointer hover:bg-muted/45",
    focusable && focusRingClassName,
  );
}

export function WorkLogButton({
  icon,
  label,
  trailing,
  wrapLabel = false,
  ...buttonProps
}: RowContent & Omit<ComponentProps<"button">, "className" | "style" | "children">) {
  const className = useRowClassName(true);
  return (
    <button {...buttonProps} type="button" className={className}>
      <WorkLogLine icon={icon} label={label} trailing={trailing} wrapLabel={wrapLabel} />
    </button>
  );
}

type RowProps = Omit<ComponentProps<"div">, "className" | "style"> & {
  toggle?: LineProps | undefined;
  detailsId?: string | undefined;
};

/**
 * Div disclosure permits selectable detail and nested actions. `toggle` goes on
 * the header line only: assistive tech hides a button's children.
 */
export function WorkLogRow({
  icon,
  label,
  trailing,
  lineTrailing,
  headerActions,
  wrapLabel = false,
  toggle,
  detailsId: detailsIdProp,
  children,
  ...rowProps
}: RowContent &
  RowProps & {
    readonly headerActions?: ReactNode;
    readonly lineTrailing?: ReactNode;
  }) {
  const className = useRowClassName(rowProps.onClick !== undefined, false);
  const generatedDetailsId = useId();
  const detailsId = detailsIdProp ?? generatedDetailsId;
  const line = (
    <WorkLogLine
      aria-controls={toggle ? detailsId : undefined}
      {...toggle}
      icon={icon}
      label={label}
      trailing={headerActions ? lineTrailing : trailing}
      wrapLabel={wrapLabel}
    />
  );
  return (
    <div {...rowProps} className={className}>
      {headerActions ? (
        <div className="flex min-w-0 items-center gap-1.5">
          <div className="min-w-0 flex-1">{line}</div>
          <div className="flex shrink-0 items-center gap-1.5">{headerActions}</div>
          {trailing ? <div className="flex shrink-0 items-center gap-1.5">{trailing}</div> : null}
        </div>
      ) : (
        line
      )}
      {toggle ? <div id={detailsId}>{children}</div> : children}
    </div>
  );
}

const LIVE_EDGE_PX = 4;

export function WorkLogDetails({
  children,
  kind = "text",
  followLive = false,
}: {
  children: ReactNode;
  kind?: "text" | "flat-text" | "panel" | "compact-panel" | "compact" | "media";
  followLive?: boolean;
}) {
  const outerRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const atLiveEdgeRef = useRef(true);
  const syncLayout = useSyncLayout();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pins the scroller's scrollTop to the bottom after each commit while following live output
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (followLive && atLiveEdgeRef.current && scroller) {
      scroller.scrollTop = scroller.scrollHeight;
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports async detail output and syntax highlighting growth to outer LegendList
  useLayoutEffect(() => {
    const outer = outerRef.current;
    if (!outer) return;
    let height = outer.offsetHeight;
    let frameId: number | null = null;
    const stopObserving = observeResize(outer, () => {
      const next = outer.offsetHeight;
      if (next === height) return;
      height = next;
      if (frameId !== null) return;
      frameId = requestAnimationFrame(() => {
        frameId = null;
        syncLayout();
      });
    });
    return () => {
      stopObserving();
      if (frameId !== null) cancelAnimationFrame(frameId);
    };
  }, [syncLayout]);
  return (
    <div
      ref={outerRef}
      className="cursor-auto overflow-clip pt-0.5 pb-0"
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div
        ref={scrollerRef}
        onScroll={(event) => {
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
          atLiveEdgeRef.current = scrollHeight - scrollTop - clientHeight <= LIVE_EDGE_PX;
        }}
        className={cn(
          kind === "text"
            ? "ms-2.5 flex max-h-96 flex-col gap-2.5 overflow-auto border-s border-border/60 ps-3.5 py-1 select-text"
            : kind === "flat-text"
              ? "flex max-h-96 flex-col gap-2.5 overflow-auto ps-1.5 py-1 select-text"
              : kind === "compact"
                ? "ms-3 mt-0.5 mb-1 overflow-clip border-s border-border/50 ps-2.5"
                : kind === "panel" || kind === "compact-panel"
                  ? "ms-2.5 mt-0.5 mb-1 overflow-clip border-s border-border/50 ps-3"
                  : "ms-1 mt-0.5 overflow-clip",
        )}
      >
        {children}
      </div>
    </div>
  );
}
