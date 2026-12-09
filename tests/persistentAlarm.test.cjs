const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");
const babel = require("@babel/core");
const ignore = require("ignore");

const ROOT = path.resolve(__dirname, "..");

function loadModule(file, mocks = {}, globals = {}) {
  const filename = path.resolve(ROOT, file);
  const { code } = babel.transformSync(fs.readFileSync(filename, "utf8"), {
    filename,
    configFile: false,
    babelrc: false,
    plugins: [
      filename.endsWith(".ts") || filename.endsWith(".tsx")
        ? "@babel/plugin-transform-typescript"
        : "@babel/plugin-transform-react-jsx",
      "@babel/plugin-transform-modules-commonjs",
    ],
  });
  const exports = {};
  const moduleObj = { exports };
  vm.runInNewContext(
    code,
    {
      exports,
      module: moduleObj,
      AbortController,
      console: { warn() {}, log() {}, error() {} },
      process: { env: {} },
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      require(name) {
        if (name in mocks) return mocks[name];
        throw new Error(`Unexpected dependency in ${file}: ${name}`);
      },
      ...globals,
    },
    { filename },
  );
  return moduleObj.exports;
}

function createHookHarness() {
  let states = [];
  let refs = [];
  let effects = [];
  let stateIndex = 0;
  let refIndex = 0;
  let effectIndex = 0;
  let pendingEffects = [];

  const React = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false) };
    },
    useState(initial) {
      const idx = stateIndex++;
      if (!(idx in states)) {
        states[idx] = typeof initial === "function" ? initial() : initial;
      }
      const setState = (next) => {
        states[idx] = typeof next === "function" ? next(states[idx]) : next;
      };
      return [states[idx], setState];
    },
    useRef(initial) {
      const idx = refIndex++;
      if (!(idx in refs)) {
        refs[idx] = { current: initial };
      }
      return refs[idx];
    },
    useEffect(fn, deps) {
      const idx = effectIndex++;
      const prev = effects[idx];
      const changed =
        !prev ||
        !deps ||
        !prev.deps ||
        deps.length !== prev.deps.length ||
        deps.some((d, i) => !Object.is(d, prev.deps[i]));
      if (changed) {
        pendingEffects.push({ idx, fn, deps });
      }
    },
  };

  function render(Component, props = {}) {
    stateIndex = 0;
    refIndex = 0;
    effectIndex = 0;
    pendingEffects = [];
    const tree = Component(props);
    for (const item of pendingEffects) {
      if (typeof effects[item.idx]?.cleanup === "function") {
        effects[item.idx].cleanup();
      }
      const cleanup = item.fn();
      effects[item.idx] = { deps: item.deps, cleanup };
    }
    return tree;
  }

  function unmount() {
    for (const item of effects) {
      if (typeof item?.cleanup === "function") item.cleanup();
    }
    states = [];
    refs = [];
    effects = [];
  }

  return { React, render, unmount };
}

function findNodes(tree, predicate, results = []) {
  if (!tree || typeof tree !== "object") return results;
  if (typeof tree.type === "function") {
    return findNodes(tree.type({ ...tree.props, children: tree.children }), predicate, results);
  }
  if (predicate(tree)) results.push(tree);
  for (const child of tree.children ?? []) {
    findNodes(child, predicate, results);
  }
  return results;
}

function collectText(tree) {
  if (typeof tree === "string" || typeof tree === "number") return String(tree);
  if (!tree || typeof tree !== "object") return "";
  if (typeof tree.type === "function") {
    return collectText(tree.type({ ...tree.props, children: tree.children }));
  }
  return (tree.children ?? []).map(collectText).join(" ");
}

