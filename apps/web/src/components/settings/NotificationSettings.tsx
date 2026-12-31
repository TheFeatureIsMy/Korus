import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import {
  hasDesktopNotifications,
  hasNotificationSound,
  NOTIFICATION_MODE_LABELS,
  unlockNotificationAudio,
} from "../../threadNotifications";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

export function NotificationSettings() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const mode = useScopedSettings((settings) => settings.notificationMode);
  const updateSettings = useUpdateScopedSettings();
  const [permissionMessage, setPermissionMessage] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission | null>(() =>
    typeof Notification === "undefined" ? null : Notification.permission,
  );
  const permissionRequestRef = useRef(0);

  const requestBrowserPermission = async () => {
    if (typeof Notification === "undefined") return null;
    const token = ++permissionRequestRef.current;
    const result = await settlePromise(() => Notification.requestPermission());
    if (result._tag === "Success" && token === permissionRequestRef.current) {
      setPermission(result.value);
    }
    return result;
  };

  const permissionDescription =
    permission === "granted"
      ? gt`Notifications are allowed for Korus in this browser.`
      : permission === "denied"
        ? gt`Notifications are blocked for Korus. Enable them in your browser or system notification settings, then select Enable notifications to check again.`
        : gt`Notifications are not allowed yet. Enable them to receive system alerts when Korus is in the background.`;

  return (
    <>
      <SettingsRow
        {...searchableSetting("thread-notifications")}
        description={
          permissionMessage ??
          gt`System alerts when a thread finishes, fails, or needs input or approval. Applies to this device while Korus is open.`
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
                const permissionResult = await requestBrowserPermission();
                setRequesting(false);
                if (permissionResult === null || permissionResult._tag === "Failure") {
                  setPermissionMessage(
                    gt`Notifications are unavailable in this browser. Sound only is still available.`,
                  );
                  return;
                }
                if (permissionResult.value !== "granted") {
                  setPermissionMessage(
                    gt`Allow notifications in your browser or system settings, then choose this option again. Sound only is still available.`,
                  );
                  return;
                }
              }
              updateSettings({ notificationMode: value });
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-full sm:w-56"
              aria-label={gt`Thread notifications`}
            >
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
      {permission !== null ? (
        <SettingsRow
          title={gt`Browser notification permission`}
          description={permissionDescription}
          control={
            permission !== "granted" ? (
              <Button
                size="sm"
                variant="outline"
                disabled={requesting}
                onClick={async () => {
                  setRequesting(true);
                  await requestBrowserPermission();
                  setRequesting(false);
                }}
              >
                {gt`Enable notifications`}
              </Button>
            ) : undefined
          }
        />
      ) : null}
    </>
  );
}
