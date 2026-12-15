import type { LegendListRef } from "@legendapp/list/react";
import { use, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";

import {
  findBottomBoundaryCollapseTarget,
  resolveBottomBoundaryCollapsePinOffset,
  type BottomBoundaryCollapseAnchor,
  type BottomBoundaryCollapseMode,
  type BottomBoundaryCollapseRegistration,
} from "./bottomBoundaryCollapse.logic";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import { TimelineRowCtx } from "./timelineRowContext";
import type { TimelineViewport } from "./timelineViewport";

export interface BottomBoundaryCollapseTarget {
  readonly id: string;
  readonly label: string;
  readonly bodyDomId: string;
}

interface PendingHeaderPin {
  readonly registration: BottomBoundaryCollapseRegistration;
  readonly headerVisible: boolean;
  readonly previousScreenY: number;
}

type TimelineRowElements = ReadonlyMap<string, HTMLElement>;

function collectTimelineRowElements(scrollNode: HTMLElement): TimelineRowElements {
  const rows = new Map<string, HTMLElement>();
  for (const row of scrollNode.querySelectorAll<HTMLElement>("[data-timeline-row-id]")) {
    const rowId = row.dataset.timelineRowId;
    if (rowId !== undefined) rows.set(rowId, row);
  }
  return rows;
}

function findHeaderElement(
  rowElements: TimelineRowElements,
  registration: BottomBoundaryCollapseRegistration,
): HTMLElement | null {
  const registered = registration.headerElement?.();
  if (registered?.isConnected) return registered;
  const row = rowElements.get(registration.headerRowId);
  if (!row) return null;
  for (const header of row.querySelectorAll<HTMLElement>("[data-bottom-collapse-header]")) {
    if (header.dataset.bottomCollapseHeader === registration.id) return header;
  }
  return row.querySelector<HTMLElement>("[aria-expanded]");
}

/** Calibrates LegendList's cached content coordinates against a mounted row. */
export function resolveLegendListContentScroll(input: {
  readonly state: ReturnType<LegendListRef["getState"]>;
  readonly viewportTop: number;
}): number {
  const firstBufferedIndex = input.state.startBuffered;
  if (firstBufferedIndex !== undefined && firstBufferedIndex !== null) {
    const row = input.state.elementAtIndex(firstBufferedIndex);
    const position = input.state.positionAtIndex(firstBufferedIndex);
    if (row && position !== undefined && Number.isFinite(position)) {
      return position + input.viewportTop - row.getBoundingClientRect().top;
    }
  }
  return input.state.scroll;
}

function measureRow(
  list: LegendListRef,
  rowElements: TimelineRowElements,
  viewportTop: number,
  rowId: string,
  contentScroll: number,
): { readonly top: number; readonly bottom: number } | null {
  const mounted = rowElements.get(rowId);
  if (mounted) {
    const rect = mounted.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom };
  }
  const state = list.getState();
  const position = state.positionByKey(rowId);
  const index = state.indexByKey(rowId);
  const size = index === undefined ? undefined : state.sizeAtIndex(index);
  if (
    position === undefined ||
    size === undefined ||
    !Number.isFinite(position) ||
    !Number.isFinite(size)
  ) {
    return null;
  }
  const top = viewportTop + position - contentScroll;
  return { top, bottom: top + size };
}

function measureRegistration(input: {
  readonly registration: BottomBoundaryCollapseRegistration;
  readonly list: LegendListRef;
  readonly rowElements: TimelineRowElements;
  readonly viewportTop: number;
  readonly contentScroll: number;
}): BottomBoundaryCollapseAnchor | null {
  const { registration, list, rowElements, viewportTop, contentScroll } = input;
  const headerElement = findHeaderElement(rowElements, registration);
  const headerRow = measureRow(
    list,
    rowElements,
    viewportTop,
    registration.headerRowId,
    contentScroll,
  );
  const headerRect = headerElement?.getBoundingClientRect();
  const headerTop = headerRect?.top ?? (headerRow ? headerRow.top : Number.NaN);
  const headerBottom = headerRect?.bottom ?? (headerRow ? headerRow.bottom : Number.NaN);
  if (!Number.isFinite(headerTop) || !Number.isFinite(headerBottom)) return null;

  let bodyBottom = Number.NaN;
  const bodyElement = registration.bodyElement?.();
  if (bodyElement?.isConnected) {
    bodyBottom = bodyElement.getBoundingClientRect().bottom;
  } else {
    for (const rowId of registration.bodyRowIds) {
      const row = measureRow(list, rowElements, viewportTop, rowId, contentScroll);
      if (row)
        bodyBottom = Number.isFinite(bodyBottom) ? Math.max(bodyBottom, row.bottom) : row.bottom;
    }
  }
  if (!Number.isFinite(bodyBottom)) return null;
  return {
    id: registration.id,
    level: registration.level,
    headerTop,
    headerBottom,
    bodyBottom,
    expanded: registration.expanded,
  };
}

