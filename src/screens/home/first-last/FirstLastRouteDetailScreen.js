import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Svg, { Circle, Path } from "react-native-svg";

import BackIcon from "../../../../assets/images/L.svg";
import { DelayedLoading } from "../../../components/DelayedLoading";
import { LocationToggleButton } from "../../../components/LocationToggleButton";
import { MapLoadingOverlay } from "../../../components/MapLoadingOverlay";
import { NaverMapView } from "../../../components/NaverMapView";
import { watchCurrentCoordinate } from "../../../components/reverseGeocode";
import { NAVER_MAP_DEFAULT_CENTER } from "../../../config/naverMap";
import { getLocationErrorMessage } from "../../../utils/locationError";
import WalkAsset from "../../../../assets/images/man.svg";
import SmallBusAsset from "../../../../assets/images/smallbus.svg";
import BGaIcon from "../../../../assets/bus/b_ga.svg";
import BJiIcon from "../../../../assets/bus/b_ji.svg";
import BGwIcon from "../../../../assets/bus/b_gw.svg";
import BSIcon from "../../../../assets/bus/b_s.svg";
import BOIcon from "../../../../assets/bus/b_o.svg";
import S1Icon from "../../../../assets/subway/s_1.svg";
import S2Icon from "../../../../assets/subway/s_2.svg";
import S3Icon from "../../../../assets/subway/s_3.svg";
import S4Icon from "../../../../assets/subway/s_4.svg";
import S5Icon from "../../../../assets/subway/s_5.svg";
import S6Icon from "../../../../assets/subway/s_6.svg";
import S7Icon from "../../../../assets/subway/s_7.svg";
import S8Icon from "../../../../assets/subway/s_8.svg";
import S9Icon from "../../../../assets/subway/s_9.svg";
import SBIcon from "../../../../assets/subway/s_b.svg";
import NBIcon from "../../../../assets/subway/n_b.svg";
import ACIcon from "../../../../assets/subway/a_c.svg";
import GCIcon from "../../../../assets/subway/g_c.svg";
import GGIcon from "../../../../assets/subway/g_g.svg";
import SubwayIcon from "../../../../assets/subway/subway_i.svg";
import {
  getTransitNotification,
  getTransitNotifications,
  TRANSIT_SCHEDULE_TYPES,
} from "../../../api/notifications/transit";
import { getArrivalNotificationById } from "../../../api/notifications/arrival";
import { colors, layout } from "../../../theme";
import { normalizeTimelineSegments } from "../../../utils/routeSegments";
import {
  getBusIconKey,
  getSubwayIconKey,
  getTransitColors,
} from "../../../utils/transitColors";
import { formatDurationMinutes } from "../../../utils/formatDuration";
import { parseEstimatedDepartureAt } from "../../../utils/firstLastRouteSummary";

const DETAIL_TRANSIT_ICONS = {
  b_ga: BGaIcon,
  b_ji: BJiIcon,
  b_gw: BGwIcon,
  b_s: BSIcon,
  b_o: BOIcon,
  s_1: S1Icon,
  s_2: S2Icon,
  s_3: S3Icon,
  s_4: S4Icon,
  s_5: S5Icon,
  s_6: S6Icon,
  s_7: S7Icon,
  s_8: S8Icon,
  s_9: S9Icon,
  s_b: SBIcon,
  n_b: NBIcon,
  a_c: ACIcon,
  g_c: GCIcon,
  g_g: GGIcon,
};

function DetailTransitIcon({ segment, size = 13 }) {
  const colorsForSegment = getTransitColors(segment);
  const iconKey = colorsForSegment.isSubway
    ? getSubwayIconKey(segment)
    : getBusIconKey(segment);
  const Icon = DETAIL_TRANSIT_ICONS[iconKey];

  return Icon ? (
    <Icon width={size} height={size} />
  ) : (
    <BusIcon color={colorsForSegment.light} size={size} />
  );
}


export function FirstLastRouteDetailScreen({
  onBackPress,
  notificationId,
  notificationKind = "transit",
  routeSummary,
  route,
  onLoginRequired,
}) {
  const [routeDetail, setRouteDetail] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState("");

  /*
   * ?꾨옒 ??諛⑹떇 紐⑤몢 吏??
   *
   * 1.
   * <FirstLastRouteDetailScreen notificationId={4} />
   *
   * 2. React Navigation
   * navigation.navigate("FirstLastRouteDetail", {
   *   notificationId: 4,
   * });
   */
  const selectedNotificationId =
    notificationId ??
    route?.params?.notificationId ??
    route?.params?.id ??
    null;

  const loadRequestIdRef = useRef(0);
  const loadAbortControllerRef = useRef(null);

  const loadRouteDetail = useCallback(async () => {
    loadAbortControllerRef.current?.abort();
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    loadAbortControllerRef.current = controller;
    const signal = controller?.signal;
    const requestId = ++loadRequestIdRef.current;

    setIsLoading(true);
    setErrorMessage("");

    try {
      if (
        selectedNotificationId === null ||
        selectedNotificationId === undefined ||
        selectedNotificationId === ""
      ) {
        if (routeSummary?.route || Array.isArray(routeSummary?.segments)) {
          if (requestId === loadRequestIdRef.current && !signal?.aborted) {
            setRouteDetail(createRouteDetailFromSummary(routeSummary));
          }
          return;
        }

        throw new Error("조회할 경로 id가 없습니다.");
      }

      const selectedNotification = notificationKind === "schedule"
        ? await getArrivalNotificationById({
            id: selectedNotificationId,
            signal,
          })
        : await loadSelectedTransitNotification(selectedNotificationId, {
            signal,
          });

      if (requestId !== loadRequestIdRef.current || signal?.aborted) {
        return;
      }

      if (!selectedNotification) {
        setRouteDetail(null);
        setErrorMessage("해당 경로를 찾을 수 없습니다.");
        return;
      }

      setRouteDetail(
        createRouteDetail(selectedNotification),
      );
    } catch (error) {
      if (
        requestId !== loadRequestIdRef.current ||
        signal?.aborted ||
        error?.name === "AbortError"
      ) {
        return;
      }

      console.error("첫막차 경로 상세 조회 실패:", error);

      if (isAuthError(error)) {
        setRouteDetail(null);
        setErrorMessage("다시 로그인해주세요.");

        if (typeof onLoginRequired === "function") {
          onLoginRequired();
        }

        return;
      }

      setRouteDetail(null);

      setErrorMessage(
        error?.message ||
          "경로 정보를 불러오지 못했습니다.",
      );
    } finally {
      if (requestId === loadRequestIdRef.current && !signal?.aborted) {
        setIsLoading(false);
      }
    }
  }, [selectedNotificationId, notificationKind, routeSummary, onLoginRequired]);

  useEffect(() => {
    loadRouteDetail();
    return () => {
      loadAbortControllerRef.current?.abort();
    };
  }, [loadRouteDetail]);

  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <Pressable
          accessibilityLabel="뒤로가기"
          accessibilityRole="button"
          hitSlop={12}
          onPress={onBackPress}
          style={styles.backButton}
        >
          <BackIcon height={24} width={24} />
        </Pressable>

        <Text style={styles.headerTitle}>
          경로 상세
        </Text>
      </View>

      {isLoading ? (
        <DelayedLoading><LoadingView /></DelayedLoading>
      ) : errorMessage ? (
        <ErrorView
          message={errorMessage}
          onRetry={
            errorMessage === "다시 로그인해주세요."
              ? null
              : loadRouteDetail
          }
        />
      ) : routeDetail ? (
        <RouteDetailContent routeDetail={routeDetail} />
      ) : null}
    </View>
  );
}

const LOCATION_CONSENT_KEY = "oneta.mapLocationConsent.v1";
const ROUTE_MAP_DEFAULT_HEIGHT = 250;
const ROUTE_MAP_MIN_HEIGHT = 140;
const ROUTE_DETAIL_MIN_HEIGHT = 150;
const ROUTE_MAP_HANDLE_HEIGHT = 24;
const ROUTE_MAP_LOGO_MARGIN = { left: 12, bottom: 12 };
const ROUTE_STOP_CLOCK_INTERVAL_MS = 30000;

