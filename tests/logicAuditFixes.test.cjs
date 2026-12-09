const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const babel = require('@babel/core');

function loadModule(relPath, mocks = {}, globals = {}) {
  const fullPath = path.join(__dirname, '..', relPath);
  const exports = {};
  const { code } = babel.transformSync(fs.readFileSync(fullPath, 'utf8'), {
    configFile: false,
    babelrc: false,
    plugins: [
      '@babel/plugin-transform-react-jsx',
      '@babel/plugin-transform-modules-commonjs',
    ],
  });
  vm.runInNewContext(code, {
    exports,
    AbortController,
    URLSearchParams,
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    clearTimeout() {},
    console,
    ...globals,
    require(name) {
      if (name in mocks) return mocks[name];
      if (name.endsWith('/theme')) {
        return {
          colors: new Proxy({}, { get: () => '#000' }),
          typography: new Proxy({}, { get: () => ({}) }),
          layout: { mobileFrameWidth: 390, screenMargin: 16 },
        };
      }
      if (name.endsWith('/accessibility')) return { blurActiveElement() {} };
      return {};
    },
  });
  return exports;
}

function createHooks() {
  const slots = [];
  const effects = [];
  let cursor = 0;
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    memo: (component) => component,
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useRef: (initial) => (slots[cursor++] ??= { current: initial }),
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) {
        slots[index] = typeof initial === 'function' ? initial() : initial;
      }
      return [
        slots[index],
        (value) => {
          slots[index] = typeof value === 'function' ? value(slots[index]) : value;
        },
      ];
    },
    useEffect(fn, deps) {
      const index = cursor++;
      const prior = slots[index];
      if (!prior || !deps || deps.some((value, i) => !Object.is(value, prior.deps?.[i]))) {
        slots[index] = { deps, cleanup: prior?.cleanup };
        effects.push(() => {
          slots[index].cleanup?.();
          slots[index].cleanup = fn();
        });
      }
    },
  };
  return {
    react,
    render(Component, props = {}) {
      cursor = 0;
      return Component(props);
    },
    flush() {
      effects.splice(0).forEach((fn) => fn());
    },
    unmount() {
      slots.forEach((slot) => slot?.cleanup?.());
    },
  };
}

function findNode(tree, predicate) {
  if (!tree || typeof tree !== 'object') return undefined;
  if (!Array.isArray(tree) && predicate(tree)) return tree;
  for (const child of Array.isArray(tree) ? tree : tree.children ?? []) {
    const found = findNode(child, predicate);
    if (found) return found;
  }
}

function findAllNodes(tree, predicate, out = []) {
  if (!tree || typeof tree !== 'object') return out;
  if (!Array.isArray(tree) && predicate(tree)) out.push(tree);
  for (const child of Array.isArray(tree) ? tree : tree.children ?? []) {
    findAllNodes(child, predicate, out);
  }
  return out;
}

function textContent(tree) {
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree);
  if (!tree || typeof tree !== 'object') return '';
  return (Array.isArray(tree) ? tree : tree.children ?? []).map(textContent).join('');
}

