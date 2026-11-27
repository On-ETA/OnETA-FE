import AsyncStorage from "@react-native-async-storage/async-storage";
import { NativeModules, Platform } from "react-native";

export const ALARM_MODES = {
  default: "default",
  persistent: "persistent",
};

export const ALARM_MODE_STORAGE_KEY = "oneta.notifications.alarmMode.v1";
export const SOUND_VOLUME_STORAGE_KEY = "oneta.notifications.soundVolume.v1";
export const VIBRATION_ENABLED_STORAGE_KEY = "oneta.notifications.vibrationEnabled.v1";
export const HEADS_UP_STORAGE_KEY = "oneta.notifications.headsUpEnabled.v1";
export const DEFAULT_REMINDER_STORAGE_KEY = "oneta.notifications.defaultReminderOffsets.v1";
export const DEFAULT_SOUND_VOLUME = 0;

export const DEFAULT_REMINDER_OPTIONS = [
  { minutes: 1, label: "1분 전" },
  { minutes: 3, label: "3분 전" },
  { minutes: 5, label: "5분 전" },
  { minutes: 10, label: "10분 전" },
  { minutes: 15, label: "15분 전" },
  { minutes: 30, label: "30분 전" },
  { minutes: 60, label: "1시간 전" },
];

const VALID_REMINDER_MINUTES = new Set(DEFAULT_REMINDER_OPTIONS.map((opt) => opt.minutes));
const FALLBACK_DEFAULT_REMINDERS = [1];

let currentAlarmMode = ALARM_MODES.default;
let isAlarmModeHydrated = false;
let hydrateAlarmModePromise = null;
let alarmModeVersion = 0;
const alarmModeListeners = new Set();

let currentSoundVolume = DEFAULT_SOUND_VOLUME;
let isSoundVolumeHydrated = false;
let hydrateSoundVolumePromise = null;
let soundVolumeVersion = 0;
const soundVolumeListeners = new Set();

let currentVibrationEnabled = false;
let isVibrationHydrated = false;
let hydrateVibrationPromise = null;
let vibrationVersion = 0;
const vibrationListeners = new Set();

let currentHeadsUpEnabled = false;
let isHeadsUpHydrated = false;
let hydrateHeadsUpPromise = null;
let headsUpVersion = 0;
const headsUpListeners = new Set();

let currentDefaultReminders = [...FALLBACK_DEFAULT_REMINDERS];
let isRemindersHydrated = false;
let hydrateRemindersPromise = null;
let remindersVersion = 0;
const reminderListeners = new Set();

function normalizeAlarmMode(value) {
  return value === ALARM_MODES.persistent
    ? ALARM_MODES.persistent
    : ALARM_MODES.default;
}

export function normalizeSoundVolume(value) {
  if (value === null || value === undefined || value === "") {
    return DEFAULT_SOUND_VOLUME;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return DEFAULT_SOUND_VOLUME;
  }
  const clamped = Math.min(1, Math.max(0, parsed));
  return Math.round(clamped * 100) / 100;
}

function normalizeBooleanDefaultFalse(value) {
  if (value === true || value === "true" || value === "1") {
    return true;
  }
  return false;
}

export function normalizeReminderOffsets(values) {
  const list = Array.isArray(values) ? values : [];
  const normalized = [...new Set(
    list
      .map((item) => Number(item))
      .filter((minute) => Number.isFinite(minute) && VALID_REMINDER_MINUTES.has(minute)),
  )].sort((a, b) => a - b);

  return normalized.length > 0 ? normalized : [...FALLBACK_DEFAULT_REMINDERS];
}

function getNativeAlarmModule() {
  if (Platform?.OS === "android") {
    return NativeModules?.OnetaAlarm ?? null;
  }
  if (Platform?.OS === "ios") {
    return NativeModules?.OnetaIosAlarm ?? null;
  }
  return null;
}

function syncNativeAlarmMode(mode) {
  try {
    getNativeAlarmModule()?.setAlarmMode?.(mode);
  } catch {
    // Native module may be absent in Expo Go / web / test environments.
  }
}

