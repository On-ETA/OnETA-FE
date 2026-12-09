const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const babel = require('@babel/core');

function renderer() {
  const slots = [];
  const effects = [];
  let cursor = 0;

  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
    },
    useRef(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { current: initial };
      return slots[index];
    },
    useMemo(callback, deps) {
      const index = cursor++;
      const previous = slots[index];
      if (!previous || !deps || deps.some((value, i) => !Object.is(value, previous.deps?.[i]))) {
        slots[index] = { deps, value: callback() };
      }
      return slots[index].value;
    },
    useEffect(callback, deps) {
      const index = cursor++;
      const previous = slots[index];
      if (!previous || !deps || deps.some((value, i) => !Object.is(value, previous.deps?.[i]))) {
        slots[index] = { deps, cleanup: previous?.cleanup };
        effects.push(() => {
          slots[index].cleanup?.();
          slots[index].cleanup = callback();
        });
      }
    },
  };
  return {
    react,
    render(component, props) {
      cursor = 0;
      const tree = component(props);

      return tree;
    },
    flushEffects: () => effects.splice(0).forEach(callback => callback()),
    unmount: () => slots.forEach(slot => slot?.cleanup?.()),
  };
}

function load(file, mocks, globals = {}, exposed = []) {
  const exports = {};
  const { code } = babel.transformSync(fs.readFileSync(path.join(__dirname, '..', file), 'utf8') + exposed.map(name => '\nexports.' + name + ' = ' + name + ';').join(''), {
    configFile: false, babelrc: false,
    plugins: ['@babel/plugin-transform-modules-commonjs', '@babel/plugin-transform-react-jsx'],
  });
  vm.runInNewContext(code, { exports, setTimeout, clearTimeout, AbortController, require: name => mocks[name] ?? {}, ...globals });
  return exports;
}

function locationFixture(props = {}, extraMocks = {}) {
  const view = renderer();
  const watches = [];
  let appStateListener;
  const watchCurrentCoordinate = (onCoordinate, onError) => {
    const watch = { onCoordinate, onError, stopped: false };
    watches.push(watch);
    return () => { watch.stopped = true; };
  };
  const timers = [];
  const timerGlobals = {
    setTimeout: (callback, delay) => { const timer = { callback, delay }; timers.push(timer); return timer; },
    clearTimeout: timer => { if (timer) timer.cancelled = true; },
  };
  const api = load('src/screens/home/custom-alarm/ScheduleAlarmAddScreen.js', {
    react: view.react,
    'react-native': {
      View: 'View', Text: 'Text', TextInput: 'TextInput', Pressable: 'Pressable', ScrollView: 'ScrollView',
      Modal: 'Modal',
      Animated: { Value: class {}, View: 'AnimatedView' },
      AppState: { currentState: 'active', addEventListener: (_, listener) => {
        appStateListener = listener;
        return { remove: () => { appStateListener = undefined; } };
      } },
      PanResponder: { create: () => ({ panHandlers: {} }) },
      Platform: { OS: 'android', select: options => options.android ?? options.default },
      StyleSheet: { create: value => value }, useWindowDimensions: () => ({ height: 800 }),
    },
    '../../../components/NaverMapView': { NaverMapView: 'NaverMapView' },
    '@react-native-async-storage/async-storage': { getItem: async () => 'accepted' },
    '../../../components': { LocationToggleButton: 'LocationToggleButton' },
    '../../../components/MapLoadingOverlay': { MapLoadingOverlay: 'MapLoadingOverlay' },
    '../../../config/naverMap': { NAVER_MAP_DEFAULT_CENTER: { latitude: 37.5563, longitude: 126.922 } },
    '../../../utils/locationError': load('src/utils/locationError.js', {}),
    '../../../utils/mapCenterCache': {
      readCachedMapCenter: () => null, rememberMapCenter: () => {}, flushCachedMapCenter: () => {},
    },
    '../../../utils/roadAddress': load('src/utils/roadAddress.js', {}),
    '../../../utils/throttledTask': load('src/utils/throttledTask.js', {}, timerGlobals),
    '../../../utils/searchKeyword': load('src/utils/searchKeyword.js', {}),
    '../../../components/reverseGeocode': { watchCurrentCoordinate },
    '../../../theme': { colors: {}, typography: {}, layout: {} },
    ...extraMocks,
  }, timerGlobals);
  return {
    view, timers, watches,
    setAppState: state => appStateListener?.(state),
    render: () => view.render(api.ScheduleRouteMapStep, props),
  };
}

function find(tree, type) {
  if (!tree || typeof tree !== 'object') return undefined;
  if (tree.type === type) return tree;
  for (const child of (Array.isArray(tree) ? tree : tree.children ?? [])) {
    const match = find(child, type);
    if (match) return match;
  }
}

function textContent(tree) {
  if (typeof tree === 'string') return tree;
  if (!tree || typeof tree !== 'object') return '';
  return (Array.isArray(tree) ? tree : tree.children ?? []).map(textContent).join('');
}

function findButton(tree, label) {
  if (!tree || typeof tree !== 'object') return undefined;
  if (tree.type === 'Pressable' && textContent(tree) === label) return tree;
  for (const child of (Array.isArray(tree) ? tree : tree.children ?? [])) {
    const match = findButton(child, label);
    if (match) return match;
  }
}

test('a pin without an address clears earlier results and remains selectable using only its coordinates', async () => {
  let response = { roadAddress: 'Valid pin address' };
  let searchCalls = 0;
  const f = locationFixture({}, {
    '../../../components/reverseGeocode': {
      reverseGeocode: async () => {
        if (response instanceof Error) throw response;
        return response;
      },
    },
    '../../../api/address/search': { searchAddresses: async () => { searchCalls++; return []; } },
  });
  const pin = () => find(f.render(), 'NaverMapView').props.onMapPress({ latitude: 37.7, longitude: 126.8 });
  await pin();
  assert.ok(textContent(f.render()).includes('Valid pin address'));
  assert.equal(findButton(f.render(), '출발지로 지정').props.disabled, false);
  for (const failure of [new Error('선택한 위치의 주소 정보가 없습니다.'), { roadAddress: '   ' }]) {
    response = failure;
    await pin();
    const failed = f.render();
    assert.ok(!textContent(failed).includes('Valid pin address'));
    assert.ok(textContent(failed).includes('37.700000, 126.800000'));
    assert.ok(textContent(failed).includes('선택한 위치의 주소를 확인하지 못했습니다.'));
    assert.equal(findButton(failed, '출발지로 지정').props.disabled, false);
    assert.equal(find(failed, 'NaverMapView').props.markers[0].latitude, 37.7);
  }
  assert.equal(searchCalls, 1);
  response = { roadAddress: 'Recovered pin address' };
  await pin();
  assert.equal(findButton(f.render(), '출발지로 지정').props.disabled, false);
  assert.ok(textContent(f.render()).includes('Recovered pin address'));
  assert.ok(!textContent(f.render()).includes('주소 정보가 없습니다'));
});

test('pin address search returns search API results directly without filtering and falls back to the resolved address when empty', async () => {
  const parcelAddress = '서울 중구 태평로1가 31';
  const requests = [];
  let results = [];
  const f = locationFixture({}, {
    '../../../components/reverseGeocode': {
      reverseGeocode: async () => ({ address: parcelAddress + ' 2층 201호' }),
    },
    '../../../api/address/search': {
      searchAddresses: async (request) => {
        requests.push(request);
        return results;
      },
    },
  });
  const pin = () => find(f.render(), 'NaverMapView').props.onMapPress({ latitude: 37.7, longitude: 126.8 });
  await pin();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].keyword, parcelAddress);
  assert.equal(requests[0].fallbackToGeocodedAddress, false);
  assert.ok(textContent(f.render()).includes(parcelAddress));
  assert.equal(findButton(f.render(), '출발지로 지정').props.disabled, false);

  results = [
    { name: 'Nearby place', address: 'Other address', x: 128, y: 38 },
    { name: 'Matching place', address: '서울특별시 중구 태평로1가 31 1층', x: 126.8, y: 37.7 },
  ];
  await pin();
  assert.equal(requests.length, 2);
  const content = textContent(f.render());
  assert.ok(content.includes('Nearby place'));
  assert.ok(content.includes('Matching place'));
});

test('confirming a pin after address lookup failure forwards the exact pin coordinates', async () => {
  let selected;
  const f = locationFixture({ selectionMode: true, onPlaceSelect: (type, place) => { selected = place; } }, {
      '../../../components/reverseGeocode': {
        reverseGeocode: async () => { throw new Error('No address'); },
      },
    });
  await find(f.render(), 'NaverMapView').props.onMapPress({ latitude: 37.71234567, longitude: 126.81234567 });
  const button = findButton(f.render(), '출발지로 지정');
  assert.equal(button.props.disabled, false);
  button.props.onPress();
  assert.equal(selected.x, 126.81234567);
  assert.equal(selected.y, 37.71234567);
  assert.equal(selected.name, '선택한 위치');
});

test('pin search makes a single search API call and displays returned places directly without filtering', async () => {
  const requests = [];
  let selected;
  const f = locationFixture({
    selectionMode: true,
    onPlaceSelect: (_, place) => { selected = place; },
  }, {
    '../../../components/reverseGeocode': {
      reverseGeocode: async () => ({
        roadAddress: '대한민국 서울특별시 중구 세종대로 110 (태평로1가, 서울시청)',
        jibunAddress: '서울특별시 중구 태평로1가 31',
      }),
    },
    '../../../api/address/search': {
      searchAddresses: async (request) => {
        requests.push(request);
        return [
          { name: '사업장 A', address: '서울 중구 세종대로 110', x: 126.9784, y: 37.5666 },
          { name: '사업장 B', address: '서울특별시 중구 세종대로 110 지하 1층 101호', x: 126.9785, y: 37.5666 },
          { name: '인근 건물', address: '서울 중구 세종대로 110-1', x: 126.9784, y: 37.5666 },
        ];
      },
    },
  });
  await find(f.render(), 'NaverMapView').props.onMapPress({ latitude: 37.5666, longitude: 126.9784 });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].keyword, '서울 중구 세종대로 110');
  assert.equal(requests[0].fallbackToGeocodedAddress, false);
  const content = textContent(f.render());
  assert.ok(content.includes('사업장 A'));
  assert.ok(content.includes('사업장 B'));
  assert.ok(content.includes('인근 건물'));

  findButton(f.render(), '사업장 B서울특별시 중구 세종대로 110 지하 1층 101호').props.onPress();
  findButton(f.render(), '출발지로 지정').props.onPress();
  assert.equal(selected.name, '사업장 B');
  assert.equal(selected.address, '서울특별시 중구 세종대로 110 지하 1층 101호');
});

test('tapping a search marker keeps the matched place even if the pin lookup returns no businesses', async () => {
  const address = '경기도 화성시 동탄공원로 1길 22-21';
  const coordinate = { latitude: 37.2, longitude: 127.05 };
  let selected;
  const f = locationFixture({ selectionMode: true, onPlaceSelect: (_, place) => { selected = place; } }, {
      '../../../components/reverseGeocode': {
        reverseGeocode: async () => assert.fail('a search marker already has its address'),
      },
      '../../../api/address/search': {
        searchAddresses: async ({ fallbackToGeocodedAddress }) => fallbackToGeocodedAddress === false ? [] : [
          { name: '검색한 업체', address, x: coordinate.longitude, y: coordinate.latitude },
        ],
      },
    });
  f.render(); f.view.flushEffects();
  find(f.render(), 'TextInput').props.onChangeText(address);
  f.render(); f.view.flushEffects();
  await f.timers.findLast(timer => timer.delay === 1000).callback();
  const map = find(f.render(), 'NaverMapView');
  await map.props.onMarkerPress(map.props.markers[0]);
  assert.ok(textContent(f.render()).includes('검색한 업체'));
  findButton(f.render(), '출발지로 지정').props.onPress();
  assert.equal(selected.name, '검색한 업체');
  assert.equal(selected.x, coordinate.longitude);
  assert.equal(selected.y, coordinate.latitude);
});