function isSameCoordinate(previous, coordinate) {
  return previous?.latitude === coordinate?.latitude && previous?.longitude === coordinate?.longitude;
}

function parseCoordinate(latitude, longitude) {
  const toNum = (v) => (typeof v === "string" && v.trim() ? Number(v) : v);
  const lat = toNum(latitude);
  const lng = toNum(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return null;
  }
  if (lat === 0 && lng === 0) return null;
  return { latitude: lat, longitude: lng };
}

function extractPlaceCoordinate(place) {
  if (!place || typeof place !== "object") return null;
  return parseCoordinate(
    place.y ?? place.latitude ?? place.lat,
    place.x ?? place.longitude ?? place.lng ?? place.lon,
  );
}

function extractSegmentEdgeCoordinate(segment, edge) {
  if (!segment || typeof segment !== "object") return null;
  const stations = Array.isArray(segment.stations) ? segment.stations : [];
  const edgeStation = edge === "start" ? stations[0] : stations[stations.length - 1];
  const fromStation = extractPlaceCoordinate(edgeStation) ?? extractPlaceCoordinate(edgeStation?.raw);
  if (fromStation) return fromStation;
  if (edge === "start") {
    return parseCoordinate(
      segment.startY ?? segment.raw?.startY,
      segment.startX ?? segment.raw?.startX,
    );
  }
  return parseCoordinate(
    segment.endY ?? segment.raw?.endY,
    segment.endX ?? segment.raw?.endX,
  );
}

function parseClockTimeParts(value) {
  if (!value) return null;
  if (typeof value === "string") {
    const match = value.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (!match) return null;
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      return null;
    }
    return { hour, minute };
  }
  if (typeof value === "object") {
    const hour = Number(value.hour);
    const minute = Number(value.minute);
    if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      return null;
    }
    return { hour, minute };
  }
  return null;
}

function resolveTripDepartureMs({ estimatedDepartureAt, estimatedDepartureTimestamp, targetArrivalTime, totalMinutes, now }) {
  if (Number.isFinite(estimatedDepartureTimestamp)) {
    return estimatedDepartureTimestamp;
  }
  if (typeof parseEstimatedDepartureAt === "function" && estimatedDepartureAt) {
    const parsed = parseEstimatedDepartureAt(estimatedDepartureAt);
    if (Number.isFinite(parsed)) return parsed;
  }
  const clockParts = parseClockTimeParts(targetArrivalTime);
  if (!clockParts) return null;

  const durationMs = Math.max(0, Number(totalMinutes) || 0) * 60000;
  const baseDate = new Date(now);
  for (const dayOffset of [-1, 0, 1]) {
    const candidate = new Date(
      baseDate.getFullYear(),
      baseDate.getMonth(),
      baseDate.getDate() + dayOffset,
      clockParts.hour,
      clockParts.minute,
      0,
      0,
    ).getTime();
    if (candidate >= now) {
      return candidate - durationMs;
    }
  }
  return null;
}

export function resolveActiveStopEventId({
  stopEvents = [],
  estimatedDepartureAt,
  estimatedDepartureTimestamp,
  targetArrivalTime,
  totalMinutes = 0,
  now = Date.now(),
} = {}) {
  if (!Array.isArray(stopEvents) || stopEvents.length === 0) return null;

  const departureMs = resolveTripDepartureMs({
    estimatedDepartureAt,
    estimatedDepartureTimestamp,
    targetArrivalTime,
    totalMinutes,
    now,
  });

  if (!Number.isFinite(departureMs)) {
    return stopEvents[0].id;
  }

  const tripEndMs = departureMs + Math.max(0, Number(totalMinutes) || 0) * 60000;
  if (now > tripEndMs) {
    return stopEvents[0].id;
  }

  for (const event of stopEvents) {
    const eventMs = departureMs + Math.max(0, Number(event.offsetMinutes) || 0) * 60000;
    if (now < eventMs) {
      return event.id;
    }
  }

  return null;
}

function formatStopMarkerLabel(kind, stopName) {
  const prefix = kind === "boarding" ? "승차" : kind === "transfer" ? "환승" : "하차";
  const cleaned = typeof stopName === "string" ? stopName.trim() : "";
  if (!cleaned) return prefix;
  const shortened = cleaned.length > 10 ? `${cleaned.slice(0, 10)}…` : cleaned;
  return `${prefix} · ${shortened}`;
}

export function buildRouteStopMarkers({
  originCoordinate,
  destinationCoordinate,
  stopEvents = [],
  schedule = {},
  now = Date.now(),
} = {}) {
  const activeStopId = resolveActiveStopEventId({
    stopEvents,
    estimatedDepartureAt: schedule.estimatedDepartureAt,
    estimatedDepartureTimestamp: schedule.estimatedDepartureTimestamp,
    targetArrivalTime: schedule.targetArrivalTime,
    totalMinutes: schedule.totalMinutes,
    now,
  });

  const markers = [];
  if (originCoordinate) {
    markers.push({
      ...originCoordinate,
      label: "출발",
      color: colors.main,
      highlighted: false,
    });
  }

  const stopMarkers = [];
  for (const event of stopEvents) {
    if (!event?.coordinate) continue;
    const isHighlighted = event.id === activeStopId;
    const previous = stopMarkers[stopMarkers.length - 1];
    if (previous && isSameCoordinate(previous, event.coordinate)) {
      if (isHighlighted) {
        stopMarkers[stopMarkers.length - 1] = {
          ...event.coordinate,
          label: formatStopMarkerLabel(event.kind, event.stopName),
          color: event.color,
          highlighted: true,
        };
      } else if (!previous.highlighted) {
        stopMarkers[stopMarkers.length - 1] = {
          ...previous,
          label: formatStopMarkerLabel("transfer", event.stopName || previous.stopName),
        };
      }
      continue;
    }
    stopMarkers.push({
      ...event.coordinate,
      stopName: event.stopName,
      label: formatStopMarkerLabel(event.kind, event.stopName),
      color: event.color,
      highlighted: isHighlighted,
    });
  }

  for (const item of stopMarkers) {
    markers.push({
      latitude: item.latitude,
      longitude: item.longitude,
      label: item.label,
      color: item.color,
      highlighted: item.highlighted,
    });
  }

  if (destinationCoordinate) {
    markers.push({
      ...destinationCoordinate,
      label: "도착",
      color: colors.gray08,
      highlighted: false,
    });
  }

  return markers;
}

function computeRouteViewport(points) {
  if (!Array.isArray(points) || points.length === 0) {
    return { center: NAVER_MAP_DEFAULT_CENTER, zoom: 14 };
  }
  if (points.length === 1) {
    return { center: points[0], zoom: 15 };
  }
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const pt of points) {
    if (pt.latitude < minLat) minLat = pt.latitude;
    if (pt.latitude > maxLat) maxLat = pt.latitude;
    if (pt.longitude < minLng) minLng = pt.longitude;
    if (pt.longitude > maxLng) maxLng = pt.longitude;
  }
  const center = {
    latitude: (minLat + maxLat) / 2,
    longitude: (minLng + maxLng) / 2,
  };
  const span = Math.max(maxLat - minLat, maxLng - minLng);
  let zoom = 15;
  if (span > 0.25) zoom = 10;
  else if (span > 0.12) zoom = 11;
  else if (span > 0.06) zoom = 12;
  else if (span > 0.025) zoom = 13;
  else if (span > 0.01) zoom = 14;
  return { center, zoom };
}

