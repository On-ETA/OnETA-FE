import React, { useEffect, useState } from "react";
import { Alert, AppState, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import ArrowRightIcon from "../../../../assets/images/R_w.svg";
import ChangeIcon from "../../../../public/images/change.svg";
import CloseIcon from "../../../../public/images/close.svg";
import LoadIcon from "../../../../public/images/load.svg";
import SettingIcon from "../../../../public/images/setting.svg";
import TrashIcon from "../../../../assets/images/trash_g.svg";
import { RouteTimeline } from "../../../components/RouteTimeline";
import { colors, typography } from "../../../theme";
import { blurActiveElement } from "../../../utils/accessibility";
import { formatDurationMinutes } from "../../../utils/formatDuration";
import { getCorrectedRemainingMinutes } from "../../../utils/firstLastRouteSummary";

const PRE_DEPARTURE_ALARMS = [
  { key: "1", label: "1분 전" },
  { key: "3", label: "3분 전" },
  { key: "5", label: "5분 전" },
  { key: "10", label: "10분 전" },
  { key: "15", label: "15분 전" },
  { key: "30", label: "30분 전" },
  { key: "60", label: "1시간 전" },
];

const FIRST_TRANSIT = "FIRST_TRANSIT";
const LAST_TRANSIT = "LAST_TRANSIT";

function buildAlarmSettingsFromSummary(routeSummary) {
  const rawOffsets = Array.isArray(routeSummary?.reminderOffsetMinutes) && routeSummary.reminderOffsetMinutes.length > 0
    ? routeSummary.reminderOffsetMinutes
    : (Number.isFinite(Number(routeSummary?.preDepartureAlarmMinutes))
      ? [Number(routeSummary.preDepartureAlarmMinutes)]
      : [1]);
  const selected = new Set(rawOffsets.map((value) => String(Number(value))));
  return Object.fromEntries(
    PRE_DEPARTURE_ALARMS.map((alarm) => [alarm.key, selected.has(alarm.key)]),
  );
}

export function FirstLastRouteScreen({
  activeScheduleType = FIRST_TRANSIT,
  onScheduleTypeChange,
  onReminderOffsetsChange,
  onRouteDetailPress,
  onRouteDeletePress,
  onRouteSetupPress,
  onNightOnlyRouteSelect,
  routeSummary,
}) {
  const [isAlarmModalVisible, setIsAlarmModalVisible] = useState(false);
  const [isNightOnlyNoticeVisible, setIsNightOnlyNoticeVisible] = useState(false);
  const [isSavingAlarmSettings, setIsSavingAlarmSettings] = useState(false);
  const [currentTime, setCurrentTime] = useState(Date.now());

  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(Date.now()), 30_000);
    const subscription = AppState.addEventListener("change", state => {
      if (state === "active") setCurrentTime(Date.now());
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, []);

  useEffect(() => setCurrentTime(Date.now()), [routeSummary]);

  const isLastRouteActive = activeScheduleType === LAST_TRANSIT;
  const [alarmSettings, setAlarmSettings] = useState(() =>
    buildAlarmSettingsFromSummary(routeSummary),
  );
  const summaryReminderKey = Array.isArray(routeSummary?.reminderOffsetMinutes)
    ? routeSummary.reminderOffsetMinutes.join(",")
    : String(routeSummary?.preDepartureAlarmMinutes ?? "");
  useEffect(() => {
    setAlarmSettings(buildAlarmSettingsFromSummary(routeSummary));
  }, [routeSummary?.notificationId, activeScheduleType, summaryReminderKey]);
  const hasConfiguredRoute = Boolean(routeSummary);
  // Cached first/last summaries may keep the API status on the nested route
  // object, while freshly selected routes keep it on the summary itself.
  const isNightOnlyRoute = [
    routeSummary?.status,
    routeSummary?.route?.status,
    routeSummary?.route?.raw?.status,
  ].includes("NIGHT_ONLY") || routeSummary?.segments?.some(segment => segment.nightBus);
  const hasEstimatedDeparture = Number.isFinite(routeSummary?.estimatedDepartureTimestamp);
  const remainingMinutes = getCorrectedRemainingMinutes(routeSummary, currentTime);
  const enabledAlarmLabels = PRE_DEPARTURE_ALARMS
    .filter((alarm) => alarmSettings[alarm.key])
    .map((alarm) => alarm.label.replace(" 전", ""));
  const enabledAlarmText = enabledAlarmLabels.join(", ");

  const closeAlarmModal = () => {
    blurActiveElement();
    setIsAlarmModalVisible(false);
  };

  const closeNightOnlyNotice = () => setIsNightOnlyNoticeVisible(false);

  const toggleAlarm = async (alarmKey) => {
    if (isSavingAlarmSettings) return;
    const previousSettings = alarmSettings;
    const nextSettings = {
      ...previousSettings,
      [alarmKey]: !previousSettings[alarmKey],
    };
    const nextOffsets = PRE_DEPARTURE_ALARMS
      .filter((alarm) => nextSettings[alarm.key])
      .map((alarm) => Number(alarm.key))
      .sort((a, b) => a - b);

    if (nextOffsets.length === 0) {
      Alert.alert("알림 설정", "출발 전 알림 시간은 최소 1개 이상 선택해야 합니다.");
      return;
    }

    setAlarmSettings(nextSettings);
    if (!onReminderOffsetsChange) return;

    setIsSavingAlarmSettings(true);
    try {
      await onReminderOffsetsChange(nextOffsets);
    } catch (error) {
      setAlarmSettings(previousSettings);
      Alert.alert(
        "알림 설정 실패",
        error?.message ?? "미리 알림 설정 저장에 실패했습니다.",
      );
    } finally {
      setIsSavingAlarmSettings(false);
    }
  };

  const handleAlarmSettingPress = () => {
    blurActiveElement();

    if (!hasConfiguredRoute) {
      onRouteSetupPress?.();
      return;
    }

    if (isNightOnlyRoute) {
      setIsNightOnlyNoticeVisible(true);
      return;
    }

    setIsAlarmModalVisible(true);
  };

  return (
    <ScrollView
      contentContainerStyle={styles.homeBodyContent}
      showsVerticalScrollIndicator
      style={styles.homeBody}
    >
      <View style={styles.routeCard}>
        <View
          style={[
            styles.routeCardPanel,
            !hasConfiguredRoute && styles.emptyRouteCardPanel,
          ]}
        >
          <View style={styles.routeCardTop}>
            <View style={styles.routeTitleGroup}>
              <Text
                style={isLastRouteActive ? styles.routeTitleMuted : styles.routeTitle}
              >
                첫차
              </Text>
              <Pressable
                accessibilityLabel="첫차 막차 전환"
                accessibilityRole="button"
                hitSlop={8}
                onPress={() =>
                  onScheduleTypeChange?.(
                    isLastRouteActive ? FIRST_TRANSIT : LAST_TRANSIT,
                  )
                }
                style={styles.changeButton}
              >
                <ChangeIcon height={17} width={17} />
              </Pressable>
              <Text
                style={isLastRouteActive ? styles.routeTitle : styles.routeTitleMuted}
              >
                막차
              </Text>
            </View>
            {hasConfiguredRoute ? (
              <View style={styles.routeHeaderActions}>
                <Pressable
                  accessibilityRole="button"
                  onPress={onRouteSetupPress}
                  style={styles.resetButton}
                >
                  <LoadIcon height={17} width={17} />
                  <Text style={styles.resetText}>경로 재설정</Text>
                </Pressable>
                <Pressable
                  accessibilityLabel="경로 삭제"
                  accessibilityRole="button"
                  onPress={onRouteDeletePress}
                  style={styles.deleteButton}
                >
                  <TrashIcon height={20} width={20} />
                </Pressable>
              </View>
            ) : null}
          </View>

          <View style={styles.routeSectionDivider} />

          {hasConfiguredRoute ? (
            <>
              <View style={styles.summaryRow}>
                <View style={styles.summaryBlock}>
                  <Text style={[styles.summaryLabel, styles.summaryLabelLeft]}>남은 시간</Text>
                  <View style={styles.remainingGroup}>
                    <Text
                      numberOfLines={1}
                      style={styles.remainingNumber}
                    >
                      {formatDurationMinutes(remainingMinutes)}
                    </Text>
                  </View>
                </View>
                <View style={[styles.summaryBlock, styles.summaryBlockRight]}>
                  <Text style={styles.summaryLabel}>예상 출발 시간</Text>
                  <Text style={styles.departureTime}>
                    {hasEstimatedDeparture ? routeSummary.departureTime || "—" : "—"}
                  </Text>
                </View>
              </View>

              <View style={styles.routeDurationRow}>
                <Text style={styles.summaryLabel}>
                  {Number.isFinite(routeSummary.totalDurationMinutes) ? `총 ${formatDurationMinutes(routeSummary.totalDurationMinutes)}` : ""}
                </Text>
                <Text style={styles.summaryLabel}>
                  {`예상 도착 ${hasEstimatedDeparture ? routeSummary.arrivalTime || "—" : "—"}`}
                </Text>
              </View>
              <RouteTimeline
                segments={routeSummary.segments}
                formatDuration={formatDurationMinutes}
              />
            </>
          ) : (
            <View style={styles.emptyRouteState}>
              <Text style={styles.emptyRouteText}>
                버스 경로를 설정해보세요
              </Text>
            </View>
          )}
        </View>

        <Pressable
          accessibilityRole="button"
          onPress={hasConfiguredRoute ? onRouteDetailPress : onRouteSetupPress}
          style={styles.routeAction}
        >
          <Text style={styles.routeActionText}>
            {hasConfiguredRoute ? "경로 자세히 보기" : "경로 설정하기"}
          </Text>
          <ArrowRightIcon height={25} style={styles.routeActionIcon} width={25} />
        </Pressable>
      </View>

      <View style={styles.noticeBubble}>
        <Text style={styles.noticeText}>
          {hasConfiguredRoute
            ? `출발 ${enabledAlarmText || `${routeSummary.preDepartureAlarmMinutes || ""}분`} 전에 알려드릴게요!`
            : "출발 전 미리 알림을 설정할 수 있어요!"}
        </Text>
        <Pressable
          accessibilityLabel="출발 전 알림 설정"
          accessibilityRole="button"
          hitSlop={8}
          onPress={handleAlarmSettingPress}
          style={styles.noticeSettingButton}
        >
          <SettingIcon height={21} width={21} />
        </Pressable>
      </View>

      <Modal
        animationType="fade"
        onRequestClose={closeAlarmModal}
        transparent
        visible={isAlarmModalVisible}
      >
        <View style={styles.alarmModalOverlay}>
          <View style={styles.alarmModalCard}>
            <View style={styles.alarmModalHeader}>
              <Text style={styles.alarmModalTitle}>미리 알림 설정</Text>
              <Pressable
                accessibilityLabel="미리 알림 설정 닫기"
                accessibilityRole="button"
                hitSlop={10}
                onPress={closeAlarmModal}
                style={styles.alarmModalCloseButton}
              >
                <CloseIcon height={24} width={24} />
              </Pressable>
            </View>

            <View style={styles.alarmList}>
              {PRE_DEPARTURE_ALARMS.map((alarm) => {
                const isEnabled = alarmSettings[alarm.key];

                return (
                  <View key={alarm.key} style={styles.alarmRow}>
                    <Text style={styles.alarmLabel}>{alarm.label}</Text>
                    <Pressable
                      accessibilityLabel={`${alarm.label} 알림 ${
                        isEnabled ? "끄기" : "켜기"
                      }`}
                      accessibilityRole="switch"
                      accessibilityState={{ checked: isEnabled, disabled: isSavingAlarmSettings }}
                      disabled={isSavingAlarmSettings}
                      onPress={() => toggleAlarm(alarm.key)}
                      style={[
                        styles.alarmSwitch,
                        isEnabled && styles.alarmSwitchOn,
                      ]}
                    >
                      <View
                        style={[
                          styles.alarmSwitchThumb,
                          isEnabled && styles.alarmSwitchThumbOn,
                        ]}
                      />
                    </Pressable>
                  </View>
                );
              })}
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        animationType="fade"
        onRequestClose={closeNightOnlyNotice}
        transparent
        visible={isNightOnlyNoticeVisible}
      >
        <View style={styles.nightOnlyNoticeOverlay}>
          <View style={styles.nightOnlyNoticeCard}>
            <Text style={styles.nightOnlyNoticeTitle}>심야버스 경로 안내</Text>
            <Text style={styles.nightOnlyNoticeMessage}>
              이 경로는 심야버스로 이동 가능한 경로예요.{"\n"}
              첫차·막차 알림 대신 원하는 도착 시간을 기준으로 알림을 받아보시겠어요?
            </Text>
            <View style={styles.nightOnlyNoticeActions}>
              <Pressable
                accessibilityLabel="내 일정 알림 설정하기"
                accessibilityRole="button"
                onPress={() => {
                  closeNightOnlyNotice();
                  onNightOnlyRouteSelect?.(routeSummary.route, {
                    origin: routeSummary.originPlace,
                    destination: routeSummary.destinationPlace,
                    originPlace: routeSummary.originPlace,
                    destinationPlace: routeSummary.destinationPlace,
                  });
                }}
                style={styles.nightOnlyPrimaryButton}
              >
                <Text style={styles.nightOnlyPrimaryButtonText}>내 일정 알림 설정하기</Text>
              </Pressable>
              <Pressable
                accessibilityLabel="심야버스 안내 닫기"
                accessibilityRole="button"
                onPress={closeNightOnlyNotice}
                style={styles.nightOnlySecondaryButton}
              >
                <Text style={styles.nightOnlySecondaryButtonText}>닫기</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}




const styles = StyleSheet.create({
  homeBody: {
    flex: 1,
    width: "100%",
  },
  homeBodyContent: {
    alignItems: "center",
    paddingTop: 24,
    paddingHorizontal: 16,
    paddingBottom: 24,
  },
  routeCard: {
    width: "100%",
    alignSelf: "stretch",
    overflow: "hidden",
    borderRadius: 16,
    backgroundColor: colors.white,
    shadowColor: "#3D445E",
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.08,
    shadowRadius: 13,
    elevation: 2,
  },
  routeCardPanel: {
    paddingTop: 16,
    paddingHorizontal: 16,
    paddingBottom: 26,
    gap: 16,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    borderTopWidth: 1,
    borderRightWidth: 1,
    borderLeftWidth: 1,
    borderColor: colors.gray04,
    backgroundColor: colors.white,
  },
  emptyRouteCardPanel: {
    display: "flex",
    paddingBottom: 16,
    flexDirection: "column",
    alignItems: "flex-start",
    alignSelf: "stretch",
  },
  routeCardTop: {
    width: "100%",
    height: 34,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  routeHeaderActions: {
    height: 34,
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "stretch",
    gap: 8,
  },
  routeTitleGroup: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  routeTitle: {
    fontFamily: "SUIT",
    fontSize: 16,
    fontStyle: "normal",
    fontWeight: "600",
    lineHeight: 22.4,
    letterSpacing: -0.16,
    color: colors.gray08,
  },
  routeTitleMuted: {
    fontFamily: "SUIT",
    fontSize: 16,
    fontStyle: "normal",
    fontWeight: "600",
    lineHeight: 22.4,
    letterSpacing: -0.16,
    color: colors.gray05,
  },
  changeButton: {
    width: 18,
    height: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  resetButton: {
    display: "flex",
    paddingVertical: 6,
    paddingHorizontal: 12,
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 4,
    alignSelf: "stretch",
    borderWidth: 1,
    borderColor: colors.gray04,
    borderRadius: 8,
    backgroundColor: colors.white,
  },
  deleteButton: {
    display: "flex",
    paddingVertical: 6,
    paddingHorizontal: 12,
    justifyContent: "center",
    alignItems: "center",
    gap: 4,
    alignSelf: "stretch",
    borderWidth: 1,
    borderColor: colors.gray03,
    borderRadius: 8,
    backgroundColor: colors.white,
  },
  resetText: {
    fontFamily: "SUIT",
    fontSize: 14,
    fontStyle: "normal",
    fontWeight: "500",
    lineHeight: 19.6,
    letterSpacing: -0.14,
    textAlign: "center",
    color: colors.gray07,
  },
  routeSectionDivider: {
    height: 1,
    alignSelf: "stretch",
    backgroundColor: colors.gray03,
  },
  emptyRouteState: {
    display: "flex",
    padding: 10,
    gap: 10,
    alignSelf: "stretch",
    alignItems: "center",
    justifyContent: "center",
  },
  emptyRouteText: {
    fontFamily: "SUIT",
    fontSize: 14,
    fontStyle: "normal",
    fontWeight: "500",
    lineHeight: 19.6,
    letterSpacing: -0.14,
    color: colors.gray06,
  },
  summaryRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    gap: 12,
  },
  summaryBlock: {
    gap: 8,
    alignItems: "flex-start",
    flexGrow: 1,
    flexShrink: 0,
    flexBasis: "auto",
    minWidth: 0,
  },
  summaryBlockRight: {
    flexGrow: 0,
    marginLeft: "auto",
    alignItems: "flex-end",
  },
  summaryLabel: {
    fontFamily: "SUIT",
    fontSize: 12,
    fontStyle: "normal",
    fontWeight: "500",
    lineHeight: 19.2,
    letterSpacing: -0.12,
    textAlign: "right",
    color: colors.gray06,
  },
  summaryLabelLeft: {
    textAlign: "left",
  },
  remainingGroup: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 42,
    alignSelf: "stretch",
  },
  remainingNumber: {
    ...typography.head03Sb,
    fontSize: 30,
    lineHeight: 30,
    color: colors.black,
  },
  departureTime: {
    fontFamily: "SUIT",
    fontSize: 34,
    fontWeight: "400",
    lineHeight: 42,
    color: colors.gray08,
  },
  routeDurationRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 8,
  },
  routeAction: {
    height: 54,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: colors.main,
  },
  routeActionText: {
    fontFamily: "SUIT",
    fontSize: 16,
    fontStyle: "normal",
    fontWeight: "600",
    lineHeight: 22.4,
    letterSpacing: -0.16,
    color: colors.white,
  },
  routeActionIcon: {
    color: colors.white,
  },
  noticeBubble: {
    display: "flex",
    width: "100%",
    alignSelf: "stretch",
    marginTop: 18,
    padding: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderWidth: 1,
    borderColor: colors.gray03,
    borderRadius: 8,
    backgroundColor: colors.gray02,
  },
  noticeText: {
    flex: 1,
    fontFamily: "SUIT",
    fontSize: 13,
    fontStyle: "normal",
    fontWeight: "600",
    lineHeight: 18.2,
    letterSpacing: -0.13,
    color: colors.gray08,
  },
  noticeSettingButton: {
    width: 28,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  alarmModalOverlay: {
    flex: 1,
    paddingTop: 144,
    paddingHorizontal: 13,
    backgroundColor: "rgba(52, 56, 59, 0.28)",
  },
  alarmModalCard: {
    width: "100%",
    maxWidth: 328,
    alignSelf: "center",
    padding: 20,
    gap: 20,
    borderRadius: 16,
    backgroundColor: colors.white,
    shadowColor: "#B9C8D0",
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.15,
    shadowRadius: 20,
    elevation: 3,
  },
  alarmModalHeader: {
    minHeight: 25,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  alarmModalTitle: {
    fontFamily: "SUIT",
    fontSize: 16,
    fontWeight: "700",
    lineHeight: 22.4,
    color: colors.gray07,
  },
  alarmModalCloseButton: {
    width: 24,
    height: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  alarmList: {
    gap: 21,
  },
  nightOnlyNoticeOverlay: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    backgroundColor: "rgba(52, 56, 59, 0.28)",
  },
  nightOnlyNoticeCard: {
    width: "100%",
    maxWidth: 360,
    padding: 24,
    borderRadius: 16,
    backgroundColor: colors.white,
    shadowColor: "#B9C8D0",
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.15,
    shadowRadius: 20,
    elevation: 3,
  },
  nightOnlyNoticeTitle: {
    fontFamily: "SUIT",
    fontSize: 18,
    fontWeight: "700",
    lineHeight: 25,
    color: colors.gray08,
  },
  nightOnlyNoticeMessage: {
    marginTop: 12,
    fontFamily: "SUIT",
    fontSize: 15,
    lineHeight: 22,
    color: colors.gray07,
  },
  nightOnlyNoticeActions: {
    flexDirection: "row",
    gap: 8,
    marginTop: 24,
  },
  nightOnlySecondaryButton: {
    flex: 1,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    backgroundColor: colors.gray02,
  },
  nightOnlySecondaryButtonText: {
    fontFamily: "SUIT",
    fontSize: 14,
    fontWeight: "700",
    color: colors.gray07,
  },
  nightOnlyPrimaryButton: {
    flex: 1.6,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    backgroundColor: colors.main,
  },
  nightOnlyPrimaryButtonText: {
    fontFamily: "SUIT",
    fontSize: 14,
    fontWeight: "700",
    color: colors.white,
  },
  alarmRow: {
    minHeight: 35,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  alarmLabel: {
    fontFamily: "SUIT",
    fontSize: 20,
    fontWeight: "700",
    lineHeight: 24,
    color: colors.gray08,
  },
  alarmSwitch: {
    width: 44,
    height: 26,
    padding: 3,
    alignItems: "flex-start",
    justifyContent: "center",
    borderRadius: 13,
    backgroundColor: colors.gray05,
  },
  alarmSwitchOn: {
    alignItems: "flex-end",
    backgroundColor: colors.main,
  },
  alarmSwitchThumb: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: colors.white,
  },
  alarmSwitchThumbOn: {
    backgroundColor: colors.white,
  },
});