function syncNativeSoundVolume(volume) {
  try {
    getNativeAlarmModule()?.setSoundVolume?.(volume);
  } catch {
    // Native module may be absent in Expo Go / web / test environments.
  }
}

function syncNativeVibrationEnabled(enabled) {
  try {
    getNativeAlarmModule()?.setVibrationEnabled?.(Boolean(enabled));
  } catch {
    // Native module may be absent in Expo Go / web / test environments.
  }
}

function syncNativeHeadsUpEnabled(enabled) {
  try {
    getNativeAlarmModule()?.setHeadsUpEnabled?.(Boolean(enabled));
  } catch {
    // Native module may be absent in Expo Go / web / test environments.
  }
}

export function isPersistentAlarmSupported() {
  return Platform?.OS === "android" || Platform?.OS === "ios";
}

export function getAlarmMode() {
  return currentAlarmMode;
}

export function subscribeAlarmMode(listener) {
  if (typeof listener !== "function") return () => {};
  alarmModeListeners.add(listener);
  return () => {
    alarmModeListeners.delete(listener);
  };
}

export async function hydrateAlarmMode() {
  if (!isPersistentAlarmSupported()) {
    isAlarmModeHydrated = true;
    return ALARM_MODES.default;
  }
  if (isAlarmModeHydrated) {
    return currentAlarmMode;
  }
  if (!hydrateAlarmModePromise) {
    const startVersion = alarmModeVersion;
    hydrateAlarmModePromise = (async () => {
      try {
        const stored = await AsyncStorage?.getItem?.(ALARM_MODE_STORAGE_KEY);
        if (alarmModeVersion !== startVersion) return currentAlarmMode;
        const resolved = normalizeAlarmMode(stored);
        currentAlarmMode = resolved;
        syncNativeAlarmMode(resolved);
        alarmModeListeners.forEach((listener) => listener(resolved));
      } catch {
        // Keep default mode on storage errors.
      } finally {
        isAlarmModeHydrated = true;
        hydrateAlarmModePromise = null;
      }
      return currentAlarmMode;
    })();
  }
  return hydrateAlarmModePromise;
}

export async function setAlarmMode(nextMode) {
  const normalized = normalizeAlarmMode(nextMode);
  alarmModeVersion += 1;
  currentAlarmMode = normalized;
  isAlarmModeHydrated = true;
  syncNativeAlarmMode(normalized);
  alarmModeListeners.forEach((listener) => listener(normalized));

  if (normalized !== ALARM_MODES.persistent) {
    cancelNativePersistentAlarm();
  }

  try {
    await AsyncStorage?.setItem?.(ALARM_MODE_STORAGE_KEY, normalized);
  } catch {
    // Ignore storage write errors after syncing in-memory & native state.
  }
  return normalized;
}

export function getSoundVolume() {
  return currentSoundVolume;
}

export function subscribeSoundVolume(listener) {
  if (typeof listener !== "function") return () => {};
  soundVolumeListeners.add(listener);
  return () => {
    soundVolumeListeners.delete(listener);
  };
}

export async function hydrateSoundVolume() {
  if (!isPersistentAlarmSupported()) {
    isSoundVolumeHydrated = true;
    return DEFAULT_SOUND_VOLUME;
  }
  if (isSoundVolumeHydrated) {
    return currentSoundVolume;
  }
  if (!hydrateSoundVolumePromise) {
    const startVersion = soundVolumeVersion;
    hydrateSoundVolumePromise = (async () => {
      try {
        const stored = await AsyncStorage?.getItem?.(SOUND_VOLUME_STORAGE_KEY);
        if (soundVolumeVersion !== startVersion) return currentSoundVolume;
        const resolved = normalizeSoundVolume(stored);
        currentSoundVolume = resolved;
        syncNativeSoundVolume(resolved);
        soundVolumeListeners.forEach((listener) => listener(resolved));
      } catch {
        // Keep default sound volume on storage errors.
      } finally {
        isSoundVolumeHydrated = true;
        hydrateSoundVolumePromise = null;
      }
      return currentSoundVolume;
    })();
  }
  return hydrateSoundVolumePromise;
}