test('requestMyPageApiJson retries once after 401 token reissue and surfaces retry errors', async () => {
  const requests = [];
  let reissueCalls = 0;
  const mod = loadModule('src/api/mypage/request.js', {
    '../auth/reissue': {
      reissueAuthTokens: async () => {
        reissueCalls++;
        return { accessToken: 'fresh-token' };
      },
    },
    '../client': {
      requestJson: async (options) => {
        requests.push(options);
        if (options.accessToken === 'expired-token') {
          throw Object.assign(new Error('인증이 필요합니다.'), { status: 401, code: 'C007' });
        }
        return { code: 'SUCCESS', data: { ok: true } };
      },
    },
  });

  const res = await mod.requestMyPageApiJson({
    path: '/api/mypage/notices',
    method: 'GET',
    accessToken: 'expired-token',
  });
  assert.equal(reissueCalls, 1);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].accessToken, 'fresh-token');
  assert.deepEqual(res, { code: 'SUCCESS', data: { ok: true } });

  // Business error on HTTP 200 throws instead of succeeding silently
  const modBiz = loadModule('src/api/mypage/request.js', {
    '../auth/reissue': { reissueAuthTokens: async () => { throw new Error('should not reissue'); } },
    '../client': {
      requestJson: async () => ({ code: 'C002', message: '잘못된 입력값입니다.' }),
    },
  });
  await assert.rejects(
    modBiz.requestMyPageApiJson({ path: '/api/mypage/inquiry', method: 'POST', accessToken: 'ok' }),
    /잘못된 입력값입니다/,
  );

  // Retry 400 error is surfaced instead of swallowed by stale 401
  const modRetryErr = loadModule('src/api/mypage/request.js', {
    '../auth/reissue': { reissueAuthTokens: async () => ({ accessToken: 'fresh' }) },
    '../client': {
      requestJson: async (options) => {
        if (options.accessToken === 'old') {
          throw Object.assign(new Error('expired'), { status: 401, code: 'C007' });
        }
        throw Object.assign(new Error('현재 비밀번호가 일치하지 않습니다.'), { status: 400, code: 'C002' });
      },
    },
  });
  await assert.rejects(
    modRetryErr.requestMyPageApiJson({ path: '/api/mypage/password', method: 'PATCH', accessToken: 'old' }),
    /현재 비밀번호가 일치하지 않습니다/,
  );
});

test('FirstLastRouteScreen syncs reminder toggles with routeSummary, persists changes, and rolls back on failure', async () => {
  const h = createHooks();
  const alerts = [];
  let setupCalls = 0;
  const savedOffsets = [];
  let shouldFail = false;

  const native = {
    View: 'View',
    Text: 'Text',
    Modal: 'Modal',
    Pressable: 'Pressable',
    ScrollView: 'ScrollView',
    AppState: { addEventListener: () => ({ remove() {} }) },
    Alert: { alert: (title, msg) => alerts.push({ title, msg }) },
    StyleSheet: { create: (v) => v },
  };
  const { FirstLastRouteScreen } = loadModule('src/screens/home/first-last/FirstLastRouteScreen.js', {
    react: h.react,
    'react-native': native,
    '../../../components/RouteTimeline': { RouteTimeline: 'RouteTimeline' },
    '../../../utils/formatDuration': { formatDurationMinutes: (m) => `${m}분` },
    '../../../utils/firstLastRouteSummary': { getCorrectedRemainingMinutes: () => 20 },
    '../../../../assets/images/R_w.svg': 'ArrowRightIcon',
    '../../../../public/images/change.svg': 'ChangeIcon',
    '../../../../public/images/close.svg': 'CloseIcon',
    '../../../../public/images/load.svg': 'LoadIcon',
    '../../../../public/images/setting.svg': 'SettingIcon',
    '../../../../assets/images/trash_g.svg': 'TrashIcon',
  });

  // 1) Unconfigured route: gear button triggers onRouteSetupPress instead of opening modal
  let tree = h.render(FirstLastRouteScreen, {
    hasConfiguredRoute: false,
    routeSummary: null,
    onRouteSetupPress: () => { setupCalls++; },
  });
  const gearBtn = findNode(tree, (n) => n.props.accessibilityLabel === '출발 전 알림 설정');
  gearBtn.props.onPress();
  assert.equal(setupCalls, 1);
  assert.equal(findNode(h.render(FirstLastRouteScreen, { hasConfiguredRoute: false }), (n) => n.type === 'Modal').props.visible, false);

  // 2) Configured route with [10]: switches reflect [10] only out of [1, 3, 5, 10, 15, 30, 60]
  const props = {
    hasConfiguredRoute: true,
    routeSummary: {
      notificationId: 11,
      scheduleType: 'FIRST_TRANSIT',
      departureLabel: '강남역',
      destinationLabel: '서울역',
      departureTime: '05:30',
      arrivalTime: '06:10',
      reminderOffsetMinutes: [10],
      legs: [],
    },
    onReminderOffsetsChange: async (offsets) => {
      savedOffsets.push(offsets);
      if (shouldFail) throw new Error('저장 오류');
    },
  };
  tree = h.render(FirstLastRouteScreen, props);
  h.flush();
  tree = h.render(FirstLastRouteScreen, props);
  findNode(tree, (n) => n.props.accessibilityLabel === '출발 전 알림 설정').props.onPress();
  tree = h.render(FirstLastRouteScreen, props);
  const switches = findAllNodes(tree, (n) => n.props.accessibilityRole === 'switch');
  assert.deepEqual(
    switches.map((s) => s.props.accessibilityState.checked),
    [false, false, false, true, false, false, false],
  );

  // 3) Turning off the only enabled reminder (10m, index 3) is blocked with alert
  await switches[3].props.onPress();
  assert.equal(savedOffsets.length, 0);
  assert.equal(alerts.length, 1);

  // 4) Turning on 30m (index 5) persists [10, 30]
  await switches[5].props.onPress();
  assert.equal(JSON.stringify(savedOffsets), '[[10,30]]');

  // 5) Turning on 5m (index 2) when server fails rolls back to [10, 30] and alerts
  shouldFail = true;
  tree = h.render(FirstLastRouteScreen, props);
  const switchesAfter = findAllNodes(tree, (n) => n.props.accessibilityRole === 'switch');
  await switchesAfter[2].props.onPress();
  tree = h.render(FirstLastRouteScreen, props);
  assert.deepEqual(
    findAllNodes(tree, (n) => n.props.accessibilityRole === 'switch').map((s) => s.props.accessibilityState.checked),
    [false, false, false, true, false, true, false],
  );
  assert.equal(alerts.length, 2);
});

