import type { ServerProvider, ServerProviderUsageWindow } from "@t3tools/contracts";
import {
  CHATGPT_USAGE_URL,
  collectHttpQuotaSources,
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  type LimitAccount,
  type LimitPool,
  type LimitPoolMember,
  type LimitPoolWindow,
  paceOf,
  paceRemainingPercent,
  remainingPercent,
  resetCountdown,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";
import { formatCount } from "@t3tools/shared/usageFormat";
import {
  collectExternalUsageLinks,
  collectLimitNotices,
  cursorUsageWindowDetails,
  formatDuration,
  formatResetsIn,
} from "@t3tools/shared/usageLimitsCopy";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import { T, Var, useGT, useLocale, useMessages, plural, part } from "gt-react";
import { AlertTriangleIcon, ExternalLinkIcon, InfoIcon, TicketIcon } from "lucide-react";
import { type CSSProperties, Fragment, useState } from "react";

import { ensureLocalApi } from "../../localApi";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { Button } from "../ui/button";
import { OpenAI } from "../Icons";
import { Alert, AlertTitle } from "../ui/alert";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  accountUsageMetricsKey,
  barColor,
  PaceIcon,
  ResetCredits,
  type AccountUsageMetrics,
} from "./UsageLimits";
import type { UsageLimitsLayout } from "./usagePagePreferences";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const SEG_NAME_STYLE: CSSProperties = {
  color: "color-mix(in srgb, var(--foreground) 84%, var(--background))",
};

function segmentRootStyle(color: string, gridColumn?: number): CSSProperties {
  return {
    "--seg-color": color,
    ...(gridColumn === undefined ? {} : { gridColumn, gridRow: 1 }),
  } as CSSProperties;
}

