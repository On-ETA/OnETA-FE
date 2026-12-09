const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");
const babel = require("@babel/core");

function load(file, mocks = {}, globals = {}) {
  if (file === "src/service/fcm.ts") {
    mocks = {
      expo: { isRunningInExpoGo: () => false },
      "../api/auth/tokens": { getAccessToken: () => null, hydrateAuthTokens: async () => {} },
      "../api/notifications/arrival": { getArrivalNotifications: async () => [] },
      "../api/homeCache": { homeCacheKeys: { scheduleNotifications: 'schedules' }, removeHomeCache() {}, writeHomeCacheAsync: async () => {} },
      "../notifications/events": { invalidateNotifications: async () => {} },
      ...mocks,
    };
  }
  const filename = path.resolve(__dirname, "..", file);
  const { code } = babel.transformSync(fs.readFileSync(filename, "utf8"), {
    filename, configFile: false, babelrc: false,
    plugins: ["@babel/plugin-transform-typescript", "@babel/plugin-transform-modules-commonjs"],
  });
  const exports = {};
  vm.runInNewContext(code, {
    exports, AbortController, setTimeout, clearTimeout,
    console: { warn() {} }, process: { env: {} },
    require(name) {
      if (!(name in mocks)) throw new Error(`Unexpected dependency: ${name}`);
      return mocks[name];
    },
    ...globals,
  }, { filename });
  return exports;
}

