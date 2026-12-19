import { ChatGptUsageButton } from "../settings/ChatGptUsageButton";
import { RedactedSensitiveText } from "../settings/RedactedSensitiveText";
import {
  collectLimitAccounts,
  usesChatGptSharing,
  type LimitAccount,
} from "@t3tools/shared/usageLimits";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { useAtomValue } from "@effect/atom-react";
import type { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Atom } from "effect/reactivity";
import {
  USAGE_CONTRACT_VERSION,
  type EnvironmentId,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
  type UsageProviderKind,
  type UsageSummaryInput,
} from "@t3tools/contracts";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import { CircleAlertIcon, ChevronDownIcon, InfoIcon, SlidersHorizontalIcon } from "lucide-react";
import { T, useGT, useLocale, useMessages, Var, plural, part } from "gt-react";
import { Fragment, useEffect, useEffectEvent, useRef, useState } from "react";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Cause from "effect/Cause";
import {
  environmentIdsKey,
  refreshUsageLimits,
  withoutUsageProviders,
} from "@t3tools/client-runtime/state/usage";
import {
  updatingProvidersLabel,
  usageEnvironmentProgress,
  usageLoadingState,
} from "@t3tools/client-runtime/state/usage-progress";

import {
  isCompatibleUsageContractVersion,
  isModelCostUnknown,
  type DailyTotals,
  type HourlyTotals,
  type MergedUsage,
} from "@t3tools/shared/usageMerge";

import { cn } from "../../lib/utils";
import {
  handleHighlightedPinKeyDown,
  isPinnedSectionBoundary,
  useSetEnvironmentPinned,
} from "../../hooks/useEnvironmentPin";
import { useOrderWhileOpen } from "../../hooks/useOrderWhileOpen";
import { usePrimarySettings } from "../../hooks/useSettings";
import { resolveHour12 } from "../../timestampFormat";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentPresentations } from "../../state/presentation";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../../state/server";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { isModelPickerOpen } from "../../modelPickerVisibility";
import { shortcutLabelForCommand } from "../../keybindings";
import { mergeAnsweredUsage, useUsage, type EnvironmentUsageStatus } from "../../state/usage";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  enumerateDays,
  enumerateHourStarts,
  formatCount,
  formatDateTimeShort,
  formatDayShort,
  formatPercent,
  formatTokens,
  formatUsd,
  makeBillingCycleWindow,
  makeWindow,
  type BillingCycleWindowAnchor,
} from "@t3tools/shared/usageFormat";
import { formatUsageContractMismatch, usageSourceMessages } from "@t3tools/shared/usageFormatCopy";
import { Button, InlineButton } from "../ui/button";
import { ProjectPinButton } from "../ProjectPinButton";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { AppRouteModal, AppRouteModalClose } from "../AppRouteModal";
import { Skeleton } from "../ui/skeleton";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { UsageAccessQuestion, type UsageAccessPrompt } from "./UsageAccessDialog";
import { UsageLimitsSection } from "./UsageLimits";
import { UsagePriceOverrides } from "./UsagePriceOverrides";
import { UsageProviderChart } from "./UsageProviderChart";
import { SpeedPremium, UsageModelDialog } from "./UsageModelDialog";
import { UsageShareBar } from "./UsageShareBar";
import {
  breakdownHourLabel,
  costTypeSegments,
  modelShare,
  sortModelsByTokens,
  speedCostSegments,
  tokenTypeSegments,
} from "./usageBreakdown";
import {
  METRIC_OPTIONS,
  WINDOW_OPTIONS,
  resolveUsageShortcut,
  type UsageMetric,
  type UsageWindowPeriod,
} from "./usageShortcuts";
import {
  PROVIDER_ORDER,
  PROVIDER_PRESENTATION,
  providersWithUsage,
  rankProvidersByMetric,
} from "./usageProviders";
import {
  readUsagePagePreferences,
  saveUsagePagePreferences,
  type UsageLimitsLayout,
  type UsagePagePreferences,
} from "./usagePagePreferences";

export interface SelectedUsageAccount {
  readonly provider: UsageProviderKind;
  readonly instanceId: ProviderInstanceId | null;
  readonly displayName: string;
  readonly email?: string | undefined;
  readonly accentColor?: string | undefined;
  readonly cameFromLimits?: boolean | undefined;
}

interface ProviderAccountRow {
  readonly provider: UsageProviderKind;
  readonly instanceId: ProviderInstanceId | null;
  readonly displayName: string;
  readonly email: string | undefined;
  readonly accentColor: string;
  readonly sessions: number;
  readonly costUsd: number;
  readonly totalTokens: number;
  readonly costShare: number;
  readonly tokenShare: number;
}

function usageProviderForDriver(driver: ServerProvider["driver"]): UsageProviderKind | undefined {
  return PROVIDER_ORDER.find((provider) => PROVIDER_PRESENTATION[provider].driverKind === driver);
}

function filterEnvironmentsForAccount(
  environments: readonly EnvironmentUsageStatus[],
  account: SelectedUsageAccount,
): readonly EnvironmentUsageStatus[] {
  return environments.map((environment) =>
    environment.summary === null
      ? environment
      : {
          ...environment,
          summary: {
            ...environment.summary,
            buckets: environment.summary.buckets.filter(
              (bucket) =>
                bucket.provider === account.provider &&
                (bucket.instanceId ?? null) === account.instanceId,
            ),
            sources: environment.summary.sources.filter(
              (source) =>
                source.fingerprint.provider === account.provider &&
                (source.instanceId ?? null) === account.instanceId,
            ),
          },
        },
  );
}

function collectProviderAccountRows(
  presentationsWithProviders: ReadonlyMap<
    EnvironmentId,
    { readonly serverConfig: { readonly providers: readonly ServerProvider[] } | null }
  >,
  selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null,
  unfilteredMerged: MergedUsage,
  unboundLabel: string,
): ReadonlyMap<UsageProviderKind, readonly ProviderAccountRow[]> {
  const configuredByKey = new Map<
    string,
    {
      readonly provider: UsageProviderKind;
      readonly instanceId: ProviderInstanceId;
      readonly displayName: string;
      readonly email: string | undefined;
      readonly accentColor: string;
    }
  >();
  const configuredCountByProvider = new Map<UsageProviderKind, number>();

  for (const [environmentId, presentation] of presentationsWithProviders) {
    if (selectedEnvironmentIds !== null && !selectedEnvironmentIds.has(environmentId)) continue;
    for (const serverProvider of presentation.serverConfig?.providers ?? []) {
      if (!serverProvider.enabled) continue;
      const provider = usageProviderForDriver(serverProvider.driver);
      if (!provider) continue;
      const key = `${provider}:${serverProvider.instanceId}`;
      if (!configuredByKey.has(key)) {
        configuredByKey.set(key, {
          provider,
          instanceId: serverProvider.instanceId,
          displayName: serverProvider.displayName?.trim() || PROVIDER_PRESENTATION[provider].label,
          email: serverProvider.auth.email,
          accentColor:
            normalizeProviderAccentColor(serverProvider.accentColor) ??
            PROVIDER_PRESENTATION[provider].color,
        });
        configuredCountByProvider.set(provider, (configuredCountByProvider.get(provider) ?? 0) + 1);
      }
    }
  }

  const byProvider = new Map<UsageProviderKind, ProviderAccountRow[]>();
  const seenKeys = new Set<string>();

  for (const entry of unfilteredMerged.instances) {
    if (entry.costUsd <= 0 && entry.totalTokens <= 0) continue;
    const key = `${entry.provider}:${entry.instanceId ?? "__unbound__"}`;
    seenKeys.add(key);
    const meta = entry.instanceId
      ? configuredByKey.get(`${entry.provider}:${entry.instanceId}`)
      : undefined;
    const row: ProviderAccountRow = {
      provider: entry.provider,
      instanceId: entry.instanceId,
      displayName:
        meta?.displayName ?? (entry.instanceId === null ? unboundLabel : String(entry.instanceId)),
      email: meta?.email,
      accentColor: meta?.accentColor ?? PROVIDER_PRESENTATION[entry.provider].color,
      sessions: entry.sessions,
      costUsd: entry.costUsd,
      totalTokens: entry.totalTokens,
      costShare: entry.costShare,
      tokenShare: entry.tokenShare,
    };
    const list = byProvider.get(entry.provider);
    if (list) list.push(row);
    else byProvider.set(entry.provider, [row]);
  }

  for (const [key, meta] of configuredByKey) {
    if (seenKeys.has(key)) continue;
    if (
      (configuredCountByProvider.get(meta.provider) ?? 0) <= 1 &&
      !byProvider.has(meta.provider)
    ) {
      continue;
    }
    const row: ProviderAccountRow = {
      provider: meta.provider,
      instanceId: meta.instanceId,
      displayName: meta.displayName,
      email: meta.email,
      accentColor: meta.accentColor,
      sessions: 0,
      costUsd: 0,
      totalTokens: 0,
      costShare: 0,
      tokenShare: 0,
    };
    const list = byProvider.get(meta.provider);
    if (list) list.push(row);
    else byProvider.set(meta.provider, [row]);
  }

  for (const [provider, rows] of byProvider) {
    byProvider.set(
      provider,
      rows.toSorted(
        (left, right) =>
          right.costUsd - left.costUsd ||
          right.totalTokens - left.totalTokens ||
          left.displayName.localeCompare(right.displayName),
      ),
    );
  }
  return byProvider;
}

