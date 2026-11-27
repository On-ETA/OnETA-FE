import { createNavigationContainerRef } from "@react-navigation/native";
import { getAccessToken, getAuthSessionId } from "../api/auth/tokens";
import { routes } from "../navigation/routes";
import { readNotificationDestination, resolveLegacyNotificationId } from "./destination";
import { invalidateNotifications } from "./events";

export const notificationNavigationRef = createNavigationContainerRef();
let pendingOpen = null;
let activeOpen = null;
const authRoutes = new Set([
  routes.welcome, routes.login, routes.oauthCallback, routes.signup,
  routes.termsAgreement, routes.signupComplete, routes.findPassword,
].filter(Boolean));

export function openNotification(message, refresh) {
  activeOpen = null;
  pendingOpen = { message, refresh };
  flushNotificationNavigation();
}

export function clearPendingNotification() {
  pendingOpen = null;
  activeOpen = null;
}

export function flushNotificationNavigation() {
  if (!pendingOpen || !notificationNavigationRef.isReady() || !getAccessToken()) return;
  if (authRoutes.has(notificationNavigationRef.getCurrentRoute()?.name)) return;
  const request = pendingOpen;
  pendingOpen = null;
  activeOpen = request;
  const sessionId = getAuthSessionId();
  const destination = readNotificationDestination(request.message);

  const finish = id => {
    if (activeOpen !== request || !getAccessToken() || getAuthSessionId() !== sessionId) return;
    activeOpen = null;
    const home = destination?.kind === "transit"
      ? { name: routes.home, params: { initialHomeTab: "firstLast" } }
      : { name: routes.home };
    const nextRoutes = id ? [home, {
      name: routes.notificationDetail,
      params: { kind: destination.kind, notificationId: id },
    }] : [home];
    notificationNavigationRef.reset({ index: nextRoutes.length - 1, routes: nextRoutes });
  };

  if (!destination || (destination.kind === "depot" && !destination.id)) {
    finish(null);
    return;
  }
  if (destination.id && destination.kind !== "depot") {
    finish(destination.id);
    return;
  }

  const refresh = request.refresh ?? invalidateNotifications(request.message);
  Promise.resolve(refresh)
    .then(results => request.refresh && !results?.length ? invalidateNotifications(request.message) : results)
    .then(results => finish(destination.id ?? resolveLegacyNotificationId(destination, results)))
    .catch(() => finish(destination.id));
}