function selectionIntersectsViewport(scrollNode: HTMLElement): boolean {
  const selection = scrollNode.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false;
  const range = selection.getRangeAt(0);
  return range.intersectsNode(scrollNode);
}

export function useBottomBoundaryCollapse(input: {
  readonly listRef: RefObject<LegendListRef | null>;
  readonly viewportRef: RefObject<TimelineViewport | null>;
  readonly viewportElement: HTMLElement | null;
  readonly rows: ReadonlyArray<MessagesTimelineRow>;
  readonly registrations: ReadonlyArray<BottomBoundaryCollapseRegistration>;
  readonly mode: BottomBoundaryCollapseMode;
  readonly disabled: boolean;
  readonly contentInsetEndAdjustment: number;
}) {
  const mountedRegistrationsRef = useRef(new Map<string, BottomBoundaryCollapseRegistration>());
  const [target, setTarget] = useState<BottomBoundaryCollapseTarget | null>(null);
  const [pinning, setPinning] = useState(false);
  const [collapseVersion, setCollapseVersion] = useState(0);
  const pendingPinRef = useRef<PendingHeaderPin | null>(null);
  const releaseScrollHoldRef = useRef<(() => void) | null>(null);
  const frameRef = useRef<number | null>(null);
  const pinEpochRef = useRef(0);

  const registrations = useStableCallback(() => {
    const all = new Map<string, BottomBoundaryCollapseRegistration>();
    for (const registration of input.registrations) all.set(registration.id, registration);
    for (const [id, registration] of mountedRegistrationsRef.current) all.set(id, registration);
    return all;
  });

  const refresh = useStableCallback(() => {
    const list = input.listRef.current;
    const scrollNode = list?.getScrollableNode();
    if (
      !list ||
      !scrollNode ||
      input.mode === "off" ||
      input.disabled ||
      input.viewportRef.current?.isProgrammaticScrollHeld() ||
      selectionIntersectsViewport(scrollNode)
    ) {
      setTarget((current) => (current === null ? current : null));
      return;
    }
    const viewportRect = scrollNode.getBoundingClientRect();
    const viewportHeight = Math.max(0, viewportRect.height - input.contentInsetEndAdjustment);
    const rowElements = collectTimelineRowElements(scrollNode);
    const contentScroll = resolveLegendListContentScroll({
      state: list.getState(),
      viewportTop: viewportRect.top,
    });
    const available = registrations();
    const anchors = [...available.values()].flatMap((registration) => {
      const anchor = measureRegistration({
        registration,
        list,
        rowElements,
        viewportTop: viewportRect.top,
        contentScroll,
      });
      return anchor ? [anchor] : [];
    });
    const id = findBottomBoundaryCollapseTarget({
      mode: input.mode,
      viewportTop: viewportRect.top,
      viewportHeight,
      anchors,
    });
    const registration = id === undefined ? undefined : available.get(id);
    const next =
      registration === undefined
        ? null
        : {
            id: registration.id,
            label: registration.currentLabel?.() ?? registration.label,
            bodyDomId: registration.bodyDomId,
          };
    setTarget((current) =>
      current?.id === next?.id &&
      current?.label === next?.label &&
      current?.bodyDomId === next?.bodyDomId
        ? current
        : next,
    );
  });

  const scheduleRefresh = useStableCallback(() => {
    if (input.mode === "off" || input.disabled) {
      setTarget((current) => (current === null ? current : null));
      return;
    }
    if (frameRef.current !== null) return;
    const scrollNode = input.listRef.current?.getScrollableNode();
    const view = scrollNode?.ownerDocument.defaultView ?? window;
    frameRef.current = view.requestAnimationFrame(() => {
      frameRef.current = null;
      refresh();
    });
  });

  const register = useStableCallback((registration: BottomBoundaryCollapseRegistration) => {
    mountedRegistrationsRef.current.set(registration.id, registration);
    scheduleRefresh();
    return () => {
      if (mountedRegistrationsRef.current.get(registration.id) === registration) {
        mountedRegistrationsRef.current.delete(registration.id);
      }
      scheduleRefresh();
    };
  });

  const collapse = useStableCallback((id: string) => {
    const list = input.listRef.current;
    const scrollNode = list?.getScrollableNode();
    const registration = registrations().get(id);
    if (!list || !scrollNode || !registration || selectionIntersectsViewport(scrollNode)) return;
    const viewportRect = scrollNode.getBoundingClientRect();
    const rowElements = collectTimelineRowElements(scrollNode);
    const contentScroll = resolveLegendListContentScroll({
      state: list.getState(),
      viewportTop: viewportRect.top,
    });
    const anchor = measureRegistration({
      registration,
      list,
      rowElements,
      viewportTop: viewportRect.top,
      contentScroll,
    });
    if (!anchor) return;
    const headerVisible =
      anchor.headerTop >= viewportRect.top - 1 && anchor.headerTop < viewportRect.bottom - 1;
    pendingPinRef.current = {
      registration,
      headerVisible,
      previousScreenY: anchor.headerTop - viewportRect.top,
    };
    list.cancelScroll();
    releaseScrollHoldRef.current?.();
    const viewport = input.viewportRef.current;
    viewport?.navigate({ releasesFollow: true });
    releaseScrollHoldRef.current = viewport?.holdProgrammaticScroll() ?? null;
    setTarget(null);
    setPinning(true);
    registration.collapse();
    setCollapseVersion((version) => version + 1);
  });

  // The disclosure and this pinning state commit together. Correct the new header
  // position before paint, including when its row had been virtualized away.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the one-commit scroll hold after aligning the collapsed header
  useLayoutEffect(() => {
    const pending = pendingPinRef.current;
    if (!pending || collapseVersion === 0) return;
    pendingPinRef.current = null;
    pinEpochRef.current += 1;
    const pinEpoch = pinEpochRef.current;
    const list = input.listRef.current;
    const scrollNode = list?.getScrollableNode();
    if (!list || !scrollNode) {
      queueMicrotask(() => {
        if (pinEpochRef.current === pinEpoch) setPinning(false);
      });
      releaseScrollHoldRef.current?.();
      releaseScrollHoldRef.current = null;
      return;
    }
    const viewportRect = scrollNode.getBoundingClientRect();
    const rowElements = collectTimelineRowElements(scrollNode);
    const contentScroll = resolveLegendListContentScroll({
      state: list.getState(),
      viewportTop: viewportRect.top,
    });
    const header = findHeaderElement(rowElements, pending.registration);
    const row = measureRow(
      list,
      rowElements,
      viewportRect.top,
      pending.registration.headerRowId,
      contentScroll,
    );
    const headerTop = header?.getBoundingClientRect().top ?? (row ? row.top : Number.NaN);
    const focusHeader = () => {
      const target = findHeaderElement(rowElements, pending.registration);
      const focusTarget = target?.matches("button, [role=button], [tabindex]")
        ? target
        : target?.querySelector<HTMLElement>("button, [role=button], [tabindex]");
      focusTarget?.focus({ preventScroll: true });
    };
    const finishPin = () => {
      if (pinEpochRef.current !== pinEpoch) return;
      list.anchorVisibleContent({ key: pending.registration.headerRowId, hold: true });
      focusHeader();
      const view = scrollNode.ownerDocument.defaultView ?? window;
      view.requestAnimationFrame(() => {
        if (pinEpochRef.current !== pinEpoch) return;
        focusHeader();
        releaseScrollHoldRef.current?.();
        releaseScrollHoldRef.current = null;
        scheduleRefresh();
      });
      setPinning(false);
    };
    if (Number.isFinite(headerTop)) {
      const offset = resolveBottomBoundaryCollapsePinOffset({
        scrollTop: scrollNode.scrollTop,
        headerTop,
        viewportTop: viewportRect.top,
        headerVisible: pending.headerVisible,
        previousScreenY: pending.previousScreenY,
      });
      // LegendList resolves even an unanimated scroll asynchronously. Anchoring
      // earlier would capture the pre-scroll offset and undo this correction.
      void list.scrollToOffset({ offset, animated: false }).then(finishPin);
    } else {
      finishPin();
    }
  }, [collapseVersion, input.listRef, scheduleRefresh]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps scroll, selection and resize listeners on the mounted viewport DOM
  useEffect(() => {
    if (!input.viewportElement || input.mode === "off" || input.disabled) return;
    const scrollNode = input.listRef.current?.getScrollableNode();
    if (!scrollNode) return;
    const doc = scrollNode.ownerDocument;
    const handleUpdate = () => scheduleRefresh();
    doc.addEventListener("selectionchange", handleUpdate);
    scrollNode.addEventListener("scroll", handleUpdate, { passive: true });
    const stopObserving = observeResize(scrollNode, handleUpdate);
    scheduleRefresh();
    return () => {
      doc.removeEventListener("selectionchange", handleUpdate);
      scrollNode.removeEventListener("scroll", handleUpdate);
      stopObserving();
    };
  }, [input.disabled, input.listRef, input.mode, input.viewportElement, scheduleRefresh]);

  const registrationGeometryKey = input.registrations
    .map(
      (registration) =>
        `${registration.id}\0${registration.level}\0${registration.expanded}\0${registration.headerRowId}\0${registration.bodyDomId}\0${registration.bodyRowIds.join(",")}`,
    )
    .join("\n");
  const bottomCollapseActive = input.mode !== "off" && !input.disabled;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedules one DOM geometry read only when collapse geometry or mode changes
  useEffect(() => {
    if (!bottomCollapseActive || registrationGeometryKey === "") {
      scheduleRefresh();
      return;
    }
    scheduleRefresh();
  }, [bottomCollapseActive, registrationGeometryKey, scheduleRefresh]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the pending geometry frame and viewport hold on unmount
  useEffect(
    () => () => {
      pinEpochRef.current += 1;
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      releaseScrollHoldRef.current?.();
      releaseScrollHoldRef.current = null;
    },
    [],
  );

  return { target, collapse, register, scheduleRefresh, pinning };
}

export function useBottomBoundaryCollapseRegistration(options: {
  readonly id: string;
  readonly label: string;
  readonly level: number;
  readonly expanded: boolean;
  readonly bodyDomId: string;
  readonly headerRef: RefObject<HTMLElement | null>;
  readonly bodyRef: RefObject<HTMLElement | null>;
  readonly headerRowId?: string;
  readonly collapse: () => void;
}) {
  const ctx = use(TimelineRowCtx);
  const collapse = useStableCallback(options.collapse);
  const register = ctx.registerCollapsibleBlock;
  const bottomCollapseEnabled = ctx.bottomCollapseEnabled === true;
  const refresh = ctx.refreshBottomBoundaryCollapse;
  const { id, label, level, expanded, bodyDomId, headerRef, bodyRef, headerRowId } = options;
  const labelRef = useRef(label);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the registered target label current without rebuilding geometry observers
  useLayoutEffect(() => {
    labelRef.current = label;
  }, [label]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the external block registry and disclosure DOM resize observers registered
  useLayoutEffect(() => {
    if (!register || !bottomCollapseEnabled) return;
    const header = headerRef.current;
    const outerRowId =
      header?.closest<HTMLElement>("[data-timeline-row-id]")?.dataset.timelineRowId;
    const registration: BottomBoundaryCollapseRegistration = {
      id,
      label: labelRef.current,
      level,
      expanded,
      bodyDomId,
      currentLabel: () => labelRef.current,
      headerRowId: headerRowId ?? outerRowId ?? "",
      headerElement: () => headerRef.current,
      bodyElement: () => bodyRef.current,
      bodyRowIds: [],
      collapse,
    };
    const unregister = register(registration);
    const observed = [headerRef.current, bodyRef.current].filter(
      (element): element is HTMLElement => element !== null,
    );
    const stopObserving =
      refresh && observed.length > 0 ? observeResize(observed, refresh) : undefined;
    return () => {
      stopObserving?.();
      unregister();
    };
  }, [
    bodyDomId,
    bodyRef,
    bottomCollapseEnabled,
    collapse,
    expanded,
    headerRef,
    headerRowId,
    id,
    level,
    refresh,
    register,
  ]);
}
