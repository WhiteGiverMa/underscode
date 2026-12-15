import { RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { TurnDiffSummary } from "../../types";
import { resolveFileChangeCheckpointFallback } from "./V2ItemInspector.logic";

const RUN_ID = RunId.make("run-diff-fallback");

function makeCheckpoint(overrides: Partial<TurnDiffSummary> = {}): TurnDiffSummary {
  return {
    runId: RUN_ID,
    completedAt: "2026-12-11T10:00:05.000Z",
    status: "ready",
    files: [
      {
        path: "apps/web/src/components/DiffPanel.tsx",
        kind: "modified",
        additions: 12,
        deletions: 2,
      },
    ],
    ...overrides,
  } as TurnDiffSummary;
}

describe("resolveFileChangeCheckpointFallback", () => {
  it("matches workspace-relative and absolute paths against the turn's checkpoint summary", () => {
    const checkpoint = makeCheckpoint();

    expect(
      resolveFileChangeCheckpointFallback({
        item: {
          runId: RUN_ID,
          fileName: "G:\\dev\\t3ux\\apps\\web\\src\\components\\DiffPanel.tsx",
        },
        workspaceRoot: "G:/dev/t3ux",
        checkpoints: [checkpoint],
      }),
    ).toEqual({
      turnId: RUN_ID,
      filePath: "apps/web/src/components/DiffPanel.tsx",
    });

    expect(
      resolveFileChangeCheckpointFallback({
        item: {
          runId: RUN_ID,
          fileName: "./apps/web/src/components/DiffPanel.tsx",
        },
        workspaceRoot: "G:/dev/t3ux",
        checkpoints: [checkpoint],
      }),
    ).toEqual({
      turnId: RUN_ID,
      filePath: "apps/web/src/components/DiffPanel.tsx",
    });
  });

  it("matches files inside nested multi-repository checkpoint summaries", () => {
    const checkpoint = makeCheckpoint({
      files: [],
      repositories: [
        {
          cwd: "/workspace/services/api",
          relativePath: "services/api",
          baselineMissing: false,
          files: [{ path: "src/handler.ts", additions: 5, deletions: 1 }],
        } as never,
      ],
    });

    expect(
      resolveFileChangeCheckpointFallback({
        item: {
          runId: RUN_ID,
          fileName: "/workspace/services/api/src/handler.ts",
        },
        workspaceRoot: "/workspace",
        checkpoints: [checkpoint],
      }),
    ).toEqual({
      turnId: RUN_ID,
      filePath: "services/api/src/handler.ts",
    });
  });

  it("returns null for out-of-workspace external paths or turns without covering checkpoints", () => {
    const checkpoint = makeCheckpoint();

    expect(
      resolveFileChangeCheckpointFallback({
        item: {
          runId: RUN_ID,
          fileName: "/G:/dev/oracle/cdp-bridge.mjs",
        },
        workspaceRoot: "G:/dev/t3ux",
        checkpoints: [checkpoint],
      }),
    ).toBeNull();

    expect(
      resolveFileChangeCheckpointFallback({
        item: {
          runId: RunId.make("run-without-checkpoint"),
          fileName: "apps/web/src/components/DiffPanel.tsx",
        },
        workspaceRoot: "G:/dev/t3ux",
        checkpoints: [checkpoint],
      }),
    ).toBeNull();
  });
});
