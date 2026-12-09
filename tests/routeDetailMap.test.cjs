const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");
const babel = require("@babel/core");

const ROOT = path.resolve(__dirname, "..");

function loadModule(file, mocks = {}, globals = {}) {
  const filename = path.resolve(ROOT, file);
  const { code } = babel.transformSync(fs.readFileSync(filename, "utf8"), {
    filename,
    configFile: false,
    babelrc: false,
    plugins: [
      "@babel/plugin-transform-react-jsx",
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
      require(name) {
        if (name in mocks) return mocks[name];
        return {};
      },
      ...globals,
    },
    { filename },
  );
  return moduleObj.exports;
}

function createRenderer() {
  const states = [];
  const refs = [];
  const effects = [];
  let sIdx = 0;
  let rIdx = 0;
  let eIdx = 0;
  let pendingEffects = [];

  const react = {
    createElement(type, props, ...children) {
      return {
        type,
        props: props ?? {},
        children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false),
      };
    },
    useState(initial) {
      const idx = sIdx++;
      if (!(idx in states)) {
        states[idx] = typeof initial === "function" ? initial() : initial;
      }
      return [
        states[idx],
        (next) => {
          states[idx] = typeof next === "function" ? next(states[idx]) : next;
        },
      ];
    },
    useRef(initial) {
      const idx = rIdx++;
      if (!(idx in refs)) refs[idx] = { current: initial };
      return refs[idx];
    },
    useMemo(fn) {
      return fn();
    },
    useCallback(fn) {
      return fn;
    },
    useEffect(fn, deps) {
      const idx = eIdx++;
      const prev = effects[idx];
      const changed =
        !prev ||
        !deps ||
        !prev.deps ||
        deps.length !== prev.deps.length ||
        deps.some((d, i) => !Object.is(d, prev.deps[i]));
      if (changed) pendingEffects.push({ idx, fn, deps });
    },
  };

  function expand(node) {
    if (!node || typeof node !== "object") return node;
    if (Array.isArray(node)) return node.map(expand);
    if (typeof node.type === "function") {
      return expand(node.type({ ...node.props, children: node.children }));
    }
    return {
      ...node,
      children: (node.children ?? []).map(expand),
    };
  }

  function render(Component, props = {}) {
    sIdx = 0;
    rIdx = 0;
    eIdx = 0;
    pendingEffects = [];
    const tree = expand(Component(props));
    for (const item of pendingEffects) {
      if (typeof effects[item.idx]?.cleanup === "function") effects[item.idx].cleanup();
      const cleanup = item.fn();
      effects[item.idx] = { deps: item.deps, cleanup };
    }
    return tree;
  }

  function unmount() {
    for (const item of effects) {
      if (typeof item?.cleanup === "function") item.cleanup();
    }
  }

  return { react, render, unmount };
}

function findAll(tree, predicate, out = []) {
  if (!tree || typeof tree !== "object") return out;
  if (predicate(tree)) out.push(tree);
  for (const child of tree.children ?? []) findAll(child, predicate, out);
  return out;
}

function textOf(tree) {
  if (typeof tree === "string" || typeof tree === "number") return String(tree);
  if (!tree || typeof tree !== "object") return "";
  return (tree.children ?? []).map(textOf).join(" ");
}

