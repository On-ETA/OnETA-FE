import * as Location from "expo-location";
import { NativeModules, Platform } from "react-native";

import { createLocationPermissionError } from "../utils/locationError";
import { getNativeAddress, isSamePlaceAddress } from "../utils/roadAddress";

const LAST_KNOWN_MAX_AGE_MS = 60_000;
const ACCURACY_FILTER_WINDOW_MS = 15_000;
const MAX_SPIKE_ACCURACY_METERS = 50;
const COARSE_ACCURACY_THRESHOLD_METERS = 500;
const WATCH_DISTANCE_INTERVAL_METERS = 2;
const WATCH_TIME_INTERVAL_MS = 1000;
let permissionPromise = null;
let recentCoordinate = null;

function getPreferredLocationAccuracy() {
  return Location.Accuracy?.Highest ?? Location.Accuracy?.High ?? Location.Accuracy?.Balanced;
}

async function resolveForegroundLocationPermission(shouldRequest = () => false) {
  if (Platform.OS === "web") {
    throw new Error(
      "웹 환경에서는 브라우저 위치 기능을 사용해주세요.",
    );
  }

  let permission = await Location.getForegroundPermissionsAsync();
  if (permission.status !== "granted" && permission.canAskAgain !== false && shouldRequest()) {
    permissionPromise ??= Location.requestForegroundPermissionsAsync().finally(() => {
      permissionPromise = null;
    });
    permission = await permissionPromise;
  }
  if (permission.status !== "granted") {
    throw createLocationPermissionError();
  }

  return permission;
}

export async function ensureForegroundLocationPermission(shouldRequest = () => false) {
  await resolveForegroundLocationPermission(shouldRequest);
  return true;
}

function normalizeCoordinate({
  latitude,
  longitude,
} = {}) {
  const resolvedLatitude =
    Number(latitude);

  const resolvedLongitude =
    Number(longitude);

  if (
    !Number.isFinite(
      resolvedLatitude,
    ) ||
    !Number.isFinite(
      resolvedLongitude,
    )
  ) {
    throw new Error(
      "올바르지 않은 위치 좌표입니다.",
    );
  }

  return {
    latitude: resolvedLatitude,
    longitude: resolvedLongitude,
  };
}

function getFreshRecentCoordinate() {
  if (!recentCoordinate) return null;
  return (Date.now() - recentCoordinate.timestamp) <= LAST_KNOWN_MAX_AGE_MS
    ? recentCoordinate
    : null;
}

function shouldIgnoreLowAccuracyFix(lastAcceptedFix, accuracy, now) {
  if (!lastAcceptedFix || !Number.isFinite(accuracy) || accuracy <= 0) return false;
  if (!Number.isFinite(lastAcceptedFix.accuracy) || lastAcceptedFix.accuracy <= 0) return false;
  if ((now - lastAcceptedFix.timestamp) > ACCURACY_FILTER_WINDOW_MS) return false;
  return accuracy > MAX_SPIKE_ACCURACY_METERS && accuracy > lastAcceptedFix.accuracy * 2;
}