test("alarmMode hydrates, persists, and syncs alarm mode, sound volume, vibration, heads-up, and default reminder offsets", async () => {
  for (const [os, nativeName] of [
    ["android", "OnetaAlarm"],
    ["ios", "OnetaIosAlarm"],
  ]) {
    const storage = new Map([
      ["oneta.notifications.alarmMode.v1", "persistent"],
      ["oneta.notifications.soundVolume.v1", "0.65"],
      ["oneta.notifications.vibrationEnabled.v1", "false"],
      ["oneta.notifications.headsUpEnabled.v1", "false"],
      ["oneta.notifications.defaultReminderOffsets.v1", JSON.stringify([5, 15])],
    ]);
    const calls = [];
    const nativeMock = {
      setAlarmMode: (mode) => calls.push(["setAlarmMode", mode]),
      setSoundVolume: (vol) => calls.push(["setSoundVolume", vol]),
      setVibrationEnabled: (enabled) => calls.push(["setVibrationEnabled", enabled]),
      setHeadsUpEnabled: (enabled) => calls.push(["setHeadsUpEnabled", enabled]),
      startForegroundAlarm: () => calls.push(["startForegroundAlarm"]),
      playForegroundNotificationSound: () => calls.push(["playForegroundNotificationSound"]),
      showForegroundShadeAlarm: (title, body, data) => calls.push(["showForegroundShadeAlarm", title, body, data]),
      stopForegroundAlarm: () => calls.push(["stopForegroundAlarm"]),
      cancelAlarm: () => calls.push(["cancelAlarm"]),
    };
    const mod = loadModule("src/notifications/alarmMode.js", {
      "@react-native-async-storage/async-storage": {
        getItem: async (k) => storage.get(k) ?? null,
        setItem: async (k, v) => storage.set(k, v),
      },
      "react-native": {
        Platform: { OS: os },
        NativeModules: { [nativeName]: nativeMock },
      },
    });

    assert.equal(mod.isPersistentAlarmSupported(), true);
    const hydrated = await mod.hydrateNotificationSettings();
    assert.equal(hydrated.alarmMode, "persistent");
    assert.equal(hydrated.soundVolume, 0.65);
    assert.equal(hydrated.vibrationEnabled, false);
    assert.equal(hydrated.headsUpEnabled, false);
    assert.equal(JSON.stringify(hydrated.defaultReminderOffsets), JSON.stringify([5, 15]));

    // Empty storage falls back to 0% sound, vibration OFF, heads-up OFF, and [1] (1분 전)
    const freshMod = loadModule("src/notifications/alarmMode.js", {
      "@react-native-async-storage/async-storage": {
        getItem: async () => null,
        setItem: async () => {},
      },
      "react-native": {
        Platform: { OS: os },
        NativeModules: { [nativeName]: { setAlarmMode() {}, setSoundVolume() {}, setVibrationEnabled() {}, setHeadsUpEnabled() {} } },
      },
    });
    const freshDefaults = await freshMod.hydrateNotificationSettings();
    assert.equal(freshDefaults.alarmMode, "default");
    assert.equal(freshDefaults.soundVolume, 0);
    assert.equal(freshDefaults.vibrationEnabled, false);
    assert.equal(freshDefaults.headsUpEnabled, false);
    assert.equal(JSON.stringify(freshDefaults.defaultReminderOffsets), JSON.stringify([1]));

    await mod.setSoundVolume(1.5);
    assert.equal(mod.getSoundVolume(), 1);
    assert.equal(storage.get("oneta.notifications.soundVolume.v1"), "1");

    await mod.setSoundVolume(0);
    assert.equal(mod.getSoundVolume(), 0);
    assert.equal(storage.get("oneta.notifications.soundVolume.v1"), "0");

    await mod.setVibrationEnabled(true);
    assert.equal(mod.getVibrationEnabled(), true);
    assert.equal(storage.get("oneta.notifications.vibrationEnabled.v1"), "true");

    await mod.setHeadsUpEnabled(true);
    assert.equal(storage.get("oneta.notifications.headsUpEnabled.v1"), "true");

    await mod.setDefaultReminderOffsets([30, 1, 5, 5]);
    assert.equal(JSON.stringify(mod.getDefaultReminderOffsets()), JSON.stringify([1, 5, 30]));
    assert.equal(storage.get("oneta.notifications.defaultReminderOffsets.v1"), JSON.stringify([1, 5, 30]));

    mod.startNativeForegroundAlarm();
    mod.playNativeForegroundNotificationSound();
    mod.showNativeForegroundShadeAlarm("제목", "내용", { notificationId: "9" });
    mod.stopNativeForegroundAlarm();
    await mod.setAlarmMode("default");
    assert.equal(storage.get("oneta.notifications.alarmMode.v1"), "default");
    assert.deepEqual(calls, [
      ["setAlarmMode", "persistent"],
      ["setSoundVolume", 0.65],
      ["setVibrationEnabled", false],
      ["setHeadsUpEnabled", false],
      ["setSoundVolume", 1],
      ["setSoundVolume", 0],
      ["setVibrationEnabled", true],
      ["setHeadsUpEnabled", true],
      ["startForegroundAlarm"],
      ["playForegroundNotificationSound"],
      ["showForegroundShadeAlarm", "제목", "내용", { notificationId: "9" }],
      ["stopForegroundAlarm"],
      ["setAlarmMode", "default"],
      ["cancelAlarm"],
    ]);
  }

  const webCalls = [];
  const webMod = loadModule("src/notifications/alarmMode.js", {
    "@react-native-async-storage/async-storage": {
      getItem: async () => "persistent",
      setItem: async () => {},
    },
    "react-native": {
      Platform: { OS: "web" },
      NativeModules: {
        OnetaAlarm: { setAlarmMode: () => webCalls.push("android") },
        OnetaIosAlarm: { setAlarmMode: () => webCalls.push("ios") },
      },
    },
  });
  assert.equal(webMod.isPersistentAlarmSupported(), false);
  assert.equal(await webMod.hydrateAlarmMode(), "default");
  webMod.startNativeForegroundAlarm();
  webMod.playNativeForegroundNotificationSound();
  webMod.showNativeForegroundShadeAlarm("t", "b");
  webMod.cancelNativePersistentAlarm();
  assert.equal(webCalls.length, 0);
});