test('CustomAlarmScreen restores alarms when deletion fails instead of silently dropping them', async () => {
  const h = createHooks();
  const alerts = [];
  const native = {
    View: 'View',
    Text: 'Text',
    Modal: 'Modal',
    Pressable: 'Pressable',
    ScrollView: 'ScrollView',
    Alert: { alert: (t, m) => alerts.push({ t, m }) },
    Platform: { OS: 'web', select: (o) => o.web ?? o.default },
    StyleSheet: { create: (v) => v, absoluteFillObject: {} },
  };
  const { CustomAlarmScreen } = loadModule('src/screens/home/custom-alarm/CustomAlarmScreen.js', {
    react: h.react,
    'react-native': native,
    '../../../components': { DeletionProgressModal: 'DeletionProgressModal' },
    '../../../api/homeCache': {
      homeCacheKeys: { depotNotifications: 'depot', scheduleNotifications: 'schedule' },
      readHomeCache: (key) => (key === 'depot' ? [{ userBusId: 7, busNumber: '146' }] : []),
    },
    '../../../api/notifications/depot': {
      deleteDepotNotification: async () => { throw new Error('삭제 실패'); },
      getDepotNotifications: async () => [{ userBusId: 7, busNumber: '146' }],
    },
    '../../../api/notifications/arrival': {
      deleteArrivalNotifications: async () => {},
      getArrivalNotifications: async () => [],
    },
    '../../../components/DeletionProgressModal': { DeletionProgressModal: 'DeletionProgressModal' },
  });

  let tree = h.render(CustomAlarmScreen, {});
  const card = findNode(tree, (n) => n.props.alarm?.userBusId === 7);
  assert.ok(card);
  card.props.onDeletePress();
  tree = h.render(CustomAlarmScreen, {});
  const modal = findNode(tree, (n) => n.props.onConfirm && 'deleting' in n.props);
  await modal.props.onConfirm();
  tree = h.render(CustomAlarmScreen, {});
  assert.ok(findNode(tree, (n) => n.props.alarm?.userBusId === 7), 'failed delete must restore alarm');
  assert.equal(alerts.length, 1);
});