export async function setSoundVolume(nextVolume) {
  const normalized = normalizeSoundVolume(nextVolume);
  soundVolumeVersion += 1;
  currentSoundVolume = normalized;
  isSoundVolumeHydrated = true;
  syncNativeSoundVolume(normalized);
  soundVolumeListeners.forEach((listener) => listener(normalized));

  try {
    await AsyncStorage?.setItem?.(SOUND_VOLUME_STORAGE_KEY, String(normalized));
  } catch {
    // Ignore storage write errors after syncing in-memory & native state.
  }
  return normalized;
}

export function getVibrationEnabled() {
  return currentVibrationEnabled;
}

export function subscribeVibrationEnabled(listener) {
  if (typeof listener !== "function") return () => {};
  vibrationListeners.add(listener);
  return () => {
    vibrationListeners.delete(listener);
  };
}

export async function hydrateVibrationEnabled() {
  if (!isPersistentAlarmSupported()) {
    isVibrationHydrated = true;
    return false;
  }
  if (isVibrationHydrated) {
    return currentVibrationEnabled;
  }
  if (!hydrateVibrationPromise) {
    const startVersion = vibrationVersion;
    hydrateVibrationPromise = (async () => {
      try {
        const stored = await AsyncStorage?.getItem?.(VIBRATION_ENABLED_STORAGE_KEY);
        if (vibrationVersion !== startVersion) return currentVibrationEnabled;
        const resolved = normalizeBooleanDefaultFalse(stored);
        currentVibrationEnabled = resolved;
        syncNativeVibrationEnabled(resolved);
        vibrationListeners.forEach((listener) => listener(resolved));
      } catch {
        // Keep default vibration value on storage errors.
      } finally {
        isVibrationHydrated = true;
        hydrateVibrationPromise = null;
      }
      return currentVibrationEnabled;
    })();
  }
  return hydrateVibrationPromise;
}

export async function setVibrationEnabled(enabled) {
  const normalized = Boolean(enabled);
  vibrationVersion += 1;
  currentVibrationEnabled = normalized;
  isVibrationHydrated = true;
  syncNativeVibrationEnabled(normalized);
  vibrationListeners.forEach((listener) => listener(normalized));

  try {
    await AsyncStorage?.setItem?.(VIBRATION_ENABLED_STORAGE_KEY, normalized ? "true" : "false");
  } catch {
    // Ignore storage write errors after syncing in-memory & native state.
  }
  return normalized;
}

export function getHeadsUpEnabled() {
  return currentHeadsUpEnabled;
}

export function subscribeHeadsUpEnabled(listener) {
  if (typeof listener !== "function") return () => {};
  headsUpListeners.add(listener);
  return () => {
    headsUpListeners.delete(listener);
  };
}

export async function hydrateHeadsUpEnabled() {
  if (!isPersistentAlarmSupported()) {
    isHeadsUpHydrated = true;
    return false;
  }
  if (isHeadsUpHydrated) {
    return currentHeadsUpEnabled;
  }
  if (!hydrateHeadsUpPromise) {
    const startVersion = headsUpVersion;
    hydrateHeadsUpPromise = (async () => {
      try {
        const stored = await AsyncStorage?.getItem?.(HEADS_UP_STORAGE_KEY);
        if (headsUpVersion !== startVersion) return currentHeadsUpEnabled;
        const resolved = normalizeBooleanDefaultFalse(stored);
        currentHeadsUpEnabled = resolved;
        syncNativeHeadsUpEnabled(resolved);
        headsUpListeners.forEach((listener) => listener(resolved));
      } catch {
        // Keep default heads-up value on storage errors.
      } finally {
        isHeadsUpHydrated = true;
        hydrateHeadsUpPromise = null;
      }
      return currentHeadsUpEnabled;
    })();
  }
  return hydrateHeadsUpPromise;
}