function RouteDetailContent({ routeDetail }) {
  const hasTimeline =
    Array.isArray(routeDetail.timeline) &&
    routeDetail.timeline.length > 0;

  const hasSteps =
    Array.isArray(routeDetail.steps) &&
    routeDetail.steps.length > 0;

  const routeMap = routeDetail.mapData ?? {
    originCoordinate: null,
    destinationCoordinate: null,
    stopEvents: [],
    schedule: {},
    center: NAVER_MAP_DEFAULT_CENTER,
    zoom: 14,
    hasRouteCoordinates: false,
  };

  const [nowMs, setNowMs] = useState(() => Date.now());
  const routeMarkers = useMemo(
    () =>
      buildRouteStopMarkers({
        originCoordinate: routeMap.originCoordinate,
        destinationCoordinate: routeMap.destinationCoordinate,
        stopEvents: routeMap.stopEvents,
        schedule: routeMap.schedule,
        now: nowMs,
      }),
    [
      routeMap.originCoordinate,
      routeMap.destinationCoordinate,
      routeMap.stopEvents,
      routeMap.schedule,
      nowMs,
    ],
  );

  useEffect(() => {
    if (typeof setInterval !== "function") return undefined;
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, ROUTE_STOP_CLOCK_INTERVAL_MS);
    return () => {
      if (typeof clearInterval === "function") clearInterval(timer);
    };
  }, []);

  const [detailBodyHeight, setDetailBodyHeight] = useState(0);
  const [mapHeight, setMapHeight] = useState(ROUTE_MAP_DEFAULT_HEIGHT);
  const [isMapLoading, setIsMapLoading] = useState(true);
  const [mapCamera, setMapCamera] = useState(() => ({
    center: routeMap.center,
    zoom: routeMap.zoom,
    bearing: 0,
    tilt: 0,
  }));
  const [locationMode, setLocationMode] = useState("off");
  const [userLocation, setUserLocation] = useState(null);
  const [isCoarseLocation, setIsCoarseLocation] = useState(false);
  const [currentLocationError, setCurrentLocationError] = useState(null);
  const [isLocationConsentVisible, setIsLocationConsentVisible] = useState(false);

  const mapHeightRef = useRef(ROUTE_MAP_DEFAULT_HEIGHT);
  const detailBodyHeightRef = useRef(0);
  const dragStartMapHeightRef = useRef(ROUTE_MAP_DEFAULT_HEIGHT);
  const locationModeRef = useRef("off");
  const stopLocationWatchRef = useRef(null);
  const hasLocationConsentRef = useRef(false);
  const locationConsentReadRef = useRef(null);

  const clampMapHeight = useCallback((heightValue, containerHeight = detailBodyHeightRef.current) => {
    const maxHeight = containerHeight > 0
      ? Math.max(
          ROUTE_MAP_MIN_HEIGHT,
          containerHeight - ROUTE_DETAIL_MIN_HEIGHT - ROUTE_MAP_HANDLE_HEIGHT,
        )
      : 520;
    return Math.round(Math.min(maxHeight, Math.max(ROUTE_MAP_MIN_HEIGHT, heightValue)));
  }, []);

  mapHeightRef.current = mapHeight;
  detailBodyHeightRef.current = detailBodyHeight;

  const resizePanResponder = useMemo(() => {
    if (typeof PanResponder?.create !== "function") {
      return { panHandlers: {} };
    }
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, gestureState) => Math.abs(gestureState?.dy ?? 0) > 2,
      onPanResponderGrant: () => {
        dragStartMapHeightRef.current = mapHeightRef.current;
      },
      onPanResponderMove: (_, gestureState) => {
        const dy = Number(gestureState?.dy) || 0;
        const nextHeight = clampMapHeight(dragStartMapHeightRef.current + dy);
        mapHeightRef.current = nextHeight;
        setMapHeight(nextHeight);
      },
    });
  }, [clampMapHeight]);

  const isLocationEnabled = locationMode !== "off";
  const isFollowingLocation = locationMode === "follow";

  useEffect(() => {
    if (locationModeRef.current === "follow") return;
    setMapCamera((prev) => ({
      ...prev,
      center: routeMap.center,
      zoom: routeMap.zoom,
    }));
  }, [routeMap.center.latitude, routeMap.center.longitude, routeMap.zoom]);

  useEffect(() => {
    function stopWatch() {
      stopLocationWatchRef.current?.();
      stopLocationWatchRef.current = null;
    }

    function startWatch() {
      if (stopLocationWatchRef.current || locationModeRef.current === "off") return;
      stopLocationWatchRef.current = watchCurrentCoordinate(
        (coordinate) => {
          if (locationModeRef.current === "off") return;
          setUserLocation((previous) => (isSameCoordinate(previous, coordinate) ? previous : coordinate));
          if (locationModeRef.current === "follow") {
            setMapCamera((previous) => (
              isSameCoordinate(previous.center, coordinate)
                ? previous
                : { ...previous, center: coordinate, zoom: Math.max(previous.zoom, 15) }
            ));
          }
        },
        (error) => {
          if (locationModeRef.current === "off") return;
          locationModeRef.current = "off";
          setLocationMode("off");
          setUserLocation(null);
          setIsCoarseLocation(false);
          setCurrentLocationError(error);
        },
        {
          onAccuracyStatus: (status) => {
            if (locationModeRef.current !== "off") {
              setIsCoarseLocation(status === "coarse");
            }
          },
        },
      );
    }

    const listener = AppState?.addEventListener?.("change", (state) => {
      if (state === "background") {
        stopWatch();
        setUserLocation(null);
      } else if (state === "active") {
        startWatch();
      }
    });

    if (isLocationEnabled && AppState?.currentState !== "background") {
      startWatch();
    }

    return () => {
      listener?.remove?.();
      stopWatch();
    };
  }, [isLocationEnabled]);

  useEffect(() => () => {
    locationConsentReadRef.current = null;
    stopLocationWatchRef.current?.();
    stopLocationWatchRef.current = null;
  }, []);

  const followLocation = () => {
    locationModeRef.current = "follow";
    setLocationMode("follow");
    setCurrentLocationError(null);
    if (userLocation) {
      setMapCamera((prev) => ({ ...prev, center: userLocation, zoom: Math.max(prev.zoom, 15) }));
    }
  };

  const pauseLocationFollow = () => {
    if (locationModeRef.current !== "follow") return;
    locationModeRef.current = "display";
    setLocationMode("display");
  };

  const toggleLocation = async () => {
    if (locationModeRef.current !== "off") {
      locationModeRef.current = "off";
      setLocationMode("off");
      stopLocationWatchRef.current?.();
      stopLocationWatchRef.current = null;
      setUserLocation(null);
      setIsCoarseLocation(false);
      return;
    }

    if (hasLocationConsentRef.current) {
      followLocation();
      return;
    }
    if (locationConsentReadRef.current) return;

    const request = AsyncStorage?.getItem?.(LOCATION_CONSENT_KEY)?.catch?.(() => null) ?? Promise.resolve(null);
    locationConsentReadRef.current = request;
    const consent = await request;
    if (locationConsentReadRef.current !== request) return;
    locationConsentReadRef.current = null;

    if (consent === "accepted") {
      hasLocationConsentRef.current = true;
      followLocation();
    } else {
      setIsLocationConsentVisible(true);
    }
  };

  const acceptLocationConsent = () => {
    hasLocationConsentRef.current = true;
    AsyncStorage?.setItem?.(LOCATION_CONSENT_KEY, "accepted")?.catch?.(() => null);
    setIsLocationConsentVisible(false);
    followLocation();
  };

  const focusMapCoordinate = (coordinate, zoom = 16) => {
    if (!coordinate) return;
    pauseLocationFollow();
    setMapCamera((prev) => ({
      ...prev,
      center: coordinate,
      zoom,
    }));
  };

  const handleDetailBodyLayout = (event) => {
    const nextBodyHeight = Number(event?.nativeEvent?.layout?.height);
    if (!Number.isFinite(nextBodyHeight) || nextBodyHeight <= 0) return;
    detailBodyHeightRef.current = nextBodyHeight;
    setDetailBodyHeight(nextBodyHeight);
    setMapHeight((previous) => clampMapHeight(previous, nextBodyHeight));
  };

  const handleMapCameraIdle = ({ latitude, longitude, zoom, bearing, tilt }) => {
    const nextCenter = parseCoordinate(latitude, longitude);
    if (!nextCenter) return;
    const following = locationModeRef.current === "follow";
    setMapCamera((prev) => ({
      center: following ? prev.center : nextCenter,
      zoom: Number.isFinite(zoom) ? zoom : prev.zoom,
      bearing: Number.isFinite(bearing) ? bearing : prev.bearing,
      tilt: Number.isFinite(tilt) ? tilt : prev.tilt,
    }));
  };

  return (
    <View onLayout={handleDetailBodyLayout} style={styles.detailBody}>
      <View
        style={[
          styles.mapSection,
          { height: mapHeight },
        ]}
      >
        <NaverMapView
          bearing={mapCamera.bearing}
          center={mapCamera.center}
          currentLocation={isLocationEnabled ? userLocation : null}
          level={mapCamera.zoom}
          logoAlign="BottomLeft"
          logoMargin={ROUTE_MAP_LOGO_MARGIN}
          markers={routeMarkers}
          onCameraIdle={handleMapCameraIdle}
          onError={() => setIsMapLoading(false)}
          onMapPan={isFollowingLocation ? pauseLocationFollow : undefined}
          onMarkerPress={(marker) => focusMapCoordinate(marker)}
          onReady={() => setIsMapLoading(false)}
          showCenterMarker={false}
          tilt={mapCamera.tilt}
        />

        {isMapLoading && MapLoadingOverlay ? (
          <View pointerEvents="none" style={styles.mapLoadingWrap}>
            <MapLoadingOverlay />
          </View>
        ) : null}

        {(currentLocationError || (isLocationEnabled && (!userLocation || isCoarseLocation))) ? (
          <View pointerEvents="none" style={styles.mapStatusBanner}>
            <Text style={styles.mapStatusText}>
              {currentLocationError
                ? (getLocationErrorMessage?.(currentLocationError) ?? "현재 위치를 확인할 수 없습니다.")
                : !userLocation
                  ? "현재 위치를 불러오는 중"
                  : "대략적인 위치만 허용되어 오차가 클 수 있습니다."}
            </Text>
          </View>
        ) : null}

        <View style={styles.mapBottomControls}>
          <LocationToggleButton
            enabled={isLocationEnabled}
            following={isFollowingLocation}
            onPress={toggleLocation}
          />
        </View>
      </View>

      <View
        accessibilityLabel="지도 크기 조절"
        accessibilityRole="adjustable"
        style={[
          styles.mapResizeHandle,
          Platform?.OS === "web" && styles.mapResizeHandleWeb,
        ]}
        {...resizePanResponder.panHandlers}
      >
        <View style={styles.mapResizeGrabber} />
      </View>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        style={styles.detailScroll}
      >
        <View style={styles.routeHeader}>
          <View style={styles.routeTitleRow}>
            <Text
              numberOfLines={1}
              style={styles.routeName}
            >
              {routeDetail.routeName}
            </Text>
          </View>
        </View>

        {hasTimeline && (
          <TimelineSummary
            items={routeDetail.timeline}
          />
        )}

        <View style={styles.routeArea}>
          <PlaceRow
            onPress={routeDetail.origin?.coordinate ? () => focusMapCoordinate(routeDetail.origin.coordinate) : undefined}
            place={routeDetail.origin}
            type="origin"
          />

          {hasSteps ? (
            <View style={styles.stepsWrap}>
              {routeDetail.steps.map((step, index) => {
                if (step.type === "walk") {
                  return (
                    <WalkStep
                      key={`walk-${index}`}
                      step={step}
                    />
                  );
                }

                if (step.type === "bus") {
                  return (
                    <BusStep
                      key={`bus-${index}`}
                      onFocusStop={focusMapCoordinate}
                      step={step}
                    />
                  );
                }

                return null;
              })}
            </View>
          ) : (
            <SimpleRouteConnector />
          )}

          <PlaceRow
            onPress={routeDetail.destination?.coordinate ? () => focusMapCoordinate(routeDetail.destination.coordinate) : undefined}
            place={routeDetail.destination}
            type="destination"
            arrivalTime={
              routeDetail.targetArrivalTime
            }
          />
        </View>
      </ScrollView>

      <Modal
        animationType="fade"
        onRequestClose={() => setIsLocationConsentVisible(false)}
        transparent
        visible={isLocationConsentVisible}
      >
        <View style={styles.decisionOverlay}>
          <View accessibilityViewIsModal style={styles.decisionCard}>
            <Text accessibilityRole="header" style={styles.decisionTitle}>현재 위치 사용</Text>
            <Text style={styles.decisionMessage}>
              지도가 현재 위치를 따라갑니다. 지도를 직접 움직이면 현재 위치만 표시합니다. 아이콘을 다시 누르면 현재 위치 사용이 꺼집니다.
            </Text>
            <View style={styles.decisionActions}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setIsLocationConsentVisible(false)}
                style={styles.decisionSecondaryButton}
              >
                <Text style={styles.decisionSecondaryButtonText}>나중에</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={acceptLocationConsent}
                style={styles.decisionPrimaryButton}
              >
                <Text style={styles.decisionPrimaryButtonText}>동의하고 사용</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