test("NaverMapView renders default pin markers with captions and a blinking glow halo for highlighted stops on Native", () => {
  const view = createRenderer();
  const intervals = [];
  const mapApi = loadModule(
    "src/components/NaverMapView.js",
    {
      react: view.react,
      "react-native": { Platform: { OS: "android" }, StyleSheet: { create: (v) => v }, Text: "Text", View: "View" },
      expo: { isRunningInExpoGo: () => false },
      "@mj-studio/react-native-naver-map": {
        NaverMapView: "NativeNaverMapView",
        NaverMapMarkerOverlay: "NativeMarker",
        NaverMapPolylineOverlay: "NativePolyline",
      },
      "../config/naverMap": { NAVER_MAP_CLIENT_ID: "id", NAVER_MAP_DEFAULT_CENTER: { latitude: 37.5, longitude: 127 } },
      "../theme": { colors: { white: "#fff", main: "#14C871", gray09: "#111", gray07: "#555" }, typography: { body01Sb: {}, caption01M: {} } },
    },
    {
      setInterval: (fn, ms) => {
        const entry = { fn, ms, cleared: false };
        intervals.push(entry);
        return entry;
      },
      clearInterval: (entry) => {
        if (entry) entry.cleared = true;
      },
    },
  );

  const props = {
    center: { latitude: 37.5, longitude: 127 },
    showCenterMarker: false,
    markers: [
      { latitude: 37.362, longitude: 126.935, label: "출발", color: "#14C871" },
      { latitude: 37.359, longitude: 126.934, label: "승차 · 산본역", color: "#00A84D", highlighted: true },
      { latitude: 37.4979, longitude: 127.0276, label: "도착", color: "#34383B" },
    ],
    polylines: [
      { id: "too-short", coords: [{ latitude: 37.362, longitude: 126.935 }], color: "#999" },
      {
        id: "bus-line",
        coords: [
          { latitude: 37.362, longitude: 126.935 },
          { latitude: 37.41, longitude: 126.98 },
          { latitude: 37.4979, longitude: 127.0276 },
        ],
        color: "#00A84D",
        width: 5,
      },
    ],
  };

  let tree = view.render(mapApi.NaverMapView, props);

  const polylines = findAll(tree, (n) => n.type === "NativePolyline");
  assert.equal(polylines.length, 1);
  assert.equal(polylines[0].props.color, "#00A84D");
  assert.equal(polylines[0].props.coords.length, 3);

  // 3 default pin markers + 1 blinking glow halo behind the highlighted pin
  let markers = findAll(tree, (n) => n.type === "NativeMarker");
  assert.equal(markers.length, 4);
  const pinMarkers = markers.filter((m) => m.props.zIndex !== 9);
  const glowMarker = markers.find((m) => m.props.zIndex === 9);
  assert.equal(pinMarkers.length, 3);
  assert.equal(pinMarkers[0].props.caption.text, "출발");
  assert.equal(pinMarkers[0].children.length, 0, "default pin marker should not use custom view children");
  assert.equal(pinMarkers[1].props.caption.text, "승차 · 산본역");
  assert.equal(pinMarkers[1].props.zIndex, 10);
  assert.equal(pinMarkers[2].props.caption.text, "도착");
  assert.ok(glowMarker);
  assert.equal(glowMarker.props.alpha, 0.95);

  // Interval tick blinks the glow alpha down then back up
  assert.equal(intervals.length, 1);
  intervals[0].fn();
  tree = view.render(mapApi.NaverMapView, props);
  assert.equal(findAll(tree, (n) => n.type === "NativeMarker" && n.props.zIndex === 9)[0].props.alpha, 0.15);
  intervals[0].fn();
  tree = view.render(mapApi.NaverMapView, props);
  assert.equal(findAll(tree, (n) => n.type === "NativeMarker" && n.props.zIndex === 9)[0].props.alpha, 0.95);

  view.unmount();
  assert.equal(intervals[0].cleared, true);
});

