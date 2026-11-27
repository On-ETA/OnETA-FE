const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const babel = require('@babel/core');
const { test } = require('node:test');

function load(file, mocks = {}, globals = {}) {
  const exports = {};
  const { code } = babel.transformSync(fs.readFileSync(file, 'utf8'), {
    configFile: false, babelrc: false, plugins: ['@babel/plugin-transform-modules-commonjs'],
  });
  vm.runInNewContext(code, { exports, ...globals, require: name => mocks[name] ?? {} });
  return exports;
}
function fixture({
  permission = { status: 'granted' },
  getPermission,
  request,
  startWatch,
  getLastKnown,
  getCurrent,
  now,
} = {}) {
  const watches = [];
  const lastKnownCalls = [];
  const currentCalls = [];
  let requests = 0;
  const locationMock = {
    Accuracy: { Balanced: 3, High: 4, Highest: 5 },
    getForegroundPermissionsAsync: async () => (getPermission ? getPermission() : permission),
    requestForegroundPermissionsAsync: async () => {
      requests++;
      return request();
    },
    watchPositionAsync: (options, onPosition, onError) => {
      const watch = { options, onPosition, onError, removals: 0 };
      watches.push(watch);
      const subscription = { remove: () => { watch.removals++; } };
      return startWatch ? startWatch(subscription) : Promise.resolve(subscription);
    },
  };
  if (getLastKnown) {
    locationMock.getLastKnownPositionAsync = options => {
      lastKnownCalls.push(options);
      return getLastKnown(options);
    };
  }
  if (getCurrent) {
    locationMock.getCurrentPositionAsync = options => {
      currentCalls.push(options);
      return getCurrent(options);
    };
  }
  const globals = now ? { Date: { now } } : {};
  const api = load('src/components/reverseGeocode.js', {
    'react-native': { Platform: { OS: 'android' } },
    'expo-location': locationMock,
    '../utils/locationError': load('src/utils/locationError.js'),
  }, globals);
  return { ...api, watches, lastKnownCalls, currentCalls, requests: () => requests };
}

const position = { coords: { latitude: 37.5, longitude: 127.1 } };
const settle = () => new Promise(setImmediate);

test('native watch requests permission after opt-in and ignores updates once stopped', async () => {
  const f = fixture({ permission: { status: 'undetermined' }, request: () => ({ status: 'granted' }) });
  const updates = [];
  assert.equal(f.requests(), 0);
  const stop = f.watchCurrentCoordinate(value => updates.push(value), assert.fail);
  await settle();
  assert.equal(f.requests(), 1);
  const [watch] = f.watches;
  assert.equal(watch.options.accuracy, 5);
  assert.equal(watch.options.distanceInterval, 2);
  assert.equal(watch.options.timeInterval, 1000);
  watch.onPosition({ coords: { latitude: null, longitude: 127.1 } });
  watch.onPosition(position);
  stop();
  watch.onPosition(position);
  watch.onError('late error');
  assert.equal(updates.length, 1);
  assert.equal(updates[0].latitude, 37.5);
  assert.equal(watch.removals, 1);
});

test('native watch never starts when permission is denied or opt-in was canceled', async () => {
  const denied = fixture({ permission: { status: 'denied', canAskAgain: false } });
  const errors = [];
  denied.watchCurrentCoordinate(assert.fail, error => errors.push(error));
  await settle();
  assert.equal(errors[0].code, 'LOCATION_PERMISSION_DENIED');
  assert.equal(denied.watches.length, 0);
  assert.equal(denied.requests(), 0);

  const canceled = fixture({ permission: { status: 'undetermined' } });
  canceled.watchCurrentCoordinate(assert.fail, assert.fail)();
  await settle();
  assert.equal(canceled.requests(), 0);
  assert.equal(canceled.watches.length, 0);
});

test('checking permission for an Android address fallback never opens the location permission dialog', async () => {
  const f = fixture({ permission: { status: 'undetermined' } });
  await assert.rejects(f.ensureForegroundLocationPermission(), { code: 'LOCATION_PERMISSION_DENIED' });
  assert.equal(f.requests(), 0);
  assert.equal(f.watches.length, 0);
});

test('a native location subscription that finishes starting after cancel is removed', async () => {
  let finishStart;
  const f = fixture({ startWatch: subscription => new Promise(resolve => {
    finishStart = () => resolve(subscription);
  }) });
  const stop = f.watchCurrentCoordinate(assert.fail, assert.fail);
  await settle();
  stop();
  f.watches[0].onPosition(position);
  finishStart();
  await settle();
  assert.equal(f.watches[0].removals, 1);
});

