import React, { useEffect, useRef, useState } from "react";
import { AppState, Platform, Pressable, StyleSheet, Text, Vibration, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import BellIcon from "../../assets/images/icon_bell.svg";
import {
  ALARM_MODES,
  DEFAULT_SOUND_VOLUME,
  cancelNativePersistentAlarm,
  getAlarmMode,
  getHeadsUpEnabled,
  getSoundVolume,
  getVibrationEnabled,
  hydrateNotificationSettings,
  isPersistentAlarmSupported,
  playNativeForegroundNotificationSound,
  showNativeForegroundShadeAlarm,
  startNativeForegroundAlarm,
  stopNativeForegroundAlarm,
  subscribeAlarmMode,
  subscribeHeadsUpEnabled,
  subscribeSoundVolume,
  subscribeVibrationEnabled,
} from "./alarmMode";
import { startFcm } from "./lifecycle";
import { clearPendingNotification, openNotification } from "./navigation";

const BANNER_AUTO_DISMISS_MS = 6000;
const ANDROID_VIBRATION_PATTERN = [0, 700, 500];
const ANDROID_SINGLE_VIBRATION_PATTERN = [0, 250, 150, 250];
const IOS_VIBRATION_INTERVAL_MS = 1400;

export function PushNotifications() {
  const [message, setMessage] = useState(null);
  const [alarmMode, setAlarmModeState] = useState(() => getAlarmMode?.() ?? ALARM_MODES.default);
  const [soundVolume, setSoundVolumeState] = useState(
    () => getSoundVolume?.() ?? DEFAULT_SOUND_VOLUME ?? 0,
  );
  const [vibrationEnabled, setVibrationEnabledState] = useState(
    () => getVibrationEnabled?.() ?? false,
  );
  const [headsUpEnabled, setHeadsUpEnabledState] = useState(
    () => getHeadsUpEnabled?.() ?? false,
  );
  const insets = useSafeAreaInsets();
  const isNativeSupported = Boolean(isPersistentAlarmSupported?.());
  const isNativePersistent = isNativeSupported && alarmMode === ALARM_MODES.persistent;
  const isRingingRef = useRef(false);
  const soundVolumeRef = useRef(soundVolume);
  soundVolumeRef.current = soundVolume;
  const shadeDispatchedRef = useRef(false);

  const stopForegroundAlert = () => {
    if (isRingingRef.current) {
      isRingingRef.current = false;
      Vibration?.cancel?.();
      stopNativeForegroundAlarm?.();
    }
    cancelNativePersistentAlarm?.();
  };

  useEffect(() => {
    hydrateNotificationSettings?.().then((settings) => {
      if (!settings) return;
      if (settings.alarmMode) setAlarmModeState(settings.alarmMode);
      if (typeof settings.soundVolume === "number") setSoundVolumeState(settings.soundVolume);
      if (typeof settings.vibrationEnabled === "boolean") {
        setVibrationEnabledState(settings.vibrationEnabled);
      }
      if (typeof settings.headsUpEnabled === "boolean") {
        setHeadsUpEnabledState(settings.headsUpEnabled);
      }
    });
    const unsubscribeMode = subscribeAlarmMode?.((nextMode) => {
      setAlarmModeState(nextMode);
      if (nextMode !== ALARM_MODES.persistent) {
        stopForegroundAlert();
      }
    });
    const unsubscribeVolume = subscribeSoundVolume?.((nextVolume) => {
      setSoundVolumeState(nextVolume);
    });
    const unsubscribeVibration = subscribeVibrationEnabled?.((nextEnabled) => {
      setVibrationEnabledState(nextEnabled);
      if (!nextEnabled) {
        Vibration?.cancel?.();
      }
    });
    const unsubscribeHeadsUp = subscribeHeadsUpEnabled?.((nextEnabled) => {
      setHeadsUpEnabledState(nextEnabled);
    });
    const appStateSubscription = AppState?.addEventListener?.("change", (state) => {
      if (state === "active" && !isRingingRef.current) {
        // Entering the app silences any background insistent OS alarm without cutting an active foreground alarm.
        cancelNativePersistentAlarm?.();
      }
    });
    cancelNativePersistentAlarm?.();

    return () => {
      unsubscribeMode?.();
      unsubscribeVolume?.();
      unsubscribeVibration?.();
      unsubscribeHeadsUp?.();
      appStateSubscription?.remove?.();
    };
  }, []);

  useEffect(() => {
    if (typeof __DEV__ === "undefined" || __DEV__) {
      console.warn("[FCM_DIAG]", "PushNotifications mounted");
    }

    return startFcm({
      onForegroundMessage: (nextMessage) => {
        if (nextMessage.notification?.title || nextMessage.data?.title) {
          // Always replace with the latest incoming alarm (no stacking).
          setMessage(nextMessage);
        }
      },
      onNotificationOpen: (nextMessage, refresh) => {
        stopForegroundAlert();
        setMessage(null);
        openNotification(nextMessage, refresh);
      },
      onSessionEnd: () => {
        stopForegroundAlert();
        setMessage(null);
        clearPendingNotification();
      },
    });
  }, []);

  useEffect(() => {
    if (!isRingingRef.current || !isNativePersistent) return;
    if (soundVolume <= 0) {
      stopNativeForegroundAlarm?.();
    }
  }, [soundVolume, isNativePersistent]);

  useEffect(() => {
    if (!message) {
      if (shadeDispatchedRef.current) {
        shadeDispatchedRef.current = false;
        return undefined;
      }
      stopForegroundAlert();
      return undefined;
    }

    if (!isNativeSupported) {
      const timer = setTimeout(() => setMessage(null), BANNER_AUTO_DISMISS_MS);
      return () => clearTimeout(timer);
    }

    const title = message.notification?.title ?? message.data?.title ?? "ON-ETA 알림";
    const body = message.notification?.body ?? message.data?.body ?? "";
    const activeVolume = soundVolumeRef.current;

    if (!isNativePersistent) {
      if (activeVolume > 0) {
        playNativeForegroundNotificationSound?.();
      }
      if (vibrationEnabled) {
        if (Platform?.OS === "android") {
          Vibration?.vibrate?.(ANDROID_SINGLE_VIBRATION_PATTERN);
        } else if (Platform?.OS === "ios") {
          Vibration?.vibrate?.();
        }
      }
      if (!headsUpEnabled) {
        setMessage(null);
        return undefined;
      }
      const timer = setTimeout(() => setMessage(null), BANNER_AUTO_DISMISS_MS);
      return () => clearTimeout(timer);
    }

    // Native persistent alarm mode: keep sound, vibration, and heads-up active until tapped or dismissed.
    if (!headsUpEnabled) {
      if (Platform?.OS === "android") {
        const shadePayload = {
          ...(message.data ?? {}),
          ...(message.messageId ? { "google.message_id": String(message.messageId) } : {}),
        };
        shadeDispatchedRef.current = true;
        showNativeForegroundShadeAlarm?.(title, body, shadePayload);
        setMessage(null);
      } else {
        if (activeVolume > 0) {
          playNativeForegroundNotificationSound?.();
        }
        if (vibrationEnabled) {
          Vibration?.vibrate?.();
        }
        setMessage(null);
      }
      return undefined;
    }

    isRingingRef.current = true;
    if (activeVolume > 0) {
      startNativeForegroundAlarm?.();
    } else {
      stopNativeForegroundAlarm?.();
    }

    let iosVibrationTimer = null;
    if (vibrationEnabled) {
      if (Platform?.OS === "android") {
        Vibration?.vibrate?.(ANDROID_VIBRATION_PATTERN, true);
      } else if (Platform?.OS === "ios") {
        Vibration?.vibrate?.();
        iosVibrationTimer = setInterval(() => {
          Vibration?.vibrate?.();
        }, IOS_VIBRATION_INTERVAL_MS);
      }
    } else {
      Vibration?.cancel?.();
    }

    return () => {
      if (iosVibrationTimer) clearInterval(iosVibrationTimer);
      Vibration?.cancel?.();
      stopNativeForegroundAlarm?.();
      isRingingRef.current = false;
    };
  }, [message, isNativeSupported, isNativePersistent, vibrationEnabled, headsUpEnabled]);

  if (!message) return null;
  if (isNativeSupported && !headsUpEnabled) return null;

  const title = message.notification?.title ?? message.data?.title;
  const body = message.notification?.body ?? message.data?.body;

  const handleOpen = () => {
    stopForegroundAlert();
    setMessage(null);
    openNotification(message);
  };

  const handleDismiss = () => {
    stopForegroundAlert();
    setMessage(null);
  };

  if (isNativePersistent) {
    return (
      <View pointerEvents="box-none" style={[styles.overlay, { top: insets.top + 8 }]}>
        <View accessibilityLiveRegion="assertive" style={[styles.banner, styles.alarmBanner]}>
          <View style={styles.alarmHeaderRow}>
            <View style={styles.alarmIconWrap}>
              <BellIcon width={24} height={24} />
            </View>
            <View style={styles.copy}>
              <Text numberOfLines={2} style={styles.title}>{title}</Text>
              {body ? <Text numberOfLines={3} style={styles.body}>{body}</Text> : null}
            </View>
          </View>
          <View style={styles.alarmActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="알람 끄기"
              onPress={handleDismiss}
              style={[styles.alarmButton, styles.alarmDismissButton]}
            >
              <Text style={styles.alarmDismissText}>알람 끄기</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${title}. 알림 열기`}
              onPress={handleOpen}
              style={[styles.alarmButton, styles.alarmOpenButton]}
            >
              <Text style={styles.alarmOpenText}>확인하기</Text>
            </Pressable>
          </View>
        </View>
      </View>
    );
  }

  return (
    <View pointerEvents="box-none" style={[styles.overlay, { top: insets.top + 8 }]}>
      <View accessibilityLiveRegion="polite" style={styles.banner}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${title}. 알림 열기`}
          onPress={handleOpen}
          style={styles.content}
        >
          <BellIcon width={24} height={24} />
          <View style={styles.copy}>
            <Text numberOfLines={2} style={styles.title}>{title}</Text>
            {body ? <Text numberOfLines={2} style={styles.body}>{body}</Text> : null}
          </View>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="알림 닫기"
          onPress={handleDismiss}
          style={styles.dismiss}
        >
          <Text style={styles.close}>×</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { position: "absolute", left: 12, right: 12, zIndex: 100, alignItems: "center" },
  banner: {
    width: "100%", maxWidth: 560, flexDirection: "row", alignItems: "center",
    backgroundColor: "#FFFFFF", borderColor: "#C8D4CD", borderWidth: 1, borderRadius: 8,
    elevation: 6, shadowColor: "#000000", shadowOpacity: 0.12,
    shadowOffset: { width: 0, height: 2 }, shadowRadius: 6,
  },
  alarmBanner: {
    flexDirection: "column",
    alignItems: "stretch",
    padding: 14,
    gap: 12,
    borderRadius: 12,
    borderColor: "#14C871",
    borderWidth: 1.5,
  },
  alarmHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  alarmIconWrap: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "#E8FBF1",
    alignItems: "center",
    justifyContent: "center",
  },
  alarmActions: {
    flexDirection: "row",
    gap: 8,
  },
  alarmButton: {
    flex: 1,
    minHeight: 40,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  alarmDismissButton: {
    backgroundColor: "#EFF3F6",
  },
  alarmOpenButton: {
    backgroundColor: "#14C871",
  },
  alarmDismissText: {
    color: "#34383B",
    fontSize: 14,
    fontWeight: "600",
  },
  alarmOpenText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "600",
  },
  content: { flex: 1, flexDirection: "row", alignItems: "center", padding: 14, gap: 12 },
  copy: { flex: 1, minWidth: 0 },
  title: { color: "#202825", fontSize: 14, fontWeight: "600" },
  body: { color: "#59645F", fontSize: 13, lineHeight: 18, marginTop: 4 },
  dismiss: { width: 44, minHeight: 48, alignItems: "center", justifyContent: "center" },
  close: { fontSize: 24, color: "#59645F" },
});
