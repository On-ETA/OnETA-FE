import React, { useEffect, useRef, useState } from "react";
import {
  Alert,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import BackIcon from "../../assets/images/L.svg";
import { AppScreen, Header } from "../components";
import {
  ALARM_MODES,
  DEFAULT_REMINDER_OPTIONS,
  DEFAULT_SOUND_VOLUME,
  getAlarmMode,
  getDefaultReminderOffsets,
  getHeadsUpEnabled,
  getSoundVolume,
  getVibrationEnabled,
  hydrateNotificationSettings,
  setAlarmMode,
  setDefaultReminderOffsets,
  setHeadsUpEnabled,
  setSoundVolume,
  setVibrationEnabled,
  subscribeAlarmMode,
  subscribeDefaultReminderOffsets,
  subscribeHeadsUpEnabled,
  subscribeSoundVolume,
  subscribeVibrationEnabled,
} from "../notifications/alarmMode";
import { colors, typography } from "../theme";

const minimumReminderMessage = "출발 전 알림 시간을 하나 이상 선택해 주세요.";

function clampVolume(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return DEFAULT_SOUND_VOLUME ?? 0;
  return Math.round(Math.min(1, Math.max(0, num)) * 100) / 100;
}

function SettingToggleSwitch({ checked, label, onPress }) {
  const handleKeyDown = (event) => {
    if (event.key !== " ") return;
    event.preventDefault();
    if (!event.repeat) onPress();
  };

  return (
    <Pressable
      accessibilityLabel={`${label} ${checked ? "끄기" : "켜기"}`}
      accessibilityRole="switch"
      accessibilityState={{ checked }}
      aria-checked={checked}
      hitSlop={8}
      onKeyDown={Platform.OS === "web" ? handleKeyDown : undefined}
      onPress={onPress}
      style={[styles.switchTrack, checked && styles.switchTrackOn]}
    >
      <View style={[styles.switchThumb, checked && styles.switchThumbOn]} />
    </Pressable>
  );
}

function VolumeSliderBar({ onChange, onLayoutTrack, panHandlers, value }) {
  const normalized = clampVolume(value);
  const percent = Math.round(normalized * 100);

  const handleAccessibilityAction = (event) => {
    const actionName = event?.nativeEvent?.actionName;
    if (actionName === "increment") {
      onChange?.(clampVolume(normalized + 0.05));
    } else if (actionName === "decrement") {
      onChange?.(clampVolume(normalized - 0.05));
    }
  };

  return (
    <View style={styles.volumeRow}>
      <View style={styles.volumeHeader}>
        <View style={styles.settingCopy}>
          <Text style={styles.settingLabel}>소리</Text>
          <Text style={styles.settingDescription}>
            알림 소리의 크기를 조절합니다. 0%로 설정하면 무음으로 동작합니다.
          </Text>
        </View>
        <View style={[styles.volumeBadge, percent === 0 && styles.volumeBadgeMuted]}>
          <Text style={[styles.volumeBadgeText, percent === 0 && styles.volumeBadgeTextMuted]}>
            {percent === 0 ? "무음" : `${percent}%`}
          </Text>
        </View>
      </View>

      <View
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        accessibilityLabel="소리 크기"
        accessibilityRole="adjustable"
        accessibilityValue={{ min: 0, max: 100, now: percent }}
        onAccessibilityAction={handleAccessibilityAction}
        onLayout={onLayoutTrack}
        onValueChange={(nextValue) => onChange?.(clampVolume(nextValue))}
        style={styles.sliderTouchArea}
        {...(panHandlers ?? {})}
      >
        <View pointerEvents="none" style={styles.sliderTrack}>
          <View style={[styles.sliderFill, { width: `${percent}%` }]} />
        </View>
        <View
          pointerEvents="none"
          style={[
            styles.sliderThumb,
            { left: `${percent}%` },
          ]}
        />
      </View>

      <View style={styles.sliderScaleRow}>
        <Text style={styles.sliderScaleText}>무음</Text>
        <Text style={styles.sliderScaleText}>100%</Text>
      </View>
    </View>
  );
}

function formatReminderLabel(minutes) {
  const matched = DEFAULT_REMINDER_OPTIONS.find((item) => item.minutes === minutes);
  return matched ? matched.label : `${minutes}분 전`;
}

export function NotificationSettingsScreen({ onBackPress }) {
  const isNativePlatform = Platform?.OS === "android" || Platform?.OS === "ios";
  const [soundVolume, setSoundVolumeState] = useState(
    () => getSoundVolume?.() ?? DEFAULT_SOUND_VOLUME ?? 0,
  );
  const [vibrationEnabled, setVibrationState] = useState(
    () => getVibrationEnabled?.() ?? false,
  );
  const [headsUpEnabled, setHeadsUpState] = useState(
    () => getHeadsUpEnabled?.() ?? false,
  );
  const [alarmMode, setAlarmModeState] = useState(
    () => getAlarmMode?.() ?? ALARM_MODES?.default ?? "default",
  );
  const [defaultReminders, setDefaultRemindersState] = useState(
    () => getDefaultReminderOffsets?.() ?? [1],
  );
  const [blockedReminder, setBlockedReminder] = useState(null);
  const [isDraggingVolume, setIsDraggingVolume] = useState(false);

  const volumeTrackWidthRef = useRef(0);
  const volumeDragStartXRef = useRef(0);
  const handleChangeSoundVolume = (nextVolume) => {
    const normalized = clampVolume(nextVolume);
    setSoundVolumeState(normalized);
    setSoundVolume?.(normalized);
  };
  const onVolumeChangeRef = useRef(handleChangeSoundVolume);
  onVolumeChangeRef.current = handleChangeSoundVolume;

  const updateVolumeFromTrackX = (x) => {
    const width = volumeTrackWidthRef.current;
    if (!Number.isFinite(width) || width <= 0) return;
    const ratio = Math.min(1, Math.max(0, x / width));
    onVolumeChangeRef.current?.(Math.round(ratio * 100) / 100);
  };

  const volumePanResponderRef = useRef(
    PanResponder?.create
      ? PanResponder.create({
          onStartShouldSetPanResponder: () => true,
          onMoveShouldSetPanResponder: () => true,
          onPanResponderTerminationRequest: () => false,
          onPanResponderGrant: (event) => {
            setIsDraggingVolume(true);
            const locationX = Number(event?.nativeEvent?.locationX);
            if (Number.isFinite(locationX)) {
              volumeDragStartXRef.current = locationX;
              updateVolumeFromTrackX(locationX);
            }
          },
          onPanResponderMove: (_event, gestureState) => {
            const dx = Number(gestureState?.dx ?? 0);
            updateVolumeFromTrackX(volumeDragStartXRef.current + dx);
          },
          onPanResponderRelease: () => {
            setIsDraggingVolume(false);
          },
          onPanResponderTerminate: () => {
            setIsDraggingVolume(false);
          },
        })
      : { panHandlers: {} },
  );

  const isPersistentEnabled = alarmMode === (ALARM_MODES?.persistent ?? "persistent");

  useEffect(() => {
    let isActive = true;
    hydrateNotificationSettings?.().then((settings) => {
      if (!isActive || !settings) return;
      if (typeof settings.soundVolume === "number") setSoundVolumeState(settings.soundVolume);
      if (typeof settings.vibrationEnabled === "boolean") {
        setVibrationState(settings.vibrationEnabled);
      }
      if (typeof settings.headsUpEnabled === "boolean") setHeadsUpState(settings.headsUpEnabled);
      if (settings.alarmMode) setAlarmModeState(settings.alarmMode);
      if (Array.isArray(settings.defaultReminderOffsets)) {
        setDefaultRemindersState(settings.defaultReminderOffsets);
      }
    });

    const unsubVolume = subscribeSoundVolume?.((nextVolume) => {
      if (isActive) setSoundVolumeState(nextVolume);
    });
    const unsubVibration = subscribeVibrationEnabled?.((nextEnabled) => {
      if (isActive) setVibrationState(nextEnabled);
    });
    const unsubHeadsUp = subscribeHeadsUpEnabled?.((nextEnabled) => {
      if (isActive) setHeadsUpState(nextEnabled);
    });
    const unsubAlarmMode = subscribeAlarmMode?.((nextMode) => {
      if (isActive) setAlarmModeState(nextMode);
    });
    const unsubReminders = subscribeDefaultReminderOffsets?.((nextOffsets) => {
      if (isActive) setDefaultRemindersState(nextOffsets);
    });

    return () => {
      isActive = false;
      unsubVolume?.();
      unsubVibration?.();
      unsubHeadsUp?.();
      unsubAlarmMode?.();
      unsubReminders?.();
    };
  }, []);

  const handleToggleVibration = () => {
    const nextEnabled = !vibrationEnabled;
    setVibrationState(nextEnabled);
    setVibrationEnabled?.(nextEnabled);
  };

  const handleToggleHeadsUp = () => {
    const nextEnabled = !headsUpEnabled;
    setHeadsUpState(nextEnabled);
    setHeadsUpEnabled?.(nextEnabled);
  };

  const handleTogglePersistent = () => {
    const nextMode = isPersistentEnabled
      ? (ALARM_MODES?.default ?? "default")
      : (ALARM_MODES?.persistent ?? "persistent");
    setAlarmModeState(nextMode);
    setAlarmMode?.(nextMode);
  };

  const handleToggleDefaultReminder = (minutes) => {
    const current = Array.isArray(defaultReminders) ? defaultReminders : [1];
    const exists = current.includes(minutes);
    const next = exists
      ? current.filter((value) => value !== minutes)
      : [...current, minutes].sort((a, b) => a - b);

    if (next.length === 0) {
      if (Platform.OS === "web") {
        setBlockedReminder(minutes);
      } else {
        Alert?.alert?.("알림 기본 설정", minimumReminderMessage);
      }
      return;
    }

    setBlockedReminder(null);
    setDefaultRemindersState(next);
    setDefaultReminderOffsets?.(next);
  };

  const selectedSummary = defaultReminders.map(formatReminderLabel).join(", ");

  return (
    <AppScreen>
      <View style={styles.container}>
        <Header
          topSpacerStyle={{ height: 0 }}
          type="back"
          title="알림 세부 설정"
          BackIcon={BackIcon}
          backButtonStyle={styles.backButton}
          backIconStyle={styles.backIcon}
          headerStyle={styles.headerBox}
          showRightPlaceholder={false}
          titleStyle={styles.headerTitle}
          onBackPress={onBackPress}
        />

        <ScrollView
          contentContainerStyle={styles.scrollContent}
          scrollEnabled={!isDraggingVolume}
          showsVerticalScrollIndicator
          style={styles.scroller}
        >
          {isNativePlatform ? (
            <View style={styles.sectionCard}>
              <Text style={styles.sectionTitle}>알림 방식</Text>

              <View style={styles.rowDivider}>
                <VolumeSliderBar
                  onChange={handleChangeSoundVolume}
                  onLayoutTrack={(event) => {
                    const width = Number(event?.nativeEvent?.layout?.width);
                    if (Number.isFinite(width) && width > 0) {
                      volumeTrackWidthRef.current = width;
                    }
                  }}
                  panHandlers={volumePanResponderRef.current?.panHandlers}
                  value={soundVolume}
                />
              </View>

              <View style={[styles.settingRow, styles.rowDivider]}>
                <View style={styles.settingCopy}>
                  <Text style={styles.settingLabel}>진동</Text>
                  <Text style={styles.settingDescription}>
                    알림이 도착할 때 기기 진동을 울립니다.
                  </Text>
                </View>
                <SettingToggleSwitch
                  checked={vibrationEnabled}
                  label="진동"
                  onPress={handleToggleVibration}
                />
              </View>

              <View style={[styles.settingRow, styles.rowDivider]}>
                <View style={styles.settingCopy}>
                  <Text style={styles.settingLabel}>화면에 띄우기</Text>
                  <Text style={styles.settingDescription}>
                    알림이 도착하면 화면 상단에 알림 배너를 띄웁니다.
                  </Text>
                </View>
                <SettingToggleSwitch
                  checked={headsUpEnabled}
                  label="화면에 띄우기"
                  onPress={handleToggleHeadsUp}
                />
              </View>

              <View style={styles.settingRow}>
                <View style={styles.settingCopy}>
                  <Text style={styles.settingLabel}>계속 울리기</Text>
                  <Text style={styles.settingDescription}>
                    켜두면 알림을 누르거나 알림을 지우기 전까지 설정한 소리, 진동, 화면에 띄우기가 계속 울립니다.
                  </Text>
                </View>
                <SettingToggleSwitch
                  checked={isPersistentEnabled}
                  label="계속 울리기"
                  onPress={handleTogglePersistent}
                />
              </View>
            </View>
          ) : null}

          <View style={styles.sectionCard}>
            <View style={styles.reminderHeader}>
              <Text style={styles.sectionTitle}>알림 기본 토글 설정</Text>
              <Text style={styles.sectionDescription}>
                새 일정이나 첫차·막차 알림을 등록할 때 기본으로 켜지는 출발 전 알림 시간입니다.
              </Text>
              <View style={styles.summaryPill}>
                <Text style={styles.summaryPillText}>{`현재 기본값: ${selectedSummary}`}</Text>
              </View>
            </View>

            {DEFAULT_REMINDER_OPTIONS.map((option, index) => {
              const isEnabled = defaultReminders.includes(option.minutes);
              return (
                <View
                  key={option.minutes}
                  style={index !== DEFAULT_REMINDER_OPTIONS.length - 1 && styles.rowDivider}
                >
                  <View style={styles.reminderRow}>
                    <Text style={styles.settingLabel}>{option.label}</Text>
                    <SettingToggleSwitch
                      checked={isEnabled}
                      label={option.label}
                      onPress={() => handleToggleDefaultReminder(option.minutes)}
                    />
                  </View>
                  {blockedReminder === option.minutes ? (
                    <Text accessibilityRole="alert" style={styles.reminderError}>
                      {minimumReminderMessage}
                    </Text>
                  ) : null}
                </View>
              );
            })}
          </View>
        </ScrollView>
      </View>
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.gray02,
  },
  headerBox: {
    height: 61,
    paddingHorizontal: 16,
    paddingVertical: 15,
    backgroundColor: colors.white,
    borderBottomWidth: 1,
    borderBottomColor: colors.gray03,
  },
  backButton: {
    width: 24,
    height: 24,
  },
  backIcon: {
    width: 11,
    height: 19,
  },
  headerTitle: {
    ...typography.head01Sb,
    color: colors.gray09,
  },
  scroller: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 32,
    gap: 14,
  },
  sectionCard: {
    width: "100%",
    alignSelf: "stretch",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.gray03,
    backgroundColor: colors.white,
    paddingHorizontal: 18,
    paddingTop: 18,
    paddingBottom: 6,
  },
  sectionTitle: {
    ...typography.body01Sb,
    color: colors.gray09,
    marginBottom: 4,
  },
  sectionDescription: {
    ...typography.caption01M,
    color: colors.gray06,
    lineHeight: 18,
  },
  reminderHeader: {
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.gray03,
    gap: 4,
  },
  summaryPill: {
    alignSelf: "flex-start",
    marginTop: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: colors.sub,
  },
  summaryPillText: {
    ...typography.caption01M,
    color: colors.gray09,
  },
  volumeRow: {
    paddingTop: 14,
    paddingBottom: 14,
    gap: 8,
  },
  volumeHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
  },
  volumeBadge: {
    minWidth: 48,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.sub,
  },
  volumeBadgeMuted: {
    backgroundColor: colors.gray03,
  },
  volumeBadgeText: {
    ...typography.caption01M,
    fontWeight: "700",
    color: colors.main,
  },
  volumeBadgeTextMuted: {
    color: colors.gray06,
  },
  sliderTouchArea: {
    height: 32,
    justifyContent: "center",
    position: "relative",
    marginHorizontal: 10,
  },
  sliderTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.gray03,
    overflow: "hidden",
  },
  sliderFill: {
    height: "100%",
    borderRadius: 3,
    backgroundColor: colors.main,
  },
  sliderThumb: {
    position: "absolute",
    top: 5,
    width: 22,
    height: 22,
    marginLeft: -11,
    borderRadius: 11,
    backgroundColor: colors.white,
    borderWidth: 2.5,
    borderColor: colors.main,
    shadowColor: "#000000",
    shadowOpacity: 0.14,
    shadowOffset: { width: 0, height: 1 },
    shadowRadius: 3,
    elevation: 2,
  },
  sliderScaleRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginHorizontal: 4,
  },
  sliderScaleText: {
    ...typography.caption01M,
    color: colors.gray05,
  },
  settingRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 16,
  },
  reminderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minHeight: 54,
    paddingVertical: 12,
  },
  reminderError: {
    ...typography.caption01M,
    color: colors.gray09,
    paddingBottom: 12,
  },
  rowDivider: {
    borderBottomWidth: 1,
    borderBottomColor: colors.gray03,
  },
  settingCopy: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  settingLabel: {
    ...typography.body02M,
    color: colors.gray09,
  },
  settingDescription: {
    ...typography.caption01M,
    color: colors.gray06,
    lineHeight: 17,
  },
  switchTrack: {
    width: 44,
    height: 26,
    borderRadius: 13,
    padding: 3,
    justifyContent: "center",
    backgroundColor: colors.gray04,
  },
  switchTrackOn: {
    backgroundColor: colors.main,
  },
  switchThumb: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: colors.white,
    transform: [{ translateX: 0 }],
  },
  switchThumbOn: {
    transform: [{ translateX: 18 }],
  },
});
