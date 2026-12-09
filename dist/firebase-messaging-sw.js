self.addEventListener("notificationclick", (event) => {
  const data = event.notification.data;
  const payload = data?.FCM_MSG ?? data;
  if (!payload) return;

  event.stopImmediatePropagation();
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await clients.matchAll({ type: "window", includeUncontrolled: true });
    const existingClient = windows.find(client => new URL(client.url).origin === self.location.origin);
    if (existingClient) {
      existingClient.postMessage({ type: "ONETA_FCM_NOTIFICATION_CLICK", payload });
      await existingClient.focus();
      return;
    }

    try {
      const openId = crypto.randomUUID();
      const cache = await caches.open("oneta-notification-open");
      const cacheUrl = new URL("/oneta-notification-open", self.location.origin).href;
      await cache.put(cacheUrl, new Response(JSON.stringify({ openId, payload, openedAt: Date.now() })));
      await clients.openWindow(`/?notificationOpen=${openId}`);
    } catch {
      await clients.openWindow("/");
    }
  })());
});

importScripts("https://www.gstatic.com/firebasejs/12.19.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/12.19.0/firebase-messaging-compat.js");

const params = new URL(self.location.href).searchParams;
const firebaseConfig = {
  apiKey: params.get("apiKey"),
  authDomain: params.get("authDomain"),
  projectId: params.get("projectId"),
  storageBucket: params.get("storageBucket"),
  messagingSenderId: params.get("messagingSenderId"),
  appId: params.get("appId"),
  measurementId: params.get("measurementId"),
};

if (firebaseConfig.apiKey && firebaseConfig.projectId && firebaseConfig.messagingSenderId && firebaseConfig.appId) {
  firebase.initializeApp(firebaseConfig);

  const messaging = firebase.messaging();

  messaging.onBackgroundMessage(async (payload) => {
    const windows = await clients.matchAll({ type: "window", includeUncontrolled: true });
    windows.forEach((client) => client.postMessage({ type: "ONETA_FCM_RECEIVED", payload }));
    // Firebase already displays messages containing a notification payload.
    if (payload.notification) return;
    const title = payload.data?.title || "ON-ETA";
    const body = payload.data?.body;

    await self.registration.showNotification(title, {
      body,
      data: payload,
      icon: "/images/pabicon.png",
      badge: "/images/pabicon.png",
    });
  });
}
