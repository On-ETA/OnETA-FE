import { getAccessToken, getAuthSessionId } from "../auth/tokens";
import { reissueAuthTokens } from "../auth/reissue";
import { requestJson } from "../client";
import {
  homeCacheKeys,
  readHomeCache,
  removeHomeCache,
  writeHomeCache,
} from "../homeCache";

const DEPOT_NOTIFICATIONS_ENDPOINT = "/api/notifications/depot";
const MY_DEPOT_NOTIFICATIONS_ENDPOINT = "/api/notifications/depot/my";
const DEPOT_ABORT_MESSAGE = "차고지 목록 요청이 취소되었습니다.";
let depotListRequestId = 0;
let inFlightDepotRequest = null;

function createDepotAbortError() {
  return Object.assign(new Error(DEPOT_ABORT_MESSAGE), { name: "AbortError" });
}

function joinInFlightDepotRequest(entry, signal) {
  if (signal?.aborted) {
    return Promise.reject(createDepotAbortError());
  }

  entry.waiters += 1;
  let settled = false;

  return new Promise((resolve, reject) => {
    const releaseWaiter = (aborted) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      entry.waiters = Math.max(0, entry.waiters - 1);
      if (aborted && entry.waiters === 0 && entry.controller) {
        entry.controller.abort();
        if (inFlightDepotRequest === entry) {
          inFlightDepotRequest = null;
        }
      }
    };

    const onAbort = () => {
      releaseWaiter(true);
      reject(createDepotAbortError());
    };

    signal?.addEventListener("abort", onAbort, { once: true });
    entry.promise.then(
      (value) => {
        releaseWaiter(false);
        resolve(value);
      },
      (error) => {
        releaseWaiter(false);
        reject(error);
      },
    );
  });
}

function buildDepotNotificationEndpoint(userBusId) {
  return `${DEPOT_NOTIFICATIONS_ENDPOINT}/${encodeURIComponent(userBusId)}`;
}

function isAuthError(error) {
  return (
    error?.status === 401 ||
    error?.status === 403 ||
    error?.code === "C007" ||
    error?.code === "C005"
  );
}

function createBusinessError(response, fallbackMessage) {
  if (!response?.code || response.code === "SUCCESS") {
    return null;
  }

  const error = new Error(response.message ?? fallbackMessage);

  error.code = response.code;
  error.data = response;

  return error;
}

async function requestDepotNotificationJson(options) {
  const fallbackMessage =
    options.errorMessage ?? "차고지 출발 알림 요청에 실패했습니다.";

  try {
    const response = await requestJson(options);
    const businessError = createBusinessError(response, fallbackMessage);

    if (businessError) {
      throw businessError;
    }

    return response;
  } catch (error) {
    if (!isAuthError(error)) {
      throw error;
    }

    let nextAccessToken;

    try {
      const { accessToken } = await reissueAuthTokens({
        signal: options.signal,
      });
      nextAccessToken = accessToken;
    } catch {
      throw error;
    }

    const response = await requestJson({
      ...options,
      accessToken: nextAccessToken,
    });
    const businessError = createBusinessError(response, fallbackMessage);

    if (businessError) {
      throw businessError;
    }

    return response;
  }
}

function pickDepotNotificationList(response) {
  const data = response?.data ?? response;

  return Array.isArray(data) ? data : [];
}

export function normalizeDepotNotification(notification) {
  const userBusId = notification?.userBusId;
  const busNumber = notification?.busNumber ?? "";
  const directionName = notification?.directionName ?? "";

  return {
    id: userBusId,
    userBusId,
    routeId: notification?.routeId,
    direction: directionName || notification?.direction || "방면 정보 없음",
    directionType: notification?.direction ?? "",
    routeNumber: busNumber,
    routeName: busNumber ? `${busNumber}번` : "버스 정보 없음",
    enabled: Boolean(notification?.active),
    raw: notification,
  };
}

