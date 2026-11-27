import { TRANSIT_SCHEDULE_TYPES } from "../api/notifications/transit";
import { FCM_NOTIFICATION_TYPES } from "./events";

function notificationId(value) {
  const id = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
  return /^[1-9]\d*$/.test(id) ? id : null;
}

const normalizeLabel = value => typeof value === "string"
  ? value.normalize("NFC").trim().replace(/\s+/g, " ")
  : "";

export function readNotificationDestination(message) {
  const data = message?.data ?? {};
  const id = notificationId(data.notificationId ?? data.notification_id);
  const depotId = notificationId(data.user_bus_id);
  if (data.type === FCM_NOTIFICATION_TYPES.depot || (!data.type && depotId)) {
    return { kind: "depot", id: depotId };
  }

  const title = normalizeLabel(message?.notification?.title ?? data.title);
  const body = message?.notification?.body ?? data.body;
  const firstLine = normalizeLabel(typeof body === "string" ? body.split(/\r?\n/, 1)[0] : "");
  if (data.type === FCM_NOTIFICATION_TYPES.schedule) {
    return {
      kind: "schedule", id, routeName: firstLine,
      arrivalTime: typeof body === "string" ? body.match(/목표 도착\s+(\d{2}:\d{2})/)?.[1] : undefined,
    };
  }
  if (data.type === FCM_NOTIFICATION_TYPES.transit) {
    const scheduleType = data.scheduleType === TRANSIT_SCHEDULE_TYPES.first || /^첫차\s*·/.test(title)
      ? TRANSIT_SCHEDULE_TYPES.first
      : data.scheduleType === TRANSIT_SCHEDULE_TYPES.last || /^막차\s*·/.test(title)
        ? TRANSIT_SCHEDULE_TYPES.last : undefined;
    return { kind: "transit", id, scheduleType, routeLabel: firstLine };
  }
  return null;
}

// Older pushes include a formatted route but no ID. Open it only when the current list has one match.
export function resolveLegacyNotificationId(destination, results) {
  const notifications = (results ?? [])
    .filter(result => result.status === "fulfilled"
      && (destination.kind === "schedule" ? !result.scheduleType : result.scheduleType === destination.scheduleType))
    .flatMap(result => result.value ?? []);

  const matches = notifications.filter(notification => {
    if (destination.kind === "schedule") {
      return destination.routeName && destination.routeName === normalizeLabel(notification.routeName)
        && (!destination.arrivalTime || destination.arrivalTime === notification.arrivalTime);
    }

    const details = notification.route;
    const route = details?.route ?? details;
    const origin = normalizeLabel(route?.originAddress) || normalizeLabel(details?.originAddress);
    const end = normalizeLabel(route?.destinationAddress) || normalizeLabel(details?.destinationAddress);
    return origin && end && destination.routeLabel === `${origin} → ${end}`;
  });

  return matches.length === 1 ? notificationId(matches[0].notificationId) : null;
}