test("PushNotifications respects sound volume, vibration, heads-up, and persistent mode across Android/iOS/Web", () => {
  function setupPush(os, initialMode, { soundVolume = 0.8, vibrationEnabled = true, headsUpEnabled = true } = {}) {
    const harness = createHookHarness();
    const timers = [];
    const intervals = [];
    let appStateListener = null;
    let fcmHandlers = null;
    const calls = {
      vibrate: [],
      vibrateCancel: 0,
      startNative: 0,
      playSingleNative: 0,
      showShadeNative: [],
      stopNative: 0,
      cancelNative: 0,
      opened: [],
    };
    const { PushNotifications } = loadModule(
      "src/notifications/PushNotifications.js",
      {
        react: harness.React,
        "react-native": {
          AppState: {
            addEventListener: (_, fn) => {
              appStateListener = fn;
              return { remove() { appStateListener = null; } };
            },
          },
          Platform: { OS: os },
          Pressable: "Pressable",
          StyleSheet: { create: (s) => s },
          Text: "Text",
          View: "View",
          Vibration: {
            vibrate: (...args) => calls.vibrate.push(args),
            cancel: () => { calls.vibrateCancel++; },
          },
        },
        "react-native-safe-area-context": {
          useSafeAreaInsets: () => ({ top: 10, bottom: 0, left: 0, right: 0 }),
        },
        "../../assets/images/icon_bell.svg": "BellIcon",
        "./alarmMode": {
          ALARM_MODES: { default: "default", persistent: "persistent" },
          DEFAULT_SOUND_VOLUME: 0.8,
          isPersistentAlarmSupported: () => os === "android" || os === "ios",
          getAlarmMode: () => initialMode,
          getSoundVolume: () => soundVolume,
          getVibrationEnabled: () => vibrationEnabled,
          getHeadsUpEnabled: () => headsUpEnabled,
          hydrateNotificationSettings: () => ({ then() {} }),
          subscribeAlarmMode: () => () => {},
          subscribeSoundVolume: () => () => {},
          subscribeVibrationEnabled: () => () => {},
          subscribeHeadsUpEnabled: () => () => {},
          startNativeForegroundAlarm: () => { calls.startNative++; },
          playNativeForegroundNotificationSound: () => { calls.playSingleNative++; },
          showNativeForegroundShadeAlarm: (t, b, d) => { calls.showShadeNative.push([t, b, d]); },
          stopNativeForegroundAlarm: () => { calls.stopNative++; },
          cancelNativePersistentAlarm: () => { calls.cancelNative++; },
        },
        "./lifecycle": {
          startFcm: (handlers) => {
            fcmHandlers = handlers;
            return () => {};
          },
        },
        "./navigation": {
          clearPendingNotification: () => {},
          openNotification: (msg) => calls.opened.push(msg),
        },
      },
      {
        __DEV__: false,
        setTimeout: (fn, ms) => {
          const id = timers.length + 1;
          timers.push({ id, fn, ms, cleared: false });
          return id;
        },
        clearTimeout: (id) => {
          const entry = timers.find((t) => t.id === id);
          if (entry) entry.cleared = true;
        },
        setInterval: (fn, ms) => {
          const id = intervals.length + 1;
          intervals.push({ id, fn, ms, cleared: false });
          return id;
        },
        clearInterval: (id) => {
          const entry = intervals.find((t) => t.id === id);
          if (entry) entry.cleared = true;
        },
      },
    );

    return {
      render: () => harness.render(PushNotifications),
      unmount: () => harness.unmount(),
      triggerMessage: (msg) => fcmHandlers.onForegroundMessage(msg),
      triggerAppState: (state) => appStateListener?.(state),
      timers,
      intervals,
      calls,
    };
  }

  // Android persistent mode: no auto-dismiss timer, replaces with latest, stops on "알람 끄기"
  const android = setupPush("android", "persistent");
  android.render();
  android.triggerMessage({ notification: { title: "첫 알람", body: "3분 뒤 출발" } });
  let tree = android.render();
  assert.equal(android.timers.length, 0);
  assert.equal(android.calls.startNative, 1);
  assert.equal(JSON.stringify(android.calls.vibrate[0]), JSON.stringify([[0, 700, 500], true]));
  assert.ok(collectText(tree).includes("첫 알람"));

  // Second alarm replaces first without stacking
  android.triggerMessage({ notification: { title: "최신 알람", body: "지금 출발" } });
  tree = android.render();
  const text = collectText(tree);
  assert.equal(text.includes("첫 알람"), false);
  assert.equal(text.includes("최신 알람"), true);

  // Dismiss stops alarm and clears banner
  const dismissBtn = findNodes(tree, (n) => n.props?.accessibilityLabel === "알람 끄기")[0];
  assert.ok(dismissBtn, "expected '알람 끄기' button on Android persistent alarm");
  dismissBtn.props.onPress();
  assert.equal(android.render(), null);
  assert.ok(android.calls.stopNative >= 1);
  assert.ok(android.calls.vibrateCancel >= 1);
  android.unmount();

  // Android persistent mode with sound muted (0%) and vibration OFF: keeps banner without starting audio or vibration
  const androidSilent = setupPush("android", "persistent", { soundVolume: 0, vibrationEnabled: false, headsUpEnabled: true });
  androidSilent.render();
  androidSilent.triggerMessage({ notification: { title: "무음 알람", body: "화면만 표시" } });
  const silentTree = androidSilent.render();
  assert.equal(androidSilent.calls.startNative, 0);
  assert.equal(androidSilent.calls.vibrate.length, 0);
  assert.ok(collectText(silentTree).includes("무음 알람"));
  androidSilent.unmount();

  // Android persistent mode with heads-up OFF: delegates to shade-only notification with payload and clears stale message
  const androidShade = setupPush("android", "persistent", { soundVolume: 0.5, vibrationEnabled: true, headsUpEnabled: false });
  androidShade.render();
  androidShade.triggerMessage({
    messageId: "fcm-shade-1",
    notification: { title: "배너 없음", body: "알림창 유지" },
    data: { notificationId: "42" },
  });
  assert.equal(androidShade.render(), null);
  assert.equal(
    JSON.stringify(androidShade.calls.showShadeNative),
    JSON.stringify([["배너 없음", "알림창 유지", { notificationId: "42", "google.message_id": "fcm-shade-1" }]]),
  );
  // Second render after clearing message must NOT re-dispatch or cancel the shade notification
  const cancelBeforeShadeRerender = androidShade.calls.cancelNative;
  assert.equal(androidShade.render(), null);
  assert.equal(androidShade.calls.showShadeNative.length, 1);
  assert.equal(androidShade.calls.cancelNative, cancelBeforeShadeRerender);
  androidShade.unmount();

  // Android normal mode: single sound + single vibration + 6s banner
  const androidNormal = setupPush("android", "default", { soundVolume: 0.6, vibrationEnabled: true, headsUpEnabled: true });
  androidNormal.render();
  androidNormal.triggerMessage({ notification: { title: "일반 알림", body: "1회 울림" } });
  const normalTree = androidNormal.render();
  assert.equal(androidNormal.calls.playSingleNative, 1);
  assert.equal(androidNormal.calls.startNative, 0);
  assert.equal(JSON.stringify(androidNormal.calls.vibrate[0]), JSON.stringify([[0, 250, 150, 250]]));
  assert.equal(androidNormal.timers.length, 1);
  assert.equal(androidNormal.timers[0].ms, 6000);
  assert.ok(collectText(normalTree).includes("일반 알림"));
  androidNormal.unmount();

  // iOS persistent mode: foreground audio + interval vibration, AppState active while ringing does not cancel audio
  const ios = setupPush("ios", "persistent");
  ios.render();
  const cancelBefore = ios.calls.cancelNative;
  ios.triggerMessage({ notification: { title: "iOS 알람", body: "출발하세요" } });
  const iosTree = ios.render();
  assert.equal(ios.timers.length, 0);
  assert.equal(ios.calls.startNative, 1);
  assert.equal(ios.intervals.length, 1);
  ios.triggerAppState("active");
  assert.equal(ios.calls.cancelNative, cancelBefore);
  const openBtn = findNodes(iosTree, (n) => n.props?.accessibilityLabel === "iOS 알람. 알림 열기")[0];
  assert.ok(openBtn);
  openBtn.props.onPress();
  assert.equal(ios.render(), null);
  assert.equal(ios.intervals[0].cleared, true);
  assert.equal(ios.calls.opened.length, 1);
  ios.unmount();

  // Web ignores persistent mode and keeps 6s auto-dismiss standard banner
  const web = setupPush("web", "persistent");
  web.render();
  web.triggerMessage({ notification: { title: "웹 알림", body: "일반 배너" } });
  const webTree = web.render();
  assert.equal(web.timers.length, 1);
  assert.equal(web.timers[0].ms, 6000);
  assert.equal(web.calls.startNative, 0);
  assert.equal(web.calls.playSingleNative, 0);
  assert.equal(web.calls.vibrate.length, 0);
  assert.equal(findNodes(webTree, (n) => n.props?.accessibilityLabel === "알람 끄기").length, 0);
  web.unmount();
});

