import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerConfig,
  type ServerProvider,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { accountUsageMetricsKey, type AccountUsageMetrics } from "./UsageLimits";
import { UsageLimitsPooled } from "./UsageLimitsPooled";

const FIXED_NOW = Date.parse("2026-12-18T12:00:00.000Z");
const ENV_ID = EnvironmentId.make("local-pc");

function makeAgyProvider(input: {
  readonly instanceId: string;
  readonly displayName: string;
  readonly email: string;
  readonly accentColor: string;
  readonly limits: NonNullable<ServerProvider["usageLimits"]>;
}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(input.instanceId),
    driver: ProviderDriverKind.make("antigravity"),
    displayName: input.displayName,
    accentColor: input.accentColor,
    enabled: true,
    status: "ready",
    checkedAt: "2026-12-18T11:58:00.000Z",
    installed: true,
    version: "1.5.30",
    auth: { status: "authenticated", email: input.email, label: "Google account" },
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: input.limits,
  };
}

function makePresentations() {
  const providers: ServerProvider[] = [
    makeAgyProvider({
      instanceId: "agy-izumi",
      displayName: "Izumi Hoka",
      email: "izumi.hoka@example.com",
      accentColor: "#b384d1",
      limits: {
        checkedAt: "2026-12-18T11:58:00.000Z",
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Session",
            usedPercent: 0,
            remainingFraction: 1,
            resetsAt: "2026-12-18T12:03:00.000Z",
            windowDurationMins: 300,
            estimatedFullUsd: 21,
            estimatedRemainingUsd: 21,
          },
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 37,
            remainingFraction: 0.63,
            resetsAt: "2026-12-20T06:00:00.000Z",
            windowDurationMins: 10080,
            estimatedFullUsd: 112,
            estimatedRemainingUsd: 70.56,
          },
          {
            id: "3p-5h",
            kind: "session",
            label: "Claude and GPT session",
            usedPercent: 86,
            remainingFraction: 0.14,
            resetsAt: "2026-12-18T16:15:00.000Z",
            windowDurationMins: 300,
            estimatedFullUsd: 16,
            estimatedRemainingUsd: 2.24,
          },
          {
            id: "3p-weekly",
            kind: "weekly",
            label: "Claude and GPT weekly",
            usedPercent: 43,
            remainingFraction: 0.57,
            resetsAt: "2026-12-25T11:00:00.000Z",
            windowDurationMins: 10080,
            estimatedFullUsd: 68,
            estimatedRemainingUsd: 38.76,
          },
        ],
      },
    }),
    makeAgyProvider({
      instanceId: "agy-taki",
      displayName: "Shiinataki",
      email: "shiinataki@example.com",
      accentColor: "#6c439e",
      limits: {
        checkedAt: "2026-12-18T11:58:00.000Z",
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Session",
            usedPercent: 0,
            remainingFraction: 1,
            resetsAt: "2026-12-18T16:26:00.000Z",
            windowDurationMins: 300,
            estimatedFullUsd: 21,
            estimatedRemainingUsd: 21,
          },
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 14,
            remainingFraction: 0.8562,
            resetsAt: "2026-12-20T01:00:00.000Z",
            windowDurationMins: 10080,
            estimatedFullUsd: 267.38,
            estimatedRemainingUsd: 228.93,
          },
          {
            id: "3p-5h",
            kind: "session",
            label: "Claude and GPT session",
            usedPercent: 0,
            remainingFraction: 1,
            windowDurationMins: 300,
          },
          {
            id: "3p-weekly",
            kind: "weekly",
            label: "Claude and GPT weekly",
            usedPercent: 0,
            remainingFraction: 1,
            windowDurationMins: 10080,
          },
        ],
      },
    }),
    makeAgyProvider({
      instanceId: "agy-sakiko",
      displayName: "Togawa Sakiko",
      email: "togawa.sakiko@example.com",
      accentColor: "#7394c4",
      limits: {
        checkedAt: "2026-12-18T11:58:00.000Z",
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Session",
            usedPercent: 0,
            remainingFraction: 1,
            resetsAt: "2026-12-18T16:31:00.000Z",
            windowDurationMins: 300,
            estimatedFullUsd: 22,
            estimatedRemainingUsd: 22,
          },
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 36,
            remainingFraction: 0.64,
            resetsAt: "2026-12-20T01:00:00.000Z",
            windowDurationMins: 10080,
            estimatedFullUsd: 118,
            estimatedRemainingUsd: 75.52,
          },
          {
            id: "3p-5h",
            kind: "session",
            label: "Claude and GPT session",
            usedPercent: 0,
            remainingFraction: 1,
            windowDurationMins: 300,
            estimatedFullUsd: 17,
            estimatedRemainingUsd: 17,
          },
          {
            id: "3p-weekly",
            kind: "weekly",
            label: "Claude and GPT weekly",
            usedPercent: 22,
            remainingFraction: 0.78,
            resetsAt: "2026-12-20T11:00:00.000Z",
            windowDurationMins: 10080,
            estimatedFullUsd: 70,
            estimatedRemainingUsd: 54.6,
          },
        ],
      },
    }),
    makeAgyProvider({
      instanceId: "agy-team",
      displayName: "Agy Team",
      email: "dev@team-workspace.com",
      accentColor: "#8c7bd1",
      limits: {
        checkedAt: "2026-12-18T11:58:00.000Z",
        windows: [],
        managedQuotaNotice: true,
        managedQuotaDescription: "Workspace managed subscription.",
      },
    }),
  ];

  const driver = ProviderDriverKind.make("antigravity");
  const metrics = new Map<string, AccountUsageMetrics>([
    [
      accountUsageMetricsKey(driver, ProviderInstanceId.make("agy-izumi")),
      { spend24hUsd: 9.52, sessions24h: 5, spend5hUsd: 2.1, spend7dUsd: 38.4, sessions7d: 14 },
    ],
    [
      accountUsageMetricsKey(driver, ProviderInstanceId.make("agy-taki")),
      { spend24hUsd: 4.85, sessions24h: 3, spend5hUsd: 1.2, spend7dUsd: 19.2, sessions7d: 9 },
    ],
    [
      accountUsageMetricsKey(driver, ProviderInstanceId.make("agy-sakiko")),
      { spend24hUsd: 0, sessions24h: 0, spend5hUsd: 0, spend7dUsd: 39.82, sessions7d: 3 },
    ],
    [
      accountUsageMetricsKey(driver, ProviderInstanceId.make("agy-team")),
      { spend24hUsd: 6.4, sessions24h: 6, spend5hUsd: 1.85, spend7dUsd: 24.6, sessions7d: 6 },
    ],
  ]);

  const presentations = new Map([
    [
      ENV_ID,
      {
        entry: { target: { label: "Local PC" } },
        serverConfig: { providers } as unknown as ServerConfig,
      },
    ],
  ]) as unknown as Parameters<typeof UsageLimitsPooled>[0]["presentations"];

  return { presentations, metrics };
}