test('tapping the marker of an addressless place retains its name if reverse geocoding fails', async () => {
  const coordinate = { latitude: 37.2, longitude: 127.05 };
  let selected;
  const f = locationFixture({ selectionMode: true, onPlaceSelect: (_, place) => { selected = place; } }, {
      '../../../components/reverseGeocode': {
        reverseGeocode: async () => { throw new Error('no address'); },
      },
      '../../../api/address/search': {
        searchAddresses: async () => [
          { name: '공원 입구', x: coordinate.longitude, y: coordinate.latitude },
          { name: '좌표가 없는 업체', x: ' ', y: '' },
        ],
      },
    });
  f.render(); f.view.flushEffects();
  find(f.render(), 'TextInput').props.onChangeText('공원');
  f.render(); f.view.flushEffects();
  await f.timers.findLast(timer => timer.delay === 1000).callback();
  const map = find(f.render(), 'NaverMapView');
  assert.equal(map.props.markers.length, 1);
  await map.props.onMarkerPress(map.props.markers[0]);
  assert.ok(textContent(f.render()).includes('공원 입구'));
  findButton(f.render(), '출발지로 지정').props.onPress();
  assert.equal(selected.name, '공원 입구');
  assert.equal(selected.x, coordinate.longitude);
  assert.equal(selected.y, coordinate.latitude);
});

test('a late business response for an old pin cannot replace the current pin or restart its address search', async () => {
  const requests = [];
  const oldAddress = '서울특별시 중구 세종대로 110';
  const newAddress = '서울 중구 세종대로 112';
  const f = locationFixture({}, {
    '../../../components/reverseGeocode': {
      reverseGeocode: async ({ latitude }) => ({ roadAddress: latitude === 37.5 ? oldAddress : newAddress }),
    },
    '../../../api/address/search': {
      searchAddresses: request => new Promise(resolve => { requests.push({ ...request, resolve }); }),
    },
  });
  const pin = latitude => find(f.render(), 'NaverMapView').props.onMapPress({ latitude, longitude: 127 });
  const first = pin(37.5);
  await new Promise(setImmediate);
  const second = pin(37.6);
  await new Promise(setImmediate);
  assert.equal(requests[0].signal.aborted, true);
  requests[1].resolve([
    { name: '새 핀 업체', address: newAddress },
    { name: '새 핀 업체 2', address: newAddress },
  ]);
  await second;
  requests[0].resolve([]);
  await first;
  assert.equal(requests.length, 2);
  assert.ok(textContent(f.render()).includes('새 핀 업체'));
  assert.equal(find(f.render(), 'NaverMapView').props.markers[0].latitude, 37.6);
});

test('map starts with location disabled and opens at the saved place without a location lookup', () => {
  const f = locationFixture({ initialOrigin: { name: 'saved', x: 126.9, y: 37.6 } });
  const tree = f.render();
  f.view.flushEffects();
  assert.equal(find(tree, 'LocationToggleButton').props.enabled, false);
  assert.equal(find(tree, 'NaverMapView').props.center.latitude, 37.6);
  assert.equal(find(tree, 'NaverMapView').props.currentLocation, null);
  assert.equal(f.watches.length, 0);
});

test('reopening the map restores its last center without turning on device location', async () => {
  const entries = new Map([['oneta.lastMapCenter.v1', JSON.stringify({ latitude: 37.62, longitude: 127.09 })]]);
  const storage = {
    getItem: async key => entries.get(key) ?? null,
    setItem: async (key, value) => { entries.set(key, value); },
  };
  const createCache = () => load('src/utils/mapCenterCache.js', { '@react-native-async-storage/async-storage': storage });
  const openMap = cache => locationFixture({ initialOrigin: { name: 'saved', x: 126.9, y: 37.6 } }, {
    '../../../utils/mapCenterCache': cache,
  });

  const cache = createCache();
  const first = openMap(cache);
  assert.equal(find(first.render(), 'NaverMapView'), undefined);
  first.view.flushEffects();
  await new Promise(setImmediate);
  const map = find(first.render(), 'NaverMapView');
  assert.equal(map.props.center.latitude, 37.62);
  map.props.onCameraIdle({ latitude: 37.71, longitude: 127.1, zoom: 16 });
  first.render(); first.view.flushEffects();
  await new Promise(setImmediate);
  assert.equal(JSON.parse(entries.get('oneta.lastMapCenter.v1')).latitude, 37.62);
  first.setAppState('background');
  await new Promise(setImmediate);
  assert.equal(JSON.parse(entries.get('oneta.lastMapCenter.v1')).latitude, 37.71);

  first.setAppState('active');
  map.props.onCameraIdle({ latitude: 37.72, longitude: 127.11, zoom: 16 });
  first.render(); first.view.flushEffects();
  first.view.unmount();
  await new Promise(setImmediate);

  const reopened = openMap(createCache());
  reopened.render(); reopened.view.flushEffects();
  await new Promise(setImmediate);
  const tree = reopened.render();
  assert.equal(find(tree, 'NaverMapView').props.center.latitude, 37.72);
  assert.equal(find(tree, 'NaverMapView').props.center.longitude, 127.11);
  assert.equal(find(tree, 'LocationToggleButton').props.enabled, false);
  assert.equal(find(tree, 'NaverMapView').props.currentLocation, null);
  assert.equal(reopened.watches.length, 0);
});

test('map center writes are batched for 30 seconds while the latest center is available immediately', async () => {
  const timers = [];
  const writes = [];
  const cache = load('src/utils/mapCenterCache.js', {
    '@react-native-async-storage/async-storage': {
      getItem: async () => null,
      setItem: async (key, value) => { writes.push(JSON.parse(value)); },
    },
  }, {
    setTimeout: (callback, delay) => { const timer = { callback, delay }; timers.push(timer); return timer; },
    clearTimeout: timer => { if (timer) timer.canceled = true; },
  });

  await cache.loadCachedMapCenter();
  for (let index = 0; index < 10; index++) {
    cache.rememberMapCenter({ latitude: 37 + index / 100, longitude: 127 });
  }
  assert.equal(cache.readCachedMapCenter().latitude, 37.09);
  assert.equal(writes.length, 0);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 30000);
  await timers[0].callback();
  assert.deepEqual(writes, [{ latitude: 37.09, longitude: 127 }]);

  cache.rememberMapCenter({ latitude: 37.09, longitude: 127 });
  assert.equal(timers.length, 1);
  await cache.flushCachedMapCenter();
  assert.equal(writes.length, 1);
});

test('an invalid cached map center is treated as missing', async () => {
  const cache = load('src/utils/mapCenterCache.js', {
    '@react-native-async-storage/async-storage': { getItem: async () => '{"latitude":91,"longitude":127}' },
  });
  assert.equal(await cache.loadCachedMapCenter(), null);
  assert.equal(cache.readCachedMapCenter(), null);
});

test('the map retains the gesture orientation when zooming, searching, or recentering on the user', async () => {
  const f = locationFixture();
  const map = () => find(f.render(), 'NaverMapView').props;
  map().onCameraIdle({ latitude: 37.5563, longitude: 126.922, zoom: 15, bearing: 74, tilt: 20 });
  assert.equal(map().bearing, 74);
  assert.equal(map().tilt, 20);

  map().onCameraIdle({ latitude: 37.6, longitude: 127.1, zoom: 16 });
  assert.equal(map().level, 16);
  assert.equal(map().bearing, 74);
  find(f.render(), 'TextInput').props.onChangeText('서울역');
  assert.equal(map().level, 13);
  assert.equal(map().bearing, 74);

  await find(f.render(), 'LocationToggleButton').props.onPress();
  f.render(); f.view.flushEffects();
  f.watches[0].onCoordinate({ latitude: 37.8, longitude: 127.2 });
  assert.equal(map().center.latitude, 37.8);
  assert.equal(map().bearing, 74);
  assert.equal(map().tilt, 20);

  map().onCameraIdle({ latitude: 37.8, longitude: 127.2, zoom: 13, bearing: 0, tilt: 0 });
  assert.equal(map().bearing, 0);
  assert.equal(map().tilt, 0);
});

test('the native map passes camera angles both from the gesture and back into the SDK camera', () => {
  const view = renderer();
  const events = [];
  let pans = 0;
  const api = load('src/components/NaverMapView.js', {
    react: view.react,
    'react-native': { Platform: { OS: 'android' }, View: 'View', StyleSheet: { create: value => value } },
    expo: { isRunningInExpoGo: () => false },
    '@mj-studio/react-native-naver-map': { NaverMapView: 'NativeMap' },
    '../theme': { colors: {}, typography: {} },
  });
  const wrapper = api.NaverMapView({ center: { latitude: 37.5, longitude: 127 },
    level: 16, bearing: 74, tilt: 20, onCameraIdle: event => events.push(event), onMapPan: () => pans++ });
  const native = view.render(wrapper.type, wrapper.props);
  assert.deepEqual({ ...native.props.camera }, { latitude: 37.5, longitude: 127, zoom: 16, bearing: 74, tilt: 20 });
  native.props.onCameraIdle({ latitude: 37.6, longitude: 127.1, zoom: 17, bearing: 95, tilt: 25 });
  assert.deepEqual({ ...events[0] }, { latitude: 37.6, longitude: 127.1, zoom: 17, bearing: 95, tilt: 25 });
  native.props.onCameraChanged({ latitude: 37.7, longitude: 127.12, reason: 'Developer' });
  native.props.onCameraChanged({ latitude: 37.7, longitude: 127.12, bearing: 130, reason: 'Gesture' });
  assert.equal(pans, 0);
  native.props.onCameraChanged({ latitude: 37.70001, longitude: 127.12001, reason: 'Gesture' });
  assert.equal(pans, 1);
});

test('location follows each fix until a map pan and switches off from either active state', async () => {
  const f = locationFixture({ selectionMode: true });
  const map = () => find(f.render(), 'NaverMapView').props;
  const button = () => find(f.render(), 'LocationToggleButton').props;
  const initial = f.render();
  assert.ok(find(initial, 'MapLoadingOverlay'));
  assert.ok(!textContent(initial).includes('현재 위치를 불러오는 중'));
  find(initial, 'NaverMapView').props.onReady();
  f.view.flushEffects();
  assert.equal(find(f.render(), 'MapLoadingOverlay'), undefined);

  await find(f.render(), 'LocationToggleButton').props.onPress();
  assert.ok(textContent(f.render()).includes('현재 위치를 불러오는 중'));
  f.view.flushEffects();
  assert.equal(f.watches.length, 1);
  assert.equal(button().following, true);
  const watch = f.watches[0];
  watch.onCoordinate({ latitude: 37.8, longitude: 127.2 });
  assert.equal(map().center.latitude, 37.8);
  watch.onCoordinate({ latitude: 37.81, longitude: 127.21 });
  assert.equal(map().currentLocation.latitude, 37.81);
  assert.equal(map().center.latitude, 37.81);
  const currentLocation = map().currentLocation;
  watch.onCoordinate({ ...currentLocation });
  assert.equal(map().currentLocation, currentLocation);
  assert.equal(map().center, currentLocation);
  map().onCameraIdle({ latitude: 37.8, longitude: 127.2 });
  assert.equal(map().center.latitude, 37.81);

  map().onMapPan();
  f.render(); f.view.flushEffects();
  assert.equal(button().following, false);
  assert.equal(button().enabled, true);
  map().onCameraIdle({ latitude: 37.815, longitude: 127.215, zoom: 16, bearing: 30 });
  watch.onCoordinate({ latitude: 37.82, longitude: 127.22 });
  assert.equal(map().center.latitude, 37.815);
  assert.equal(map().currentLocation.latitude, 37.82);
  assert.equal(f.watches.length, 1);
  assert.equal(watch.stopped, false);

  await button().onPress();
  assert.equal(button().enabled, false);
  assert.ok(watch.stopped);
  watch.onCoordinate({ latitude: 39, longitude: 128 });
  assert.equal(map().currentLocation, null);
  assert.equal(map().center.latitude, 37.815);
  f.view.flushEffects();
  assert.equal(f.watches.length, 1);

  await button().onPress();
  assert.equal(button().following, true);
  f.view.flushEffects();
  assert.equal(f.watches.length, 2);
  f.watches[1].onCoordinate({ latitude: 37.83, longitude: 127.23 });
  assert.equal(map().center.latitude, 37.83);
  assert.equal(map().bearing, 30);
  await button().onPress();
  assert.equal(button().enabled, false);
  assert.ok(f.watches[1].stopped);
});

