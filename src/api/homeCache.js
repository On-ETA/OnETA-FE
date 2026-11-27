import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";

const CACHE_PREFIX = "oneta.homeCache";

export const homeCacheKeys = {
  addresses: "addresses",
  firstLastRoute: "firstLastRoute",
  firstTransitRoute: "firstTransitRoute",
  lastTransitRoute: "lastTransitRoute",
  transitRouteSearch: "transitRouteSearch",
  arrivalNotifications: "arrivalNotifications",
  scheduleNotifications: "scheduleNotifications",
  depotNotifications: "depotNotifications",
  busRouteDirections: "busRouteDirections",
  hiddenArrivalNotifications: "hiddenArrivalNotifications",
  transitNotifications: "transitNotifications",
  firstTransitNotifications: "firstTransitNotifications",
  lastTransitNotifications: "lastTransitNotifications",
  myPage: "myPage",
};

export const startupCacheKeys = [
  homeCacheKeys.depotNotifications,
  homeCacheKeys.scheduleNotifications,
  homeCacheKeys.addresses,
  homeCacheKeys.firstTransitRoute,
  homeCacheKeys.lastTransitRoute,
  homeCacheKeys.hiddenArrivalNotifications,
];

const memoryCache = new Map();
const cacheVersions = new Map();
const storageOperations = new Map();
const cacheListeners = new Map();

function notifyHomeCache(key, value) {
  const listeners = cacheListeners.get(key);
  if (!listeners) return;
  listeners.forEach((listener) => {
    try {
      listener(value);
    } catch {
      // Cache subscribers should never break cache writes.
    }
  });
}

export function subscribeHomeCache(key, listener) {
  let listeners = cacheListeners.get(key);
  if (!listeners) {
    listeners = new Set();
    cacheListeners.set(key, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      cacheListeners.delete(key);
    }
  };
}

function markCacheChange(cacheKey) {
  cacheVersions.set(cacheKey, (cacheVersions.get(cacheKey) ?? 0) + 1);
}

function enqueueStorageOperation(cacheKey, task) {
  const previous = storageOperations.get(cacheKey) ?? Promise.resolve();
  const pending = previous.catch(() => null).then(task);
  storageOperations.set(cacheKey, pending);
  const cleanup = () => {
    if (storageOperations.get(cacheKey) === pending) storageOperations.delete(cacheKey);
  };
  pending.then(cleanup, cleanup);
  return pending;
}

function getWebStorage() {
  if (typeof globalThis === "undefined") {
    return null;
  }

  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function getCacheKey(key) {
  return `${CACHE_PREFIX}.${key}`;
}

export function readHomeCache(key, fallbackValue = null) {
  const cacheKey = getCacheKey(key);

  if (memoryCache.has(cacheKey)) {
    return memoryCache.get(cacheKey);
  }

  if (Platform.OS !== "web") {
    return fallbackValue;
  }

  const storage = getWebStorage();

  if (!storage) {
    return fallbackValue;
  }

  try {
    const value = storage.getItem(cacheKey);
    const parsedValue = value ? JSON.parse(value) : fallbackValue;

    if (value) {
      memoryCache.set(cacheKey, parsedValue);
    }

    return parsedValue;
  } catch {
    return fallbackValue;
  }
}

export function writeHomeCache(key, value) {
  const cacheKey = getCacheKey(key);
  markCacheChange(cacheKey);
  memoryCache.set(cacheKey, value);
  notifyHomeCache(key, value);

  if (Platform.OS !== "web") {
    enqueueStorageOperation(cacheKey, () => AsyncStorage.setItem(cacheKey, JSON.stringify(value))).catch(() => {
      // Cache writes should never block the app flow.
    });

    return value;
  }

  const storage = getWebStorage();

  if (!storage) {
    return value;
  }

  try {
    storage.setItem(cacheKey, JSON.stringify(value));
  } catch {
    // Cache writes should never block the app flow.
  }

  return value;
}

export async function writeHomeCacheAsync(key, value) {
  const cacheKey = getCacheKey(key);
  markCacheChange(cacheKey);
  memoryCache.set(cacheKey, value);
  notifyHomeCache(key, value);

  if (Platform.OS === "web") {
    const storage = getWebStorage();

    if (!storage) {
      return value;
    }

    try {
      storage.setItem(cacheKey, JSON.stringify(value));
    } catch {
      // Cache writes should never block the app flow.
    }

    return value;
  }

  await enqueueStorageOperation(cacheKey, () => AsyncStorage.setItem(cacheKey, JSON.stringify(value))).catch(() => null);

  return value;
}

export function removeHomeCache(key) {
  const cacheKey = getCacheKey(key);
  markCacheChange(cacheKey);
  memoryCache.delete(cacheKey);

  if (Platform.OS !== "web") {
    return enqueueStorageOperation(cacheKey, () => AsyncStorage.removeItem(cacheKey)).catch(() => {
      // Ignore cache cleanup failures.
    });

  }

  const storage = getWebStorage();

  if (!storage) {
    return;
  }

  try {
    storage.removeItem(cacheKey);
  } catch {
    // Ignore cache cleanup failures.
  }
}

export async function clearHomeCacheAsync() {
  await Promise.all(Object.values(homeCacheKeys).map(removeHomeCache));
}

export async function readHomeCacheAsync(key, fallbackValue = null) {
  const cacheKey = getCacheKey(key);

  if (Platform.OS === "web") {
    return readHomeCache(key, fallbackValue);
  }

  if (memoryCache.has(cacheKey)) {
    return memoryCache.get(cacheKey);
  }

  try {
    await storageOperations.get(cacheKey)?.catch(() => null);
    if (memoryCache.has(cacheKey)) return memoryCache.get(cacheKey);
    const version = cacheVersions.get(cacheKey);
    const value = await AsyncStorage.getItem(cacheKey);
    if (version !== cacheVersions.get(cacheKey)) return readHomeCache(key, fallbackValue);
    const parsedValue = value ? JSON.parse(value) : fallbackValue;

    if (value) {
      memoryCache.set(cacheKey, parsedValue);
    }

    return parsedValue;
  } catch {
    return fallbackValue;
  }
}

export async function hydrateHomeCache(keys = startupCacheKeys) {
  if (Platform.OS === "web") {
    keys.forEach((key) => readHomeCache(key));
    return;
  }

  await Promise.all(keys.map((key) => readHomeCacheAsync(key)));
}
