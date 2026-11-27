import AsyncStorage from "@react-native-async-storage/async-storage";

const MAP_CENTER_KEY = "oneta.lastMapCenter.v1";
const SAVE_INTERVAL_MS = 30_000;
let cachedCenter;
let storedCenter;
let pendingRead;
let pendingWrite = Promise.resolve();
let saveTimer;

function isSameCenter(previous, center) {
  return previous?.latitude === center.latitude && previous?.longitude === center.longitude;
}

export function readCachedMapCenter() {
  return cachedCenter;
}

export function loadCachedMapCenter() {
  if (cachedCenter !== undefined) return Promise.resolve(cachedCenter);

  pendingRead ??= AsyncStorage.getItem(MAP_CENTER_KEY).then(value => {
    const position = JSON.parse(value);
    const { latitude, longitude } = position ?? {};
    return Number.isFinite(latitude) && Math.abs(latitude) <= 90
      && Number.isFinite(longitude) && Math.abs(longitude) <= 180
      ? { latitude, longitude }
      : null;
  }).catch(() => null).then(center => {
    if (cachedCenter === undefined) {
      storedCenter = center;
      cachedCenter = center;
    }
    return cachedCenter;
  });
  return pendingRead;
}

export function rememberMapCenter(center) {
  if (isSameCenter(cachedCenter, center)) return;

  // Reopening the map can use the latest center even before it reaches storage.
  cachedCenter = center;
  saveTimer ??= setTimeout(flushCachedMapCenter, SAVE_INTERVAL_MS);
}

export function flushCachedMapCenter() {
  clearTimeout(saveTimer);
  saveTimer = undefined;

  pendingWrite = pendingWrite.then(async () => {
    const center = cachedCenter;
    if (!center || isSameCenter(storedCenter, center)) return;
    await AsyncStorage.setItem(MAP_CENTER_KEY, JSON.stringify(center));
    storedCenter = center;
  }).catch(() => null);
  return pendingWrite;
}
