import { McpServerName, type PtcHarnessMode, type PtcSnapshot } from "@t3tools/contracts";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../../test/render";
import { PtcServerRouteControlView } from "./PtcServerRouteControl";
import { summarizePtcServerRoute } from "./ptcSettings.logic";
import { PtcSettingsCardBody } from "./PtcSettingsSection";

function makeSnapshot(overrides: Partial<PtcSnapshot> = {}): PtcSnapshot {
  return {
    revision: "rev-42",
    enabled: false,
    harnesses: {
      antigravity: { enabled: true, supported: true },
      claudeAgent: { enabled: true, supported: true },
      codex: { enabled: true, supported: true },
      cursor: { enabled: true, supported: true },
      opencode: { enabled: false, supported: true, reason: "native_execute" },
      pi: { enabled: false, supported: false, reason: "unsupported" },
    },
    pins: [],
    engine: { status: "idle" },
    routes: [],
    pendingReconnect: false,
    ...overrides,
  };
}

describe("PtcSettingsSection and PtcServerRouteControl", () => {
  it("switches from direct to off, folded and back while Pi stays unsupported", async () => {
    const onToggleEnabled = vi.fn();
    function Card() {
      const [mode, setMode] = useState<PtcHarnessMode>("direct");
      const { harnesses } = makeSnapshot();
      return (
        <PtcSettingsCardBody
          snapshot={makeSnapshot({
            harnesses: {
              ...harnesses,
              opencode: { ...harnesses.opencode, enabled: mode === "fold", mode },
            },
          })}
          canEdit
          editDisabledReason={undefined}
          rootLockedReason={undefined}
          harnessLockedReason={() => undefined}
          mutating={false}
          onToggleEnabled={onToggleEnabled}
          onChangeHarness={(harness, next) => {
            if (harness === "opencode") setMode(next);
          }}
        />
      );
    }
    await using screen = await render(<Card />);

    expect(screen.container.textContent).toContain("Enable underscode Code Mode (PTC)");
    expect(screen.container.textContent).toContain(
      "Code Mode powered by underscode (via Code Engine)",
    );
    expect(screen.container.querySelector("a[href]")).toBeNull();

    const piRow = screen.container.querySelector('[data-ptc-harness-row="pi"]');
    expect(piRow?.textContent).toContain("Not supported yet");
    expect(piRow?.querySelector('[role="combobox"]')).toBeNull();

    const opencodeRow = screen.container.querySelector('[data-ptc-harness-row="opencode"]');
    expect(opencodeRow?.textContent).toContain("Built-in native Code Mode (execute)");

    const masterSwitch = page.getByRole("switch", {
      name: "Enable underscode Code Mode (PTC)",
    });
    await userEvent.click(masterSwitch);
    expect(onToggleEnabled).toHaveBeenCalledWith(true);

    const mode = page.getByRole("combobox", { name: "User MCP servers for OpenCode" });
    await expect.element(mode).toHaveTextContent("Direct (missing only)");
    for (const name of ["Skip user MCP servers", "PTC folded", "Direct (missing only)"]) {
      await userEvent.click(mode);
      await userEvent.click(page.getByRole("option", { name }));
      await expect.element(mode).toHaveTextContent(name);
    }
  });

  it("shows engine unavailable alert when enabled and enforces read-only permissions", async () => {
    await using screen = await render(
      <PtcSettingsCardBody
        snapshot={makeSnapshot({
          enabled: true,
          engine: { status: "missing" },
        })}
        canEdit={false}
        editDisabledReason="This connection lacks permission to change settings on the selected environment."
        rootLockedReason={undefined}
        harnessLockedReason={() => undefined}
        mutating={false}
        onToggleEnabled={vi.fn()}
        onChangeHarness={vi.fn()}
      />,
    );

    expect(screen.container.querySelector('[data-ptc-engine-alert="true"]')).not.toBeNull();
    const masterSwitch = page.getByRole("switch", {
      name: "Enable underscode Code Mode (PTC)",
    });
    await expect.element(masterSwitch).toBeDisabled();
  });

  it("renders route badges and toggles Pin on MCP server rows", async () => {
    const github = { projectId: null, name: McpServerName.make("github") };
    const context7 = { projectId: null, name: McpServerName.make("context7") };
    const snapshot = makeSnapshot({
      enabled: true,
      engine: { status: "ready", version: "1.0.0" },
      routes: [
        { server: github, harness: "codex", route: "folded", conflict: "unknown" },
        {
          server: context7,
          harness: "codex",
          route: "folded",
          conflict: "suppressed",
          reason: "native_server",
        },
      ],
    });
    const onToggleGithubPin = vi.fn();

    await using screen = await render(
      <>
        <PtcServerRouteControlView
          serverName="github"
          summary={summarizePtcServerRoute(snapshot, github)}
          canEdit
          editDisabledReason={undefined}
          lockedReason={undefined}
          onTogglePin={onToggleGithubPin}
        />
        <PtcServerRouteControlView
          serverName="context7"
          summary={summarizePtcServerRoute(snapshot, context7)}
          canEdit
          editDisabledReason={undefined}
          lockedReason={undefined}
          onTogglePin={vi.fn()}
        />
      </>,
    );

    expect(screen.container.querySelector('[data-ptc-route-badge="folded"]')).not.toBeNull();
    expect(screen.container.querySelector('[data-ptc-route-badge="conflict"]')).not.toBeNull();

    const pinButton = page.getByRole("button", { name: "Pin github to top-level direct" });
    await userEvent.click(pinButton);
    expect(onToggleGithubPin).toHaveBeenCalledTimes(1);
  });
});
