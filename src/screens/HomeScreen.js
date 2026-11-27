import React, { useCallback, useEffect, useRef, useState } from "react";
import { Alert, AppState, BackHandler, Platform, StyleSheet, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { ScreenTransition } from "../components/ScreenTransition";
import { DeletionProgressModal } from "../components/DeletionProgressModal";
import { SafeAreaView } from "react-native-safe-area-context";

import { getAddresses } from "../api/addresses";
import { getArrivalNotificationById, updateArrivalNotification } from "../api/notifications/arrival";
import { getArrivalNotificationPatch } from "../utils/arrivalNotificationPatch";
import { getDefaultReminderOffsets } from "../notifications/alarmMode";
import { startTransitRefresh } from "../utils/transitRefresh";
import { getPreferredTransitType, startFirstLastClock } from "../utils/firstLastDisplay";
import { FCM_NOTIFICATION_TYPES, subscribeNotifications } from "../notifications/events";
import {
  homeCacheKeys,
  readHomeCache,
  removeHomeCache,
  writeHomeCache,
} from "../api/homeCache";
import {
  createTransitNotification,
  deleteTransitNotification,
  getTransitNotifications,
  TRANSIT_SCHEDULE_TYPES,
} from "../api/notifications/transit";
import { HomeTopSection } from "../components";
import { AddressManagementScreen } from "./AddressManagementScreen";
import { CustomAlarmScreen } from "./home/custom-alarm/CustomAlarmScreen";
import {
  GarageDepartureAlarmEditScreen,
  ScheduleAlarmEditScreen,
} from "./home/custom-alarm/CustomAlarmEditScreen";
import { GarageDepartureAlarmAddScreen } from "./home/custom-alarm/GarageDepartureAlarmAddScreen";
import {
  ScheduleAlarmAddScreen,
  ScheduleRouteMapStep,
  ScheduleRouteResultStep,
} from "./home/custom-alarm/ScheduleAlarmAddScreen";
import { FirstLastRouteDetailScreen } from "./home/first-last/FirstLastRouteDetailScreen";
import { FirstLastRouteScreen } from "./home/first-last/FirstLastRouteScreen";
import { MyPageScreen } from "./MyPageScreen";
import { colors, layout } from "../theme";
import { blurActiveElement } from "../utils/accessibility";
import { getRouteSetupPlaces } from "../utils/routeSetupPlaces";
import {
  createFirstLastRouteSummary,
  formatSeoulTime,
  parseEstimatedDepartureAt,
} from "../utils/firstLastRouteSummary";

const homeBackground = colors.gray01;
const CUSTOM_ALARM_REFRESH_KEY = 0;


function createFirstLastRouteSummaryFromNotification(notification) {
  const details = notification?.route ?? {};
  const route = details?.route ?? details;
  const places = {
    origin:
      details?.origin ??
      details?.originAddress ??
      route?.originAddress,
    destination:
      details?.destination ??
      details?.destinationAddress ??
      route?.destinationAddress,
  };
  const estimatedDepartureAt =
    notification?.estimatedDepartureAt ??
    notification?.payload?.estimatedDepartureAt;
  const estimatedDepartureTimestamp =
    parseEstimatedDepartureAt(estimatedDepartureAt);
  const summary = createFirstLastRouteSummary(route, {
    ...places,
    ...(estimatedDepartureTimestamp !== undefined
      ? { departureTimestamp: estimatedDepartureTimestamp }
      : {}),
  }, notification?.fetchedAt ?? Date.now());
  const reminderOffsetMinutes = Array.isArray(notification?.reminderOffsetMinutes)
    ? notification.reminderOffsetMinutes
    : [];

  return {
    ...summary,
    originPlace: details?.originPlace ?? (typeof details?.origin === "object" ? details.origin : undefined),
    destinationPlace:
      details?.destinationPlace ??
      (typeof details?.destination === "object" ? details.destination : undefined),
    originAddress: details?.originAddress ?? route?.originAddress,
    destinationAddress: details?.destinationAddress ?? route?.destinationAddress,
    notificationId: notification?.notificationId,
    routeName: notification?.routeName,
    arrivalTime: notification?.arrivalTime || summary.arrivalTime,
    estimatedDepartureAt,
    status:
      notification?.status ??
      details?.status ??
      route?.status ??
      "AVAILABLE",
    estimatedDepartureTimestamp,
    departureTime:
      formatSeoulTime(estimatedDepartureTimestamp) ?? summary.departureTime,
    remainingMinutes:
      estimatedDepartureTimestamp !== undefined
        ? Math.max(
            0,
            Math.ceil((estimatedDepartureTimestamp - Date.now()) / 60000),
          )
        : summary.remainingMinutes,
    reminderOffsetMinutes:
      reminderOffsetMinutes.length > 0
        ? reminderOffsetMinutes
        : [summary.preDepartureAlarmMinutes ?? 1],
    preDepartureAlarmMinutes:
      reminderOffsetMinutes[0] ?? summary.preDepartureAlarmMinutes,
    route,
    scheduleType: notification?.scheduleType ?? TRANSIT_SCHEDULE_TYPES.first,
  };
}

function createTransitNotificationPayload(route, summary, scheduleType = TRANSIT_SCHEDULE_TYPES.first) {
  const routeDetails = route?.raw ?? route;
  const reminderOffsetMinutes =
    Array.isArray(summary?.reminderOffsetMinutes) && summary.reminderOffsetMinutes.length > 0
      ? summary.reminderOffsetMinutes
      : (getDefaultReminderOffsets?.() ?? [summary?.preDepartureAlarmMinutes ?? 1]);

  return {
    reminderOffsetMinutes,
    routeDetails: JSON.stringify({
      ...routeDetails,
      origin: summary?.originPlace ?? summary?.origin ?? routeDetails?.origin,
      destination:
        summary?.destinationPlace ?? summary?.destination ?? routeDetails?.destination,
      originAddress:
        summary?.originAddress ?? routeDetails?.originAddress,
      destinationAddress:
        summary?.destinationAddress ?? routeDetails?.destinationAddress,
      originX: summary?.originPlace?.x ?? routeDetails?.originX,
      originY: summary?.originPlace?.y ?? routeDetails?.originY,
      destX: summary?.destinationPlace?.x ?? routeDetails?.destX,
      destY: summary?.destinationPlace?.y ?? routeDetails?.destY,
      status: summary?.status ?? route?.status ?? routeDetails?.status,
    }),
    scheduleType: summary?.scheduleType ?? route?.scheduleType ?? scheduleType,
  };
}

function getPlaceAddress(place) {
  if (typeof place === "string") return place;
  return place?.address ?? place?.roadAddress ?? place?.detail ?? place?.label ?? place?.name ?? "";
}

function getCurrentAddressLabel(addresses) {
  const currentAddress = addresses.find((address) => address.isCurrent);
  const displayAddress = currentAddress ?? addresses[0];

  return displayAddress?.name ?? "";
}

function getCreatedNotificationId(response) {
  return response?.notificationId ?? response?.id ?? response;
}

function getFirstLastRouteCacheKey(scheduleType) {
  return scheduleType === TRANSIT_SCHEDULE_TYPES.last
    ? homeCacheKeys.lastTransitRoute
    : homeCacheKeys.firstTransitRoute;
}

function readCachedFirstLastRouteSummary(scheduleType = TRANSIT_SCHEDULE_TYPES.first) {
  const summary = readHomeCache(getFirstLastRouteCacheKey(scheduleType), null);
  return summary?.cacheVersion === 2 && summary.scheduleType === scheduleType
    ? summary
    : null;
}

function writeCachedFirstLastRouteSummary(summary, scheduleType = TRANSIT_SCHEDULE_TYPES.first) {
  if (summary) {
    writeHomeCache(getFirstLastRouteCacheKey(scheduleType), {
      ...summary,
      cacheVersion: 2,
      scheduleType,
    });
  }

  return summary
    ? {
        ...summary,
        cacheVersion: 2,
        scheduleType,
      }
    : summary;
}

function clearCachedFirstLastRouteSummary(scheduleType = TRANSIT_SCHEDULE_TYPES.first) {
  removeHomeCache(getFirstLastRouteCacheKey(scheduleType));
  return null;
}

function findTransitNotificationById(notifications, notificationId) {
  if (notificationId === undefined || notificationId === null || notificationId === "") {
    return null;
  }

  return notifications.find(
    (notification) =>
      String(notification.notificationId) === String(notificationId),
  ) ?? null;
}

export function HomeScreen({
  isFocused = true,
  backHandlingEnabled = true,
  notificationCount = 0,
  initialTab = "home",
  initialHomeTab = "customAlarm",
  onOpenAccountInfo,
  onOpenPassword,
  onOpenNotifications,
  onOpenNotificationSettings,
  onOpenNotices,
  onOpenFaqs,
  onOpenContact,
  onOpenPrivacy,
  onOpenTerms,
  onLogoutComplete,
  onWithdrawComplete,
  onTabPress,
}) {
  const [activeTab, setActiveTab] = useState(initialTab);
  const [activeHomeTab, setActiveHomeTab] = useState(initialHomeTab);
  const [activeFirstLastScheduleType, setActiveFirstLastScheduleType] =
    useState(() => getPreferredTransitType({
      hasFirst: Boolean(readCachedFirstLastRouteSummary(TRANSIT_SCHEDULE_TYPES.first)),
      hasLast: Boolean(readCachedFirstLastRouteSummary(TRANSIT_SCHEDULE_TYPES.last)),
      types: TRANSIT_SCHEDULE_TYPES,
    }));
  const [timeBasedScheduleType, setTimeBasedScheduleType] = useState(() =>
    getPreferredTransitType({ hasFirst: false, hasLast: false, types: TRANSIT_SCHEDULE_TYPES }));
  const [isAddressManagerVisible, setIsAddressManagerVisible] = useState(false);
  const [isDeletingRoute, setIsDeletingRoute] = useState(false);
  const deletingRouteRef = useRef(false);
  const [isRouteDetailVisible, setIsRouteDetailVisible] = useState(false);
  const [firstLastRouteSetupStep, setFirstLastRouteSetupStep] = useState(null);
  const [firstLastRoutePlaces, setFirstLastRoutePlaces] = useState({
    origin: "마포구 와우산로 94",
    destination: "우리집",
  });
  const [isScheduleAlarmAddVisible, setIsScheduleAlarmAddVisible] =
    useState(false);
  const [scheduleAlarmInitialStep, setScheduleAlarmInitialStep] =
    useState("form");
  const [scheduleAlarmInitialValues, setScheduleAlarmInitialValues] =
    useState(null);
  const [returnScheduleEditAlarm, setReturnScheduleEditAlarm] = useState(null);
  const [isGarageDepartureAddVisible, setIsGarageDepartureAddVisible] =
    useState(false);
  const [changingGarageAlarm, setChangingGarageAlarm] = useState(null);
  const [editingCustomAlarm, setEditingCustomAlarm] = useState(null);
  const [currentAddressLabel, setCurrentAddressLabel] = useState("");
  const [firstLastRouteSummaries, setFirstLastRouteSummaries] = useState(() => ({
    [TRANSIT_SCHEDULE_TYPES.first]: readCachedFirstLastRouteSummary(TRANSIT_SCHEDULE_TYPES.first),
    [TRANSIT_SCHEDULE_TYPES.last]: readCachedFirstLastRouteSummary(TRANSIT_SCHEDULE_TYPES.last),
  }));
  const firstLastRouteSummary = firstLastRouteSummaries[activeFirstLastScheduleType] ?? null;
  const [customAlarmRefreshKey, setCustomAlarmRefreshKey] = useState(CUSTOM_ALARM_REFRESH_KEY);
  const loadingFirstLastResetRef = useRef(false);

  const loadFirstLastTransitNotifications = useCallback(async ({
    scheduleType,
    forceRefresh = false,
    signal,
  } = {}) => {
    const notifications = await getTransitNotifications({ scheduleType, forceRefresh, signal });

    if (signal?.aborted) return;

    const cached = readCachedFirstLastRouteSummary(scheduleType);
    const selectedNotification =
      findTransitNotificationById(notifications, cached?.notificationId) ??
      notifications.find((notification) => notification.isActive) ??
      notifications[0] ??
      null;

    if (selectedNotification) {
      const summary = createFirstLastRouteSummaryFromNotification(selectedNotification);
      writeCachedFirstLastRouteSummary(summary, scheduleType);
      setFirstLastRouteSummaries((current) => ({ ...current, [scheduleType]: summary }));
    } else {
      clearCachedFirstLastRouteSummary(scheduleType);
      setFirstLastRouteSummaries((current) => ({ ...current, [scheduleType]: null }));
    }
  }, []);

  useEffect(() => {
    let controller;
    const unsubscribe = subscribeNotifications((message, update) => {
      if (message?.data?.type !== FCM_NOTIFICATION_TYPES.transit) return;
      controller?.abort();
      controller = new AbortController();
      for (const scheduleType of [TRANSIT_SCHEDULE_TYPES.first, TRANSIT_SCHEDULE_TYPES.last]) {
        const result = update?.results?.find(item => item.scheduleType === scheduleType);
        if (update && result?.status !== "fulfilled") continue;
        loadFirstLastTransitNotifications({ scheduleType, signal: controller.signal }).catch((error) => {
          if (error?.name !== "AbortError") console.warn("첫차·막차 알림 갱신 실패:", error?.code ?? error?.message);
        });
      }
    });
    return () => { controller?.abort(); unsubscribe(); };
  }, [loadFirstLastTransitNotifications]);

  useEffect(() => {
    let isActive = true;
    const controller = new AbortController();

    async function loadCurrentAddressLabel() {
      try {
        const addresses = await getAddresses({
          signal: controller.signal,
        });

        if (isActive) {
          setCurrentAddressLabel(getCurrentAddressLabel(addresses));
        }
      } catch {
        if (isActive) {
          setCurrentAddressLabel("");
        }
      }
    }

    loadCurrentAddressLabel();

    return () => {
      isActive = false;
      controller.abort();
    };
  }, []);

  const isFirstLastVisible = isFocused && activeTab === "home" && activeHomeTab === "firstLast"
    && !isAddressManagerVisible && !isRouteDetailVisible && !firstLastRouteSetupStep
    && !isScheduleAlarmAddVisible && !isGarageDepartureAddVisible && !editingCustomAlarm;

  const hasFirstRoute = Boolean(firstLastRouteSummaries[TRANSIT_SCHEDULE_TYPES.first]);
  const hasLastRoute = Boolean(firstLastRouteSummaries[TRANSIT_SCHEDULE_TYPES.last]);
  useEffect(() => {
    if (!isFirstLastVisible) return undefined;
    return startFirstLastClock({ appState: AppState, onChange: now => {
      setTimeBasedScheduleType(getPreferredTransitType({ hasFirst: false, hasLast: false, now, types: TRANSIT_SCHEDULE_TYPES }));
    } });
  }, [isFirstLastVisible]);
  useEffect(() => {
    if (!isFirstLastVisible) return;
    setActiveFirstLastScheduleType(hasFirstRoute !== hasLastRoute
      ? (hasFirstRoute ? TRANSIT_SCHEDULE_TYPES.first : TRANSIT_SCHEDULE_TYPES.last)
      : timeBasedScheduleType);
  }, [hasFirstRoute, hasLastRoute, timeBasedScheduleType, isFirstLastVisible]);

  useEffect(() => {
    if (!isFirstLastVisible) return undefined;
    return startTransitRefresh({
      appState: AppState,
      refresh: async options => {
        const results = await Promise.allSettled([TRANSIT_SCHEDULE_TYPES.first, TRANSIT_SCHEDULE_TYPES.last].map(
          scheduleType => loadFirstLastTransitNotifications({ ...options, scheduleType }),
        ));
        for (const result of results) {
          if (result.status === "rejected" && result.reason?.name !== "AbortError") {
            console.warn("첫차·막차 갱신 실패:", result.reason?.code ?? result.reason?.message);
          }
        }
      },
      onError: error => console.warn("첫차·막차 갱신 실패:", error?.code ?? error?.message),
    });
  }, [isFirstLastVisible, loadFirstLastTransitNotifications]);

  const saveFirstLastRoute = useCallback(async (route, places, existingNotification = firstLastRouteSummary) => {
    const scheduleType = existingNotification?.scheduleType ?? activeFirstLastScheduleType;
    const originPlace = places?.originPlace ?? places?.origin;
    const destinationPlace = places?.destinationPlace ?? places?.destination;
    const estimatedDepartureTimestamp = parseEstimatedDepartureAt(route?.estimatedDepartureAt);
    const routeSummary = createFirstLastRouteSummary(route, {
      ...places,
      ...(estimatedDepartureTimestamp !== undefined
        ? { departureTimestamp: estimatedDepartureTimestamp }
        : {}),
    });
    const summary = {
      ...routeSummary,
      originPlace,
      destinationPlace,
      originAddress: getPlaceAddress(originPlace),
      destinationAddress: getPlaceAddress(destinationPlace),
      estimatedDepartureAt: route?.estimatedDepartureAt,
      estimatedDepartureTimestamp,
      departureTime: formatSeoulTime(estimatedDepartureTimestamp) ?? routeSummary.departureTime,
      arrivalTime: formatSeoulTime(
        estimatedDepartureTimestamp + routeSummary.totalDurationMinutes * 60000,
      ) ?? routeSummary.arrivalTime,
      remainingMinutes: estimatedDepartureTimestamp !== undefined
        ? Math.max(0, Math.ceil((estimatedDepartureTimestamp - Date.now()) / 60000))
        : routeSummary.remainingMinutes,
      status: route?.status ?? "AVAILABLE",
      reminderOffsetMinutes:
        Array.isArray(existingNotification?.reminderOffsetMinutes) &&
        existingNotification.reminderOffsetMinutes.length > 0
          ? existingNotification.reminderOffsetMinutes
          : (getDefaultReminderOffsets?.() ?? [routeSummary.preDepartureAlarmMinutes ?? 1]),
      scheduleType,
    };

    try {
      const existingId = existingNotification?.notificationId;
      if (existingNotification && (existingId === undefined || existingId === null || existingId === "")) {
        throw new Error("재설정할 첫차·막차 알림 id가 없습니다.");
      }
      const payload = createTransitNotificationPayload(route, summary, scheduleType);
      if (existingId !== undefined && existingId !== null) {
        await updateArrivalNotification({
          id: existingId,
          payload: getArrivalNotificationPatch(existingNotification, {
            ...payload,
            reminderOffsetMinutes: existingNotification.reminderOffsetMinutes ?? payload.reminderOffsetMinutes,
            repeatDays: existingNotification.repeatDays ?? [],
            ...(existingNotification.routeName ? { routeName: existingNotification.routeName } : {}),
            ...(existingNotification.targetArrivalTime ? { targetArrivalTime: existingNotification.targetArrivalTime } : {}),
          }),
        });
        await getTransitNotifications({ scheduleType, forceRefresh: true }).catch(() => null);
      }
      const notificationResponse = existingId === undefined || existingId === null
        ? await createTransitNotification({ payload })
        : null;
      const notificationId = existingId ?? getCreatedNotificationId(notificationResponse);

      const savedSummary = writeCachedFirstLastRouteSummary(
        notificationId !== undefined && notificationId !== null
          ? { ...summary, notificationId }
          : summary,
        scheduleType,
      );
      setFirstLastRouteSummaries((current) => ({
        ...current,
        [scheduleType]: savedSummary,
      }));
    } catch (error) {
      console.warn("첫막차 경로 등록 실패:", error?.code ?? error?.message);
      throw error;
    }
  }, [activeFirstLastScheduleType, firstLastRouteSummary]);

  const handleFirstLastRouteConfigured = useCallback(async (route, places) => {
    await saveFirstLastRoute(route, places, scheduleAlarmInitialValues);
    blurActiveElement();
    setIsScheduleAlarmAddVisible(false);
    setScheduleAlarmInitialStep("form");
    setScheduleAlarmInitialValues(null);
  }, [saveFirstLastRoute, scheduleAlarmInitialValues]);

  const handleScheduleAlarmSaved = useCallback(() => {
    setCustomAlarmRefreshKey((value) => value + 1);
    blurActiveElement();
    setIsScheduleAlarmAddVisible(false);
    setScheduleAlarmInitialStep("form");
    setScheduleAlarmInitialValues(null);
    setReturnScheduleEditAlarm(null);
    setActiveTab("home");
    setActiveHomeTab("customAlarm");
  }, []);

  const handleTabPress = useCallback((tabKey) => {
    blurActiveElement();
    setIsAddressManagerVisible(false);
    setIsRouteDetailVisible(false);
    setFirstLastRouteSetupStep(null);
    setIsScheduleAlarmAddVisible(false);
    setScheduleAlarmInitialStep("form");
    setScheduleAlarmInitialValues(null);
    setReturnScheduleEditAlarm(null);
    setIsGarageDepartureAddVisible(false);
    setChangingGarageAlarm(null);
    setEditingCustomAlarm(null);

    if (onTabPress?.(tabKey)) {
      return;
    }

    setActiveTab(tabKey);
  }, [onTabPress]);

  const dashboardAddressLabel = currentAddressLabel || "주소 등록하기";

  const handleAddressPress = useCallback(() => {
    blurActiveElement();
    setIsAddressManagerVisible(true);
  }, []);

  const handleGarageDepartureAddPress = useCallback(() => {
    blurActiveElement();
    setChangingGarageAlarm(null);
    setIsGarageDepartureAddVisible(true);
  }, []);

  const handleMyPagePress = useCallback(() => {
    handleTabPress("myPage");
  }, [handleTabPress]);

  const handleRouteDetailPress = useCallback(() => {
    blurActiveElement();
    setIsRouteDetailVisible(true);
  }, []);

  const handleRouteSetupPress = useCallback(async () => {
    if (loadingFirstLastResetRef.current) return;
    loadingFirstLastResetRef.current = true;
    try {
      const id = firstLastRouteSummary?.notificationId;
      if (firstLastRouteSummary && (id === undefined || id === null || id === "")) {
        throw new Error("재설정할 첫차·막차 알림 id가 없습니다.");
      }
      const notification = id !== undefined && id !== null
        ? await getArrivalNotificationById({ id })
        : null;
      blurActiveElement();
      setScheduleAlarmInitialValues(notification ? {
        ...notification,
        notificationId: notification.notificationId ?? id,
        routePlaces: getRouteSetupPlaces(notification),
      } : null);
      setScheduleAlarmInitialStep("routeSetup");
      setIsScheduleAlarmAddVisible(true);
    } catch (error) {
      Alert.alert("경로 재설정 실패", error?.message ?? "첫차·막차 알림을 불러오지 못했습니다.");
    } finally {
      loadingFirstLastResetRef.current = false;
    }
  }, [firstLastRouteSummary]);

  const handleRouteDeletePress = useCallback(async () => {
    const scheduleType = activeFirstLastScheduleType;
    const summary = firstLastRouteSummaries[scheduleType];

    if (!summary?.notificationId || deletingRouteRef.current) return;
    deletingRouteRef.current = true;
    setIsDeletingRoute(true);

    try {
      await deleteTransitNotification({ notificationId: summary.notificationId });
      clearCachedFirstLastRouteSummary(scheduleType);
      setFirstLastRouteSummaries((current) => ({
        ...current,
        [scheduleType]: null,
      }));
    } catch (error) {
      console.warn("첫차·막차 경로 삭제 실패:", error?.code ?? error?.message);
      Alert?.alert?.("경로 삭제 실패", error?.message ?? "첫차·막차 경로 삭제에 실패했습니다.");
    } finally {
      deletingRouteRef.current = false;
      setIsDeletingRoute(false);
    }
  }, [activeFirstLastScheduleType, firstLastRouteSummaries]);

  const handleFirstLastReminderOffsetsChange = useCallback(async (nextOffsets) => {
    const scheduleType = activeFirstLastScheduleType;
    const summary = firstLastRouteSummaries[scheduleType];
    const notificationId = summary?.notificationId;
    if (notificationId === undefined || notificationId === null || notificationId === "") {
      throw new Error("알림을 설정할 첫차·막차 경로가 없습니다.");
    }

    await updateArrivalNotification({
      id: notificationId,
      payload: { reminderOffsetMinutes: nextOffsets },
    });

    const updatedSummary = writeCachedFirstLastRouteSummary(
      {
        ...summary,
        reminderOffsetMinutes: nextOffsets,
        preDepartureAlarmMinutes: nextOffsets[0] ?? summary.preDepartureAlarmMinutes,
      },
      scheduleType,
    );
    setFirstLastRouteSummaries((current) => ({
      ...current,
      [scheduleType]: updatedSummary,
    }));
    await getTransitNotifications({ scheduleType, forceRefresh: true }).catch(() => null);
  }, [activeFirstLastScheduleType, firstLastRouteSummaries]);

  const handleScheduleAlarmAddPress = useCallback(() => {
    blurActiveElement();
    setIsScheduleAlarmAddVisible(true);
    setScheduleAlarmInitialStep("form");
    setScheduleAlarmInitialValues(null);
    setReturnScheduleEditAlarm(null);
  }, []);

  const handleGarageAlarmEditPress = useCallback((alarm) => {
    blurActiveElement();
    setEditingCustomAlarm({ type: "garage", alarm });
  }, []);

  const handleScheduleAlarmEditPress = useCallback((alarm) => {
    blurActiveElement();
    setEditingCustomAlarm({ type: "schedule", alarm });
  }, []);

  useEffect(() => {
    if (Platform.OS !== "android" || !backHandlingEnabled) {
      return undefined;
    }

    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
        if (activeTab === "myPage") {
          handleTabPress("home");
          return true;
        }

        if (activeTab !== "home") {
          return false;
        }

        if (isAddressManagerVisible) {
          return false;
        }

        if (isGarageDepartureAddVisible) {
          blurActiveElement();
          setIsGarageDepartureAddVisible(false);
          if (changingGarageAlarm) {
            setEditingCustomAlarm({ type: "garage", alarm: changingGarageAlarm });
            setChangingGarageAlarm(null);
          }
          return true;
        }

        if (isScheduleAlarmAddVisible) {
          return false;
        }

        if (firstLastRouteSetupStep === "result") {
          blurActiveElement();
          setFirstLastRouteSetupStep("map");
          return true;
        }

        if (firstLastRouteSetupStep === "map") {
          blurActiveElement();
          setFirstLastRouteSetupStep(null);
          return true;
        }

        if (editingCustomAlarm) {
          blurActiveElement();
          setEditingCustomAlarm(null);
          return true;
        }

        if (isRouteDetailVisible) {
          blurActiveElement();
          setIsRouteDetailVisible(false);
          return true;
        }

        return false;
      },
    );

    return () => {
      subscription.remove();
    };
  }, [
    activeTab,
    backHandlingEnabled,
    changingGarageAlarm,
    editingCustomAlarm,
    firstLastRouteSetupStep,
    handleTabPress,
    isAddressManagerVisible,
    isGarageDepartureAddVisible,
    isRouteDetailVisible,
    isScheduleAlarmAddVisible,
  ]);

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      <SafeAreaView edges={["top", "right", "bottom", "left"]} style={styles.phone}>
        <ScreenTransition routeAware style={styles.content} animateOnMount={false}
          transitionDepth={firstLastRouteSetupStep === "result" ? 2 : (activeTab === "myPage" || isAddressManagerVisible || isGarageDepartureAddVisible || isScheduleAlarmAddVisible || firstLastRouteSetupStep || editingCustomAlarm || isRouteDetailVisible) ? 1 : 0}
          transitionKey={[
          activeTab, isAddressManagerVisible, isGarageDepartureAddVisible,
          isScheduleAlarmAddVisible, firstLastRouteSetupStep, editingCustomAlarm?.type, isRouteDetailVisible,
        ].join(":")}>
          {activeTab === "myPage" ? (
            <MyPageScreen
              embedded
              isFocused={isFocused}
              onBackPress={() => handleTabPress("home")}
              onProfilePress={onOpenAccountInfo}
              onOpenNotifications={onOpenNotifications}
              onOpenNotificationSettings={onOpenNotificationSettings}
              onOpenPassword={onOpenPassword}
              onOpenContact={onOpenContact}
              onOpenFaqs={onOpenFaqs}
              onOpenNotices={onOpenNotices}
              onOpenPrivacy={onOpenPrivacy}
              onOpenTerms={onOpenTerms}
              onLogoutComplete={onLogoutComplete}
              onWithdrawComplete={onWithdrawComplete}
              notificationCount={notificationCount}
            />
          ) : activeTab === "home" ? (
            isAddressManagerVisible ? (
              <AddressManagementScreen
                backHandlingEnabled={backHandlingEnabled && isFocused}
                onAuthRequired={onLogoutComplete}
                onBackPress={() => {
                  blurActiveElement();
                  setIsAddressManagerVisible(false);
                }}
                onCurrentAddressChange={setCurrentAddressLabel}
              />
            ) : isGarageDepartureAddVisible ? (
              <GarageDepartureAlarmAddScreen
                editingAlarm={changingGarageAlarm}
                onBackPress={() => {
                  blurActiveElement();
                  setIsGarageDepartureAddVisible(false);
                  if (changingGarageAlarm) {
                    setEditingCustomAlarm({ type: "garage", alarm: changingGarageAlarm });
                    setChangingGarageAlarm(null);
                  }
                }}
                onSaveComplete={() => {
                  blurActiveElement();
                  setChangingGarageAlarm(null);
                  setIsGarageDepartureAddVisible(false);
                  setCustomAlarmRefreshKey((value) => value + 1);
                }}
              />
            ) : isScheduleAlarmAddVisible ? (
              <ScheduleAlarmAddScreen
                backHandlingEnabled={backHandlingEnabled && isFocused}
                initialStep={scheduleAlarmInitialStep}
                initialValues={scheduleAlarmInitialValues}
                scheduleType={
                  scheduleAlarmInitialValues?.scheduleType ?? (scheduleAlarmInitialStep === "routeSetup"
                    ? activeFirstLastScheduleType
                    : "NORMAL")
                }
                mapTitle={
                  scheduleAlarmInitialStep === "routeSetup"
                    ? "경로 재설정"
                    : "알림 추가"
                }
                onBackPress={() => {
                  blurActiveElement();
                  setIsScheduleAlarmAddVisible(false);
                  setScheduleAlarmInitialStep("form");
                  setScheduleAlarmInitialValues(null);
                  if (returnScheduleEditAlarm) {
                    setEditingCustomAlarm({ type: "schedule", alarm: returnScheduleEditAlarm });
                    setReturnScheduleEditAlarm(null);
                  }
                }}
                onSaveComplete={handleScheduleAlarmSaved}
                onRouteConfigured={
                  scheduleAlarmInitialStep === "routeSetup"
                    ? handleFirstLastRouteConfigured
                    : undefined
                }
              />
            ) : firstLastRouteSetupStep === "map" ? (
              <ScheduleRouteMapStep
                headerTitle="경로 재설정"
                onBackPress={() => {
                  blurActiveElement();
                  setFirstLastRouteSetupStep(null);
                }}
                onConfirm={(places) => {
                  blurActiveElement();
                  setFirstLastRoutePlaces(places);
                  setFirstLastRouteSetupStep("result");
                }}
              />
            ) : firstLastRouteSetupStep === "result" ? (
              <ScheduleRouteResultStep
                actionLabel="이 경로로 설정"
                initialDestination={firstLastRoutePlaces.destination}
                initialOrigin={firstLastRoutePlaces.origin}
                scheduleType={activeFirstLastScheduleType}
                onFindAnotherRoute={() => {
                  blurActiveElement();
                  setFirstLastRouteSetupStep(null);
                  setScheduleAlarmInitialStep("routeSetup");
                  setScheduleAlarmInitialValues({ routePlaces: firstLastRoutePlaces });
                  setIsScheduleAlarmAddVisible(true);
                }}
                onBackPress={() => {
                  blurActiveElement();
                  setFirstLastRouteSetupStep("map");
                }}
                onRouteSelect={async (route, places) => {
                  await saveFirstLastRoute(route, places);
                  blurActiveElement();
                  setFirstLastRouteSetupStep(null);
                }}
                onNightOnlyRouteSelect={(route, places) => {
                  blurActiveElement();
                  setFirstLastRouteSetupStep(null);
                  // Open the alarm form first so the user can enter the
                  // route name and desired arrival time before the details.
                  setScheduleAlarmInitialStep("form");
                  setScheduleAlarmInitialValues({
                    selectedRoute: route,
                    routePlaces: {
                      origin: places.originPlace,
                      destination: places.destinationPlace,
                    },
                  });
                  setIsScheduleAlarmAddVisible(true);
                }}
              />
            ) : editingCustomAlarm?.type === "schedule" ? (
              <ScheduleAlarmEditScreen
                key={editingCustomAlarm.alarm.notificationId ?? editingCustomAlarm.alarm.id}
                alarm={editingCustomAlarm.alarm}
                onBackPress={() => {
                  blurActiveElement();
                  setEditingCustomAlarm(null);
                }}
                onResetRoutePress={(initialValues) => {
                  blurActiveElement();
                  setReturnScheduleEditAlarm(initialValues?.sourceAlarm ?? editingCustomAlarm.alarm);
                  setEditingCustomAlarm(null);
                  setIsScheduleAlarmAddVisible(true);
                  setScheduleAlarmInitialStep("form");
                  setScheduleAlarmInitialValues(initialValues ?? null);
                }}
                onSavePress={() => {
                  blurActiveElement();
                  setEditingCustomAlarm(null);
                }}
              />
            ) : editingCustomAlarm?.type === "garage" ? (
              <GarageDepartureAlarmEditScreen
                key={`${editingCustomAlarm.alarm.userBusId ?? editingCustomAlarm.alarm.id}:${editingCustomAlarm.alarm.routeId ?? editingCustomAlarm.alarm.raw?.routeId}`}
                alarm={editingCustomAlarm.alarm}
                onBackPress={() => {
                  blurActiveElement();
                  setEditingCustomAlarm(null);
                }}
                onChangeBusPress={() => {
                  blurActiveElement();
                  setChangingGarageAlarm(editingCustomAlarm.alarm);
                  setEditingCustomAlarm(null);
                  setIsGarageDepartureAddVisible(true);
                }}
                onSavePress={() => {
                  blurActiveElement();
                  setEditingCustomAlarm(null);
                }}
              />
            ) : isRouteDetailVisible ? (
              <FirstLastRouteDetailScreen
                notificationId={firstLastRouteSummary?.notificationId}
                routeSummary={firstLastRouteSummary}
                onLoginRequired={onLogoutComplete}
                onBackPress={() => {
                  blurActiveElement();
                  setIsRouteDetailVisible(false);
                }}
              />
            ) : (
              <HomeDashboard
                activeHomeTab={activeHomeTab}
                addressLabel={dashboardAddressLabel}
                notificationCount={notificationCount}
                customAlarmRefreshKey={customAlarmRefreshKey}
                onAddressPress={handleAddressPress}
                onBellPress={onOpenNotifications}
                onGarageDepartureAddPress={handleGarageDepartureAddPress}
                onHomeTabPress={setActiveHomeTab}
                activeFirstLastScheduleType={activeFirstLastScheduleType}
                onFirstLastScheduleTypeChange={setActiveFirstLastScheduleType}
                onFirstLastReminderOffsetsChange={handleFirstLastReminderOffsetsChange}
                onMyPagePress={handleMyPagePress}
                onRouteDetailPress={handleRouteDetailPress}
                onRouteSetupPress={handleRouteSetupPress}
                onRouteDeletePress={handleRouteDeletePress}
                firstLastRouteSummary={firstLastRouteSummary}
                onNightOnlyRouteSelect={(route, places) => {
                  blurActiveElement();
                  setScheduleAlarmInitialStep("form");
                  setScheduleAlarmInitialValues({
                    selectedRoute: route,
                    routePlaces: {
                      origin: places.originPlace,
                      destination: places.destinationPlace,
                    },
                  });
                  setIsScheduleAlarmAddVisible(true);
                }}
                onScheduleAlarmAddPress={handleScheduleAlarmAddPress}
                onGarageAlarmEditPress={handleGarageAlarmEditPress}
                onScheduleAlarmEditPress={handleScheduleAlarmEditPress}
              />
            )
          ) : null}
        </ScreenTransition>
      </SafeAreaView>
      <DeletionProgressModal visible={isDeletingRoute} />
    </View>
  );
}

