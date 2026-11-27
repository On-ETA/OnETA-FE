import { cleanKoreanAddress } from "../utils/roadAddress";
import { preloadNaverMap } from "./NaverMapView";

const LAST_KNOWN_MAX_AGE_MS = 60_000;
const ACCURACY_FILTER_WINDOW_MS = 15_000;
const MAX_SPIKE_ACCURACY_METERS = 50;
const COARSE_ACCURACY_THRESHOLD_METERS = 500;

function shouldIgnoreLowAccuracyFix(lastAcceptedFix, accuracy, now) {
  if (!lastAcceptedFix || !Number.isFinite(accuracy) || accuracy <= 0) return false;
  if (!Number.isFinite(lastAcceptedFix.accuracy) || lastAcceptedFix.accuracy <= 0) return false;
  if ((now - lastAcceptedFix.timestamp) > ACCURACY_FILTER_WINDOW_MS) return false;
  return accuracy > MAX_SPIKE_ACCURACY_METERS && accuracy > lastAcceptedFix.accuracy * 2;
}

export function watchCurrentCoordinate(onCoordinate, onError, options = {}) {
  const { onAccuracyStatus } = options ?? {};
  const geolocation = globalThis.navigator?.geolocation;
  if (!geolocation) {
    onError(new Error("현재 위치 기능을 사용할 수 없습니다."));
    return () => {};
  }

  let active = true;
  let watchId = null;
  let didFallback = false;
  let lastAcceptedFix = null;

  const startWatch = (enableHighAccuracy) => {
    let localWatchId = null;
    let settled = false;
    const id = geolocation.watchPosition(position => {
      if (!active || settled) return;
      const { latitude, longitude, accuracy } = position?.coords ?? {};
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;

      const now = Date.now();
      if (shouldIgnoreLowAccuracyFix(lastAcceptedFix, accuracy, now)) return;
      lastAcceptedFix = {
        accuracy: Number.isFinite(accuracy) && accuracy > 0 ? accuracy : null,
        timestamp: now,
      };
      if (Number.isFinite(accuracy) && accuracy >= COARSE_ACCURACY_THRESHOLD_METERS) {
        onAccuracyStatus?.("coarse");
      } else if (Number.isFinite(accuracy) && accuracy > 0 && accuracy < 100) {
        onAccuracyStatus?.("precise");
      }

      onCoordinate({ latitude, longitude });
    }, error => {
      if (!active || settled) return;
      // Fall back seamlessly if high-accuracy GPS is unavailable/times out on desktop browsers.
      if (enableHighAccuracy && !didFallback && (error?.code === 2 || error?.code === 3)) {
        didFallback = true;
        settled = true;
        const idToClear = localWatchId ?? watchId;
        watchId = null;
        if (idToClear !== null && idToClear !== undefined) geolocation.clearWatch(idToClear);
        startWatch(false);
        return;
      }
      onError(error);
    }, { enableHighAccuracy, maximumAge: LAST_KNOWN_MAX_AGE_MS, timeout: 10000 });
    localWatchId = id;
    if (!active || settled) {
      if (id !== null && id !== undefined) geolocation.clearWatch(id);
      return;
    }
    watchId = id;
  };

  startWatch(true);

  return () => {
    active = false;
    if (watchId !== null) geolocation.clearWatch(watchId);
  };
}

export async function reverseGeocode({ latitude, longitude }) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) throw new Error("위치 좌표가 올바르지 않습니다.");
  await preloadNaverMap();
  const maps = globalThis.naver?.maps;
  if (!maps?.Service?.reverseGeocode) throw new Error("지도 주소 변환 기능을 불러오지 못했습니다.");
  return new Promise((resolve, reject) => {
    maps.Service.reverseGeocode({
      coords: new maps.LatLng(latitude, longitude),
      orders: [maps.Service.OrderType?.ROAD_ADDR ?? "roadaddr", maps.Service.OrderType?.ADDR ?? "addr"].join(","),
    }, (status, response) => {
      if (status !== maps.Service.Status.OK) return reject(new Error("선택한 위치의 주소를 찾지 못했습니다."));
      const roadAddress = cleanKoreanAddress(response?.v2?.address?.roadAddress);
      const jibunAddress = cleanKoreanAddress(response?.v2?.address?.jibunAddress);
      const address = roadAddress || jibunAddress;
      if (!address) return reject(new Error("선택한 위치의 주소 정보가 없습니다."));
      resolve({ address, roadAddress, jibunAddress, name: address, latitude, longitude, raw: response });
    });
  });
}