test('only following fills the area between both location icon circles', () => {
  const view = renderer();
  const { LocationToggleButton } = load('src/components/LocationToggleButton.js', {
    react: view.react,
    'react-native': { Pressable: 'Pressable', StyleSheet: { create: value => value } },
    'react-native-svg': { default: 'Svg', Circle: 'Circle', __esModule: true },
    '../theme': { colors: { main: 'green' } },
  });
  function fills(enabled, following) {
    return view.render(LocationToggleButton, { enabled, following }).children[0].children.map(circle => circle.props.fill);
  }
  assert.deepEqual(fills(false, false), ['none', 'none']);
  assert.deepEqual(fills(true, false), ['none', 'green']);
  assert.deepEqual(fills(true, true), ['green', 'green']);
});

test('following and panning can move the camera even with search markers still visible', async () => {
  const f = locationFixture({}, {
    '../../../api/address/search': {
      searchAddresses: async () => [{ name: '서울역', address: '서울 중구 한강대로 405', latitude: 37.55, longitude: 126.97 }],
    },
  });
  const map = () => find(f.render(), 'NaverMapView').props;
  const tree = f.render();
  f.view.flushEffects();
  find(tree, 'TextInput').props.onChangeText('서울역');
  f.render(); f.view.flushEffects();
  await f.timers.find(timer => timer.delay === 1000).callback();
  assert.equal(map().center.latitude, 37.55);
  assert.equal(map().markers[0].latitude, 37.55);

  await find(f.render(), 'LocationToggleButton').props.onPress();
  f.render(); f.view.flushEffects();
  f.watches[0].onCoordinate({ latitude: 37.8, longitude: 127.2 });
  assert.equal(map().center.latitude, 37.8);
  map().onMapPan();
  map().onCameraIdle({ latitude: 37.81, longitude: 127.21 });
  assert.equal(map().center.latitude, 37.81);
  assert.equal(map().markers[0].latitude, 37.55);
});

test('a map with location enabled stops watching in the background and restarts in the foreground', async () => {
  const f = locationFixture();
  await find(f.render(), 'LocationToggleButton').props.onPress();
  f.render(); f.view.flushEffects();
  f.watches[0].onCoordinate({ latitude: 37.8, longitude: 127.2 });
  f.setAppState('background');
  assert.ok(f.watches[0].stopped);
  assert.equal(find(f.render(), 'NaverMapView').props.currentLocation, null);
  f.setAppState('active');
  assert.equal(f.watches.length, 2);
  f.watches[1].onCoordinate({ latitude: 37.81, longitude: 127.21 });
  assert.equal(find(f.render(), 'NaverMapView').props.currentLocation.latitude, 37.81);
  f.view.unmount();
  assert.ok(f.watches[1].stopped);
});

test('a pin placed before the first location fix keeps its own position and map center', async () => {
  const f = locationFixture({ selectionMode: true });
  await find(f.render(), 'LocationToggleButton').props.onPress();
  const tree = f.render();
  f.view.flushEffects();
  await find(tree, 'NaverMapView').props.onMapPress({ latitude: 37.7, longitude: 126.8 });
  f.watches[0].onCoordinate({ latitude: 38, longitude: 128 });
  const pinned = find(f.render(), 'NaverMapView');
  assert.equal(pinned.props.center.latitude, 37.5563);
  assert.equal(pinned.props.currentLocation.latitude, 38);
  assert.equal(pinned.props.markers[0].latitude, 37.7);
});

test('a native watch failure switches location off and leaves address search available', async () => {
  const f = locationFixture({ selectionMode: true });
  await find(f.render(), 'LocationToggleButton').props.onPress();
  f.render(); f.view.flushEffects();
  f.watches[0].onError(new Error('Call to function ExpoLocation.watchPositionImplAsync rejected: java.lang.NullPointerException'));
  const tree = f.render();
  f.view.flushEffects();
  assert.equal(find(tree, 'LocationToggleButton').props.enabled, false);
  assert.ok(f.watches[0].stopped);
  assert.ok(textContent(tree).includes('위치 정보를 불러오지 못했습니다. 잠시 후 다시 시도해주세요.'));
  assert.ok(!textContent(tree).includes('NullPointerException'));
  find(tree, 'TextInput').props.onChangeText('홍대입구역');
  assert.equal(find(f.render(), 'TextInput').props.value, '홍대입구역');
});

test('the location icon asks for consent on first use and remembers only an affirmative choice', async () => {
  let consent = null;
  let reads = 0;
  const mocks = { '@react-native-async-storage/async-storage': {
    getItem: async () => { reads++; return consent; },
    setItem: async (_, value) => { consent = value; },
  } };
  const f = locationFixture({}, mocks);
  const toggle = () => find(f.render(), 'LocationToggleButton').props.onPress();
  const modal = () => find(f.render(), 'Modal');
  f.render(); f.view.flushEffects();
  assert.equal(reads, 0);
  assert.equal(modal().props.visible, false);

  await toggle(); f.render(); f.view.flushEffects();
  assert.equal(modal().props.visible, true);
  assert.equal(f.watches.length, 0);
  findButton(modal(), '나중에').props.onPress();
  assert.equal(modal().props.visible, false);
  assert.equal(consent, null);

  await toggle();
  findButton(modal(), '동의하고 사용').props.onPress();
  f.render(); f.view.flushEffects();
  assert.equal(f.watches.length, 1);
  assert.equal(consent, 'accepted');
  await toggle();
  assert.ok(f.watches[0].stopped);

  const reopened = locationFixture({}, mocks);
  const button = find(reopened.render(), 'LocationToggleButton');
  reopened.view.flushEffects();
  assert.equal(button.props.enabled, false);
  assert.equal(reopened.watches.length, 0);
  await button.props.onPress();
  const screen = reopened.render();
  reopened.view.flushEffects();
  assert.equal(find(screen, 'Modal').props.visible, false);
  assert.equal(reopened.watches.length, 1);
});

test('web SDK preload is shared and initializes the map with the latest coordinates', async () => {
  const view = renderer();
  const scripts = [];
  const centers = [];
  const listeners = {};
  const markerTaps = [];
  let readyCount = 0;
  let panCount = 0;
  const naver = {};
  const api = load('src/components/NaverMapView.js', {
    react: view.react,
    'react-native': { Platform: { OS: 'web' }, View: 'View', StyleSheet: { create: value => value } },
    '../config/naverMap': { NAVER_MAP_CLIENT_ID: 'test', NAVER_MAP_DEFAULT_CENTER: { latitude: 37, longitude: 127 } },
    '../theme': { colors: {}, typography: {} },
  }, {
    naver,
    document: { createElement: () => ({}), head: { appendChild: script => scripts.push(script) }, getElementById: () => ({}) },
  });
  const first = api.preloadNaverMap();
  assert.equal(first, api.preloadNaverMap());
  const marker = { latitude: 37.52, longitude: 127.13 };
  const wrapper = api.NaverMapView({ center: { latitude: 37, longitude: 127 },
    markers: [marker], onMarkerPress: position => markerTaps.push(position), onReady: () => readyCount++,
    onMapPan: () => panCount++ });
  view.render(wrapper.type, wrapper.props);
  view.flushEffects();
  view.render(wrapper.type, { ...wrapper.props, center: { latitude: 37.5, longitude: 127.1 } });
  naver.maps = {
    LatLng: class { constructor(latitude, longitude) { this.latitude = latitude; this.longitude = longitude; } },
    Map: class { constructor(element, options) { centers.push(options.center); } },
    Marker: class {},
    Event: { addListener: (target, event, callback) => {
      listeners[target instanceof naver.maps.Marker ? 'markerClick' : event] = callback;
      return {};
    } },
  };
  scripts[0].onload();
  await first;
  await new Promise(setImmediate);
  assert.equal(scripts.length, 1);
  assert.equal(centers[0].latitude, 37.5);
  assert.equal(panCount, 0);
  listeners.dragstart();
  assert.equal(panCount, 1);
  assert.equal(readyCount, 0);
  listeners.tilesloaded();
  assert.equal(readyCount, 1);
  listeners.tilesloaded();
  assert.equal(readyCount, 1);
  listeners.markerClick();
  assert.equal(markerTaps[0].latitude, marker.latitude);
  assert.equal(markerTaps[0].longitude, marker.longitude);
});

test('the web location dot loads with the map, updates in place and is removed separately from pins', async () => {
  const view = renderer();
  const markers = [];
  const naver = { maps: {
    LatLng: class { constructor(latitude, longitude) { Object.assign(this, { latitude, longitude }); } },
    Map: class {},
    Point: class {},
    Marker: class {
      constructor(options) { this.options = options; markers.push(this); }
      setPosition(position) { this.position = position; }
      setMap(map) { this.map = map; }
    },
    Event: { addListener: () => ({}), removeListener: () => {} },
  } };
  const api = load('src/components/NaverMapView.js', {
    react: view.react,
    'react-native': { Platform: { OS: 'web' }, View: 'View', StyleSheet: { create: value => value } },
    '../config/naverMap': { NAVER_MAP_DEFAULT_CENTER: { latitude: 37, longitude: 127 } },
    '../theme': { colors: {}, typography: {} },
  }, { naver, document: { getElementById: () => ({}) } });
  const wrapper = api.NaverMapView({
    markers: [{ latitude: 37.5, longitude: 127 }],
    currentLocation: { latitude: 37.7, longitude: 127.1 },
  });
  view.render(wrapper.type, wrapper.props);
  view.flushEffects();
  await new Promise(setImmediate);
  const [dot, pin] = markers;
  assert.equal(dot.options.clickable, false);
  assert.equal(dot.options.position.latitude, 37.7);
  assert.equal(pin.options.position.latitude, 37.5);

  view.render(wrapper.type, { ...wrapper.props, currentLocation: { latitude: 37.8, longitude: 127.2 } });
  view.flushEffects();
  assert.equal(dot.position.latitude, 37.8);
  view.render(wrapper.type, { ...wrapper.props, currentLocation: null });
  view.flushEffects();
  assert.equal(dot.map, null);
  assert.equal(pin.map, undefined);
  assert.equal(markers.length, 2);
});