const HomeDashboard = React.memo(function HomeDashboard({
  activeHomeTab,
  activeFirstLastScheduleType,
  addressLabel,
  customAlarmRefreshKey,
  notificationCount,
  onAddressPress,
  onBellPress,
  onGarageDepartureAddPress,
  onGarageAlarmEditPress,
  onFirstLastScheduleTypeChange,
  onFirstLastReminderOffsetsChange,
  onHomeTabPress,
  onMyPagePress,
  firstLastRouteSummary,
  onRouteDeletePress,
  onRouteDetailPress,
  onRouteSetupPress,
  onNightOnlyRouteSelect,
  onScheduleAlarmAddPress,
  onScheduleAlarmEditPress,
}) {
  return (
    <>
      <HomeTopSection
        activeTab={activeHomeTab}
        addressLabel={addressLabel}
        notificationCount={notificationCount}
        onAddressPress={onAddressPress}
        onBellPress={onBellPress}
        onMyPagePress={onMyPagePress}
        onTabPress={onHomeTabPress}
        showMyPageButton
      />
      <ScreenTransition
        transitionKey={activeHomeTab}
        direction={activeHomeTab === "firstLast" ? "forward" : "backward"}
        animateOnMount={false}
      >
        {activeHomeTab === "customAlarm" ? (
          <CustomAlarmScreen
            refreshKey={customAlarmRefreshKey}
            onGarageDepartureAddPress={onGarageDepartureAddPress}
            onGarageAlarmEditPress={onGarageAlarmEditPress}
            onScheduleAlarmAddPress={onScheduleAlarmAddPress}
            onScheduleAlarmEditPress={onScheduleAlarmEditPress}
          />
        ) : (
          <FirstLastRouteScreen
            activeScheduleType={activeFirstLastScheduleType}
            onScheduleTypeChange={onFirstLastScheduleTypeChange}
            onReminderOffsetsChange={onFirstLastReminderOffsetsChange}
            onRouteDetailPress={onRouteDetailPress}
            onRouteSetupPress={onRouteSetupPress}
            onRouteDeletePress={onRouteDeletePress}
            onNightOnlyRouteSelect={onNightOnlyRouteSelect}
            routeSummary={firstLastRouteSummary}
          />
        )}
      </ScreenTransition>
    </>
  );
});

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.gray03,
  },
  phone: {
    flex: 1,
    width: "100%",
    backgroundColor: homeBackground,
    ...Platform.select({
      web: {
        alignSelf: "center",
        maxWidth: layout.mobileFrameWidth,
        overflowX: "hidden",
        overflowY: "auto",
      },
    }),
  },
  content: {
    flex: 1,
    backgroundColor: homeBackground,
  },
});