function TimelineSummary({ items }) {
  return (
    <View style={styles.timeline}>
      {items.map((item, index) => {
        const isBus = item.type === "bus";
        const transitColors = isBus ? getTransitColors(item) : null;

        return (
          <View
            key={`${item.type}-${index}`}
            style={[
              styles.timelineSegment,
              isBus
                ? styles.timelineBusSegment
                : styles.timelineWalkSegment,
              isBus && { backgroundColor: transitColors.light },
            ]}
          >
            {isBus || index === 0 ? (
              <View
                style={[
                  styles.timelineIcon,
                  isBus &&
                    [styles.timelineBusIcon, { backgroundColor: transitColors.strong }],
                ]}
              >
                {isBus ? (
                  transitColors.isSubway ? (
                    <SubwayIcon width={7} height={8} />
                  ) : (
                    <SmallBusAsset width={7} height={8} />
                  )
                ) : (
                  <WalkAsset width={6} height={10} />
                )}
              </View>
            ) : null}

            <View
              style={styles.timelineTextWrap}
            >
              <Text
                style={[
                  styles.timelineText,
                  isBus &&
                    styles.timelineTextOn,
                ]}
              >
                {formatDurationMinutes(item.minutes)}
              </Text>
            </View>
          </View>
        );
      })}
    </View>
  );
}

function PlaceRow({
  onPress,
  place,
  type,
  arrivalTime,
}) {
  const isDestination =
    type === "destination";
  const RowComponent = onPress ? Pressable : View;

  return (
    <RowComponent
      accessibilityRole={onPress ? "button" : undefined}
      onPress={onPress}
      style={styles.placeRow}
    >
      <View style={styles.placeMarker}>
        <MapPinIcon
          color={
            isDestination
              ? colors.gray08
              : colors.main
          }
        />
      </View>

      <View style={styles.placeTextGroup}>
        <Text style={styles.placeLabel}>
          {isDestination
            ? "도착"
            : "출발"}
        </Text>

        <Text style={styles.placeName}>
          {place.name}
        </Text>

        {!!place.address && (
          <Text style={styles.placeAddress}>
            {place.address}
          </Text>
        )}
      </View>

      {isDestination &&
        arrivalTime &&
        arrivalTime !== "-" && (
          <Text style={styles.placeTime}>
            {arrivalTime}
          </Text>
        )}
    </RowComponent>
  );
}

function SimpleRouteConnector() {
  return (
    <View style={styles.simpleConnector}>
      <View style={styles.simpleConnectorRail}>
        <View style={styles.simpleConnectorLine} />
      </View>

      <View
        style={styles.simpleConnectorContent}
      >
        <View style={styles.moveIcon}>
          <ArrowDownIcon />
        </View>

        <View>
          <Text style={styles.moveTitle}>
            이동
          </Text>

          <Text style={styles.moveDescription}>
            상세 이동 정보가 없습니다.
          </Text>
        </View>
      </View>
    </View>
  );
}

function WalkStep({ step }) {
  return (
    <View style={styles.walkStep}>
      <View style={styles.walkStepInner}>
        <View style={styles.walkStepIcon}>
          <WalkAsset width={6} height={10} />
        </View>

        <Text style={styles.walkText}>
          {step.distanceText ||
            "도보 이동"}
        </Text>

        <View style={styles.dottedLine} />

        <Text style={styles.walkMinutes}>
          {formatDurationMinutes(step.minutes ?? 0)}
        </Text>
      </View>
    </View>
  );
}

