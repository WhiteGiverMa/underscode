import { type TimelineBottomCollapse } from "@t3tools/contracts/settings";
import { RunId } from "@t3tools/contracts";
import { type ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";
import { makeTimelinePropsFixture, setTimelineTestSettings } from "../../../test/timelineHarness";
import type { TimelineEntry } from "../../session-logic";
import { makeTimelineMessageEntry, makeTimelineWorkEntry } from "../../test-fixtures";
import { MessagesTimeline } from "./MessagesTimeline";

type TimelineProps = ComponentProps<typeof MessagesTimeline>;
const CREATED_AT = "2026-04-01T10:00:00.000Z";
const LONG_THOUGHT = Array.from(
  { length: 140 },
  (_, index) =>
    `Reasoning line ${index + 1}: inspect the request boundary and preserve the reader context.`,
).join("\n\n");

function message(
  id: string,
  role: "user" | "assistant",
  runId: RunId | null,
  second: number,
): Extract<TimelineEntry, { kind: "message" }> {
  const createdAt = `2026-04-01T10:00:0${second}.000Z`;
  return makeTimelineMessageEntry({
    id,
    role,
    text: role === "user" ? `Request ${id}` : `Answer ${id}`,
    runId,
    createdAt,
  });
}

function entries(): TimelineEntry[] {
  const past = RunId.make("run-bottom-collapse-past");
  const latest = RunId.make("run-bottom-collapse-latest");
  return [
    message("bottom-user-past", "user", null, 0),
    makeTimelineWorkEntry({
      id: "bottom-long-thought",
      createdAt: CREATED_AT,
      label: "Thinking process",
      tone: "thinking",
      entry: {
        runId: past,
        itemType: "reasoning",
        detail: LONG_THOUGHT,
        toolLifecycleStatus: "completed",
      },
    }),
    message("bottom-answer-past", "assistant", past, 2),
    message("bottom-user-latest", "user", null, 3),
    message("bottom-answer-latest", "assistant", latest, 4),
  ];
}

function baseProps(): Omit<TimelineProps, "timelineEntries"> {
  return makeTimelinePropsFixture({ resolvedTheme: "light", liveFollowEnabled: false });
}

async function renderExpandedTimeline(mode: TimelineBottomCollapse) {
  setTimelineTestSettings({
    processMode: "grouped",
    requestCards: true,
    bottomCollapse: mode,
    toolCallVisibility: "showAll",
  });
  const props = baseProps();
  const container = document.createElement("div");
  container.style.cssText = "height: 320px; width: 900px; display: flex; flex-direction: column;";
  const screen = await render(<MessagesTimeline {...props} timelineEntries={entries()} />, {
    container,
    locale: "en",
  });
  const header = container.querySelector<HTMLButtonElement>(
    "[data-request-turn-group-id] > button[aria-expanded]",
  );
  if (!header) throw new Error("Missing past-turn disclosure");
  if (header.getAttribute("aria-expanded") !== "true") await act(async () => header.click());
  await vi.waitFor(() => expect(header.getAttribute("aria-expanded")).toBe("true"));
  const capsule = container.querySelector<HTMLButtonElement>(".request-hop-summary-bar");
  if (!capsule) throw new Error("Missing request-hop capsule");
  if (capsule.getAttribute("aria-expanded") !== "true") await act(async () => capsule.click());
  const thought = container.querySelector<HTMLButtonElement>(
    '[data-bottom-collapse-header="hop-thought:bottom-long-thought"]',
  );
  if (!thought) throw new Error("Missing long-thought disclosure");
  if (thought.getAttribute("aria-expanded") !== "true") await act(async () => thought.click());
  await vi.waitFor(() => {
    const body = thought.nextElementSibling;
    expect(body?.getBoundingClientRect().height ?? 0).toBeGreaterThan(100);
  });
  await vi.waitFor(() => expect(container.textContent).toContain("Reasoning line 140"));
  const scrollNode = props.listRef.current?.getScrollableNode();
  if (!scrollNode) throw new Error("Missing timeline scroll node");
  await vi.waitFor(() =>
    expect(scrollNode.scrollHeight).toBeGreaterThan(scrollNode.clientHeight + 200),
  );
  const rowId = header.closest<HTMLElement>("[data-timeline-row-id]")?.dataset.timelineRowId;
  const index =
    rowId === undefined ? undefined : props.listRef.current?.getState().indexByKey(rowId);
  if (index === undefined) throw new Error("Missing past-turn row index");
  await act(async () => {
    await props.listRef.current?.scrollToIndex({
      index,
      animated: false,
      viewOffset: 40,
    });
  });
  return { screen, container, props, header, scrollNode };
}

function collapseButton(container: HTMLElement): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>("[data-bottom-collapse-target]");
}

