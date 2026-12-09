import { isSearchKeywordReady } from "../../../utils/searchKeyword";
import { createThrottledTask } from "../../../utils/throttledTask";
import { ScreenTransition } from "../../../components/ScreenTransition";
import { useAndroidBackPress } from "../../../hooks/useAndroidBackPress";
import { RouteSearchLoadingScreen } from "../../../components/RouteSearchLoadingScreen";
import { DelayedLoading } from "../../../components/DelayedLoading";
import React, {
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Animated,
  AppState,
  Alert,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import Svg, { Path } from "react-native-svg";
import AsyncStorage from "@react-native-async-storage/async-storage";
import RouteBackIcon from "../../../../assets/images/L.svg";
import RouteArrowIcon from "../../../../assets/images/R_g.svg";
import RouteClearIcon from "../../../../assets/images/x.svg";

import { searchAddresses } from "../../../api/address/search";
import { saveArrivalNotification } from "../../../api/notifications/arrival";
import {
  searchFirstLastTransitRoutes,
  searchTransitRoutes,
} from "../../../api/transit/routes";
import { Header, LocationToggleButton } from "../../../components";
import { NaverMapView, preloadNaverMap } from "../../../components/NaverMapView";
import { MapLoadingOverlay } from "../../../components/MapLoadingOverlay";
import { NAVER_MAP_DEFAULT_CENTER } from "../../../config/naverMap";
import { flushCachedMapCenter, loadCachedMapCenter, readCachedMapCenter, rememberMapCenter } from "../../../utils/mapCenterCache";
import { getLocationErrorMessage } from "../../../utils/locationError";
import {
  normalizePlaceAddress,
  parseKoreanAddress,
} from "../../../utils/roadAddress";
import { RouteTimeline } from "../../../components/RouteTimeline";
import { reverseGeocode, watchCurrentCoordinate } from "../../../components/reverseGeocode";
import { AddressManagementScreen } from "../../AddressManagementScreen";
import { colors, layout, singleLineInputStyle, typography } from "../../../theme";
import { blurActiveElement } from "../../../utils/accessibility";
import { normalizeTimelineSegments } from "../../../utils/routeSegments";
import { getRouteSetupPlaces } from "../../../utils/routeSetupPlaces";
import { getArrivalNotificationPatch } from "../../../utils/arrivalNotificationPatch";
import { getDefaultReminderOffsets } from "../../../notifications/alarmMode";
import {
  formatSeoulTime,
  parseEstimatedDepartureAt,
} from "../../../utils/firstLastRouteSummary";

const DEFAULT_TIME = {
  period: "오후",
  hour: "01",
  minute: "00",
};
const LOCATION_CONSENT_KEY = "oneta.mapLocationConsent.v1";

const TIME_PICKER_ITEM_HEIGHT = 58;
const TIME_PICKER_VISIBLE_ITEMS = 3;

const PERIOD_OPTIONS = ["오전", "오후"];

const HOUR_OPTIONS = Array.from(
  { length: 12 },
  (_, index) =>
    String(index + 1).padStart(2, "0"),
);

const MINUTE_OPTIONS = Array.from(
  { length: 12 },
  (_, index) =>
    String(index * 5).padStart(2, "0"),
);

function normalizePickerMinute(minute) {
  const minuteNumber = Number(minute);

  if (!Number.isFinite(minuteNumber)) {
    return DEFAULT_TIME.minute;
  }

  const roundedMinute = Math.min(
    55,
    Math.max(0, Math.round(minuteNumber / 5) * 5),
  );

  return String(roundedMinute).padStart(2, "0");
}

function normalizePickerTime(time) {
  return {
    period: PERIOD_OPTIONS.includes(time?.period) ? time.period : DEFAULT_TIME.period,
    hour: HOUR_OPTIONS.includes(time?.hour) ? time.hour : DEFAULT_TIME.hour,
    minute: normalizePickerMinute(time?.minute),
  };
}

function createRoutePlace(place) {
  if (
    typeof place === "object" &&
    place !== null
  ) {
    const label =
      place.label ||
      place.name ||
      place.placeName ||
      place.address ||
      "";

    return {
      ...place,

      label,

      address:
        place.address ||
        place.detail ||
        place.roadAddress ||
        label,
    };
  }

  return {
    label: place || "",
    name: place || "",
    address: place || "",
    x: undefined,
    y: undefined,
  };
}

function preserveCoordinatesForSamePlace(previous, next) {
  const previousPlace = createRoutePlace(previous);
  const nextPlace = createRoutePlace(next);
  const previousText = getRoutePlaceText(previousPlace);
  const nextText = getRoutePlaceText(nextPlace);

  if (
    previousText &&
    previousText === nextText &&
    !Number.isFinite(Number(nextPlace.x)) &&
    !Number.isFinite(Number(nextPlace.y))
  ) {
    return {
      ...nextPlace,
      x: previousPlace.x,
      y: previousPlace.y,
    };
  }

  return nextPlace;
}

function parseInitialArrivalTime(value) {
  if (!value) {
    return DEFAULT_TIME;
  }

  let hourNumber;
  let minuteNumber;

  if (typeof value === "string") {
    const [hour = "0", minute = "0"] = value.split(":");
    hourNumber = Number(hour);
    minuteNumber = Number(minute);
  } else {
    hourNumber = Number(value.hour ?? 0);
    minuteNumber = Number(value.minute ?? 0);
  }

  if (!Number.isFinite(hourNumber) || !Number.isFinite(minuteNumber)) {
    return DEFAULT_TIME;
  }

  const period = hourNumber >= 12 ? "오후" : "오전";
  let hour12 = hourNumber % 12;

  if (hour12 === 0) {
    hour12 = 12;
  }

  return {
    period,
    hour: String(hour12).padStart(2, "0"),
    minute: normalizePickerMinute(minuteNumber),
  };
}

function createInitialRoutePlaces(initialValues) {
  return getRouteSetupPlaces(initialValues);
}

function createRoutePlaceFromSearchResult(
  result,
) {
  return createRoutePlace({
    label:
      result?.name ||
      result?.address ||
      result?.roadAddress ||
      "",

    name: result?.name,

    address:
      result?.address ||
      result?.roadAddress ||
      "",

    x: result?.x,
    y: result?.y,

    raw:
      result?.raw ??
      result,
  });
}

function createRoutePlaceFromMapSearchResult(
  result,
  coordinate,
) {
  const latitude = Number(
    coordinate?.latitude,
  );
  const longitude = Number(
    coordinate?.longitude,
  );

  return createRoutePlace({
    label:
      result?.name ||
      result?.address ||
      result?.roadAddress ||
      "",

    name: result?.name,

    address:
      result?.address ||
      result?.roadAddress ||
      "",

    x: Number.isFinite(longitude)
      ? longitude
      : result?.x,

    y: Number.isFinite(latitude)
      ? latitude
      : result?.y,

    latitude: Number.isFinite(latitude)
      ? latitude
      : result?.latitude,

    longitude: Number.isFinite(longitude)
      ? longitude
      : result?.longitude,

    raw:
      result?.raw ??
      result,
  });
}

function getRoutePlaceText(place) {
  return createRoutePlace(place).label;
}

async function lookupPinAddress(coordinate) {
  let timer;
  try {
    return await Promise.race([
      reverseGeocode(coordinate),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("주소 조회 시간이 초과되었습니다.")), 10000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function getRoutePlaceAddress(place) {
  const routePlace =
    createRoutePlace(place);

  return (
    routePlace.address ||
    routePlace.label
  );
}

function getMapCenterFromPlaces(origin, destination, activePlaceType) {
  const activePlace = activePlaceType === "destination" ? destination : origin;
  const fallbackPlace = activePlaceType === "destination" ? origin : destination;

  return getMapCenterFromPlace(activePlace) ?? getMapCenterFromPlace(fallbackPlace);
}

function getMapCenterFromPlace(place) {
  const routePlace = createRoutePlace(place);
  return getMapCoordinate(
    routePlace.y ?? routePlace.latitude ?? routePlace.lat,
    routePlace.x ?? routePlace.longitude ?? routePlace.lng ?? routePlace.lon,
  );
}

function getMapCoordinate(latitude, longitude) {
  const toNumber = value => typeof value === "string" && value.trim() ? Number(value) : value;
  const y = toNumber(latitude);
  const x = toNumber(longitude);
  if (!Number.isFinite(y) || Math.abs(y) > 90 || !Number.isFinite(x) || Math.abs(x) > 180) {
    return null;
  }
  return { latitude: y, longitude: x };
}

function isSameCoordinate(previous, coordinate) {
  return previous?.latitude === coordinate.latitude && previous?.longitude === coordinate.longitude;
}

function getDistanceMeters(from, to) {
  if (!from || !to) {
    return Infinity;
  }

  const fromLatitude = Number(from.latitude);
  const fromLongitude = Number(from.longitude);
  const toLatitude = Number(to.latitude);
  const toLongitude = Number(to.longitude);

  if (
    !Number.isFinite(fromLatitude) ||
    !Number.isFinite(fromLongitude) ||
    !Number.isFinite(toLatitude) ||
    !Number.isFinite(toLongitude)
  ) {
    return Infinity;
  }

  const earthRadiusMeters = 6371000;
  const toRadians = (degree) => (degree * Math.PI) / 180;
  const latitudeDelta = toRadians(toLatitude - fromLatitude);
  const longitudeDelta = toRadians(toLongitude - fromLongitude);
  const a =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(toRadians(fromLatitude)) *
      Math.cos(toRadians(toLatitude)) *
      Math.sin(longitudeDelta / 2) ** 2;

  return earthRadiusMeters * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getMapMarkersFromPlaces(places) {
  return places.map(getMapCenterFromPlace).filter(Boolean);
}

function getSearchResultAddresses(result) {
  return [
    result?.raw?.roadAddress,
    result?.raw?.road_address_name,
    result?.roadAddress,
    result?.address,
    result?.raw?.address,
    result?.raw?.address_name,
    result?.raw?.detail,
    result?.jibunAddress,
    result?.raw?.jibunAddress,
  ].filter(Boolean);
}

function getSearchMarkerAddress(result) {
  if (!result) return null;
  const addresses = getSearchResultAddresses(result).map(parseKoreanAddress).filter(Boolean);
  const roadAddress = addresses.find(({ type }) => type === "roadAddress")?.line ?? "";
  const jibunAddress = addresses.find(({ type }) => type === "jibunAddress")?.line ?? "";
  const address = roadAddress || jibunAddress;
  return address ? { address, roadAddress, jibunAddress, raw: result.raw } : null;
}

function sortPlacesByDistance(places, referenceCenter) {
  if (!referenceCenter || places.length < 2) {
    return places;
  }

  return places
    .map(place => ({ place, distance: getDistanceMeters(referenceCenter, getMapCenterFromPlace(place)) }))
    .sort((left, right) => left.distance - right.distance)
    .map(({ place }) => place);
}

function toTargetArrivalTime(time) {
  const hourNumber =
    Number(time.hour);

  const minuteNumber =
    Number(time.minute);

  const normalizedHour =
    time.period === "오후" &&
    hourNumber < 12
      ? hourNumber + 12
      : time.period === "오전" &&
          hourNumber === 12
        ? 0
        : hourNumber;

  return `${String(
    normalizedHour,
  ).padStart(2, "0")}:${String(
    minuteNumber,
  ).padStart(2, "0")}:00`;
}

function mapDayToApiValue(day) {
  const dayMap = {
    월: "MON",
    화: "TUE",
    수: "WED",
    목: "THU",
    금: "FRI",
    토: "SAT",
    일: "SUN",
  };

  return dayMap[day];
}

function pickReminderOffsets(
  reminders,
) {
  return Object.entries(reminders)
    .filter(([, selected]) => selected)
    .map(([minute]) => Number(minute))
    .sort((a, b) => a - b);
}

function createScheduleRouteDetails(route, routePlaces) {
  const routePayload = route?.raw ?? route;
  const origin = routePlaces?.origin;
  const destination = routePlaces?.destination;

  return {
    route: routePayload,
    origin:
      getRoutePlaceText(
        origin,
      ),
    destination:
      getRoutePlaceText(
        destination,
      ),
    originAddress:
      getRoutePlaceAddress(
        origin,
      ),
    destinationAddress:
      getRoutePlaceAddress(
        destination,
      ),
    // The schedule API validates these coordinates at the top level of
    // routeDetails. Keep the place objects as well for existing consumers.
    originX: origin?.x,
    originY: origin?.y,
    destX: destination?.x,
    destY: destination?.y,
    originPlace: origin,
    destinationPlace: destination,
  };
}

function getArrivalRegistrationErrorContent(error) {
  const serverMessage = String(error?.data?.message ?? "").trim();
  const message = serverMessage || error?.message || "";

  if (error?.status === 409) {
    if (/(최대|한도|초과|limit)/i.test(message)) {
      return {
        title: "일정 알림 개수 제한에 도달했습니다.",
        description:
          serverMessage ||
          "등록 가능한 일정 알림 수를 초과했습니다. 기존 알림을 정리한 뒤 다시 시도해주세요.",
      };
    }

    if (/(중복|이미.*등록|duplicate)/i.test(message)) {
      return {
        title: "이미 등록된 경로입니다.",
        description: "",
      };
    }

    return {
      title: "알림을 추가할 수 없습니다.",
      description:
        "같은 경로가 이미 등록되었거나 등록 가능한 일정 알림 개수에 도달했습니다. 등록된 알림을 확인해주세요.",
    };
  }

  return {
    title: "알림 등록에 실패했습니다.",
    description: message || "내 일정 알림 등록에 실패했습니다.",
  };
}

export function ScheduleAlarmAddScreen({
  backHandlingEnabled = true,
  initialStep = "form",
  initialValues,
  mapTitle = "알림 추가",
  onBackPress,
  onRouteConfigured,
  onSaveComplete,
  scheduleType = "NORMAL",
}) {
  const [routeName, setRouteName] =
    useState(() => initialValues?.routeName ?? "");

  const [
    arrivalTime,
    setArrivalTime,
  ] = useState(() =>
    parseInitialArrivalTime(
      initialValues?.arrivalTime ??
        initialValues?.targetArrivalTime,
    ),
  );

  const [
    isTimePickerVisible,
    setIsTimePickerVisible,
  ] = useState(false);

  const [step, setStep] =
    useState(initialStep);

  const [selectedRoute, setSelectedRoute] = useState(
    () => initialValues?.selectedRoute ?? null,
  );
  const [isNightOnlyAlarm, setIsNightOnlyAlarm] = useState(
    () => Boolean(initialValues?.selectedRoute),
  );

  const [
    routePlaces,
    setRoutePlaces,
  ] = useState(() => createInitialRoutePlaces(initialValues));

  const [
    activePlaceType,
    setActivePlaceType,
  ] = useState("origin");

  const [hasOpenedRouteMap, setHasOpenedRouteMap] = useState(() => initialStep === "route");
  const [routeMapSessionKey, setRouteMapSessionKey] = useState(0);
  const isRouteFlowStep = step === "routeSetup" || step === "route" || step === "addressList";
  const keepRouteMapMounted = isRouteFlowStep && (hasOpenedRouteMap || step === "route");

  useEffect(() => {
    if (!isRouteFlowStep && hasOpenedRouteMap) {
      setHasOpenedRouteMap(false);
    }
  }, [isRouteFlowStep, hasOpenedRouteMap]);

  useEffect(() => {
    if (step === "routeSetup") {
      preloadNaverMap?.()?.catch?.(() => null);
      loadCachedMapCenter?.()?.catch?.(() => null);
    }
  }, [step]);

  const isEditingExistingSchedule =
    initialValues?.notificationId !== undefined &&
    initialValues?.notificationId !== null &&
    initialValues?.notificationId !== "";
  const formHeaderTitle = isEditingExistingSchedule ? "경로 및 시간 재설정" : "알림 추가";

  const formattedTime =
    `${arrivalTime.period} ${arrivalTime.hour} : ${arrivalTime.minute}`;

  // A night-bus route is selected before this screen opens. Keep that route
  // as the source for the next screen even if the route object is normalized
  // asynchronously after the form has mounted.
  const hasPreselectedRoute = Boolean(initialValues?.selectedRoute);

  const handleNextPress = () => {
    if (!selectedRoute && !hasPreselectedRoute) {
      preloadNaverMap().catch(() => null);
      loadCachedMapCenter().catch(() => null);
    }
    setStep(selectedRoute || hasPreselectedRoute ? "alarmFinal" : "routeSetup");
  };

  const handleBackPress = () => {
    if (step === "alarmFinal") {
      setStep(isNightOnlyAlarm ? "form" : "routeResult");
      return;
    }

    if (step === "routeResult") {
      setStep("routeSetup");
      return;
    }

    if (step === "route") {
      if (initialStep === "route") {
        onBackPress?.();
        return;
      }

      setStep("routeSetup");
      return;
    }

    if (step === "addressList") {
      setStep("route");
      return;
    }

    if (step === "routeSetup") {
      if (initialStep === "routeSetup") {
        onBackPress?.();
        return;
      }

      setStep("form");
      return;
    }

    onBackPress?.();
  };

  useAndroidBackPress(() => {
    // The address screen owns its list/search/detail history.
    if (step === "addressList") return false;
    handleBackPress();
    return true;
  }, backHandlingEnabled);

  const renderStep = () => {
  if (step === "addressList") {
    return (
      <AddressManagementScreen
        backHandlingEnabled={backHandlingEnabled}
        onBackPress={handleBackPress}
        onAddressSelect={(address) => {
          setRoutePlaces((current) => ({
            ...current,
            [activePlaceType]: preserveCoordinatesForSamePlace(
              current[activePlaceType],
              {
                label:
                  address.name ||
                  address.placeName ||
                  address.address ||
                  address.detail,
                name:
                  address.name ||
                  address.placeName,
                address:
                  address.address ||
                  address.detail,
                x: address.x,
                y: address.y,
                raw: address,
              },
            ),
          }));
          setStep("routeSetup");
        }}
      />
    );
  }

  if (step === "routeSetup") {
    return (
      <ScheduleRouteSetupStep
        headerTitle={initialStep === "routeSetup" ? mapTitle : formHeaderTitle}
        onBackPress={handleBackPress}
        onNextPress={() =>
          setStep("routeResult")
        }
        onPlacePress={(type) => {
          preloadNaverMap().catch(() => null);
          setActivePlaceType(type);
          setHasOpenedRouteMap(true);
          setRouteMapSessionKey((value) => value + 1);
          setStep("route");
        }}
        places={routePlaces}
      />
    );
  }

  if (step === "routeResult") {
    return (
      <ScheduleRouteResultStep
        initialDestination={
          routePlaces.destination
        }
        initialOrigin={
          routePlaces.origin
        }
        scheduleType={scheduleType}
        onBackPress={
          handleBackPress
        }
        onNightOnlyRouteSelect={(route, places) => {
          setIsNightOnlyAlarm(true);
          setSelectedRoute(route);
          setRoutePlaces({
            origin: places.originPlace,
            destination: places.destinationPlace,
          });
          setStep("form");
        }}
        onRouteSelect={async (
          route,
          places,
        ) => {
          if (onRouteConfigured) {
            await onRouteConfigured(
              route,
              places,
            );

            return;
          }

          setSelectedRoute(route);
          setStep("alarmFinal");
        }}
      />
    );
  }

  if (step === "alarmFinal") {
    return (
      <ScheduleAlarmFinalStep
        initialValues={initialValues}
        notificationId={initialValues?.notificationId}
        initialReminderOffsetMinutes={initialValues?.reminderOffsetMinutes}
        initialRepeatDays={initialValues?.repeatDays}
        scheduleType={scheduleType}
        arrivalTime={
          arrivalTime
        }
        onBackPress={
          handleBackPress
        }
        onPrevPress={handleBackPress}
        onSavePress={
          onSaveComplete ??
          onBackPress
        }
        onResetRoutePress={() =>
          setStep("form")
        }
        route={
          selectedRoute ?? initialValues?.selectedRoute
        }
        routePlaces={
          routePlaces
        }
        routeName={
          routeName
        }
      />
    );
  }

  return (
    <View style={styles.screen}>
      <Header
        headerStyle={
          styles.header
        }
        onBackPress={
          handleBackPress
        }
        title={formHeaderTitle}
        titleStyle={
          styles.headerTitle
        }
        type="back"
      />

      <ScrollView
        automaticallyAdjustKeyboardInsets={Platform.OS === "ios"}
        contentContainerStyle={styles.formScrollContent}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.content}>
          <Text style={styles.heading}>
            매일 이용하는 경로를
            등록해주세요
          </Text>

          <Text style={styles.label}>
            경로 이름을 입력해주세요
            (선택)
          </Text>

          <TextInput
            onChangeText={
              setRouteName
            }
            placeholder="경로 01"
            placeholderTextColor={
              colors.gray06
            }
            style={
              styles.textInput
            }
            value={routeName}
            underlineColorAndroid="transparent"
          />

          <Text
            style={[
              styles.label,
              styles.timeLabel,
            ]}
          >
            몇 시까지 도착하고
            싶으신가요?
          </Text>

          <Pressable
            accessibilityRole="button"
            onPress={() => {
              blurActiveElement();

              setIsTimePickerVisible(
                true,
              );
            }}
            style={
              styles.timeInput
            }
          >
            <Text
              style={
                styles.timeInputText
              }
            >
              {formattedTime}
            </Text>

            <ChevronDownIcon />
          </Pressable>
        </View>

        <View style={styles.footer}>
          <Pressable
            accessibilityRole="button"
            onPress={onBackPress}
            style={
              styles.cancelButton
            }
          >
            <Text
              style={
                styles.cancelButtonText
              }
            >
              취소
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            onPress={
              handleNextPress
            }
            style={
              styles.nextButton
            }
          >
            <Text
              style={
                styles.nextButtonText
              }
            >
              다음
            </Text>
          </Pressable>
        </View>
      </ScrollView>

      {isTimePickerVisible && <TimePickerSheet
        onClose={() => {
          blurActiveElement();

          setIsTimePickerVisible(
            false,
          );
        }}
        onConfirm={(time) => {
          blurActiveElement();

          setArrivalTime(time);

          setIsTimePickerVisible(
            false,
          );
        }}
        value={arrivalTime}
        visible={
          isTimePickerVisible
        }
      />}
    </View>
  );
  };
  const transitionDepth = { form: 0, routeSetup: 1, route: 2, addressList: 3, routeResult: 2, alarmFinal: 3 }[step] ?? 0;
  if (!keepRouteMapMounted) {
    return (
      <ScreenTransition transitionKey={step} transitionDepth={transitionDepth} animateOnMount={false}>
        {renderStep()}
      </ScreenTransition>
    );
  }

  return (
    <ScreenTransition transitionKey={step} transitionDepth={transitionDepth} animateOnMount={false}>
      <View
        pointerEvents={step === "route" ? "auto" : "none"}
        style={step === "route" ? styles.routeMapLayer : styles.routeMapHidden}
      >
        <ScheduleRouteMapStep
          activePlaceType={activePlaceType}
          headerTitle={initialStep === "route" ? "경로 재설정" : mapTitle}
          initialDestination={routePlaces.destination}
          initialOrigin={routePlaces.origin}
          isVisible={step === "route"}
          onBackPress={handleBackPress}
          onPlaceSelect={(type, place) => {
            setRoutePlaces((current) => ({
              ...current,
              [type]: preserveCoordinatesForSamePlace(current[type], place),
            }));
            setStep("routeSetup");
          }}
          onAddressListPress={() => setStep("addressList")}
          resetSessionKey={routeMapSessionKey}
          selectionMode
        />
      </View>
      {step !== "route" ? renderStep() : null}
    </ScreenTransition>
  );
}

function ScheduleRouteSetupStep({
  headerTitle = "알림 추가",
  onBackPress,
  onNextPress,
  onPlacePress,
  places,
}) {
  const originText =
    getRoutePlaceText(places.origin);

  const destinationText =
    getRoutePlaceText(places.destination);

  const hasOriginCoordinates =
    Number.isFinite(Number(places.origin?.x)) &&
    Number.isFinite(Number(places.origin?.y));

  const hasDestinationCoordinates =
    Number.isFinite(Number(places.destination?.x)) &&
    Number.isFinite(Number(places.destination?.y));

  const canGoNext =
    Boolean(originText) &&
    Boolean(destinationText) &&
    hasOriginCoordinates &&
    hasDestinationCoordinates;

  return (
    <View style={styles.screen}>
      <Header
        headerStyle={
          styles.header
        }
        onBackPress={
          onBackPress
        }
        title={headerTitle}
        titleStyle={
          styles.headerTitle
        }
        type="back"
      />

      <View
        style={
          styles.routeSetupContent
        }
      >
        <Text
          style={
            styles.routeSetupHeading
          }
        >
          출발지와 도착지를 지정해주세요.
        </Text>

        <PlaceSelectField
          label="출발지"
          onPress={() =>
            onPlacePress("origin")
          }
          place={places.origin}
          placeholder="출발지를 지정해주세요."
        />

        <PlaceSelectField
          label="도착지"
          onPress={() =>
            onPlacePress("destination")
          }
          place={places.destination}
          placeholder="도착지를 지정해주세요."
        />

        {originText && destinationText && !canGoNext ? (
          <Text style={styles.placeSelectDetail}>
            좌표를 확인할 수 없습니다. 출발지와 도착지를 다시 선택해주세요.
          </Text>
        ) : null}
      </View>

      <View style={styles.footer}>
        <Pressable
          accessibilityRole="button"
          onPress={onBackPress}
          style={
            styles.cancelButton
          }
        >
          <Text
            style={
              styles.cancelButtonText
            }
          >
            이전
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          disabled={!canGoNext}
          onPress={onNextPress}
          style={[
            styles.nextButton,
            !canGoNext &&
              styles.nextButtonDisabled,
          ]}
        >
          <Text
            style={[
              styles.nextButtonText,
              !canGoNext &&
                styles.nextButtonTextDisabled,
            ]}
          >
            다음
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

function PlaceSelectField({
  label,
  onPress,
  placeholder,
  place,
}) {
  const value =
    getRoutePlaceText(place);

  const address =
    value
      ? getRoutePlaceAddress(place)
      : "";

  const hasDetail =
    Boolean(address) &&
    address !== value;

  return (
    <View
      style={
        styles.placeSelectGroup
      }
    >
      <Text
        style={
          styles.placeSelectLabel
        }
      >
        {label}
      </Text>

      <Pressable
        accessibilityRole="button"
        onPress={onPress}
        style={
          styles.placeSelectButton
        }
      >
        <View
          style={
            styles.placeSelectTextGroup
          }
        >
          <Text
            numberOfLines={1}
            style={[
              styles.placeSelectText,
              value &&
                styles.placeSelectTextFilled,
            ]}
          >
            {value || placeholder}
          </Text>

          {hasDetail ? (
            <Text
              numberOfLines={1}
              style={
                styles.placeSelectDetail
              }
            >
              {address}
            </Text>
          ) : null}
        </View>

        <ChevronRightIcon />
      </Pressable>
    </View>
  );
}

export function ScheduleRouteMapStep({
  headerTitle = "경로 설정",
  activePlaceType: initialActivePlaceType = "origin",
  initialDestination,
  initialOrigin,
  isVisible = true,
  onBackPress,
  onConfirm,
  onAddressListPress,
  onPlaceSelect,
  resetSessionKey = 0,
  selectionMode = false,
}) {
  const { height } =
    useWindowDimensions();

  const SHEET_COLLAPSED_VISIBLE_HEIGHT =
    36;
  const PIN_RESULT_ROW_HEIGHT = 64;
  const PIN_MAX_VISIBLE_ITEMS = 3;
  const PIN_LIST_MAX_HEIGHT = PIN_RESULT_ROW_HEIGHT * PIN_MAX_VISIBLE_ITEMS;
  const SHEET_CHROME_HEIGHT = 106;

  const sheetHeight =
    Math.round(
      (height * 3) / 8,
    );

  const SHEET_EXPANDED_OFFSET = 0;

  const SHEET_COLLAPSED_OFFSET =
    Math.max(
      sheetHeight -
        SHEET_COLLAPSED_VISIBLE_HEIGHT,
      0,
    );

  const [
    placeKeyword,
    setPlaceKeyword,
  ] = useState("");

  const placeSearchInputRef =
    useRef(null);

  /*
   * 遺紐⑥뿉??媛?몄삩 ?꾩옱 二쇱냼瑜?
   * 珥덇린媛믪쑝濡??ъ슜
   */
  const [
    origin,
    setOrigin,
  ] = useState(() =>
    createRoutePlace(
      initialOrigin,
    ),
  );

  const [
    destination,
    setDestination,
  ] = useState(() =>
    createRoutePlace(
      initialDestination,
    ),
  );

  /*
   * 二쇱냼 API媛 鍮꾨룞湲곕줈 ?꾨즺?섍린 ?뚮Ц??
   * initialOrigin / initialDestination
   * 蹂寃???state ?숆린??
   */
  const hasEditedOrigin =
    useRef(false);

  const hasEditedDestination =
    useRef(false);

  useEffect(() => {
    if (
      hasEditedOrigin.current
    ) {
      return;
    }

    setOrigin(
      createRoutePlace(
        initialOrigin,
      ),
    );
  }, [initialOrigin]);

  useEffect(() => {
    if (
      hasEditedDestination.current
    ) {
      return;
    }

    setDestination(
      createRoutePlace(
        initialDestination,
      ),
    );
  }, [initialDestination]);

  const [
    activePlaceType,
    setActivePlaceType,
  ] = useState(initialActivePlaceType);
  const lastResetSessionKeyRef = useRef(resetSessionKey);

  useEffect(() => {
    setActivePlaceType(initialActivePlaceType);
  }, [initialActivePlaceType]);

  const [
    placeResults,
    setPlaceResults,
  ] = useState([]);

  const [
    isSearchingPlaces,
    setIsSearchingPlaces,
  ] = useState(false);

  const [
    placeSearchError,
    setPlaceSearchError,
  ] = useState("");
  const [isSearchResultsHidden, setIsSearchResultsHidden] = useState(false);

  const [userLocation, setUserLocation] = useState(null);

  const [
    mapSelectedCoordinate,
    setMapSelectedCoordinate,
  ] = useState(null);

  const initialMapCenterRef = useRef(null);
  initialMapCenterRef.current ??= getMapCenterFromPlaces(origin, destination, initialActivePlaceType)
    ?? NAVER_MAP_DEFAULT_CENTER;
  const [mapCamera, setMapCamera] = useState(() => {
    const cachedCenter = readCachedMapCenter();
    return {
      center: cachedCenter === null ? initialMapCenterRef.current : cachedCenter,
      zoom: 15,
      bearing: 0,
      tilt: 0,
    };
  });
  const isMapCenterReady = mapCamera.center !== undefined;

  const [isMapLoading, setIsMapLoading] = useState(true);
  const [locationMode, setLocationMode] = useState("off");
  const locationModeRef = useRef("off");
  const isLocationEnabled = locationMode !== "off";
  const isFollowingLocation = locationMode === "follow";
  const [isLocationConsentVisible, setIsLocationConsentVisible] = useState(false);
  const [currentLocationError, setCurrentLocationError] = useState(null);
  const [isCoarseLocation, setIsCoarseLocation] = useState(false);
  const hasLocationConsentRef = useRef(false);
  const locationConsentReadRef = useRef(null);
  const stopLocationWatchRef = useRef(null);

  const [
    mapSelectedResults,
    setMapSelectedResults,
  ] = useState([]);

  const [
    selectedMapResultIndex,
    setSelectedMapResultIndex,
  ] = useState(0);

  const [
    isReverseGeocoding,
    setIsReverseGeocoding,
  ] = useState(false);

  const [
    mapSelectionError,
    setMapSelectionError,
  ] = useState("");
  const mapSelectionScrollRef = useRef(null);
  const [mapSelectionScrollOffset, setMapSelectionScrollOffset] = useState(0);
  const [mapSelectionViewportHeight, setMapSelectionViewportHeight] = useState(PIN_LIST_MAX_HEIGHT);
  const [mapSelectionContentHeight, setMapSelectionContentHeight] = useState(0);

  const mapPressRequestIdRef =
    useRef(0);

  const trimmedPlaceKeyword =
    placeKeyword.trim();

  const hasPlaceKeyword =
    trimmedPlaceKeyword.length >
    0;

  const searchReferenceCenterRef = useRef(initialMapCenterRef.current);
  searchReferenceCenterRef.current = mapCamera.center ?? initialMapCenterRef.current;
  const pinSearchControllerRef = useRef(null);
  const keywordSearchControllerRef = useRef(null);
  const keywordSearchThrottleRef = useRef(null);
  if (!keywordSearchThrottleRef.current) keywordSearchThrottleRef.current = createThrottledTask(1000);

  useEffect(() => () => {
    locationConsentReadRef.current = null;
    mapPressRequestIdRef.current += 1;
    pinSearchControllerRef.current?.abort();
    keywordSearchControllerRef.current?.abort();
    keywordSearchThrottleRef.current.cancel();
    flushCachedMapCenter();
  }, []);

  useEffect(() => {
    if (isMapCenterReady) return;

    let isActive = true;
    loadCachedMapCenter().then(center => {
      if (!isActive) return;
      setMapCamera(previous => previous.center ? previous : {
        ...previous, center: center ?? initialMapCenterRef.current,
      });
    });
    return () => { isActive = false; };
  }, [isMapCenterReady]);

  useEffect(() => {
    if (mapCamera.center) rememberMapCenter(mapCamera.center);
  }, [mapCamera.center]);

  useEffect(() => {
    if (lastResetSessionKeyRef.current === resetSessionKey) return;
    lastResetSessionKeyRef.current = resetSessionKey;
    pinSearchControllerRef.current?.abort();
    keywordSearchControllerRef.current?.abort();
    keywordSearchThrottleRef.current.cancel();
    mapPressRequestIdRef.current += 1;
    placeSearchInputRef.current?.blur?.();
    setPlaceKeyword("");
    setPlaceResults([]);
    setPlaceSearchError("");
    setIsSearchingPlaces(false);
    setIsSearchResultsHidden(false);
    setMapSelectedCoordinate(null);
    setMapSelectedResults([]);
    setSelectedMapResultIndex(0);
    setMapSelectionError("");
    setIsReverseGeocoding(false);
    setMapSelectionScrollOffset(0);
    setMapSelectionContentHeight(0);
    locationModeRef.current = "off";
    setLocationMode("off");
    stopLocationWatchRef.current?.();
    stopLocationWatchRef.current = null;
    setUserLocation(null);
    setCurrentLocationError(null);
    setIsCoarseLocation(false);
    setIsLocationConsentVisible(false);
    setIsSheetCollapsed(false);
    lastSheetOffset.current = SHEET_EXPANDED_OFFSET;
    sheetTranslateY?.setValue?.(SHEET_EXPANDED_OFFSET);
  }, [resetSessionKey]);

  useEffect(() => {
    function stopWatch() {
      stopLocationWatchRef.current?.();
      stopLocationWatchRef.current = null;
    }

    function startWatch() {
      if (!isVisible || stopLocationWatchRef.current || locationModeRef.current === "off") return;

      stopLocationWatchRef.current = watchCurrentCoordinate(coordinate => {
        if (locationModeRef.current === "off") return;
        setUserLocation(previous => isSameCoordinate(previous, coordinate) ? previous : coordinate);
        if (locationModeRef.current === "follow") {
          setMapCamera(previous => isSameCoordinate(previous.center, coordinate)
            ? previous : { ...previous, center: coordinate });
        }
      }, error => {
        if (locationModeRef.current === "off") return;
        locationModeRef.current = "off";
        setLocationMode("off");
        setUserLocation(null);
        setIsCoarseLocation(false);
        setCurrentLocationError(error);
      }, {
        onAccuracyStatus: status => {
          if (locationModeRef.current !== "off") setIsCoarseLocation(status === "coarse");
        },
      });
    }

    if (!isVisible) {
      stopWatch();
      flushCachedMapCenter();
      return undefined;
    }

    const listener = AppState.addEventListener("change", state => {
      if (state === "background") {
        stopWatch();
        setUserLocation(null);
        flushCachedMapCenter();
      } else if (state === "active") {
        startWatch();
      }
    });
    if (isLocationEnabled && AppState.currentState !== "background") startWatch();

    return () => {
      listener.remove();
      stopWatch();
    };
  }, [isLocationEnabled, isVisible]);

  const followLocation = () => {
    locationModeRef.current = "follow";
    setLocationMode("follow");
    setCurrentLocationError(null);
  };

  const pauseLocationFollow = () => {
    if (locationModeRef.current !== "follow") return;
    locationModeRef.current = "display";
    setLocationMode("display");
  };

  const handleMapPan = () => {
    pauseLocationFollow();
    if (hasPlaceKeyword && !isSearchResultsHidden) {
      setIsSearchResultsHidden(true);
      placeSearchInputRef.current?.blur?.();
    }
  };

  const handlePlaceInputFocus = () => {
    if (isSearchResultsHidden) {
      setIsSearchResultsHidden(false);
    }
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

    const request = AsyncStorage.getItem(LOCATION_CONSENT_KEY).catch(() => null);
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
    AsyncStorage.setItem(LOCATION_CONSENT_KEY, "accepted").catch(() => null);
    setIsLocationConsentVisible(false);
    followLocation();
  };

  const sheetTranslateY =
    useRef(
      new Animated.Value(
        SHEET_EXPANDED_OFFSET,
      ),
    ).current;

  const lastSheetOffset =
    useRef(
      SHEET_EXPANDED_OFFSET,
    );
  const [isSheetCollapsed, setIsSheetCollapsed] = useState(false);

  const hasMapSelection = Boolean(mapSelectedCoordinate);
  const showMapSelectionSheet =
    hasMapSelection && !isReverseGeocoding && mapSelectedResults.length > 0;
  const visiblePinItemCount = Math.min(
    Math.max(mapSelectedResults.length, 1),
    PIN_MAX_VISIBLE_ITEMS,
  );
  const pinListViewportHeight = visiblePinItemCount * PIN_RESULT_ROW_HEIGHT;
  const selectionStatusHeight = mapSelectionError ? 44 : 0;
  const activeSheetHeight = showMapSelectionSheet
    ? Math.min(
      Math.round(height * 0.65),
      Math.max(SHEET_CHROME_HEIGHT + pinListViewportHeight + selectionStatusHeight, 176),
    )
    : sheetHeight;
  const activeSheetCollapsedOffset = Math.max(
    activeSheetHeight - SHEET_COLLAPSED_VISIBLE_HEIGHT,
    0,
  );
  const sheetCollapsedOffsetRef = useRef(SHEET_COLLAPSED_OFFSET);
  sheetCollapsedOffsetRef.current = activeSheetCollapsedOffset;

  const expandRouteSheet = (animateFromBottom = false, targetHeight = activeSheetHeight) => {
    const startOffset = animateFromBottom
      ? Math.max(targetHeight, sheetHeight, 220)
      : lastSheetOffset.current;
    lastSheetOffset.current = SHEET_EXPANDED_OFFSET;
    setIsSheetCollapsed(false);
    if (animateFromBottom || startOffset > SHEET_EXPANDED_OFFSET) {
      if (animateFromBottom) {
        sheetTranslateY?.setValue?.(startOffset);
      }
      if (typeof Animated?.spring === "function") {
        Animated.spring(sheetTranslateY, {
          toValue: SHEET_EXPANDED_OFFSET,
          useNativeDriver: false,
        })?.start?.();
      } else {
        sheetTranslateY?.setValue?.(SHEET_EXPANDED_OFFSET);
      }
    } else {
      sheetTranslateY?.setValue?.(SHEET_EXPANDED_OFFSET);
    }
  };

  const panResponder =
    useRef(
      PanResponder.create({
        onMoveShouldSetPanResponder:
          (
            _,
            gestureState,
          ) =>
            Math.abs(
              gestureState.dy,
            ) > 4,

        onPanResponderMove: (
          _,
          gestureState,
        ) => {
          const collapsedOffset = sheetCollapsedOffsetRef.current;
          const nextOffset =
            Math.min(
              Math.max(
                lastSheetOffset.current +
                  gestureState.dy,

                SHEET_EXPANDED_OFFSET,
              ),

              collapsedOffset,
            );

          sheetTranslateY?.setValue?.(
            nextOffset,
          );
        },

        onPanResponderRelease: (
          _,
          gestureState,
        ) => {
          const collapsedOffset = sheetCollapsedOffsetRef.current;
          const releasedOffset =
            Math.min(
              Math.max(
                lastSheetOffset.current +
                  gestureState.dy,

                SHEET_EXPANDED_OFFSET,
              ),

              collapsedOffset,
            );

          const snapMiddle =
            (SHEET_EXPANDED_OFFSET +
              collapsedOffset) /
            2;

          const nextOffset =
            releasedOffset <
            snapMiddle
              ? SHEET_EXPANDED_OFFSET
              : collapsedOffset;

          lastSheetOffset.current =
            nextOffset;
          setIsSheetCollapsed(nextOffset > SHEET_EXPANDED_OFFSET);

          Animated?.spring?.(
            sheetTranslateY,
            {
              toValue:
                nextOffset,

              useNativeDriver:
                false,
            },
          )?.start?.();
        },

        onPanResponderTerminate: (
          _,
          gestureState,
        ) => {
          const collapsedOffset = sheetCollapsedOffsetRef.current;
          const releasedOffset =
            Math.min(
              Math.max(
                lastSheetOffset.current +
                  gestureState.dy,

                SHEET_EXPANDED_OFFSET,
              ),

              collapsedOffset,
            );

          const snapMiddle =
            (SHEET_EXPANDED_OFFSET +
              collapsedOffset) /
            2;

          const nextOffset =
            releasedOffset <
            snapMiddle
              ? SHEET_EXPANDED_OFFSET
              : collapsedOffset;

          lastSheetOffset.current =
            nextOffset;
          setIsSheetCollapsed(nextOffset > SHEET_EXPANDED_OFFSET);

          Animated?.spring?.(
            sheetTranslateY,
            {
              toValue:
                nextOffset,

              useNativeDriver:
                false,
            },
          )?.start?.();
        },
      }),
    ).current;

  /*
   * ?μ냼 寃??
   */
  useEffect(() => {
    if (
      !hasPlaceKeyword
    ) {
      keywordSearchThrottleRef.current.cancel();
      setPlaceResults([]);
      setPlaceSearchError("");
      setIsSearchingPlaces(
        false,
      );

      return undefined;
    }

    let isActive = true;

    const controller =
      new AbortController();

    keywordSearchControllerRef.current = controller;

    keywordSearchThrottleRef.current.schedule(
        async () => {
          if (controller.signal.aborted) return;
          setIsSearchingPlaces(
            true,
          );

          setPlaceSearchError("");

          try {
            const nextResults =
              await searchAddresses({
                keyword:
                  trimmedPlaceKeyword,

                signal:
                  controller.signal,
              });

            if (isActive && !controller.signal.aborted) {
              const normalizedResults =
                Array.isArray(
                  nextResults,
                )
                  ? nextResults
                  : [];

              const sortedResults = sortPlacesByDistance(normalizedResults, searchReferenceCenterRef.current);
              setPlaceResults(sortedResults);
              if (locationModeRef.current !== "follow") {
                const center = getMapMarkersFromPlaces(sortedResults)[0];
                if (center) setMapCamera(previous => ({ ...previous, center }));
              }
            }
          } catch (error) {
            if (
              isActive && !controller.signal.aborted &&
              error?.name !==
                "AbortError"
            ) {
              setPlaceResults(
                [],
              );

              setPlaceSearchError(
                error?.message ??
                  "장소 검색에 실패했습니다.",
              );
            }
          } finally {
            if (isActive && !controller.signal.aborted) {
              setIsSearchingPlaces(
                false,
              );
            }
          }
        },
        () => isSearchKeywordReady(trimmedPlaceKeyword),
      );

    return () => {
      isActive = false;

      controller.abort();
    };
  }, [
    hasPlaceKeyword,
    trimmedPlaceKeyword,
    placeKeyword,
  ]);

  const handlePlaceKeywordChange = (
    value,
  ) => {
    pinSearchControllerRef.current?.abort();
    keywordSearchControllerRef.current?.abort();
    if (value.trim()) pauseLocationFollow();
    mapPressRequestIdRef.current +=
      1;

    setMapSelectedCoordinate(null);
    setMapSelectedResults([]);
    setSelectedMapResultIndex(0);
    setMapSelectionError("");
    setIsReverseGeocoding(false);
    setIsSearchResultsHidden(false);
    setPlaceKeyword(value);
    if (value.trim()) {
      setMapCamera(previous => previous.zoom === 13 ? previous : { ...previous, zoom: 13 });
    }
  };

  const handleMapPress = async ({
    latitude,
    longitude,
  }, markerResult) => {
    const coordinate = getMapCoordinate(latitude, longitude);
    if (!coordinate) return;
    const { latitude: resolvedLatitude, longitude: resolvedLongitude } = coordinate;

    pinSearchControllerRef.current?.abort();
    keywordSearchControllerRef.current?.abort();
    keywordSearchThrottleRef.current.cancel();
    const pinController = new AbortController();
    pinSearchControllerRef.current = pinController;
    pauseLocationFollow();

    const requestId =
      mapPressRequestIdRef.current +
      1;

    mapPressRequestIdRef.current =
      requestId;

    setMapSelectedCoordinate(
      coordinate,
    );
    setMapSelectedResults([]);
    setSelectedMapResultIndex(0);
    setMapSelectionError("");
    setMapSelectionScrollOffset(0);
    setMapSelectionContentHeight(0);
    mapSelectionScrollRef.current?.scrollTo?.({ y: 0, animated: false });
    setPlaceKeyword("");
    setPlaceResults([]);
    setPlaceSearchError("");
    setIsSearchResultsHidden(false);
    setIsReverseGeocoding(true);

    placeSearchInputRef.current?.blur?.();

    try {
      const geocoded = getSearchMarkerAddress(markerResult) ?? await lookupPinAddress(coordinate);

      if (
        pinController.signal.aborted || requestId !==
        mapPressRequestIdRef.current
      ) {
        return;
      }

      const rawPinAddress = geocoded?.roadAddress || geocoded?.address || geocoded?.jibunAddress || "";
      const pinAddress = typeof normalizePlaceAddress === "function"
        ? normalizePlaceAddress(rawPinAddress)
        : rawPinAddress.trim();

      if (!pinAddress) {
        throw new Error("선택한 위치의 주소 정보가 없습니다.");
      }

      let searchResults = [];
      let searchErrorMessage = "";

      if (typeof searchAddresses === "function") {
        try {
          const found = await searchAddresses({
            keyword: pinAddress,
            fallbackToGeocodedAddress: false,
            signal: pinController.signal,
          });
          if (pinController.signal.aborted) return;
          searchResults = Array.isArray(found) ? found : [];
        } catch (searchError) {
          searchErrorMessage = searchError?.message || "업체 목록을 불러오지 못했습니다.";
        }
      }

      if (
        pinController.signal.aborted || requestId !==
        mapPressRequestIdRef.current
      ) {
        return;
      }

      const mergedResults = markerResult
        ? [
            markerResult,
            ...searchResults.filter(
              (item) =>
                item?.id !== markerResult?.id &&
                !(item?.name && item.name === markerResult?.name && (item?.address || item?.roadAddress) === (markerResult?.address || markerResult?.roadAddress)),
            ),
          ]
        : searchResults;
      const baseResults = mergedResults;

      const normalizedResults = baseResults.map((result, index) => {
        const resolvedAddress = result?.address || result?.roadAddress || pinAddress;
        const resolvedName = result?.name || resolvedAddress || pinAddress;
        return {
          ...result,
          id: result?.id ?? `map-${resolvedLatitude}-${resolvedLongitude}-${index}`,
          name: resolvedName,
          address: resolvedAddress,
          roadAddress: result?.roadAddress || resolvedAddress,
        };
      });

      const fallbackResult = {
        id: `map-${resolvedLatitude}-${resolvedLongitude}`,
        name: pinAddress,
        address: pinAddress,
        roadAddress: geocoded.roadAddress ? pinAddress : "",
        x: resolvedLongitude,
        y: resolvedLatitude,
        latitude: resolvedLatitude,
        longitude: resolvedLongitude,
        raw: geocoded.raw,
      };

      const nextResults =
        normalizedResults.length > 0
          ? normalizedResults
          : [fallbackResult];
      const nextVisibleCount = Math.min(
        Math.max(nextResults.length, 1),
        PIN_MAX_VISIBLE_ITEMS,
      );
      const nextTargetHeight = Math.min(
        Math.round(height * 0.65),
        Math.max(
          SHEET_CHROME_HEIGHT +
            nextVisibleCount * PIN_RESULT_ROW_HEIGHT +
            (normalizedResults.length === 0 && searchErrorMessage ? 44 : 0),
          176,
        ),
      );

      setMapSelectedResults(nextResults);

      setMapSelectionError(normalizedResults.length === 0 ? searchErrorMessage : "");
      expandRouteSheet(selectionMode, nextTargetHeight);
    } catch (error) {
      if (
        pinController.signal.aborted || requestId !==
        mapPressRequestIdRef.current
      ) {
        return;
      }

      const fallbackTargetHeight = Math.min(
        Math.round(height * 0.65),
        Math.max(SHEET_CHROME_HEIGHT + PIN_RESULT_ROW_HEIGHT + 44, 176),
      );
      setMapSelectedResults([{
        id: `map-${resolvedLatitude}-${resolvedLongitude}`,
        name: markerResult?.name || "선택한 위치",
        address: `${resolvedLatitude.toFixed(6)}, ${resolvedLongitude.toFixed(6)}`,
        roadAddress: "",
        x: resolvedLongitude,
        y: resolvedLatitude,
        latitude: resolvedLatitude,
        longitude: resolvedLongitude,
        raw: markerResult?.raw ?? coordinate,
      }]);
      setMapSelectionError("선택한 위치의 주소를 확인하지 못했습니다.");
      expandRouteSheet(selectionMode, fallbackTargetHeight);
    } finally {
      if (
        requestId ===
        mapPressRequestIdRef.current
      ) {
        setIsReverseGeocoding(false);
      }
    }
  };

  const handleMapCameraIdle = ({ latitude, longitude, zoom, bearing, tilt }) => {
    const center = getMapCoordinate(latitude, longitude);
    if (!center) return;
    const following = locationModeRef.current === "follow";

    setMapCamera(previous => {
      const nextCenter = following ? previous.center : center;
      const nextZoom = Number.isFinite(zoom) ? zoom : previous.zoom;
      const nextBearing = Number.isFinite(bearing) ? bearing : previous.bearing;
      const nextTilt = Number.isFinite(tilt) ? tilt : previous.tilt;
      const sameCenter = previous.center && nextCenter
        && Math.abs(previous.center.latitude - nextCenter.latitude) < 0.0000001
        && Math.abs(previous.center.longitude - nextCenter.longitude) < 0.0000001;
      if (sameCenter && nextZoom === previous.zoom && nextBearing === previous.bearing && nextTilt === previous.tilt) {
        return previous;
      }
      return { center: sameCenter ? previous.center : nextCenter, zoom: nextZoom, bearing: nextBearing, tilt: nextTilt };
    });
  };

  const updateTypedPlace = (
    type,
    value,
  ) => {
    pauseLocationFollow();
    const nextPlace =
      createRoutePlace(value);

    if (type === "origin") {
      hasEditedOrigin.current =
        true;

      setOrigin(nextPlace);

      return;
    }

    hasEditedDestination.current =
      true;

    setDestination(nextPlace);
  };

  const selectPlaceResult = (
    result,
  ) => {
    pauseLocationFollow();
    const nextPlace =
      createRoutePlaceFromSearchResult(
        result,
      );

    if (selectionMode) {
      onPlaceSelect?.(
        activePlaceType,
        nextPlace,
      );
      return;
    }

    if (
      activePlaceType ===
      "origin"
    ) {
      hasEditedOrigin.current =
        true;

      setOrigin(nextPlace);

      setActivePlaceType(
        "destination",
      );
    } else {
      hasEditedDestination.current =
        true;

      setDestination(
        nextPlace,
      );
    }

    setPlaceKeyword("");
    setPlaceResults([]);
    setPlaceSearchError("");
    setIsSearchResultsHidden(false);
    setMapSelectedCoordinate(null);
    setMapSelectedResults([]);
    setMapSelectionError("");
  };

  const applyMapSelectedPlace = () => {
    const selectedResult =
      mapSelectedResults[
        selectedMapResultIndex
      ] ?? mapSelectedResults[0];

    if (
      !selectedResult ||
      !mapSelectedCoordinate
    ) {
      return;
    }

    const nextPlace =
      createRoutePlaceFromMapSearchResult(
        selectedResult,
        mapSelectedCoordinate,
      );

    if (selectionMode) {
      onPlaceSelect?.(
        activePlaceType,
        nextPlace,
      );
      return;
    }

    if (
      activePlaceType ===
      "origin"
    ) {
      hasEditedOrigin.current =
        true;

      setOrigin(nextPlace);

      setActivePlaceType(
        "destination",
      );
    } else {
      hasEditedDestination.current =
        true;

      setDestination(
        nextPlace,
      );
    }

    setMapSelectedCoordinate(null);
    setMapSelectedResults([]);
    setSelectedMapResultIndex(0);
    setMapSelectionError("");
  };

  const searchResultMarkers = useMemo(() => getMapMarkersFromPlaces(placeResults), [placeResults]);

  const handleSearchMarkerPress = (coordinate) => {
    const result = placeResults.find(place => {
      const position = getMapCenterFromPlace(place);
      return position?.latitude === coordinate.latitude && position?.longitude === coordinate.longitude;
    });
    if (result) return handleMapPress(coordinate, result);
  };

  const mapMarkers = useMemo(() => {
    if (mapSelectedCoordinate) return [mapSelectedCoordinate];
    return hasPlaceKeyword ? searchResultMarkers : undefined;
  }, [mapSelectedCoordinate, hasPlaceKeyword, searchResultMarkers]);

  const canApplyMapSelection = showMapSelectionSheet;
  const showPlaceResultPanel = hasPlaceKeyword && !isSearchResultsHidden;
  const isPinListScrollable = mapSelectedResults.length > PIN_MAX_VISIBLE_ITEMS;
  const effectivePinViewportHeight = Math.min(
    mapSelectionViewportHeight || pinListViewportHeight,
    pinListViewportHeight,
  );
  const effectivePinContentHeight = Math.max(
    mapSelectionContentHeight,
    mapSelectedResults.length * PIN_RESULT_ROW_HEIGHT,
    effectivePinViewportHeight,
  );
  const pinScrollbarTrackHeight = Math.max(effectivePinViewportHeight - 12, 24);
  const pinScrollbarThumbHeight = Math.max(
    24,
    Math.round(pinScrollbarTrackHeight * (effectivePinViewportHeight / effectivePinContentHeight)),
  );
  const pinScrollbarMaxTravel = Math.max(pinScrollbarTrackHeight - pinScrollbarThumbHeight, 0);
  const pinScrollableRange = Math.max(effectivePinContentHeight - effectivePinViewportHeight, 1);
  const pinScrollbarThumbTop = Math.round(
    pinScrollbarMaxTravel * Math.min(1, Math.max(0, mapSelectionScrollOffset / pinScrollableRange)),
  );

  const isBottomSheetVisible = !selectionMode || showMapSelectionSheet;
  const logoBottomMargin = isBottomSheetVisible
    ? (isSheetCollapsed ? SHEET_COLLAPSED_VISIBLE_HEIGHT : activeSheetHeight) + 8
    : (!hasMapSelection ? 68 : 12);
  const mapLogoMargin = useMemo(
    () => ({ left: 12, bottom: logoBottomMargin }),
    [logoBottomMargin],
  );

  return (
    <View
      style={
        styles.mapScreen
      }
    >
      <View style={{ flex: 1 }}>
        {isMapCenterReady && (
          <NaverMapView
            bearing={mapCamera.bearing}
            center={mapCamera.center}
            currentLocation={isLocationEnabled ? userLocation : null}
            level={mapCamera.zoom}
            logoAlign="BottomLeft"
            logoMargin={mapLogoMargin}
            markers={mapMarkers}
            onCameraIdle={handleMapCameraIdle}
            onMapPan={isFollowingLocation || showPlaceResultPanel ? handleMapPan : undefined}
            onMapPress={handleMapPress}
            onMarkerPress={hasPlaceKeyword && !hasMapSelection ? handleSearchMarkerPress : undefined}
            showCenterMarker={false}
            tilt={mapCamera.tilt}
            onReady={() => setIsMapLoading(false)}
            onError={() => setIsMapLoading(false)}
          />
        )}
      </View>

      <View
        style={
          styles.mapHeaderLayer
        }
      >
        <Header
          headerStyle={
            styles.mapHeader
          }
          onBackPress={
            onBackPress
          }
          title={
            selectionMode
              ? ""
              : headerTitle
          }
          titleStyle={
            styles.headerTitle
          }
          type="back"
        />

        <View style={styles.mapSearchRow}>
          <View style={styles.placeSearchBox}>
            <SearchIcon />
            <TextInput
              onChangeText={handlePlaceKeywordChange}
              onFocus={handlePlaceInputFocus}
              onPressIn={handlePlaceInputFocus}
              placeholder={activePlaceType === "origin"
                ? "출발지 장소명 또는 건물명으로 검색"
                : "도착지 장소명 또는 건물명으로 검색"}
              placeholderTextColor={colors.gray06}
              style={styles.placeSearchInput}
              ref={placeSearchInputRef}
              underlineColorAndroid="transparent"
              value={placeKeyword}
            />
          </View>
          <LocationToggleButton enabled={isLocationEnabled} following={isFollowingLocation} onPress={toggleLocation} />
        </View>

        {(currentLocationError || (isLocationEnabled && (!userLocation || isCoarseLocation))) && (
          <Text accessibilityLiveRegion="polite" style={styles.currentLocationStatus}>
            {currentLocationError
              ? getLocationErrorMessage(currentLocationError)
              : !userLocation
                ? "현재 위치를 불러오는 중"
                : "대략적인 위치만 허용되어 오차가 클 수 있습니다. 기기 설정에서 정확한 위치를 켜주세요."}
          </Text>
        )}

        {showPlaceResultPanel ? (
          <View
            style={
              styles.placeResultPanel
            }
          >
            {isSearchingPlaces ? (
              <Text
                style={
                  styles.placeResultStatus
                }
              >
                장소를 검색하고
                있습니다.
              </Text>
            ) : placeSearchError ? (
              <Text
                style={
                  styles.placeResultStatus
                }
              >
                {
                  placeSearchError
                }
              </Text>
            ) : placeResults.length ===
              0 ? (
              <Text
                style={
                  styles.placeResultStatus
                }
              >
                검색 결과가
                없습니다.
              </Text>
            ) : (
              <ScrollView
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={
                  false
                }
                style={
                  styles.placeResultList
                }
              >
                {placeResults.map(
                  (result) => {
                    const address = result.roadAddress || result.address;
                    return (
                      <Pressable
                        accessibilityRole="button"
                        key={
                          result.id ??
                          `${result.name}-${result.address}-${result.roadAddress}`
                        }
                        onPress={() => selectPlaceResult(result)}
                        style={styles.placeResultRow}
                      >
                        <Text numberOfLines={1} style={styles.placeResultName}>
                          {result.name}
                        </Text>
                        {address && result.name !== address && (
                          <Text numberOfLines={1} style={styles.placeResultAddress}>
                            {address}
                          </Text>
                        )}
                      </Pressable>
                    );
                  },
                )}
              </ScrollView>
            )}
          </View>
        ) : null}
      </View>

      {!selectionMode || showMapSelectionSheet ? (
      <Animated.View
        style={[
          styles.routeSheet,

          {
            height:
              activeSheetHeight,
          },

          {
            transform: [
              {
                translateY:
                  sheetTranslateY,
              },
            ],
          },
        ]}
      >
        <View
          style={
            styles.routeSheetHandleArea
          }
          {...panResponder.panHandlers}
        >
          <View
            style={
              styles.sheetHandle
            }
          />
        </View>

        <View
          style={
            styles.routeSheetContent
          }
        >
          {showMapSelectionSheet ? (
            <>
              {mapSelectionError ? (
                <Text
                  style={[
                    styles.placeResultStatus,
                    styles.mapSelectionError,
                  ]}
                >
                  {
                    mapSelectionError
                  }
                </Text>
              ) : null}

              <View
                style={[
                  styles.mapSelectionListWrap,
                  { height: pinListViewportHeight },
                ]}
              >
                <ScrollView
                  contentContainerStyle={
                    isPinListScrollable ? styles.mapSelectionScrollContent : undefined
                  }
                  keyboardShouldPersistTaps="handled"
                  onContentSizeChange={(_, contentHeight) => {
                    if (Number.isFinite(contentHeight) && contentHeight > 0) {
                      setMapSelectionContentHeight(contentHeight);
                    }
                  }}
                  onLayout={(event) => {
                    const nextHeight = event?.nativeEvent?.layout?.height;
                    if (Number.isFinite(nextHeight) && nextHeight > 0) {
                      setMapSelectionViewportHeight(nextHeight);
                    }
                  }}
                  onScroll={(event) => {
                    const offsetY = event?.nativeEvent?.contentOffset?.y;
                    if (Number.isFinite(offsetY)) {
                      setMapSelectionScrollOffset(offsetY);
                    }
                  }}
                  ref={mapSelectionScrollRef}
                  scrollEnabled={isPinListScrollable}
                  scrollEventThrottle={16}
                  showsVerticalScrollIndicator={false}
                  style={
                    styles.mapSelectionList
                  }
                >
                  {mapSelectedResults.map(
                    (result, index) => {
                      const isSelected =
                        index ===
                        selectedMapResultIndex;
                      const { address } = result;

                      return (
                        <Pressable
                          accessibilityRole="button"
                          key={`${result.id ?? result.name}-${address}-${index}`}
                          onPress={() =>
                            setSelectedMapResultIndex(
                              index,
                            )
                          }
                          style={[
                            styles.placeResultRow,
                            styles.mapSelectionResultRow,
                            isSelected &&
                              styles.mapSelectedResultRow,
                          ]}
                        >
                          <Text
                            numberOfLines={
                              1
                            }
                            style={
                              styles.placeResultName
                            }
                          >
                            {result.name || address}
                          </Text>

                          {result.name && result.name !== address && (
                            <Text numberOfLines={1} style={styles.placeResultAddress}>
                              {address}
                            </Text>
                          )}
                        </Pressable>
                      );
                    },
                  )}
                </ScrollView>
                {isPinListScrollable ? (
                  <View
                    accessibilityLabel="업체 목록 스크롤바"
                    pointerEvents="none"
                    style={styles.mapSelectionScrollbarTrack}
                    testID="pin-selection-scrollbar"
                  >
                    <View
                      style={[
                        styles.mapSelectionScrollbarThumb,
                        {
                          height: pinScrollbarThumbHeight,
                          transform: [{ translateY: pinScrollbarThumbTop }],
                        },
                      ]}
                    />
                  </View>
                ) : null}
              </View>
            </>
          ) : (
            <>
          <Text
            style={
              styles.routeFieldLabel
            }
          >
            출발지
          </Text>

          <Pressable
            accessibilityRole="button"
            onPress={() =>
              setActivePlaceType(
                "origin",
              )
            }
            style={[
              styles.routeField,

              activePlaceType ===
                "origin" &&
                styles.routeFieldActive,
            ]}
          >
            <TextInput
              onChangeText={(
                value,
              ) =>
                updateTypedPlace(
                  "origin",
                  value,
                )
              }
              onFocus={() =>
                setActivePlaceType(
                  "origin",
                )
              }
              placeholder="출발지 입력"
              placeholderTextColor={
                colors.gray06
              }
              style={
                styles.routeFieldInput
              }
              underlineColorAndroid="transparent"
              value={
                getRoutePlaceText(
                  origin,
                )
              }
            />
          </Pressable>

          <Text
            style={
              styles.routeFieldLabel
            }
          >
            도착지
          </Text>

          <Pressable
            accessibilityRole="button"
            onPress={() =>
              setActivePlaceType(
                "destination",
              )
            }
            style={[
              styles.routeField,

              activePlaceType ===
                "destination" &&
                styles.routeFieldActive,
            ]}
          >
            <TextInput
              onChangeText={(
                value,
              ) =>
                updateTypedPlace(
                  "destination",
                  value,
                )
              }
              onFocus={() =>
                setActivePlaceType(
                  "destination",
                )
              }
              placeholder="도착지 입력"
              placeholderTextColor={
                colors.gray06
              }
              style={
                styles.routeFieldInput
              }
              underlineColorAndroid="transparent"
              value={
                getRoutePlaceText(
                  destination,
                )
              }
            />
          </Pressable>

            </>
          )}
        </View>

        <Pressable
          accessibilityRole="button"
          onPress={() =>
            hasMapSelection
              ? applyMapSelectedPlace()
              : onConfirm({
                  origin,
                  destination,
                })
          }
          disabled={
            hasMapSelection &&
            !canApplyMapSelection
          }
          style={[
            styles.mapConfirmButton,
            hasMapSelection &&
              !canApplyMapSelection &&
              styles.mapConfirmButtonDisabled,
          ]}
        >
          <Text
            style={
              styles.mapConfirmButtonText
            }
          >
            {hasMapSelection
              ? activePlaceType ===
                "origin"
                ? "출발지로 지정"
                : "도착지로 지정"
              : "확인"}
          </Text>
        </Pressable>
      </Animated.View>
      ) : (
        <View
          style={
          styles.mapAddressListFooter
          }
        >
          {isMapLoading && <MapLoadingOverlay />}
          <Pressable
            accessibilityRole="button"
            onPress={onAddressListPress}
            style={
              styles.mapAddressListButton
            }
          >
            <Text
              style={
                styles.mapAddressListButtonText
              }
            >
              주소 목록에서 불러오기
            </Text>
          </Pressable>
        </View>
      )}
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
              경로 설정 지도가 현재 위치를 따라갑니다. 지도를 직접 움직이면 현재 위치만 표시합니다. 아이콘을 다시 누르면 현재 위치 사용이 꺼집니다.
            </Text>
            <View style={styles.decisionActions}>
              <Pressable accessibilityRole="button" onPress={() => setIsLocationConsentVisible(false)}
                style={styles.decisionSecondaryButton}>
                <Text style={styles.decisionSecondaryButtonText}>나중에</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={acceptLocationConsent} style={styles.decisionPrimaryButton}>
                <Text style={styles.decisionPrimaryButtonText}>동의하고 사용</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

export function ScheduleRouteResultStep({
  actionLabel = "이 경로로 알림 설정",
  initialDestination,
  initialOrigin,
  onBackPress,
  onFindAnotherRoute = onBackPress,
  onNightOnlyRouteSelect,
  onRouteSelect,
  scheduleType = "NORMAL",
}) {
  const [origin] = useState(() => createRoutePlace(initialOrigin));
  const [destination] = useState(() => createRoutePlace(initialDestination));

  const [routes, setRoutes] =
    useState([]);
  const minimumDuration = Math.min(...routes.map((route) =>
    route.totalDurationMinutes ?? Infinity,
  ));

  const [
    isLoadingRoutes,
    setIsLoadingRoutes,
  ] = useState(true);
  const routeRequestRef = useRef(null);
  const handleFindAnotherRoute = () => {
    routeRequestRef.current?.abort();
    onFindAnotherRoute?.();
  };

  const [
    routeError,
    setRouteError,
  ] = useState("");

  const [selectionError, setSelectionError] = useState("");
  const [isSelectingRoute, setIsSelectingRoute] = useState(false);
  const [isNightOnlyNoticeVisible, setIsNightOnlyNoticeVisible] = useState(false);
  const [nightOnlyRoute, setNightOnlyRoute] = useState(null);

  const handleRouteSelect = async (selectedRoute) => {
    if (isSelectingRoute) return;

    if (selectedRoute?.status === "NIGHT_ONLY") {
      setNightOnlyRoute(selectedRoute);
      setIsNightOnlyNoticeVisible(true);
      return;
    }

    setIsSelectingRoute(true);
    setSelectionError("");

    try {
      await onRouteSelect?.(selectedRoute, {
        origin: getRoutePlaceText(origin),
        destination: getRoutePlaceText(destination),
        originPlace: origin,
        destinationPlace: destination,
      });
    } catch (error) {
      setSelectionError(
        error?.message || "경로를 설정하지 못했습니다. 다시 시도해주세요.",
      );
    } finally {
      setIsSelectingRoute(false);
    }
  };

  useEffect(() => {
    let isActive = true;

    const controller =
      new AbortController();

    async function loadTransitRoutes() {
      routeRequestRef.current = controller;
      const hasOriginCoordinates =
        Number.isFinite(Number(origin?.x)) &&
        Number.isFinite(Number(origin?.y));
      const hasDestinationCoordinates =
        Number.isFinite(Number(destination?.x)) &&
        Number.isFinite(Number(destination?.y));

      if (!hasOriginCoordinates || !hasDestinationCoordinates) {
        setRoutes([]);
        setIsLoadingRoutes(false);
        setRouteError("출발지와 도착지를 다시 선택해주세요. 좌표 정보가 필요합니다.");
        return;
      }

      setIsLoadingRoutes(true);
      setRouteError("");

      try {
        const searchRoutes =
          scheduleType === "FIRST_TRANSIT" || scheduleType === "LAST_TRANSIT"
            ? searchFirstLastTransitRoutes
            : searchTransitRoutes;
        const nextRoutes =
        await searchRoutes({
          originX: origin.x,
          originY: origin.y,

          originAddress:
            getRoutePlaceAddress(origin),

          destX: destination.x,
          destY: destination.y,

          destAddress:
            getRoutePlaceAddress(destination),

          scheduleType,
          signal: controller.signal,
        });

        if (isActive && !controller.signal.aborted) {
          setRoutes(
            Array.isArray(
              nextRoutes,
            )
              ? nextRoutes
              : [],
          );
        }
      } catch (error) {
        if (
          isActive && !controller.signal.aborted &&
          error?.name !==
            "AbortError"
        ) {
          setRoutes([]);

          setRouteError(
            error?.message ??
              "대중교통 경로 검색에 실패했습니다.",
          );
        }
      } finally {
        if (isActive && !controller.signal.aborted) {
          setIsLoadingRoutes(
            false,
          );
        }
      }
    }

    loadTransitRoutes();

    return () => {
      isActive = false;
      controller.abort();
      if (routeRequestRef.current === controller) routeRequestRef.current = null;
    };
  }, [
    destination,
    origin,
    scheduleType,
  ]);



  if (isLoadingRoutes) {
    return (
      <DelayedLoading fallback={<View style={styles.resultScreen} />}>
        <RouteSearchLoadingScreen onFindAnotherRoute={handleFindAnotherRoute} />
      </DelayedLoading>
    );
  }

  return (
    <View
      style={
        styles.resultScreen
      }
    >
      <View
        style={
          styles.resultHeader
        }
      >
        <Pressable
          accessibilityLabel="뒤로가기"
          accessibilityRole="button"
          hitSlop={12}
          onPress={
            onBackPress
          }
          style={
            styles.resultBackButton
          }
        >
          <RouteBackIcon width={24} height={24} />
        </Pressable>

        <View
          style={
            styles.routeSummaryPill
          }
        >
          <Text
            ellipsizeMode="tail"
            numberOfLines={1}
            style={
              styles.routeSummaryInput
            }
          >
            {getRoutePlaceText(
              origin,
            ) || "출발지"}
          </Text>

          <RouteArrowIcon width={20} height={20} />

          <Text
            ellipsizeMode="tail"
            numberOfLines={1}
            style={
              styles.routeSummaryInput
            }
          >
            {getRoutePlaceText(
              destination,
            ) || "도착지"}
          </Text>

          <RouteClearIcon width={20} height={20} />
        </View>
      </View>

      <View
        style={
          styles.resultNotice
        }
      >
        <Text
          style={
            styles.resultNoticeText
          }
        >
          교통 상황에 따라 실제
          도착 시간은 달라질 수
          있어요
        </Text>
      </View>

      {selectionError ? (
        <Text accessibilityRole="alert" style={styles.routeSelectionError}>
          {selectionError}
        </Text>
      ) : null}

      <ScrollView style={styles.routeResultContent} contentContainerStyle={styles.routeResultList}>
        {routeError ||
          routes.length === 0 ? (
          <View
            style={
              styles.routeStatusBox
            }
          >
            <Text
              style={
                styles.routeStatusText
              }
            >
              {routeError ||
                "검색된 경로가 없습니다."}
            </Text>
          </View>
        ) : (
          routes.map((selectedRoute, routeIndex) => {
            const displayDuration = selectedRoute.totalDurationMinutes ?? 0;
            const isNightOnlyRoute = selectedRoute.status === "NIGHT_ONLY"
              || selectedRoute.route?.status === "NIGHT_ONLY"
              || selectedRoute.segments?.some(segment => segment.nightBus);
            const estimatedDepartureTime = formatSeoulTime(
              parseEstimatedDepartureAt(selectedRoute.estimatedDepartureAt),
            );
            return (
          <View key={selectedRoute.id ?? `route-${routeIndex}`} style={styles.routeResultCard}>
            {routeIndex === 0 || displayDuration === minimumDuration || isNightOnlyRoute ? (
              <View style={styles.optionBadges}>
                {routeIndex === 0 ? (
                  <View style={styles.optionBadge}>
                    <Text style={styles.optionBadgeText}>최적</Text>
                  </View>
                ) : null}
                {displayDuration === minimumDuration ? (
                  <View style={styles.optionBadge}>
                    <Text style={styles.optionBadgeText}>최소 시간</Text>
                  </View>
                ) : null}
                {isNightOnlyRoute ? (
                  <View style={styles.optionBadge}>
                    <Text style={styles.optionBadgeText}>심야 전용</Text>
                  </View>
                ) : null}
              </View>
            ) : null}

            <View
              style={
                styles.totalTimeRow
              }
            >
              <View style={styles.routeDurationRow}>
              <Text
                style={
                  styles.totalTimeNumber
                }
              >
                {
                  displayDuration
                }
              </Text>

              <Text
                style={
                  styles.totalTimeUnit
                }
              >
                분
              </Text>
              </View>
              {estimatedDepartureTime ? (
                <Text style={styles.estimatedDepartureText}>
                  예상 출발 {estimatedDepartureTime}
                </Text>
              ) : null}
            </View>

            <RouteTimeline
              style={styles.routeTimeline}
              segments={
                selectedRoute.segments ??
                []
              }
            />

            <Pressable
              accessibilityRole="button"
              disabled={isSelectingRoute}
              onPress={() => handleRouteSelect(selectedRoute)}
              style={
                styles.routeAlarmButton
              }
            >
              <Text
                style={
                  styles.routeAlarmButtonText
                }
              >
                {actionLabel}
              </Text>
            </Pressable>
          </View>
            );
          })
        )}
      </ScrollView>

      <Modal
        animationType="fade"
        onRequestClose={() => setIsNightOnlyNoticeVisible(false)}
        transparent
        visible={isNightOnlyNoticeVisible}
      >
        <View style={styles.decisionOverlay}>
          <View style={styles.decisionCard}>
            <Text style={styles.decisionTitle}>심야버스 경로 안내</Text>
            <Text style={styles.decisionMessage}>
              이 경로는 심야버스로 이동 가능한 경로예요.{"\n"}
              첫차·막차 알림 대신 원하는 도착 시간을 기준으로 알림을 받아보시겠어요?
            </Text>
            <View style={styles.decisionActions}>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setIsNightOnlyNoticeVisible(false);
                  // Keep the exact API route object and continue inside the
                  // existing schedule-alarm flow with it selected.
                  onNightOnlyRouteSelect?.(nightOnlyRoute, {
                    origin: getRoutePlaceText(origin),
                    destination: getRoutePlaceText(destination),
                    originPlace: origin,
                    destinationPlace: destination,
                  });
                }}
                style={styles.decisionPrimaryButton}
              >
                <Text style={styles.decisionPrimaryButtonText}>내 일정 알림 설정하기</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => setIsNightOnlyNoticeVisible(false)}
                style={styles.decisionSecondaryButton}
              >
                <Text style={styles.decisionSecondaryButtonText}>닫기</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

function ScheduleAlarmFinalStep({
  initialValues,
  notificationId,
  initialReminderOffsetMinutes,
  initialRepeatDays = [],
  scheduleType = "NORMAL",
  arrivalTime,
  onBackPress,
  onPrevPress,
  onResetRoutePress,
  onSavePress,
  route,
  routePlaces,
  routeName,
}) {
  const [
    selectedDays,
    setSelectedDays,
  ] = useState(() => initialRepeatDays.map((day) =>
    ["월", "화", "수", "목", "금", "토", "일"][["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"].indexOf(day)],
  ).filter(Boolean));

  const [
    isSubmitting,
    setIsSubmitting,
  ] = useState(false);

  const [
    registrationError,
    setRegistrationError,
  ] = useState(null);

  const [
    isReminderModalVisible,
    setIsReminderModalVisible,
  ] = useState(false);

  const [
    reminders,
    setReminders,
  ] = useState(() => {
    const offsets = (initialReminderOffsetMinutes ?? getDefaultReminderOffsets?.() ?? [1]).map(Number);
    return Object.fromEntries([1, 3, 5, 10, 15, 30, 60, ...offsets].map((minute) =>
      [minute, offsets.includes(minute)],
    ));
  });

  const days = [
    "월",
    "화",
    "수",
    "목",
    "금",
    "토",
    "일",
  ];

  const timelineSegments =
    normalizeTimelineSegments(
      route?.segments ?? [],
    );

  const selectedReminderOffsets =
    pickReminderOffsets(
      reminders,
    );
  const canSaveAlarm =
    selectedReminderOffsets.length > 0;

  const selectedRouteName =
    routeName.trim() ||
    [
      getRoutePlaceText(routePlaces?.origin).trim() || route?.originAddress,
      getRoutePlaceText(routePlaces?.destination).trim() || route?.destinationAddress,
    ]
      .filter(Boolean)
      .join("-") ||
    "경로1";

  const targetArrivalTime =
    toTargetArrivalTime(
      arrivalTime,
    );
  
  const formattedArrivalTime =
    `${arrivalTime.period} ${arrivalTime.hour} : ${arrivalTime.minute}`;

  const displayDuration =
    route?.realTimeDurationMinutes ??
    route?.totalDurationMinutes ??
    0;
  const getFormattedStartTime = (
    arrivalTime,
    durationMinutes,
  ) => {
    let hour = Number(arrivalTime.hour);
    const minute = Number(arrivalTime.minute);

    // 12시간제를 24시간제로 변환합니다.
    if (arrivalTime.period === "오후" && hour !== 12) {
      hour += 12;
    }

    if (arrivalTime.period === "오전" && hour === 12) {
      hour = 0;
    }

    let totalMinutes =
      hour * 60 +
      minute -
      Number(durationMinutes || 0);

    // 자정을 넘어 전날로 가는 경우도 보정합니다.
    totalMinutes =
      ((totalMinutes % 1440) + 1440) % 1440;

    const startHour24 =
      Math.floor(totalMinutes / 60);

    const startMinute =
      totalMinutes % 60;

    const period =
      startHour24 >= 12
        ? "오후"
        : "오전";

    let startHour12 =
      startHour24 % 12;

    if (startHour12 === 0) {
      startHour12 = 12;
    }

    return `${period} ${String(startHour12).padStart(
      2,
      "0",
    )} : ${String(startMinute).padStart(2, "0")}`;
  };

  const formattedStartTime =
    getFormattedStartTime(
      arrivalTime,
      displayDuration,
    );

  const reminderSummaryText =
    selectedReminderOffsets.length >
    0
      ? `${selectedReminderOffsets.join(
          ", ",
        )}분 전 알림`
      : "알림 시간 선택";


  const finalInfoRealTimeText =
    selectedReminderOffsets.length > 0
      ? `실시간 교통정보를 반영해 출발 적정 시간을 확인하고, ${selectedReminderOffsets
          .map((offset) => `${offset}분 전`)
          .join(", ")}에 알려드릴게요.`
      : "";
  const toggleDay = (day) => {
    setSelectedDays(
      (current) =>
        current.includes(day)
          ? current.filter(
              (
                selectedDay,
              ) =>
                selectedDay !==
                day,
            )
          : [
              ...current,
              day,
            ],
    );
  };

  const toggleReminder = (
    key,
  ) => {
    setReminders(
      (current) => ({
        ...current,

        [key]:
          !current[key],
      }),
    );
  };

  const saveAlarm =
    async () => {
      if (isSubmitting) {
        return;
      }

      if (!route) {
        Alert.alert(
          "알림 등록 실패",
          "등록할 경로 정보를 찾지 못했습니다.",
        );

        return;
      }

      if (
        selectedReminderOffsets.length ===
        0
      ) {
        Alert.alert(
          "알림 등록 실패",
          "출발 전 알림 시간을 선택해주세요.",
        );

        return;
      }

      setIsSubmitting(true);

      try {
        const values = {
          routeName: selectedRouteName,
          // This form always creates a regular schedule alarm, even when
          // it was opened from a first/last-transit route suggestion.
          scheduleType: "NORMAL",
          targetArrivalTime,
          reminderOffsetMinutes: selectedReminderOffsets,
          repeatDays: selectedDays.map(mapDayToApiValue).filter(Boolean),
          routeDetails: JSON.stringify(createScheduleRouteDetails(route, routePlaces)),
        };
        const isEditing = notificationId !== undefined && notificationId !== null && notificationId !== "";
        const baselineValues = initialValues?.originalValues ?? initialValues;
        const payload = isEditing
          ? getArrivalNotificationPatch(baselineValues, values)
          : values;
        if (Object.keys(payload).length > 0) {
          await saveArrivalNotification({ id: notificationId, payload });
        }

        await onSavePress?.();
      } catch (error) {
        setRegistrationError(getArrivalRegistrationErrorContent(error));
      } finally {
        setIsSubmitting(false);
      }
    };

  return (
    <View
      style={
        styles.finalScreen
      }
    >
      <Header
        headerStyle={
          styles.header
        }
        onBackPress={
          onBackPress
        }
        title={
          notificationId !== undefined && notificationId !== null && notificationId !== ""
            ? "경로 및 시간 재설정"
            : "알림 추가"
        }
        titleStyle={
          styles.headerTitle
        }
        type="back"
      />

      <ScrollView
        contentContainerStyle={
          styles.finalScrollContent
        }
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={
          false
        }
        style={
          styles.finalScroll
        }
      >
      <View
        style={
          styles.finalRouteHeader
        }
      >
        <View style={styles.finalRouteTopRow}>
          <View
            style={
              styles.finalTotalTime
            }
          >
            <Text
              style={
                styles.finalTotalTimeNumber
              }
            >
              {displayDuration}
            </Text>

            <Text
              style={
                styles.finalTotalTimeUnit
              }
            >
              분
            </Text>
          </View>
        </View>

        {timelineSegments.length > 0 ? (
          <RouteTimeline
            segments={timelineSegments}
            style={styles.finalRouteTimeline}
          />
        ) : null}

      </View>

      <View
        style={
          styles.finalRouteTimeBox
        }
      >
        <View
          style={
            styles.timeSummaryRow
          }
        >
          <View
            style={
              styles.timeSummaryBlock
            }
          >
            <Text
              style={
                styles.finalLabel
              }
            >
              예상 출발 시간
            </Text>

            <View
              style={
                styles.timeCard
              }
            >
              <Text
                style={
                  styles.timeCardText
                }
              >
                {
                  formattedStartTime
                }
              </Text>
            </View>
          </View>

          <ChevronRightIcon />

          <View
            style={
              styles.timeSummaryBlock
            }
          >
            <Text
              style={
                styles.finalLabel
              }
            >
              목표 도착 시간
            </Text>

            <View
              style={
                styles.timeCard
              }
            >
              <Text
                style={
                  styles.timeCardText
                }
              >
                {
                  formattedArrivalTime
                }
              </Text>
              </View>
              </View>
            </View>

        <Pressable
          accessibilityRole="button"
          onPress={
            onResetRoutePress
          }
          style={
            styles.resetRouteButton
          }
        >
          <Text
            style={
              styles.resetRouteButtonText
            }
          >
            경로 및 시간 재설정
          </Text>
        </Pressable>
      </View>

      <View
        style={
          styles.finalDivider
        }
      />

      <View
        style={
          styles.finalContent
        }
      >
        <Text
          style={
            styles.questionText
          }
        >
          출발 시간 몇 분 전에 알려드릴까요?
        </Text>

        <Pressable
          accessibilityRole="button"
          onPress={() => {
            blurActiveElement();

            setIsReminderModalVisible(
              true,
            );
          }}
          style={
            styles.reminderSelect
          }
        >
          <Text
            style={
              styles.reminderSelectText
            }
          >
            {reminderSummaryText}
          </Text>

          <ChevronDownIcon />
        </Pressable>

        <Text
          style={
            styles.repeatQuestionText
          }
        >
          요일마다 반복할까요?
        </Text>

        <View
          style={
            styles.dayRow
          }
        >
          {days.map(
            (day) => {
              const selected =
                selectedDays.includes(
                  day,
                );

              return (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{
                    selected,
                  }}
                  key={day}
                  onPress={() =>
                    toggleDay(
                      day,
                    )
                  }
                  style={[
                    styles.dayButton,

                    selected &&
                      styles.dayButtonSelected,
                  ]}
                >
                  <Text
                    style={[
                      styles.dayButtonText,

                      selected &&
                        styles.dayButtonTextSelected,
                    ]}
                  >
                    {day}
                  </Text>
                </Pressable>
              );
            },
          )}
        </View>

        <View style={styles.finalInfoBox}>
          {finalInfoRealTimeText ? (
            <>
              <Text style={styles.finalInfoText}>
                {formattedArrivalTime}까지 도착할 수 있도록
              </Text>
              <Text style={styles.finalInfoText}>{finalInfoRealTimeText}</Text>
            </>
          ) : null}
        </View>
      </View>

      <View
        style={
          styles.finalFooter
        }
      >
        <View
          style={
            styles.finalButtonRow
          }
        >
          <Pressable
            accessibilityRole="button"
            onPress={
              onPrevPress
            }
            style={
              styles.prevButton
            }
          >
            <Text
              style={
                styles.prevButtonText
              }
            >
              이전
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            disabled={
              isSubmitting ||
              !canSaveAlarm
            }
            onPress={
              saveAlarm
            }
            style={[
              styles.saveButton,

              isSubmitting &&
                styles.saveButtonDisabled,

              !canSaveAlarm &&
                styles.saveButtonDisabled,
            ]}
          >
            <Text
              style={
                styles.saveButtonText
              }
            >
              {isSubmitting
                ? "저장 중"
                : "저장"}
            </Text>
          </Pressable>
        </View>
      </View>
      </ScrollView>

      <ReminderModal
        onClose={() => {
          blurActiveElement();

          setIsReminderModalVisible(
            false,
          );
        }}
        onToggle={
          toggleReminder
        }
        reminders={
          reminders
        }
        visible={
          isReminderModalVisible
        }
      />
      <RegistrationErrorModal
        error={registrationError}
        onClose={() => setRegistrationError(null)}
      />
    </View>
  );
}

function RegistrationErrorModal({ error, onClose }) {
  return (
    <Modal
      animationType="fade"
      onRequestClose={onClose}
      transparent
      visible={Boolean(error)}
    >
      <View style={styles.registrationErrorOverlay}>
        <View style={styles.registrationErrorCard}>
          <Text style={styles.registrationErrorTitle}>{error?.title}</Text>
          {error?.description ? (
            <Text style={styles.registrationErrorDescription}>
              {error.description}
            </Text>
          ) : null}
          <Pressable
            accessibilityRole="button"
            onPress={onClose}
            style={styles.registrationErrorButton}
          >
            <Text style={styles.registrationErrorButtonText}>확인</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

function ReminderModal({
  onClose,
  onToggle,
  reminders,
  visible,
}) {
  const options = [
    ["1", "1분 전"],
    ["3", "3분 전"],
    ["5", "5분 전"],
    ["10", "10분 전"],
    ["15", "15분 전"],
    ["30", "30분 전"],
    ["60", "1시간 전"],
  ];

  return (
    <Modal
      animationType="fade"
      onRequestClose={
        onClose
      }
      transparent
      visible={visible}
    >
      <View
        style={
          styles.reminderOverlay
        }
      >
        <View
          style={
            styles.reminderCard
          }
        >
          <View
            style={
              styles.reminderHeader
            }
          >
            <Text
              style={
                styles.reminderTitle
              }
            >
              미리 알림 설정
            </Text>

            <Pressable
              accessibilityLabel="미리 알림 설정 닫기"
              accessibilityRole="button"
              hitSlop={10}
              onPress={
                onClose
              }
              style={
                styles.reminderCloseButton
              }
            >
              <CloseIcon />
            </Pressable>
          </View>

          <View
            style={
              styles.reminderList
            }
          >
            {options.map(
              ([
                key,
                label,
              ]) => (
                <View
                  key={key}
                  style={
                    styles.reminderRow
                  }
                >
                  <Text
                    style={
                      styles.reminderOptionText
                    }
                  >
                    {label}
                  </Text>

                  <Pressable
                    accessibilityRole="switch"
                    accessibilityState={{
                      checked:
                        reminders[
                          key
                        ],
                    }}
                    onPress={() =>
                      onToggle(
                        key,
                      )
                    }
                    style={[
                      styles.reminderSwitch,

                      reminders[
                        key
                      ] &&
                        styles.reminderSwitchOn,
                    ]}
                  >
                    <View
                      style={
                        styles.reminderSwitchThumb
                      }
                    />
                  </Pressable>
                </View>
              ),
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

function TimePickerSheet({
  onClose,
  onConfirm,
  value,
  visible,
}) {
  const [
    draftTime,
    setDraftTime,
  ] = useState(() => normalizePickerTime(value));

  const selectTime = (
    patch,
  ) => {
    setDraftTime(
      (current) => ({
        ...current,
        ...patch,
      }),
    );
  };

  return (
    <Modal
      animationType="fade"
      onRequestClose={
        onClose
      }
      transparent
      visible={visible}
    >
      <View
        style={
          styles.sheetOverlay
        }
      >
        <Pressable
          style={
            styles.sheetDim
          }
          onPress={
            onClose
          }
        />

        <View
          style={styles.sheet}
        >
          <View
            style={
              styles.sheetHandle
            }
          />

          <View
            style={
              styles.pickerRows
            }
          >
            <WheelPickerColumn
              accessibilityLabel="오전 오후 선택"
              onChange={(
                period,
              ) =>
                selectTime({
                  period,
                })
              }
              options={
                PERIOD_OPTIONS
              }
              value={
                draftTime.period
              }
              visible={visible}
            />

            <WheelPickerColumn
              accessibilityLabel="시 선택"
              onChange={(
                hour,
              ) =>
                selectTime({
                  hour,
                })
              }
              options={
                HOUR_OPTIONS
              }
              value={
                draftTime.hour
              }
              visible={visible}
            />

            <Text
              style={
                styles.pickerSeparator
              }
            >
              :
            </Text>

            <WheelPickerColumn
              accessibilityLabel="분 선택"
              onChange={(
                minute,
              ) =>
                selectTime({
                  minute: normalizePickerMinute(minute),
                })
              }
              options={
                MINUTE_OPTIONS
              }
              value={
                draftTime.minute
              }
              visible={visible}
            />
          </View>

          <Pressable
            accessibilityRole="button"
            onPress={() =>
              onConfirm(
                draftTime,
              )
            }
            style={
              styles.confirmButton
            }
          >
            <Text
              style={
                styles.confirmButtonText
              }
            >
              확인
            </Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

function WheelPickerColumn({
  accessibilityLabel,
  onChange,
  options,
  value,
  visible,
}) {
  const scrollRef =
    useRef(null);
  const valueRef = useRef(value);
  const onChangeRef = useRef(onChange);
  const isMomentumScrollingRef =
    useRef(false);
  // Opening/layout scroll events must not overwrite the saved time.
  const hasInteractedRef = useRef(false);
  const lastReportedIndexRef = useRef(-1);
  const scrollOffsetRef = useRef(0);
  const settlingIndexRef = useRef(null);
  const dragEndTimerRef =
    useRef(null);

  valueRef.current = value;
  onChangeRef.current = onChange;

  const selectedIndex = Math.max(options.indexOf(value), 0);
  const initialContentOffset = useRef({
    x: 0,
    y: selectedIndex * TIME_PICKER_ITEM_HEIGHT,
  }).current;

  const scrollToIndex = (
    index,
    animated = true,
  ) => {
    scrollRef.current?.scrollTo(
      {
        animated,

        y:
          index *
          TIME_PICKER_ITEM_HEIGHT,
      },
    );
  };

  useEffect(() => {
    if (!visible) {
      return undefined;
    }

    const scrollTimer = setTimeout(() => {
      requestAnimationFrame(() => {
        if (hasInteractedRef.current) return;
        const currentIndex = Math.max(options.indexOf(valueRef.current), 0);
        scrollToIndex(currentIndex, false);
        scrollOffsetRef.current = currentIndex * TIME_PICKER_ITEM_HEIGHT;
        lastReportedIndexRef.current = currentIndex;
      });
    }, 50);

    return () => clearTimeout(scrollTimer);
  }, [visible]);

  useEffect(
    () => () => {
      if (dragEndTimerRef.current) {
        clearTimeout(dragEndTimerRef.current);
      }
    },
    [],
  );

  const clearDragEndTimer = () => {
    if (dragEndTimerRef.current) {
      clearTimeout(dragEndTimerRef.current);
      dragEndTimerRef.current = null;
    }
  };

  const handleScrollEnd = () => {
    if (!hasInteractedRef.current) return;
    const offsetY = scrollOffsetRef.current;
    const nextIndex =
      Math.min(
        Math.max(
          Math.round(
            offsetY /
              TIME_PICKER_ITEM_HEIGHT,
          ),
          0,
        ),

        options.length - 1,
      );

    const nextValue =
      options[nextIndex];

    if (nextValue !== valueRef.current) {
      onChangeRef.current(nextValue);
    }
    lastReportedIndexRef.current = nextIndex;

    const targetOffset = nextIndex * TIME_PICKER_ITEM_HEIGHT;
    if (Math.abs(targetOffset - offsetY) > 1.5) {
      if (settlingIndexRef.current !== nextIndex) {
        settlingIndexRef.current = nextIndex;
        scrollToIndex(nextIndex, true);
      }
    } else {
      settlingIndexRef.current = null;
    }
  };

  const handleScroll = (event) => {
    if (!hasInteractedRef.current) return;
    const offsetY = event.nativeEvent.contentOffset?.y ?? 0;
    scrollOffsetRef.current = offsetY;
    if (
      settlingIndexRef.current !== null &&
      Math.abs(settlingIndexRef.current * TIME_PICKER_ITEM_HEIGHT - offsetY) <= 1.5
    ) {
      settlingIndexRef.current = null;
    }
    const centerIndex = Math.min(
      Math.max(Math.round(offsetY / TIME_PICKER_ITEM_HEIGHT), 0),
      options.length - 1,
    );

    if (centerIndex === lastReportedIndexRef.current) return;

    lastReportedIndexRef.current = centerIndex;
    const centerValue = options[centerIndex];
    if (centerValue !== valueRef.current) {
      onChangeRef.current(centerValue);
    }
  };

  const handleScrollEndDrag = () => {
    clearDragEndTimer();

    if (
      Platform.OS === "android" ||
      isMomentumScrollingRef.current
    ) {
      dragEndTimerRef.current =
        setTimeout(() => {
          if (!isMomentumScrollingRef.current) {
            handleScrollEnd();
          }
        }, 120);

      return;
    }

    handleScrollEnd();
  };

  return (
    <View
      style={
        styles.pickerColumn
      }
    >
      <View
        pointerEvents="none"
        style={styles.pickerSelectionIndicator}
      />
      <ScrollView
        accessibilityLabel={
          accessibilityLabel
        }
        decelerationRate="fast"
        contentOffset={initialContentOffset}
        nestedScrollEnabled
        onScrollBeginDrag={() => {
          hasInteractedRef.current = true;
          clearDragEndTimer();
          isMomentumScrollingRef.current = false;
          settlingIndexRef.current = null;
        }}
        onScroll={handleScroll}
        scrollEventThrottle={16}
        onMomentumScrollBegin={() => {
          clearDragEndTimer();
          isMomentumScrollingRef.current = true;
        }}
        onMomentumScrollEnd={
          (event) => {
            clearDragEndTimer();
            isMomentumScrollingRef.current = false;
            scrollOffsetRef.current = event.nativeEvent.contentOffset?.y ?? scrollOffsetRef.current;
            handleScrollEnd();
          }
        }
        onScrollEndDrag={
          (event) => {
            if (isMomentumScrollingRef.current) {
              return;
            }

            handleScrollEndDrag();
          }
        }
        ref={
          scrollRef
        }
        onContentSizeChange={() => {
          if (visible && !hasInteractedRef.current) {
            requestAnimationFrame(() => {
              if (hasInteractedRef.current) return;
              const currentIndex = Math.max(options.indexOf(valueRef.current), 0);
              scrollToIndex(currentIndex, false);
              scrollOffsetRef.current = currentIndex * TIME_PICKER_ITEM_HEIGHT;
              lastReportedIndexRef.current = currentIndex;
            });
          }
        }}
        showsVerticalScrollIndicator={
          false
        }
        snapToInterval={
          TIME_PICKER_ITEM_HEIGHT
        }
        style={
          styles.pickerScroll
        }
      >
        <View
          style={
            styles.pickerColumnSpacer
          }
        />

        {options.map(
          (option) => {
            const selected =
              option === value;

            return (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{
                  selected,
                }}
                key={
                  option
                }
                onPress={() => {
                  hasInteractedRef.current = true;
                  onChangeRef.current(option);

                  scrollToIndex(
                    options.indexOf(
                      option,
                    ),
                  );
                }}
                style={
                  styles.pickerOption
                }
              >
                <View
                  style={styles.pickerOptionInner}
                >
                  <Text
                    style={[
                      styles.pickerOptionText,

                      selected &&
                        styles.pickerOptionTextSelected,
                    ]}
                  >
                    {option}
                  </Text>
                </View>
              </Pressable>
            );
          },
        )}

        <View
          style={
            styles.pickerColumnSpacer
          }
        />
      </ScrollView>
    </View>
  );
}

function ChevronDownIcon() {
  return (
    <Svg
      height={20}
      viewBox="0 0 20 20"
      width={20}
    >
      <Path
        d="M5.5 7.5 10 12l4.5-4.5"
        fill="none"
        stroke={
          colors.gray06
        }
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={1.8}
      />
    </Svg>
  );
}


function ChevronRightIcon() {
  return (
    <Svg
      height={20}
      viewBox="0 0 20 20"
      width={20}
    >
      <Path
        d="m8 5 5 5-5 5"
        fill="none"
        stroke={
          colors.gray05
        }
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={1.8}
      />
    </Svg>
  );
}

function CloseIcon() {
  return (
    <Svg
      height={20}
      viewBox="0 0 20 20"
      width={20}
    >
      <Path
        d="m5.5 5.5 9 9M14.5 5.5l-9 9"
        fill="none"
        stroke={
          colors.gray05
        }
        strokeLinecap="round"
        strokeWidth={1.8}
      />
    </Svg>
  );
}

function SearchIcon() {
  return (
    <Svg
      height={18}
      viewBox="0 0 18 18"
      width={18}
    >
      <Path
        d="M12.1 12.1 15 15M8 13.5A5.5 5.5 0 1 0 8 2.5a5.5 5.5 0 0 0 0 11Z"
        fill="none"
        stroke={
          colors.gray05
        }
        strokeLinecap="round"
        strokeWidth={1.6}
      />
    </Svg>
  );
}



const styles =
  StyleSheet.create({
    screen: {
      flex: 1,
      backgroundColor:
        colors.white,
    },

    mapScreen: {
      flex: 1,
      overflow: "hidden",
      backgroundColor:
        colors.gray03,
    },

    routeMapLayer: {
      flex: 1,
    },

    routeMapHidden: {
      display: "none",
    },

    header: {
      borderBottomColor:
        colors.gray04,
    },

    mapHeaderLayer: {
      position: "absolute",
      top: 0,
      left: 0,
      right: 0,
      zIndex: 2,
    },

    mapHeader: {
      borderBottomWidth: 0,
      backgroundColor:
        "transparent",
    },

    headerTitle: {
      ...typography.head01Sb,
      color: colors.black,
    },

    formScrollContent: { flexGrow: 1 },

    content: {
      flexGrow: 1,
      paddingTop: 28,
      paddingHorizontal: 20,
    },

    routeSetupContent: {
      flex: 1,
      paddingTop: 28,
      paddingHorizontal: 20,
      backgroundColor:
        colors.white,
    },

    heading: {
      fontFamily: "SUIT",
      fontSize: 20,
      fontWeight: "700",
      lineHeight: 28,
      color: colors.gray09,
    },

    routeSetupHeading: {
      fontFamily: "SUIT",
      fontSize: 18,
      fontStyle: "normal",
      fontWeight: "700",
      lineHeight: 25.2,
      letterSpacing: -0.18,
      color: colors.gray09,
    },

    placeSelectGroup: {
      marginTop: 24,
    },

    placeSelectLabel: {
      marginBottom: 8,
      fontFamily: "SUIT",
      fontSize: 14,
      fontStyle: "normal",
      fontWeight: "600",
      lineHeight: 19.6,
      letterSpacing: -0.14,
      color: colors.gray08,
    },

    placeSelectButton: {
      display: "flex",
      minHeight: 72,
      padding: 16,
      flexDirection: "row",
      alignItems: "center",
      justifyContent:
        "space-between",
      gap: 10,
      alignSelf: "stretch",
      borderWidth: 1,
      borderColor:
        colors.gray04,
      borderRadius: 8,
      backgroundColor:
        colors.white,
    },

    placeSelectTextGroup: {
      flex: 1,
      minWidth: 0,
      gap: 4,
    },

    placeSelectText: {
      fontFamily: "SUIT",
      fontSize: 14,
      fontStyle: "normal",
      fontWeight: "600",
      lineHeight: 19.6,
      letterSpacing: -0.14,
      color: colors.gray06,
    },

    placeSelectTextFilled: {
      color: colors.gray09,
    },

    placeSelectDetail: {
      fontFamily: "SUIT",
      fontSize: 11,
      fontStyle: "normal",
      fontWeight: "500",
      lineHeight: 15.4,
      letterSpacing: -0.11,
      color: colors.gray06,
    },

    label: {
      marginTop: 32,
      fontFamily: "SUIT",
      fontSize: 15,
      fontWeight: "600",
      lineHeight: 21,
      color: colors.gray08,
    },

    timeLabel: {
      marginTop: 32,
    },

    textInput: {
      ...singleLineInputStyle,
      width: "100%",
      alignSelf: "stretch",
      height: 54,
      marginTop: 12,
      paddingHorizontal: 16,
      borderWidth: 1,
      borderColor:
        colors.gray04,
      borderRadius: 8,
      backgroundColor:
        colors.white,
      fontFamily: "SUIT",
      fontSize: 16,
      fontWeight: "700",
      color: colors.gray09,
    },

    timeInput: {
      display: "flex",
      width: "100%",
      alignSelf: "stretch",
      height: 54,
      marginTop: 12,
      padding: 16,
      flexDirection: "row",
      alignItems: "center",
      justifyContent:
        "space-between",
      gap: 10,
      borderWidth: 1,
      borderColor:
        colors.gray04,
      borderRadius: 8,
      backgroundColor:
        colors.white,
    },

    timeInputText: {
      fontFamily: "SUIT",
      fontSize: 16,
      fontWeight: "700",
      lineHeight: 22.4,
      color: colors.gray09,
    },

    footer: {
      paddingHorizontal: 20,
      paddingBottom: 30,
      flexDirection: "row",
      gap: 14,
      backgroundColor:
        colors.white,
    },

    cancelButton: {
      flex: 1,
      flexBasis: 0,
      flexGrow: 1,
      flexShrink: 0,
      display: "flex",
      height: 54,
      padding: 10,
      alignItems: "center",
      justifyContent:
        "center",
      gap: 10,
      borderWidth: 1,
      borderColor:
        colors.gray05,
      borderRadius: 8,
      backgroundColor:
        colors.white,
    },

    cancelButtonText: {
      fontFamily: "SUIT",
      fontSize: 16,
      fontStyle: "normal",
      fontWeight: "600",
      lineHeight: 22.4,
      letterSpacing: -0.16,
      textAlign: "center",
      color: colors.gray08,
    },

    nextButton: {
      flex: 1,
      flexBasis: 0,
      flexGrow: 1,
      flexShrink: 0,
      display: "flex",
      height: 54,
      padding: 10,
      alignItems: "center",
      justifyContent:
        "center",
      gap: 10,
      borderRadius: 8,
      backgroundColor:
        colors.main,
    },

    nextButtonText: {
      fontFamily: "SUIT",
      fontSize: 16,
      fontStyle: "normal",
      fontWeight: "600",
      lineHeight: 22.4,
      letterSpacing: -0.16,
      textAlign: "center",
      color: colors.white,
    },

    nextButtonDisabled: {
      backgroundColor:
        colors.gray04,
    },

    nextButtonTextDisabled: {
      color: colors.gray06,
    },

    sheetOverlay: {
      flex: 1,
      justifyContent:
        "flex-end",
    },

    sheetDim: {
      ...StyleSheet.absoluteFillObject,

      backgroundColor:
        "rgba(52, 56, 59, 0.32)",
    },

    sheet: {
      paddingTop: 18,
      paddingHorizontal: 20,
      paddingBottom: 28,
      borderTopLeftRadius:
        16,
      borderTopRightRadius:
        16,
      backgroundColor:
        colors.white,
    },

    sheetHandle: {
      alignSelf: "center",
      width: 62,
      height: 4,
      borderRadius: 2,
      backgroundColor:
        colors.gray05,
    },

    pickerRows: {
      marginTop: 28,

      height:
        TIME_PICKER_ITEM_HEIGHT *
        TIME_PICKER_VISIBLE_ITEMS,

      flexDirection: "row",
      alignItems: "center",
      gap: 8,
    },

    pickerColumn: {
      flex: 1,
      position: "relative",

      height:
        TIME_PICKER_ITEM_HEIGHT *
        TIME_PICKER_VISIBLE_ITEMS,
    },

    pickerSelectionIndicator: {
      position: "absolute",
      top:
        ((TIME_PICKER_VISIBLE_ITEMS - 1) / 2) *
          TIME_PICKER_ITEM_HEIGHT +
        (TIME_PICKER_ITEM_HEIGHT - 48) / 2,
      left: 0,
      right: 0,
      height: 48,
      borderRadius: 4,
      backgroundColor: colors.gray03,
    },

    pickerScroll: {
      height:
        TIME_PICKER_ITEM_HEIGHT *
        TIME_PICKER_VISIBLE_ITEMS,
    },

    pickerColumnSpacer: {
      height:
        TIME_PICKER_ITEM_HEIGHT,
    },

    pickerOption: {
      height:
        TIME_PICKER_ITEM_HEIGHT,

      alignItems: "center",

      justifyContent:
        "center",
    },

    pickerOptionInner: {
      width: "100%",
      display: "flex",
      height: 48,
      paddingVertical: 8,
      alignItems: "center",
      justifyContent:
        "center",
    },

    pickerOptionText: {
      fontFamily: "SUIT",
      fontSize: 20,
      fontWeight: "700",
      lineHeight: 28,
      color: colors.gray05,
    },

    pickerOptionTextSelected: {
      color: colors.gray09,
    },

    pickerSeparator: {
      width: 12,
      textAlign: "center",
      fontFamily: "SUIT",
      fontSize: 20,
      fontWeight: "700",
      lineHeight: 28,
      color: colors.gray09,
    },

    confirmButton: {
      display: "flex",
      height: 54,
      marginTop: 30,
      padding: 10,
      alignItems: "center",
      justifyContent:
        "center",
      gap: 10,
      alignSelf: "stretch",
      borderRadius: 8,
      backgroundColor:
        colors.main,
    },

    confirmButtonText: {
      fontFamily: "SUIT",
      fontSize: 16,
      fontWeight: "800",
      lineHeight: 22.4,
      color: colors.white,
    },

    mapSearchRow: {
      flexDirection: "row",
      gap: 8,
      marginTop: 8,
      marginHorizontal: 24,
    },

    placeSearchBox: {
      flex: 1,
      height: 46,
      paddingHorizontal: 14,
      flexDirection: "row",
      alignItems: "center",
      borderRadius: 4,
      backgroundColor:
        colors.white,
      shadowColor:
        "#3D445E",

      shadowOffset: {
        width: 0,
        height: 2,
      },

      shadowOpacity: 0.08,
      shadowRadius: 8,
      elevation: 2,
    },

    placeSearchInput: {
      ...singleLineInputStyle,
      flex: 1,
      minWidth: 0,
      height: "100%",
      marginLeft: 10,
      fontFamily: "SUIT",
      fontSize: 16,
      fontWeight: "700",
      color: colors.gray09,
    },

    placeResultPanel: {
      maxHeight: 214,
      marginTop: 8,
      marginHorizontal: 24,
      borderWidth: 1,
      borderColor:
        colors.gray04,
      borderRadius: 8,
      overflow: "hidden",
      backgroundColor:
        colors.white,
      shadowColor:
        "#3D445E",

      shadowOffset: {
        width: 0,
        height: 4,
      },

      shadowOpacity: 0.1,
      shadowRadius: 12,
      elevation: 3,
    },

    placeResultList: {
      maxHeight: 214,
    },

    placeResultRow: {
      minHeight: 64,
      paddingHorizontal: 16,
      paddingVertical: 10,
      justifyContent:
        "center",
      borderBottomWidth: 1,
      borderBottomColor:
        colors.gray03,
    },

    placeResultName: {
      fontFamily: "SUIT",
      fontSize: 15,
      fontWeight: "800",
      lineHeight: 21,
      color: colors.gray09,
    },

    placeResultAddress: {
      marginTop: 3,
      fontFamily: "SUIT",
      fontSize: 12,
      fontWeight: "600",
      lineHeight: 16.8,
      color: colors.gray07,
    },

    placeResultStatus: {
      paddingHorizontal: 16,
      paddingVertical: 18,
      fontFamily: "SUIT",
      fontSize: 14,
      fontWeight: "700",
      lineHeight: 19.6,
      color: colors.gray07,
    },

    mapAddressListFooter: {
      position: "absolute",
      left: 0,
      right: 0,
      bottom: 0,
      paddingHorizontal: 20,
      paddingBottom: 16,
    },

    currentLocationStatus: {
      ...typography.caption01M,
      alignSelf: "flex-end",
      marginHorizontal: 24,
      marginTop: 6,
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 8,
      backgroundColor: colors.white,
      color: colors.gray08,
    },

    mapAddressListButton: {
      height: 54,
      padding: 10,
      alignItems: "center",
      justifyContent:
        "center",
      borderWidth: 1,
      borderColor:
        colors.gray04,
      borderRadius: 8,
      backgroundColor:
        colors.white,
    },

    mapAddressListButtonText: {
      fontFamily: "SUIT",
      fontSize: 14,
      fontStyle: "normal",
      fontWeight: "700",
      lineHeight: 19.6,
      letterSpacing: -0.14,
      color: colors.gray08,
      textAlign: "center",
    },

    routeSheet: {
      position: "absolute",
      left: 0,
      right: 0,
      bottom: 0,

      paddingHorizontal: 20,
      paddingBottom: 16,

      borderTopLeftRadius:
        16,

      borderTopRightRadius:
        16,

      backgroundColor:
        colors.white,

      overflow: "hidden",
    },

    routeSheetHandleArea: {
      height: 36,

      alignItems: "center",

      justifyContent:
        "center",
    },

    routeSheetContent: {
      flex: 1,
      minHeight: 0,
    },

    routeFieldLabel: {
      marginTop: 0,
      marginBottom: 4,
      fontFamily: "SUIT",
      fontSize: 11,
      fontWeight: "700",
      lineHeight: 15.4,
      color: colors.gray07,
    },

    routeField: {
      width: "100%",
      alignSelf: "stretch",
      height: 46,
      marginBottom: 8,
      borderWidth: 1,
      borderColor:
        colors.gray04,
      borderRadius: 8,
      backgroundColor:
        colors.white,
    },

    routeFieldActive: {
      borderColor:
        colors.main,
    },

    routeFieldInput: {
      ...singleLineInputStyle,
      flex: 1,
      width: "100%",
      minWidth: 0,
      height: "100%",
      paddingHorizontal: 14,
      fontFamily: "SUIT",
      fontSize: 14,
      fontWeight: "700",
      color: colors.gray09,
    },

    mapSelectionListWrap: {
      position: "relative",
      width: "100%",
      minHeight: 0,
    },

    mapSelectionList: {
      flex: 1,
      minHeight: 0,
    },

    mapSelectionScrollContent: {
      paddingRight: 12,
    },

    mapSelectionResultRow: {
      height: 64,
    },

    mapSelectionScrollbarTrack: {
      position: "absolute",
      top: 6,
      bottom: 6,
      right: 2,
      width: 4,
      borderRadius: 2,
      backgroundColor: colors.gray03,
      overflow: "hidden",
    },

    mapSelectionScrollbarThumb: {
      width: 4,
      borderRadius: 2,
      backgroundColor: colors.gray06,
    },

    mapSelectedResultRow: {
      backgroundColor: "#E2F8EA",
    },

    mapSelectionError: {
      paddingVertical: 8,
      color: "#D14343",
    },

    mapConfirmButton: {
      height: 46,
      marginTop: 8,
      alignItems: "center",
      justifyContent:
        "center",
      borderRadius: 8,
      backgroundColor:
        colors.main,
    },

    mapConfirmButtonDisabled: {
      backgroundColor:
        colors.gray04,
    },

    mapConfirmButtonText: {
      fontFamily: "SUIT",
      fontSize: 14,
      fontWeight: "800",
      lineHeight: 19.6,
      color: colors.white,
    },

    resultScreen: {
      flex: 1,
      backgroundColor:
        colors.gray01,
    },

    resultHeader: {
      display: "flex",
      height: layout.headerHeight,
      flexShrink: 0,
      paddingVertical: 0,
      paddingHorizontal: layout.screenMargin,
      flexDirection: "row",
      alignItems: "center",
      gap: layout.headerTitleGap,
      alignSelf: "stretch",
      backgroundColor:
        colors.gray01,
    },

    resultBackButton: {
      width: 24,
      height: 24,
      flexShrink: 0,
      alignItems: "center",
      justifyContent:
        "center",
    },

    routeSummaryPill: {
      display: "flex",
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 0,
      flexBasis: 0,
      height: 48,
      paddingHorizontal: 16,
      paddingVertical: 0,
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      borderWidth: 1,
      borderColor:
        colors.gray04,
      borderRadius: 8,
      backgroundColor:
        colors.white,
    },

    routeSummaryInput: {
      flex: 1,
      flexShrink: 1,
      height: 24,
      minWidth: 0,
      paddingVertical: 0,
      overflow: "hidden",
      textAlign: "center",
      fontFamily: "SUIT",
      fontSize: 16,
      fontWeight: "700",
      lineHeight: 22.4,
      color: colors.gray09,
    },

    resultNotice: {
      display: "flex",
      paddingVertical: 12,
      paddingHorizontal: 16,
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      alignSelf: "stretch",
      borderRadius: 4,
      backgroundColor:
        colors.gray02,
    },

    resultNoticeText: {
      flexShrink: 1,
      fontFamily: "SUIT",
      fontSize: 12,
      fontStyle: "normal",
      fontWeight: "500",
      lineHeight: 19.2,
      letterSpacing: -0.12,
      color: colors.gray07,
    },

    decisionOverlay: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
      paddingHorizontal: 24,
      backgroundColor: "rgba(52, 56, 59, 0.28)",
    },

    decisionCard: {
      width: "100%",
      maxWidth: 360,
      padding: 24,
      borderRadius: 16,
      backgroundColor: colors.white,
      elevation: 3,
    },

    decisionTitle: {
      fontFamily: "SUIT",
      fontSize: 18,
      fontWeight: "700",
      lineHeight: 25,
      color: colors.gray08,
    },

    decisionMessage: {
      marginTop: 12,
      fontFamily: "SUIT",
      fontSize: 15,
      lineHeight: 22,
      color: colors.gray07,
    },

    decisionActions: {
      flexDirection: "row",
      gap: 8,
      marginTop: 24,
    },

    decisionSecondaryButton: {
      flex: 1,
      minHeight: 44,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 10,
      backgroundColor: colors.gray02,
    },

    decisionSecondaryButtonText: {
      fontFamily: "SUIT",
      fontSize: 14,
      fontWeight: "700",
      color: colors.gray07,
    },

    decisionPrimaryButton: {
      flex: 1.6,
      minHeight: 44,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 10,
      backgroundColor: colors.main,
    },

    decisionPrimaryButtonText: {
      fontFamily: "SUIT",
      fontSize: 14,
      fontWeight: "700",
      color: colors.white,
    },

    routeResultContent: {
      flex: 1,
      paddingTop: 18,
      paddingHorizontal: 20,
      backgroundColor:
        colors.white,
    },
    routeResultList: { paddingBottom: 24, gap: 16 },
    routeResultCard: { paddingBottom: 20, borderBottomWidth: 1, borderBottomColor: colors.gray04 },

    routeStatusBox: {
      minHeight: 180,
      alignItems: "center",
      justifyContent:
        "center",
    },

    routeStatusText: {
      textAlign: "center",
      fontFamily: "SUIT",
      fontSize: 15,
      fontWeight: "700",
      lineHeight: 21,
      color: colors.gray06,
    },

    routeSelectionError: {
      ...typography.body02M,
      color: colors.gray09,
      textAlign: "center",
      paddingHorizontal: 16,
      paddingVertical: 12,
      backgroundColor: colors.gray02,
    },

    optionBadges: {
      flexDirection: "row",
      gap: 8,
    },

    optionBadge: {
      display: "flex",
      height: 20,
      paddingVertical: 2,
      paddingHorizontal: 8,
      justifyContent: "center",
      alignItems: "center",
      gap: 10,
      borderRadius: 100,
      backgroundColor: "#D4E2FF",
    },

    optionBadgeText: {
      fontFamily: "Pretendard",
      fontSize: 12,
      fontStyle: "normal",
      fontWeight: "500",
      lineHeight: 16.8,
      color: "#2E6AE2",
      ...Platform.select({ web: { fontFeatureSettings: '"ss05" on' } }),
    },

    totalTimeRow: {
      marginTop: 12,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 12,
    },
    routeDurationRow: { flexDirection: "row", alignItems: "flex-end", flexShrink: 0 },

    estimatedDepartureText: {
      flexShrink: 1,
      fontFamily: "SUIT",
      fontSize: 14,
      color: colors.gray08,
      textAlign: "right",
    },

    totalTimeNumber: {
      fontFamily: "SUIT",
      fontSize: 24,
      fontStyle: "normal",
      fontWeight: "700",
      lineHeight: 24,
      letterSpacing: -0.24,
      color: colors.gray09,
    },

    totalTimeUnit: {
      marginLeft: 4,
      fontFamily: "SUIT",
      fontSize: 16,
      fontStyle: "normal",
      fontWeight: "500",
      lineHeight: 22.4,
      letterSpacing: -0.16,
      color: colors.gray08,
    },

    routeTimeline: {
      height: 20,
      marginTop: 14,
      flexDirection: "row",
      alignItems: "center",
      overflow: "hidden",
      borderRadius: 10,
      backgroundColor:
        colors.gray04,
    },
















    routeAlarmButton: {
      flexDirection: "row",
      gap: 8,
      height: 46,
      marginTop: 22,
      alignItems: "center",
      justifyContent:
        "center",
      borderWidth: 1,
      borderColor:
        colors.gray04,
      borderRadius: 8,
      backgroundColor:
        colors.white,
    },

    routeAlarmButtonText: {
      fontFamily: "SUIT",
      fontSize: 14,
      fontStyle: "normal",
      fontWeight: "500",
      lineHeight: 19.6,
      letterSpacing: -0.14,
      textAlign: "center",
      color: colors.gray08,
    },

    finalScreen: {
      flex: 1,
      backgroundColor:
        colors.gray01,
    },

    finalScroll: {
      flex: 1,
    },

    finalScrollContent: {
      flexGrow: 1,
      backgroundColor:
        colors.white,
    },

    finalRouteHeader: {
      paddingHorizontal: 20,
      paddingTop: 10,
      paddingBottom: 18,
      backgroundColor:
        colors.gray02,
    },

    finalRouteTopRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent:
        "flex-start",
    },


    finalTotalTime: {
      flexDirection: "row",
      alignItems:
        "flex-end",
    },

    finalTotalTimeNumber: {
      fontFamily: "SUIT",
      fontSize: 24,
      fontWeight: "800",
      lineHeight: 30,
      color: colors.gray09,
    },

    finalRouteTimeline: {
      height: 20,
      marginTop: 18,
    },

    finalTotalTimeUnit: {
      marginBottom: 2,
      marginLeft: 3,
      fontFamily: "SUIT",
      fontSize: 14,
      fontWeight: "700",
      lineHeight: 19.6,
      color: colors.gray09,
    },

    finalContent: {
      paddingHorizontal: 10,
      paddingTop: 11,
      paddingBottom: 11,
      backgroundColor:
        colors.white,
    },

    finalRouteTimeBox: {
      display: "flex",
      paddingVertical: 8,
      paddingHorizontal: 8,
      flexDirection: "column",
      alignItems: "flex-start",
      alignSelf: "stretch",
      gap: 12,
      borderTopWidth: 1,
      borderTopColor:
        colors.gray04,
      backgroundColor:
        colors.gray02,
    },

    timeSummaryRow: {
      alignSelf: "stretch",
      flexDirection: "row",
      alignItems:
        "flex-end",
      gap: 6,
    },

    timeSummaryBlock: {
      flex: 1,
    },

    finalLabel: {
      marginBottom: 4,
      fontFamily: "SUIT",
      fontSize: 14,
      fontStyle: "normal",
      fontWeight: "500",
      lineHeight: 19.6,
      letterSpacing: -0.14,
      color: colors.gray07,
    },

    timeCard: {
      height: 54,
      alignItems: "center",
      justifyContent:
        "center",
      borderWidth: 1,
      borderColor:
        colors.gray04,
      borderRadius: 8,
      backgroundColor:
        colors.white,
    },

    timeCardText: {
      fontFamily: "SUIT",
      fontSize: 18,
      fontStyle: "normal",
      fontWeight: "600",
      lineHeight: 18,
      letterSpacing: -0.18,
      textAlign: "right",
      color: colors.gray07,
    },

    resetRouteButton: {
      height: 46,
      alignSelf: "stretch",
      alignItems: "center",
      justifyContent:
        "center",
      borderWidth: 1,
      borderColor:
        colors.gray04,
      borderRadius: 8,
      backgroundColor:
        colors.white,
    },

    resetRouteButtonText: {
      fontFamily: "SUIT",
      fontSize: 14,
      fontWeight: "700",
      lineHeight: 19.6,
      color: colors.gray08,
    },

    finalDivider: {
      height: 16,
      backgroundColor:
        colors.gray02,
    },

    questionText: {
      ...typography.body01R,
      fontWeight: "500",
      color: colors.gray09,
    },

    reminderSelect: {
      height: 54,
      marginTop: 8,
      paddingHorizontal: 16,
      flexDirection: "row",
      alignItems: "center",
      justifyContent:
        "space-between",
      borderWidth: 1,
      borderColor:
        colors.gray04,
      borderRadius: 8,
      backgroundColor:
        colors.white,
    },

    reminderSelectText: {
      fontFamily: "SUIT",
      fontSize: 16,
      fontWeight: "700",
      lineHeight: 22.4,
      color: colors.gray08,
    },

    repeatQuestionText: {
      marginTop: 14,
      ...typography.body01R,
      fontWeight: "500",
      color: colors.gray09,
    },

    dayRow: {
      marginTop: 8,
      flexDirection: "row",
      justifyContent:
        "space-between",
      gap: 8,
    },

    dayButton: {
      flex: 1,
      height: 46,
      alignItems: "center",
      justifyContent:
        "center",
      borderWidth: 1,
      borderColor:
        colors.gray04,
      borderRadius: 8,
      backgroundColor:
        colors.white,
    },

    dayButtonSelected: {
      borderColor:
        colors.main,
      backgroundColor:
        colors.sub,
    },

    dayButtonText: {
      fontFamily: "SUIT",
      fontSize: 14,
      fontWeight: "700",
      lineHeight: 19.6,
      color: colors.gray07,
    },

    dayButtonTextSelected: {
      color: colors.main,
    },

    finalFooter: {
      marginTop: "auto",
      paddingHorizontal: 20,
      paddingBottom: 28,
      gap: 16,
      backgroundColor:
        colors.white,
    },

    finalInfoBox: {
      marginTop: 36,
      paddingVertical: 14,
      paddingHorizontal: 12,
      borderRadius: 4,
      backgroundColor:
        colors.gray02,
    },

    finalInfoText: {
      fontFamily: "SUIT",
      fontSize: 12,
      fontWeight: "600",
      lineHeight: 18,
      color: colors.gray07,
    },

    finalButtonRow: {
      marginTop: 14,
      flexDirection: "row",
      gap: 14,
    },

    prevButton: {
      flex: 1,
      height: 54,
      alignItems: "center",
      justifyContent:
        "center",
      borderWidth: 1,
      borderColor:
        colors.gray05,
      borderRadius: 8,
      backgroundColor:
        colors.white,
    },

    prevButtonText: {
      fontFamily: "SUIT",
      fontSize: 16,
      fontWeight: "700",
      lineHeight: 22.4,
      color: colors.gray08,
    },

    saveButton: {
      flex: 1,
      height: 54,
      alignItems: "center",
      justifyContent:
        "center",
      borderRadius: 8,
      backgroundColor:
        colors.main,
    },

    saveButtonDisabled: {
      backgroundColor:
        colors.gray05,
    },

    saveButtonText: {
      fontFamily: "SUIT",
      fontSize: 16,
      fontWeight: "800",
      lineHeight: 22.4,
      color: colors.white,
    },

    reminderOverlay: {
      flex: 1,
      paddingHorizontal: 20,
      justifyContent:
        "center",
      backgroundColor:
        "rgba(52, 56, 59, 0.32)",
    },

    registrationErrorOverlay: {
      flex: 1,
      paddingHorizontal: 20,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: "rgba(52, 56, 59, 0.32)",
    },

    registrationErrorCard: {
      width: "100%",
      maxWidth: 328,
      paddingTop: 24,
      paddingHorizontal: 24,
      paddingBottom: 16,
      alignItems: "center",
      gap: 12,
      borderWidth: 1,
      borderColor: colors.gray03,
      borderRadius: 16,
      backgroundColor: colors.white,
      shadowColor: "#B9C8D0",
      shadowOffset: { width: 0, height: 0 },
      shadowOpacity: 0.15,
      shadowRadius: 20,
      boxShadow: "0 0 20px rgba(185, 200, 208, 0.15)",
      elevation: 3,
    },

    registrationErrorTitle: {
      width: "100%",
      fontFamily: "SUIT",
      fontSize: 16,
      fontWeight: "600",
      lineHeight: 22.4,
      letterSpacing: -0.16,
      color: colors.gray09,
      textAlign: "center",
    },

    registrationErrorDescription: {
      width: "100%",
      fontFamily: "SUIT",
      fontSize: 12,
      fontWeight: "500",
      lineHeight: 19.2,
      letterSpacing: -0.12,
      color: colors.gray07,
      textAlign: "center",
    },

    registrationErrorButton: {
      paddingVertical: 8,
      paddingHorizontal: 28,
      alignItems: "center",
      justifyContent: "center",
      gap: 10,
      borderRadius: 50,
      backgroundColor: colors.main,
    },

    registrationErrorButtonText: {
      fontFamily: "SUIT",
      fontSize: 13,
      fontWeight: "500",
      lineHeight: 18.2,
      letterSpacing: -0.13,
      color: colors.white,
    },

    reminderCard: {
      paddingTop: 24,
      paddingHorizontal: 24,
      paddingBottom: 26,
      borderRadius: 16,
      backgroundColor:
        colors.white,
    },

    reminderHeader: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent:
        "space-between",
    },

    reminderTitle: {
      fontFamily: "SUIT",
      fontSize: 16,
      fontWeight: "800",
      lineHeight: 22.4,
      color: colors.gray07,
    },

    reminderCloseButton: {
      width: 30,
      height: 30,
      alignItems: "center",
      justifyContent:
        "center",
    },

    reminderList: {
      marginTop: 22,
      gap: 21,
    },

    reminderRow: {
      minHeight: 35,
      flexDirection: "row",
      alignItems: "center",
      justifyContent:
        "space-between",
    },

    reminderOptionText: {
      fontFamily: "SUIT",
      fontSize: 20,
      fontWeight: "700",
      lineHeight: 28,
      color: colors.gray08,
    },

    reminderSwitch: {
      width: 44,
      height: 26,
      padding: 3,
      justifyContent:
        "center",
      borderRadius: 13,
      backgroundColor:
        colors.gray05,
    },

    reminderSwitchOn: {
      alignItems:
        "flex-end",
      backgroundColor:
        colors.main,
    },

    reminderSwitchThumb: {
      width: 20,
      height: 20,
      borderRadius: 10,
      backgroundColor:
        colors.white,
    },
  });