function BusStep({ onFocusStop, step }) {
  const viaStops = Array.isArray(
    step.viaStops,
  )
    ? step.viaStops
    : [];
  const BoardingWrapper = onFocusStop && step.boardingCoordinate ? Pressable : View;
  const ArrivalWrapper = onFocusStop && step.arrivalCoordinate ? Pressable : View;

  return (
    <View style={styles.busStep}>
      <View style={styles.busRail}>
        <View
          style={styles.stopCircleActive}
        >
          <View
            style={styles.stopCircleInner}
          />
        </View>

        <View style={styles.railLine} />

        <View
          style={styles.stopCircleOff}
        >
          <View
            style={
              styles.stopCircleOffInner
            }
          />
        </View>
      </View>

      <View style={styles.busStepContent}>
        <BoardingWrapper
          accessibilityRole={onFocusStop && step.boardingCoordinate ? "button" : undefined}
          onPress={onFocusStop && step.boardingCoordinate ? () => onFocusStop(step.boardingCoordinate) : undefined}
          style={styles.stopHeader}
        >
          <View
            style={styles.stopTitleGroup}
          >
            <Text style={styles.stopName}>
              {step.boardingStopName ||
                "승차 정류장"}
            </Text>

            <Text style={styles.stopKind}>
              승차
            </Text>
          </View>

          {!!step.boardingTime && (
            <Text style={styles.stopTime}>
              {formatTime(
                step.boardingTime,
              )}
            </Text>
          )}
        </BoardingWrapper>

        <View style={styles.busInfoLine}>
          <View
            style={[
              styles.busBadge,
              {
                borderWidth: 1,
                borderColor: getTransitColors(step).light,
                backgroundColor: colors.white,
              },
            ]}
          >
            <DetailTransitIcon segment={step} size={13} />

            <Text
              style={[
                styles.busBadgeText,
                {
                  color: getTransitColors(step).light,
                },
              ]}
            >
              {step.routeNumber ||
                "버스"}
            </Text>
          </View>

          {step.stopCount !==
            undefined && (
            <Text
              style={
                styles.busMoveText
              }
            >
              {step.stopCount}개 정류장 이동
            </Text>
          )}

          <View
            style={styles.busDottedLine}
          />

          {step.minutes !== undefined && (
            <Text
              style={styles.busMinutes}
            >
              {formatDurationMinutes(step.minutes)}
            </Text>
          )}
        </View>

        {viaStops.length > 0 && (
          <View style={styles.viaStops}>
            {viaStops.map(
              (stop, index) => (
                <Text
                  key={`${stop}-${index}`}
                  style={
                    styles.viaStopText
                  }
                >
                  {stop}
                </Text>
              ),
            )}
          </View>
        )}

        <ArrivalWrapper
          accessibilityRole={onFocusStop && step.arrivalCoordinate ? "button" : undefined}
          onPress={onFocusStop && step.arrivalCoordinate ? () => onFocusStop(step.arrivalCoordinate) : undefined}
          style={styles.stopHeader}
        >
          <View
            style={styles.stopTitleGroup}
          >
            <Text style={styles.stopName}>
              {step.arrivalStopName ||
                "하차 정류장"}
            </Text>

            <Text style={styles.stopKind}>
              하차
            </Text>
          </View>

          {!!step.arrivalTime && (
            <Text style={styles.stopTime}>
              {formatTime(
                step.arrivalTime,
              )}
            </Text>
          )}
        </ArrivalWrapper>
      </View>
    </View>
  );
}

function LoadingView() {
  return (
    <View style={styles.centerContainer}>
      <ActivityIndicator
        size="large"
        color={colors.main}
      />

      <Text style={styles.loadingText}>
        경로 정보를 불러오는 중입니다.
      </Text>
    </View>
  );
}

function ErrorView({
  message,
  onRetry,
}) {
  return (
    <View style={styles.centerContainer}>
      <Text style={styles.errorText}>
        {message}
      </Text>

      {onRetry && (
        <Pressable
          accessibilityRole="button"
          onPress={onRetry}
          style={({ pressed }) => [
            styles.retryButton,
            pressed &&
              styles.retryButtonPressed,
          ]}
        >
          <Text
            style={styles.retryButtonText}
          >
            다시 시도
          </Text>
        </Pressable>
      )}
    </View>
  );
}

async function loadSelectedTransitNotification(notificationId, { signal } = {}) {
  try {
    return await getTransitNotification({ notificationId, signal });
  } catch (error) {
    if (error?.name === "AbortError" || isAuthError(error)) {
      throw error;
    }
  }

  const results = await Promise.allSettled([
    getTransitNotifications({ scheduleType: TRANSIT_SCHEDULE_TYPES.first, signal }),
    getTransitNotifications({ scheduleType: TRANSIT_SCHEDULE_TYPES.last, signal }),
  ]);

  if (signal?.aborted) {
    const abortError = new Error("Request aborted");
    abortError.name = "AbortError";
    throw abortError;
  }

  const notifications = results.flatMap((result) =>
    result.status === "fulfilled" && Array.isArray(result.value) ? result.value : [],
  );

  const matched = notifications.find(
    (item) => String(item.notificationId) === String(notificationId),
  );
  if (matched) return matched;

  const authRejection = results.find(
    (result) => result.status === "rejected" && isAuthError(result.reason),
  );
  if (authRejection) {
    throw authRejection.reason;
  }

  return undefined;
}

function createRouteDetailFromSummary(summary) {
  const route = summary?.route ?? {
    segments: summary?.segments ?? [],
    totalDurationMinutes: summary?.totalDurationMinutes,
    arrivalTime: summary?.arrivalTime,
  };
  const originName =
    route?.originAddress ??
    route?.origin ??
    summary?.originAddress ??
    "출발지";
  const destinationName =
    route?.destinationAddress ??
    route?.destination ??
    summary?.destinationAddress ??
    "도착지";

  return createRouteDetail({
    notificationId: summary?.notificationId,
    routeName: summary?.routeName ?? "첫막차 경로",
    arrivalTime: summary?.arrivalTime,
    targetArrivalTime: summary?.arrivalTime,
    estimatedDepartureAt: summary?.estimatedDepartureAt ?? route?.estimatedDepartureAt,
    estimatedDepartureTimestamp: summary?.estimatedDepartureTimestamp,
    reminderOffsetMinutes: [summary?.preDepartureAlarmMinutes ?? 10],
    repeatDays: [],
    enabled: true,
    route: {
      route,
      origin: summary?.originPlace ?? originName,
      destination: summary?.destinationPlace ?? destinationName,
      originAddress: route?.originAddress ?? summary?.originAddress ?? "",
      destinationAddress: route?.destinationAddress ?? summary?.destinationAddress ?? "",
      originX: summary?.originPlace?.x ?? route?.originX ?? route?.raw?.originX,
      originY: summary?.originPlace?.y ?? route?.originY ?? route?.raw?.originY,
      destX: summary?.destinationPlace?.x ?? route?.destX ?? route?.raw?.destX,
      destY: summary?.destinationPlace?.y ?? route?.destY ?? route?.raw?.destY,
    },
  });
}

/*
 * arrival.js??normalizeArrivalNotification() 寃곌낵瑜? * ?곸꽭 ?붾㈃??援ъ“濡?蹂??
 */
