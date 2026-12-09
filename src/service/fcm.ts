import AsyncStorage from "@react-native-async-storage/async-storage";
import type { RemoteMessage } from "@react-native-firebase/messaging";
import { isRunningInExpoGo } from "expo";
import { NativeModules, PermissionsAndroid, Platform } from "react-native";
import { getAccessToken, hydrateAuthTokens } from "../api/auth/tokens";
import { invalidateNotifications } from "../notifications/events";

const firebase: typeof import("@react-native-firebase/messaging") | null =
  isRunningInExpoGo() ? null : require("@react-native-firebase/messaging");
const noop = () => {};

export const supportsFcm = firebase !== null;

export async function requestNotificationPermission(prompt = true) {
  if (!firebase) return false;
  if (Platform.OS === "android") {
    if (Number(Platform.Version) < 33) return true;
    const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
    if (await PermissionsAndroid.check(permission)) return true;
    return prompt
      ? (await PermissionsAndroid.request(permission)) === PermissionsAndroid.RESULTS.GRANTED
      : false;
  }

  const messaging = firebase.getMessaging();
  let status = await firebase.hasPermission(messaging);
  if (prompt && status === firebase.AuthorizationStatus.NOT_DETERMINED) {
    status = await firebase.requestPermission(messaging);
  }
  return status === firebase.AuthorizationStatus.AUTHORIZED ||
    status === firebase.AuthorizationStatus.PROVISIONAL;
}

export async function getFcmToken() {
  if (!firebase) return null;
  const messaging = firebase.getMessaging();
  if (Platform.OS === "ios" && !firebase.isDeviceRegisteredForRemoteMessages(messaging)) {
    await firebase.registerDeviceForRemoteMessages(messaging);
  }
  return firebase.getToken(messaging);
}

export async function deleteFcmToken() {
  if (firebase) await firebase.deleteToken(firebase.getMessaging());
}

export function listenForegroundMessage(callback: (message: RemoteMessage) => void) {
  return firebase ? firebase.onMessage(firebase.getMessaging(), callback) : noop;
}

export function listenTokenRefresh(callback: (token: string) => void) {
  return firebase ? firebase.onTokenRefresh(firebase.getMessaging(), callback) : noop;
}

export function listenNotificationOpen(callback: (message: RemoteMessage) => void) {
  return firebase ? firebase.onNotificationOpenedApp(firebase.getMessaging(), callback) : noop;
}

export async function getInitialFcmNotification() {
  return firebase ? firebase.getInitialNotification(firebase.getMessaging()) : null;
}

export async function isHeadlessLaunch() {
  return firebase && Platform.OS === "ios" ? firebase.getIsHeadless(firebase.getMessaging()) : false;
}

// Registered at the entry point, including Android Headless JS launches.
export function registerBackgroundFcmHandler() {
  if (!firebase) return;
  firebase.setBackgroundMessageHandler(firebase.getMessaging(), async (message) => {
    // Do not render UI or fetch the whole inbox while running in the background.
    await AsyncStorage.setItem("oneta.notifications.lastBackgroundReceipt", JSON.stringify({
      messageId: message.messageId ?? null,
      receivedAt: Date.now(),
    }));
    try {
      if (Platform.OS === "ios" && NativeModules?.OnetaIosAlarm) {
        const storedMode = await AsyncStorage.getItem?.("oneta.notifications.alarmMode.v1");
        const rawTitle = message.notification?.title ?? message.data?.title ?? "";
        const rawBody = message.notification?.body ?? message.data?.body ?? "";
        const hasVisibleContent = Boolean(String(rawTitle).trim() || String(rawBody).trim());
        const iosUserInfo = {
          ...(message.data ?? {}),
          "gcm.message_id": message.messageId ?? `local-${Date.now()}`,
        };
        if (storedMode === "persistent" && hasVisibleContent) {
          NativeModules.OnetaIosAlarm.presentLocalAlarm?.(
            String(rawTitle).trim() || "ON-ETA 알람",
            String(rawBody),
            iosUserInfo,
          );
        } else if (hasVisibleContent && !message.notification && NativeModules.OnetaIosAlarm.presentHeadsUpNotification) {
          const storedHeadsUp = await AsyncStorage.getItem?.("oneta.notifications.headsUpEnabled.v1");
          if (storedHeadsUp === "true") {
            NativeModules.OnetaIosAlarm.presentHeadsUpNotification(
              String(rawTitle).trim() || "ON-ETA 알림",
              String(rawBody),
              iosUserInfo,
            );
          }
        }
      }
    } catch {
      // Never block background cache refresh if native alarm dispatch fails.
    }
    try {
      if (!getAccessToken()) await hydrateAuthTokens();
      await invalidateNotifications(message, { persist: true });
    } catch (error) {
      const name = error instanceof Error ? error.name : undefined;
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      console.warn("[FCM] Background notification refresh failed", code ?? name);
    }
  });
}
