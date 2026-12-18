import { UsageProviderKind } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { getLocalStorageItem, setLocalStorageItem } from "../../hooks/useLocalStorage";

const STORAGE_KEY = "t3code:usage-page-preferences:v1";
export const UsageLimitsLayout = Schema.Literals(["accounts", "pooled"]);
export type UsageLimitsLayout = typeof UsageLimitsLayout.Type;
export const UsageWindowDays = Schema.Literals([1, 7, 30, 90]);
export type UsageWindowDays = typeof UsageWindowDays.Type;
export const UsageWindowPeriod = Schema.Literals(["cycle", 1, 7, 30, 90]);
export type UsageWindowPeriod = typeof UsageWindowPeriod.Type;

const UsagePagePreferencesSchema = Schema.Struct({
  metric: Schema.Literals(["cost", "tokens", "limits"]),
  windowDays: UsageWindowDays,
  windowPeriod: Schema.optional(UsageWindowPeriod),
  hiddenProviders: Schema.optional(Schema.Array(UsageProviderKind)),
  limitsLayout: Schema.optional(UsageLimitsLayout),
});
export type UsagePagePreferences = typeof UsagePagePreferencesSchema.Type;

const DEFAULT_PREFERENCES: UsagePagePreferences = {
  metric: "limits",
  windowDays: 30,
  limitsLayout: "accounts",
};

export function readUsagePagePreferences(): UsagePagePreferences {
  try {
    return getLocalStorageItem(STORAGE_KEY, UsagePagePreferencesSchema) ?? DEFAULT_PREFERENCES;
  } catch (error) {
    console.error("Could not read Usage page preferences.", error);
    return DEFAULT_PREFERENCES;
  }
}

export function saveUsagePagePreferences(preferences: UsagePagePreferences): void {
  try {
    setLocalStorageItem(STORAGE_KEY, preferences, UsagePagePreferencesSchema);
  } catch (error) {
    console.error("Could not save Usage page preferences.", error);
  }
}