test("MyPageScreen places 알림 세부 설정 directly between 비밀번호 변경 and 공지사항 and navigates on press", () => {
  const harness = createHookHarness();
  let openedSettings = 0;
  const { MyPageScreen } = loadModule("src/screens/MyPageScreen.js", {
    react: harness.React,
    "react-native": {
      Alert: { alert() {} },
      Modal: "Modal",
      Pressable: "Pressable",
      ScrollView: "ScrollView",
      StyleSheet: { create: (s) => s },
      Text: "Text",
      View: "View",
    },
    "../../assets/images/icon_bell_none.svg": "BellNone",
    "../../assets/images/icon_mail.svg": "Mail",
    "../../assets/images/icon_message.svg": "Message",
    "../../assets/images/icon_mypage.svg": "Mypage",
    "../../assets/images/icon_note.svg": "Note",
    "../../assets/images/icon_pen.svg": "Pen",
    "../../assets/images/icon_lock.svg": "Lock",
    "../../assets/images/R.svg": "Right",
    "../../package.json": { version: "1.0.0" },
    "../api/auth/logout": { logout: async () => {} },
    "../api/mypage": { getMyPage: () => ({ then() { return { catch() {} }; } }) },
    "../api/homeCache": { homeCacheKeys: { myPage: "myPage" }, readHomeCache: () => null },
    "../api/user": { deleteUser: async () => {} },
    "../components": { AppScreen: "AppScreen", HomeTopSection: "HomeTopSection" },
    "../theme": {
      colors: new Proxy({}, { get: () => "#000000" }),
      typography: new Proxy({}, { get: () => ({ fontFamily: "System", fontSize: 14, lineHeight: 20 }) }),
    },
    "../utils/accessibility": { blurActiveElement: () => {} },
  });
  const tree = harness.render(MyPageScreen, {
    showHeader: false,
    embedded: true,
    onOpenNotificationSettings: () => { openedSettings += 1; },
  });
  const fullText = collectText(tree);
  const pwIdx = fullText.indexOf("비밀번호 변경");
  const settingsIdx = fullText.indexOf("알림 세부 설정");
  const noticeIdx = fullText.indexOf("공지사항");
  assert.ok(pwIdx >= 0 && settingsIdx > pwIdx && noticeIdx > settingsIdx);

  const settingsBtn = findNodes(tree, (n) => n.type === "Pressable" && collectText(n).includes("알림 세부 설정"))[0];
  assert.ok(settingsBtn);
  assert.ok(findNodes(settingsBtn, (n) => n.type === "BellNone").length === 1);
  settingsBtn.props.onPress();
  assert.equal(openedSettings, 1);
  harness.unmount();
});