export function accountInitials(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local[0] ?? ""}${domain[0] ?? ""}`.toUpperCase() || "?";
}

function accountHue(email: string): number {
  let hash = 0;
  for (let index = 0; index < email.length; index += 1) {
    hash = (hash * 31 + email.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % 360;
}

export function AccountChip({ email }: { readonly email: string }) {
  const hue = accountHue(email);
  const gt = useGT();
  return (
    <span
      role="img"
      aria-label={gt`Account ${{ initials: accountInitials(email) }}`}
      className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-3xs leading-none font-semibold"
      style={{ backgroundColor: `oklch(0.85 0.08 ${hue})`, color: `oklch(0.35 0.1 ${hue})` }}
    >
      {accountInitials(email)}
    </span>
  );
}

function accountDisplayTitle(account: LimitAccount): string {
  return (
    account.displayName ?? providerClients.get(account.driver)?.label ?? String(account.driver)
  );
}

export function formatQuotaUsdShort(usd: number): string {
  const rounded = usd >= 10 ? String(Math.round(usd)) : String(Number(usd.toFixed(1)));
  return `$${rounded}`;
}

function formatCompactSpendUsd(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

function formatManagedSegmentUsd(usd: number, weekly: boolean): string {
  if (weekly && usd >= 10) return `$${usd.toFixed(1)}`;
  return `$${usd.toFixed(2)}`;
}

export interface WindowUsdParts {
  readonly numerator: string;
  readonly denominator: string;
  readonly combined: string;
}

export function resolveWindowUsdParts(
  window: ServerProviderUsageWindow,
  showUsed: boolean,
): WindowUsdParts | null {
  if (
    window.estimatedFullUsd === undefined ||
    !Number.isFinite(window.estimatedFullUsd) ||
    window.estimatedFullUsd <= 0
  ) {
    return null;
  }
  const fullUsd = window.estimatedFullUsd;
  const remainingUsd =
    window.estimatedRemainingUsd !== undefined && Number.isFinite(window.estimatedRemainingUsd)
      ? Math.max(0, Math.min(fullUsd, window.estimatedRemainingUsd))
      : (fullUsd * remainingPercent(window)) / 100;
  const activeUsd = showUsed ? Math.max(0, fullUsd - remainingUsd) : remainingUsd;
  const numerator = formatQuotaUsdShort(activeUsd);
  const denominator = formatQuotaUsdShort(fullUsd);
  return { numerator, denominator, combined: `${numerator}/${denominator}` };
}

export function formatWindowUsdPair(
  window: ServerProviderUsageWindow,
  showUsed: boolean,
): string | null {
  return resolveWindowUsdParts(window, showUsed)?.combined ?? null;
}

export function accountWindowShortLabel(
  driver: ServerProvider["driver"],
  window: ServerProviderUsageWindow,
): string {
  if (driver === "antigravity") {
    const id = window.id.trim().toLowerCase();
    const label = window.label.trim().toLowerCase();
    const family =
      id === "gemini" ||
      id.startsWith("gemini-") ||
      label === "session" ||
      label === "weekly" ||
      label.startsWith("gemini")
        ? "Gemini"
        : id === "3p" || id.startsWith("3p-") || label.includes("claude") || label.includes("gpt")
          ? "Claude/GPT"
          : "Antigravity";
    const period =
      window.kind === "session" ||
      window.windowDurationMins === 300 ||
      /5h|5-hour|session/.test(label)
        ? "5h"
        : window.kind === "weekly" || /weekly/.test(label)
          ? "Weekly"
          : window.label;
    return `${family} · ${period}`;
  }
  return window.label;
}

function isShortSessionWindow(window: ServerProviderUsageWindow): boolean {
  return (
    window.kind === "session" ||
    window.windowDurationMins === 300 ||
    /5h|5-hour|session/i.test(window.label)
  );
}

function primaryAccountWindow(account: LimitAccount): ServerProviderUsageWindow | undefined {
  const { windows } = account.limits;
  if (windows.length === 0) return undefined;
  if (account.driver === "antigravity") {
    return (
      windows.find(
        (window) =>
          window.kind === "weekly" &&
          (window.id.toLowerCase().startsWith("gemini") ||
            window.label.trim().toLowerCase() === "weekly" ||
            window.label.trim().toLowerCase().startsWith("gemini")),
      ) ??
      windows.find((window) => window.kind === "weekly") ??
      windows[0]
    );
  }
  return windows[0];
}

function PooledSegmentBackgroundAndTick({
  displayed,
  remaining,
  refillPercent,
  hasReset,
  showUsed,
  pacePosition,
  color,
}: {
  readonly displayed: number;
  readonly remaining: number;
  readonly refillPercent: number;
  readonly hasReset: boolean;
  readonly showUsed: boolean;
  readonly pacePosition: number | null;
  readonly color: string;
}) {
  const showRefillHatch = remaining < 100 && hasReset && refillPercent > 0;
  const hatchWidth = Math.min(100 - remaining, refillPercent);
  // A bare 45° gradient repeats every 5√2px, so some stripes rasterize thinner; a whole-pixel tile doesn't.
  const hatchPattern: CSSProperties = {
    backgroundImage: `repeating-linear-gradient(135deg, transparent 0 1px, ${color} 1px 2px, transparent 2px 50%)`,
    backgroundSize: "7px 7px",
    opacity: 0.14,
  };
  return (
    <>
      <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden rounded-md">
        <div
          aria-hidden
          className="absolute inset-y-0 left-0 overflow-hidden rounded-md"
          style={{ width: `${displayed}%` }}
        >
          <div
            className="absolute inset-0"
            style={{ backgroundColor: "var(--seg-color)", opacity: 0.24 }}
          />
          {showUsed && showRefillHatch && displayed > 0 ? (
            <div
              aria-hidden
              className="absolute inset-y-0 right-0"
              style={{
                width: `${(hatchWidth / displayed) * 100}%`,
                ...hatchPattern,
              }}
            />
          ) : null}
        </div>
        {!showUsed && showRefillHatch ? (
          <div
            aria-hidden
            className="absolute inset-y-0 right-0"
            style={{
              width: `${hatchWidth}%`,
              ...hatchPattern,
            }}
          />
        ) : null}
      </div>
      {pacePosition !== null ? (
        <span
          aria-hidden
          className="pointer-events-none absolute top-0.75 bottom-0.75 rounded-full"
          style={{
            left: `clamp(4px, ${pacePosition}%, calc(100% - 4px))`,
            width: "1.5px",
            marginLeft: "-0.75px",
            background: "color-mix(in srgb, var(--foreground) 42%, var(--background))",
          }}
        />
      ) : null}
    </>
  );
}

function AccountWindowSegment({
  window,
  color,
  now,
  shortLabel,
  compactSessionColumn,
  ariaLabel,
}: {
  readonly window: ServerProviderUsageWindow;
  readonly color: string;
  readonly now: number;
  readonly shortLabel: string;
  readonly compactSessionColumn: boolean;
  readonly ariaLabel: string;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const gt = useGT();
  const remaining = remainingPercent(window);
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const usdPair = formatWindowUsdPair(window, showUsed);

  const countdown = resetCountdown(window, now);
  let resetText = "";
  if (countdown !== null) {
    if (countdown.kind === "now" || countdown.kind === "momentarily") {
      resetText = gt`↻ <1m`;
    } else {
      const ms = Math.max(0, countdown.ms);
      const days = Math.floor(ms / DAY_MS);
      const hours = Math.floor((ms % DAY_MS) / HOUR_MS);
      const minutes = Math.floor((ms % HOUR_MS) / MINUTE_MS);
      if (days > 0) {
        resetText = gt({ context: "compact quota reset countdown" })`↻ ${{ days }}d ${{ hours }}h`;
      } else if (hours > 0) {
        resetText = gt({
          context: "compact quota reset countdown",
        })`↻ ${{ hours }}h ${{ minutes }}m`;
      } else {
        resetText = gt({
          context: "compact quota reset countdown",
        })`↻ ${{ minutes: ms > 0 ? Math.max(1, minutes) : 0 }}m`;
      }
    }
  }

  return (
    <div
      role="img"
      style={segmentRootStyle(color)}
      aria-label={ariaLabel}
      className="relative h-8 min-w-0 rounded-md bg-muted text-start"
    >
      <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden rounded-md">
        <div
          aria-hidden
          className="absolute inset-y-0 left-0 overflow-hidden rounded-md"
          style={{ width: `${displayed}%` }}
        >
          <div
            className="absolute inset-0"
            style={{ backgroundColor: "var(--seg-color)", opacity: 0.24 }}
          />
        </div>
      </div>
      <div
        className={cn(
          "pointer-events-none relative grid h-full items-center gap-x-1.5 overflow-hidden rounded-md px-2.75 text-xs tabular-nums",
          compactSessionColumn
            ? "grid-cols-[minmax(0,1fr)_2.35rem_auto_auto] sm:grid-cols-[6.15rem_2.35rem_minmax(0,1fr)_4.1rem]"
            : "grid-cols-[minmax(0,1fr)_2.35rem_auto_auto] sm:grid-cols-[7.5rem_2.35rem_minmax(0,1fr)_4.1rem]",
        )}
      >
        <span className="min-w-0 truncate font-normal" style={SEG_NAME_STYLE}>
          {shortLabel}
        </span>
        <span className="text-end font-medium text-foreground">{displayed}%</span>
        <span className="min-w-0 truncate text-end text-2xs font-normal text-muted-foreground">
          {resetText}
        </span>
        <span className="text-end text-xs font-normal whitespace-nowrap text-muted-foreground">
          {usdPair ?? ""}
        </span>
      </div>
    </div>
  );
}

function PooledWindowSegment({
  window,
  refillPercent,
  hasReset,
  color,
  now,
  labelInside,
  showPercent,
  credits,
  ariaLabel,
  gridColumn,
  onClick,
}: {
  readonly window: ServerProviderUsageWindow;
  readonly refillPercent: number;
  readonly hasReset: boolean;
  readonly color: string;
  readonly now: number;
  readonly labelInside: string | null;
  readonly showPercent: boolean;
  readonly credits: number;
  readonly ariaLabel: string;
  readonly gridColumn: number;
  readonly onClick?: (() => void) | undefined;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const m = useMessages();
  const remaining = remainingPercent(window);
  const displayed = usageLimitDisplayPercent(remaining, showUsed);
  const timeLeft = paceRemainingPercent(window, now);
  const pacePosition = timeLeft === null ? null : usageLimitDisplayPercent(timeLeft, showUsed);
  const usdPair = formatWindowUsdPair(window, showUsed);
  const refillIn = usdPair === null ? formatResetsIn(window, now, m, "refill") : null;
  const rootStyle = segmentRootStyle(color, gridColumn);

  const content = (
    <>
      <PooledSegmentBackgroundAndTick
        displayed={displayed}
        remaining={remaining}
        refillPercent={refillPercent}
        hasReset={hasReset}
        showUsed={showUsed}
        pacePosition={pacePosition}
        color={color}
      />
      <div className="pointer-events-none relative grid h-full grid-cols-[minmax(0,1fr)_2.3rem_auto] items-center gap-x-1.5 overflow-hidden rounded-md px-2.5 text-xs tabular-nums">
        <span className="min-w-0 truncate font-normal" style={SEG_NAME_STYLE}>
          {labelInside ?? ""}
        </span>
        <span className="text-end font-medium text-foreground">
          {showPercent ? `${displayed}%` : ""}
        </span>
        <span className="flex items-center justify-end gap-1.5 text-end text-xs font-normal whitespace-nowrap text-muted-foreground">
          {usdPair ? (
            <span>{usdPair}</span>
          ) : refillIn ? (
            <span className="text-2xs font-normal">{refillIn}</span>
          ) : null}
          {credits > 0 ? (
            <span
              aria-hidden
              className="inline-flex items-center gap-0.5 font-medium text-foreground"
            >
              <TicketIcon className="size-3" aria-hidden />
              {credits}
            </span>
          ) : null}
        </span>
      </div>
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        style={rootStyle}
        aria-label={ariaLabel}
        className="relative h-8 min-w-0 cursor-pointer rounded-md bg-muted text-start transition-colors hover:bg-muted/80 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background outline-none"
      >
        {content}
      </button>
    );
  }

  return (
    <div
      role="img"
      style={rootStyle}
      aria-label={ariaLabel}
      className="relative h-8 min-w-0 rounded-md bg-muted text-start"
    >
      {content}
    </div>
  );
}

function ManagedSpendSegment({
  label,
  managedTag,
  usedUsdText,
  color,
  compactSessionColumn,
  stronger = false,
}: {
  readonly label: string;
  readonly managedTag: string;
  readonly usedUsdText: string;
  readonly color: string;
  readonly compactSessionColumn: boolean;
  readonly stronger?: boolean | undefined;
}) {
  return (
    <div
      role="img"
      style={segmentRootStyle(color)}
      aria-label={`${label}: ${managedTag}, ${usedUsdText}`}
      className="relative h-8 min-w-0 rounded-md bg-muted text-start"
    >
      <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden rounded-md">
        <div
          className="absolute inset-0"
          style={{ backgroundColor: "var(--seg-color)", opacity: stronger ? 0.18 : 0.15 }}
        />
      </div>
      <div
        className={cn(
          "pointer-events-none relative grid h-full items-center gap-x-1.5 overflow-hidden rounded-md px-2.75 text-xs tabular-nums",
          compactSessionColumn
            ? "grid-cols-[minmax(0,1fr)_2.35rem_auto_auto] sm:grid-cols-[6.15rem_2.35rem_minmax(0,1fr)_4.1rem]"
            : "grid-cols-[minmax(0,1fr)_2.35rem_auto_auto] sm:grid-cols-[7.5rem_2.35rem_minmax(0,1fr)_4.1rem]",
        )}
      >
        <span className="min-w-0 truncate font-normal" style={SEG_NAME_STYLE}>
          {label}
        </span>
        <span />
        <span className="min-w-0 truncate text-end text-2xs font-normal text-muted-foreground">
          {managedTag}
        </span>
        <span className="text-end text-xs font-normal whitespace-nowrap text-muted-foreground">
          {usedUsdText}
        </span>
      </div>
    </div>
  );
}

function AccountPoolCard({
  account,
  driverColor,
  metrics,
  hasMetricsSource,
  now,
  onSelectAccount,
}: {
  readonly account: LimitAccount;
  readonly driverColor: string;
  readonly metrics: AccountUsageMetrics | undefined;
  readonly hasMetricsSource: boolean;
  readonly now: number;
  readonly onSelectAccount?: ((account: LimitAccount) => void) | undefined;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  const title = accountDisplayTitle(account);
  const color = normalizeProviderAccentColor(account.accentColor) ?? driverColor;
  const isManaged = Boolean(
    account.limits.managedQuotaNotice && account.limits.windows.length === 0,
  );
  const primary = primaryAccountWindow(account);
  const primaryPace = primary ? paceOf(primary, now) : null;
  const canDrillDown = Boolean(onSelectAccount && account.instanceId);
  const hasBankedCredits = Boolean(
    account.redeem && (account.limits.resetCredits?.availableCount ?? 0) > 0,
  );

  const spend5hUsd = metrics?.spend5hUsd ?? 0;
  const spend24hUsd = metrics?.spend24hUsd ?? 0;
  const sessions24h = metrics?.sessions24h ?? 0;
  const spend7dUsd = metrics?.spend7dUsd ?? 0;
  const sessions7d = metrics?.sessions7d ?? 0;
  const use7dFallback =
    spend24hUsd === 0 && sessions24h === 0 && (spend7dUsd > 0 || sessions7d > 0);
  const periodLabel = use7dFallback ? "7d" : "24h";
  const periodSpend = use7dFallback ? spend7dUsd : spend24hUsd;
  const periodSessions = use7dFallback ? sessions7d : sessions24h;
  const formattedPeriodSessions = formatCount(periodSessions, locale);

  const subline = hasMetricsSource
    ? gt`${{ period: periodLabel }} ${{ spend: formatCompactSpendUsd(periodSpend) }} · ${plural(
        { count: periodSessions },
        {
          one: part`${{ formatted: formattedPeriodSessions }} session`,
          other: part`${{ formatted: formattedPeriodSessions }} sessions`,
        },
      )}`
    : isManaged
      ? gt`Team-managed quota`
      : null;

  const managedShortTag = gt({ context: "compact badge inside managed quota bar" })`Team-managed`;

  const cardContent = (
    <>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-sm font-medium text-foreground">{title}</span>
        {isManaged ? (
          <span className="grid grid-cols-[4.5rem_auto] items-baseline gap-x-1.5">
            <span className="text-3xl leading-8.5 font-semibold tracking-tight text-foreground tabular-nums">
              {formatQuotaUsdShort(spend7dUsd)}
            </span>
            <span className="inline-flex items-center gap-1.5 text-sm whitespace-nowrap text-muted-foreground">
              <T context="weekly spend period">this week</T>
            </span>
          </span>
        ) : primary ? (
          <span className="grid grid-cols-[4.5rem_auto] items-baseline gap-x-1.5">
            <span className="text-3xl leading-8.5 font-semibold tracking-tight text-foreground tabular-nums">
              {usageLimitDisplayPercent(remainingPercent(primary), showUsed)}%
            </span>
            <span className="inline-flex items-center gap-1.5 text-sm whitespace-nowrap text-muted-foreground">
              <span>
                {showUsed ? (
                  <T context="consumed usage percentage">used</T>
                ) : (
                  <T context="remaining usage percentage">left</T>
                )}
              </span>
              {primaryPace ? <PaceIcon pace={primaryPace} /> : null}
            </span>
          </span>
        ) : account.limits.zeroSpendCap ? (
          <span className="text-sm text-muted-foreground">{gt`$0 cap`}</span>
        ) : null}
        {subline ? (
          <span className="truncate text-xs text-muted-foreground tabular-nums">{subline}</span>
        ) : null}
      </div>

      {isManaged ? (
        <div className="grid min-w-0 gap-1.5 sm:grid-cols-2">
          <ManagedSpendSegment
            label={gt`Gemini · 5h`}
            managedTag={managedShortTag}
            usedUsdText={formatManagedSegmentUsd(spend5hUsd, false)}
            color={color}
            compactSessionColumn
          />
          <ManagedSpendSegment
            label={gt`Gemini · Weekly`}
            managedTag={managedShortTag}
            usedUsdText={formatManagedSegmentUsd(spend7dUsd, true)}
            color={color}
            compactSessionColumn={false}
            stronger
          />
        </div>
      ) : (
        <div
          className={cn(
            "grid min-w-0 gap-1.5",
            account.limits.windows.length > 1 && "sm:grid-cols-2",
          )}
        >
          {account.limits.windows.map((window, index) => {
            const shortLabel = accountWindowShortLabel(account.driver, window);
            const remaining = remainingPercent(window);
            const displayed = usageLimitDisplayPercent(remaining, showUsed);
            const resetsIn = formatResetsIn(window, now, m);
            const usdPair = formatWindowUsdPair(window, showUsed);
            const ariaLabel = [
              showUsed
                ? gt`${{ name: shortLabel }}: ${{ used: displayed }}% used`
                : gt`${{ name: shortLabel }}: ${{ remaining }}% left`,
              usdPair,
              resetsIn,
            ]
              .filter(Boolean)
              .join(", ");
            const compactSessionColumn =
              account.limits.windows.length > 1
                ? index % 2 === 0 && isShortSessionWindow(window)
                : isShortSessionWindow(window);
            return (
              <AccountWindowSegment
                key={`${window.kind}:${window.id}`}
                window={window}
                color={color}
                now={now}
                shortLabel={shortLabel}
                compactSessionColumn={compactSessionColumn}
                ariaLabel={ariaLabel}
              />
            );
          })}
        </div>
      )}

      {hasBankedCredits && account.redeem && account.limits.resetCredits ? (
        <div
          className="md:col-span-2"
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <ResetCredits
            environmentId={account.redeem.environmentId}
            input={account.redeem.input}
            credits={account.limits.resetCredits}
            now={now}
          />
        </div>
      ) : null}
    </>
  );

  const cardClassName = cn(
    "grid w-full items-center gap-x-6 gap-y-3 rounded-lg border border-border/60 px-4 py-3.75 text-start md:grid-cols-[10.5rem_minmax(0,1fr)]",
    canDrillDown &&
      "cursor-pointer transition-colors hover:border-border hover:bg-muted/20 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring outline-none",
  );

  if (canDrillDown && !hasBankedCredits) {
    return (
      <button
        type="button"
        data-account-limit-card=""
        onClick={() => onSelectAccount?.(account)}
        className={cardClassName}
      >
        {cardContent}
      </button>
    );
  }

  if (canDrillDown) {
    return (
      <div
        role="button"
        tabIndex={0}
        data-account-limit-card=""
        onClick={() => onSelectAccount?.(account)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onSelectAccount?.(account);
          }
        }}
        className={cardClassName}
      >
        {cardContent}
      </div>
    );
  }

  return (
    <div data-account-limit-card="" className={cardClassName}>
      {cardContent}
    </div>
  );
}

function PoolBar({
  pool,
  color,
  now,
  onSelectAccount,
}: {
  readonly pool: LimitPoolWindow;
  readonly color: string;
  readonly now: number;
  readonly onSelectAccount?: ((account: LimitAccount) => void) | undefined;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const restores = new Map(pool.resets.map((reset) => [reset.member.account.key, reset]));
  const gt = useGT();
  const m = useMessages();
  return (
    <div className="min-w-0">
      <div
        className="grid gap-1.5"
        style={{ gridTemplateColumns: `repeat(${pool.columns.length}, minmax(0, 1fr))` }}
      >
        {pool.columns.map((member: LimitPoolWindow["columns"][number], position) => {
          if (member.window) {
            const { account, window } = member as LimitPoolMember;
            const remaining = remainingPercent(window);
            const displayed = usageLimitDisplayPercent(remaining, showUsed);
            const resetsIn = formatResetsIn(window, now, m);
            const usdPair = formatWindowUsdPair(window, showUsed);
            const credits = account.limits.resetCredits?.availableCount ?? 0;
            const name = accountDisplayTitle(account);
            const ariaLabel = [
              showUsed
                ? gt`${{ name }}: ${{ used: displayed }}% used`
                : gt`${{ name }}: ${{ remaining }}% left`,
              usdPair,
              resetsIn,
            ]
              .filter(Boolean)
              .join(", ");
            const canDrill = Boolean(onSelectAccount && account.instanceId);
            return (
              <PooledWindowSegment
                key={account.key}
                window={window}
                refillPercent={(member as LimitPoolMember).refillPercent}
                hasReset={Boolean(restores.get(account.key)) || remaining < 100}
                color={normalizeProviderAccentColor(account.accentColor) ?? color}
                now={now}
                labelInside={pool.columns.length > 1 ? name : null}
                showPercent={pool.columns.length > 1}
                credits={credits}
                ariaLabel={ariaLabel}
                gridColumn={position + 1}
                onClick={canDrill ? () => onSelectAccount?.(account) : undefined}
              />
            );
          }
          if (pool.kind === "monthly" && member.account.limits.zeroSpendCap) {
            return (
              <div
                key={member.account.key}
                style={{ gridColumn: position + 1, gridRow: 1 }}
                className="flex h-8 min-w-0 items-center justify-start gap-1.5 overflow-hidden rounded-md border border-dashed border-border px-2 text-xs whitespace-nowrap text-muted-foreground"
              >
                <span className="min-w-0 truncate">{accountDisplayTitle(member.account)}</span>
                {gt`$0 cap`}
              </div>
            );
          }
          return null;
        })}
      </div>
    </div>
  );
}

function PoolWindowCard({
  pool,
  color,
  now,
  label,
  description,
  onSelectAccount,
}: {
  readonly pool: LimitPoolWindow;
  readonly color: string;
  readonly now: number;
  readonly label?: string | null | undefined;
  readonly description?: string | undefined;
  readonly onSelectAccount?: ((account: LimitAccount) => void) | undefined;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const m = useMessages();
  const nextRefill = pool.resets.find((reset) => reset.at > now && reset.restoresPercent > 0);
  return (
    <div className="grid items-center gap-x-6 gap-y-3 rounded-lg border border-border/60 px-4 py-3.75 md:grid-cols-[10.5rem_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col gap-0.5">
        {label !== null ? (
          <span className="truncate text-sm font-medium text-foreground">
            {label ?? pool.label}
          </span>
        ) : null}
        <span className="grid grid-cols-[4.5rem_auto] items-baseline gap-x-1.5">
          <span className="text-3xl leading-8.5 font-semibold tracking-tight text-foreground tabular-nums">
            {usageLimitDisplayPercent(pool.remainingPercent, showUsed)}%
          </span>
          <span className="inline-flex items-center gap-1.5 text-sm whitespace-nowrap text-muted-foreground">
            <span>
              {showUsed ? (
                <T context="consumed usage percentage">used</T>
              ) : (
                <T context="remaining usage percentage">left</T>
              )}
            </span>
            {pool.pace ? <PaceIcon pace={pool.pace} /> : null}
          </span>
        </span>
        {nextRefill && pool.columns.length > 1 ? (
          <span className="truncate text-xs text-muted-foreground tabular-nums">
            <T context="usage limit refill">
              <span className="font-medium text-foreground">
                ↻ +<Var>{nextRefill.restoresPercent}</Var>%
              </span>{" "}
              in <Var>{formatDuration(nextRefill.at - now, m)}</Var>
            </T>
          </span>
        ) : null}
      </div>
      <PoolBar pool={pool} color={color} now={now} onSelectAccount={onSelectAccount} />
      {description ? (
        <p className="text-xs text-muted-foreground md:col-span-2">{description}</p>
      ) : null}
    </div>
  );
}

type ExternalUsageLink = ReturnType<typeof collectExternalUsageLinks>[number];

function ExternalUsageMessage({ link }: { readonly link: ExternalUsageLink }) {
  return link.url === CHATGPT_USAGE_URL ? (
    <T>
      T3 Code cannot show limits for ChatGPT connections. View your usage in ChatGPT, or use a Codex
      CLI subscription login to see limits here.
    </T>
  ) : (
    (link.message ?? null)
  );
}

function ManageUsageButton({ link }: { readonly link: ExternalUsageLink }) {
  const gt = useGT();
  return (
    <Button
      variant="ghost-muted"
      size="xs"
      onClick={() => void ensureLocalApi().shell.openExternal(link.url)}
    >
      {gt`Manage usage`}
      <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
    </Button>
  );
}

/** A provider that already has limit bars keeps its external usage note behind an info button. */
function ExternalUsageInfo({ link }: { readonly link: ExternalUsageLink }) {
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        render={<Button size="icon-micro" variant="ghost-muted" aria-label={link.label} />}
      >
        <InfoIcon className="size-3.5" />
      </PopoverTrigger>
      <PopoverPopup
        side="bottom"
        align="start"
        width="md"
        padding="compact"
        aria-label={link.label}
      >
        <div className="flex flex-col items-start gap-1.5 text-xs">
          <p className="text-foreground">
            <ExternalUsageMessage link={link} />
          </p>
          <p className="break-words text-muted-foreground">{link.accounts.join(", ")}</p>
          <span className="-ms-2">
            <ManageUsageButton link={link} />
          </span>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function PoolSection({
  pool,
  now,
  links,
  accountMetrics,
  layout,
  onLayoutChange,
  onSelectAccount,
}: {
  readonly pool: LimitPool;
  readonly now: number;
  readonly links: readonly ExternalUsageLink[];
  readonly accountMetrics: ReadonlyMap<string, AccountUsageMetrics> | undefined;
  readonly layout: UsageLimitsLayout;
  readonly onLayoutChange: (layout: UsageLimitsLayout) => void;
  readonly onSelectAccount?: ((account: LimitAccount) => void) | undefined;
}) {
  const color = barColor(pool.driver);
  const label = providerClients.get(pool.driver)?.label ?? String(pool.driver);
  const windows = displayLimitWindows(pool);
  const gt = useGT();
  const m = useMessages();
  const canToggleLayout = pool.accounts.length > 1 && windows.length > 0;
  const showAccountCards =
    (layout === "accounts" && pool.accounts.length > 1) || windows.length === 0;
  const managedAccountsInPooled = !showAccountCards
    ? pool.accounts.filter(
        (account) => account.limits.managedQuotaNotice && account.limits.windows.length === 0,
      )
    : [];

  return (
    <section className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="flex items-center gap-2 text-sm font-medium text-foreground">
          <ProviderInstanceIcon
            driverKind={pool.driver}
            displayName={label}
            indicatorBackground="var(--background)"
            className="size-5"
            iconClassName="size-4 text-foreground"
          />
          {label}
        </h2>
        {links.map((link) => (
          <ExternalUsageInfo key={`${link.driver}:${link.url}`} link={link} />
        ))}
        {canToggleLayout ? (
          <div className="ms-auto">
            <ToggleGroup
              aria-label={gt`Limits view`}
              variant="segmented"
              value={[layout]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "accounts" || value === "pooled") onLayoutChange(value);
              }}
            >
              <Toggle value="accounts">
                <T context="usage limits layout toggle">By account</T>
              </Toggle>
              <Toggle value="pooled">
                <T context="usage limits layout toggle">Pooled</T>
              </Toggle>
            </ToggleGroup>
          </div>
        ) : null}
      </div>

      {showAccountCards ? (
        pool.accounts.map((account) => (
          <AccountPoolCard
            key={account.key}
            account={account}
            driverColor={color}
            metrics={
              account.instanceId
                ? accountMetrics?.get(accountUsageMetricsKey(account.driver, account.instanceId))
                : undefined
            }
            hasMetricsSource={accountMetrics !== undefined}
            now={now}
            onSelectAccount={onSelectAccount}
          />
        ))
      ) : (
        <>
          {windows.map((window) => {
            const details =
              pool.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool, m) : undefined;
            return (
              <PoolWindowCard
                key={`${window.kind}:${window.id}`}
                pool={window}
                color={color}
                now={now}
                label={details?.label}
                description={details?.description}
                onSelectAccount={onSelectAccount}
              />
            );
          })}
          {managedAccountsInPooled.map((account) => (
            <AccountPoolCard
              key={account.key}
              account={account}
              driverColor={color}
              metrics={
                account.instanceId
                  ? accountMetrics?.get(accountUsageMetricsKey(account.driver, account.instanceId))
                  : undefined
              }
              hasMetricsSource={accountMetrics !== undefined}
              now={now}
              onSelectAccount={onSelectAccount}
            />
          ))}
        </>
      )}
    </section>
  );
}

export function UsageLimitsPooled({
  presentations,
  now,
  accountMetrics,
  layout: controlledLayout,
  onLayoutChange,
  onSelectAccount,
}: {
  readonly presentations: Parameters<typeof collectLimitAccounts>[0];
  readonly now: number;
  readonly accountMetrics?: ReadonlyMap<string, AccountUsageMetrics> | undefined;
  readonly layout?: UsageLimitsLayout | undefined;
  readonly onLayoutChange?: ((layout: UsageLimitsLayout) => void) | undefined;
  readonly onSelectAccount?: ((account: LimitAccount) => void) | undefined;
}) {
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const gt = useGT();
  const m = useMessages();
  const [uncontrolledLayout, setUncontrolledLayout] = useState<UsageLimitsLayout>(
    controlledLayout ?? "accounts",
  );
  const effectiveLayout =
    onLayoutChange !== undefined ? (controlledLayout ?? "accounts") : uncontrolledLayout;
  const handleLayoutChange = onLayoutChange ?? setUncontrolledLayout;

  const pools = collectLimitPools(collectLimitAccounts(presentations), now);
  const quotaSources = collectHttpQuotaSources(presentations);
  const notices = collectLimitNotices(presentations, m);
  const externalLinks = collectExternalUsageLinks(presentations, m);
  const unplacedLinks = externalLinks.filter(
    (link) => !pools.some((pool) => pool.driver === link.driver),
  );
  return (
    <div className="flex flex-col gap-8">
      {pools.length === 0 &&
      notices.length === 0 &&
      externalLinks.length === 0 &&
      quotaSources.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <T>No provider on the selected environments reports subscription limits.</T>
        </p>
      ) : null}
      {pools.map((pool) => (
        <Fragment key={pool.driver}>
          <PoolSection
            pool={pool}
            now={now}
            links={externalLinks.filter((link) => link.driver === pool.driver)}
            accountMetrics={accountMetrics}
            layout={effectiveLayout}
            onLayoutChange={handleLayoutChange}
            onSelectAccount={onSelectAccount}
          />
        </Fragment>
      ))}
      {quotaSources.map((source) => (
        <section key={source.key} className="space-y-3 rounded-xl border p-4">
          <h2 className="text-sm font-medium">{source.label}</h2>
          {source.quotaAccounts?.map((account) => (
            <div key={account.id} className="space-y-1">
              <h3 className="text-sm font-medium">{account.label}</h3>
              {account.windows.map((window) => {
                const remaining = remainingPercent(window);
                const reset = formatResetsIn(window, now, m);
                return (
                  <div
                    key={window.id}
                    className="flex justify-between gap-3 text-sm text-muted-foreground"
                  >
                    <span>{window.label}</span>
                    <span>
                      {showUsed
                        ? gt`${{ used: usageLimitDisplayPercent(remaining, true) }}% used`
                        : gt`${{ remaining }}% left`}
                      {reset ? ` · ${reset}` : ""}
                    </span>
                  </div>
                );
              })}
            </div>
          ))}
        </section>
      ))}
      {unplacedLinks.map((link) => (
        <section
          key={`${link.driver}:${link.url}`}
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4"
        >
          <div className="flex min-w-0 flex-1 items-center gap-3">
            {link.url === CHATGPT_USAGE_URL ? (
              <OpenAI className="size-5 shrink-0" aria-hidden="true" />
            ) : null}
            <div className="min-w-0 space-y-1">
              <h2 className="text-sm font-medium">{link.label}</h2>
              <p className="text-xs break-words text-muted-foreground">
                {link.accounts.join(", ")}
              </p>
              <p className="max-w-xl text-xs text-muted-foreground empty:hidden">
                <ExternalUsageMessage link={link} />
              </p>
            </div>
          </div>
          <ManageUsageButton link={link} />
        </section>
      ))}
      <LimitNotices notices={notices} />
    </div>
  );
}

function LimitNotices({ notices }: { readonly notices: readonly string[] }) {
  if (notices.length === 0) return null;
  return (
    <Alert variant="warning" controlAlignment="first-line">
      <AlertTriangleIcon />
      {notices.map((notice) => (
        <AlertTitle key={notice} className="break-words">
          {notice}
        </AlertTitle>
      ))}
    </Alert>
  );
}