function createRouteDetail(notification) {
  const raw =
    notification?.raw ??
    notification?.payload ??
    {};

  const details =
    notification?.route ??
    parseRouteDetails(
      notification?.routeDetails,
    ) ??
    parseRouteDetails(raw?.routeDetails) ??
    {};
  const route = details?.route ?? details;
  const rawSegments = Array.isArray(route?.segments) ? route.segments : [];
  const segments = normalizeTimelineSegments(rawSegments);

  const originCoordinate =
    extractPlaceCoordinate(details?.origin) ??
    extractPlaceCoordinate(raw?.origin) ??
    parseCoordinate(
      details?.originY ?? route?.originY ?? route?.raw?.originY ?? raw?.originY,
      details?.originX ?? route?.originX ?? route?.raw?.originX ?? raw?.originX,
    );

  const destinationCoordinate =
    extractPlaceCoordinate(details?.destination) ??
    extractPlaceCoordinate(raw?.destination) ??
    parseCoordinate(
      details?.destY ?? route?.destY ?? route?.raw?.destY ?? raw?.destY,
      details?.destX ?? route?.destX ?? route?.raw?.destX ?? raw?.destX,
    );

  const targetArrivalTime =
    notification?.arrivalTime &&
    notification.arrivalTime !==
      "시간 정보 없음"
      ? notification.arrivalTime
      : formatTime(
          notification
            ?.targetArrivalTime ??
            raw?.targetArrivalTime,
        );

  const mapData = buildRouteMapData({
    originCoordinate,
    destinationCoordinate,
    segments,
    rawSegments,
    estimatedDepartureAt:
      notification?.estimatedDepartureAt ??
      raw?.estimatedDepartureAt ??
      route?.estimatedDepartureAt,
    estimatedDepartureTimestamp: notification?.estimatedDepartureTimestamp,
    targetArrivalTime,
    totalDurationMinutes:
      route?.realTimeDurationMinutes ??
      route?.totalDurationMinutes ??
      route?.raw?.realTimeDurationMinutes ??
      route?.raw?.totalDurationMinutes,
  });

  const origin = {
    ...normalizePlace({
      place:
        details?.origin ??
        raw?.origin,
      address:
        details?.originAddress ??
        raw?.originAddress,
      fallbackName: "출발지",
    }),
    coordinate: mapData.originCoordinate,
  };

  const destination = {
    ...normalizePlace({
      place:
        details?.destination ??
        raw?.destination,
      address:
        details?.destinationAddress ??
        raw?.destinationAddress,
      fallbackName: "도착지",
    }),
    coordinate: mapData.destinationCoordinate,
  };

  return {
    notificationId:
      notification?.notificationId ??
      raw?.notificationId,

    routeName:
      notification?.routeName ??
      raw?.routeName ??
      "도착 경로",

    isActive:
      notification?.enabled ??
      Boolean(raw?.isActive),

    targetArrivalTime:
      targetArrivalTime || "-",

    reminderOffsetMinutes:
      toNumber(
        notification
          ?.reminderOffsetMinutes ??
          raw?.reminderOffsetMinutes,
      ),

    repeatDays: Array.isArray(
      notification?.repeatDays,
    )
      ? notification.repeatDays
      : Array.isArray(raw?.repeatDays)
        ? raw.repeatDays
        : [],

    origin,
    destination,
    mapData,

    /*
     * ?꾩옱 ?덉떆 API?먮뒗 timeline / steps媛 ?놁?留?
     * routeDetails???섏쨷??異붽??섎㈃
     * ?붾㈃ ?섏젙 ?놁씠 諛붾줈 ?쒖떆 媛??
     */
    timeline: normalizeTimeline(
      details?.timeline,
      segments,
    ),

    steps: normalizeSteps(
      details?.steps,
      segments,
    ),
  };
}

function parseRouteDetails(
  routeDetails,
) {
  if (!routeDetails) {
    return null;
  }

  if (
    typeof routeDetails === "object"
  ) {
    return routeDetails;
  }

  if (
    typeof routeDetails !== "string"
  ) {
    return null;
  }

  try {
    return JSON.parse(routeDetails);
  } catch (error) {
    console.warn(
      "routeDetails 파싱 실패:",
      routeDetails,
      error,
    );

    return null;
  }
}

function normalizePlace({
  place,
  address,
  fallbackName,
}) {
  if (
    typeof place === "string"
  ) {
    return {
      name: place,
      address: address ?? "",
    };
  }

  if (
    place &&
    typeof place === "object"
  ) {
    return {
      name:
        place.name ??
        place.placeName ??
        place.title ??
        place.stationName ??
        place.stopName ??
        fallbackName,

      address:
        place.address ??
        place.roadAddress ??
        place.originAddress ??
        address ??
        "",
    };
  }

  return {
    name: fallbackName,
    address: address ?? "",
  };
}

function normalizeTimeline(timeline, segments = []) {
  if (!Array.isArray(timeline)) {
    return segments.map((segment) => ({
      type: segment.transitType === "WALK" ? "walk" : "bus",
      minutes: toNumber(segment.durationMinutes),
      transitName: segment.transitName,
      routeNumber: segment.routeNumber,
      busNumber: segment.busNumber,
      raw: segment.raw,
    }));
  }

  return timeline
    .map((item) => ({
      type:
        item?.type === "bus"
          ? "bus"
          : "walk",

      minutes: toNumber(
        item?.minutes,
      ),
      transitName: item?.transitName ?? item?.routeNumber ?? item?.busNumber,
      routeNumber: item?.routeNumber,
      busNumber: item?.busNumber,
      raw: item?.raw,
    }))
    .filter(
      (item) => item.minutes >= 0,
    );
}

function normalizeSteps(steps, segments = []) {
  if (!Array.isArray(steps)) {
    return normalizeStepsFromSegments(segments);
  }

  return steps
    .map((step) => {
      if (step?.type === "walk") {
        return {
          type: "walk",
          distanceText:
            step.distanceText ??
            step.distance ??
            "도보 이동",

          minutes: toNumber(
            step.minutes,
          ),
        };
      }

      if (step?.type === "bus") {
        const routeNumber =
          step.routeNumber ??
          step.busNumber ??
          step.routeName ??
          step.transitName ??
          "";
        return {
          type: "bus",
          transitType: step.transitType,
          transitName: step.transitName ?? routeNumber,
          raw: step.raw,
          routeNumber,

          stopCount: toNumber(
            step.stopCount,
          ),

          minutes: toNumber(
            step.minutes,
          ),

          boardingStopName:
            step.boardingStopName ??
            step.startStopName ??
            "",

          boardingTime:
            step.boardingTime ?? "",

          boardingCoordinate: step.boardingCoordinate ?? null,

          arrivalStopName:
            step.arrivalStopName ??
            step.endStopName ??
            "",

          arrivalTime:
            step.arrivalTime ?? "",

          arrivalCoordinate: step.arrivalCoordinate ?? null,

          viaStops: Array.isArray(
            step.viaStops,
          )
            ? step.viaStops
            : [],
        };
      }

      return null;
    })
    .filter(Boolean);
}

function buildRouteMapData({
  originCoordinate,
  destinationCoordinate,
  segments = [],
  rawSegments = [],
  estimatedDepartureAt,
  estimatedDepartureTimestamp,
  targetArrivalTime,
  totalDurationMinutes,
}) {
  const stopEvents = [];
  let elapsedMinutes = 0;

  segments.forEach((segment, index) => {
    const duration = Math.max(0, toNumber(segment?.durationMinutes));
    const wait = Math.max(
      0,
      toNumber(segment?.scheduledWaitMinutes ?? segment?.raw?.scheduledWaitMinutes),
    );

    if (segment.transitType === "WALK") {
      elapsedMinutes += duration;
      return;
    }

    const stations = Array.isArray(segment?.stations) ? segment.stations : [];
    const boardingCoordinate = extractSegmentEdgeCoordinate(segment, "start");
    const arrivalCoordinate = extractSegmentEdgeCoordinate(segment, "end");
    const boardingStopName = segment.startStation || stations[0]?.name || "승차 정류장";
    const arrivalStopName = segment.endStation || stations[stations.length - 1]?.name || "하차 정류장";
    const transitColor = getTransitColors(segment).strong;

    const boardingOffsetMinutes = elapsedMinutes + wait;
    const alightingOffsetMinutes = boardingOffsetMinutes + duration;

    if (boardingCoordinate) {
      stopEvents.push({
        id: `boarding-${index}`,
        kind: "boarding",
        stopName: boardingStopName,
        coordinate: boardingCoordinate,
        color: transitColor,
        offsetMinutes: boardingOffsetMinutes,
      });
    }

    if (arrivalCoordinate) {
      stopEvents.push({
        id: `alighting-${index}`,
        kind: "alighting",
        stopName: arrivalStopName,
        coordinate: arrivalCoordinate,
        color: transitColor,
        offsetMinutes: alightingOffsetMinutes,
      });
    }

    elapsedMinutes = alightingOffsetMinutes;
  });

  const firstRawSegmentStart = extractSegmentEdgeCoordinate(rawSegments[0], "start");
  const lastRawSegmentEnd = extractSegmentEdgeCoordinate(
    rawSegments[rawSegments.length - 1],
    "end",
  );

  const resolvedOrigin = originCoordinate ?? firstRawSegmentStart ?? stopEvents[0]?.coordinate ?? null;
  const resolvedDestination =
    destinationCoordinate ?? lastRawSegmentEnd ?? stopEvents[stopEvents.length - 1]?.coordinate ?? null;

  const totalMinutes = Math.max(elapsedMinutes, toNumber(totalDurationMinutes));
  const schedule = {
    estimatedDepartureAt,
    estimatedDepartureTimestamp,
    targetArrivalTime,
    totalMinutes,
  };

  const allPoints = [
    ...(resolvedOrigin ? [resolvedOrigin] : []),
    ...stopEvents.map((event) => event.coordinate),
    ...(resolvedDestination ? [resolvedDestination] : []),
  ];
  const viewport = computeRouteViewport(allPoints);

  return {
    originCoordinate: resolvedOrigin,
    destinationCoordinate: resolvedDestination,
    stopEvents,
    schedule,
    center: viewport.center,
    zoom: viewport.zoom,
    hasRouteCoordinates: allPoints.length > 0,
  };
}