test("NotificationSettingsScreen renders sound slider, vibration, heads-up, persistent alarm in order and enforces >=1 reminder", () => {
  function setupSettings(os) {
    const harness = createHookHarness();
    const state = { alarmMode: "default", soundVolume: 0, vibration: false, headsUp: false, reminders: [1] };
    const alerts = [];
    const { NotificationSettingsScreen } = loadModule("src/screens/NotificationSettingsScreen.js", {
      react: harness.React,
      "react-native": {
        Alert: { alert: (...args) => alerts.push(args) },
        PanResponder: { create: (handlers) => ({ panHandlers: handlers }) },
        Platform: { OS: os },
        Pressable: "Pressable",
        ScrollView: "ScrollView",
        StyleSheet: { create: (s) => s },
        Text: "Text",
        View: "View",
      },
      "../../assets/images/L.svg": "Back",
      "../components": { AppScreen: "AppScreen", Header: "Header" },
      "../notifications/alarmMode": {
        ALARM_MODES: { default: "default", persistent: "persistent" },
        DEFAULT_SOUND_VOLUME: 0,
        DEFAULT_REMINDER_OPTIONS: [
          { minutes: 1, label: "1분 전" },
          { minutes: 3, label: "3분 전" },
          { minutes: 5, label: "5분 전" },
          { minutes: 10, label: "10분 전" },
          { minutes: 15, label: "15분 전" },
          { minutes: 30, label: "30분 전" },
          { minutes: 60, label: "1시간 전" },
        ],
        getAlarmMode: () => state.alarmMode,
        getSoundVolume: () => state.soundVolume,
        getVibrationEnabled: () => state.vibration,
        getHeadsUpEnabled: () => state.headsUp,
        getDefaultReminderOffsets: () => [...state.reminders],
        hydrateNotificationSettings: () => ({ then() {} }),
        setAlarmMode: (v) => { state.alarmMode = v; },
        setSoundVolume: (v) => { state.soundVolume = v; },
        setVibrationEnabled: (v) => { state.vibration = v; },
        setHeadsUpEnabled: (v) => { state.headsUp = v; },
        setDefaultReminderOffsets: (v) => { state.reminders = v; },
        subscribeAlarmMode: () => () => {},
        subscribeSoundVolume: () => () => {},
        subscribeVibrationEnabled: () => () => {},
        subscribeHeadsUpEnabled: () => () => {},
        subscribeDefaultReminderOffsets: () => () => {},
      },
      "../theme": {
        colors: new Proxy({}, { get: () => "#000000" }),
        typography: new Proxy({}, { get: () => ({ fontFamily: "System", fontSize: 14, lineHeight: 20 }) }),
      },
    });
    return {
      render: () => harness.render(NotificationSettingsScreen, { onBackPress() {} }),
      unmount: () => harness.unmount(),
      state,
      alerts,
    };
  }

  // Android/iOS show 소리(0%/무음) -> 진동(OFF) -> 화면에 띄우기(OFF) -> 계속 울리기(OFF) + 알림 기본 토글 설정(1분 전)
  for (const os of ["android", "ios"]) {
    const s = setupSettings(os);
    let tree = s.render();
    const text = collectText(tree);
    const soundIdx = text.indexOf("소리");
    const vibrationIdx = text.indexOf("진동");
    const headsUpIdx = text.indexOf("화면에 띄우기");
    const persistentIdx = text.indexOf("계속 울리기");
    assert.ok(soundIdx >= 0 && vibrationIdx > soundIdx && headsUpIdx > vibrationIdx && persistentIdx > headsUpIdx);
    assert.ok(text.includes("무음"));
    assert.ok(text.includes("현재 기본값: 1분 전"));
    assert.ok(text.includes("알림 기본 토글 설정"));
    assert.ok(text.includes("1분 전") && text.includes("5분 전") && text.includes("1시간 전"));

    // Adjust 소리 크기 slider to 45% and back to 0% (무음)
    const slider = findNodes(tree, (n) => n.props?.accessibilityLabel === "소리 크기")[0];
    assert.ok(slider);
    slider.props.onValueChange(0.45);
    assert.equal(s.state.soundVolume, 0.45);
    tree = s.render();
    assert.ok(collectText(tree).includes("45%"));

    findNodes(tree, (n) => n.props?.accessibilityLabel === "소리 크기")[0].props.onValueChange(0);
    assert.equal(s.state.soundVolume, 0);
    tree = s.render();
    assert.ok(collectText(tree).includes("무음"));

    // Toggle 진동 ON
    findNodes(tree, (n) => n.props?.accessibilityLabel === "진동 켜기")[0].props.onPress();
    assert.equal(s.state.vibration, true);

    // Toggle 화면에 띄우기 ON
    findNodes(tree, (n) => n.props?.accessibilityLabel === "화면에 띄우기 켜기")[0].props.onPress();
    assert.equal(s.state.headsUp, true);

    // Toggle 계속 울리기 ON
    findNodes(tree, (n) => n.props?.accessibilityLabel === "계속 울리기 켜기")[0].props.onPress();
    assert.equal(s.state.alarmMode, "persistent");

    // Attempting to turn off the last remaining reminder (1분 전) shows alert & keeps [1]
    findNodes(tree, (n) => n.props?.accessibilityLabel === "1분 전 끄기")[0].props.onPress();
    assert.equal(s.alerts.length, 1);
    assert.equal(JSON.stringify(s.state.reminders), JSON.stringify([1]));

    // Toggle 5분 전 ON -> [1, 5]
    findNodes(tree, (n) => n.props?.accessibilityLabel === "5분 전 켜기")[0].props.onPress();
    assert.equal(JSON.stringify(s.state.reminders), JSON.stringify([1, 5]));
    s.unmount();
  }

  // Web hides native-only 알림 방식 controls but keeps 알림 기본 토글 설정
  const web = setupSettings("web");
  const webText = collectText(web.render());
  assert.equal(webText.includes("소리 크기"), false);
  assert.equal(webText.includes("계속 울리기"), false);
  assert.equal(webText.includes("화면에 띄우기"), false);
  assert.equal(webText.includes("알림 기본 토글 설정"), true);
  const webToggle = (label) => findNodes(web.render(), (n) => n.props?.accessibilityLabel === label)[0];
  assert.equal(webToggle("1분 전 끄기").props["aria-checked"], true);
  assert.equal(webToggle("5분 전 켜기").props["aria-checked"], false);
  webToggle("1분 전 끄기").props.onPress();
  const [reminderAlert] = findNodes(web.render(), (n) => n.props?.accessibilityRole === "alert");
  assert.match(collectText(reminderAlert), /하나 이상 선택/);
  assert.deepEqual(web.state.reminders, [1]);
  assert.equal(web.alerts.length, 0);
  webToggle("5분 전 켜기").props.onPress();
  assert.equal(webToggle("5분 전 끄기").props["aria-checked"], true);
  assert.equal(findNodes(web.render(), (n) => n.props?.accessibilityRole === "alert").length, 0);
  web.unmount();
});