async function scrollHeaderOut(
  props: ReturnType<typeof baseProps>,
  scrollNode: HTMLElement,
  header: HTMLElement,
  extra = 180,
) {
  await act(async () => {
    const list = props.listRef.current;
    const rowId = header.closest<HTMLElement>("[data-timeline-row-id]")?.dataset.timelineRowId;
    const index = rowId === undefined ? undefined : list?.getState().indexByKey(rowId);
    if (list && index !== undefined) {
      await list.scrollToIndex({ index, animated: false, viewOffset: -extra });
    } else {
      scrollNode.scrollTop += header.getBoundingClientRect().height + extra;
    }
    scrollNode.dispatchEvent(new Event("scroll"));
  });
}

describe("TimelineBottomCollapse", () => {
  it("overflow waits for the group header to leave the viewport, then pins it back and focuses it", async () => {
    const { screen, container, props, header, scrollNode } =
      await renderExpandedTimeline("overflow");
    expect(collapseButton(container)).toBeNull();
    await scrollHeaderOut(props, scrollNode, header);
    await vi.waitFor(() => expect(collapseButton(container)).not.toBeNull(), { timeout: 3_000 });
    const button = collapseButton(container)!;
    const groupId = header.getAttribute("data-bottom-collapse-header");
    expect(button.getAttribute("data-bottom-collapse-target")).toBe(groupId);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.getAttribute("aria-controls")).toBeTruthy();
    await act(async () => button.click());
    await vi.waitFor(() => expect(header.getAttribute("aria-expanded")).toBe("false"));
    await vi.waitFor(() => {
      const delta = header.getBoundingClientRect().top - scrollNode.getBoundingClientRect().top;
      expect(Math.abs(delta - 1)).toBeLessThanOrEqual(2);
      expect(document.activeElement).toBe(header);
    });
    expect(collapseButton(container)).toBeNull();
    await screen[Symbol.asyncDispose]();
  });

  it("collapses a standalone long request thought when no outer turn group is present", async () => {
    setTimelineTestSettings({
      preset: "everything",
      overrides: {},
      requestCards: true,
      bottomCollapse: "overflow",
      toolCallVisibility: "showAll",
    });
    const runId = RunId.make("run-standalone-bottom-thought");
    const tail = message("standalone-bottom-tail", "assistant", runId, 4);
    const timelineEntries: TimelineEntry[] = [
      message("standalone-bottom-user", "user", null, 0),
      makeTimelineWorkEntry({
        id: "standalone-bottom-thought",
        createdAt: CREATED_AT,
        label: "Thinking process",
        tone: "thinking",
        entry: {
          runId,
          itemType: "reasoning",
          detail: LONG_THOUGHT,
          toolLifecycleStatus: "inProgress",
        },
      }),
      {
        ...tail,
        message: {
          ...tail.message,
          streaming: true,
          text: Array.from(
            { length: 24 },
            (_, index) => `Standalone trailing line ${index + 1}`,
          ).join("\n\n"),
        },
      },
    ];
    const props = baseProps();
    props.isWorking = true;
    props.runningRunId = runId;
    props.latestRun = {
      runId,
      status: "running",
      startedAt: CREATED_AT,
      completedAt: null,
      turnEnded: false,
    };
    const container = document.createElement("div");
    container.style.cssText = "height: 240px; width: 900px; display: flex; flex-direction: column;";
    const screen = await render(<MessagesTimeline {...props} timelineEntries={timelineEntries} />, {
      container,
      locale: "en",
    });
    const capsule = container.querySelector<HTMLButtonElement>(".request-hop-summary-bar");
    if (!capsule) throw new Error("Missing standalone request-hop capsule");
    if (capsule.getAttribute("aria-expanded") !== "true") await act(async () => capsule.click());
    const thought = container.querySelector<HTMLButtonElement>(
      '[data-bottom-collapse-header="hop-thought:standalone-bottom-thought"]',
    );
    if (!thought) throw new Error("Missing standalone thought disclosure");
    if (thought.getAttribute("aria-expanded") !== "true") await act(async () => thought.click());
    await vi.waitFor(() => {
      const body = thought.nextElementSibling;
      expect(body?.getBoundingClientRect().height ?? 0).toBeGreaterThan(100);
    });
    const header = container.querySelector<HTMLButtonElement>(
      '[data-bottom-collapse-header="request-hop:standalone-bottom-thought"]',
    );
    if (!header) throw new Error("Missing standalone thought disclosure");
    await vi.waitFor(() => expect(header.getAttribute("aria-expanded")).toBe("true"));
    await vi.waitFor(() => expect(container.textContent).toContain("Reasoning line 140"));
    const scrollNode = props.listRef.current?.getScrollableNode();
    const rowId = header.closest<HTMLElement>("[data-timeline-row-id]")?.dataset.timelineRowId;
    const index =
      rowId === undefined ? undefined : props.listRef.current?.getState().indexByKey(rowId);
    if (!scrollNode || index === undefined) throw new Error("Missing standalone thought row");
    await act(async () => {
      await props.listRef.current?.scrollToIndex({ index, animated: false, viewOffset: 20 });
    });
    await scrollHeaderOut(props, scrollNode, header);
    await vi.waitFor(
      () =>
        expect(collapseButton(container)?.getAttribute("data-bottom-collapse-target")).toBe(
          "request-hop:standalone-bottom-thought",
        ),
      { timeout: 3_000 },
    );
    await act(async () => collapseButton(container)?.click());
    await vi.waitFor(() => {
      const current = container.querySelector<HTMLButtonElement>(
        '[data-bottom-collapse-header="request-hop:standalone-bottom-thought"]',
      );
      expect(current?.getAttribute("aria-expanded")).toBe("false");
    });
    await vi.waitFor(() => {
      const current = container.querySelector<HTMLButtonElement>(
        '[data-bottom-collapse-header="request-hop:standalone-bottom-thought"]',
      );
      if (!current) throw new Error("Missing collapsed standalone capsule");
      const delta = current.getBoundingClientRect().top - scrollNode.getBoundingClientRect().top;
      expect(Math.abs(delta - 1)).toBeLessThanOrEqual(2);
    });
    await screen[Symbol.asyncDispose]();
  });

  it("collapses an expanded native work group whose header and body are separate list rows", async () => {
    setTimelineTestSettings({
      processMode: "grouped",
      requestCards: false,
      bottomCollapse: "overflow",
      toolCallVisibility: "showAll",
    });
    const runId = RunId.make("run-native-bottom-collapse");
    const nativeLead = message("native-bottom-user", "user", null, 0);
    const nativeEntries: TimelineEntry[] = [
      {
        ...nativeLead,
        message: {
          ...nativeLead.message,
          text: Array.from({ length: 24 }, (_, index) => `Context line ${index + 1}`).join("\n\n"),
        },
      },
      ...Array.from({ length: 16 }, (_, index): TimelineEntry => {
        const id = `native-bottom-tool-${index}`;
        return makeTimelineWorkEntry({
          id,
          createdAt: CREATED_AT,
          label: `Run command ${index + 1}`,
          tone: "tool",
          entry: {
            runId,
            itemType: "command_execution",
            command: `node command-${index + 1}.js`,
            detail: `output ${index + 1}`,
            toolLifecycleStatus: "completed",
          },
        });
      }),
    ];
    const nativeTail = message("native-bottom-tail", "assistant", runId, 4);
    nativeEntries.push({
      ...nativeTail,
      message: {
        ...nativeTail.message,
        text: Array.from({ length: 24 }, (_, index) => `Trailing line ${index + 1}`).join("\n\n"),
      },
    });
    const props = baseProps();
    props.isWorking = true;
    props.runningRunId = runId;
    props.latestRun = {
      runId,
      status: "running",
      startedAt: CREATED_AT,
      completedAt: null,
      turnEnded: false,
    };
    const container = document.createElement("div");
    container.style.cssText = "height: 180px; width: 900px; display: flex; flex-direction: column;";
    const screen = await render(<MessagesTimeline {...props} timelineEntries={nativeEntries} />, {
      container,
      locale: "en",
    });
    await vi.waitFor(() => {
      expect(
        container.querySelector(
          '[data-timeline-row-kind="work-toggle"] button[aria-expanded], [data-timeline-row-kind="work-live"] button[aria-expanded]',
        ),
        [...container.querySelectorAll<HTMLElement>("[data-timeline-row-kind]")]
          .map((row) => `${row.dataset.timelineRowKind}:${row.textContent?.slice(0, 80)}`)
          .join("\n"),
      ).not.toBeNull();
    });
    const header = container.querySelector<HTMLButtonElement>(
      '[data-timeline-row-kind="work-toggle"] button[aria-expanded], [data-timeline-row-kind="work-live"] button[aria-expanded]',
    );
    if (!header) throw new Error("Missing native work-group disclosure");
    await act(async () => header.click());
    await vi.waitFor(() => expect(header.getAttribute("aria-expanded")).toBe("true"));
    const scrollNode = props.listRef.current?.getScrollableNode();
    const rowId = header.closest<HTMLElement>("[data-timeline-row-id]")?.dataset.timelineRowId;
    const index =
      rowId === undefined ? undefined : props.listRef.current?.getState().indexByKey(rowId);
    if (!scrollNode || index === undefined) throw new Error("Missing native work-group row");
    await act(async () => {
      await props.listRef.current?.scrollToIndex({ index, animated: false, viewOffset: 20 });
    });
    // Wait for the expanded single-row work-group disclosure panel to finish its CSS height transition.
    await vi.waitFor(() => {
      const details = header
        .closest<HTMLElement>("[data-timeline-row-id]")
        ?.querySelector<HTMLElement>(".timeline-disclosure-grid");
      expect(details?.getBoundingClientRect().height ?? 0).toBeGreaterThan(220);
    });
    await act(async () => {
      await props.listRef.current?.scrollToIndex({ index, animated: false, viewOffset: 20 });
    });
    await scrollHeaderOut(props, scrollNode, header, 90);
    await vi.waitFor(() => expect(collapseButton(container)).not.toBeNull(), { timeout: 3_000 });
    const button = collapseButton(container)!;
    expect(button.getAttribute("data-bottom-collapse-target")).toBe(
      header.getAttribute("data-bottom-collapse-header"),
    );
    await act(async () => button.click());
    await vi.waitFor(() => expect(header.getAttribute("aria-expanded")).toBe("false"));
    await vi.waitFor(() => {
      const delta = header.getBoundingClientRect().top - scrollNode.getBoundingClientRect().top;
      expect(Math.abs(delta - 1)).toBeLessThanOrEqual(2);
    });
    await screen[Symbol.asyncDispose]();
  });
});
