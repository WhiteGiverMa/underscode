import {
  EnvironmentId,
  ProviderDriverKind,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "../../index.css";
import { render } from "../../../test/render";
import { makeStreamingTimelineFixture, entriesFromVisibleTurnItems } from "../../test-fixtures";
import { codeEngineToolCardRenderer } from "./CodeEngineToolCard";
import { shellToolCardRenderer } from "./ShellToolCard";
import { TimelineToolCard, ToolCardGroup } from "./TimelineToolCard";
import {
  TimelineRowCtx,
  type TimelineRowSharedState,
  type TimelineWorkEntry,
} from "./timelineRowContext";
import { deriveTimelineToolCardModel, type TimelineToolCardDensity } from "./timelineToolCardModel";
import type { ToolCardRenderer } from "./timelineToolCardModel";
import { ToolCardRenderStateContext } from "./toolCardRenderState";

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const ROW_CONTEXT = {
  activeThreadEnvironmentId: ENVIRONMENT_ID,
  turnItemSource: undefined,
  threadRef: null,
  workspaceRoot: undefined,
  timestampFormat: "locale",
  onToggleWorkEntry: () => {},
} as unknown as TimelineRowSharedState;

function workEntry(item: OrchestrationV2TurnItem): TimelineWorkEntry {
  const entries = entriesFromVisibleTurnItems([
    {
      position: 0,
      visibility: "local",
      sourceThreadId: item.threadId,
      sourceItemId: item.id,
      item,
    },
  ]);
  const work = entries.find((entry) => entry.kind === "work");
  if (!work || work.kind !== "work") throw new Error("Expected a work entry");
  return work.entry;
}

function codeEngineItem(
  traces: ReadonlyArray<Record<string, unknown>>,
  overrides: Partial<Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>> = {},
): Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }> {
  const fixture = makeStreamingTimelineFixture();
  return {
    ...fixture.base("code-engine-card", fixture.runId, 1),
    type: "dynamic_tool",
    toolName: "code-engine.exec",
    input: { code: "const answer = 42;" },
    output: "engine output",
    metadata: { ptc: { durationMs: 620, traces, omittedTraces: 0 } },
    ...overrides,
  };
}

function CardHarness({
  renderer,
  entry,
  density,
}: {
  readonly renderer: ToolCardRenderer;
  readonly entry: TimelineWorkEntry;
  readonly density: TimelineToolCardDensity;
}) {
  const [alternateDetailOpen, setAlternateDetailOpen] = useState(false);
  const model = deriveTimelineToolCardModel({ entry, density, expanded: true });
  const headerProps = {
    entry,
    model,
    density,
    leadingIconRendered: density === "regular",
  };
  return (
    <TimelineRowCtx value={ROW_CONTEXT}>
      <ToolCardRenderStateContext value={{ alternateDetailOpen, setAlternateDetailOpen }}>
        <div data-card-harness data-density={density}>
          {renderer.renderHeader?.(headerProps)}
          {renderer.renderHeaderActions?.(headerProps)}
          <div data-card-details>{renderer.renderDetails({ entry, model, density })}</div>
        </div>
      </ToolCardRenderStateContext>
    </TimelineRowCtx>
  );
}