test("Expo Go skips Firebase native initialization and still starts on iOS", async () => {
  const fcm = load("src/service/fcm.ts", {
    expo: { isRunningInExpoGo: () => true },
    "react-native": { Platform: { OS: "ios" } },
    "@react-native-async-storage/async-storage": {},
  });

  assert.equal(fcm.supportsFcm, false);
  assert.equal(await fcm.isHeadlessLaunch(), false);
  assert.equal(await fcm.requestNotificationPermission(), false);
  assert.equal(await fcm.getFcmToken(), null);
  assert.doesNotThrow(() => fcm.registerBackgroundFcmHandler());
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function registrationFixture(send = async () => {}) {
  const auth = load("src/api/auth/tokens.js");
  const registration = load("src/notifications/deviceTokenRegistration.js", {
    "../api/auth/tokens": auth,
    "../api/notifications/fcmApi": { registerFcmToken: send },
  });
  return { auth, registration };
}

test("registration waits for login and coalesces repeated token requests", async () => {
  const response = deferred();
  let calls = 0;
  const { auth, registration: r } = registrationFixture(() => { calls++; return response.promise; });
  r.setSavedDeviceToken("fcm-1");
  assert.equal((await r.registerSavedDeviceToken()).skipped, true);
  auth.setAuthTokens({ accessToken: "account-a" });
  const first = r.registerSavedDeviceToken();
  const second = r.registerSavedDeviceToken();
  assert.equal(calls, 1);
  response.resolve();
  await Promise.all([first, second]);
  assert.equal((await r.registerSavedDeviceToken()).skipped, true);
  auth.setAuthTokens({ accessToken: "renewed-a" }, { isRefresh: true });
  await r.registerSavedDeviceToken();
  assert.equal(calls, 1);
  auth.setAuthTokens({ accessToken: "account-b" });
  await r.registerSavedDeviceToken();
  assert.equal(calls, 2);
});

test("failed registrations and refreshed FCM tokens can be sent again", async () => {
  let calls = 0;
  const { auth, registration: r } = registrationFixture(async () => {
    if (++calls === 1) throw new Error("offline");
  });
  auth.setAuthTokens({ accessToken: "account-a" });
  r.setSavedDeviceToken("fcm-1");
  await assert.rejects(r.registerSavedDeviceToken(), /offline/);
  await r.registerSavedDeviceToken();
  r.setSavedDeviceToken("fcm-2");
  await r.registerSavedDeviceToken();
  assert.equal(calls, 3);
});

test("an old registration cannot mark a new session as registered", async () => {
  const response = deferred();
  const { auth, registration: r } = registrationFixture(() => response.promise);
  auth.setAuthTokens({ accessToken: "account-a" });
  r.setSavedDeviceToken("fcm-1");
  const request = r.registerSavedDeviceToken();
  auth.clearAuthTokens();
  response.resolve();
  assert.equal((await request).skipped, true);
});

function lifecycleFixture({ permission = true, send = async () => {}, initial = null } = {}) {
  const calls = { tokens: 0, permissions: [], sends: [], deleted: 0, invalidations: 0, ends: 0 };
  const { auth, registration } = registrationFixture(async (options) => {
    calls.sends.push(options);
    return send(options);
  });
  let token = "fcm-1";
  const handlers = {};
  const listen = (key) => (callback) => {
    handlers[key] = callback;
    return () => delete handlers[key];
  };
  const appState = {
    currentState: "active",
    addEventListener: (_, fn) => {
      handlers.state = fn;
      return { remove: () => delete handlers.state };
    },
  };
  const fcm = {
    supportsFcm: true,
    requestNotificationPermission: async (prompt) => { calls.permissions.push(prompt); return permission; },
    getFcmToken: async () => { calls.tokens++; return token; },
    deleteFcmToken: async () => { calls.deleted++; token = "fcm-new-session"; },
    getInitialFcmNotification: async () => initial,
    listenForegroundMessage: listen("message"),
    listenNotificationOpen: listen("open"),
    listenTokenRefresh: listen("token"),
  };
  const timers = new Map();
  let timerId = 0;
  const lifecycle = load("src/notifications/lifecycle.js", {
    "react-native": { AppState: appState },
    "../api/auth/tokens": auth,
    "../service/fcm": fcm,
    "./deviceTokenRegistration": registration,
    "./events": { invalidateNotifications: message => { calls.invalidations++; (calls.messages ??= []).push(message); } },
  }, {
    setTimeout: (fn, delay) => { timers.set(++timerId, { fn, delay }); return timerId; },
    clearTimeout: (id) => timers.delete(id),
  });
  const foreground = [], opens = [];
  const start = () => lifecycle.startFcm({
    onForegroundMessage: (message) => foreground.push(message),
    onNotificationOpen: (message) => opens.push(message),
    onSessionEnd: () => calls.ends++,
  });
  async function next() {
    const entry = timers.entries().next().value;
    assert.ok(entry, "expected scheduled work");
    timers.delete(entry[0]);
    return entry[1].fn();
  }
  return { auth, calls, handlers, timers, foreground, opens, start, next, appState,
    setToken: (value) => { token = value; }, fcm };
}

test("startup yields rendering, then login and token refresh register without duplicate POSTs", async () => {
  const f = lifecycleFixture();
  const stop = f.start();
  assert.equal(f.calls.tokens, 0);
  assert.equal([...f.timers.values()][0].delay, 500);
  await f.next();
  assert.equal(f.calls.sends.length, 0);
  f.auth.setAuthTokens({ accessToken: "account-a" });
  await f.next();
  assert.equal(f.calls.sends.length, 1);
  f.handlers.state("active");
  await f.next();
  assert.equal(f.calls.sends.length, 1);
  f.auth.setAuthTokens({ accessToken: "renewed-a" }, { isRefresh: true });
  assert.equal(f.timers.size, 0);
  f.setToken("fcm-2");
  f.handlers.token("fcm-2");
  await f.next();
  assert.equal(f.calls.sends[1].deviceToken, "fcm-2");
  stop();
  assert.equal(f.timers.size, 0);
  assert.equal(Object.keys(f.handlers).length, 0);
});

test("permission denial does not fetch or register a token", async () => {
  const f = lifecycleFixture({ permission: false });
  f.auth.setAuthTokens({ accessToken: "account-a" });
  const stop = f.start();
  await f.next();
  f.handlers.state("active");
  await f.next();
  assert.deepEqual(f.calls.permissions, [true, false]);
  assert.equal(f.calls.tokens, 0);
  assert.equal(f.calls.sends.length, 0);
  stop();
});

test("registration retries use capped backoff and restart on foreground", async () => {
  const f = lifecycleFixture({ send: async () => { throw new Error("offline"); } });
  f.auth.setAuthTokens({ accessToken: "account-a" });
  const stop = f.start();
  for (let attempt = 0; attempt < 4; attempt++) {
    await f.next();
    if (attempt < 3) assert.ok([...f.timers.values()][0].delay >= 1000 * 2 ** attempt);
  }
  assert.equal(f.timers.size, 0);
  assert.equal(f.calls.sends.length, 4);
  f.handlers.state("active");
  await f.next();
  assert.equal(f.calls.sends.length, 5);
  stop();
});

test("foreground and open events deduplicate separately; messages do not show after logout", async () => {
  const message = { messageId: "same-message", notification: { title: "Arrival" } };
  const f = lifecycleFixture({ initial: message });
  f.auth.setAuthTokens({ accessToken: "account-a" });
  const stop = f.start();
  await f.next();
  f.handlers.message(message);
  f.handlers.message(message);
  f.handlers.open(message);
  assert.equal(f.foreground.length, 1);
  assert.equal(f.opens.length, 1);
  f.auth.clearAuthTokens();
  f.handlers.message({ messageId: "signed-out" });
  assert.equal(f.foreground.length, 1);
  assert.equal(f.calls.ends, 1);
  await f.next();
  assert.equal(f.calls.deleted, 1);
  stop();
});

test("received FCM types are passed to the refresh handler even in an inactive tab without showing a banner", () => {
  const f = lifecycleFixture();
  f.auth.setAuthTokens({ accessToken: 'access' });
  const stop = f.start();
  f.appState.currentState = 'background';
  for (const type of ['depot', 'normal', 'firstandlast', undefined]) {
    f.handlers.message({ messageId: String(type), data: { type } });
  }
  assert.equal(f.calls.invalidations, 4);
  assert.deepEqual(f.calls.messages.map(message => message.data.type), ['depot', 'normal', 'firstandlast', undefined]);
  assert.equal(f.foreground.length, 0);
  stop();
});

test("web forwards background receipts from its service worker and unsubscribes on cleanup", async () => {
  let listener;
  const serviceWorker = {
    addEventListener: (_, callback) => { listener = callback; },
    removeEventListener: (_, callback) => { assert.equal(callback, listener); listener = null; },
  };
  const fcm = load('src/service/fcm.web.ts', {}, { navigator: { serviceWorker } });
  const messages = [];
  const stop = fcm.listenForegroundMessage(message => messages.push(message));
  listener({ data: { type: 'ONETA_FCM_RECEIVED', payload: { messageId: 'background' } } });
  assert.equal(messages[0].messageId, 'background');
  stop();
  assert.equal(listener, null);
  await new Promise(setImmediate);
});

test("logout cancels a pending registration and the next account gets a new token", async () => {
  const response = deferred();
  const f = lifecycleFixture({ send: () => response.promise });
  f.auth.setAuthTokens({ accessToken: "account-a" });
  const stop = f.start();
  const syncing = f.next();
  await new Promise(setImmediate);
  assert.equal(f.calls.sends.length, 1);
  f.auth.clearAuthTokens();
  f.auth.setAuthTokens({ accessToken: "account-b" });
  assert.equal(f.calls.sends[0].signal.aborted, true);
  response.resolve();
  await syncing;
  await f.next();
  assert.equal(f.calls.sends[1].accessToken, "account-b");
  assert.equal(f.calls.sends[1].deviceToken, "fcm-new-session");
  stop();
});

test("a reissue response arriving after logout cannot restore auth", async () => {
  const response = deferred();
  const auth = load("src/api/auth/tokens.js");
  auth.setAuthTokens({ accessToken: "a", refreshToken: "refresh-a" });
  const { reissueAuthTokens } = load("src/api/auth/reissue.js", {
    "./authEvents": { notifyAuthRequired() {} },
    "./tokens": auth,
    "../client": { requestJson: () => response.promise },
  });
  const reissuing = reissueAuthTokens();
  auth.clearAuthTokens();
  response.resolve({ data: { accessToken: "renewed-a", refreshToken: "renewed-refresh-a" } });
  await assert.rejects(reissuing, (error) => error.name === "AbortError");
  assert.equal(auth.getAccessToken(), null);
});

test("requests respect an already-aborted signal and preserve AbortError", async () => {
  const { requestJson } = load("src/api/client.js", {
    "./auth/authEvents": { notifyAuthRequired() {} },
  }, {
    fetch: async (_, options) => {
      assert.equal(options.signal.aborted, true);
      const error = new Error("aborted");
      error.name = "AbortError";
      throw error;
    },
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(requestJson({ path: "/test", signal: controller.signal }),
    (error) => error.name === "AbortError");
});

test("requests keep the timeout and cancellation active while reading a response body", async () => {
  for (const cancel of [false, true]) {
    const bodyStarted = deferred();
    const controller = new AbortController();
    const { requestJson } = load("src/api/client.js", {
      "./auth/authEvents": { notifyAuthRequired() {} },
    }, {
      fetch: async (_, { signal }) => ({
        ok: true,
        text: () => new Promise((resolve, reject) => {
          signal.addEventListener("abort", () => {
            reject(Object.assign(new Error("body aborted"), { name: "AbortError" }));
          }, { once: true });
          bodyStarted.resolve();
        }),
      }),
    });
    const request = requestJson({
      path: "/test", signal: controller.signal, timeoutMs: cancel ? 0 : 25,
      timeoutMessage: "body timed out",
    });
    const outcome = assert.rejects(request, cancel ? { name: "AbortError" } : { message: "body timed out" });
    await bodyStarted.promise;
    if (cancel) controller.abort();
    await outcome;
  }
});

test("background handler persists receipt metadata, not notification contents", async () => {
  let handler, stored;
  const fcm = load("src/service/fcm.ts", {
    "react-native": { Platform: { OS: "android" } },
    "@react-native-firebase/messaging": {
      getMessaging: () => ({}),
      setBackgroundMessageHandler: (_, callback) => { handler = callback; },
    },
    "@react-native-async-storage/async-storage": {
      setItem: async (key, value) => { stored = { key, value: JSON.parse(value) }; },
    },
  });
  fcm.registerBackgroundFcmHandler();
  await handler({ messageId: "background-1", notification: { title: "private" } });
  assert.equal(stored.value.messageId, "background-1");
  assert.equal(typeof stored.value.receivedAt, "number");
  assert.equal(JSON.stringify(stored).includes("private"), false);
});

test("background FCM restores auth and passes the type to the shared refresh handler with persistence enabled", async () => {
  let handler, accessToken;
  const requests = [];
  const fcm = load("src/service/fcm.ts", {
    "react-native": { Platform: { OS: "android" } },
    "@react-native-firebase/messaging": {
      getMessaging: () => ({}),
      setBackgroundMessageHandler: (_, callback) => { handler = callback; },
    },
    "@react-native-async-storage/async-storage": { setItem: async () => {} },
    "../api/auth/tokens": { getAccessToken: () => accessToken,
      hydrateAuthTokens: async () => { accessToken = 'saved-access'; } },
    "../notifications/events": { invalidateNotifications: async (message, options) => {
      assert.equal(accessToken, 'saved-access'); requests.push({ message, options });
    } },
  });
  fcm.registerBackgroundFcmHandler();
  for (const type of ['depot', 'normal', 'firstandlast', undefined]) {
    await handler({ data: { type } });
  }
  assert.equal(requests.length, 4);
  assert.deepEqual(requests.map(request => request.message.data.type), ['depot', 'normal', 'firstandlast', undefined]);
  for (const { options } of requests) {
    assert.equal(options.persist, true);
  }
});

test("a background schedule refresh failure does not prevent subsequent FCM refreshes", async () => {
  let handler, calls = 0;
  const fcm = load("src/service/fcm.ts", {
    "react-native": { Platform: { OS: "android" } },
    "@react-native-firebase/messaging": { getMessaging: () => ({}),
      setBackgroundMessageHandler: (_, callback) => { handler = callback; } },
    "@react-native-async-storage/async-storage": { setItem: async () => {} },
    "../api/auth/tokens": { getAccessToken: () => 'access' },
    "../notifications/events": { invalidateNotifications: async () => {
      if (++calls === 1) throw new Error('offline');
      return [];
    } },
  });
  fcm.registerBackgroundFcmHandler();
  await handler({ messageId: 'first' });
  await handler({ messageId: 'second' });
  assert.equal(calls, 2);
});

function notificationNavigationFixture({ refresh = () => Promise.resolve([]) } = {}) {
  let ready = false, accessToken = null, current = "Login";
  let sessionId = 1;
  const navigated = [];
  const ref = { isReady: () => ready, getCurrentRoute: () => ({ name: current }),
    reset: (state) => navigated.push(state) };
  const events = {
    invalidateNotifications: refresh,
    FCM_NOTIFICATION_TYPES: { schedule: 'normal', transit: 'firstandlast', depot: 'depot' },
  };
  const destination = load('src/notifications/destination.js', {
    './events': events,
    '../api/notifications/transit': { TRANSIT_SCHEDULE_TYPES: { first: 'FIRST_TRANSIT', last: 'LAST_TRANSIT' } },
  });
  const nav = load("src/notifications/navigation.js", {
    "@react-navigation/native": { createNavigationContainerRef: () => ref },
    "../api/auth/tokens": { getAccessToken: () => accessToken, getAuthSessionId: () => sessionId },
    "../navigation/routes": { routes: { login: "Login", home: "Home", notificationDetail: "NotificationDetail" } },
    "./destination": destination,
    "./events": events,
  });
  return {
    ...nav, navigated,
    setReady() { ready = true; },
    setSession(token) { accessToken = token; sessionId++; },
    setRoute(route) { current = route; },
    activeRoute() { const state = navigated.at(-1); return state?.routes[state.index]; },
  };
}

test("a cold-start notification with an ID opens its own detail once navigation and auth are ready", () => {
  const f = notificationNavigationFixture();
  f.openNotification({ data: { type: 'normal', notificationId: '42' } });
  f.setReady();
  f.flushNotificationNavigation();
  f.setSession('signed-in');
  f.flushNotificationNavigation();
  assert.equal(f.navigated.length, 0);
  f.setRoute('Home');
  f.flushNotificationNavigation();
  f.flushNotificationNavigation();
  assert.equal(f.navigated.length, 1);
  assert.equal(f.navigated[0].routes[0].name, 'Home');
  assert.equal(f.activeRoute().name, 'NotificationDetail');
  assert.equal(f.activeRoute().params.kind, 'schedule');
  assert.equal(f.activeRoute().params.notificationId, '42');
});

test("transit and legacy depot IDs open their own details", async () => {
  const f = notificationNavigationFixture();
  f.setReady(); f.setSession('signed-in'); f.setRoute('Home');
  f.openNotification({ data: { type: 'firstandlast', notificationId: '17' } });
  assert.equal(f.activeRoute().params.kind, 'transit');
  assert.equal(f.activeRoute().params.notificationId, '17');
  f.openNotification({ data: { user_bus_id: '75' } });
  await new Promise(setImmediate);
  assert.equal(f.activeRoute().params.kind, 'depot');
  assert.equal(f.activeRoute().params.notificationId, '75');
});

test("old schedule notifications select an exact name and arrival time and leave ambiguous routes on the list", async () => {
  const message = { data: { type: 'normal' }, notification: { title: '내 일정 · 출발까지 5분',
    body: '출근\n출발 권장 시간 08:15 · 목표 도착 09:00\n예상 소요 시간: 45분' } };
  const matching = { notificationId: 42, routeName: '출근', arrivalTime: '09:00' };
  const results = [{ status: 'fulfilled', value: [matching, { ...matching, notificationId: 43, arrivalTime: '10:00' }] }];
  const f = notificationNavigationFixture();
  f.setReady(); f.setSession('signed-in'); f.setRoute('Home');
  f.openNotification(message, Promise.resolve(results));
  await new Promise(setImmediate);
  assert.equal(f.activeRoute().params.notificationId, '42');

  results[0].value.push({ ...matching, notificationId: 44 });
  f.openNotification(message, Promise.resolve(results));
  await new Promise(setImmediate);
  assert.equal(f.activeRoute().name, 'Home');
});

test("old first and last route pushes disambiguate the same endpoints by schedule type", async () => {
  const route = { originAddress: '집', destinationAddress: '역' };
  const results = [
    { status: 'fulfilled', scheduleType: 'FIRST_TRANSIT', value: [{ notificationId: 40, route }] },
    { status: 'fulfilled', scheduleType: 'LAST_TRANSIT', value: [{ notificationId: 41, route }] },
  ];
  const f = notificationNavigationFixture();
  f.setReady(); f.setSession('signed-in'); f.setRoute('Home');
  f.openNotification({ data: { type: 'firstandlast' }, notification: {
    title: '막차 · 출발까지 10분', body: '집 → 역\n출발 권장 시간 23:10',
  } }, Promise.resolve(results));
  await new Promise(setImmediate);
  assert.equal(f.activeRoute().params.notificationId, '41');
});

test("a newer notification or auth change prevents stale legacy routing", async () => {
  const message = { data: { type: 'normal' }, notification: { body: '출근' } };
  const results = [{ status: 'fulfilled', value: [{ notificationId: 42, routeName: '출근' }] }];
  const f = notificationNavigationFixture();
  f.setReady(); f.setSession('signed-in'); f.setRoute('Home');
  f.openNotification(message, Promise.resolve(results));
  f.openNotification({ data: { type: 'firstandlast', notificationId: '17' } });
  await new Promise(setImmediate);
  assert.equal(f.navigated.length, 1);
  assert.equal(f.activeRoute().params.notificationId, '17');

  f.openNotification(message, Promise.resolve(results));
  f.setSession('different-user');
  await new Promise(setImmediate);
  assert.equal(f.navigated.length, 1);
});

test("web FCM adapter never imports a native Firebase module", async () => {
  const fcm = load("src/service/fcm.web.ts");
  assert.equal(fcm.supportsFcm, false);
  assert.equal(await fcm.getFcmToken(), null);
  fcm.registerBackgroundFcmHandler();
});

test("a web notification opened with no tab hands off the message once without putting it in the URL", async () => {
  let clickListener;
  let openedPath;
  let clickFinished;
  const entries = new Map();
  const cache = {
    put: async (key, value) => entries.set(key, value),
    match: async key => entries.get(key),
    delete: async key => entries.delete(key),
  };
  const caches = { open: async () => cache };
  const origin = 'https://oneta.example';
  vm.runInNewContext(fs.readFileSync('public/firebase-messaging-sw.js', 'utf8'), {
    self: { location: { origin, href: origin + '/firebase-messaging-sw.js' },
      addEventListener: (_, listener) => { clickListener = listener; } },
    clients: { matchAll: async () => [], openWindow: async path => { openedPath = path; } },
    importScripts() {}, URL, Response, caches, crypto: { randomUUID: () => 'open-token' },
  });
  const payload = { data: { type: 'normal', notificationId: '42' }, notification: { body: 'private schedule' } };
  clickListener({ notification: { data: { FCM_MSG: payload }, close() {} }, stopImmediatePropagation() {},
    waitUntil: promise => { clickFinished = promise; } });
  await clickFinished;
  assert.equal(openedPath, '/?notificationOpen=open-token');
  const window = {
    location: { href: origin + openedPath }, caches,
    history: { replaceState: (_, title, url) => { window.location.href = url.href; } },
  };
  const fcm = load('src/service/fcm.web.ts', {}, { window, URL });
  assert.equal((await fcm.getInitialFcmNotification()).data.notificationId, '42');
  assert.equal(entries.size, 0);
  assert.equal(window.location.href, origin + '/');
  assert.equal(await fcm.getInitialFcmNotification(), null);
});

test("FCM API preserves the backend device-token contract", async () => {
  let request;
  const auth = load("src/api/auth/tokens.js");
  const deviceTokens = load("src/api/notifications/deviceTokens.js", {
    "../auth/tokens": auth,
    "../auth/reissue": { reissueAuthTokens: async () => { throw new Error("unexpected refresh"); } },
    "../client": { requestJson: async (options) => { request = options; return { code: "SUCCESS" }; } },
  });
  const api = load("src/api/notifications/fcmApi.ts", { "./deviceTokens": deviceTokens });
  await api.registerFcmToken({ deviceToken: "fcm-1", accessToken: "account-a" });
  assert.equal(request.method, "POST");
  assert.equal(request.path, "/api/notifications/device-tokens");
  assert.equal(request.accessToken, "account-a");
  assert.equal(JSON.stringify(request.body), '{"deviceToken":"fcm-1"}');
});

test("a stale device registration cannot refresh another account's credentials", async () => {
  const response = deferred();
  const auth = load("src/api/auth/tokens.js");
  auth.setAuthTokens({ accessToken: "account-a" });
  let refreshes = 0;
  const { registerDeviceToken } = load("src/api/notifications/deviceTokens.js", {
    "../auth/tokens": auth,
    "../auth/reissue": { reissueAuthTokens: async () => { refreshes++; } },
    "../client": { requestJson: () => response.promise },
  });
  const registering = registerDeviceToken({ deviceToken: "fcm-1" });
  auth.setAuthTokens({ accessToken: "account-b" });
  response.reject(Object.assign(new Error("unauthorized"), { status: 401 }));
  await assert.rejects(registering, /unauthorized/);
  assert.equal(refreshes, 0);
});

test("Android 13 permission uses POST_NOTIFICATIONS and does not reprompt on resume", async () => {
  let prompts = 0;
  const fcm = load("src/service/fcm.ts", {
    "react-native": {
      Platform: { OS: "android", Version: 33 },
      PermissionsAndroid: {
        PERMISSIONS: { POST_NOTIFICATIONS: "android.permission.POST_NOTIFICATIONS" },
        RESULTS: { GRANTED: "granted" },
        check: async () => false,
        request: async (permission) => { assert.equal(permission, "android.permission.POST_NOTIFICATIONS"); prompts++; return "granted"; },
      },
    },
    "@react-native-firebase/messaging": {},
    "@react-native-async-storage/async-storage": {},
  });
  assert.equal(await fcm.requestNotificationPermission(), true);
  assert.equal(await fcm.requestNotificationPermission(false), false);
  assert.equal(prompts, 1);
});

test("iOS accepts provisional permission and waits for APNs registration before FCM token", async () => {
  const order = [];
  const fcm = load("src/service/fcm.ts", {
    "react-native": { Platform: { OS: "ios" } },
    "@react-native-firebase/messaging": {
      AuthorizationStatus: { NOT_DETERMINED: -1, AUTHORIZED: 1, PROVISIONAL: 2 },
      getMessaging: () => ({}), hasPermission: async () => 2,
      isDeviceRegisteredForRemoteMessages: () => false,
      registerDeviceForRemoteMessages: async () => order.push("apns"),
      getToken: async () => { order.push("fcm"); return "fcm-ios"; },
    },
    "@react-native-async-storage/async-storage": {},
  });
  assert.equal(await fcm.requestNotificationPermission(), true);
  assert.equal(await fcm.getFcmToken(), "fcm-ios");
  assert.deepEqual(order, ["apns", "fcm"]);
});