test('web location clears the browser watch, allows recent cached reuse, and ignores a late callback', () => {
  let onPosition;
  let onError;
  let watchOptions;
  const cleared = [];
  const updates = [];
  const api = load('src/components/reverseGeocode.web.js', {}, {
    navigator: {
      geolocation: {
        watchPosition(resolve, reject, options) {
          onPosition = resolve;
          onError = reject;
          watchOptions = options;
          return 42;
        },
        clearWatch: id => cleared.push(id),
      },
    },
  });
  const stop = api.watchCurrentCoordinate(value => updates.push(value), assert.fail);
  assert.equal(watchOptions.maximumAge, 60000);
  assert.equal(watchOptions.enableHighAccuracy, true);
  onPosition(position);
  stop();
  onPosition(position);
  onError(new Error('late error'));
  assert.deepEqual(cleared, [42]);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].longitude, 127.1);
});

test('re-enabling native location after cancel immediately reuses a recent fix and requests a fresh position', async () => {
  let clock = 100_000;
  let lastKnownResult = null;
  let resolveCurrent;
  const f = fixture({
    now: () => clock,
    getLastKnown: async () => lastKnownResult,
    getCurrent: () => new Promise(resolve => { resolveCurrent = resolve; }),
  });

  const firstUpdates = [];
  const stopFirst = f.watchCurrentCoordinate(value => firstUpdates.push(value), assert.fail);
  await settle();
  f.watches[0].onPosition(position);
  stopFirst();
  assert.equal(firstUpdates.length, 1);

  // Re-enable 5 seconds later when OS lastKnown is null (e.g. iOS new CLLocationManager).
  clock += 5_000;
  const secondUpdates = [];
  const stopSecond = f.watchCurrentCoordinate(value => secondUpdates.push({ ...value }), assert.fail);
  await settle();
  assert.equal(f.lastKnownCalls[1].maxAge, 60000);
  assert.equal(f.currentCalls[1].accuracy, 5);
  assert.equal(f.currentCalls[1].mayShowUserSettingsDialog, false);
  assert.deepEqual(secondUpdates, [{ latitude: 37.5, longitude: 127.1 }]);

  // One-shot current position updates the fix before watchPositionAsync emits.
  resolveCurrent({ coords: { latitude: 37.51, longitude: 127.11 } });
  await settle();
  assert.deepEqual(secondUpdates, [
    { latitude: 37.5, longitude: 127.1 },
    { latitude: 37.51, longitude: 127.11 },
  ]);
  stopSecond();

  // Re-enable with a fresher OS last-known position.
  clock += 5_000;
  lastKnownResult = { coords: { latitude: 37.52, longitude: 127.12 }, timestamp: clock - 1_000 };
  const thirdUpdates = [];
  const stopThird = f.watchCurrentCoordinate(value => thirdUpdates.push({ ...value }), assert.fail);
  await settle();
  assert.deepEqual(thirdUpdates, [{ latitude: 37.52, longitude: 127.12 }]);
  stopThird();
});

test('late cached or one-shot fixes never overwrite a newer watch fix, expired cache is ignored, and revoked permission never emits cache', async () => {
  let clock = 200_000;
  let permission = { status: 'granted' };
  let resolveLastKnown;
  let resolveCurrent;
  const f = fixture({
    now: () => clock,
    getPermission: () => permission,
    getLastKnown: () => new Promise(resolve => { resolveLastKnown = resolve; }),
    getCurrent: () => new Promise(resolve => { resolveCurrent = resolve; }),
  });

  const updates = [];
  const stop = f.watchCurrentCoordinate(value => updates.push({ ...value }), assert.fail);
  await settle();
  f.watches[0].onPosition({ coords: { latitude: 37.6, longitude: 127.2 } });
  resolveLastKnown({ coords: { latitude: 37.1, longitude: 126.1 }, timestamp: clock - 5_000 });
  resolveCurrent({ coords: { latitude: 37.2, longitude: 126.2 } });
  await settle();
  assert.deepEqual(updates, [{ latitude: 37.6, longitude: 127.2 }]);
  stop();

  // Revoked permission must never emit the recent in-memory coordinate.
  permission = { status: 'denied', canAskAgain: false };
  const errors = [];
  f.watchCurrentCoordinate(assert.fail, error => errors.push(error));
  await settle();
  assert.equal(errors[0].code, 'LOCATION_PERMISSION_DENIED');

  // Expired cache (> 60s) is not emitted on re-enable.
  permission = { status: 'granted' };
  clock += 61_000;
  const afterExpiry = [];
  const stopExpired = f.watchCurrentCoordinate(value => afterExpiry.push({ ...value }), assert.fail);
  await settle();
  resolveLastKnown(null);
  await settle();
  assert.deepEqual(afterExpiry, []);
  stopExpired();
});