function normalizeStepsFromSegments(segments = []) {
  return segments
    .map((segment) => {
      if (segment.transitType === "WALK") {
        return {
          type: "walk",
          distanceText:
            segment.distanceText ??
            segment.distance ??
            segment.raw?.distanceText ??
            segment.raw?.distance ??
            "도보 이동",
          minutes: toNumber(segment.durationMinutes),
        };
      }

      const stations = Array.isArray(segment.stations) ? segment.stations : [];
      const boardingStop =
        segment.startStation || stations[0]?.name || "승차 정류장";
      const arrivalStop =
        segment.endStation || stations[stations.length - 1]?.name || "하차 정류장";
      const boardingCoordinate = extractSegmentEdgeCoordinate(segment, "start");
      const arrivalCoordinate = extractSegmentEdgeCoordinate(segment, "end");
      const viaStops = stations
        .slice(1, Math.max(stations.length - 1, 1))
        .map((station) => station.name)
        .filter(Boolean);

      return {
        type: "bus",
        transitType: segment.transitType,
        transitName: segment.transitName || "버스",
        raw: segment.raw,
        routeNumber: segment.transitName || "버스",
        stopCount: viaStops.length + 1,
        minutes: toNumber(segment.durationMinutes),
        boardingStopName: boardingStop,
        boardingTime: segment.boardingTime ?? segment.startTime ?? "",
        boardingCoordinate,
        arrivalStopName: arrivalStop,
        arrivalTime: segment.arrivalTime ?? segment.endTime ?? "",
        arrivalCoordinate,
        viaStops,
      };
    })
    .filter(Boolean);
}

function formatTime(value) {
  if (!value) {
    return "";
  }

  if (typeof value === "string") {
    const parts = value.split(":");

    if (parts.length >= 2) {
      return `${parts[0]}:${parts[1]}`;
    }

    return value;
  }

  if (typeof value === "object") {
    const hour = String(
      value.hour ?? 0,
    ).padStart(2, "0");

    const minute = String(
      value.minute ?? 0,
    ).padStart(2, "0");

    return `${hour}:${minute}`;
  }

  return String(value);
}

function toNumber(value) {
  const parsed = Number(value);

  return Number.isFinite(parsed)
    ? parsed
    : 0;
}

function isAuthError(error) {
  return (
    error?.status === 401 ||
    error?.status === 403 ||
    error?.code === "C007" ||
    error?.code === "C005"
  );
}


function BusIcon({ size = 13, color = colors.white }) {
  return (
    <Svg
      height={size}
      viewBox="0 0 16 16"
      width={size}
    >
      <Path
        d="M4.2 1.5h7.6c1.1 0 2 .9 2 2v7.4c0 .9-.6 1.7-1.4 1.9v1.1c0 .3-.3.6-.6.6h-.7c-.3 0-.6-.3-.6-.6v-1H5.5v1c0 .3-.3.6-.6.6h-.7c-.3 0-.6-.3-.6-.6v-1.1c-.8-.3-1.4-1-1.4-1.9V3.5c0-1.1.9-2 2-2Zm.4 2.2v3.7h6.8V3.7H4.6Zm1 7.4a1.1 1.1 0 1 0 0-2.2 1.1 1.1 0 0 0 0 2.2Zm4.8-1.1a1.1 1.1 0 1 0 2.2 0 1.1 1.1 0 0 0-2.2 0Z"
        fill={color}
      />
    </Svg>
  );
}

function MapPinIcon({ color }) {
  return (
    <Svg
      height={26}
      viewBox="0 0 24 24"
      width={26}
    >
      <Path
        d="M12 2.5c-4.1 0-7.4 3.2-7.4 7.3 0 5.4 7.4 11.7 7.4 11.7s7.4-6.3 7.4-11.7c0-4.1-3.3-7.3-7.4-7.3Z"
        fill={color}
      />

      <Circle
        cx={12}
        cy={9.8}
        fill={colors.white}
        r={3.1}
      />
    </Svg>
  );
}