export async function setHeadsUpEnabled(enabled) {
  const normalized = Boolean(enabled);
  headsUpVersion += 1;
  currentHeadsUpEnabled = normalized;
  isHeadsUpHydrated = true;
  syncNativeHeadsUpEnabled(normalized);
  headsUpListeners.forEach((listener) => listener(normalized));

  try {
    await AsyncStorage?.setItem?.(HEADS_UP_STORAGE_KEY, normalized ? "true" : "false");
  } catch {
    // Ignore storage write errors after syncing in-memory & native state.
  }
  return normalized;
}

export function getDefaultReminderOffsets() {
  return [...currentDefaultReminders];
}

export function subscribeDefaultReminderOffsets(listener) {
  if (typeof listener !== "function") return () => {};
  reminderListeners.add(listener);
  return () => {
    reminderListeners.delete(listener);
  };
}

export async function hydrateDefaultReminderOffsets() {
  if (isRemindersHydrated) {
    return getDefaultReminderOffsets();
  }
  if (!hydrateRemindersPromise) {
    const startVersion = remindersVersion;
    hydrateRemindersPromise = (async () => {
      try {
        const stored = await AsyncStorage?.getItem?.(DEFAULT_REMINDER_STORAGE_KEY);
        if (remindersVersion !== startVersion) return getDefaultReminderOffsets();
        if (stored) {
          const parsed = JSON.parse(stored);
          currentDefaultReminders = normalizeReminderOffsets(parsed);
          reminderListeners.forEach((listener) => listener(getDefaultReminderOffsets()));
        }
      } catch {
        // Keep fallback default reminders on parse/storage errors.
      } finally {
        isRemindersHydrated = true;
        hydrateRemindersPromise = null;
      }
      return getDefaultReminderOffsets();
    })();
  }
  return hydrateRemindersPromise;
}

export async function setDefaultReminderOffsets(nextOffsets) {
  const normalized = normalizeReminderOffsets(nextOffsets);
  remindersVersion += 1;
  currentDefaultReminders = normalized;
  isRemindersHydrated = true;
  reminderListeners.forEach((listener) => listener(getDefaultReminderOffsets()));

  try {
    await AsyncStorage?.setItem?.(DEFAULT_REMINDER_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore storage write errors after updating in-memory state.
  }
  return getDefaultReminderOffsets();
}

export async function hydrateNotificationSettings() {
  await Promise.all([
    hydrateAlarmMode(),
    hydrateSoundVolume(),
    hydrateVibrationEnabled(),
    hydrateHeadsUpEnabled(),
    hydrateDefaultReminderOffsets(),
  ]);
  return {
    alarmMode: getAlarmMode(),
    soundVolume: getSoundVolume(),
    vibrationEnabled: getVibrationEnabled(),
    headsUpEnabled: getHeadsUpEnabled(),
    defaultReminderOffsets: getDefaultReminderOffsets(),
  };
}

export function startNativeForegroundAlarm() {
  if (!isPersistentAlarmSupported()) return;
  try {
    getNativeAlarmModule()?.startForegroundAlarm?.();
  } catch {
    // Ignore when native module is unavailable.
  }
}

export function playNativeForegroundNotificationSound() {
  if (!isPersistentAlarmSupported()) return;
  try {
    getNativeAlarmModule()?.playForegroundNotificationSound?.();
  } catch {
    // Ignore when native module is unavailable.
  }
}

export function showNativeForegroundShadeAlarm(title, body, data = null) {
  if (!isPersistentAlarmSupported()) return;
  try {
    const payload = data && typeof data === "object" ? data : null;
    getNativeAlarmModule()?.showForegroundShadeAlarm?.(
      String(title ?? ""),
      String(body ?? ""),
      payload,
    );
  } catch {
    // Ignore when native module is unavailable.
  }
}

export function stopNativeForegroundAlarm() {
  if (!isPersistentAlarmSupported()) return;
  try {
    getNativeAlarmModule()?.stopForegroundAlarm?.();
  } catch {
    // Ignore when native module is unavailable.
  }
}

export function cancelNativePersistentAlarm() {
  if (!isPersistentAlarmSupported()) return;
  try {
    getNativeAlarmModule()?.cancelAlarm?.();
  } catch {
    // Ignore when native module is unavailable.
  }
}