export async function createDepotNotification({
  payload,
  accessToken = getAccessToken(),
  signal,
} = {}) {
  const response = await requestDepotNotificationJson({
    path: DEPOT_NOTIFICATIONS_ENDPOINT,
    method: "POST",
    body: payload,
    accessToken,
    signal,
    errorMessage: "차고지 출발 알림 등록에 실패했습니다.",
  });

  removeHomeCache(homeCacheKeys.depotNotifications);
  await getMyDepotNotifications({ accessToken, forceRefresh: true, signal }).catch(() => null);

  return response;
}

export async function getMyDepotNotifications({
  accessToken = getAccessToken(),
  forceRefresh = false,
  signal,
} = {}) {
  const sessionId = getAuthSessionId?.();
  if (signal?.aborted) throw createDepotAbortError();
  if (!forceRefresh) {
    const cachedNotifications = readHomeCache(homeCacheKeys.depotNotifications);

    if (cachedNotifications) {
      return cachedNotifications;
    }

    if (
      inFlightDepotRequest &&
      inFlightDepotRequest.sessionId === sessionId &&
      inFlightDepotRequest.accessToken === accessToken
    ) {
      return joinInFlightDepotRequest(inFlightDepotRequest, signal);
    }
  }

  const requestId = ++depotListRequestId;
  const requestController = forceRefresh ? null : new AbortController();
  const fetchSignal = forceRefresh ? signal : requestController.signal;

  const requestPromise = (async () => {
    const response = await requestDepotNotificationJson({
      path: MY_DEPOT_NOTIFICATIONS_ENDPOINT,
      method: "GET",
      accessToken,
      signal: fetchSignal,
      errorMessage: "차고지 출발 알림 목록을 불러오지 못했습니다.",
    });

    if (fetchSignal?.aborted || requestId !== depotListRequestId || sessionId !== getAuthSessionId?.()) {
      throw createDepotAbortError();
    }
    return writeHomeCache(
      homeCacheKeys.depotNotifications,
      pickDepotNotificationList(response).map(normalizeDepotNotification),
    );
  })();

  const entry = {
    sessionId,
    accessToken,
    promise: requestPromise,
    controller: requestController,
    waiters: 0,
  };
  inFlightDepotRequest = entry;
  requestPromise.finally(() => {
    if (inFlightDepotRequest === entry) {
      inFlightDepotRequest = null;
    }
  }).catch(() => null);

  if (forceRefresh) {
    return requestPromise;
  }

  return joinInFlightDepotRequest(entry, signal);
}

export async function updateDepotNotification({
  userBusId,
  payload,
  accessToken = getAccessToken(),
  signal,
} = {}) {
  if (userBusId === undefined || userBusId === null || userBusId === "") {
    throw new Error("사용자 버스 id가 필요합니다.");
  }

  const response = await requestDepotNotificationJson({
    path: buildDepotNotificationEndpoint(userBusId),
    method: "PATCH",
    body: payload,
    accessToken,
    signal,
    errorMessage: "차고지 출발 알림 수정에 실패했습니다.",
  });

  removeHomeCache(homeCacheKeys.depotNotifications);
  await getMyDepotNotifications({ accessToken, forceRefresh: true, signal }).catch(() => null);

  return response;
}

export async function updateDepotNotificationStatus({
  userBusId,
  active,
  accessToken = getAccessToken(),
  signal,
} = {}) {
  if (userBusId === undefined || userBusId === null || userBusId === "") {
    throw new Error("사용자 버스 id가 필요합니다.");
  }
  if (typeof active !== "boolean") {
    throw new Error("활성화 여부(active)를 지정해주세요.");
  }

  const response = await requestDepotNotificationJson({
    path: `${buildDepotNotificationEndpoint(userBusId)}/status`,
    method: "PATCH",
    body: { active },
    accessToken,
    signal,
    errorMessage: "차고지 출발 알림 상태 변경에 실패했습니다.",
  });

  // Invalidate any older in-flight list GET so stale revalidation cannot revert this toggle.
  depotListRequestId += 1;
  inFlightDepotRequest = null;

  const cached = readHomeCache(homeCacheKeys.depotNotifications);
  if (cached) {
    writeHomeCache(homeCacheKeys.depotNotifications, cached.map((alarm) =>
      String(alarm.userBusId) === String(userBusId)
        ? { ...alarm, enabled: active, raw: { ...alarm.raw, active } }
        : alarm,
    ));
  }
  return response;
}