test('NoticeDetailScreen renders safely without throwing when notice prop is undefined', () => {
  const h = createHooks();
  const native = {
    View: 'View',
    Text: 'Text',
    ScrollView: 'ScrollView',
    StyleSheet: { create: (v) => v },
  };
  const { NoticeDetailScreen } = loadModule('src/screens/NoticeDetailScreen.js', {
    react: h.react,
    'react-native': native,
    '../api/mypage/id': { getNoticeById: async () => ({ title: 'a', dateText: 'b', content: 'c' }) },
    '../components': { AppScreen: 'AppScreen', Header: 'Header' },
    './NoticesScreen': { DEFAULT_NOTICE_ITEMS: [] },
  });

  const tree = h.render(NoticeDetailScreen, {});
  h.flush();
  assert.ok(tree);
});

test('ChangePasswordScreen calls onConfirmPress on success and guards duplicate submissions', async () => {
  const h = createHooks();
  let apiCalls = 0;
  let confirmCalls = 0;
  let resolveApi;
  const native = {
    View: 'View',
    Text: 'Text',
    TextInput: 'TextInput',
    Pressable: 'Pressable',
    ScrollView: 'ScrollView',
    KeyboardAvoidingView: 'KeyboardAvoidingView',
    Platform: { OS: 'web', select: (o) => o.web ?? o.default },
    StyleSheet: { create: (v) => v },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
  };
  const { ChangePasswordScreen } = loadModule('src/screens/ChangePasswordScreen.js', {
    react: h.react,
    'react-native': native,
    '../api/mypage/password': {
      changePassword: () => {
        apiCalls++;
        return new Promise((resolve) => { resolveApi = resolve; });
      },
    },
    '../components': { AppScreen: 'AppScreen', Header: 'Header', PrimaryButton: 'PrimaryButton' },
  });

  const props = { onBackPress: () => {}, onConfirmPress: () => { confirmCalls++; } };
  let tree = h.render(ChangePasswordScreen, props);
  const submitBtn = findNode(tree, (n) => n.type === 'PrimaryButton');
  const pending = submitBtn.props.onPress();
  // Re-render while submitting and invoke onPress again
  tree = h.render(ChangePasswordScreen, props);
  await findNode(tree, (n) => n.type === 'PrimaryButton').props.onPress();
  assert.equal(apiCalls, 1);
  resolveApi({ code: 'SUCCESS' });
  await pending;
  assert.equal(confirmCalls, 1);
});

test('a compact FormTextInput leaves room for a full editable line', () => {
  const { react } = createHooks();
  const inputTheme = loadModule('src/theme/typography.js');
  const { FormTextInput } = loadModule('src/components/FormTextInput.js', {
    react,
    'react-native': { TextInput: 'TextInput', StyleSheet: { create: (styles) => styles } },
    '../theme': { colors: {}, ...inputTheme },
  });

  const field = FormTextInput({ style: { height: 42 }, value: '한글 gyqp' });
  const style = Object.assign({}, ...field.props.style);
  assert.equal(style.paddingVertical, 0);
  assert.equal(style.paddingHorizontal, 16);
  assert.equal(style.lineHeight, undefined);
  assert.equal(style.textAlignVertical, 'center');
  assert.equal(field.props.value, '한글 gyqp');
});

function loadInquiryScreen(react, sendInquiry) {
  const native = {
    View: 'View',
    Text: 'Text',
    TextInput: 'TextInput',
    Modal: 'Modal',
    Pressable: 'Pressable',
    ScrollView: 'ScrollView',
    KeyboardAvoidingView: 'KeyboardAvoidingView',
    Platform: { OS: 'web' },
    StyleSheet: { create: (v) => v },
  };
  return loadModule('src/screens/InquiryScreen.js', {
    react,
    'react-native': native,
    '../api/mypage/inquiry': { sendInquiry },
    '../components': { AppScreen: 'AppScreen', Header: 'Header', PrimaryButton: 'PrimaryButton' },
  }).InquiryScreen;
}