describe("ToolCards", () => {
  const traces = [
    {
      seq: 1,
      capability: "mcp.call",
      target: "anysearch/extract",
      input: { url: "https://opencode.ai/docs", max_chars: 16000 },
      status: "ok",
      wave: 1,
      durationMs: 30,
    },
    {
      seq: 2,
      capability: "fs.read",
      target: "missing-file.ts",
      input: { path: "missing-file.ts" },
      kind: "NotFound",
      error: "ENOENT: missing-file.ts",
      status: "failed",
      wave: 1,
      durationMs: 12,
    },
  ];

  it("expands sub-call traces, inline output, and compact shell output flush without nested card frames or ClearType compositing", async () => {
    const entry = workEntry(
      codeEngineItem(traces, {
        output: "[ptc ok | 2 host ops | 42ms]\n\nResult:\nline one\nline two",
      }),
    );
    await using screen = await render(
      <CardHarness renderer={codeEngineToolCardRenderer} entry={entry} density="compact" />,
      { router: false },
    );

    const detailsRoot = screen.container.querySelector<HTMLElement>(
      "[data-code-engine-tool-card]",
    )!;
    expect(window.getComputedStyle(detailsRoot).borderTopWidth).toBe("0px");
    expect(window.getComputedStyle(detailsRoot).backgroundColor).toBe("rgba(0, 0, 0, 0)");

    const mcpToggle = Array.from(
      screen.container.querySelectorAll<HTMLButtonElement>("[data-code-engine-trace-toggle]"),
    ).find((button) => button.textContent?.includes("anysearch.extract"))!;
    await mcpToggle.click();

    await vi.waitFor(() => {
      const detailPanel = screen.container.querySelector<HTMLElement>(
        "[data-code-engine-trace-details]",
      )!;
      expect(detailPanel.textContent).toContain("https://opencode.ai/docs");
      expect(window.getComputedStyle(detailPanel).transform).toBe("none");
      expect(window.getComputedStyle(detailPanel).opacity).toBe("1");
    });

    const errorToggle = screen.container.querySelector<HTMLButtonElement>(
      '[data-code-engine-trace][data-status="error"] [data-code-engine-trace-toggle]',
    )!;
    await errorToggle.click();
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector("[data-code-engine-trace-error]")?.textContent,
      ).toContain("[NotFound] ENOENT: missing-file.ts");
    });

    const outputToggle = screen.getByRole("button", { name: "Output 2 lines" });
    await outputToggle.click();
    const inlineOutput = screen.container.querySelector<HTMLElement>(
      "[data-code-engine-inline-output]",
    )!;
    expect(inlineOutput.textContent).toBe("line one\nline two");
    expect(window.getComputedStyle(inlineOutput).borderTopWidth).toBe("0px");
    expect(window.getComputedStyle(inlineOutput).backgroundColor).toBe("rgba(0, 0, 0, 0)");

    const fixture = makeStreamingTimelineFixture();
    const shellEntry = workEntry({
      ...fixture.base("shell-card", fixture.runId, 2),
      type: "command_execution",
      input: "vp test",
      output: "ok",
      exitCode: 0,
    });
    await using shellScreen = await render(
      <CardHarness renderer={shellToolCardRenderer} entry={shellEntry} density="compact" />,
      { router: false },
    );
    const shellRoot = shellScreen.container.querySelector<HTMLElement>("[data-shell-tool-card]")!;
    expect(window.getComputedStyle(shellRoot).borderTopWidth).toBe("0px");
    expect(window.getComputedStyle(shellRoot).backgroundColor).toBe("rgba(0, 0, 0, 0)");
  });

  it("opens the Execute View code modal directly from a collapsed timeline row without expanding the row", async () => {
    const entry = workEntry(
      codeEngineItem(traces, {
        input: {
          title: "查 OpenCode Execute 实现",
          code: "const a = 1;\nreturn a + 41;",
        },
        output: "[ptc ok | 2 host ops | 18ms]\n\nResult:\n42",
      }),
    );
    await using screen = await render(
      <TimelineRowCtx value={ROW_CONTEXT}>
        <TimelineToolCard
          entry={entry}
          density="regular"
          disclosureKey={entry.id}
          defaultExpanded={false}
          readOnly={false}
        />
      </TimelineRowCtx>,
      { router: false },
    );

    const rowToggle = screen.container.querySelector<HTMLElement>(
      '[role="button"][aria-expanded]',
    )!;
    expect(rowToggle.getAttribute("aria-expanded")).toBe("false");

    await screen.getByRole("button", { name: "View code" }).click();
    expect(rowToggle.getAttribute("aria-expanded")).toBe("false");

    await vi.waitFor(() => {
      const dialog = document.querySelector<HTMLElement>("[data-code-engine-dialog]");
      expect(dialog).not.toBeNull();
      expect(dialog!.textContent).toContain("const a = 1;");
      expect(dialog!.textContent).toContain("42");
    });

    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await page.getByRole("button", { name: "Copy code" }).click();
    await vi.waitFor(() => expect(write).toHaveBeenCalledWith("const a = 1;\nreturn a + 41;"));
    await page.getByRole("button", { name: "Copy output" }).click();
    await vi.waitFor(() => expect(write).toHaveBeenCalledWith("42"));
  });

  it("renders OpenCode built-in Code Mode execute via CodeEngineToolCard in regular and compact modes", async () => {
    const fixture = makeStreamingTimelineFixture();
    const openCodeExecuteEntry = workEntry({
      ...fixture.base("opencode-execute-card", fixture.runId, 3),
      type: "dynamic_tool",
      toolName: "execute",
      title: "const { currentSessionID } = await tools.session.peers({});",
      nativeItemRef: {
        driver: ProviderDriverKind.make("opencode"),
        nativeId: "oc-exec-1",
        strength: "strong",
      },
      input: {
        code: "const { currentSessionID } = await tools.session.peers({});\nconst catalog = await tools.opencode.models({ type: 'chat', limit: 3 });\nreturn { currentSessionID, total: catalog.total };",
      },
      output: '{"currentSessionID":"ses_1","total":12}',
      metadata: {
        ptc: {
          durationMs: 145,
          omittedTraces: 0,
          traces: [
            {
              seq: 1,
              capability: "tools.call",
              target: "session.peers",
              input: {},
              status: "ok",
            },
            {
              seq: 2,
              capability: "tools.call",
              target: "opencode.models",
              input: { type: "chat", limit: 3 },
              status: "ok",
            },
          ],
        },
      },
    });

    for (const density of ["regular", "compact"] as const) {
      await using screen = await render(
        <TimelineRowCtx value={ROW_CONTEXT}>
          <TimelineToolCard
            entry={openCodeExecuteEntry}
            density={density}
            disclosureKey={`${openCodeExecuteEntry.id}:${density}`}
            defaultExpanded={false}
            readOnly={false}
          />
        </TimelineRowCtx>,
        { router: false },
      );

      expect(screen.container.textContent).toContain(
        "const { currentSessionID } = await tools.session.peers({});",
      );
      expect(screen.container.textContent).toContain("2 ops");

      const rowToggle = screen.container.querySelector<HTMLElement>("[aria-expanded]")!;
      expect(rowToggle.getAttribute("aria-expanded")).toBe("false");

      await screen.getByRole("button", { name: "View code" }).click();
      expect(rowToggle.getAttribute("aria-expanded")).toBe("false");
      await vi.waitFor(() => {
        const dialog = document.querySelector<HTMLElement>("[data-code-engine-dialog]");
        expect(dialog).not.toBeNull();
        expect(dialog!.textContent).toContain("tools.opencode.models");
        expect(dialog!.textContent).toContain('"total": 12');
      });
      await page.getByRole("button", { name: "Close" }).click();
      await vi.waitFor(() => {
        expect(document.querySelector("[data-code-engine-dialog]")).toBeNull();
      });

      await rowToggle.click();
      await vi.waitFor(() => {
        const detailsRoot = screen.container.querySelector<HTMLElement>(
          "[data-code-engine-tool-card]",
        );
        expect(detailsRoot).not.toBeNull();
        expect(detailsRoot!.textContent).toContain("session.peers");
        expect(detailsRoot!.textContent).toContain("opencode.models");
      });

      const outputToggle = screen.getByRole("button", { name: "Output 4 lines" });
      await outputToggle.click();
      const inlineOutput = screen.container.querySelector<HTMLElement>(
        "[data-code-engine-inline-output]",
      )!;
      expect(inlineOutput.textContent).toContain('"total": 12');
    }
  });

  it("renders legacy OpenCode execute items without trace metadata using CodeEngineToolCard", async () => {
    const fixture = makeStreamingTimelineFixture();
    const legacyEntry = workEntry({
      ...fixture.base("opencode-execute-legacy", fixture.runId, 4),
      type: "dynamic_tool",
      toolName: "execute",
      title: "Execute",
      nativeItemRef: {
        driver: ProviderDriverKind.make("opencode"),
        nativeId: "oc-exec-legacy",
        strength: "strong",
      },
      input: { code: "// legacy probe\nreturn 7;" },
      output: "7",
    });

    await using screen = await render(
      <TimelineRowCtx value={ROW_CONTEXT}>
        <TimelineToolCard
          entry={legacyEntry}
          density="compact"
          disclosureKey={legacyEntry.id}
          defaultExpanded={false}
          readOnly={false}
        />
      </TimelineRowCtx>,
      { router: false },
    );

    expect(screen.container.textContent).toContain("legacy probe");
    const viewCodeButton = screen.getByRole("button", { name: "View code" });
    expect(viewCodeButton).toBeTruthy();

    const rowToggle = screen.container.querySelector<HTMLElement>("[aria-expanded]")!;
    await rowToggle.click();
    await vi.waitFor(() => {
      expect(screen.container.querySelector("[data-code-engine-tool-card]")).not.toBeNull();
    });
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector<HTMLElement>("[data-code-engine-inline-output]")
          ?.textContent,
      ).toBe("7");
    });
  });

  it("renders Codex code-engine.exec summary pill from telemetry metadata and formats MCP JSON output", async () => {
    const fixture = makeStreamingTimelineFixture();
    const codexEntry = workEntry({
      ...fixture.base("codex-code-engine", fixture.runId, 5),
      type: "dynamic_tool",
      toolName: "code-engine.exec",
      title: "Inspect Codex code-engine output",
      nativeItemRef: {
        driver: ProviderDriverKind.make("codex"),
        nativeId: "codex-ce-1",
        strength: "strong",
      },
      input: {
        title: "Inspect Codex code-engine output",
        code: 'return [{ file: "a.ts", lines: 12 }];',
      },
      output: [
        {
          type: "text",
          text: '[ptc ok | 4 host ops | 545ms]\n\nResult:\n[{"file":"a.ts","lines":12}]',
        },
      ],
      metadata: {
        ptc: { durationMs: 545, opCount: 4 },
      },
    });

    await using screen = await render(
      <TimelineRowCtx value={ROW_CONTEXT}>
        <TimelineToolCard
          entry={codexEntry}
          density="compact"
          disclosureKey={codexEntry.id}
          defaultExpanded={false}
          readOnly={false}
        />
      </TimelineRowCtx>,
      { router: false },
    );

    const summary = screen.container.querySelector<HTMLElement>("[data-code-engine-summary]");
    expect(summary?.textContent).toBe("4 ops · 545ms");

    const rowToggle = screen.container.querySelector<HTMLElement>("[aria-expanded]")!;
    await rowToggle.click();
    await vi.waitFor(() => {
      const inlineOutput = screen.container.querySelector<HTMLElement>(
        "[data-code-engine-inline-output]",
      );
      expect(inlineOutput?.textContent).toBe(
        JSON.stringify([{ file: "a.ts", lines: 12 }], null, 2),
      );
    });
    expect(screen.getByRole("button", { name: "Output 6 lines" })).toBeTruthy();
  });

  it("indents WorkLogList only for regular non-flat ToolCardGroup, leaving compact and flatActivityBlock flush", async () => {
    const fixture = makeStreamingTimelineFixture();
    const entries = [
      workEntry({
        ...fixture.base("group-indent-1", fixture.runId, 1),
        type: "dynamic_tool",
        toolName: "read_file",
        input: { path: "a.ts" },
        output: "const a = 1;",
      }),
      workEntry({
        ...fixture.base("group-indent-2", fixture.runId, 2),
        type: "dynamic_tool",
        toolName: "read_file",
        input: { path: "b.ts" },
        output: "const b = 2;",
      }),
    ];

    await using compactScreen = await render(
      <TimelineRowCtx value={ROW_CONTEXT}>
        <ToolCardGroup
          id="compact-group"
          entries={entries}
          summary="Tool calls"
          density="compact"
        />
      </TimelineRowCtx>,
      { router: false },
    );
    const compactList = compactScreen.container.querySelector<HTMLElement>(
      '[data-tool-card-group="compact-group"] > div',
    )!;
    expect(window.getComputedStyle(compactList).paddingInlineStart).toBe("0px");

    await using regularScreen = await render(
      <TimelineRowCtx value={ROW_CONTEXT}>
        <ToolCardGroup
          id="regular-group"
          entries={entries}
          summary="Tool calls"
          density="regular"
        />
      </TimelineRowCtx>,
      { router: false },
    );
    const regularList = regularScreen.container.querySelector<HTMLElement>(
      '[data-tool-card-group="regular-group"] > div',
    )!;
    expect(window.getComputedStyle(regularList).paddingInlineStart).toBe("16px");

    await using flatScreen = await render(
      <TimelineRowCtx value={ROW_CONTEXT}>
        <ToolCardGroup
          id="flat-group"
          entries={entries}
          summary="Tool calls"
          density="regular"
          flatActivityBlock
        />
      </TimelineRowCtx>,
      { router: false },
    );
    const flatOuter = flatScreen.container.querySelector<HTMLElement>(
      "[data-commentary-activity-block]",
    )!;
    const flatList = flatOuter.firstElementChild as HTMLElement;
    expect(window.getComputedStyle(flatOuter).paddingInlineStart).toBe("8px");
    expect(window.getComputedStyle(flatList).paddingInlineStart).toBe("0px");
  });

  it("renders managed safe trace DTOs with expandable fs/search/sh/mcp rows, startMs details, top-level ok status, and elevated surface", async () => {
    const managedTraces = [
      {
        seq: 1,
        wave: 1,
        capability: "fs.read",
        target: "apps/web/src/components/chat/CodeEngineToolCard.tsx",
        startLine: 1,
        endLine: 60,
        bytes: 2048,
        status: "ok",
        startMs: 0,
        durationMs: 4,
      },
      {
        seq: 2,
        wave: 1,
        capability: "t.write",
        target: "apps/web/package.json",
        bytes: 48,
        contentBytes: 1520,
        status: "ok",
        startMs: 5,
        durationMs: 1,
      },
      {
        seq: 3,
        wave: 1,
        capability: "search.rg",
        target: "@extra/src",
        bytes: 0,
        status: "ok",
        startMs: 6,
        durationMs: 8,
      },
      {
        seq: 4,
        wave: 2,
        capability: "sh.run",
        program: "git",
        bytes: 128,
        exitCode: 0,
        status: "ok",
        startMs: 14,
        durationMs: 15,
      },
      {
        seq: 5,
        wave: 2,
        capability: "mcp.call",
        server: "github",
        tool: "list_issues",
        bytes: 310,
        status: "ok",
        startMs: 29,
        durationMs: 32,
      },
      {
        seq: 6,
        wave: 3,
        capability: "tasks.status",
        taskName: "dev-server",
        taskStatus: "failed",
        exitCode: 1,
        bytes: 84,
        status: "ok",
        startMs: 1012,
        durationMs: 3,
      },
      {
        seq: 7,
        wave: 3,
        capability: "fs.read",
        target: ".env",
        bytes: 0,
        kind: "Denied",
        error: "Operation denied",
        status: "error",
        startMs: 1015,
        durationMs: 2,
      },
      {
        seq: 8,
        wave: 3,
        capability: "fs.read",
        target: ".secret",
        bytes: 0,
        kind: "Denied",
        status: "error",
        startMs: 1017,
        durationMs: 1,
      },
    ];

    for (const toolName of [
      "code-engine.exec",
      "underscode-ce.exec",
      "t3u-0123abcd-underscode-ce_exec",
    ]) {
      const entry = workEntry(
        codeEngineItem(managedTraces, {
          toolName,
          output:
            "[ptc ok | 7 host ops | 65ms | trace:0123456789abcdef | truncated; 128 bytes omitted]\n\nResult:\ndone",
          metadata: {
            ptc: {
              status: "ok",
              durationMs: 65,
              truncated: true,
              omittedTraces: 12,
              traces: managedTraces,
            },
          },
        }),
      );

      await using screen = await render(
        <TimelineRowCtx value={ROW_CONTEXT}>
          <TimelineToolCard
            entry={entry}
            density="regular"
            disclosureKey={`${entry.id}:${toolName}`}
            defaultExpanded={true}
            readOnly={false}
          />
        </TimelineRowCtx>,
        { router: false },
      );

      const rowSurface = screen.container.querySelector<HTMLElement>("[data-card-surface]");
      expect(rowSurface?.getAttribute("data-card-surface"), toolName).toBe("elevated");
      const summaryBadge = screen.container.querySelector<HTMLElement>(
        "[data-code-engine-summary]",
      );
      expect(summaryBadge?.textContent).toBe("20 ops · 65ms");
      // Top-level status: "ok" must keep the overall card healthy even with a caught child error.
      expect(summaryBadge?.getAttribute("data-failed")).toBeNull();
      expect(
        screen.container
          .querySelector("[data-code-engine-tool-card]")
          ?.getAttribute("data-truncated"),
      ).toBe("true");
      expect(screen.container.textContent).toContain("12 earlier traces omitted");

      const toggles = Array.from(
        screen.container.querySelectorAll<HTMLButtonElement>("[data-code-engine-trace-toggle]"),
      );
      expect(toggles).toHaveLength(8);

      const allParamsText = () =>
        Array.from(screen.container.querySelectorAll("[data-code-engine-trace-params]"))
          .map((el) => el.textContent ?? "")
          .join("\n");

      const fsReadToggle = toggles.find((btn) =>
        btn.textContent?.includes("CodeEngineToolCard.tsx"),
      )!;
      await fsReadToggle.click();
      await vi.waitFor(() => {
        const text = allParamsText();
        expect(text).toContain("startLine:");
        expect(text).toContain("endLine:");
        expect(text).toContain("startMs:");
        expect(text).toContain("0ms");
      });

      const txWriteToggle = toggles.find((btn) =>
        btn.textContent?.includes("apps/web/package.json"),
      )!;
      expect(txWriteToggle.textContent).toContain("t.write");
      expect(txWriteToggle.textContent).toContain("path=apps/web/package.json");
      await txWriteToggle.click();
      await vi.waitFor(() => {
        const text = allParamsText();
        expect(text).toContain("contentBytes:");
        expect(text).toContain("1520");
      });

      const searchToggle = toggles.find((btn) => btn.textContent?.includes("search.rg"))!;
      expect(searchToggle.textContent).toContain("path=@extra/src");
      expect(searchToggle.textContent).not.toContain("pattern=");
      await searchToggle.click();
      await vi.waitFor(() => {
        const text = allParamsText();
        expect(text).toContain("path:");
        expect(text).toContain("@extra/src");
        expect(text).toContain("6ms");
      });

      const shRunToggle = toggles.find((btn) => btn.textContent?.includes("sh.run"))!;
      expect(shRunToggle.textContent).toContain("program=git");
      await shRunToggle.click();
      await vi.waitFor(() => {
        const text = allParamsText();
        expect(text).toContain("program:");
        expect(text).toContain("git");
        expect(text).toContain("14ms");
      });

      const mcpToggle = toggles.find((btn) => btn.textContent?.includes("github.list_issues"))!;
      expect(mcpToggle.textContent).not.toContain("server=github");
      expect(mcpToggle.textContent).not.toContain("tool=list_issues");
      expect(mcpToggle.textContent).toContain("bytes=310");
      await mcpToggle.click();
      await vi.waitFor(() => {
        const text = allParamsText();
        expect(text).toContain("server:");
        expect(text).toContain("github");
        expect(text).toContain("tool:");
        expect(text).toContain("list_issues");
        expect(text).toContain("29ms");
      });

      const taskToggle = toggles.find((btn) => btn.textContent?.includes("dev-server"))!;
      expect(taskToggle.textContent).toContain("tasks.status");
      await taskToggle.click();
      await vi.waitFor(() => {
        const text = allParamsText();
        expect(text).toContain("taskStatus:");
        expect(text).toContain("failed");
        expect(text).toContain("exitCode:");
        expect(text).toContain("1012ms");
      });

      const errorToggles = Array.from(
        screen.container.querySelectorAll<HTMLButtonElement>(
          '[data-code-engine-trace][data-status="error"] [data-code-engine-trace-toggle]',
        ),
      );
      expect(errorToggles).toHaveLength(2);
      await errorToggles[0]!.click();
      await errorToggles[1]!.click();
      await vi.waitFor(() => {
        const errors = Array.from(
          screen.container.querySelectorAll("[data-code-engine-trace-error]"),
        ).map((el) => el.textContent);
        expect(errors).toEqual(["[Denied] Operation denied", "[Denied]"]);
      });

      const outputToggle = screen.getByRole("button", { name: "Output 1 lines" });
      await outputToggle.click();
      expect(
        screen.container.querySelector<HTMLElement>("[data-code-engine-inline-output]")
          ?.textContent,
      ).toBe("done");
    }
  });

  it("renders top-level managed failure summary when compile fails with zero traces and empty or header-only output", async () => {
    for (const [keySuffix, rawOutput, expectedText] of [
      ["empty", "", "[Compile] Compilation failed"],
      [
        "header-only",
        "[ptc compile error | 0 ops | 0ms | trace:0123456789abcdef]",
        "[ptc compile error | 0 ops | 0ms]\n[Compile] Compilation failed",
      ],
    ] as const) {
      const entry = workEntry(
        codeEngineItem([], {
          toolName: "code-engine.exec",
          output: rawOutput,
          metadata: {
            ptc: {
              status: "error",
              durationMs: 0,
              traces: [],
              truncated: false,
              omittedTraces: 0,
              kind: "Compile",
              error: "Compilation failed",
            },
          },
        }),
      );

      await using screen = await render(
        <TimelineRowCtx value={ROW_CONTEXT}>
          <TimelineToolCard
            entry={entry}
            density="regular"
            disclosureKey={`${entry.id}:compile-error:${keySuffix}`}
            defaultExpanded={true}
            readOnly={false}
          />
        </TimelineRowCtx>,
        { router: false },
      );

      const summaryBadge = screen.container.querySelector<HTMLElement>(
        "[data-code-engine-summary]",
      );
      expect(summaryBadge?.getAttribute("data-failed")).toBe("true");
      expect(
        screen.container.querySelector<HTMLElement>("[data-code-engine-inline-output]")
          ?.textContent,
      ).toBe(expectedText);
    }
  });
});
