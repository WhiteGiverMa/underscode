import { describe, expect, it } from "vite-plus/test";
import {
  canToolCardExpand,
  deriveTimelineToolCardModel,
  isCodeEngineToolCardEntry,
  isElevatedToolCardSurface,
  isShellToolCardEntry,
} from "./timelineToolCardModel";
import type { TimelineWorkEntry } from "./timelineRowContext";
import { makeToolEntry } from "../../test-fixtures";

const entry = makeToolEntry;

describe("timeline tool card model", () => {
  it("derives compact targets, expansion eligibility, diff stats, status tones, and card matchers", () => {
    const fileChange = entry({
      changedFiles: ["/repo/src/a.ts", "/repo/src/b.ts"],
      structuredPayload: {
        type: "file_change",
        fileName: "/repo/src/a.ts",
        diffStr: "@@ -1 +1,2 @@\n-old\n+new\n+extra",
      } as TimelineWorkEntry["structuredPayload"],
    });
    expect(
      deriveTimelineToolCardModel({
        entry: fileChange,
        density: "compact",
        workspaceRoot: "/repo",
      }),
    ).toMatchObject({
      label: "repo/src/a.ts (+1)",
      diff: { additions: 2, deletions: 1 },
    });

    const emptySearch = entry({
      itemType: "file_search",
      projectedItem: {
        item: { type: "file_search", pattern: "needle", results: [] },
      } as unknown as TimelineWorkEntry["projectedItem"],
    });
    expect(canToolCardExpand(emptySearch, { target: "needle" })).toBe(false);
    expect(canToolCardExpand(emptySearch, { target: "needle", labelCutOff: true })).toBe(true);
    const read = entry({
      structuredPayload: {
        type: "dynamic_tool",
        toolName: "read_file",
        input: { path: "/repo/src/a.ts" },
      } as TimelineWorkEntry["structuredPayload"],
    });
    expect(canToolCardExpand(read, { target: "Read src/a.ts", workspaceRoot: "/repo" })).toBe(true);

    const failed = deriveTimelineToolCardModel({
      entry: entry({ toolLifecycleStatus: "failed" }),
      density: "regular",
    });
    expect(failed.failed).toBe(true);
    expect(failed.iconClassName).toBe("text-tool-error-icon/40");
    const warning = deriveTimelineToolCardModel({
      entry: entry({ sourceActivityKind: "runtime.warning" }),
      density: "regular",
    });
    expect(warning.warning).toBe(true);
    expect(warning.iconClassName).toBe("text-warning");

    for (const toolName of [
      "code-engine.exec",
      "code_engine.exec",
      "codeengine.exec",
      "mcp__code-engine__exec",
      "t3u-0123abcd-code-engine_exec",
      "underscode-ce.exec",
      "underscode_ce.exec",
      "mcp__underscode-ce__exec",
      "Run mcp_underscode-ce_exec",
      "t3u-0123abcd-underscode-ce_exec",
    ]) {
      const ceEntry = entry({
        structuredPayload: {
          type: "dynamic_tool",
          toolName,
        } as TimelineWorkEntry["structuredPayload"],
      });
      expect(isCodeEngineToolCardEntry(ceEntry), toolName).toBe(true);
      expect(isElevatedToolCardSurface(ceEntry), toolName).toBe(true);
    }
    for (const nonCeExecToolName of ["exec", "custom__exec", "mcp__other__exec"]) {
      const nonCeExecEntry = entry({
        structuredPayload: {
          type: "dynamic_tool",
          toolName: nonCeExecToolName,
        } as TimelineWorkEntry["structuredPayload"],
      });
      expect(isCodeEngineToolCardEntry(nonCeExecEntry), nonCeExecToolName).toBe(false);
      expect(isElevatedToolCardSurface(nonCeExecEntry), nonCeExecToolName).toBe(true);
    }
    expect(
      isElevatedToolCardSurface(
        entry({
          structuredPayload: {
            type: "dynamic_tool",
            toolName: "read_file",
          } as TimelineWorkEntry["structuredPayload"],
        }),
      ),
    ).toBe(false);
    expect(isShellToolCardEntry(entry({ command: "echo hi" }))).toBe(true);

    const settledExitOne = deriveTimelineToolCardModel({
      entry: entry({
        itemType: "command_execution",
        command: "rg foo src",
        toolLifecycleStatus: "completed",
        structuredPayload: {
          type: "command_execution",
          input: "rg foo src",
          exitCode: 1,
        } as TimelineWorkEntry["structuredPayload"],
      }),
      density: "regular",
    });
    expect(settledExitOne.failed).toBe(true);
    expect(settledExitOne.nonZeroExitCode).toBe(1);

    const runningExitUndefined = deriveTimelineToolCardModel({
      entry: entry({
        itemType: "command_execution",
        command: "vp test",
        toolLifecycleStatus: "inProgress",
        structuredPayload: {
          type: "command_execution",
          input: "vp test",
          exitCode: 1,
        } as TimelineWorkEntry["structuredPayload"],
      }),
      density: "regular",
    });
    expect(runningExitUndefined.nonZeroExitCode).toBeNull();

    const settledZeroExit = deriveTimelineToolCardModel({
      entry: entry({
        itemType: "command_execution",
        command: "vp test",
        toolLifecycleStatus: "completed",
        structuredPayload: {
          type: "command_execution",
          input: "vp test",
          exitCode: 0,
        } as TimelineWorkEntry["structuredPayload"],
      }),
      density: "regular",
    });
    expect(settledZeroExit.nonZeroExitCode).toBeNull();
  });

  it("expands code-engine trace metadata only when projectedItem has valid traces or top-level failure summary", () => {
    const payload = {
      type: "dynamic_tool",
      toolName: "code-engine.exec",
      input: {},
      metadata: {
        ptc: {
          traces: [
            {
              seq: 1,
              wave: 1,
              capability: "fs.read",
              target: "apps/web/src/a.ts",
              startMs: 1,
              durationMs: 4,
              status: "ok",
              startLine: 1,
              endLine: 40,
              bytes: 512,
            },
          ],
        },
      },
    } as unknown as TimelineWorkEntry["structuredPayload"];
    const tool = entry({
      structuredPayload: payload,
      projectedItem: { item: payload } as unknown as TimelineWorkEntry["projectedItem"],
    });
    expect(canToolCardExpand(tool, { target: "Executed code" })).toBe(true);

    // Without projectedItem, CodeEngineToolCardDetails cannot render, so canExpand stays false.
    const payloadOnly = entry({ structuredPayload: payload });
    expect(canToolCardExpand(payloadOnly, { target: "Executed code" })).toBe(false);

    // Malformed-only trace entries do not count as expandable traces.
    const malformedPayload = {
      type: "dynamic_tool",
      toolName: "code-engine.exec",
      input: {},
      metadata: {
        ptc: {
          traces: [null, { capability: "" }],
        },
      },
    } as unknown as TimelineWorkEntry["structuredPayload"];
    const malformedTool = entry({
      structuredPayload: malformedPayload,
      projectedItem: { item: malformedPayload } as unknown as TimelineWorkEntry["projectedItem"],
    });
    expect(canToolCardExpand(malformedTool, { target: "Executed code" })).toBe(false);

    // Top-level compile error with 0 traces is expandable so the safe summary is reachable.
    const topLevelErrorPayload = {
      type: "dynamic_tool",
      toolName: "code-engine.exec",
      input: {},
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
    } as unknown as TimelineWorkEntry["structuredPayload"];
    const topLevelErrorTool = entry({
      structuredPayload: topLevelErrorPayload,
      projectedItem: {
        item: topLevelErrorPayload,
      } as unknown as TimelineWorkEntry["projectedItem"],
    });
    expect(canToolCardExpand(topLevelErrorTool, { target: "Executed code" })).toBe(true);
  });

  it("routes OpenCode Code Mode execute entries to CodeEngineToolCard only for driver opencode", () => {
    const opencodePayload = {
      type: "dynamic_tool",
      toolName: "execute",
      nativeItemRef: { driver: "opencode", nativeId: "call-exec-1", rawType: "tool_call" },
      input: {},
      metadata: {
        toolCalls: [{ tool: "session.peers", status: "completed", input: {} }],
      },
    } as unknown as TimelineWorkEntry["structuredPayload"];
    const opencodeEntry = entry({
      structuredPayload: opencodePayload,
      projectedItem: { item: opencodePayload } as unknown as TimelineWorkEntry["projectedItem"],
    });
    expect(isCodeEngineToolCardEntry(opencodeEntry)).toBe(true);
    expect(isElevatedToolCardSurface(opencodeEntry)).toBe(true);
    expect(canToolCardExpand(opencodeEntry, { target: "Execute" })).toBe(true);

    const otherDriverEntry = entry({
      structuredPayload: {
        type: "dynamic_tool",
        toolName: "execute",
        nativeItemRef: { driver: "codex", nativeId: "call-exec-2", rawType: "tool_call" },
        input: { code: "return 1;" },
      } as unknown as TimelineWorkEntry["structuredPayload"],
    });
    expect(isCodeEngineToolCardEntry(otherDriverEntry)).toBe(false);
    expect(isElevatedToolCardSurface(otherDriverEntry)).toBe(false);
  });

  it("uses toolSummary fallback for code-engine exec labels in both regular and compact densities", () => {
    const summaryFallbackPayload = {
      type: "dynamic_tool",
      toolName: "code-engine.exec",
      title: "Run mcp_code-engine_exec",
      input: {
        code: "const res = await fs.read('package.json');\nreturn res;",
        toolSummary: "Read package manifest",
      },
    } as unknown as TimelineWorkEntry["structuredPayload"];
    const summaryEntry = entry({
      structuredPayload: summaryFallbackPayload,
      projectedItem: {
        item: summaryFallbackPayload,
      } as unknown as TimelineWorkEntry["projectedItem"],
    });
    expect(deriveTimelineToolCardModel({ entry: summaryEntry, density: "regular" }).label).toBe(
      "Read package manifest",
    );
    expect(deriveTimelineToolCardModel({ entry: summaryEntry, density: "compact" }).label).toBe(
      "Read package manifest",
    );

    const commentWinsPayload = {
      type: "dynamic_tool",
      toolName: "code-engine.exec",
      input: {
        code: "// Inspect package manifest\nconst res = await fs.read('package.json');",
        toolSummary: "Read package manifest",
      },
    } as unknown as TimelineWorkEntry["structuredPayload"];
    const commentEntry = entry({
      structuredPayload: commentWinsPayload,
      projectedItem: {
        item: commentWinsPayload,
      } as unknown as TimelineWorkEntry["projectedItem"],
    });
    expect(deriveTimelineToolCardModel({ entry: commentEntry, density: "regular" }).label).toBe(
      "Inspect package manifest",
    );
    expect(deriveTimelineToolCardModel({ entry: commentEntry, density: "compact" }).label).toBe(
      "Inspect package manifest",
    );
  });
});