test('continuous typing and deletion search once per second without resetting the timer; clearing cancels and map movement never searches', async () => {
  const calls = [];
  const f = locationFixture({}, {
    '../../../api/address/search': { searchAddresses: async request => { calls.push(request); return []; } },
  });
  f.render(); f.view.flushEffects();
  const type = value => { find(f.render(), 'TextInput').props.onChangeText(value); f.render(); f.view.flushEffects(); };
  type('Seoul');
  const first = f.timers.findLast(timer => timer.delay === 1000);
  assert.ok(first); assert.equal(calls.length, 0);
  type('Seou');
  assert.notEqual(first.cancelled, true);
  const deletion = f.timers.findLast(timer => timer.delay === 1000);
  assert.equal(deletion, first);
  await deletion.callback();
  assert.equal(calls.length, 1); assert.equal(calls[0].keyword, 'Seou');
  const secondWindow = f.timers.findLast(timer => timer.delay === 1000);
  find(f.render(), 'NaverMapView').props.onCameraIdle({ latitude: 37.6, longitude: 127.2, zoom: 12 });
  f.render(); f.view.flushEffects();
  assert.equal(f.timers.findLast(timer => timer.delay === 1000), secondWindow);
  assert.equal(calls.length, 1);
  type('Seoul');
  type('Seoul Station');
  assert.equal(f.timers.findLast(timer => timer.delay === 1000), secondWindow);
  await secondWindow.callback();
  assert.equal(calls.length, 2); assert.equal(calls[1].keyword, 'Seoul Station');
  type('Seoul ');
  const pending = f.timers.findLast(timer => timer.delay === 1000);
  type('');
  assert.equal(pending.cancelled, true);
  await pending.callback();
  assert.equal(calls.length, 2);
});

test('placing a pin searches immediately after geocoding and cancels pending keyword and earlier pin requests', async () => {
  const calls = [];
  const f = locationFixture({}, {
    '../../../api/address/search': { searchAddresses: async request => { calls.push(request); return []; } },
    '../../../components/reverseGeocode': {
      reverseGeocode: async coordinate => ({ roadAddress: 'Pin address', ...coordinate }),
    },
  });
  f.render(); f.view.flushEffects();
  find(f.render(), 'TextInput').props.onChangeText('pending');
  f.render(); f.view.flushEffects();
  const pending = f.timers.findLast(timer => timer.delay === 1000);
  await find(f.render(), 'NaverMapView').props.onMapPress({ latitude: 37.6, longitude: 127.1 });
  assert.equal(calls.length, 1); assert.equal(calls[0].keyword, 'Pin address');
  await pending.callback(); assert.equal(calls.length, 1);
  await find(f.render(), 'NaverMapView').props.onMapPress({ latitude: 37.7, longitude: 127.2 });
  assert.equal(calls.length, 2); assert.equal(calls[0].signal.aborted, true);
  find(f.render(), 'TextInput').props.onChangeText('new keyword');
  assert.equal(calls[1].signal.aborted, true);
});


test('an older pin geocode cannot start a search after a newer pin was selected', async () => {
  const geocodes = [], calls = [];
  const f = locationFixture({}, {
    '../../../api/address/search': { searchAddresses: async request => { calls.push(request); return []; } },
    '../../../components/reverseGeocode': {
      reverseGeocode: coordinate => new Promise(resolve => geocodes.push({ coordinate, resolve })),
    },
  });
  f.render(); f.view.flushEffects();
  const older = find(f.render(), 'NaverMapView').props.onMapPress({ latitude: 37.6, longitude: 127.1 });
  const newer = find(f.render(), 'NaverMapView').props.onMapPress({ latitude: 37.7, longitude: 127.2 });
  geocodes[1].resolve({ roadAddress: 'New pin' }); await newer;
  geocodes[0].resolve({ roadAddress: 'Old pin' }); await older;
  assert.equal(calls.length, 1); assert.equal(calls[0].keyword, 'New pin');
});

test('web pin geocoding loads the map SDK and uses road addresses with a parcel address fallback', async () => {
  let preloads = 0, request, nextAddress = { roadAddress: 'Road address', jibunAddress: 'Parcel address' };
  const web = load('src/components/reverseGeocode.web.js', {
    '../utils/roadAddress': load('src/utils/roadAddress.js', {}),
    './NaverMapView': { preloadNaverMap: async () => { preloads++; } },
  }, { naver: { maps: {
    LatLng: class { constructor(latitude, longitude) { this.latitude = latitude; this.longitude = longitude; } },
    Service: {
      Status: { OK: 'OK' }, OrderType: { ROAD_ADDR: 'roadaddr', ADDR: 'addr' },
      reverseGeocode: (options, callback) => { request = options; callback('OK', { v2: { address: nextAddress } }); },
    },
  } } });
  const road = await web.reverseGeocode({ latitude: 37.5, longitude: 127.1 });
  assert.equal(preloads, 1); assert.equal(road.roadAddress, 'Road address');
  assert.equal(request.coords.latitude, 37.5); assert.equal(request.orders, 'roadaddr,addr');
  nextAddress = { jibunAddress: 'Parcel address' };
  assert.equal((await web.reverseGeocode({ latitude: 37.5, longitude: 127.1 })).address, 'Parcel address');
  nextAddress = {};
  await assert.rejects(web.reverseGeocode({ latitude: 37.5, longitude: 127.1 }));
  const beforeInvalid = preloads;
  await assert.rejects(web.reverseGeocode({ latitude: NaN, longitude: 127.1 }));
  assert.equal(preloads, beforeInvalid);
});


test('map keyword search postpones unfinished Korean at each tick and pin selection cancels that waiting search', async () => {
  const calls = [];
  const f = locationFixture({}, {
    '../../../api/address/search': { searchAddresses: async request => { calls.push(request); return []; } },
    '../../../components/reverseGeocode': {
      reverseGeocode: async () => ({ roadAddress: '\uc11c\uc6b8' }),
    },
  });
  f.render(); f.view.flushEffects();
  const type = value => { find(f.render(), 'TextInput').props.onChangeText(value); f.render(); f.view.flushEffects(); };
  const tick = () => f.timers.findLast(timer => timer.delay === 1000);
  type('\u3131'); await tick().callback(); assert.equal(calls.length, 0);
  const waiting = tick(); type('\u3131\u314f'); assert.equal(tick(), waiting);
  await waiting.callback(); assert.equal(calls.length, 0);
  type('\uac00'); await tick().callback(); assert.equal(calls.length, 1); assert.equal(calls[0].keyword, '\uac00');
  type('\u3134'); await tick().callback(); assert.equal(calls.length, 1);
  const deferred = tick();
  await find(f.render(), 'NaverMapView').props.onMapPress({ latitude: 37.6, longitude: 127.1 });
  assert.equal(calls.length, 2); assert.equal(calls[1].keyword, '\uc11c\uc6b8');
  assert.equal(deferred.cancelled, true); await deferred.callback(); assert.equal(calls.length, 2);
});


test('address management defers incomplete Korean before calling the search API', async () => {
  const view = renderer(), timers = [], calls = [];
  const timerGlobals = {
    setTimeout: (callback, delay) => { const timer = { callback, delay }; timers.push(timer); return timer; },
    clearTimeout: timer => { if (timer) timer.cancelled = true; },
  };
  const searchMock = { searchAddresses: async request => { calls.push(request); return []; } };
  const searchHook = load('src/hooks/useAddressSearch.js', {
    react: view.react,
    '../api/address/search': searchMock,
    '../utils/throttledTask': load('src/utils/throttledTask.js', {}, timerGlobals),
    '../utils/searchKeyword': load('src/utils/searchKeyword.js', {}),
  });
  const api = load('src/screens/AddressManagementScreen.js', {
    '../hooks/useAddressSearch': searchHook,
    react: view.react,
    'react-native': {
      View: 'View', Text: 'Text', TextInput: 'TextInput', Pressable: 'Pressable', ScrollView: 'ScrollView',
      StyleSheet: { create: value => value }, Platform: { OS: 'web', select: value => value.web ?? value.default },
    },
    '../theme': { colors: {}, typography: {}, layout: {} },
    '../utils/throttledTask': load('src/utils/throttledTask.js', {}, timerGlobals),
    '../utils/searchKeyword': load('src/utils/searchKeyword.js', {}),
    '../api/address/search': { searchAddresses: async request => { calls.push(request); return []; } },
  }, timerGlobals, ['AddressSearchScreen']);
  const render = () => view.render(api.AddressSearchScreen, {});
  render(); view.flushEffects();
  const type = value => { find(render(), 'TextInput').props.onChangeText(value); render(); view.flushEffects(); };
  const tick = () => timers.findLast(timer => timer.delay === 1000);
  type('\u3131'); await tick().callback(); assert.equal(calls.length, 0);
  const waiting = tick(); type('\uac00'); assert.equal(tick(), waiting);
  await waiting.callback(); assert.equal(calls.length, 1); assert.equal(calls[0].keyword, '\uac00');
});

test('native preloadNaverMap caches the native map module once across renders', async () => {
  const view = renderer();
  let requireCount = 0;
  const nativeModule = { NaverMapView: 'NativeMap', NaverMapMarkerOverlay: 'Marker' };
  const exports = {};
  const { code } = babel.transformSync(fs.readFileSync(path.join(__dirname, '..', 'src/components/NaverMapView.js'), 'utf8'), {
    configFile: false, babelrc: false,
    plugins: ['@babel/plugin-transform-modules-commonjs', '@babel/plugin-transform-react-jsx'],
  });
  vm.runInNewContext(code, {
    exports,
    require(name) {
      if (name === 'react') return view.react;
      if (name === 'react-native') return { Platform: { OS: 'android' }, View: 'View', StyleSheet: { create: value => value } };
      if (name === 'expo') return { isRunningInExpoGo: () => false };
      if (name === '@mj-studio/react-native-naver-map') { requireCount += 1; return nativeModule; }
      if (name === '../config/naverMap') return { NAVER_MAP_CLIENT_ID: 'test', NAVER_MAP_DEFAULT_CENTER: { latitude: 37, longitude: 127 } };
      if (name === '../theme') return { colors: {}, typography: {} };
      return {};
    },
  });

  await exports.preloadNaverMap();
  await exports.preloadNaverMap();
  assert.equal(requireCount, 1);
  const onReady = () => {};
  const first = exports.NaverMapView({ center: { latitude: 37.5, longitude: 127 }, onReady });
  const nativeMap = view.render(first.type, first.props);
  assert.equal(nativeMap.props.onMapLoaded, onReady);
  const second = exports.NaverMapView({ center: { latitude: 37.6, longitude: 127.1 } });
  view.render(second.type, second.props);
  assert.equal(requireCount, 1);
});

test('Expo Go shows a map fallback and dismisses the loading overlay', async () => {
  const view = renderer();
  let nativeImports = 0;
  const map = load('src/components/NaverMapView.js', {
    react: view.react,
    'react-native': { Platform: { OS: 'ios' }, View: 'View', Text: 'Text', StyleSheet: { create: value => value } },
    expo: { isRunningInExpoGo: () => true },
    '../config/naverMap': { NAVER_MAP_DEFAULT_CENTER: { latitude: 37, longitude: 127 } },
    '../theme': { colors: {}, typography: {} },
    get '@mj-studio/react-native-naver-map'() { nativeImports++; return {}; },
  });
  await map.preloadNaverMap();

  const errors = [];
  const fallback = map.NaverMapView({ onError: error => errors.push(error.message) });
  const tree = view.render(fallback.type, fallback.props);
  view.flushEffects();

  assert.match(tree.children[0].children[0].children[0], /ON-ETA 개발 빌드/);
  assert.equal(errors.length, 1);
  assert.equal(nativeImports, 0);
});