function isUsageMetric(value: string | null | undefined): value is UsageMetric {
  return METRIC_OPTIONS.some((option) => option.value === value);
}

function parseUsageWindowPeriod(value: string | null | undefined): UsageWindowPeriod | null {
  if (value === "cycle") return "cycle";
  if (!value) return null;
  const numeric = Number(value);
  const matched = WINDOW_OPTIONS.find((option) => option.period === numeric);
  return matched ? matched.period : null;
}

function windowKindPriority(kind: ServerProviderUsageWindow["kind"]): number {
  switch (kind) {
    case "monthly":
      return 3;
    case "weekly":
      return 2;
    case "session":
      return 1;
    default:
      return 0;
  }
}

function selectLongestResetWindow(
  windows: readonly ServerProviderUsageWindow[],
  driver: ServerProvider["driver"],
): BillingCycleWindowAnchor | null {
  let best: ServerProviderUsageWindow | null = null;
  let bestKindRank = -1;
  let bestDuration = -1;
  let bestPrimaryRank = -1;
  for (const candidate of windows) {
    if (!candidate.resetsAt) continue;
    const parsedMs = Date.parse(candidate.resetsAt);
    if (!Number.isFinite(parsedMs) || parsedMs <= 0) continue;
    const kindRank = windowKindPriority(candidate.kind);
    const duration =
      candidate.windowDurationMins ??
      (candidate.kind === "monthly"
        ? 30 * 24 * 60
        : candidate.kind === "weekly"
          ? 7 * 24 * 60
          : 300);
    const idLower = candidate.id.toLowerCase();
    const labelLower = candidate.label.trim().toLowerCase();
    const primaryRank =
      driver === "antigravity" &&
      (idLower.startsWith("gemini") || labelLower === "weekly" || labelLower.startsWith("gemini"))
        ? 1
        : 0;
    if (
      kindRank > bestKindRank ||
      (kindRank === bestKindRank && duration > bestDuration) ||
      (kindRank === bestKindRank && duration === bestDuration && primaryRank > bestPrimaryRank)
    ) {
      best = candidate;
      bestKindRank = kindRank;
      bestDuration = duration;
      bestPrimaryRank = primaryRank;
    }
  }
  if (best === null) return null;
  return {
    resetsAt: best.resetsAt,
    windowDurationMins: best.windowDurationMins,
    kind: best.kind,
  };
}

function resolveBillingCycleAnchor(
  presentationsWithProviders: ReadonlyMap<
    EnvironmentId,
    {
      readonly entry: { readonly target: { readonly label: string } };
      readonly serverConfig: { readonly providers: readonly ServerProvider[] } | null;
    }
  >,
  selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null,
  hiddenProviders: ReadonlySet<UsageProviderKind>,
  selectedAccount: SelectedUsageAccount | null,
): BillingCycleWindowAnchor | null {
  if (selectedAccount !== null) {
    if (selectedAccount.instanceId === null) return null;
    for (const [environmentId, presentation] of presentationsWithProviders) {
      if (selectedEnvironmentIds !== null && !selectedEnvironmentIds.has(environmentId)) continue;
      for (const serverProvider of presentation.serverConfig?.providers ?? []) {
        if (!serverProvider.enabled) continue;
        if (serverProvider.instanceId !== selectedAccount.instanceId) continue;
        const mappedProvider = usageProviderForDriver(serverProvider.driver);
        if (mappedProvider !== selectedAccount.provider) continue;
        const anchor = selectLongestResetWindow(
          serverProvider.usageLimits?.windows ?? [],
          serverProvider.driver,
        );
        if (anchor !== null) return anchor;
      }
    }
    return null;
  }

  const filteredPresentations = new Map<
    EnvironmentId,
    {
      readonly entry: { readonly target: { readonly label: string } };
      readonly serverConfig: { readonly providers: readonly ServerProvider[] } | null;
    }
  >();
  for (const [environmentId, presentation] of presentationsWithProviders) {
    if (selectedEnvironmentIds !== null && !selectedEnvironmentIds.has(environmentId)) continue;
    const providers = presentation.serverConfig?.providers;
    filteredPresentations.set(
      environmentId,
      providers === undefined || providers === null
        ? presentation
        : {
            ...presentation,
            serverConfig: {
              providers: providers.filter((serverProvider) => {
                const mapped = usageProviderForDriver(serverProvider.driver);
                return mapped === undefined || !hiddenProviders.has(mapped);
              }),
            },
          },
    );
  }

  const accounts = collectLimitAccounts(filteredPresentations);
  if (accounts.length !== 1) return null;
  const single = accounts[0]!;
  const anchor = selectLongestResetWindow(single.limits.windows, single.driver);
  if (anchor === null || (anchor.kind !== "monthly" && anchor.kind !== "weekly")) {
    return null;
  }
  return anchor;
}

const providerLabel = (provider: UsageProviderKind) => PROVIDER_PRESENTATION[provider].label;

function usageLoading(
  showingKept: boolean,
  selectedEnvironments: Parameters<typeof usageLoadingState>[0],
  refreshingUsage: boolean,
  hiddenProviders: ReadonlySet<UsageProviderKind>,
) {
  if (showingKept) {
    return { partial: true, everyProvider: true, providers: new Set<UsageProviderKind>() };
  }
  const state = usageLoadingState(selectedEnvironments, refreshingUsage);
  const providers = new Set([...state.providers].filter((p) => !hiddenProviders.has(p)));
  return {
    partial: state.everyProvider || providers.size > 0,
    everyProvider: state.everyProvider,
    providers,
  };
}

/** Keep dialog selection outside UsagePage so opening/closing rerenders only its host. */
const selectedUsageModelKeyAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("usage:selected-model-key"),
);

function selectUsageModel(key: string | null): void {
  appAtomRegistry.set(selectedUsageModelKeyAtom, key);
}