test("FirstLastRouteDetailScreen renders default stop markers only, blinks active stop by time, supports drag resize without expand/fit buttons", async () => {
  const view = createRenderer();
  const watches = [];
  const storage = new Map();
  let stoppedCount = 0;
  let capturedPanConfig = null;

  const {
    FirstLastRouteDetailScreen,
    buildRouteStopMarkers,
    resolveActiveStopEventId,
  } = loadModule("src/screens/home/first-last/FirstLastRouteDetailScreen.js", {
    react: view.react,
    "react-native": {
      ActivityIndicator: "ActivityIndicator",
      AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
      Modal: "Modal",
      PanResponder: {
        create: (config) => {
          capturedPanConfig = config;
          return { panHandlers: { testPan: true } };
        },
      },
      Platform: { OS: "android" },
      Pressable: "Pressable",
      ScrollView: "ScrollView",
      StyleSheet: { create: (v) => v },
      Text: "Text",
      View: "View",
    },
    "@react-native-async-storage/async-storage": {
      getItem: async (k) => storage.get(k) ?? null,
      setItem: async (k, v) => storage.set(k, v),
    },
    "react-native-svg": { default: "Svg", Circle: "Circle", Path: "Path" },
    "../../../components/DelayedLoading": { DelayedLoading: ({ children }) => children },
    "../../../components/LocationToggleButton": { LocationToggleButton: "LocationToggleButton" },
    "../../../components/MapLoadingOverlay": { MapLoadingOverlay: "MapLoadingOverlay" },
    "../../../components/NaverMapView": { NaverMapView: "NaverMapView" },
    "../../../components/reverseGeocode": {
      watchCurrentCoordinate: (onCoord, onErr, opts) => {
        const entry = { onCoord, onErr, opts };
        watches.push(entry);
        return () => { stoppedCount += 1; };
      },
    },
    "../../../config/naverMap": { NAVER_MAP_DEFAULT_CENTER: { latitude: 37.5563, longitude: 126.922 } },
    "../../../utils/locationError": { getLocationErrorMessage: () => "위치 오류" },
    "../../../utils/routeSegments": loadModule("src/utils/routeSegments.js"),
    "../../../utils/transitColors": loadModule("src/utils/transitColors.js"),
    "../../../utils/formatDuration": { formatDurationMinutes: (m) => `${m}분` },
    "../../../utils/firstLastRouteSummary": loadModule("src/utils/firstLastRouteSummary.js", {
      "./routeSegments": loadModule("src/utils/routeSegments.js"),
    }),
    "../../../theme": {
      colors: {
        main: "#14C871", sub: "#E8FBF1", bus: "#14C871", white: "#FFFFFF",
        gray01: "#FAFAFA", gray02: "#F4F6F8", gray03: "#E5EAEE", gray04: "#D4DCE2",
        gray05: "#B9C5CE", gray06: "#8B95A1", gray07: "#5D6670", gray08: "#34383B", gray09: "#191F28",
      },
      layout: { headerHeight: 56, screenMargin: 20, headerTitleGap: 12 },
    },
  });

  // 1) Kakao-style schedule fixture where stations[].x/y are null and coordinates come from startX/startY/endX/endY
  const kakaoFixture = JSON.parse(
    fs.readFileSync(path.resolve(ROOT, "tests/fixtures/schedule-route-detail.json"), "utf8"),
  ).data;

  const routeSummary = {
    routeName: kakaoFixture.routeName,
    arrivalTime: "13:25",
    route: kakaoFixture.route,
  };

  view.render(FirstLastRouteDetailScreen, { routeSummary, onBackPress() {} });
  await new Promise(setImmediate);
  let tree = view.render(FirstLastRouteDetailScreen, { routeSummary, onBackPress() {} });

  const mapNode = findAll(tree, (n) => n.type === "NaverMapView")[0];
  assert.ok(mapNode, "expected NaverMapView in route detail");
  assert.equal(mapNode.props.polylines, undefined, "route detail map must show markers only without polylines");
  const markerLabels = mapNode.props.markers.map((m) => m.label);
  assert.equal(
    JSON.stringify(markerLabels),
    JSON.stringify(["출발", "승차 · 홍대정문", "하차 · 성서초등학교", "도착"]),
  );
  assert.equal(
    mapNode.props.markers.filter((m) => m.highlighted).length,
    1,
    "exactly 1 boarding or alighting stop should glow",
  );
  assert.equal(mapNode.props.logoAlign, "BottomLeft");
  assert.equal(JSON.stringify(mapNode.props.logoMargin), JSON.stringify({ left: 12, bottom: 12 }));

  // 2) Time-based active stop selection across boarding, riding, transfer, final walk, and post-arrival
  const stopEvents = [
    { id: "boarding-1", kind: "boarding", stopName: "홍대정문", coordinate: { latitude: 37.5531, longitude: 126.9246 }, color: "#14C871", offsetMinutes: 6 },
    { id: "alighting-1", kind: "alighting", stopName: "성서초등학교", coordinate: { latitude: 37.5587, longitude: 126.9128 }, color: "#14C871", offsetMinutes: 18 },
    { id: "boarding-3", kind: "boarding", stopName: "망원역", coordinate: { latitude: 37.556, longitude: 126.91 }, color: "#CD7C2F", offsetMinutes: 22 },
    { id: "alighting-3", kind: "alighting", stopName: "합정역", coordinate: { latitude: 37.5495, longitude: 126.9138 }, color: "#CD7C2F", offsetMinutes: 30 },
  ];
  const departureMs = Date.UTC(2026, 10, 27, 4, 0, 0); // 13:00 KST
  const totalMinutes = 35;

  // Before departure (12:55) -> first boarding stop glows
  assert.equal(
    resolveActiveStopEventId({ stopEvents, estimatedDepartureTimestamp: departureMs, totalMinutes, now: departureMs - 5 * 60000 }),
    "boarding-1",
  );
  // Walking to first bus (13:03) -> first boarding stop glows
  assert.equal(
    resolveActiveStopEventId({ stopEvents, estimatedDepartureTimestamp: departureMs, totalMinutes, now: departureMs + 3 * 60000 }),
    "boarding-1",
  );
  // Riding first bus (13:10) -> first alighting stop glows
  assert.equal(
    resolveActiveStopEventId({ stopEvents, estimatedDepartureTimestamp: departureMs, totalMinutes, now: departureMs + 10 * 60000 }),
    "alighting-1",
  );
  // Transfer walk (13:20) -> second boarding stop glows
  assert.equal(
    resolveActiveStopEventId({ stopEvents, estimatedDepartureTimestamp: departureMs, totalMinutes, now: departureMs + 20 * 60000 }),
    "boarding-3",
  );
  // Riding second transit (13:26) -> second alighting stop glows
  assert.equal(
    resolveActiveStopEventId({ stopEvents, estimatedDepartureTimestamp: departureMs, totalMinutes, now: departureMs + 26 * 60000 }),
    "alighting-3",
  );
  // Final walk after last alighting (13:32) -> no transit stop left to board/alight
  assert.equal(
    resolveActiveStopEventId({ stopEvents, estimatedDepartureTimestamp: departureMs, totalMinutes, now: departureMs + 32 * 60000 }),
    null,
  );
  // After arrival (14:00) -> next trip defaults to first boarding stop
  assert.equal(
    resolveActiveStopEventId({ stopEvents, estimatedDepartureTimestamp: departureMs, totalMinutes, now: departureMs + 60 * 60000 }),
    "boarding-1",
  );

  // Verify buildRouteStopMarkers highlights only the active stop
  const ridingMarkers = buildRouteStopMarkers({
    originCoordinate: { latitude: 37.5508, longitude: 126.9255 },
    destinationCoordinate: { latitude: 37.5594, longitude: 126.9142 },
    stopEvents,
    schedule: { estimatedDepartureTimestamp: departureMs, totalMinutes },
    now: departureMs + 10 * 60000,
  });
  const highlighted = ridingMarkers.filter((m) => m.highlighted);
  assert.equal(highlighted.length, 1);
  assert.equal(highlighted[0].label, "하차 · 성서초등학교");

  // 3) Live location toggle -> consent modal -> accept -> watch starts & follows user
  const locBtn = findAll(tree, (n) => n.type === "LocationToggleButton")[0];
  assert.equal(locBtn.props.enabled, false);
  await locBtn.props.onPress();
  tree = view.render(FirstLastRouteDetailScreen, { routeSummary, onBackPress() {} });
  const consentBtn = findAll(tree, (n) => n.type === "Pressable" && textOf(n).includes("동의하고 사용"))[0];
  assert.ok(consentBtn);
  consentBtn.props.onPress();
  tree = view.render(FirstLastRouteDetailScreen, { routeSummary, onBackPress() {} });

  assert.equal(watches.length, 1);
  watches[0].onCoord({ latitude: 37.4, longitude: 126.97 });
  tree = view.render(FirstLastRouteDetailScreen, { routeSummary, onBackPress() {} });
  const mapFollowing = findAll(tree, (n) => n.type === "NaverMapView")[0];
  assert.equal(mapFollowing.props.currentLocation.latitude, 37.4);
  assert.equal(mapFollowing.props.center.latitude, 37.4);

  // Panning map pauses follow while keeping blue location dot
  mapFollowing.props.onMapPan();
  tree = view.render(FirstLastRouteDetailScreen, { routeSummary, onBackPress() {} });
  assert.equal(findAll(tree, (n) => n.type === "LocationToggleButton")[0].props.following, false);
  assert.equal(findAll(tree, (n) => n.type === "LocationToggleButton")[0].props.enabled, true);

  // No expand/collapse or fit-full-route buttons; drag resize handle adjusts map height
  assert.equal(findAll(tree, (n) => n.props?.accessibilityLabel === "지도 크게 보기").length, 0);
  assert.equal(findAll(tree, (n) => n.props?.accessibilityLabel === "전체 경로 보기").length, 0);
  const resizeHandle = findAll(tree, (n) => n.props?.accessibilityLabel === "지도 크기 조절")[0];
  assert.ok(resizeHandle, "expected draggable map resize handle");
  assert.ok(capturedPanConfig, "expected PanResponder config");

  const detailBody = findAll(tree, (n) => typeof n.props?.onLayout === "function")[0];
  detailBody.props.onLayout({ nativeEvent: { layout: { height: 700 } } });
  tree = view.render(FirstLastRouteDetailScreen, { routeSummary, onBackPress() {} });

  capturedPanConfig.onPanResponderGrant();
  capturedPanConfig.onPanResponderMove({}, { dy: 120 });
  tree = view.render(FirstLastRouteDetailScreen, { routeSummary, onBackPress() {} });
  const resizedMapSection = findAll(tree, (n) => Array.isArray(n.props?.style) && n.props.style.some((s) => s && typeof s.height === "number"))[0];
  assert.equal(resizedMapSection.props.style.find((s) => typeof s?.height === "number").height, 370);

  // Tapping location toggle again turns live location off
  await findAll(tree, (n) => n.type === "LocationToggleButton")[0].props.onPress();
  tree = view.render(FirstLastRouteDetailScreen, { routeSummary, onBackPress() {} });
  assert.equal(findAll(tree, (n) => n.type === "LocationToggleButton")[0].props.enabled, false);
  assert.ok(stoppedCount >= 1);

  view.unmount();
});