export async function deleteDepotNotification({
  userBusId,
  accessToken = getAccessToken(),
  signal,
} = {}) {
  if (userBusId === undefined || userBusId === null || userBusId === "") {
    throw new Error("사용자 버스 id가 필요합니다.");
  }

  const response = await requestDepotNotificationJson({
    path: buildDepotNotificationEndpoint(userBusId),
    method: "DELETE",
    accessToken,
    signal,
    errorMessage: "차고지 출발 알림 삭제에 실패했습니다.",
  });

  removeHomeCache(homeCacheKeys.depotNotifications);
  await getMyDepotNotifications({ accessToken, forceRefresh: true, signal }).catch(() => null);

  return response;
}

export async function replaceDepotNotification({
  userBusId,
  previousAlarm,
  payload,
  accessToken = getAccessToken(),
  signal,
} = {}) {
  if (userBusId === undefined || userBusId === null || userBusId === "") {
    throw new Error("사용자 버스 id가 필요합니다.");
  }

  const routeId = payload?.routeId;
  const busNumber = String(payload?.busNumber ?? "").trim();
  const direction = payload?.direction;
  const directionName = payload?.directionName;
  const previousRouteId = previousAlarm?.routeId ?? previousAlarm?.raw?.routeId;
  const previousBusNumber = String(
    previousAlarm?.routeNumber ?? previousAlarm?.raw?.busNumber ?? "",
  ).trim();
  const previousDirection = previousAlarm?.directionType ?? previousAlarm?.raw?.direction;
  const previousDirectionName =
    previousAlarm?.raw?.directionName ?? previousAlarm?.direction;

  const isSameBus =
    previousRouteId !== undefined &&
    previousRouteId !== null &&
    String(previousRouteId) === String(routeId) &&
    (!previousBusNumber || previousBusNumber === busNumber);

  if (isSameBus) {
    return updateDepotNotification({
      userBusId,
      payload: { direction, directionName },
      accessToken,
      signal,
    });
  }

  let didMutateOldDirection = false;
  try {
    const patchResponse = await updateDepotNotification({
      userBusId,
      payload: { routeId, busNumber, direction, directionName },
      accessToken,
      signal,
    });
    const refreshed = readHomeCache(homeCacheKeys.depotNotifications);
    const updatedEntry = Array.isArray(refreshed)
      ? refreshed.find((alarm) => String(alarm.userBusId) === String(userBusId))
      : null;

    if (
      updatedEntry &&
      String(updatedEntry.routeId) === String(routeId) &&
      String(updatedEntry.routeNumber) === busNumber
    ) {
      return patchResponse;
    }
    didMutateOldDirection = true;
  } catch (error) {
    const isPatchFieldError = error?.status === 400 || error?.status === 422;
    if (!isPatchFieldError || error?.name === "AbortError" || isAuthError(error)) {
      throw error;
    }
  }

  let createResponse;
  try {
    createResponse = await createDepotNotification({
      payload: { routeId, busNumber, direction, directionName },
      accessToken,
      signal,
    });
  } catch (error) {
    if (didMutateOldDirection && previousDirection && previousDirectionName) {
      await updateDepotNotification({
        userBusId,
        payload: {
          direction: previousDirection,
          directionName: previousDirectionName,
        },
        accessToken,
        signal,
      }).catch(() => null);
    }
    throw error;
  }

  await deleteDepotNotification({
    userBusId,
    accessToken,
    signal,
  });

  return createResponse;
}