function UsageModelDialogHost({
  models,
  onSetPrice,
  ...dialogProps
}: Omit<Parameters<typeof UsageModelDialog>[0], "model" | "onSetPrice" | "onClose"> & {
  readonly models: MergedUsage["models"];
  readonly onSetPrice: (model: string) => void;
}) {
  const selectedKey = useAtomValue(selectedUsageModelKeyAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the shared selected-model atom on unmount
  useEffect(() => () => selectUsageModel(null), []);
  const model =
    selectedKey === null
      ? undefined
      : models.find((candidate) => `${candidate.provider}:${candidate.model}` === selectedKey);
  if (model === undefined) return null;
  return (
    <UsageModelDialog
      {...dialogProps}
      model={model}
      onSetPrice={() => {
        selectUsageModel(null);
        onSetPrice(model.model);
      }}
      onClose={() => selectUsageModel(null)}
    />
  );
}

export function UsagePage() {
  const [preferences, setPreferences] = useState(readUsagePagePreferences);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const hour12 = usePrimarySettings((settings) => resolveHour12(settings.timestampFormat));
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  const shortcutTitle = (
    option: (typeof METRIC_OPTIONS)[number] | (typeof WINDOW_OPTIONS)[number],
  ) => {
    const shortcut = shortcutLabelForCommand(keybindings, option.command, {
      context: { usagePageOpen: true },
    });
    return shortcut ? gt`${{ label: m(option.label) }} (${{ shortcut }})` : m(option.label);
  };
  const [windowSelection, setWindowSelection] = useState<{
    readonly period: UsageWindowPeriod;
    readonly anchorNowMs: number;
  }>(() => ({
    period: preferences.windowPeriod ?? preferences.windowDays,
    anchorNowMs: Date.now(),
  }));
  const metric = preferences.metric;
  const showingLimits = metric === "limits";
  const limitsLayout: UsageLimitsLayout = preferences.limitsLayout ?? "accounts";
  const [selectedAccount, setSelectedAccount] = useState<SelectedUsageAccount | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [limitsNow, setLimitsNow] = useState(() => Date.now());
  const refreshingRef = useRef(false);
  const modalActionsRef = useRef<DialogPrimitive.Root.Actions | null>(null);
  const [priceDialog, setPriceDialog] = useState<{ readonly model?: string } | null>(null);
  const [selectedEnvironmentIds, setSelectedEnvironmentIds] =
    useState<ReadonlySet<EnvironmentId> | null>(null);
  const hiddenProviders = new Set(preferences.hiddenProviders);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const presentationsWithProviders = useAtomValue(
    environmentPresentations.presentationsWithProvidersAtom,
  );
  const windowPeriod = windowSelection.period;
  const windowAnchorMs = windowSelection.anchorNowMs;
  const cycleAnchor =
    windowPeriod === "cycle"
      ? resolveBillingCycleAnchor(
          presentationsWithProviders,
          selectedEnvironmentIds,
          hiddenProviders,
          selectedAccount,
        )
      : null;
  const cycleResetsAt = cycleAnchor?.resetsAt;
  const cycleDurationMins = cycleAnchor?.windowDurationMins;
  const cycleKind = cycleAnchor?.kind;
  const window =
    windowPeriod === "cycle"
      ? makeBillingCycleWindow(
          new Date(windowAnchorMs),
          cycleResetsAt === undefined
            ? null
            : {
                resetsAt: cycleResetsAt,
                windowDurationMins: cycleDurationMins,
                kind: cycleKind,
              },
        )
      : makeWindow(windowPeriod, new Date(windowAnchorMs), windowPeriod === 1 ? "hour" : "day");
  const {
    merged: answeredUsage,
    environments,
    selectedEnvironments,
    shown,
    isPartial,
    refresh,
  } = useUsage(window, selectedEnvironmentIds, hiddenProviders);
  const unfilteredMerged = shown?.merged ?? answeredUsage;
  const activeEnvironments = shown?.environments ?? selectedEnvironments;
  const displayMerged =
    selectedAccount === null
      ? unfilteredMerged
      : mergeAnsweredUsage(
          withoutUsageProviders(activeEnvironments, hiddenProviders),
          (bucket) =>
            bucket.provider === selectedAccount.provider &&
            (bucket.instanceId ?? null) === selectedAccount.instanceId,
          (source) =>
            source.fingerprint.provider === selectedAccount.provider &&
            (source.instanceId ?? null) === selectedAccount.instanceId,
        );
  const shownWindow = shown?.window ?? window;
  const shownHourly = shownWindow.resolution === "hour";
  const refreshingUsage = isRefreshing && !showingLimits;
  const showingKept =
    shown !== null &&
    (shown.window.sinceDay !== window.sinceDay ||
      shown.window.untilDay !== window.untilDay ||
      shown.window.resolution !== window.resolution ||
      shown.window.sinceTime !== window.sinceTime ||
      shown.window.untilTime !== window.untilTime);
  const accountRowsByProvider = collectProviderAccountRows(
    presentationsWithProviders,
    selectedEnvironmentIds,
    unfilteredMerged,
    gt`Unbound / external`,
  );
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });

  const accessPrompts: UsageAccessPrompt[] = selectedEnvironments.flatMap((environment) =>
    environment.accessRequests.map((request) => ({
      environmentId: environment.environmentId,
      environmentLabel: environment.label,
      instanceId: request.instanceId,
      driver: request.driver,
    })),
  );

  const canReadDiagnostics = selectedEnvironments.some(
    (environment) => environment.canReadDiagnostics,
  );

  const updatePreferences = (patch: Partial<UsagePagePreferences>) => {
    const nextPreferences = { ...preferences, ...patch };
    setPreferences(nextPreferences);
    saveUsagePagePreferences(nextPreferences);
  };
  const selectPeriod = (nextPeriod: UsageWindowPeriod) => {
    updatePreferences(
      nextPeriod === "cycle"
        ? { windowPeriod: "cycle" }
        : { windowDays: nextPeriod, windowPeriod: nextPeriod },
    );
    setWindowSelection({
      period: nextPeriod,
      anchorNowMs: Date.now(),
    });
  };
  const selectMetric = (nextMetric: UsageMetric) => {
    if (nextMetric === "limits") {
      setLimitsNow(Date.now());
      setSelectedAccount(null);
    }
    updatePreferences({ metric: nextMetric });
  };
  const drillIntoLimitAccount = (account: LimitAccount) => {
    const provider = usageProviderForDriver(account.driver);
    if (!provider || !account.instanceId) return;
    setSelectedAccount({
      provider,
      instanceId: account.instanceId,
      displayName: account.displayName ?? PROVIDER_PRESENTATION[provider].label,
      email: account.email,
      accentColor:
        normalizeProviderAccentColor(account.accentColor) ?? PROVIDER_PRESENTATION[provider].color,
      cameFromLimits: true,
    });
    updatePreferences({ metric: "cost" });
  };
  const refreshLimits = (automatic = false) =>
    // Settled so the timestamp still advances when a refresh throws.
    settlePromise(() =>
      Promise.all(
        Array.from(presentations, ([environmentId, presentation]) => {
          if (selectedEnvironmentIds !== null && !selectedEnvironmentIds.has(environmentId)) return;
          if (presentation.connection.phase === "connected" && presentation.serverConfig !== null) {
            return refreshUsageLimits(
              environmentId,
              () =>
                refreshProviders({
                  environmentId,
                  input: { limitsOnly: true, fresh: !automatic },
                }),
              automatic,
            );
          }
        }),
      ),
    ).then((result) => {
      setLimitsNow(Date.now());
      if (!AsyncResult.isSuccess(result)) throw Cause.squash(result.cause);
    });
  const onUsageKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      isCommandPaletteOpen() ||
      isModelPickerOpen()
    )
      return;

    const command = resolveUsageShortcut(event, keybindings);
    if (command === "usage.open") {
      event.preventDefault();
      event.stopPropagation();
      modalActionsRef.current?.close();
      return;
    }
    const metricOption = METRIC_OPTIONS.find((option) => option.command === command);
    const periodOption = WINDOW_OPTIONS.find((option) => option.command === command);
    if (!metricOption && !periodOption) return;

    event.preventDefault();
    event.stopPropagation();
    if (metricOption) selectMetric(metricOption.value);
    if (periodOption && !showingLimits) selectPeriod(periodOption.period);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window capture keydown listener for usage metric, period, and close shortcuts
  useEffect(() => {
    globalThis.window.addEventListener("keydown", onUsageKeyDown, true);
    return () => globalThis.window.removeEventListener("keydown", onUsageKeyDown, true);
  }, []);

  const refreshWindow = () => {
    if (refreshingRef.current) return;

    if (showingLimits) {
      refreshingRef.current = true;
      setIsRefreshing(true);
      void refreshLimits().finally(() => {
        refreshingRef.current = false;
        setIsRefreshing(false);
      });
      return;
    }
    const nextNowMs = Date.now();
    const nextCycleAnchor =
      windowPeriod === "cycle"
        ? resolveBillingCycleAnchor(
            presentationsWithProviders,
            selectedEnvironmentIds,
            hiddenProviders,
            selectedAccount,
          )
        : null;
    const nextWindow =
      windowPeriod === "cycle"
        ? makeBillingCycleWindow(new Date(nextNowMs), nextCycleAnchor)
        : makeWindow(windowPeriod, new Date(nextNowMs), windowPeriod === 1 ? "hour" : "day");
    if (
      nextWindow.sinceDay !== window.sinceDay ||
      nextWindow.untilDay !== window.untilDay ||
      nextWindow.sinceTime !== window.sinceTime ||
      nextWindow.untilTime !== window.untilTime
    ) {
      setWindowSelection({ period: windowPeriod, anchorNowMs: nextNowMs });
    }
    refreshingRef.current = true;
    setIsRefreshing(true);
    void refresh(nextWindow).finally(() => {
      refreshingRef.current = false;
      setIsRefreshing(false);
    });
  };
  const connectedLimitsEnvironments = environmentIdsKey(
    [...presentations]
      .filter(
        ([environmentId, presentation]) =>
          presentation.connection.phase === "connected" &&
          presentation.serverConfig !== null &&
          (selectedEnvironmentIds === null || selectedEnvironmentIds.has(environmentId)),
      )
      .map(([environmentId]) => environmentId),
  );
  const autoRefreshLimits = useEffectEvent(() => {
    void refreshLimits(true);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes provider limits from the server when the connected environment set changes
  useEffect(() => {
    if (showingLimits && connectedLimitsEnvironments) autoRefreshLimits();
  }, [showingLimits, connectedLimitsEnvironments]);

  const days = enumerateDays(shownWindow.sinceDay, shownWindow.untilDay);
  const hours =
    !shownHourly || shownWindow.sinceTime === undefined || shownWindow.untilTime === undefined
      ? []
      : enumerateHourStarts(shownWindow.sinceTime, shownWindow.untilTime);
  const showChatGptSharing =
    !hiddenProviders.has("codex") &&
    (selectedAccount === null || selectedAccount.provider === "codex") &&
    [...presentationsWithProviders].some(
      ([id, presentation]) =>
        (selectedEnvironmentIds === null || selectedEnvironmentIds.has(id)) &&
        (presentation.serverConfig?.providers ?? []).some(usesChatGptSharing),
    );

  const windowLabel =
    shownWindow.sinceTime !== undefined && shownWindow.untilTime !== undefined
      ? gt`${{ start: formatDateTimeShort(shownWindow.sinceTime, shownWindow.timeZone, hour12, locale) }} to ${{ end: formatDateTimeShort(shownWindow.untilTime, shownWindow.timeZone, hour12, locale) }}`
      : gt`${{ start: formatDayShort(shownWindow.sinceDay, locale) }} to ${{ end: formatDayShort(shownWindow.untilDay, locale) }}`;
  const windowOptionLabel = WINDOW_OPTIONS.find((option) => option.period === windowPeriod)?.label;
  const metricOptionLabel = METRIC_OPTIONS.find((option) => option.value === metric)?.label;
  const topbarContent = (
    <div className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 py-2 @4xl/usage-header:flex">
      {!showingLimits && selectedAccount !== null ? (
        <WorkspaceBreadcrumb ariaLabel={gt`Usage breadcrumb`} className="min-w-0">
          <WorkspaceBreadcrumbItem>
            <InlineButton
              tone="muted"
              onClick={() => {
                const backToLimits = selectedAccount.cameFromLimits === true;
                setSelectedAccount(null);
                if (backToLimits) selectMetric("limits");
              }}
            >
              {selectedAccount.cameFromLimits ? (
                <>
                  {"← "}
                  <T>Limits</T>
                </>
              ) : (
                <T>Usage</T>
              )}
            </InlineButton>
          </WorkspaceBreadcrumbItem>
          <WorkspaceBreadcrumbSeparator />
          <WorkspaceBreadcrumbItem className="min-w-0 shrink">
            <span className="truncate text-muted-foreground">
              {PROVIDER_PRESENTATION[selectedAccount.provider].label}
            </span>
          </WorkspaceBreadcrumbItem>
          <WorkspaceBreadcrumbSeparator />
          <WorkspaceBreadcrumbItem current className="min-w-0">
            <span className="inline-flex min-w-0 items-center gap-2">
              <span className="truncate font-medium text-foreground">
                {selectedAccount.displayName}
              </span>
              <Button size="xs" variant="secondary" onClick={() => setSelectedAccount(null)}>
                <T>All accounts</T>
              </Button>
            </span>
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
      ) : (
        <WorkspaceBreadcrumb ariaLabel={gt`Usage breadcrumb`} className="min-w-0">
          <WorkspaceBreadcrumbItem>
            <h1>
              <T>Usage</T>
            </h1>
          </WorkspaceBreadcrumbItem>
          <WorkspaceBreadcrumbSeparator />
          <WorkspaceBreadcrumbItem className="min-w-10 shrink">
            <UsageEnvironmentFilter
              environments={environments}
              selectedEnvironments={selectedEnvironments}
              selectedEnvironmentIds={selectedEnvironmentIds}
              onSelectionChange={setSelectedEnvironmentIds}
              showUsageStatus={!showingLimits}
              refreshing={refreshingUsage}
              isPartial={isPartial}
              duplicateSources={unfilteredMerged.duplicateSources}
              contractMismatches={unfilteredMerged.contractMismatches}
              onOpenModelPrices={() => setPriceDialog({})}
            />
          </WorkspaceBreadcrumbItem>
          <WorkspaceBreadcrumbSeparator />
          <WorkspaceBreadcrumbItem current className="min-w-10">
            <UsageProviderFilter
              hiddenProviders={hiddenProviders}
              onChange={(next) => updatePreferences({ hiddenProviders: next })}
            />
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
      )}
      {!showingLimits ? (
        <span className="hidden min-w-0 truncate text-xs text-muted-foreground @7xl/usage-header:block">
          {windowLabel}
        </span>
      ) : null}
      <div className="ms-auto hidden shrink-0 items-center justify-end gap-2 @4xl/usage-header:flex">
        {/* Limits are always current, so they have no period. The period sits before the metric
            tabs so dropping it never moves them. */}
        {showingLimits ? null : (
          <ToggleGroup
            aria-label={gt`Usage period`}
            variant="segmented"
            value={[String(windowPeriod)]}
            onValueChange={(next) => {
              const parsed = parseUsageWindowPeriod(next[0]);
              if (parsed !== null) selectPeriod(parsed);
            }}
          >
            {WINDOW_OPTIONS.map((option) => (
              <Toggle
                key={String(option.period)}
                value={String(option.period)}
                title={shortcutTitle(option)}
              >
                {m(option.label)}
              </Toggle>
            ))}
          </ToggleGroup>
        )}
        <ToggleGroup
          aria-label={gt`Usage metric`}
          variant="segmented"
          value={[metric]}
          onValueChange={(next) => {
            const value = next[0];
            if (isUsageMetric(value)) selectMetric(value);
          }}
        >
          {METRIC_OPTIONS.map((option) => (
            <Toggle key={option.value} value={option.value} title={shortcutTitle(option)}>
              {m(option.label)}
            </Toggle>
          ))}
        </ToggleGroup>
        <Button
          onClick={refreshWindow}
          aria-label={showingLimits ? gt`Refresh limits` : gt`Refresh usage`}
          aria-busy={isRefreshing}
          disabled={isRefreshing || (!showingLimits && !canReadDiagnostics)}
          size="icon-sm"
          variant="ghost"
        >
          <RefreshIcon size="sm" refreshing={isRefreshing} />
        </Button>
      </div>
      <div className="ms-auto flex shrink-0 items-center justify-end gap-1 @4xl/usage-header:hidden">
        {showingLimits ? null : (
          <Select
            value={String(windowPeriod)}
            onValueChange={(value) => {
              const parsed = parseUsageWindowPeriod(value);
              if (parsed !== null) selectPeriod(parsed);
            }}
          >
            <SelectTrigger
              aria-label={gt`Usage period`}
              size="compact"
              variant="ghost"
              className="w-auto min-w-0"
            >
              <SelectValue>{windowOptionLabel && m(windowOptionLabel)}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {WINDOW_OPTIONS.map((option) => (
                <SelectItem
                  key={String(option.period)}
                  value={String(option.period)}
                  title={shortcutTitle(option)}
                >
                  {m(option.label)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        )}
        <Select
          value={metric}
          onValueChange={(value) => {
            if (isUsageMetric(value)) selectMetric(value);
          }}
        >
          <SelectTrigger
            aria-label={gt`Usage metric`}
            size="compact"
            variant="ghost"
            className="w-auto min-w-0"
          >
            <SelectValue>{metricOptionLabel && m(metricOptionLabel)}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {METRIC_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value} title={shortcutTitle(option)}>
                {m(option.label)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Button
          onClick={refreshWindow}
          aria-label={showingLimits ? gt`Refresh limits` : gt`Refresh usage`}
          aria-busy={isRefreshing}
          disabled={isRefreshing || (!showingLimits && !canReadDiagnostics)}
          size="icon-sm"
          variant="ghost"
        >
          <RefreshIcon size="sm" refreshing={isRefreshing} />
        </Button>
      </div>
    </div>
  );

  return (
    <AppRouteModal label={gt`Usage`} actionsRef={modalActionsRef}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="@container/usage-header flex min-h-12 shrink-0 items-center gap-1 border-b ps-5 pe-2">
          {topbarContent}
          <AppRouteModalClose />
        </header>

        <ScrollArea className="min-h-0 flex-1" observeContent>
          <WorkspacePageContainer width="wide">
            {accessPrompts.length > 0 ? (
              <UsageAccessQuestion prompts={accessPrompts} />
            ) : selectedEnvironments.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {environments.length === 0
                  ? showingLimits
                    ? gt`Connect an environment to see limits.`
                    : gt`Connect an environment to see usage.`
                  : showingLimits
                    ? gt`Select an environment to see limits.`
                    : gt`Select an environment to see usage.`}
              </p>
            ) : showingLimits ? (
              <UsageLimitsSection
                selectedEnvironmentIds={selectedEnvironmentIds}
                hiddenProviders={hiddenProviders}
                now={limitsNow}
                layout={limitsLayout}
                onLayoutChange={(next) => updatePreferences({ limitsLayout: next })}
                onSelectAccount={drillIntoLimitAccount}
              />
            ) : shown === null ? (
              <UsageSkeleton />
            ) : !canReadDiagnostics ? (
              <div className="space-y-2 py-12 text-center text-sm text-muted-foreground">
                {selectedEnvironments.map((environment) => (
                  <p key={environment.environmentId}>
                    {selectedEnvironments.length > 1
                      ? gt`${{ environment: environment.label }}: ${{ error: environment.error }}`
                      : environment.error}
                  </p>
                ))}
              </div>
            ) : (
              <UsageOverview
                merged={displayMerged}
                unfilteredMerged={unfilteredMerged}
                accountRowsByProvider={accountRowsByProvider}
                selectedAccount={selectedAccount}
                onSelectAccount={setSelectedAccount}
                shownWindow={shownWindow}
                hour12={hour12}
                days={days}
                hours={hours}
                showingKept={showingKept}
                metric={metric === "tokens" ? "tokens" : "cost"}
                selectedEnvironments={selectedEnvironments}
                hiddenProviders={hiddenProviders}
                refreshingUsage={refreshingUsage}
                showChatGptSharing={showChatGptSharing}
                onSelectModel={selectUsageModel}
              />
            )}
          </WorkspacePageContainer>
        </ScrollArea>
      </div>
      {showingLimits ? null : (
        <UsageModelDialogHost
          models={displayMerged.models}
          environments={
            selectedAccount === null
              ? activeEnvironments
              : filterEnvironmentsForAccount(activeEnvironments, selectedAccount)
          }
          metric={metric === "tokens" ? "tokens" : "cost"}
          chartWindow={{
            days,
            hours,
            resolution: shownHourly ? "hour" : "day",
            timeZone: shownWindow.timeZone,
            referenceTime: shownWindow.untilTime,
            hour12,
          }}
          onSetPrice={(model) => setPriceDialog({ model })}
        />
      )}
      {priceDialog ? (
        <UsagePriceOverrides
          usage={environments}
          initialSelectedEnvironmentIds={selectedEnvironmentIds}
          initialModel={priceDialog.model}
          onOpenChange={(open) => {
            if (!open) setPriceDialog(null);
          }}
        />
      ) : null}
    </AppRouteModal>
  );
}

function UsageOverview({
  merged,
  unfilteredMerged,
  accountRowsByProvider,
  selectedAccount,
  onSelectAccount,
  shownWindow,
  hour12,
  days,
  hours,
  showingKept,
  metric,
  selectedEnvironments,
  hiddenProviders,
  refreshingUsage,
  showChatGptSharing,
  onSelectModel,
}: {
  readonly merged: MergedUsage;
  readonly unfilteredMerged: MergedUsage;
  readonly accountRowsByProvider: ReadonlyMap<UsageProviderKind, readonly ProviderAccountRow[]>;
  readonly selectedAccount: SelectedUsageAccount | null;
  readonly onSelectAccount: (account: SelectedUsageAccount | null) => void;
  readonly shownWindow: UsageSummaryInput;
  readonly hour12: boolean;
  readonly days: readonly string[];
  readonly hours: readonly string[];
  readonly showingKept: boolean;
  readonly metric: "tokens" | "cost";
  readonly selectedEnvironments: readonly EnvironmentUsageStatus[];
  readonly hiddenProviders: ReadonlySet<UsageProviderKind>;
  readonly refreshingUsage: boolean;
  readonly showChatGptSharing: boolean;
  readonly onSelectModel: (key: string) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  const [breakdown, setBreakdown] = useState<"model" | "time">("model");
  const shownHourly = shownWindow.resolution === "hour";
  const loading = usageLoading(showingKept, selectedEnvironments, refreshingUsage, hiddenProviders);
  // Copy the primitive; JSX reads of loading.partial would merge all derivations into one compiler cache
  // scope.
  const loadingPartial = loading.partial === true;
  const unpricedShare = formatPercent(merged.costQuality.unpricedShare, undefined, locale);
  const loadingProviders = new Set(
    PROVIDER_ORDER.filter((provider) => loading.everyProvider || loading.providers.has(provider)),
  );
  const allProvidersWithData = new Set(providersWithUsage(unfilteredMerged.providers));
  for (const [provider, rows] of accountRowsByProvider) {
    if (!hiddenProviders.has(provider) && rows.length > 0) allProvidersWithData.add(provider);
  }
  const activeProviders = [...PROVIDER_ORDER].filter(
    (provider) =>
      !hiddenProviders.has(provider) &&
      (allProvidersWithData.has(provider) || loading.providers.has(provider)),
  );
  const chartProviders = selectedAccount !== null ? [selectedAccount.provider] : activeProviders;
  const chartLoadingProviders = new Set(
    chartProviders.filter((provider) => loadingProviders.has(provider)),
  );
  const sourceMessages = usageSourceMessages(
    selectedEnvironments.flatMap(
      (environment) =>
        environment.summary?.sources.filter(
          (source) =>
            !hiddenProviders.has(source.fingerprint.provider) &&
            (selectedAccount === null ||
              (source.fingerprint.provider === selectedAccount.provider &&
                (source.instanceId ?? null) === selectedAccount.instanceId)),
        ) ?? [],
    ),
    m,
  );
  const breakdownPeriods: readonly (DailyTotals | HourlyTotals)[] = (
    shownHourly ? merged.hourly : merged.daily
  ).toReversed();
  const breakdownModels =
    breakdown === "model" && metric === "tokens"
      ? sortModelsByTokens(merged.models)
      : merged.models;
  const breakdownPeak = breakdownModels.reduce(
    (peak, model) => Math.max(peak, metric === "tokens" ? model.totalTokens : model.costUsd),
    0,
  );
  const rankedProviders = rankProvidersByMetric(
    activeProviders,
    unfilteredMerged.providers,
    metric,
  );
  const leftListProviders =
    selectedAccount !== null && selectedAccount.cameFromLimits
      ? rankedProviders.filter((provider) => provider === selectedAccount.provider)
      : rankedProviders;
  const chartAccentOverride = selectedAccount !== null ? selectedAccount.accentColor : undefined;

  return (
    <div aria-busy={loadingPartial} className="flex flex-col gap-6">
      {sourceMessages.map((message) => (
        <p key={message} className="mb-4 text-sm text-muted-foreground">
          {message}
        </p>
      ))}
      <section className="grid gap-6 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-5">
          <div className="flex flex-col gap-1">
            <p
              className={cn(
                "text-4xl font-semibold text-foreground tabular-nums",
                figureClass(loadingPartial),
              )}
            >
              {metric === "cost"
                ? formatUsd(merged.costUsd, locale)
                : formatTokens(merged.totalTokens, locale)}
            </p>
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <span>
                <span className={figureClass(loadingPartial)}>
                  {gt`${plural(
                    { count: merged.sessions },
                    {
                      one: part`${{ formatted: formatCount(merged.sessions, locale) }} session`,
                      other: part`${{ formatted: formatCount(merged.sessions, locale) }} sessions`,
                    },
                  )}`}
                </span>
                {metric === "cost" && ` · ${gt`API estimate`}`}
              </span>
              {selectedAccount?.email ? (
                <>
                  <span aria-hidden>·</span>
                  <RedactedSensitiveText
                    value={selectedAccount.email}
                    ariaLabel={gt`Toggle account email visibility`}
                    revealTooltip={gt`Click to reveal email`}
                    hideTooltip={gt`Click to hide email`}
                    className="w-fit"
                  />
                </>
              ) : null}
              {metric === "cost" && merged.costQuality.unpricedShare > 0 && (
                <Popover>
                  <PopoverTrigger
                    openOnHover
                    render={<InlineButton tone="muted" />}
                    aria-label={gt`Unpriced usage details`}
                  >
                    <InfoIcon className="size-3" aria-hidden />
                  </PopoverTrigger>
                  <PopoverPopup side="top" tooltipStyle>
                    <T>
                      API estimate excludes <Var>{unpricedShare}</Var> unpriced records.
                    </T>
                  </PopoverPopup>
                </Popover>
              )}
            </div>
          </div>

          {showChatGptSharing ? (
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                <T>ChatGPT shared usage</T>
              </span>
              <ChatGptUsageButton size="xs" />
            </div>
          ) : null}

          <div className="flex flex-col gap-3">
            {leftListProviders.map((provider) => {
              const totals = unfilteredMerged.providers.find(
                (entry) => entry.provider === provider,
              );
              const accountRows = accountRowsByProvider.get(provider) ?? [];
              const showAccountRowsOnly =
                (selectedAccount !== null &&
                  selectedAccount.provider === provider &&
                  accountRows.length > 0) ||
                (leftListProviders.length === 1 && accountRows.length > 1);

              if (showAccountRowsOnly) {
                return (
                  <div key={provider} className="flex flex-col gap-1">
                    {accountRows.map((row) => (
                      <AccountInstanceRowButton
                        key={`${provider}:${row.instanceId ?? "__unbound__"}`}
                        row={row}
                        metric={metric}
                        active={
                          selectedAccount !== null &&
                          selectedAccount.provider === provider &&
                          selectedAccount.instanceId === row.instanceId
                        }
                        cameFromLimits={selectedAccount?.cameFromLimits}
                        loading={loadingProviders.has(provider)}
                        onSelectAccount={onSelectAccount}
                      />
                    ))}
                  </div>
                );
              }

              const share =
                metric === "cost" ? (totals?.costShare ?? 0) : (totals?.tokenShare ?? 0);
              const providerSessions = totals?.sessions ?? 0;
              const formatted = formatCount(providerSessions, locale);
              const sessionLabel = gt`${plural(
                { count: providerSessions },
                { one: part`${{ formatted }} session`, other: part`${{ formatted }} sessions` },
              )}`;
              const providerLoading = loadingProviders.has(provider);
              const awaitingData = providerLoading && !allProvidersWithData.has(provider);
              return (
                <div key={provider} className="flex flex-col gap-1.5">
                  <div className="flex flex-col gap-1">
                    <dl className="flex items-baseline justify-between gap-4">
                      <dt className="flex min-w-0 items-center gap-2 text-sm text-foreground">
                        <span
                          aria-hidden
                          className="size-2 shrink-0 rounded-full"
                          style={{
                            backgroundColor: PROVIDER_PRESENTATION[provider].color,
                          }}
                        />
                        <ProviderMark provider={provider} className="size-4" />
                        <span className="flex min-w-0 items-baseline gap-1.5">
                          <span className="truncate">{PROVIDER_PRESENTATION[provider].label}</span>
                          <span
                            className={cn(
                              "shrink-0 whitespace-nowrap text-2xs text-muted-foreground tabular-nums",
                              figureClass(providerLoading),
                              awaitingData && "invisible",
                            )}
                          >
                            {sessionLabel}
                          </span>
                        </span>
                      </dt>
                      <dd
                        className={cn(
                          "shrink-0 text-sm font-medium text-foreground tabular-nums",
                          figureClass(providerLoading),
                        )}
                      >
                        {awaitingData
                          ? "-"
                          : metric === "cost"
                            ? formatUsd(totals?.costUsd ?? 0, locale)
                            : formatTokens(totals?.totalTokens ?? 0, locale)}
                      </dd>
                    </dl>
                    <p
                      className={cn(
                        "text-xs text-muted-foreground",
                        figureClass(providerLoading),
                        awaitingData && "invisible",
                      )}
                    >
                      {metric === "cost"
                        ? gt`${{ share: formatPercent(share, undefined, locale) }} of cost · ${{ tokens: formatTokens(totals?.totalTokens ?? 0, locale) }} ${plural(
                            { n: Math.round(totals?.totalTokens ?? 0) },
                            {
                              one: "token",
                              other: "tokens",
                            },
                          )}`
                        : gt`${{ share: formatPercent(share, undefined, locale) }} of tokens · ${{ cost: formatUsd(totals?.costUsd ?? 0, locale) }}`}
                    </p>
                  </div>
                  {accountRows.length > 1 ? (
                    <div className="flex flex-col gap-0.5 ps-3">
                      {accountRows.map((row) => (
                        <AccountInstanceRowButton
                          key={`${provider}:${row.instanceId ?? "__unbound__"}`}
                          row={row}
                          metric={metric}
                          active={
                            selectedAccount !== null &&
                            selectedAccount.provider === provider &&
                            selectedAccount.instanceId === row.instanceId
                          }
                          cameFromLimits={selectedAccount?.cameFromLimits}
                          loading={providerLoading}
                          onSelectAccount={onSelectAccount}
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-3">
          <h2 className="text-sm font-medium text-foreground">
            {shownHourly
              ? metric === "tokens"
                ? gt`Hourly processed tokens`
                : gt`Hourly cost`
              : metric === "tokens"
                ? gt`Daily processed tokens`
                : gt`Daily cost`}
          </h2>
          <UsageProviderChart
            providers={chartProviders}
            loadingProviders={chartLoadingProviders}
            days={days}
            daily={merged.daily}
            hours={hours}
            hourly={merged.hourly}
            metric={metric}
            referenceTime={shownWindow.untilTime}
            resolution={shownHourly ? "hour" : "day"}
            timeZone={shownWindow.timeZone}
            hour12={hour12}
            accentColorOverride={chartAccentOverride}
          />
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-medium text-foreground">
          <T>Totals</T>
        </h2>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 py-1 md:grid-cols-5">
          <Metric
            loading={loadingPartial}
            label={gt`Processed tokens`}
            value={formatTokens(merged.totalTokens, locale)}
          />
          <Metric
            loading={loadingPartial}
            label={gt`Cached input`}
            value={formatTokens(merged.cachedInputTokens, locale)}
          />
          <Metric
            loading={loadingPartial}
            label={gt`Uncached input`}
            value={formatTokens(merged.uncachedInputTokens, locale)}
          />
          <Metric
            loading={loadingPartial}
            label={gt({ context: "output tokens" })`Output`}
            value={formatTokens(merged.outputTokens, locale)}
          />
          <Metric
            loading={loadingPartial}
            label={gt`Cache savings`}
            value={formatUsd(merged.costQuality.cacheSavingsUsd, locale)}
          />
        </dl>
      </section>

      {merged.totalTokens > 0 ? (
        <section
          className={cn("grid gap-x-12 gap-y-8 lg:grid-cols-2", figureClass(loadingPartial))}
        >
          {metric === "tokens" ? (
            <UsageShareBar
              label={gt`Tokens by type`}
              segments={tokenTypeSegments(merged)}
              format={(value) => formatTokens(value, locale)}
            />
          ) : (
            <>
              <UsageShareBar
                label={gt`Cost by type`}
                segments={costTypeSegments(merged.categoryCost)}
                format={(value: number) => formatUsd(value, locale)}
              />
              {merged.speedCost.fast + merged.speedCost.ultrafast > 0 ? (
                <UsageShareBar
                  label={gt`Cost by speed`}
                  segments={speedCostSegments(merged.speedCost)}
                  format={(value: number) => formatUsd(value, locale)}
                  aside={<SpeedPremium premiumUsd={merged.speedCost.premium} />}
                />
              ) : null}
            </>
          )}
        </section>
      ) : null}

      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-medium text-foreground">
            <T>Breakdown</T>
          </h2>
          <ToggleGroup
            aria-label={gt`Usage breakdown`}
            variant="segmented"
            value={[breakdown]}
            onValueChange={(next) => {
              const value = next[0];
              if (value === "model" || value === "time") setBreakdown(value);
            }}
          >
            {(
              [
                { value: "model", label: gt`Model` },
                { value: "time", label: shownHourly ? gt`Hour` : gt`Day` },
              ] as const
            ).map((option) => (
              <Toggle key={option.value} value={option.value}>
                {option.label}
              </Toggle>
            ))}
          </ToggleGroup>
        </div>

        {breakdown === "model" ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-right text-xs text-muted-foreground">
                <th className="py-2 pr-3 pl-2 text-left font-normal">#</th>
                <th className="w-full py-2 text-left font-normal">
                  <T>Model</T>
                </th>
                <th className="py-2 pl-6 font-normal">
                  <T>Cost</T>
                </th>
                <th className="hidden py-2 pl-6 font-normal sm:table-cell">
                  <T context="column heading, percentage share">Share</T>
                </th>
                <th className="py-2 pr-2 pl-6 font-normal">
                  <T>Tokens</T>
                </th>
              </tr>
            </thead>
            <tbody>
              {breakdownModels.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-muted-foreground">
                    <T>No activity in this window.</T>
                  </td>
                </tr>
              ) : (
                breakdownModels.map((model, index) => {
                  const key = `${model.provider}:${model.model}`;
                  const value = metric === "tokens" ? model.totalTokens : model.costUsd;
                  const hasBar = value > 0 && breakdownPeak > 0;
                  const share = modelShare(model, metric === "tokens" ? "tokens" : "cost");
                  const rowFigures = figureClass(loadingProviders.has(model.provider));
                  const barColor =
                    chartAccentOverride ?? PROVIDER_PRESENTATION[model.provider].color;
                  return (
                    <tr
                      key={key}
                      className="relative border-b border-border/50 text-right whitespace-nowrap text-muted-foreground tabular-nums transition-colors hover:bg-muted/50 has-focus-visible:bg-muted/50"
                    >
                      <td className="py-2.5 pr-3 pl-2 text-left text-xs">{index + 1}</td>
                      <td className="py-2.5 text-left whitespace-normal">
                        <button
                          type="button"
                          onClick={() => onSelectModel(key)}
                          className={cn(
                            "flex items-center gap-2 text-left text-foreground outline-none after:absolute after:inset-0",
                            !hasBar && "py-1",
                          )}
                        >
                          <ProviderMark provider={model.provider} className="size-3.5" />
                          {model.model}
                        </button>
                        {hasBar ? (
                          <div aria-hidden className={cn("mt-1.5 h-0.5 max-w-48", rowFigures)}>
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `max(0.5rem, ${(value / breakdownPeak) * 100}%)`,
                                backgroundColor: barColor,
                              }}
                            />
                          </div>
                        ) : null}
                      </td>
                      <td className={cn("py-2.5 pl-6 text-foreground", rowFigures)}>
                        {isModelCostUnknown(model) ? (
                          <span className="text-muted-foreground">
                            <T>Unpriced</T>
                          </span>
                        ) : (
                          formatUsd(model.costUsd, locale)
                        )}
                      </td>
                      <td className={cn("hidden py-2.5 pl-6 sm:table-cell", rowFigures)}>
                        {share === null ? "" : formatPercent(share, undefined, locale)}
                      </td>
                      <td className={cn("py-2.5 pr-2 pl-6", rowFigures)}>
                        {formatTokens(model.totalTokens, locale)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        ) : (
          <div
            className="overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            role="region"
            aria-label={gt`Usage breakdown by time`}
            tabIndex={0}
          >
            <table className="w-full text-sm whitespace-nowrap">
              <colgroup>
                <col className="w-2/5" />
              </colgroup>
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th className="py-2 pl-2 font-normal">{shownHourly ? gt`Hour` : gt`Day`}</th>
                  {chartProviders.map((provider) => (
                    <th key={provider} className="py-2 pl-4 text-right font-normal">
                      {selectedAccount?.displayName ?? PROVIDER_PRESENTATION[provider].label}
                    </th>
                  ))}
                  <th className="py-2 pl-4 text-right font-normal">
                    <T>Total</T>
                  </th>
                  <th className="py-2 pr-2 pl-4 text-right font-normal">
                    <T>Tokens</T>
                  </th>
                </tr>
              </thead>
              <tbody>
                {breakdownPeriods.length === 0 ? (
                  <tr>
                    <td
                      colSpan={chartProviders.length + 3}
                      className="py-6 text-center text-muted-foreground"
                    >
                      <T>No activity in this window.</T>
                    </td>
                  </tr>
                ) : (
                  breakdownPeriods.map((period) => (
                    <tr
                      key={"hourStart" in period ? period.hourStart : period.day}
                      className="border-b border-border/50 transition-colors hover:bg-muted/50"
                    >
                      <td className="py-2 pl-2 text-foreground">
                        {"hourStart" in period
                          ? breakdownHourLabel(
                              period.hourStart,
                              hours,
                              shownWindow.timeZone,
                              hour12,
                              locale,
                            )
                          : formatDayShort(period.day, locale)}
                      </td>
                      {chartProviders.map((provider) => (
                        <td
                          key={provider}
                          className={cn(
                            "py-2 pl-4 text-right text-muted-foreground tabular-nums",
                            figureClass(loadingProviders.has(provider)),
                          )}
                        >
                          {formatUsd(period.byProvider.get(provider)?.costUsd ?? 0, locale)}
                        </td>
                      ))}
                      <td
                        className={cn(
                          "py-2 pl-4 text-right text-foreground tabular-nums",
                          figureClass(loadingPartial),
                        )}
                      >
                        {formatUsd(period.costUsd, locale)}
                      </td>
                      <td
                        className={cn(
                          "py-2 pr-2 pl-4 text-right text-muted-foreground tabular-nums",
                          figureClass(loadingPartial),
                        )}
                      >
                        {formatTokens(period.totalTokens, locale)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function AccountInstanceRowButton({
  row,
  metric,
  active,
  cameFromLimits,
  loading,
  onSelectAccount,
}: {
  readonly row: ProviderAccountRow;
  readonly metric: "tokens" | "cost";
  readonly active: boolean;
  readonly cameFromLimits: boolean | undefined;
  readonly loading: boolean;
  readonly onSelectAccount: (account: SelectedUsageAccount | null) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const formattedSessions = formatCount(row.sessions, locale);
  const sessionLabel = gt`${plural(
    { count: row.sessions },
    {
      one: part`${{ formatted: formattedSessions }} session`,
      other: part`${{ formatted: formattedSessions }} sessions`,
    },
  )}`;
  const share = metric === "cost" ? row.costShare : row.tokenShare;

  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={() =>
        onSelectAccount(
          active
            ? null
            : {
                provider: row.provider,
                instanceId: row.instanceId,
                displayName: row.displayName,
                email: row.email,
                accentColor: row.accentColor,
                cameFromLimits,
              },
        )
      }
      className={cn(
        "-mx-2.5 flex flex-col gap-0.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring outline-none",
        active && "bg-muted/80",
      )}
    >
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="flex min-w-0 items-center gap-2 text-foreground">
          <span
            aria-hidden
            className="size-2 shrink-0 rounded-full"
            style={{ backgroundColor: row.accentColor }}
          />
          <ProviderMark provider={row.provider} className="size-4" />
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="truncate font-medium">{row.displayName}</span>
            <span
              className={cn(
                "shrink-0 whitespace-nowrap text-2xs text-muted-foreground tabular-nums",
                figureClass(loading),
              )}
            >
              {sessionLabel}
            </span>
          </span>
        </span>
        <span
          className={cn("shrink-0 font-medium text-foreground tabular-nums", figureClass(loading))}
        >
          {metric === "cost"
            ? formatUsd(row.costUsd, locale)
            : formatTokens(row.totalTokens, locale)}
        </span>
      </div>
      <p className={cn("text-xs text-muted-foreground tabular-nums", figureClass(loading))}>
        {metric === "cost"
          ? gt`${{ share: formatPercent(share, undefined, locale) }} of cost · ${{ tokens: formatTokens(row.totalTokens, locale) }} ${plural(
              { n: Math.round(row.totalTokens) },
              {
                one: "token",
                other: "tokens",
              },
            )}`
          : gt`${{ share: formatPercent(share, undefined, locale) }} of tokens · ${{ cost: formatUsd(row.costUsd, locale) }}`}
      </p>
    </button>
  );
}

function ProviderMark({
  provider,
  className,
}: {
  readonly provider: UsageProviderKind;
  readonly className: string;
}) {
  const presentation = PROVIDER_PRESENTATION[provider];
  return (
    <ProviderInstanceIcon
      driverKind={presentation.driverKind}
      displayName={presentation.label}
      iconClassName={className}
    />
  );
}

function figureClass(loading: boolean) {
  return cn("transition-opacity", loading && "opacity-40 delay-150");
}

function Metric({
  label,
  value,
  loading,
}: {
  readonly label: string;
  readonly value: string;
  readonly loading: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd
        className={cn("text-base font-medium text-foreground tabular-nums", figureClass(loading))}
      >
        {value}
      </dd>
    </div>
  );
}

function UsageCoverageNotice({
  environments,
  duplicateSources,
  contractMismatches,
}: {
  readonly environments: readonly EnvironmentUsageStatus[];
  readonly duplicateSources: readonly string[];
  readonly contractMismatches: MergedUsage["contractMismatches"];
}) {
  const gt = useGT();
  const m = useMessages();
  const failed = environments.filter((environment) => environment.error !== null);
  const mismatchByEnvironment = new Map(
    contractMismatches.map((mismatch) => [mismatch.environmentId, mismatch]),
  );
  const incompatible = environments.flatMap((environment) => {
    const mismatch = mismatchByEnvironment.get(environment.environmentId);
    return mismatch === undefined ? [] : [{ environment, mismatch }];
  });
  if (failed.length === 0 && incompatible.length === 0 && duplicateSources.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-col gap-1 border-t border-border px-2 py-2 text-xs text-muted-foreground">
      {failed.map((environment) => (
        <span key={environment.label}>
          {gt`${{ environment: environment.label }}: ${{ error: environment.error }}`}
        </span>
      ))}
      {incompatible.map(({ environment, mismatch }) => (
        <span key={environment.environmentId}>
          {formatUsageContractMismatch(environment.label, mismatch, m)}
        </span>
      ))}
      {duplicateSources.length > 0 ? (
        <span>
          {gt`Counted once across environments sharing a transcript directory: ${{ sources: duplicateSources.join(", ") }}`}
        </span>
      ) : null}
    </div>
  );
}

function UsageEnvironmentFilter({
  environments,
  selectedEnvironments,
  selectedEnvironmentIds,
  onSelectionChange,
  showUsageStatus,
  refreshing,
  isPartial,
  duplicateSources,
  contractMismatches,
  onOpenModelPrices,
}: {
  readonly environments: readonly EnvironmentUsageStatus[];
  readonly selectedEnvironments: readonly EnvironmentUsageStatus[];
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly onSelectionChange: (ids: ReadonlySet<EnvironmentId> | null) => void;
  readonly showUsageStatus: boolean;
  readonly refreshing: boolean;
  readonly isPartial: boolean;
  readonly duplicateSources: readonly string[];
  readonly contractMismatches: MergedUsage["contractMismatches"];
  readonly onOpenModelPrices: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [menuOpen, setMenuOpen] = useState(false);
  const setEnvironmentPinned = useSetEnvironmentPinned();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const pinShortcutLabel = shortcutLabelForCommand(keybindings, "thread.pin");
  const orderedEnvironments = useOrderWhileOpen(
    environments,
    (environment) => environment.environmentId,
    menuOpen,
  );
  const allSelected = selectedEnvironmentIds === null;
  const label = allSelected
    ? gt`All environments`
    : selectedEnvironments.length === 1
      ? selectedEnvironments[0]!.label
      : gt`${plural(
          { count: selectedEnvironments.length },
          {
            one: part`${{ count: selectedEnvironments.length }} environments`,
            other: part`${{ count: selectedEnvironments.length }} environments`,
          },
        )}`;
  const hasIssue =
    selectedEnvironments.some((environment) => environment.error !== null) ||
    contractMismatches.length > 0;

  return (
    <Menu open={menuOpen} onOpenChange={setMenuOpen}>
      <MenuTrigger render={<InlineButton />} className="group/usage-environment min-w-0 max-w-full">
        <WorkspaceBreadcrumbText>{label}</WorkspaceBreadcrumbText>
        <span className="flex size-3.5 shrink-0 items-center justify-center text-muted-foreground">
          {showUsageStatus && hasIssue ? (
            <CircleAlertIcon
              className="size-3.5 text-warning-foreground"
              aria-label={gt`Some environments could not report usage`}
            />
          ) : (
            <ChevronDownIcon
              className="size-3.5 opacity-60 transition-opacity group-hover/usage-environment:opacity-100 group-focus-visible/usage-environment:opacity-100 group-data-popup-open/usage-environment:opacity-100"
              aria-hidden
            />
          )}
        </span>
      </MenuTrigger>
      <MenuPopup
        align="start"
        onKeyDown={(event) =>
          handleHighlightedPinKeyDown(
            event,
            keybindings,
            orderedEnvironments,
            (environment) => environment.environmentId,
            (environment) => setEnvironmentPinned(environment.environmentId, !environment.pinned),
          )
        }
      >
        <MenuCheckboxItem
          checked={allSelected}
          closeOnClick={false}
          onCheckedChange={(checked) => onSelectionChange(checked ? null : new Set())}
        >
          <T>All environments</T>
        </MenuCheckboxItem>
        <MenuSeparator />
        {orderedEnvironments.map((environment, index) => {
          const checked =
            selectedEnvironmentIds === null ||
            selectedEnvironmentIds.has(environment.environmentId);
          const progress = usageEnvironmentProgress(environment, refreshing);
          const status =
            environment.error !== null
              ? gt`Unavailable`
              : environment.summary !== null &&
                  !isCompatibleUsageContractVersion(
                    environment.summary.contractVersion,
                    USAGE_CONTRACT_VERSION,
                  )
                ? gt`Update required`
                : !environment.isConnected
                  ? gt`Connecting…`
                  : progress.phase === "loading"
                    ? gt`Scanning…`
                    : progress.phase === "stale"
                      ? gt`Refreshing…`
                      : progress.phase === "partway"
                        ? updatingProvidersLabel(progress.providers, providerLabel, m)
                        : gt({ context: "environment usage status" })`Ready`;
          const showPinnedBreak = isPinnedSectionBoundary(
            orderedEnvironments,
            index,
            (candidate) => candidate.pinned,
          );
          return (
            <Fragment key={environment.environmentId}>
              {showPinnedBreak ? <MenuSeparator /> : null}
              <MenuCheckboxItem
                data-pin-item-id={environment.environmentId}
                checked={checked}
                closeOnClick={false}
                onCheckedChange={(nextChecked) => {
                  const next = new Set(selectedEnvironments.map((entry) => entry.environmentId));
                  if (nextChecked) next.add(environment.environmentId);
                  else next.delete(environment.environmentId);
                  onSelectionChange(next.size === environments.length ? null : next);
                }}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className="min-w-0 flex-1 truncate">{environment.label}</span>
                  {showUsageStatus ? (
                    <span
                      className={cn(
                        "shrink-0 text-xs text-muted-foreground",
                        environment.error !== null && "text-destructive",
                      )}
                    >
                      {status}
                    </span>
                  ) : null}
                  <ProjectPinButton
                    name={environment.label}
                    pinned={environment.pinned}
                    shortcutLabel={pinShortcutLabel}
                    onToggle={() =>
                      setEnvironmentPinned(environment.environmentId, !environment.pinned)
                    }
                  />
                </span>
              </MenuCheckboxItem>
            </Fragment>
          );
        })}
        {environments.length === 0 ? (
          <p className="px-2 py-2 text-xs text-muted-foreground">
            <T>No environments connected.</T>
          </p>
        ) : null}
        {showUsageStatus && isPartial ? (
          <p className="px-2 py-2 text-xs text-muted-foreground">
            <T>Totals are partial while selected environments scan.</T>
          </p>
        ) : null}
        {showUsageStatus ? (
          <UsageCoverageNotice
            environments={selectedEnvironments}
            duplicateSources={duplicateSources}
            contractMismatches={contractMismatches}
          />
        ) : null}
        <MenuSeparator />
        <MenuItem onClick={onOpenModelPrices}>
          <SlidersHorizontalIcon aria-hidden />
          <T>Model prices</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

function UsageProviderFilter({
  hiddenProviders,
  onChange,
}: {
  readonly hiddenProviders: ReadonlySet<UsageProviderKind>;
  readonly onChange: (hiddenProviders: readonly UsageProviderKind[]) => void;
}) {
  const gt = useGT();
  const visible = PROVIDER_ORDER.filter((provider) => !hiddenProviders.has(provider));
  const label =
    visible.length === PROVIDER_ORDER.length
      ? gt`All providers`
      : visible.length === 0
        ? gt`No providers`
        : visible.length === 1
          ? PROVIDER_PRESENTATION[visible[0]!].label
          : gt`${plural(
              { count: visible.length },
              {
                one: part`${{ count: visible.length }} providers`,
                other: part`${{ count: visible.length }} providers`,
              },
            )}`;

  return (
    <Menu>
      <MenuTrigger render={<InlineButton />} className="group/usage-provider min-w-0 max-w-full">
        <span className="min-w-0 truncate">{label}</span>
        <ChevronDownIcon
          className="size-3.5 shrink-0 text-muted-foreground opacity-60 transition-opacity group-hover/usage-provider:opacity-100 group-focus-visible/usage-provider:opacity-100 group-data-popup-open/usage-provider:opacity-100"
          aria-hidden
        />
      </MenuTrigger>
      <MenuPopup align="start">
        <MenuCheckboxItem
          checked={hiddenProviders.size === 0}
          closeOnClick={false}
          onCheckedChange={(checked) => onChange(checked ? [] : PROVIDER_ORDER)}
        >
          <T>All providers</T>
        </MenuCheckboxItem>
        <MenuSeparator />
        {PROVIDER_ORDER.map((provider) => (
          <MenuCheckboxItem
            key={provider}
            checked={!hiddenProviders.has(provider)}
            closeOnClick={false}
            onCheckedChange={(checked) =>
              onChange(
                PROVIDER_ORDER.filter((entry) =>
                  entry === provider ? !checked : hiddenProviders.has(entry),
                ),
              )
            }
          >
            <span className="flex min-w-0 items-center gap-2">
              <ProviderMark provider={provider} className="size-3.5" />
              <span className="truncate">{PROVIDER_PRESENTATION[provider].label}</span>
            </span>
          </MenuCheckboxItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

function UsageSkeleton() {
  const gt = useGT();
  return (
    <>
      <section className="grid gap-6 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-1">
            <Skeleton className="h-10 w-36" />
            <Skeleton className="h-4 w-32" />
          </div>
          {PROVIDER_ORDER.map((provider) => (
            <div key={provider} className="flex flex-col gap-1">
              <div className="flex min-h-5 items-center justify-between gap-4">
                <span className="flex items-center gap-2">
                  <Skeleton shape="pill" className="size-2 shrink-0" />
                  <Skeleton shape="pill" className="size-4 shrink-0" />
                  <Skeleton className="h-3.5 w-20" />
                </span>
                <Skeleton className="h-3.5 w-14" />
              </div>
              <Skeleton className="h-4 w-36" />
            </div>
          ))}
        </div>

        <div className="flex flex-col gap-3">
          <Skeleton className="h-5 w-24" />
          <div className="flex flex-col gap-1">
            <Skeleton className="ml-16 h-56" />
            <Skeleton className="ml-16 h-4" />
          </div>
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-medium text-foreground">
          <T>Totals</T>
        </h2>
        <MetricSkeletons
          labels={[
            gt`Processed tokens`,
            gt`Cached input`,
            gt`Uncached input`,
            gt({ context: "output tokens" })`Output`,
            gt`Cache savings`,
          ]}
        />
      </section>

      <section className="grid gap-x-12 gap-y-8 lg:grid-cols-2">
        <div className="flex flex-col gap-2.5">
          <Skeleton className="h-5 w-28" />
          <Skeleton className="h-2" />
          <Skeleton className="h-4 w-72" />
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-medium text-foreground">
            <T>Breakdown</T>
          </h2>
          <Skeleton shape="card" className="h-7 w-28" />
        </div>
        <Skeleton className="h-44" />
      </section>
    </>
  );
}

function MetricSkeletons({ labels }: { readonly labels: readonly string[] }) {
  return (
    <div className="grid grid-cols-2 gap-x-6 gap-y-4 py-1 md:grid-cols-5">
      {labels.map((label) => (
        <div key={label} className="flex flex-col gap-0.5">
          <span className="text-xs text-muted-foreground">{label}</span>
          <Skeleton className="h-6 w-16" />
        </div>
      ))}
    </div>
  );
}