test('native watch filters sudden low-accuracy spikes, adapts after 15s, and reports coarse vs precise status', async () => {
  let clock = 500_000;
  const f = fixture({
    now: () => clock,
    permission: { status: 'granted', android: { accuracy: 'fine' } },
  });
  const updates = [];
  const statuses = [];
  const stop = f.watchCurrentCoordinate(
    value => updates.push({ ...value }),
    assert.fail,
    { onAccuracyStatus: status => statuses.push(status) },
  );
  await settle();
  const [watch] = f.watches;

  // Initial coarse-ish fix (600m) is accepted and reports coarse status.
  watch.onPosition({ coords: { latitude: 37.5, longitude: 127.0, accuracy: 600 } });
  // Crisp GPS lock (10m) updates coordinate and clears coarse status.
  clock += 1_000;
  watch.onPosition({ coords: { latitude: 37.501, longitude: 127.001, accuracy: 10 } });
  // Sudden 90m bounce 2s later (>50m and >2x worse than 10m) is ignored.
  clock += 2_000;
  watch.onPosition({ coords: { latitude: 37.52, longitude: 127.02, accuracy: 90 } });
  // After 16s window (e.g. walked indoors), 75m fix is accepted naturally.
  clock += 16_000;
  watch.onPosition({ coords: { latitude: 37.502, longitude: 127.002, accuracy: 75 } });

  assert.deepEqual(updates, [
    { latitude: 37.5, longitude: 127.0 },
    { latitude: 37.501, longitude: 127.001 },
    { latitude: 37.502, longitude: 127.002 },
  ]);
  assert.deepEqual(statuses, ['coarse', 'precise', 'precise']);
  stop();

  // Android coarse permission immediately reports coarse status.
  const coarseStatuses = [];
  const coarseFixture = fixture({ permission: { status: 'granted', android: { accuracy: 'coarse' } } });
  const stopCoarse = coarseFixture.watchCurrentCoordinate(
    () => {},
    assert.fail,
    { onAccuracyStatus: status => coarseStatuses.push(status) },
  );
  await settle();
  assert.deepEqual(coarseStatuses, ['coarse']);
  stopCoarse();
});

test('web high-accuracy watch falls back seamlessly on timeout/unavailable and still surfaces permission denial', () => {
  const calls = [];
  const cleared = [];
  const updates = [];
  const errors = [];
  let nextId = 10;
  const api = load('src/components/reverseGeocode.web.js', {}, {
    navigator: {
      geolocation: {
        watchPosition(onPosition, onError, options) {
          const id = ++nextId;
          calls.push({ id, onPosition, onError, options });
          return id;
        },
        clearWatch: id => cleared.push(id),
      },
    },
  });

  const stop = api.watchCurrentCoordinate(
    value => updates.push({ ...value }),
    error => errors.push(error),
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.enableHighAccuracy, true);

  // Timeout on high-accuracy triggers silent fallback to standard accuracy.
  calls[0].onError({ code: 3, message: 'Timeout' });
  assert.equal(errors.length, 0);
  assert.deepEqual(cleared, [11]);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].options.enableHighAccuracy, false);

  calls[1].onPosition({ coords: { latitude: 37.55, longitude: 126.97, accuracy: 12 } });
  assert.deepEqual(updates, [{ latitude: 37.55, longitude: 126.97 }]);

  // Permission denial is reported immediately without retry.
  calls[1].onError({ code: 1, message: 'Denied' });
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, 1);
  stop();
  assert.deepEqual(cleared, [11, 12]);
});

test('web high-accuracy synchronous fallback clears both initial and fallback watches without leaking', () => {
  const cleared = [];
  const updates = [];
  let nextId = 100;
  let fallbackPosition;
  const api = load('src/components/reverseGeocode.web.js', {}, {
    navigator: {
      geolocation: {
        watchPosition(onPosition, onError, options) {
          const id = ++nextId;
          if (options.enableHighAccuracy) {
            // Simulate synchronous POSITION_UNAVAILABLE before watchPosition returns.
            onError({ code: 2, message: 'Unavailable' });
            return id;
          }
          fallbackPosition = onPosition;
          return id;
        },
        clearWatch: id => cleared.push(id),
      },
    },
  });

  const stop = api.watchCurrentCoordinate(
    value => updates.push({ ...value }),
    assert.fail,
  );
  // Failed high-accuracy id (101) is cleared immediately; fallback id (102) stays active.
  assert.deepEqual(cleared, [101]);
  fallbackPosition({ coords: { latitude: 37.5, longitude: 127.0, accuracy: 25 } });
  assert.deepEqual(updates, [{ latitude: 37.5, longitude: 127.0 }]);

  stop();
  assert.deepEqual(cleared, [101, 102]);
});

test('the Expo Record reflection fix is kept in native and prebuild configurations', () => {
  const native = fs.readFileSync('android/app/proguard-rules.pro', 'utf8');
  const config = JSON.parse(fs.readFileSync('app.json', 'utf8')).expo;
  const properties = config.plugins.find(plugin => Array.isArray(plugin) && plugin[0] === 'expo-build-properties')[1];
  assert.equal(properties.android.enableMinifyInReleaseBuilds, true);
  for (const rule of ['-keep interface expo.modules.kotlin.records.Record', '-keep @interface expo.modules.kotlin.records.Field { *; }']) {
    assert.ok(native.includes(rule));
    assert.ok(properties.android.extraProguardRules.includes(rule));
  }
});