test('kept-alive map pauses location when hidden and resets search state without reloading map on destination reentry', async () => {
  let flushes = 0;
  const view = renderer();
  const watches = [];
  const api = load('src/screens/home/custom-alarm/ScheduleAlarmAddScreen.js', {
    react: view.react,
    'react-native': {
      View: 'View', Text: 'Text', TextInput: 'TextInput', Pressable: 'Pressable', ScrollView: 'ScrollView',
      Modal: 'Modal',
      Animated: { Value: class {}, View: 'AnimatedView' },
      AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
      PanResponder: { create: () => ({ panHandlers: {} }) },
      Platform: { OS: 'android', select: options => options.android ?? options.default },
      StyleSheet: { create: value => value }, useWindowDimensions: () => ({ height: 800 }),
    },
    '../../../components/NaverMapView': { NaverMapView: 'NaverMapView' },
    '@react-native-async-storage/async-storage': { getItem: async () => 'accepted' },
    '../../../components': { LocationToggleButton: 'LocationToggleButton' },
    '../../../components/MapLoadingOverlay': { MapLoadingOverlay: 'MapLoadingOverlay' },
    '../../../config/naverMap': { NAVER_MAP_DEFAULT_CENTER: { latitude: 37.5563, longitude: 126.922 } },
    '../../../utils/locationError': load('src/utils/locationError.js', {}),
    '../../../utils/mapCenterCache': {
      readCachedMapCenter: () => ({ latitude: 37.5, longitude: 127 }),
      rememberMapCenter: () => {},
      flushCachedMapCenter: () => { flushes += 1; },
    },
    '../../../utils/roadAddress': load('src/utils/roadAddress.js', {}),
    '../../../utils/throttledTask': load('src/utils/throttledTask.js', {}),
    '../../../utils/searchKeyword': load('src/utils/searchKeyword.js', {}),
    '../../../components/reverseGeocode': {
      watchCurrentCoordinate: (onCoordinate, onError) => {
        const watch = { onCoordinate, onError, stopped: false };
        watches.push(watch);
        return () => { watch.stopped = true; };
      },
    },
    '../../../theme': { colors: {}, typography: {}, layout: {} },
  });

  let props = { activePlaceType: 'origin', isVisible: true, resetSessionKey: 1, selectionMode: true };
  const render = (next = {}) => { props = { ...props, ...next }; return view.render(api.ScheduleRouteMapStep, props); };

  const initial = render();
  view.flushEffects();
  find(initial, 'NaverMapView').props.onReady();
  assert.equal(find(render(), 'MapLoadingOverlay'), undefined);
  assert.equal(find(render(), 'TextInput').props.placeholder, '출발지 장소명 또는 건물명으로 검색');

  await find(render(), 'LocationToggleButton').props.onPress();
  render(); view.flushEffects();
  assert.equal(watches.length, 1);
  assert.equal(watches[0].stopped, false);
  find(render(), 'TextInput').props.onChangeText('강남역');

  // Hide map while returning to routeSetup -> stops GPS watch and flushes cached center.
  render({ isVisible: false }); view.flushEffects();
  assert.equal(watches[0].stopped, true);
  assert.ok(flushes >= 1);

  // Reopen for destination -> updates placeholder, clears keyword/location, and never re-shows loading overlay.
  render({ activePlaceType: 'destination', isVisible: true, resetSessionKey: 2 }); view.flushEffects();
  const reopened = render();
  assert.equal(find(reopened, 'MapLoadingOverlay'), undefined);
  assert.equal(find(reopened, 'TextInput').props.placeholder, '도착지 장소명 또는 건물명으로 검색');
  assert.equal(find(reopened, 'TextInput').props.value, '');
  assert.equal(find(reopened, 'LocationToggleButton').props.enabled, false);
  // Effect order must prevent starting a stray GPS watch during destination reset.
  assert.equal(watches.length, 1);
});

test('ScheduleAlarmAddScreen keeps map alive across routeSetup <-> route and unmounts it on routeResult or form', () => {
  const view = renderer();
  const api = load('src/screens/home/custom-alarm/ScheduleAlarmAddScreen.js', {
    react: view.react,
    'react-native': {
      View: 'View', Text: 'Text', TextInput: 'TextInput', Pressable: 'Pressable', ScrollView: 'ScrollView',
      Modal: 'Modal',
      Animated: { Value: class {}, View: 'AnimatedView' },
      AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
      PanResponder: { create: () => ({ panHandlers: {} }) },
      Platform: { OS: 'android', select: options => options.android ?? options.default },
      StyleSheet: { create: value => value }, useWindowDimensions: () => ({ height: 800 }),
    },
    '../../../components/ScreenTransition': { ScreenTransition: 'ScreenTransition' },
    '../../../components/NaverMapView': { NaverMapView: 'NaverMapView', preloadNaverMap: async () => {} },
    '../../../utils/mapCenterCache': { loadCachedMapCenter: async () => null },
    '../../../utils/routeSetupPlaces': {
      getRouteSetupPlaces: () => ({
        origin: { label: '출발지', x: 126.9, y: 37.5 },
        destination: { label: '도착지', x: 127.0, y: 37.6 },
      }),
    },
    '../../../hooks/useAndroidBackPress': { useAndroidBackPress() {} },
    '../../../theme': { colors: {}, typography: {}, layout: {} },
  });

  const renderParent = () => view.render(api.ScheduleAlarmAddScreen, { initialStep: 'routeSetup' });
  const findByType = (tree, type) => {
    if (!tree || typeof tree !== 'object') return undefined;
    if (tree.type === type) return tree;
    for (const child of (Array.isArray(tree) ? tree : tree.children ?? [])) {
      const hit = findByType(child, type);
      if (hit) return hit;
    }
  };

  // Before opening map, ScheduleRouteMapStep is not mounted.
  const initialSetup = renderParent();
  view.flushEffects();
  assert.equal(findByType(initialSetup, api.ScheduleRouteMapStep), undefined);

  // Open map for origin.
  const setupStep = initialSetup.children[0];
  setupStep.props.onPlacePress('origin');
  const routeOrigin = renderParent();
  view.flushEffects();
  const originMap = findByType(routeOrigin, api.ScheduleRouteMapStep);
  assert.ok(originMap);
  assert.equal(originMap.props.isVisible, true);
  assert.equal(originMap.props.activePlaceType, 'origin');
  assert.equal(originMap.props.resetSessionKey, 1);

  // Select origin -> returns to routeSetup while keeping map mounted & hidden.
  originMap.props.onPlaceSelect('origin', { label: '서울역', x: 126.97, y: 37.55 });
  const backToSetup = renderParent();
  view.flushEffects();
  const hiddenMap = findByType(backToSetup, api.ScheduleRouteMapStep);
  assert.ok(hiddenMap);
  assert.equal(hiddenMap.props.isVisible, false);
  assert.equal(backToSetup.children[0].props.pointerEvents, 'none');
  assert.equal(backToSetup.children[0].props.style.display, 'none');

  // Open map for destination -> increments resetSessionKey and makes map visible again.
  backToSetup.children[1].props.onPlacePress('destination');
  const routeDest = renderParent();
  view.flushEffects();
  const destMap = findByType(routeDest, api.ScheduleRouteMapStep);
  assert.ok(destMap);
  assert.equal(destMap.props.isVisible, true);
  assert.equal(destMap.props.activePlaceType, 'destination');
  assert.equal(destMap.props.resetSessionKey, 2);

  // Leave route flow to routeResult -> unmounts kept-alive map and resets hasOpenedRouteMap.
  destMap.props.onPlaceSelect('destination', { label: '강남역', x: 127.02, y: 37.49 });
  const setupBeforeResult = renderParent(); view.flushEffects();
  setupBeforeResult.children[1].props.onNextPress();
  const resultTree = renderParent(); view.flushEffects();
  assert.equal(findByType(resultTree, api.ScheduleRouteMapStep), undefined);

  // Going back from routeResult -> routeSetup should NOT mount a hidden map until user opens it again.
  resultTree.children[0].props.onBackPress();
  const returnedSetup = renderParent(); view.flushEffects();
  assert.equal(findByType(returnedSetup, api.ScheduleRouteMapStep), undefined);
});

test('address registration opens a map where tapping a pin or searching selects coordinates and address', async () => {
  const view = renderer(), timers = [], watches = [];
  const timerGlobals = {
    setTimeout: (callback, delay) => { const timer = { callback, delay }; timers.push(timer); return timer; },
    clearTimeout: timer => { if (timer) timer.cancelled = true; },
  };
  const searchMock = {
    searchAddresses: async ({ keyword }) => keyword === '서울 중구 세종대로 110'
      ? [{ name: '서울시청', address: '서울 중구 세종대로 110', x: 126.9784, y: 37.5666 }]
      : [{ name: '강남역', roadAddress: '서울 강남구 강남대로 396', address: '서울 강남구 강남대로 396', x: 127.0276, y: 37.4979 }],
  };
  const searchHook = load('src/hooks/useAddressSearch.js', {
    react: view.react,
    '../api/address/search': searchMock,
    '../utils/throttledTask': load('src/utils/throttledTask.js', {}, timerGlobals),
    '../utils/searchKeyword': load('src/utils/searchKeyword.js', {}),
  });
  const api = load('src/screens/AddressManagementScreen.js', {
    '../hooks/useAddressSearch': searchHook,
    '../api/address/search': searchMock,
    react: view.react,
    'react-native': {
      View: 'View', Text: 'Text', TextInput: 'TextInput', Pressable: 'Pressable', ScrollView: 'ScrollView',
      Modal: 'Modal',
      AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
      StyleSheet: { create: value => value },
      Platform: { OS: 'android', select: value => value.android ?? value.default },
    },
    '@react-native-async-storage/async-storage': { getItem: async () => 'accepted', setItem: async () => {} },
    '../components': { Header: 'Header', LocationToggleButton: 'LocationToggleButton' },
    '../components/NaverMapView': { NaverMapView: 'NaverMapView', preloadNaverMap: async () => {} },
    '../components/MapLoadingOverlay': { MapLoadingOverlay: 'MapLoadingOverlay' },
    '../components/reverseGeocode': {
      reverseGeocode: async () => ({ roadAddress: '서울특별시 중구 세종대로 110' }),
      watchCurrentCoordinate: (onCoordinate, onError) => {
        const watch = { onCoordinate, onError, stopped: false };
        watches.push(watch);
        return () => { watch.stopped = true; };
      },
    },
    '../config/naverMap': { NAVER_MAP_DEFAULT_CENTER: { latitude: 37.5563, longitude: 126.922 } },
    '../utils/locationError': load('src/utils/locationError.js', {}),
    '../utils/mapCenterCache': {
      readCachedMapCenter: () => null, rememberMapCenter: () => {}, flushCachedMapCenter: () => {},
    },
    '../utils/roadAddress': load('src/utils/roadAddress.js', {}),
    '../theme': { colors: {}, typography: {}, layout: {} },
  }, timerGlobals, ['AddressSearchScreen']);

  let picked = null;
  const render = () => view.render(api.AddressSearchScreen, { onResultPress: result => { picked = result; } });
  const initial = render();
  view.flushEffects();
  assert.ok(find(initial, 'NaverMapView'));
  assert.ok(find(initial, 'LocationToggleButton'));

  // Current location toggles and centers map.
  await find(render(), 'LocationToggleButton').props.onPress();
  render(); view.flushEffects();
  assert.equal(watches.length, 1);
  watches[0].onCoordinate({ latitude: 37.51, longitude: 127.01 });
  assert.equal(find(render(), 'NaverMapView').props.center.latitude, 37.51);

  // Tapping on the map resolves address + business and confirms via "이 위치로 선택".
  await find(render(), 'NaverMapView').props.onMapPress({ latitude: 37.5666, longitude: 126.9784 });
  const pinnedTree = render();
  assert.ok(textContent(pinnedTree).includes('서울시청'));
  findButton(pinnedTree, '이 위치로 선택').props.onPress();
  assert.equal(picked.name, '서울시청');
  assert.equal(picked.address, '서울 중구 세종대로 110');
  assert.equal(picked.x, 126.9784);
  assert.equal(picked.y, 37.5666);

  // Typing a keyword searches and moves the map center to the first search result.
  find(render(), 'TextInput').props.onChangeText('강남역');
  render(); view.flushEffects();
  await timers.findLast(timer => timer.delay === 1000).callback();
  render(); view.flushEffects();
  assert.equal(find(render(), 'NaverMapView').props.center.latitude, 37.4979);
  assert.equal(find(render(), 'NaverMapView').props.markers.length, 1);

  view.unmount();
  assert.equal(watches[0].stopped, true);
});