function ArrowDownIcon() {
  return (
    <Svg
      height={16}
      viewBox="0 0 16 16"
      width={16}
    >
      <Path
        d="M8 2v10M4.5 8.5 8 12l3.5-3.5"
        fill="none"
        stroke={colors.gray06}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={1.5}
      />
    </Svg>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.gray01,
  },

  header: {
    height: layout.headerHeight,
    flexShrink: 0,
    paddingHorizontal: layout.screenMargin,
    gap: layout.headerTitleGap,
    flexDirection: "row",
    alignItems: "center",
    borderBottomWidth: 1,
    borderBottomColor: colors.gray03,
    backgroundColor: colors.gray01,
  },

  backButton: {
    width: 24,
    height: 24,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },

  headerTitle: {
    fontFamily: "SUIT",
    fontSize: 20,
    fontWeight: "700",
    lineHeight: 28,
    color: colors.gray08,
  },

  detailBody: {
    flex: 1,
  },

  detailScroll: {
    flex: 1,
  },

  mapSection: {
    position: "relative",
    width: "100%",
    backgroundColor: colors.gray03,
    overflow: "hidden",
  },

  mapResizeHandle: {
    height: ROUTE_MAP_HANDLE_HEIGHT,
    width: "100%",
    backgroundColor: colors.white,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: colors.gray03,
    alignItems: "center",
    justifyContent: "center",
  },

  mapResizeHandleWeb: {
    cursor: "ns-resize",
    userSelect: "none",
    touchAction: "none",
  },

  mapResizeGrabber: {
    width: 44,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.gray05,
  },

  mapLoadingWrap: {
    position: "absolute",
    left: 16,
    right: 16,
    top: 12,
    alignItems: "center",
  },

  mapStatusBanner: {
    position: "absolute",
    left: 12,
    right: 12,
    top: 12,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: "rgba(255, 255, 255, 0.94)",
    borderWidth: 1,
    borderColor: colors.gray04,
    elevation: 2,
  },

  mapStatusText: {
    fontFamily: "SUIT",
    fontSize: 12,
    fontWeight: "600",
    color: colors.gray08,
  },

  mapBottomControls: {
    position: "absolute",
    right: 12,
    bottom: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },

  decisionOverlay: {
    flex: 1,
    paddingHorizontal: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(52, 56, 59, 0.36)",
  },

  decisionCard: {
    width: "100%",
    maxWidth: 328,
    padding: 24,
    borderRadius: 16,
    backgroundColor: colors.white,
  },

  decisionTitle: {
    fontFamily: "SUIT",
    fontSize: 17,
    fontWeight: "700",
    lineHeight: 23.8,
    color: colors.gray09,
  },

  decisionMessage: {
    marginTop: 10,
    fontFamily: "SUIT",
    fontSize: 14,
    fontWeight: "500",
    lineHeight: 21,
    color: colors.gray07,
  },

  decisionActions: {
    marginTop: 20,
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 10,
  },

  decisionSecondaryButton: {
    height: 40,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    backgroundColor: colors.gray03,
  },

  decisionSecondaryButtonText: {
    fontFamily: "SUIT",
    fontSize: 14,
    fontWeight: "700",
    color: colors.gray07,
  },

  decisionPrimaryButton: {
    height: 40,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    backgroundColor: colors.main,
  },

  decisionPrimaryButtonText: {
    fontFamily: "SUIT",
    fontSize: 14,
    fontWeight: "700",
    color: colors.white,
  },

  scrollContent: {
    paddingBottom: 48,
  },

  routeHeader: {
    paddingHorizontal: 24,
    paddingTop: 24,
    paddingBottom: 22,
  },

  routeTitleRow: {
    flexDirection: "row",
    alignItems: "center",
  },

  routeName: {
    flex: 1,
    marginRight: 12,
    fontFamily: "SUIT",
    fontSize: 22,
    fontWeight: "800",
    lineHeight: 30,
    color: colors.gray09,
  },








  timeline: {
    height: 22,
    marginHorizontal: 20,
    marginBottom: 26,
    flexDirection: "row",
    alignItems: "center",
    overflow: "hidden",
    borderRadius: 11,
    backgroundColor: colors.gray04,
  },

  timelineSegment: {
    height: "100%",
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
  },

  timelineWalkSegment: {
    backgroundColor: colors.gray04,
  },

  timelineBusSegment: {
    borderRadius: 11,
    backgroundColor: colors.bus,
  },

  timelineIcon: {
    width: 20,
    height: 20,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    backgroundColor: colors.gray06,
  },

  timelineBusIcon: {
    backgroundColor: colors.bus,
  },

  timelineTextWrap: {
    flex: 1,
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
  },

  timelineText: {
    fontFamily: "SUIT",
    fontSize: 12,
    fontWeight: "700",
    lineHeight: 14,
    includeFontPadding: false,
    textAlignVertical: "center",
    textAlign: "center",
    color: colors.gray07,
  },

  timelineTextOn: {
    color: colors.white,
  },

  routeArea: {
    paddingTop: 4,
  },

  placeRow: {
    minHeight: 64,
    paddingHorizontal: 24,
    flexDirection: "row",
    alignItems: "flex-start",
  },

  placeMarker: {
    width: 26,
    height: 26,
    marginTop: 4,
    marginRight: 12,
    alignItems: "center",
    justifyContent: "center",
  },

  placeTextGroup: {
    flex: 1,
    minWidth: 0,
  },

  placeLabel: {
    marginBottom: 2,
    fontFamily: "SUIT",
    fontSize: 11,
    fontWeight: "600",
    color: colors.gray06,
  },

  placeName: {
    fontFamily: "SUIT",
    fontSize: 16,
    fontWeight: "800",
    lineHeight: 22,
    color: colors.gray09,
  },

  placeAddress: {
    marginTop: 2,
    fontFamily: "SUIT",
    fontSize: 12,
    fontWeight: "500",
    lineHeight: 17,
    color: colors.gray06,
  },

  placeTime: {
    marginLeft: 10,
    marginTop: 18,
    fontFamily: "SUIT",
    fontSize: 15,
    fontWeight: "700",
    color: colors.gray08,
  },

  simpleConnector: {
    minHeight: 90,
    paddingLeft: 28,
    paddingRight: 24,
    flexDirection: "row",
  },

  simpleConnectorRail: {
    width: 24,
    marginRight: 16,
    alignItems: "center",
  },

  simpleConnectorLine: {
    width: 2,
    flex: 1,
    backgroundColor: colors.gray04,
  },

  simpleConnectorContent: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
  },

  moveIcon: {
    width: 30,
    height: 30,
    marginRight: 10,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 15,
    backgroundColor: colors.gray02,
  },

  moveTitle: {
    fontFamily: "SUIT",
    fontSize: 14,
    fontWeight: "700",
    color: colors.gray08,
  },

  moveDescription: {
    marginTop: 3,
    fontFamily: "SUIT",
    fontSize: 12,
    fontWeight: "500",
    color: colors.gray06,
  },

  stepsWrap: {
    marginTop: 14,
    marginBottom: 20,
  },

  walkStep: {
    height: 54,
    paddingLeft: 68,
    paddingRight: 20,
    justifyContent: "center",
  },

  walkStepInner: {
    flexDirection: "row",
    alignItems: "center",
  },

  walkStepIcon: {
    width: 18,
    height: 18,
    marginRight: 8,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 9,
    backgroundColor: colors.gray06,
  },

  walkText: {
    fontFamily: "SUIT",
    fontSize: 13,
    fontWeight: "700",
    color: colors.gray07,
  },

  dottedLine: {
    flex: 1,
    height: 1,
    marginHorizontal: 22,
    borderTopWidth: 2,
    borderStyle: "dotted",
    borderColor: colors.gray05,
  },

  walkMinutes: {
    fontFamily: "SUIT",
    fontSize: 13,
    fontWeight: "700",
    color: colors.gray07,
  },

  busStep: {
    minHeight: 172,
    paddingLeft: 28,
    paddingRight: 20,
    flexDirection: "row",
    backgroundColor: colors.gray02,
  },

  busRail: {
    width: 24,
    marginRight: 16,
    alignItems: "center",
  },

  stopCircleActive: {
    width: 20,
    height: 20,
    marginTop: 22,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    backgroundColor: colors.sub,
  },

  stopCircleInner: {
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: colors.bus,
  },

  railLine: {
    width: 2,
    flex: 1,
    backgroundColor: colors.bus,
  },

  stopCircleOff: {
    width: 20,
    height: 20,
    marginBottom: 22,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    backgroundColor: colors.gray04,
  },

  stopCircleOffInner: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.gray06,
  },

  busStepContent: {
    flex: 1,
    paddingVertical: 20,
  },

  stopHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },

  stopTitleGroup: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
  },

  stopName: {
    flexShrink: 1,
    fontFamily: "SUIT",
    fontSize: 14,
    fontWeight: "800",
    color: colors.gray09,
  },

  stopKind: {
    marginLeft: 8,
    fontFamily: "SUIT",
    fontSize: 14,
    fontWeight: "700",
    color: colors.gray07,
  },

  stopTime: {
    marginLeft: 8,
    fontFamily: "SUIT",
    fontSize: 13,
    fontWeight: "500",
    color: colors.gray06,
  },

  busInfoLine: {
    marginTop: 20,
    flexDirection: "row",
    alignItems: "center",
  },

  busBadge: {
    height: 24,
    paddingHorizontal: 8,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 4,
    backgroundColor: colors.bus,
  },

  busBadgeText: {
    marginLeft: 4,
    fontFamily: "SUIT",
    fontSize: 13,
    fontWeight: "800",
    color: colors.white,
  },

  busMoveText: {
    marginLeft: 8,
    fontFamily: "SUIT",
    fontSize: 13,
    fontWeight: "700",
    color: colors.bus,
  },

  busDottedLine: {
    flex: 1,
    height: 1,
    marginHorizontal: 14,
    borderTopWidth: 2,
    borderStyle: "dotted",
    borderColor: "#93E9B7",
  },

  busMinutes: {
    fontFamily: "SUIT",
    fontSize: 13,
    fontWeight: "800",
    color: colors.bus,
  },

  viaStops: {
    marginTop: 10,
    marginBottom: 18,
    gap: 8,
  },

  viaStopText: {
    fontFamily: "SUIT",
    fontSize: 12,
    fontWeight: "600",
    color: colors.gray07,
  },













  centerContainer: {
    flex: 1,
    paddingHorizontal: 24,
    alignItems: "center",
    justifyContent: "center",
  },

  loadingText: {
    marginTop: 14,
    fontFamily: "SUIT",
    fontSize: 14,
    fontWeight: "500",
    color: colors.gray06,
  },

  errorText: {
    textAlign: "center",
    fontFamily: "SUIT",
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 22,
    color: colors.gray07,
  },

  retryButton: {
    height: 44,
    marginTop: 18,
    paddingHorizontal: 24,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    backgroundColor: colors.main,
  },

  retryButtonPressed: {
    opacity: 0.8,
  },

  retryButtonText: {
    fontFamily: "SUIT",
    fontSize: 14,
    fontWeight: "700",
    color: colors.white,
  },
});

