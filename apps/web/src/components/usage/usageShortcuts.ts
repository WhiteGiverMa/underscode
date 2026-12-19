import { msg } from "gt-react";
import type { KeybindingCommand, ResolvedKeybindingsConfig } from "@t3tools/contracts";
import type { UsageChartMetric } from "./UsageProviderChart";
import { resolveShortcutCommand, type ShortcutEventLike } from "../../keybindings";

export type UsageMetric = UsageChartMetric | "limits";
export const METRIC_OPTIONS = [
  { value: "cost", label: msg("Cost"), command: "usage.cost" },
  { value: "tokens", label: msg("Tokens"), command: "usage.tokens" },
  { value: "limits", label: msg("Limits"), command: "usage.limits" },
] as const satisfies readonly { value: UsageMetric; label: string; command: KeybindingCommand }[];

export type UsageWindowPeriod = "cycle" | 1 | 7 | 30 | 90;

export const WINDOW_OPTIONS = [
  { period: "cycle", label: msg("Billing cycle"), command: "usage.period.cycle" },
  { period: 1, label: msg("Past 24h"), command: "usage.period.day" },
  { period: 7, label: msg("7 days"), command: "usage.period.week" },
  { period: 30, label: msg("30 days"), command: "usage.period.month" },
  { period: 90, label: msg("90 days"), command: "usage.period.quarter" },
] as const satisfies readonly {
  period: UsageWindowPeriod;
  label: string;
  command: KeybindingCommand;
}[];

export function resolveUsageShortcut(
  event: ShortcutEventLike & { target: EventTarget | null },
  keybindings: ResolvedKeybindingsConfig,
) {
  const target = event.target;
  if (
    target instanceof HTMLElement &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" ||
      target.isContentEditable ||
      target.closest(
        '[role="dialog"]:not([data-app-modal]), [aria-modal="true"]:not([data-app-modal]), [data-slot$="popup"]:not([data-app-modal])',
      ))
  ) {
    return null;
  }

  return resolveShortcutCommand(event, keybindings, {
    context: { usagePageOpen: true },
  });
}