test('WebNaverMapView triggers Naver Map resize when hidden container becomes visible and disconnects observer on unmount', async () => {
  const view = renderer();
  const triggered = [];
  let observerCallback;
  let observedTarget;
  let disconnected = false;
  const mapElement = { innerHTML: '' };
  const maps = {
    LatLng: class { constructor(lat, lng) { this.lat = () => lat; this.lng = () => lng; } },
    Point: class { constructor(x, y) { this.x = x; this.y = y; } },
    Map: class { constructor(el) { this.el = el; } getCenter() { return new maps.LatLng(37.5, 127.0); } setCenter() {} setZoom() {} },
    Marker: class { setMap() {} setPosition() {} },
    Event: {
      addListener: () => ({}),
      removeListener: () => {},
      trigger: (target, name) => triggered.push({ target, name }),
    },
  };

  const api = load('src/components/NaverMapView.js', {
    react: view.react,
    'react-native': {
      Platform: { OS: 'web' },
      StyleSheet: { create: value => value, absoluteFillObject: {} },
      Text: 'Text',
      View: 'View',
    },
    '../config/naverMap': { NAVER_MAP_CLIENT_ID: 'client', NAVER_MAP_DEFAULT_CENTER: { latitude: 37.5, longitude: 127.0 } },
    '../theme': { colors: {}, typography: {} },
  }, {
    document: { getElementById: () => mapElement, createElement: () => ({}), head: { appendChild() {} } },
    naver: { maps },
    ResizeObserver: class {
      constructor(cb) { observerCallback = cb; }
      observe(el) { observedTarget = el; }
      disconnect() { disconnected = true; }
    },
  }, ['WebNaverMapView']);

  view.render(api.WebNaverMapView, { center: { latitude: 37.5, longitude: 127.0 }, clientId: 'client', level: 15 });
  view.flushEffects();
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(observedTarget, mapElement);
  observerCallback([{ contentRect: { width: 0, height: 0 } }]);
  assert.equal(triggered.length, 0);
  observerCallback([{ contentRect: { width: 390, height: 700 } }]);
  assert.equal(triggered.length, 1);
  assert.equal(triggered[0].name, 'resize');

  view.unmount();
  assert.equal(disconnected, true);
});

test('pin lookup makes a single search request, auto-expands sheet, and shows scrollbar only for 4+ places', async () => {
  const springCalls = [];
  const animatedValues = [];
  const view = renderer();
  const roadAddress = '서울특별시 마포구 와우산로 94';
  const jibunAddress = '서울특별시 마포구 상수동 72-1';
  let scenario = 'fourItems';
  const requests = [];

  const api = load('src/screens/home/custom-alarm/ScheduleAlarmAddScreen.js', {
    react: view.react,
    'react-native': {
      View: 'View', Text: 'Text', TextInput: 'TextInput', Pressable: 'Pressable', ScrollView: 'ScrollView',
      Modal: 'Modal',
      Animated: {
        Value: class {
          constructor(v) { this.value = v; this.history = [v]; animatedValues.push(this); }
          setValue(v) { this.value = v; this.history.push(v); }
        },
        spring: (target, config) => {
          springCalls.push({ target, toValue: config.toValue });
          return { start: () => { target.setValue(config.toValue); } };
        },
        View: 'AnimatedView',
      },
      AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
      PanResponder: { create: () => ({ panHandlers: {} }) },
      Platform: { OS: 'android', select: options => options.android ?? options.default },
      StyleSheet: { create: value => value },
      useWindowDimensions: () => ({ height: 640 }),
    },
    '../../../components/NaverMapView': { NaverMapView: 'NaverMapView' },
    '@react-native-async-storage/async-storage': { getItem: async () => 'accepted' },
    '../../../components': { LocationToggleButton: 'LocationToggleButton' },
    '../../../components/MapLoadingOverlay': { MapLoadingOverlay: 'MapLoadingOverlay' },
    '../../../config/naverMap': { NAVER_MAP_DEFAULT_CENTER: { latitude: 37.5563, longitude: 126.922 } },
    '../../../utils/locationError': load('src/utils/locationError.js', {}),
    '../../../utils/mapCenterCache': {
      readCachedMapCenter: () => null, rememberMapCenter: () => {}, flushCachedMapCenter: () => {},
    },
    '../../../utils/roadAddress': load('src/utils/roadAddress.js', {}),
    '../../../utils/throttledTask': load('src/utils/throttledTask.js', {}),
    '../../../utils/searchKeyword': load('src/utils/searchKeyword.js', {}),
    '../../../components/reverseGeocode': {
      reverseGeocode: async () => ({ roadAddress, jibunAddress }),
      watchCurrentCoordinate: () => () => {},
    },
    '../../../api/address/search': {
      searchAddresses: async ({ keyword }) => {
        requests.push(keyword);
        if (scenario === 'fourItems') {
          return [
            { name: '업체 1', address: jibunAddress, x: 126.9249, y: 37.5515 },
            { name: '업체 2', address: jibunAddress, x: 126.9249, y: 37.5515 },
            { name: '업체 3', address: jibunAddress, x: 126.9249, y: 37.5515 },
            { name: '업체 4', address: jibunAddress, x: 126.9249, y: 37.5515 },
          ];
        }
        return [
          { name: '가게 A', address: roadAddress, x: 126.9249, y: 37.5515 },
          { name: '가게 B', address: roadAddress, x: 126.9249, y: 37.5515 },
          { name: '가게 C', address: roadAddress, x: 126.9249, y: 37.5515 },
        ];
      },
    },
    '../../../theme': { colors: {}, typography: {}, layout: {} },
  });

  const render = () => view.render(api.ScheduleRouteMapStep, { selectionMode: true });
  const findByTestId = (tree, id) => {
    if (!tree || typeof tree !== 'object') return undefined;
    if (tree.props?.testID === id) return tree;
    for (const child of (Array.isArray(tree) ? tree : tree.children ?? [])) {
      const hit = findByTestId(child, id);
      if (hit) return hit;
    }
  };

  // 1) 4 businesses -> single search call, slides sheet up, and renders scrollbar.
  await find(render(), 'NaverMapView').props.onMapPress({ latitude: 37.5515, longitude: 126.9249 });
  const fourTree = render();
  const fourText = textContent(fourTree);
  assert.equal(requests.length, 1);
  assert.equal(requests[0], '서울 마포구 와우산로 94');
  assert.ok(fourText.includes('업체 1') && fourText.includes('업체 4'));
  assert.equal(springCalls.length, 1);
  assert.equal(springCalls[0].toValue, 0);
  assert.equal(animatedValues[0].value, 0);
  const scrollbar = findByTestId(fourTree, 'pin-selection-scrollbar');
  assert.ok(scrollbar, '4+ businesses must show a visible scrollbar');
  const scrollView = find(fourTree, 'ScrollView');
  assert.equal(scrollView.props.scrollEnabled, true);
  scrollView.props.onScroll({ nativeEvent: { contentOffset: { y: 64 } } });
  const scrolledBar = findByTestId(render(), 'pin-selection-scrollbar');
  assert.ok(scrolledBar.children[0].props.style[1].transform[0].translateY > 0);

  // 2) Exactly 3 businesses -> single search call, all 3 fit cleanly without scrollbar.
  scenario = 'threeItems';
  await find(render(), 'NaverMapView').props.onMapPress({ latitude: 37.5515, longitude: 126.9249 });
  const threeTree = render();
  assert.equal(requests.length, 2);
  assert.ok(textContent(threeTree).includes('가게 A') && textContent(threeTree).includes('가게 C'));
  assert.equal(findByTestId(threeTree, 'pin-selection-scrollbar'), undefined);
  assert.equal(find(threeTree, 'ScrollView').props.scrollEnabled, false);
});

test('pin bottom sheet stays hidden without loading text until lookup completes in both route and address maps', async () => {
  // 1) ScheduleRouteMapStep (selectionMode)
  let resolveReverse;
  const routeSpringCalls = [];
  const routeView = renderer();
  const routeApi = load('src/screens/home/custom-alarm/ScheduleAlarmAddScreen.js', {
    react: routeView.react,
    'react-native': {
      View: 'View', Text: 'Text', TextInput: 'TextInput', Pressable: 'Pressable', ScrollView: 'ScrollView',
      Modal: 'Modal',
      Animated: {
        Value: class { constructor(v) { this.value = v; } setValue(v) { this.value = v; } },
        spring: (target, config) => {
          routeSpringCalls.push({ target, toValue: config.toValue });
          return { start: () => { target.setValue(config.toValue); } };
        },
        View: 'AnimatedView',
      },
      AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
      PanResponder: { create: () => ({ panHandlers: {} }) },
      Platform: { OS: 'android', select: options => options.android ?? options.default },
      StyleSheet: { create: value => value },
      useWindowDimensions: () => ({ height: 800 }),
    },
    '../../../components/NaverMapView': { NaverMapView: 'NaverMapView' },
    '@react-native-async-storage/async-storage': { getItem: async () => 'accepted' },
    '../../../components': { LocationToggleButton: 'LocationToggleButton' },
    '../../../components/MapLoadingOverlay': { MapLoadingOverlay: 'MapLoadingOverlay' },
    '../../../config/naverMap': { NAVER_MAP_DEFAULT_CENTER: { latitude: 37.5563, longitude: 126.922 } },
    '../../../utils/locationError': load('src/utils/locationError.js', {}),
    '../../../utils/mapCenterCache': { readCachedMapCenter: () => null, rememberMapCenter: () => {}, flushCachedMapCenter: () => {} },
    '../../../utils/roadAddress': load('src/utils/roadAddress.js', {}),
    '../../../utils/throttledTask': load('src/utils/throttledTask.js', {}),
    '../../../utils/searchKeyword': load('src/utils/searchKeyword.js', {}),
    '../../../components/reverseGeocode': {
      reverseGeocode: () => new Promise(resolve => { resolveReverse = resolve; }),
      watchCurrentCoordinate: () => () => {},
    },
    '../../../api/address/search': {
      searchAddresses: async () => [{ name: '테스트 카페', address: '서울 중구 세종대로 110', x: 126.9784, y: 37.5666 }],
    },
    '../../../theme': { colors: {}, typography: {}, layout: {} },
  });

  const renderRoute = () => routeView.render(routeApi.ScheduleRouteMapStep, { selectionMode: true });
  const pendingRoute = find(renderRoute(), 'NaverMapView').props.onMapPress({ latitude: 37.5666, longitude: 126.9784 });
  const loadingRouteTree = renderRoute();
  assert.equal(find(loadingRouteTree, 'NaverMapView').props.markers[0].latitude, 37.5666);
  assert.equal(find(loadingRouteTree, 'AnimatedView'), undefined, 'route sheet must stay hidden while loading');
  assert.ok(!textContent(loadingRouteTree).includes('선택한 위치의 주소를 확인하고 있습니다'));
  assert.equal(routeSpringCalls.length, 0);

  resolveReverse({ roadAddress: '서울특별시 중구 세종대로 110' });
  await pendingRoute;
  const loadedRouteTree = renderRoute();
  assert.ok(find(loadedRouteTree, 'AnimatedView'));
  assert.ok(textContent(loadedRouteTree).includes('테스트 카페'));
  assert.equal(routeSpringCalls.length, 1);
  assert.equal(routeSpringCalls[0].toValue, 0);

  // 2) AddressSearchScreen
  let resolveAddressReverse;
  const addrSpringCalls = [];
  const addrView = renderer();
  const addrSearchMock = {
    searchAddresses: async () => [{ name: '서울시청', address: '서울 중구 세종대로 110', x: 126.9784, y: 37.5666 }],
  };
  const addrSearchHook = load('src/hooks/useAddressSearch.js', {
    react: addrView.react,
    '../api/address/search': addrSearchMock,
    '../utils/throttledTask': load('src/utils/throttledTask.js', {}),
    '../utils/searchKeyword': load('src/utils/searchKeyword.js', {}),
  });
  const addrApi = load('src/screens/AddressManagementScreen.js', {
    react: addrView.react,
    '../hooks/useAddressSearch': addrSearchHook,
    '../api/address/search': addrSearchMock,
    'react-native': {
      View: 'View', Text: 'Text', TextInput: 'TextInput', Pressable: 'Pressable', ScrollView: 'ScrollView',
      Modal: 'Modal',
      Animated: {
        Value: class { constructor(v) { this.value = v; } setValue(v) { this.value = v; } },
        spring: (target, config) => {
          addrSpringCalls.push({ target, toValue: config.toValue });
          return { start: () => { target.setValue(config.toValue); } };
        },
        View: 'AnimatedView',
      },
      AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
      StyleSheet: { create: value => value },
      Platform: { OS: 'android', select: value => value.android ?? value.default },
    },
    '@react-native-async-storage/async-storage': { getItem: async () => 'accepted', setItem: async () => {} },
    '../components': { Header: 'Header', LocationToggleButton: 'LocationToggleButton' },
    '../components/NaverMapView': { NaverMapView: 'NaverMapView', preloadNaverMap: async () => {} },
    '../components/MapLoadingOverlay': { MapLoadingOverlay: 'MapLoadingOverlay' },
    '../components/reverseGeocode': {
      reverseGeocode: () => new Promise(resolve => { resolveAddressReverse = resolve; }),
      watchCurrentCoordinate: () => () => {},
    },
    '../config/naverMap': { NAVER_MAP_DEFAULT_CENTER: { latitude: 37.5563, longitude: 126.922 } },
    '../utils/locationError': load('src/utils/locationError.js', {}),
    '../utils/mapCenterCache': { readCachedMapCenter: () => null, rememberMapCenter: () => {}, flushCachedMapCenter: () => {} },
    '../utils/roadAddress': load('src/utils/roadAddress.js', {}),
    '../theme': { colors: {}, typography: {}, layout: {} },
  }, {}, ['AddressSearchScreen']);

  const renderAddr = () => addrView.render(addrApi.AddressSearchScreen, {});
  const pendingAddr = find(renderAddr(), 'NaverMapView').props.onMapPress({ latitude: 37.5666, longitude: 126.9784 });
  const loadingAddrTree = renderAddr();
  assert.equal(find(loadingAddrTree, 'NaverMapView').props.markers[0].latitude, 37.5666);
  assert.equal(find(loadingAddrTree, 'AnimatedView'), undefined, 'address sheet must stay hidden while loading');
  assert.ok(!textContent(loadingAddrTree).includes('선택한 위치의 주소를 확인하고 있습니다'));
  assert.equal(addrSpringCalls.length, 0);

  resolveAddressReverse({ roadAddress: '서울특별시 중구 세종대로 110' });
  await pendingAddr;
  const loadedAddrTree = renderAddr();
  assert.ok(find(loadedAddrTree, 'AnimatedView'));
  assert.ok(textContent(loadedAddrTree).includes('서울시청'));
  assert.equal(addrSpringCalls.length, 1);
  assert.equal(addrSpringCalls[0].toValue, 0);
});