it("renders By-account monochrome cards with single-weight $XX/$YY capacity, zero zebra hatch/tick, Team peer card, Pooled toggle, drill-down, and ClearType-safe resting styles", async () => {
  const { presentations, metrics } = makePresentations();
  const onSelectAccount = vi.fn();

  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <UsageLimitsPooled
        presentations={presentations}
        now={FIXED_NOW}
        accountMetrics={metrics}
        onSelectAccount={onSelectAccount}
      />
    </RegistryContext.Provider>,
  );

  await expect.element(screen.getByText("Izumi Hoka")).toBeVisible();
  await expect.element(screen.getByText("Shiinataki")).toBeVisible();
  await expect.element(screen.getByText("Togawa Sakiko")).toBeVisible();
  await expect.element(screen.getByText("Agy Team")).toBeVisible();

  // Calibrated inline $XX/$YY always renders current-cycle consumed USD over estimated 100% full USD capacity.
  await expect.element(screen.getByText("$41/$112")).toBeVisible();
  await expect.element(screen.getByText("$38/$267")).toBeVisible();
  await expect.element(screen.getByText("$0/$17")).toBeVisible();
  // Sibling account cards never mix 7d and 24h periods when an account had $0 spend in the past 24h.
  expect(screen.container.textContent).not.toContain("7d $39.82");
  expect(screen.container.textContent).toContain("24h $0.00");

  // Team empty-bucket account renders as a peer card with compact weekly spend and zero warning alerts.
  await expect.element(screen.getByText("$25")).toBeVisible();
  expect(screen.container.querySelector('[role="alert"]')).toBeNull();
  // Outer limits cards never expose blurred emails or colored initials circles.
  expect(screen.container.textContent).not.toContain("izumi.hoka@example.com");

  const cards = [...screen.container.querySelectorAll<HTMLElement>("[data-account-limit-card]")];
  expect(cards).toHaveLength(4);

  // ClearType resting zero GPU compositing, monochrome text (no var(--seg-color) dyeing), zero zebra hatch & zero border-left accent bar invariant.
  for (const card of cards) {
    expect(card.innerHTML).not.toContain("repeating-linear-gradient");
    const cardStyle = globalThis.getComputedStyle(card);
    expect(cardStyle.borderLeftWidth).toBe(cardStyle.borderRightWidth);
    expect(cardStyle.transform).toBe("none");
    expect(cardStyle.filter).toBe("none");
    expect(cardStyle.backdropFilter).toBe("none");
    expect(cardStyle.willChange).toBe("auto");
    expect(cardStyle.opacity).toBe("1");

    for (const span of card.querySelectorAll<HTMLElement>("span")) {
      expect(span.getAttribute("style") ?? "").not.toContain("--seg-color");
      const spanStyle = globalThis.getComputedStyle(span);
      expect(spanStyle.transform).toBe("none");
      expect(spanStyle.filter).toBe("none");
      expect(spanStyle.backdropFilter).toBe("none");
      expect(spanStyle.opacity).toBe("1");
    }
  }

  // Clicking an account card drills down with its exact instanceId.
  await screen.getByRole("button", { name: /Izumi Hoka/ }).click();
  expect(onSelectAccount).toHaveBeenCalledTimes(1);
  expect(onSelectAccount.mock.calls[0]?.[0]?.instanceId).toBe("agy-izumi");

  // Switching to Pooled view renders pooled window cards while preserving the managed Team card.
  await screen.getByRole("button", { name: "Pooled" }).click();
  await expect.element(screen.getByText("Agy Team")).toBeVisible();
});