test("iOS background FCM handler triggers OnetaIosAlarm only when persistent alarm mode is enabled", async () => {
  let handler;
  const presented = [];
  let storedMode = "persistent";
  const fcm = loadModule("src/service/fcm.ts", {
    expo: { isRunningInExpoGo: () => false },
    "react-native": {
      Platform: { OS: "ios" },
      PermissionsAndroid: {},
      NativeModules: {
        OnetaIosAlarm: {
          presentLocalAlarm: (title, body, data) => presented.push({ title, body, data }),
        },
      },
    },
    "@react-native-firebase/messaging": {
      getMessaging: () => ({}),
      setBackgroundMessageHandler: (_, cb) => { handler = cb; },
    },
    "@react-native-async-storage/async-storage": {
      getItem: async () => storedMode,
      setItem: async () => {},
    },
    "../api/auth/tokens": { getAccessToken: () => "tok", hydrateAuthTokens: async () => {} },
    "../notifications/events": { invalidateNotifications: async () => {} },
  });

  fcm.registerBackgroundFcmHandler();
  await handler({
    messageId: "ios-1",
    notification: { title: "출발 5분 전", body: "집 → 회사" },
    data: { notificationId: "77" },
  });
  assert.equal(presented.length, 1);
  assert.equal(presented[0].title, "출발 5분 전");
  assert.equal(presented[0].data.notificationId, "77");
  assert.equal(presented[0].data["gcm.message_id"], "ios-1");

  // Silent data-only push (no title/body) should NOT trigger persistent alarm on iOS
  storedMode = "persistent";
  await handler({
    messageId: "ios-silent",
    data: { type: "normal" },
  });
  assert.equal(presented.length, 1);

  storedMode = "default";
  await handler({
    messageId: "ios-2",
    notification: { title: "일반 알림", body: "무시" },
    data: {},
  });
  assert.equal(presented.length, 1);
});