test('pin lookup uses reverse geocoding and a single search API call without retrying variants or filtering results', async () => {
  const requests = [];
  const f = locationFixture({ selectionMode: true }, {
    '../../../components/reverseGeocode': {
      reverseGeocode: async () => ({
        roadAddress: '서울특별시 마포구 와우산로 94',
        jibunAddress: '서울특별시 마포구 상수동 72-1',
      }),
    },
    '../../../api/address/search': {
      searchAddresses: async ({ keyword, fallbackToGeocodedAddress }) => {
        requests.push({ keyword, fallbackToGeocodedAddress });
        return [
          { name: '홍익대 본관 카페', address: '서울 마포구 상수동 72-2', x: 126.92495, y: 37.55152 },
          { name: '다른 건물 식당', address: '서울 마포구 와우산로 96', x: 126.92495, y: 37.55152 },
        ];
      },
    },
  });

  await find(f.render(), 'NaverMapView').props.onMapPress({ latitude: 37.5515, longitude: 126.9249 });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].keyword, '서울 마포구 와우산로 94');
  assert.equal(requests[0].fallbackToGeocodedAddress, false);
  const content = textContent(f.render());
  assert.ok(content.includes('홍익대 본관 카페'));
  assert.ok(content.includes('다른 건물 식당'));
});

test('WebNaverMapView preconnects Naver Map origins in browser environments and restores center after 0x0 to visible resize', async () => {
  const view = renderer();
  const appended = [];
  const triggered = [];
  const centered = [];
  let observerCallback;
  const mapElement = { innerHTML: '' };
  const maps = {
    LatLng: class { constructor(lat, lng) { this.lat = () => lat; this.lng = () => lng; this.latitude = lat; this.longitude = lng; } },
    Point: class { constructor(x, y) { this.x = x; this.y = y; } },
    Map: class {
      constructor(el) { this.el = el; }
      getCenter() { return new maps.LatLng(37.5, 127.0); }
      setCenter(pos) { centered.push({ latitude: pos.latitude, longitude: pos.longitude }); }
      setZoom() {}
    },
    Marker: class { setMap() {} setPosition() {} },
    Event: {
      addListener: () => ({}),
      removeListener: () => {},
      trigger: (target, name) => triggered.push({ target, name }),
    },
  };

  const api = load('src/components/NaverMapView.js', {
    react: view.react,
    'react-native': {
      Platform: { OS: 'web' },
      StyleSheet: { create: value => value, absoluteFillObject: {} },
      Text: 'Text',
      View: 'View',
    },
    '../config/naverMap': { NAVER_MAP_CLIENT_ID: 'client', NAVER_MAP_DEFAULT_CENTER: { latitude: 37.5, longitude: 127.0 } },
    '../theme': { colors: {}, typography: {} },
  }, {
    document: {
      querySelector: () => null,
      getElementById: () => mapElement,
      createElement: (tag) => ({ tag }),
      head: { appendChild: (el) => appended.push(el) },
    },
    naver: {},
    ResizeObserver: class {
      constructor(cb) { observerCallback = cb; }
      observe() {}
      disconnect() {}
    },
  }, ['WebNaverMapView']);

  const preloadPromise = api.preloadNaverMap();
  const links = appended.filter(el => el.tag === 'link');
  const script = appended.find(el => el.tag === 'script');
  assert.ok(links.some(l => l.rel === 'preconnect' && l.href === 'https://oapi.map.naver.com'));
  assert.ok(links.some(l => l.rel === 'preconnect' && l.href === 'https://nrbe.pstatic.net'));
  assert.ok(script);

  // Resolve script load with maps SDK
  const g = { maps };
  // Load a second WebNaverMapView instance with maps ready to test 0x0 -> visible center restore
  const api2 = load('src/components/NaverMapView.js', {
    react: view.react,
    'react-native': {
      Platform: { OS: 'web' },
      StyleSheet: { create: value => value, absoluteFillObject: {} },
      Text: 'Text',
      View: 'View',
    },
    '../config/naverMap': { NAVER_MAP_CLIENT_ID: 'client', NAVER_MAP_DEFAULT_CENTER: { latitude: 37.5, longitude: 127.0 } },
    '../theme': { colors: {}, typography: {} },
  }, {
    document: {
      querySelector: () => null,
      getElementById: () => mapElement,
      createElement: (tag) => ({ tag }),
      head: { appendChild() {} },
    },
    naver: g,
    ResizeObserver: class {
      constructor(cb) { observerCallback = cb; }
      observe() {}
      disconnect() {}
    },
  }, ['WebNaverMapView']);

  view.render(api2.WebNaverMapView, { center: { latitude: 37.55, longitude: 126.97 }, clientId: 'client', level: 15 });
  view.flushEffects();
  await Promise.resolve();
  await Promise.resolve();

  observerCallback([{ contentRect: { width: 0, height: 0 } }]);
  assert.equal(triggered.length, 0);
  observerCallback([{ contentRect: { width: 390, height: 700 } }]);
  assert.equal(triggered.length, 1);
  assert.equal(triggered[0].name, 'resize');
  assert.equal(centered.length, 1);
  assert.equal(centered[0].latitude, 37.55);
  assert.equal(centered[0].longitude, 126.97);
  // Prevent unhandled rejection from script never firing onload in mock
  script.onerror();
  await preloadPromise.catch(() => null);
});

test('AddressSearchScreen keeps map alive across hide/reopen, pauses GPS when hidden, and resets state without reloading map', async () => {
  const view = renderer();
  const watches = [];
  let flushes = 0;
  const searchMock = { searchAddresses: async () => [] };
  const searchHook = load('src/hooks/useAddressSearch.js', {
    react: view.react,
    '../api/address/search': searchMock,
    '../utils/throttledTask': load('src/utils/throttledTask.js', {}),
    '../utils/searchKeyword': load('src/utils/searchKeyword.js', {}),
  });
  const api = load('src/screens/AddressManagementScreen.js', {
    react: view.react,
    '../hooks/useAddressSearch': searchHook,
    '../api/address/search': searchMock,
    'react-native': {
      View: 'View', Text: 'Text', TextInput: 'TextInput', Pressable: 'Pressable', ScrollView: 'ScrollView',
      Modal: 'Modal',
      AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
      StyleSheet: { create: value => value },
      Platform: { OS: 'android', select: value => value.android ?? value.default },
    },
    '@react-native-async-storage/async-storage': { getItem: async () => 'accepted', setItem: async () => {} },
    '../components': { Header: 'Header', LocationToggleButton: 'LocationToggleButton' },
    '../components/NaverMapView': { NaverMapView: 'NaverMapView', preloadNaverMap: async () => {} },
    '../components/MapLoadingOverlay': { MapLoadingOverlay: 'MapLoadingOverlay' },
    '../components/reverseGeocode': {
      reverseGeocode: async () => ({ roadAddress: '서울 중구 세종대로 110' }),
      watchCurrentCoordinate: (onCoordinate, onError) => {
        const watch = { onCoordinate, onError, stopped: false };
        watches.push(watch);
        return () => { watch.stopped = true; };
      },
    },
    '../config/naverMap': { NAVER_MAP_DEFAULT_CENTER: { latitude: 37.5563, longitude: 126.922 } },
    '../utils/locationError': load('src/utils/locationError.js', {}),
    '../utils/mapCenterCache': {
      readCachedMapCenter: () => ({ latitude: 37.5, longitude: 127.0 }),
      rememberMapCenter: () => {},
      flushCachedMapCenter: () => { flushes += 1; },
    },
    '../utils/roadAddress': load('src/utils/roadAddress.js', {}),
    '../theme': { colors: {}, typography: {}, layout: {} },
  }, {}, ['AddressSearchScreen']);

  let props = { isVisible: true, resetSessionKey: 1, title: '주소 등록' };
  const render = (next = {}) => { props = { ...props, ...next }; return view.render(api.AddressSearchScreen, props); };

  const initial = render();
  view.flushEffects();
  find(initial, 'NaverMapView').props.onReady();
  assert.equal(find(render(), 'MapLoadingOverlay'), undefined);

  await find(render(), 'LocationToggleButton').props.onPress();
  render(); view.flushEffects();
  assert.equal(watches.length, 1);
  assert.equal(watches[0].stopped, false);
  find(render(), 'TextInput').props.onChangeText('강남역');

  // Hide when navigating to detail/edit -> stops GPS and flushes center
  render({ isVisible: false }); view.flushEffects();
  assert.equal(watches[0].stopped, true);
  assert.ok(flushes >= 1);

  // Reopen for edit with initialCoordinate -> resets keyword/location, re-centers, never shows loading overlay again
  render({ isVisible: true, resetSessionKey: 2, initialCoordinate: { latitude: 37.49, longitude: 127.03 }, title: '주소 변경' });
  view.flushEffects();
  const reopened = render();
  assert.equal(find(reopened, 'MapLoadingOverlay'), undefined);
  assert.equal(find(reopened, 'TextInput').props.value, '');
  assert.equal(find(reopened, 'LocationToggleButton').props.enabled, false);
  assert.equal(find(reopened, 'NaverMapView').props.center.latitude, 37.49);
  assert.equal(watches.length, 1);
});