it("renders both refill countdown and $XX/$YY capacity side by side on single-account pooled bars", async () => {
  const singleProvider = makeAgyProvider({
    instanceId: "antigravity",
    displayName: "Antigravity",
    email: "single@example.com",
    accentColor: "#6c439e",
    limits: {
      checkedAt: "2026-12-18T11:58:00.000Z",
      windows: [
        {
          id: "gemini-5h",
          kind: "session",
          label: "Session",
          usedPercent: 1.67,
          remainingFraction: 0.9833,
          resetsAt: "2026-12-18T15:58:00.000Z",
          windowDurationMins: 300,
          estimatedFullUsd: 67.09,
          estimatedRemainingUsd: 65.97,
        },
        {
          id: "gemini-weekly",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 72.36,
          remainingFraction: 0.2764,
          resetsAt: "2026-12-19T18:00:00.000Z",
          windowDurationMins: 10080,
          estimatedFullUsd: 373.29,
          estimatedRemainingUsd: 103.18,
        },
        {
          id: "3p-5h",
          kind: "session",
          label: "Claude and GPT session",
          usedPercent: 0,
          remainingFraction: 1,
          windowDurationMins: 300,
        },
      ],
    },
  });

  const presentations = new Map([
    [
      ENV_ID,
      {
        entry: { target: { label: "Local PC" } },
        serverConfig: { providers: [singleProvider] } as unknown as ServerConfig,
      },
    ],
  ]) as unknown as Parameters<typeof UsageLimitsPooled>[0]["presentations"];

  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <UsageLimitsPooled presentations={presentations} now={FIXED_NOW} />
    </RegistryContext.Provider>,
  );

  // Both refill countdown and calibrated USD pair render simultaneously on each active window bar.
  await expect.element(screen.getByText("$1.1/$67")).toBeVisible();
  await expect.element(screen.getByText("$270/$373")).toBeVisible();
  await expect.element(screen.getByText(/↻ 3h 58m/)).toBeVisible();
  await expect.element(screen.getByText(/↻ 1d 6h/)).toBeVisible();
});