export function watchCurrentCoordinate(onCoordinate, onError, options = {}) {
  const { onAccuracyStatus } = options ?? {};
  let active = true;
  let subscription;
  let receivedAnyFix = false;
  let receivedWatchFix = false;
  let isCoarsePermission = false;
  let lastAcceptedFix = null;
  const reportError = error => {
    if (active) onError(error);
  };
  const emitCoordinate = (position, source) => {
    const coords = position?.coords ?? position ?? {};
    const { latitude, longitude, accuracy } = coords;
    if (!active || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;
    if (source === "cached" && receivedAnyFix) return false;
    if (source === "current" && receivedWatchFix) return false;

    const now = Date.now();
    if (source !== "cached" && shouldIgnoreLowAccuracyFix(lastAcceptedFix, accuracy, now)) {
      return false;
    }

    receivedAnyFix = true;
    if (source === "watch") receivedWatchFix = true;
    if (source !== "cached") {
      lastAcceptedFix = {
        accuracy: Number.isFinite(accuracy) && accuracy > 0 ? accuracy : null,
        timestamp: now,
      };
      if (Number.isFinite(accuracy) && accuracy >= COARSE_ACCURACY_THRESHOLD_METERS) {
        onAccuracyStatus?.("coarse");
      } else if (!isCoarsePermission && Number.isFinite(accuracy) && accuracy > 0 && accuracy < 100) {
        onAccuracyStatus?.("precise");
      }
    }

    const coordinate = { latitude, longitude };
    const timestamp = source === "cached"
      ? (Number.isFinite(position?.timestamp) ? position.timestamp : now)
      : now;
    if (!recentCoordinate || timestamp >= recentCoordinate.timestamp) {
      recentCoordinate = { ...coordinate, timestamp };
    }
    onCoordinate(coordinate);
    return true;
  };

  async function start() {
    const permission = await resolveForegroundLocationPermission(() => active);
    if (!active) return;

    isCoarsePermission = permission?.android?.accuracy === "coarse";
    if (isCoarsePermission) {
      onAccuracyStatus?.("coarse");
    }

    const accuracy = getPreferredLocationAccuracy();
    const lastKnownPromise = typeof Location.getLastKnownPositionAsync === "function"
      ? Location.getLastKnownPositionAsync({ maxAge: LAST_KNOWN_MAX_AGE_MS })
        .then(position => {
          if (!active || receivedAnyFix) return position;
          const hasPosition = position
            && Number.isFinite(position?.coords?.latitude)
            && Number.isFinite(position?.coords?.longitude);
          if (!hasPosition) return null;
          const recent = getFreshRecentCoordinate();
          if (!recent || !Number.isFinite(position.timestamp) || position.timestamp >= recent.timestamp) {
            emitCoordinate(position, "cached");
          } else {
            emitCoordinate(recent, "cached");
          }
          return position;
        })
        .catch(() => null)
      : Promise.resolve(null);

    if (typeof Location.getCurrentPositionAsync === "function") {
      Location.getCurrentPositionAsync({
        accuracy,
        mayShowUserSettingsDialog: false,
      })
        .then(position => {
          if (position) emitCoordinate(position, "current");
        })
        .catch(() => null);
    }

    subscription = await Location.watchPositionAsync({
      accuracy,
      distanceInterval: WATCH_DISTANCE_INTERVAL_METERS,
      timeInterval: WATCH_TIME_INTERVAL_MS,
    }, position => {
      emitCoordinate(position, "watch");
    }, message => reportError(new Error(message)));

    if (!active) {
      subscription.remove();
      return;
    }

    await lastKnownPromise;
    if (active && !receivedAnyFix) {
      const recent = getFreshRecentCoordinate();
      if (recent) emitCoordinate(recent, "cached");
    }
  }

  start().catch(reportError);
  return () => {
    active = false;
    subscription?.remove();
  };
}

const SAME_POINT_PARCEL_MAX_DISTANCE_METERS = 15;

function getCoordinateDistanceMeters(fromLat, fromLng, toLat, toLng) {
  if (
    !Number.isFinite(fromLat) ||
    !Number.isFinite(fromLng) ||
    !Number.isFinite(toLat) ||
    !Number.isFinite(toLng)
  ) {
    return Infinity;
  }
  if (fromLat === toLat && fromLng === toLng) return 0;
  const toRadians = (degree) => (degree * Math.PI) / 180;
  const latDelta = toRadians(toLat - fromLat);
  const lngDelta = toRadians(toLng - fromLng);
  const a =
    Math.sin(latDelta / 2) ** 2 +
    Math.cos(toRadians(fromLat)) *
      Math.cos(toRadians(toLat)) *
      Math.sin(lngDelta / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export async function reverseGeocode({
  latitude,
  longitude,
} = {}) {
  const coordinate =
    normalizeCoordinate({
      latitude,
      longitude,
    });

  const koreanGeocoder = NativeModules?.OnetaGeocoder;
  let results;
  if (Platform.OS === "android" && koreanGeocoder) {
    results = await koreanGeocoder.reverseGeocode(coordinate.latitude, coordinate.longitude);
  } else {
    if (Platform.OS === "android") await ensureForegroundLocationPermission();
    results = await Location.reverseGeocodeAsync(coordinate);
  }

  const addresses = (results ?? []).map((raw) => ({ ...getNativeAddress(raw), raw }));
  const result = addresses.find(({ roadAddress }) => roadAddress)
    ?? addresses.find(({ jibunAddress }) => jibunAddress);
  if (!result) throw new Error("선택한 위치의 주소 정보가 없습니다.");

  const address = result.roadAddress || result.jibunAddress;
  const { latitude: addressLatitude, longitude: addressLongitude } = result.raw;
  // Combine parcel records that the geocoder locates at the same building point (within 15m).
  const matchingParcels = !result.jibunAddress && Number.isFinite(addressLatitude) && Number.isFinite(addressLongitude)
    ? addresses.filter(candidate => candidate.jibunAddress
      && getCoordinateDistanceMeters(
        addressLatitude,
        addressLongitude,
        candidate.raw.latitude,
        candidate.raw.longitude,
      ) <= SAME_POINT_PARCEL_MAX_DISTANCE_METERS)
    : [];
  const samePointParcel = matchingParcels[0]?.jibunAddress;
  const uniqueParcel = matchingParcels.every(candidate => isSamePlaceAddress(samePointParcel, candidate.jibunAddress))
    ? samePointParcel
    : undefined;
  return {
    ...result,
    ...coordinate,
    address,
    jibunAddress: result.jibunAddress || uniqueParcel || "",
    name: address,
  };
}