test('panning the map hides search dropdown while preserving markers, and focusing the search input restores previous results', async () => {
  // 1) ScheduleRouteMapStep
  let routeSearchCalls = 0;
  const f = locationFixture({ selectionMode: true }, {
    '../../../api/address/search': {
      searchAddresses: async () => {
        routeSearchCalls += 1;
        return [
          { name: '군포의왕교육지원청', address: '경기도 군포시 청백리길 17', x: 126.935, y: 37.362 },
          { name: '군포의왕교육지원청 별관', address: '경기도 군포시 청백리길 17', x: 126.9352, y: 37.3622 },
        ];
      },
    },
  });
  f.render(); f.view.flushEffects();
  find(f.render(), 'TextInput').props.onChangeText('군포의왕교육지원청');
  f.render(); f.view.flushEffects();
  await f.timers.findLast(timer => timer.delay === 1000).callback();
  let tree = f.render();
  assert.equal(routeSearchCalls, 1);
  assert.ok(textContent(tree).includes('군포의왕교육지원청 별관'));
  assert.equal(find(tree, 'NaverMapView').props.markers.length, 2);

  // Panning map hides the dropdown while keeping markers and input value
  find(tree, 'NaverMapView').props.onMapPan();
  tree = f.render();
  assert.ok(!textContent(tree).includes('군포의왕교육지원청 별관'));
  assert.equal(find(tree, 'TextInput').props.value, '군포의왕교육지원청');
  assert.equal(find(tree, 'NaverMapView').props.markers.length, 2);

  // Focusing the search input restores the previous results without another search API call
  find(tree, 'TextInput').props.onFocus();
  tree = f.render();
  assert.ok(textContent(tree).includes('군포의왕교육지원청 별관'));
  assert.equal(routeSearchCalls, 1);

  // 2) AddressSearchScreen
  const view = renderer(), timers = [];
  const timerGlobals = {
    setTimeout: (callback, delay) => { const timer = { callback, delay }; timers.push(timer); return timer; },
    clearTimeout: timer => { if (timer) timer.cancelled = true; },
  };
  let addrSearchCalls = 0;
  const searchMock = {
    searchAddresses: async () => {
      addrSearchCalls += 1;
      return [{ name: '강남역', roadAddress: '서울 강남구 강남대로 396', address: '서울 강남구 강남대로 396', x: 127.0276, y: 37.4979 }];
    },
  };
  const searchHook = load('src/hooks/useAddressSearch.js', {
    react: view.react,
    '../api/address/search': searchMock,
    '../utils/throttledTask': load('src/utils/throttledTask.js', {}, timerGlobals),
    '../utils/searchKeyword': load('src/utils/searchKeyword.js', {}),
  });
  const api = load('src/screens/AddressManagementScreen.js', {
    react: view.react,
    '../hooks/useAddressSearch': searchHook,
    '../api/address/search': searchMock,
    'react-native': {
      View: 'View', Text: 'Text', TextInput: 'TextInput', Pressable: 'Pressable', ScrollView: 'ScrollView',
      Modal: 'Modal',
      AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
      StyleSheet: { create: value => value },
      Platform: { OS: 'android', select: value => value.android ?? value.default },
    },
    '@react-native-async-storage/async-storage': { getItem: async () => 'accepted', setItem: async () => {} },
    '../components': { Header: 'Header', LocationToggleButton: 'LocationToggleButton' },
    '../components/NaverMapView': { NaverMapView: 'NaverMapView', preloadNaverMap: async () => {} },
    '../components/MapLoadingOverlay': { MapLoadingOverlay: 'MapLoadingOverlay' },
    '../components/reverseGeocode': { reverseGeocode: async () => ({}), watchCurrentCoordinate: () => () => {} },
    '../config/naverMap': { NAVER_MAP_DEFAULT_CENTER: { latitude: 37.5563, longitude: 126.922 } },
    '../utils/locationError': load('src/utils/locationError.js', {}),
    '../utils/mapCenterCache': { readCachedMapCenter: () => null, rememberMapCenter: () => {}, flushCachedMapCenter: () => {} },
    '../utils/roadAddress': load('src/utils/roadAddress.js', {}),
    '../theme': { colors: {}, typography: {}, layout: {} },
  }, timerGlobals, ['AddressSearchScreen']);

  const renderAddr = () => view.render(api.AddressSearchScreen, {});
  renderAddr(); view.flushEffects();
  find(renderAddr(), 'TextInput').props.onChangeText('강남역');
  renderAddr(); view.flushEffects();
  await timers.findLast(timer => timer.delay === 1000).callback();
  let addrTree = renderAddr();
  assert.ok(textContent(addrTree).includes('강남역'));
  find(addrTree, 'NaverMapView').props.onMapPan();
  addrTree = renderAddr();
  assert.ok(!textContent(addrTree).includes('강남역'));
  assert.equal(find(addrTree, 'NaverMapView').props.markers.length, 1);
  find(addrTree, 'TextInput').props.onFocus();
  addrTree = renderAddr();
  assert.ok(textContent(addrTree).includes('강남역'));
  assert.equal(addrSearchCalls, 1);
});

test('AddressSearchScreen pin lookup runs only reverse geocoding and a single search API call without filtering', async () => {
  const requests = [];
  const view = renderer();
  const searchMock = {
    searchAddresses: async (req) => {
      requests.push(req);
      return [
        { name: '군포의왕교육지원청', address: '경기도 군포시 청백리길 17', x: 126.935, y: 37.362 },
        { name: '인근 카페', address: '경기도 군포시 청백리길 19', x: 126.936, y: 37.363 },
      ];
    },
  };
  const searchHook = load('src/hooks/useAddressSearch.js', {
    react: view.react,
    '../api/address/search': searchMock,
    '../utils/throttledTask': load('src/utils/throttledTask.js', {}),
    '../utils/searchKeyword': load('src/utils/searchKeyword.js', {}),
  });
  const api = load('src/screens/AddressManagementScreen.js', {
    react: view.react,
    '../hooks/useAddressSearch': searchHook,
    '../api/address/search': searchMock,
    'react-native': {
      View: 'View', Text: 'Text', TextInput: 'TextInput', Pressable: 'Pressable', ScrollView: 'ScrollView',
      Modal: 'Modal',
      AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
      StyleSheet: { create: value => value },
      Platform: { OS: 'android', select: value => value.android ?? value.default },
    },
    '@react-native-async-storage/async-storage': { getItem: async () => 'accepted', setItem: async () => {} },
    '../components': { Header: 'Header', LocationToggleButton: 'LocationToggleButton' },
    '../components/NaverMapView': { NaverMapView: 'NaverMapView', preloadNaverMap: async () => {} },
    '../components/MapLoadingOverlay': { MapLoadingOverlay: 'MapLoadingOverlay' },
    '../components/reverseGeocode': {
      reverseGeocode: async () => ({
        roadAddress: '경기도 군포시 청백리길 17',
        jibunAddress: '경기도 군포시 금정동 845',
      }),
      watchCurrentCoordinate: () => () => {},
    },
    '../config/naverMap': { NAVER_MAP_DEFAULT_CENTER: { latitude: 37.5563, longitude: 126.922 } },
    '../utils/locationError': load('src/utils/locationError.js', {}),
    '../utils/mapCenterCache': { readCachedMapCenter: () => null, rememberMapCenter: () => {}, flushCachedMapCenter: () => {} },
    '../utils/roadAddress': load('src/utils/roadAddress.js', {}),
    '../theme': { colors: {}, typography: {}, layout: {} },
  }, {}, ['AddressSearchScreen']);

  const renderAddr = () => view.render(api.AddressSearchScreen, {});
  await find(renderAddr(), 'NaverMapView').props.onMapPress({ latitude: 37.362, longitude: 126.935 });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].keyword, '경기 군포시 청백리길 17');
  assert.equal(requests[0].fallbackToGeocodedAddress, false);
  const content = textContent(renderAddr());
  assert.ok(content.includes('군포의왕교육지원청'));
  assert.ok(content.includes('인근 카페'));
});

test('NaverMapView forwards logoAlign/logoMargin and map screens lift the Naver logo above bottom sheets and hint pills', async () => {
  // 1) Native NaverMapView forwards logoAlign and logoMargin
  const view = renderer();
  const mapApi = load('src/components/NaverMapView.js', {
    react: view.react,
    'react-native': { Platform: { OS: 'android' }, StyleSheet: { create: v => v }, Text: 'Text', View: 'View' },
    expo: { isRunningInExpoGo: () => false },
    '@mj-studio/react-native-naver-map': {
      NaverMapView: 'NativeNaverMapView',
      NaverMapMarkerOverlay: 'NaverMapMarkerOverlay',
    },
    '../config/naverMap': { NAVER_MAP_CLIENT_ID: 'id', NAVER_MAP_DEFAULT_CENTER: { latitude: 37.5, longitude: 127 } },
    '../theme': { colors: {}, typography: {} },
  });
  const wrapper = mapApi.NaverMapView({ logoAlign: 'BottomLeft', logoMargin: { left: 12, bottom: 260 } });
  const nativeMap = view.render(wrapper.type, wrapper.props);
  assert.equal(nativeMap.props.logoAlign, 'BottomLeft');
  assert.equal(JSON.stringify(nativeMap.props.logoMargin), JSON.stringify({ left: 12, bottom: 260 }));

  // 2) ScheduleRouteMapStep: non-selectionMode keeps logo above bottom sheet; selectionMode keeps logo above hint pill then raises above pin sheet
  const routeSheet = locationFixture({ selectionMode: false });
  const sheetMapProps = find(routeSheet.render(), 'NaverMapView').props;
  assert.equal(sheetMapProps.logoAlign, 'BottomLeft');
  assert.ok(sheetMapProps.logoMargin.bottom >= 240, `expected logo above route sheet, got ${sheetMapProps.logoMargin.bottom}`);

  const selMode = locationFixture({ selectionMode: true }, {
    '../../../components/reverseGeocode': {
      reverseGeocode: async () => ({ roadAddress: '경기도 군포시 청백리길 17' }),
    },
    '../../../api/address/search': {
      searchAddresses: async () => [
        { name: '군포의왕교육지원청', address: '경기도 군포시 청백리길 17', x: 126.935, y: 37.362 },
        { name: '군포의왕교육지원청 별관', address: '경기도 군포시 청백리길 17', x: 126.9351, y: 37.3621 },
      ],
    },
  });
  const beforePinMargin = find(selMode.render(), 'NaverMapView').props.logoMargin.bottom;
  assert.equal(beforePinMargin, 68);
  await find(selMode.render(), 'NaverMapView').props.onMapPress({ latitude: 37.362, longitude: 126.935 });
  const afterPinMargin = find(selMode.render(), 'NaverMapView').props.logoMargin.bottom;
  assert.ok(afterPinMargin > 180, `expected logo above pin sheet, got ${afterPinMargin}`);
});