test("withOnetaIosAlarm plugin is idempotent on iOS prebuild and never runs on Android prebuild", async () => {
  const os = require("node:os");
  const { compileModsAsync } = require("@expo/config-plugins");
  const withOnetaIosAlarm = require("../plugins/withOnetaIosAlarm.cjs");
  const minimalPbx = `// !$*UTF8*$!
{
  archiveVersion = 1;
  classes = {};
  objectVersion = 54;
  objects = {
/* Begin PBXBuildFile section */
/* End PBXBuildFile section */
/* Begin PBXFileReference section */
/* End PBXFileReference section */
/* Begin PBXGroup section */
    13B07FAE1A68108700A75B9A /* oneta */ = {
      isa = PBXGroup;
      children = (
      );
      name = oneta;
      sourceTree = "<group>";
    };
    83CBB9F61A601CBA00E9B192 = {
      isa = PBXGroup;
      children = (
        13B07FAE1A68108700A75B9A /* oneta */,
      );
      indentWidth = 2;
      sourceTree = "<group>";
      tabWidth = 2;
    };
/* End PBXGroup section */
/* Begin PBXNativeTarget section */
    13B07F861A680F5B00A75B9A /* oneta */ = {
      isa = PBXNativeTarget;
      buildConfigurationList = 13B07F931A680F5B00A75B9A;
      buildPhases = (
        13B07F871A680F5B00A75B9A /* Sources */,
        13B07F8E1A680F5B00A75B9A /* Resources */,
      );
      buildRules = (
      );
      dependencies = (
      );
      name = oneta;
      productName = oneta;
      productType = "com.apple.product-type.application";
    };
/* End PBXNativeTarget section */
/* Begin PBXProject section */
    83CBB9F71A601CBA00E9B192 /* Project object */ = {
      isa = PBXProject;
      mainGroup = 83CBB9F61A601CBA00E9B192;
      targets = (
        13B07F861A680F5B00A75B9A /* oneta */,
      );
    };
/* End PBXProject section */
/* Begin PBXResourcesBuildPhase section */
    13B07F8E1A680F5B00A75B9A /* Resources */ = {
      isa = PBXResourcesBuildPhase;
      buildActionMask = 2147483647;
      files = (
      );
      runOnlyForDeploymentPostprocessing = 0;
    };
/* End PBXResourcesBuildPhase section */
/* Begin PBXSourcesBuildPhase section */
    13B07F871A680F5B00A75B9A /* Sources */ = {
      isa = PBXSourcesBuildPhase;
      buildActionMask = 2147483647;
      files = (
      );
      runOnlyForDeploymentPostprocessing = 0;
    };
/* End PBXSourcesBuildPhase section */
  };
  rootObject = 83CBB9F71A601CBA00E9B192 /* Project object */;
}
`;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oneta-ios-plugin-"));
  try {
    const iosDir = path.join(tmpDir, "ios");
    const projDir = path.join(iosDir, "oneta.xcodeproj");
    const appDir = path.join(iosDir, "oneta");
    fs.mkdirSync(projDir, { recursive: true });
    fs.mkdirSync(appDir, { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "assets", "sounds"), { recursive: true });
    fs.copyFileSync(
      path.join(ROOT, "assets", "sounds", "oneta_alarm.wav"),
      path.join(tmpDir, "assets", "sounds", "oneta_alarm.wav"),
    );
    fs.writeFileSync(path.join(projDir, "project.pbxproj"), minimalPbx, "utf8");

    // Android prebuild must not inject iOS files
    await compileModsAsync(withOnetaIosAlarm({ name: "oneta", slug: "oneta" }), {
      projectRoot: tmpDir,
      platforms: ["android"],
    });
    assert.equal(fs.existsSync(path.join(appDir, "OnetaIosAlarmModule.m")), false);

    // First & second iOS prebuild must inject once (idempotent)
    await compileModsAsync(withOnetaIosAlarm({ name: "oneta", slug: "oneta" }), {
      projectRoot: tmpDir,
      platforms: ["ios"],
    });
    const outPbxFirst = fs.readFileSync(path.join(projDir, "project.pbxproj"), "utf8");
    await compileModsAsync(withOnetaIosAlarm({ name: "oneta", slug: "oneta" }), {
      projectRoot: tmpDir,
      platforms: ["ios"],
    });
    const outPbxSecond = fs.readFileSync(path.join(projDir, "project.pbxproj"), "utf8");

    assert.equal(fs.existsSync(path.join(appDir, "OnetaIosAlarmModule.m")), true);
    assert.equal(fs.existsSync(path.join(appDir, "oneta_alarm.wav")), true);
    assert.equal(outPbxSecond, outPbxFirst);
    assert.equal((outPbxSecond.match(/OnetaIosAlarmModule\.m in Sources \*\/ = \{isa = PBXBuildFile;/g) || []).length, 1);
    assert.equal((outPbxSecond.match(/oneta_alarm\.wav in Resources \*\/ = \{isa = PBXBuildFile;/g) || []).length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Android & iOS release configs, native alarm wiring, and 28s iOS alarm WAV are deployment-ready", () => {
  const { getConfig } = require("@expo/config");
  const { exp } = getConfig(ROOT, { skipSDKVersionRequirement: true });

  // Expo config & iOS Info.plist optimizations
  assert.ok(exp.plugins.includes("./plugins/withOnetaIosAlarm.cjs"));
  assert.equal(exp.ios.infoPlist.ITSAppUsesNonExemptEncryption, false);
  assert.equal(exp.ios.infoPlist.CFBundleDevelopmentRegion, "ko");
  assert.ok(exp.ios.infoPlist.NSUserNotificationsUsageDescription);
  assert.ok(exp.android.permissions.includes("android.permission.POST_NOTIFICATIONS"));
  assert.ok(exp.android.permissions.includes("android.permission.VIBRATE"));
  assert.ok(exp.android.permissions.includes("android.permission.FOREGROUND_SERVICE"));
  assert.ok(exp.android.permissions.includes("android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK"));
  assert.ok(exp.android.permissions.includes("android.permission.WAKE_LOCK"));

  // iOS 28s custom alarm WAV check (< 30s Apple UNNotificationSound limit)
  const wavPath = path.join(ROOT, "assets", "sounds", "oneta_alarm.wav");
  const wav = fs.readFileSync(wavPath);
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  const byteRate = wav.readUInt32LE(28);
  const dataSize = wav.readUInt32LE(40);
  const durationSec = dataSize / byteRate;
  assert.ok(durationSec >= 20 && durationSec <= 29.9, `expected <30s WAV, got ${durationSec}s`);

  // .easignore retains iOS plugin and bundled alarm sound
  const easPolicy = ignore().add(fs.readFileSync(path.join(ROOT, ".easignore"), "utf8"));
  assert.equal(easPolicy.ignores("plugins/withOnetaIosAlarm.cjs"), false);
  assert.equal(easPolicy.ignores("assets/sounds/oneta_alarm.wav"), false);

  // eas.json Android & iOS release profiles
  const eas = JSON.parse(fs.readFileSync(path.join(ROOT, "eas.json"), "utf8"));
  assert.equal(eas.build.preview.android.buildType, "apk");
  assert.equal(eas.build.preview.android.env.ORG_GRADLE_PROJECT_reactNativeArchitectures, "armeabi-v7a,arm64-v8a");
  assert.equal(eas.build.production.android.buildType, "app-bundle");
  assert.equal(eas.build.production.android.env.ORG_GRADLE_PROJECT_reactNativeArchitectures, "armeabi-v7a,arm64-v8a,x86,x86_64");
  assert.equal(eas.build.production.ios.image, "sdk-58");

  // Android native insistent alarm + R8 keep rules
  const kt = fs.readFileSync(path.join(ROOT, "android/app/src/main/java/com/oneta/app/OnetaAlarmPackage.kt"), "utf8");
  const manifest = fs.readFileSync(path.join(ROOT, "android/app/src/main/AndroidManifest.xml"), "utf8");
  const mainApp = fs.readFileSync(path.join(ROOT, "android/app/src/main/java/com/oneta/app/MainApplication.kt"), "utf8");
  const mainActivity = fs.readFileSync(path.join(ROOT, "android/app/src/main/java/com/oneta/app/MainActivity.kt"), "utf8");
  const proguard = fs.readFileSync(path.join(ROOT, "android/app/proguard-rules.pro"), "utf8");
  const iosPlugin = fs.readFileSync(path.join(ROOT, "plugins/withOnetaIosAlarm.cjs"), "utf8");

  assert.ok(kt.includes("Notification.FLAG_INSISTENT"));
  assert.ok(kt.includes("AudioAttributes.USAGE_ALARM"));
  assert.ok(kt.includes("MediaPlayer"));
  assert.ok(kt.includes("OnetaAlarmForegroundService"));
  assert.ok(kt.includes("ServiceCompat.startForeground"));
  assert.ok(kt.includes("FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK"));
  assert.ok(kt.includes("PARTIAL_WAKE_LOCK"));
  assert.ok(kt.includes("startedInForeground"));
  assert.ok(kt.includes("setSoundVolume"));
  assert.ok(kt.includes("setVibrationEnabled"));
  assert.ok(kt.includes("setDeleteIntent"));
  assert.ok(kt.includes("showHeadsUpNotification"));
  assert.ok(kt.includes("showForegroundShadeAlarm"));
  assert.ok(kt.includes("playForegroundNotificationSound"));
  assert.ok(kt.includes("setHeadsUpEnabled"));
  assert.ok(kt.includes("catch (_: SecurityException)"));
  assert.ok(kt.includes("if (rawTitle.isNullOrBlank() && rawBody.isNullOrBlank()) return"));
  assert.ok(manifest.includes(".OnetaAlarmReceiver"));
  assert.ok(manifest.includes(".OnetaAlarmDismissReceiver"));
  assert.ok(manifest.includes(".OnetaAlarmForegroundService"));
  assert.ok(manifest.includes("android:foregroundServiceType=\"mediaPlayback\""));
  assert.ok(manifest.includes("android.permission.FOREGROUND_SERVICE"));
  assert.ok(manifest.includes("android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK"));
  assert.ok(manifest.includes("android.permission.WAKE_LOCK"));
  assert.ok(manifest.includes("android.permission.ACCESS_FINE_LOCATION"));
  assert.equal(manifest.includes("SYSTEM_ALERT_WINDOW"), false);
  assert.equal(manifest.includes("WRITE_EXTERNAL_STORAGE"), false);
  assert.ok(mainApp.includes("OnetaAlarmPackage()"));
  assert.ok(mainActivity.includes("OnetaAlarmNotifier.cancelBackgroundNotification"));
  assert.ok(proguard.includes("-keep class com.oneta.app.OnetaAlarm**"));
  assert.ok(iosPlugin.includes("addBuildSourceFileToGroup"));
  assert.ok(iosPlugin.includes("addResourceFileToGroup"));
  assert.ok(iosPlugin.includes("removeAllDeliveredNotifications"));
  assert.ok(iosPlugin.includes("presentHeadsUpNotification"));
  assert.ok(iosPlugin.includes("setHeadsUpEnabled"));
  assert.ok(iosPlugin.includes("setSoundVolume"));
  assert.ok(iosPlugin.includes("setVibrationEnabled"));
  assert.ok(iosPlugin.includes("playForegroundNotificationSound"));
  assert.ok(iosPlugin.includes("AVAudioPlayerDelegate"));
  assert.ok(iosPlugin.includes("audioPlayerDidFinishPlaying"));
  assert.ok(iosPlugin.includes("AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation"));
});
