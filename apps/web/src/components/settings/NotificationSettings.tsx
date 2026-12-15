import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import {
  hasDesktopNotifications,
  hasNotificationSound,
  NOTIFICATION_MODE_LABELS,
  unlockNotificationAudio,
} from "../../threadNotifications";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { ScopedSwitch } from "./ScopedSwitch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

function prepareAttentionAlertPermissions() {
  unlockNotificationAudio();
  if (
    typeof Notification !== "undefined" &&
    window.isSecureContext &&
    Notification.permission === "default"
  ) {
    void settlePromise(() => Notification.requestPermission());
  }
}

export function NotificationSettings() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const mode = useScopedSettings((settings) => settings.notificationMode);
  const updateSettings = useUpdateScopedSettings();
  const [permissionMessage, setPermissionMessage] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);

  return (
    <SettingsRow
      {...searchableSetting("thread-notifications")}
      description={
        permissionMessage ??
        gt`System alerts when a thread finishes, fails, or needs input or approval. Applies to this device while T3 Code is open.`
      }
      control={
        <Select
          value={mode}
          disabled={requesting}
          onValueChange={async (value) => {
            if (
              value !== "off" &&
              value !== "notifications" &&
              value !== "sound" &&
              value !== "notifications-and-sound"
            )
              return;
            setPermissionMessage(null);
            if (hasNotificationSound(value)) unlockNotificationAudio();
            if (hasDesktopNotifications(value)) {
              if (typeof Notification === "undefined" || !window.isSecureContext) {
                setPermissionMessage(
                  gt`Notifications need a supported browser over HTTPS, or the desktop app. Sound only is still available.`,
                );
                return;
              }
              setRequesting(true);
              const permission = await settlePromise(() => Notification.requestPermission());
              setRequesting(false);
              if (permission._tag === "Failure") {
                setPermissionMessage(
                  gt`Notifications are unavailable in this browser. Sound only is still available.`,
                );
                return;
              }
              if (permission.value !== "granted") {
                setPermissionMessage(
                  gt`Allow notifications in your browser or system settings, then choose this option again. Sound only is still available.`,
                );
                return;
              }
            }
            updateSettings({ notificationMode: value });
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-56" aria-label={gt`Thread notifications`}>
            <SelectValue>{m(NOTIFICATION_MODE_LABELS[mode])}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {Object.entries(NOTIFICATION_MODE_LABELS).map(([value, label]) => (
              <SelectItem key={value} hideIndicator value={value}>
                {m(label)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

export function NotificationAttentionSettings() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();

  return (
    <>
      <SettingsRow
        {...searchableSetting("flash-taskbar-on-attention")}
        description={
          <T>
            Flash the taskbar icon and ring a system alert when a thread finishes, fails, or waits
            for approval or input while this window is unfocused.
          </T>
        }
        resetAction={
          settings.flashTaskbarOnAttention !== DEFAULT_UNIFIED_SETTINGS.flashTaskbarOnAttention ? (
            <SettingResetButton
              ariaLabel={gt`Reset taskbar attention alerts to default`}
              onClick={() =>
                updateSettings({
                  flashTaskbarOnAttention: DEFAULT_UNIFIED_SETTINGS.flashTaskbarOnAttention,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={settings.flashTaskbarOnAttention}
            onCheckedChange={(checked) => {
              const enabled = Boolean(checked);
              if (enabled) prepareAttentionAlertPermissions();
              updateSettings({ flashTaskbarOnAttention: enabled });
            }}
            aria-label={gt`Taskbar attention alerts`}
          />
        }
      />
      <SettingsRow
        {...searchableSetting("agent-poke-notifications")}
        description={
          <T>
            Allow agents to send an explicit poke alert with a sound, notification, and taskbar
            flash when they need your attention.
          </T>
        }
        resetAction={
          settings.agentPokeEnabled !== DEFAULT_UNIFIED_SETTINGS.agentPokeEnabled ? (
            <SettingResetButton
              ariaLabel={gt`Reset agent poke notifications to default`}
              onClick={() =>
                updateSettings({
                  agentPokeEnabled: DEFAULT_UNIFIED_SETTINGS.agentPokeEnabled,
                })
              }
            />
          ) : null
        }
        control={
          <ScopedSwitch
            settingKeys={["agentPokeEnabled"]}
            checked={settings.agentPokeEnabled}
            onCheckedChange={(checked) => {
              const enabled = Boolean(checked);
              if (enabled) prepareAttentionAlertPermissions();
              updateSettings({ agentPokeEnabled: enabled });
            }}
            aria-label={gt`Agent poke notifications`}
          />
        }
      />
    </>
  );
}