test('InquiryScreen keeps multiline text when the keyboard shrinks and restores the viewport', () => {
  const h = createHooks();
  const InquiryScreen = loadInquiryScreen(h.react, async () => {});
  const getMessageInput = (tree) => findNode(tree, (node) => node.type === 'TextInput' && node.props.multiline);
  const getScrollView = (tree) => findNode(tree, (node) => node.type === 'ScrollView');
  let tree = h.render(InquiryScreen, {});
  getMessageInput(tree).props.onChangeText('첫 줄\n마지막 줄');
  getScrollView(tree).props.onLayout({ nativeEvent: { layout: { height: 220 } } });

  tree = h.render(InquiryScreen, {});
  assert.equal(getMessageInput(tree).props.style[1].height, 188);
  assert.equal(getMessageInput(tree).props.value, '첫 줄\n마지막 줄');
  getScrollView(tree).props.onLayout({ nativeEvent: { layout: { height: 650 } } });

  tree = h.render(InquiryScreen, {});
  assert.equal(getMessageInput(tree).props.style[1].height, 466);
});

test('InquiryScreen blocks empty or whitespace submissions client-side without calling sendInquiry', async () => {
  const h = createHooks();
  let apiCalls = 0;
  const InquiryScreen = loadInquiryScreen(h.react, async () => { apiCalls++; });

  let tree = h.render(InquiryScreen, {});
  await findNode(tree, (n) => n.type === 'PrimaryButton').props.onPress();
  assert.equal(apiCalls, 0);
  tree = h.render(InquiryScreen, {});
  assert.ok(textContent(tree).includes('제목을 입력해주세요'));

  // Enter title only, leave content whitespace
  const inputs = findAllNodes(tree, (n) => n.type === 'TextInput');
  inputs[0].props.onChangeText('문의 제목');
  inputs[1].props.onChangeText('   ');
  tree = h.render(InquiryScreen, {});
  await findNode(tree, (n) => n.type === 'PrimaryButton').props.onPress();
  assert.equal(apiCalls, 0);
  tree = h.render(InquiryScreen, {});
  assert.ok(textContent(tree).includes('문의 내용을 입력해주세요'));
});

