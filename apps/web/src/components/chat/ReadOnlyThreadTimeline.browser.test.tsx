import {
  MessageId,
  RunId,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type UsageSessionRequest,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { Atom, AsyncResult } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import {
  expandRequestCardDisclosures,
  setTimelineTestSettings,
} from "../../../test/timelineHarness";
import {
  makeStreamingTimelineFixture,
  makeThreadProjectionFixture,
  makeUsageSessionRequest,
} from "../../test-fixtures";
import { ReadOnlyThreadTimeline } from "./ReadOnlyThreadTimeline";
import type { TurnItemSource } from "./timelineRowContext";

const RUN_ID = RunId.make("read-only-run");
const USER_MESSAGE_ID = MessageId.make("read-only-user");
const COMMENTARY_MESSAGE_ID = MessageId.make("read-only-commentary");
const REPLY_MESSAGE_ID = MessageId.make("read-only-reply");
const COMMENTARY_TEXT = "Checking the build first.";
const REPLY_TEXT = "All checks pass.";

// The fixture's helper items carry their own thread, so its times and base turn items are all
// this test borrows; the projection below is what a guest or linked environment would receive.
const streamingFixture = makeStreamingTimelineFixture();
const isoAt = (second: number) => streamingFixture.time(second);
const utcAt = (second: number) => DateTime.makeUnsafe(isoAt(second));

const SESSION_REQUESTS: ReadonlyArray<UsageSessionRequest> = [
  makeUsageSessionRequest({
    timestampMs: Date.parse(isoAt(2)),
    totals: {
      uncachedInputTokens: 1_200,
      outputTokens: 90,
    },
    costUsd: 0.012,
  }),
];

const TURN_ITEM_SOURCE = {
  detail: () => Atom.make(AsyncResult.initial()),
} as unknown as TurnItemSource;

/** A settled read-only thread: a prompt, optional commentary, a tool, and a final reply. */
function makeProjection(
  options: { readonly commentary?: boolean } = {},
): OrchestrationV2ThreadProjection {
  const projection = makeThreadProjectionFixture();
  const threadId = projection.thread.id;
  const base = (id: string, second: number) => ({
    ...streamingFixture.base(id, RUN_ID, second),
    threadId,
  });

  const items: ReadonlyArray<OrchestrationV2TurnItem> = [
    {
      ...base("read-only-user-item", 0),
      type: "user_message",
      messageId: USER_MESSAGE_ID,
      text: "Show the checks",
      attachments: [],
      inputIntent: "turn_start",
      createdBy: "user",
      creationSource: "web",
    },
    ...(options.commentary === false
      ? []
      : [
          {
            ...base("read-only-commentary-item", 1),
            type: "assistant_message" as const,
            messageId: COMMENTARY_MESSAGE_ID,
            text: COMMENTARY_TEXT,
            streaming: false,
          },
        ]),
    {
      ...base("read-only-tool-item", 2),
      type: "dynamic_tool",
      toolName: "read_file",
      input: { path: "/repo/src/index.ts" },
      output: "export {}",
    },
    {
      ...base("read-only-reply-item", 5),
      type: "assistant_message",
      messageId: REPLY_MESSAGE_ID,
      text: REPLY_TEXT,
      streaming: false,
    },
  ];

  const run: OrchestrationV2Run = {
    id: RUN_ID,
    threadId,
    ordinal: 1,
    providerInstanceId: projection.thread.providerInstanceId,
    modelSelection: projection.thread.modelSelection,
    providerThreadId: null,
    userMessageId: USER_MESSAGE_ID,
    rootNodeId: null,
    activeAttemptId: null,
    status: "completed",
    requestedAt: utcAt(0),
    startedAt: utcAt(0),
    completedAt: utcAt(5),
    checkpointId: null,
    contextHandoffId: null,
  };

  return {
    ...projection,
    runs: [run],
    turnItems: items,
    visibleTurnItems: items.map((item, position) => ({
      position,
      visibility: "local",
      sourceThreadId: threadId,
      sourceItemId: item.id,
      item,
    })),
  };
}

async function renderTimeline(
  projection: OrchestrationV2ThreadProjection,
  sessionRequests: ReadonlyArray<UsageSessionRequest> | null = null,
) {
  const container = document.createElement("div");
  container.style.cssText = "height: 900px; width: 900px; display: flex; flex-direction: column;";
  return render(
    <ReadOnlyThreadTimeline
      threadKey={`read-only-thread-${Math.random().toString(36).slice(2)}`}
      projection={projection}
      sessionRequests={sessionRequests}
      historyControls={undefined}
      turnItemSource={TURN_ITEM_SOURCE}
      attachmentUrls={() => new Map()}
      onImageExpand={() => {}}
      onFileOpen={() => {}}
      renderHtmlRender={() => null}
    >
      {() => null}
    </ReadOnlyThreadTimeline>,
    { container, locale: "en" },
  );
}

describe("ReadOnlyThreadTimeline", () => {
  it("honors request cards and session telemetry while keeping commentary on the canvas and omitting thread actions", async () => {
    setTimelineTestSettings({ processMode: "grouped", requestCards: true });
    await using withUsage = await renderTimeline(makeProjection(), SESSION_REQUESTS);
    await expect.element(withUsage.getByText(REPLY_TEXT)).toBeVisible();
    await expandRequestCardDisclosures(withUsage.container, { footer: true });
    expect(withUsage.container.querySelectorAll("[data-request-hop-id]").length).toBeGreaterThan(0);
    expect(withUsage.container.querySelector('[data-hop-channel="ctx"]')).not.toBeNull();
    expect(withUsage.container.textContent).toContain("claude-opus-4-6");
    expect(
      withUsage.getByText(COMMENTARY_TEXT).element().closest("[data-request-hop-id]"),
    ).toBeNull();
    expect(withUsage.container.querySelector('[aria-label="Fork from this response"]')).toBeNull();
    expect(withUsage.container.querySelector('[aria-label="Reply to this response"]')).toBeNull();
    expect(withUsage.container.querySelector('[aria-label="Edit from here"]')).toBeNull();

    await using withoutUsage = await renderTimeline(makeProjection());
    await expect.element(withoutUsage.getByText(REPLY_TEXT)).toBeVisible();
    const foldBar =
      withoutUsage.container.querySelector<HTMLButtonElement>(".request-turn-fold-bar");
    expect(foldBar).not.toBeNull();
    expect(foldBar?.textContent).toMatch(/\b1 tool call\b/i);
    expect(foldBar?.textContent).not.toMatch(/\b\d+\s+requests?\b/i);
    await expandRequestCardDisclosures(withoutUsage.container, { footer: true });
    expect(withoutUsage.container.querySelectorAll("[data-request-hop-id]").length).toBeGreaterThan(
      0,
    );
    expect(withoutUsage.container.querySelector('[data-hop-channel="ctx"]')).toBeNull();
    expect(withoutUsage.container.textContent).not.toContain("claude-opus-4-6");
  });

  it("switches to native rows when request cards are disabled and applies commentary grouping/visibility", async () => {
    setTimelineTestSettings({ processMode: "full", requestCards: false });
    await using flat = await renderTimeline(makeProjection(), SESSION_REQUESTS);
    await expect.element(flat.getByText(REPLY_TEXT)).toBeVisible();
    expect(flat.container.querySelectorAll("[data-request-hop-id]")).toHaveLength(0);
    expect(flat.container.querySelectorAll("[data-request-turn-group-id]")).toHaveLength(0);
    await expect.element(flat.getByLabelText("Copy message").first()).toBeVisible();

    setTimelineTestSettings({ processMode: "grouped", requestCards: true, commentary: "grouped" });
    await using grouped = await renderTimeline(makeProjection());
    expect(grouped.container.textContent).not.toContain(COMMENTARY_TEXT);
    await expandRequestCardDisclosures(grouped.container, { footer: true });
    const commentary = grouped.getByText(COMMENTARY_TEXT).last();
    await expect.element(commentary).toBeInTheDocument();
    expect(commentary.element().closest("[data-request-turn-group-id]")).not.toBeNull();
    expect(commentary.element().closest("[data-request-hop-id]")).toBeNull();

    setTimelineTestSettings({ processMode: "full", requestCards: true, commentary: "grouped" });
    await using full = await renderTimeline(makeProjection());
    await expect.element(full.getByText(REPLY_TEXT)).toBeVisible();
    await expect.element(full.getByText(COMMENTARY_TEXT)).toBeVisible();
    expect(full.container.querySelector("[data-request-turn-group-id]")).toBeNull();
  });
});