test('ScheduleAlarmEditScreen passes originalValues to onResetRoutePress so pre-reset edits are preserved in PATCH', () => {
  const h = createHooks();
  const resetPayloads = [];
  const native = {
    View: 'View',
    Text: 'Text',
    TextInput: 'TextInput',
    Modal: 'Modal',
    Pressable: 'Pressable',
    ScrollView: 'ScrollView',
    Alert: { alert() {} },
    Platform: { OS: 'web', select: (o) => o.web ?? o.default },
    StyleSheet: { create: (v) => v },
  };
  const { ScheduleAlarmEditScreen } = loadModule(
    'src/screens/home/custom-alarm/CustomAlarmEditScreen.js',
    {
      react: h.react,
      'react-native': native,
      'react-native-svg': { default: 'Svg', Path: 'Path' },
      '../../../components': { AppScreen: 'AppScreen', Header: 'Header', PrimaryButton: 'PrimaryButton' },
      '../../../components/DelayedLoading': { DelayedLoading: 'DelayedLoading' },
      '../../../components/RouteTimeline': { RouteTimeline: 'RouteTimeline' },
      '../../../api/notifications/arrival': {
        getArrivalNotifications: async () => [],
        getArrivalNotificationById: async () => null,
        updateArrivalNotification: async () => ({ code: 'SUCCESS' }),
      },
      '../../../api/busRoutes': {
        getBusRouteDirections: async () => [],
        getCachedBusRouteDirections: () => null,
        getCachedBusRouteDirectionsAsync: async () => null,
      },
      '../../../api/notifications/depot': {
        getMyDepotNotifications: async () => [],
        updateDepotNotification: async () => ({}),
      },
      '../../../utils/routeSegments': { normalizeTimelineSegments: () => [] },
      '../../../utils/isSameData': { isSameData: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
      '../../../utils/arrivalNotificationPatch': loadModule('src/utils/arrivalNotificationPatch.js'),
    },
  );

  const alarm = {
    notificationId: 42,
    routeName: '원래 이름',
    repeatDays: ['MON'],
    reminderOffsetMinutes: [10],
    targetArrivalTime: '09:00:00',
    route: { routeId: 'r1', legs: [] },
  };
  const props = {
    alarm,
    onBackPress: () => {},
    onResetRoutePress: (payload) => resetPayloads.push(payload),
  };

  let tree = h.render(ScheduleAlarmEditScreen, props);
  const nameInput = findNode(tree, (n) => n.type === 'TextInput');
  nameInput.props.onChangeText('수정된 이름');
  tree = h.render(ScheduleAlarmEditScreen, props);
  const resetBtn = findNode(
    tree,
    (n) => n.type === 'Pressable' && textContent(n).includes('경로 및 시간 재설정'),
  );
  assert.ok(resetBtn, 'reset route button should exist');
  resetBtn.props.onPress();

  assert.equal(resetPayloads.length, 1);
  assert.equal(resetPayloads[0].routeName, '수정된 이름');
  assert.equal(resetPayloads[0].originalValues.routeName, '원래 이름');
  assert.deepEqual(resetPayloads[0].originalValues.repeatDays, ['MON']);
  assert.equal(resetPayloads[0].sourceAlarm.notificationId, 42);

  // Computing patch against originalValues includes pre-reset edits
  const { getArrivalNotificationPatch } = loadModule('src/utils/arrivalNotificationPatch.js');
  const patch = getArrivalNotificationPatch(
    resetPayloads[0].originalValues,
    {
      routeName: resetPayloads[0].routeName,
      repeatDays: resetPayloads[0].repeatDays,
      reminderOffsetMinutes: resetPayloads[0].reminderOffsetMinutes,
      targetArrivalTime: '09:30:00',
      routeDetails: JSON.stringify({ routeId: 'r2' }),
    },
  );
  assert.equal(patch.routeName, '수정된 이름');
  assert.equal(patch.targetArrivalTime, '09:30:00');
  assert.ok(patch.routeDetails);
});

test('AddressManagementScreen restores deleted address on failure and preserves alias during edit location change', async () => {
  const h = createHooks();
  const alerts = [];
  const currentAddressUpdates = [];
  const native = {
    View: 'View',
    Text: 'Text',
    TextInput: 'TextInput',
    Modal: 'Modal',
    Pressable: 'Pressable',
    ScrollView: 'ScrollView',
    AppState: { addEventListener: () => ({ remove() {} }) },
    Keyboard: { dismiss() {} },
    Alert: { alert: (t, m) => alerts.push({ t, m }) },
    Platform: { OS: 'web', select: (o) => o.web ?? o.default },
    StyleSheet: { create: (v) => v, absoluteFillObject: {} },
    Animated: {
      Value: class {
        constructor(v) { this.value = v; }
        setValue(v) { this.value = v; }
        interpolate(v) { return v; }
      },
      View: 'AnimatedView',
      timing: () => ({ start: (cb) => cb?.() }),
      spring: () => ({ start: (cb) => cb?.() }),
    },
  };
  const initialAddresses = [
    { id: 1, name: '우리집', address: '서울 강남구 테헤란로 1', detail: '101호', isCurrent: true },
    { id: 2, name: '회사', address: '서울 서초구 서초대로 2', detail: '202호', isCurrent: false },
  ];
  const { AddressManagementScreen } = loadModule('src/screens/AddressManagementScreen.js', {
    react: h.react,
    'react-native': native,
    'react-native-svg': { default: 'Svg', Circle: 'Circle', Line: 'Line', Path: 'Path' },
    '@react-native-async-storage/async-storage': { getItem: async () => null, setItem: async () => {} },
    '../hooks/useAddressSearch': { useAddressSearch: () => ({ results: [], isSearching: false, reset() {} }) },
    '../hooks/useAndroidBackPress': { useAndroidBackPress() {} },
    '../components/ScreenTransition': { ScreenTransition: ({ children }) => children },
    '../components': {
      Header: 'Header',
      LocationToggleButton: 'LocationToggleButton',
    },
    '../components/NaverMapView': { NaverMapView: 'NaverMapView', preloadNaverMap() {} },
    '../components/MapLoadingOverlay': { MapLoadingOverlay: 'MapLoadingOverlay' },
    '../components/reverseGeocode': {
      reverseGeocode: async () => null,
      watchCurrentCoordinate: () => () => {},
    },
    '../config/naverMap': { NAVER_MAP_DEFAULT_CENTER: { latitude: 37.5, longitude: 127.0 } },
    '../utils/locationError': { getLocationErrorMessage: () => 'err' },
    '../utils/mapCenterCache': {
      flushCachedMapCenter() {},
      loadCachedMapCenter: async () => null,
      readCachedMapCenter: () => null,
      rememberMapCenter() {},
    },
    '../api/address/search': { searchAddresses: async () => [] },
    '../api/addresses': {
      createAddress: async () => ({}),
      deleteAddress: async () => { throw new Error('주소 삭제 오류'); },
      getAddresses: async () => initialAddresses,
      normalizeAddress: (a) => a,
      setCurrentAddress: async () => ({}),
      updateAddress: async () => ({}),
    },
    '../api/homeCache': {
      homeCacheKeys: { addresses: 'addresses', selectedAddress: 'selectedAddress' },
      readHomeCache: (k) => (k === 'addresses' ? initialAddresses : initialAddresses[0]),
      writeHomeCache: (_, v) => v,
    },
    '../../assets/images/L.svg': 'ArrowLeftIcon',
    '../../public/images/memo.svg': 'MemoIcon',
    '../../public/images/plus.svg': 'PlusIcon',
  });

  const props = {
    initialAddresses,
    currentAddress: '서울 강남구 테헤란로 1',
    onCurrentAddressChange: (addr) => currentAddressUpdates.push(addr),
  };

  let tree = h.render(AddressManagementScreen, props);
  h.flush();
  await new Promise(setImmediate);
  tree = h.render(AddressManagementScreen, props);
  // Enter edit mode on address #2 ("회사")
  const addressCards = findAllNodes(tree, (n) => typeof n.type === 'function' && n.props.onEditPress);
  assert.equal(addressCards.length, 2);
  addressCards[1].props.onEditPress();
  tree = h.render(AddressManagementScreen, props);

  // Changing location in edit mode preserves existing alias ("회사")
  let formScreen = findNode(tree, (n) => typeof n.type === 'function' && n.props.onChangeAddress);
  assert.equal(formScreen.props.initialAlias, '회사');
  formScreen.props.onChangeAddress();
  tree = h.render(AddressManagementScreen, props);
  const searchScreen = findNode(tree, (n) => typeof n.type === 'function' && n.props.onResultPress);
  assert.ok(searchScreen);
  searchScreen.props.onResultPress({
    name: '새 건물',
    address: '서울 송파구 올림픽로 300',
    x: 127.1,
    y: 37.5,
  });
  tree = h.render(AddressManagementScreen, props);
  formScreen = findNode(tree, (n) => typeof n.type === 'function' && n.props.onDelete);
  assert.equal(formScreen.props.initialAlias, '회사', 'alias must be preserved when changing address in edit mode');

  // Deleting address #2 when API rejects must restore it in list
  await formScreen.props.onDelete();
  tree = h.render(AddressManagementScreen, props);
  const restoredCards = findAllNodes(tree, (n) => typeof n.type === 'function' && n.props.onEditPress);
  assert.ok(restoredCards.some((c) => c.props.address?.name === '회사'), 'failed address delete must restore address in list');
  assert.ok(alerts.some((a) => a.t === '주소 삭제 실패'));
});

