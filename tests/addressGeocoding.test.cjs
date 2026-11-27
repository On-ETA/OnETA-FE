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
  vm.runInNewContext(code, { exports, URLSearchParams, setTimeout, clearTimeout, ...globals, require: name => mocks[name] ?? {} });
  return exports;
}
const road = load('src/utils/roadAddress.js');
const address = '\uC11C\uC6B8\uD2B9\uBCC4\uC2DC \uC911\uAD6C \uC138\uC885\uB300\uB85C 110';
const street = '\uC138\uC885\uB300\uB85C';
const parcelAddress = '서울특별시 중구 태평로1가 31';
const result = { roadAddress: address, x: '126.9784', y: '37.5666' };
function searchFixture(response, geocode) {
  let calls = 0;
  const api = load('src/api/address/search.js', {
    '../auth/tokens': { getAccessToken: () => 'access' },
    '../client': { requestJson: async () => response },
    '../../components/geocodeAddress': { geocodeAddress: request => { calls++; return geocode(request); } },
    '../../utils/roadAddress': road,
  });
  return { ...api, calls: () => calls };
}

test('existing search results and pin business searches do not trigger forward geocoding', async () => {
  const populated = searchFixture({ data: [{ name: 'place', x: 127, y: 37 }] }, () => { throw new Error('unexpected'); });
  assert.equal((await populated.searchAddresses({ keyword: address }))[0].name, 'place');
  assert.equal(populated.calls(), 0);
  const empty = searchFixture({ data: [] }, () => { throw new Error('unexpected'); });
  assert.equal((await empty.searchAddresses({ keyword: address, fallbackToGeocodedAddress: false })).length, 0);
  assert.equal(empty.calls(), 0);
});

test('empty registration search uses geocoded road address as name/address and preserves numeric coordinates for registration', async () => {
  const f = searchFixture({ data: [] }, async () => [road.geocodedAddressResult(road.parseKoreanAddress(address), result)]);
  const found = await f.searchAddresses({ keyword: address });
  assert.equal(f.calls(), 1);
  assert.equal(found[0].name, address); assert.equal(found[0].address, address);
  let body;
  const api = load('src/api/addresses.js', {
    './auth/tokens': { getAccessToken: () => 'access' },
    './client': { requestJson: async options => { if (options.method === 'POST') body = options.body; return { data: [] }; } },
    './homeCache': { homeCacheKeys: {}, removeHomeCache() {}, writeHomeCache: (_, value) => value },
  });
  await api.createAddress({ name: found[0].name, address: found[0].address, x: found[0].x, y: found[0].y });
  assert.equal(body.name, address); assert.equal(body.x, 126.9784); assert.equal(body.y, 37.5666);
});

test('a cancelled registration search never returns a late geocoding result', async () => {
  const controller = new AbortController();
  const f = searchFixture({ data: [] }, async () => { controller.abort(); return [result]; });
  await assert.rejects(f.searchAddresses({ keyword: address, signal: controller.signal }), { name: 'AbortError' });
});

test('road validation excludes place names, parcel addresses and missing/invalid coordinates', () => {
  assert.equal(road.parseRoadAddress('\uAC15\uB0A8\uC5ED'), null);
  assert.equal(road.parseRoadAddress('\uC11C\uC6B8 \uC5ED\uC0BC\uB3D9 123-4'), null);
  assert.ok(road.parseRoadAddress('\uAD6D\uD68C\uB300\uB85C62\uAE38 9'));
  assert.ok(road.parseRoadAddress('\uACBD\uC778\uB85C \uC9C0\uD558 2'));
  const query = road.parseKoreanAddress(address);
  for (const value of [undefined, null, '', 'bad']) {
    assert.equal(road.geocodedAddressResult(query, { ...result, x: value }), null);
  }
});

test('equivalent street, underground and mountain parcel addresses match without confusing adjacent buildings', () => {
  for (const [left, right] of [
    ['세종시 한누리대로 2130', '세종특별자치시 한누리대로 2130'],
    ['경기도 화성시 동탄공원로1길 22–21', '경기 화성시 동탄구 동탄공원로 1길 22-21'],
    ['서울 중구 세종대로 지하 110 - 2', '서울특별시 중구 세종대로 지하110-2'],
    ['강원특별자치도 평창군 대관령면 횡계리 산 15 − 2번지', '강원도 평창군 대관령면 횡계리 산15-2'],
  ]) {
    assert.equal(road.isSamePlaceAddress(left, right), true, left);
  }
  for (const [left, right] of [
    ['경기도 화성시 동탄공원로1길 22 - 21', '경기도 화성시 동탄공원로1길 22'],
    ['경기도 화성시 동탄구 동탄공원로1길 22-21', '경기도 화성시 병점구 동탄공원로1길 22-21'],
    ['서울 중구 세종대로 지하 110', '서울 중구 세종대로 110'],
    ['강원 평창군 횡계리 산15-2', '강원 평창군 횡계리 15-2'],
  ]) {
    assert.equal(road.isSamePlaceAddress(left, right), false, left);
  }
});

test('a typed address accepts an old district format and rejects a different explicit district', () => {
  const query = road.parseKoreanAddress('경기도 화성시 동탄구 동탄공원로 1길 22-21');
  const old = { ...result, roadAddress: '경기도 화성시 동탄공원로1길 22-21' };
  assert.equal(road.geocodedAddressResult(query, old)?.address, old.roadAddress);
  assert.equal(road.geocodedAddressResult(query, { ...old, roadAddress: old.roadAddress.replace('화성시', '화성시 병점구') }), null);
});

test('a secondary address in parentheses does not replace the main address', () => {
  const parcelWithRoad = `${parcelAddress} (도로명 ${address})`;
  const roadWithParcel = `${address} (지번 ${parcelAddress})`;
  assert.equal(road.parseKoreanAddress(parcelWithRoad).type, 'jibunAddress');
  assert.equal(road.parseKoreanAddress(roadWithParcel).type, 'roadAddress');
  assert.equal(road.normalizePlaceAddress(parcelWithRoad), '서울 중구 태평로1가 31');
});

test('company results ignore blank fields and do not turn missing coordinates into a map location', () => {
  const api = searchFixture({ data: [] }, async () => []);
  const normalized = api.normalizeAddressSearchResult({
    name: ' ', placeName: '건물 업체', address: '', roadAddress: address, x: '', longitude: '126.9784',
    y: ' ', latitude: '37.5666',
  });
  assert.equal(normalized.name, '건물 업체');
  assert.equal(normalized.address, address);
  assert.equal(normalized.x, 126.9784);
  assert.equal(normalized.y, 37.5666);
  const missing = api.normalizeAddressSearchResult({ name: '확인되지 않은 장소', x: null, y: ' ' });
  assert.equal(missing.x, undefined);
  assert.equal(missing.y, undefined);
});

function webFixture(keyword = address) {
  let callback, calls = 0, preloads = 0;
  const Service = { Status: { OK: 'OK' }, geocode(request, done) { calls++; callback = done; assert.equal(request.query, keyword); } };
  const api = load('src/components/geocodeAddress.web.js', {
    './NaverMapView': { preloadNaverMap: async () => { preloads++; } }, '../utils/roadAddress': road,
  }, { naver: { maps: { Service } } });
  return { ...api, calls: () => calls, preloads: () => preloads, respond: data => callback('OK', { v2: { addresses: data } }) };
}

test('web geocoding validates road addresses and skips geocoding for a business name', async () => {
  const f = webFixture();
  const pending = f.geocodeAddress({ keyword: address }); await new Promise(setImmediate);
  f.respond([result, { jibunAddress: 'parcel', x: 127, y: 37 }, { ...result, x: '' }]);
  const found = await pending;
  assert.equal(found.length, 1); assert.equal(found[0].name, address); assert.equal(found[0].x, 126.9784);
  assert.equal((await f.geocodeAddress({ keyword: 'place' })).length, 0);
  assert.equal(f.calls(), 1);
});

test('web geocoding returns an exact parcel address even when no road address exists', async () => {
  const keyword = '서울 중구 태평로1가31번지';
  const f = webFixture('서울 중구 태평로1가31');
  const pending = f.geocodeAddress({ keyword });
  await new Promise(setImmediate);
  f.respond([
    { ...result, jibunAddress: '서울특별시 종로구 태평로1가 31' },
    { ...result, jibunAddress: parcelAddress + '-1' },
    { x: result.x, y: result.y, jibunAddress: parcelAddress + ' 2층' },
  ]);
  const found = await pending;
  assert.equal(found.length, 1);
  assert.equal(found[0].address, parcelAddress);
});

test('web abort stops waiting and ignores a later SDK callback', async () => {
  const f = webFixture(), controller = new AbortController();
  const pending = f.geocodeAddress({ keyword: address, signal: controller.signal });
  await new Promise(setImmediate); controller.abort();
  await assert.rejects(pending, { name: 'AbortError' }); f.respond([result]);
});

test('native geocoding uses Android permission and verifies street/building before exposing coordinates', async () => {
  const calls = [];
  const api = load('src/components/geocodeAddress.js', {
    'react-native': { Platform: { OS: 'android' } },
    './reverseGeocode': { ensureForegroundLocationPermission: async () => { calls.push('permission'); } },
    '../utils/roadAddress': road,
    'expo-location': {
      geocodeAsync: async query => { calls.push(query); return [{ latitude: 37.5666, longitude: 126.9784 }]; },
      reverseGeocodeAsync: async () => [{ region: '서울', city: '중구', street, streetNumber: '110' }],
    },
  });
  const found = await api.geocodeAddress({ keyword: address });
  assert.equal(calls[0], 'permission'); assert.equal(calls[1], address);
  assert.equal(found.length, 1); assert.equal(found[0].name, '서울 중구 세종대로 110');
  assert.equal(found[0].x, 126.9784); assert.equal(found[0].y, 37.5666);
});

test('native rejects a nearby road with the wrong building number', async () => {
  const api = load('src/components/geocodeAddress.js', {
    'react-native': { Platform: { OS: 'ios' } }, '../utils/roadAddress': road,
    'expo-location': {
      geocodeAsync: async () => [{ latitude: 37.5666, longitude: 126.9784 }],
      reverseGeocodeAsync: async () => [{ region: '서울', city: '중구', street, streetNumber: '112' }],
    },
  });
  assert.equal((await api.geocodeAddress({ keyword: address })).length, 0);
});

test('an empty business search returns the Android parcel geocode with selectable coordinates', async () => {
  const api = load('src/components/geocodeAddress.js', {
    'react-native': {
      Platform: { OS: 'android' },
      NativeModules: { OnetaGeocoder: {
        geocode: async keyword => {
          assert.equal(keyword, parcelAddress);
          return [{ formattedAddress: parcelAddress, latitude: 37.5666, longitude: 126.9784 }];
        },
      } },
    },
    './reverseGeocode': { ensureForegroundLocationPermission: () => assert.fail('typed addresses do not use device location') },
    '../utils/roadAddress': road,
  });
  const f = searchFixture({ data: [] }, api.geocodeAddress);
  const found = await f.searchAddresses({ keyword: parcelAddress });
  assert.equal(found.length, 1);
  assert.equal(found[0].address, parcelAddress);
  assert.equal(found[0].x, 126.9784);
  assert.equal(found[0].y, 37.5666);
});

test('native reverse geocoding rejects missing and administrative-only addresses, while retaining road and parcel addresses', async () => {
  let results = [];
  const api = load('src/components/reverseGeocode.js', {
    'react-native': { Platform: { OS: 'android' } },
    'expo-location': {
      getForegroundPermissionsAsync: async () => ({ status: 'granted' }),
      reverseGeocodeAsync: async () => results,
    },
    '../utils/currentLocationRequest': { createCurrentLocationRequest: () => ({}) },
    '../utils/roadAddress': road,
  });
  const coordinate = { latitude: 37.5666, longitude: 126.9784 };
  for (const empty of [[], [{ region: '서울특별시', city: '중구', name: '중구' }]]) {
    results = empty;
    await assert.rejects(api.reverseGeocode(coordinate), /주소/);
  }
  results = [{ region: '서울특별시', city: '중구', street, streetNumber: '110' }];
  assert.equal((await api.reverseGeocode(coordinate)).address, address);
  results = [{ region: '서울특별시', city: '중구', district: '태평로1가', name: '31' }];
  assert.equal((await api.reverseGeocode(coordinate)).address, '서울특별시 중구 태평로1가 31');
});

test('Android pin lookup uses the Korean geocoder without requesting device location and prefers a complete road address', async () => {
  const coordinate = { latitude: 37.5666, longitude: 126.9784 };
  let lookup;
  const api = load('src/components/reverseGeocode.js', {
    'react-native': {
      Platform: { OS: 'android' },
      NativeModules: { OnetaGeocoder: {
        async reverseGeocode(latitude, longitude) {
          lookup = { latitude, longitude };
          return [
            { region: '서울', city: '중구', district: '태평로1가', name: '31' },
            { region: '서울', city: '중구', street },
            { formattedAddress: `대한민국 ${address} (태평로1가, 서울시청) 04524` },
          ];
        },
      } },
    },
    'expo-location': {
      getForegroundPermissionsAsync: () => assert.fail('pin lookup must not read location permissions'),
      reverseGeocodeAsync: () => assert.fail('pin lookup must use the Korean geocoder'),
    },
    '../utils/currentLocationRequest': { createCurrentLocationRequest: () => ({}) },
    '../utils/roadAddress': road,
  });
  const result = await api.reverseGeocode(coordinate);
  assert.equal(lookup.latitude, coordinate.latitude);
  assert.equal(lookup.longitude, coordinate.longitude);
  assert.equal(result.roadAddress, address);
  assert.equal(result.address, address);
});

test('web reverse geocoding rejects empty address responses and keeps parcel-only addresses', async () => {
  let response;
  let status = 'OK';
  const api = load('src/components/reverseGeocode.web.js', {
    './NaverMapView': { preloadNaverMap: async () => {} },
    '../utils/currentLocationRequest': { createCurrentLocationRequest: () => ({}) },
    '../utils/roadAddress': road,
  }, { naver: { maps: {
    LatLng: class {},
    Service: { Status: { OK: 'OK' }, reverseGeocode: (_, callback) => callback(status, response) },
  } } });
  const coordinate = { latitude: 37.5666, longitude: 126.9784 };
  for (const empty of [undefined, { v2: { address: {} } }]) {
    response = empty;
    await assert.rejects(api.reverseGeocode(coordinate), /주소/);
  }
  response = { v2: { address: { jibunAddress: '서울특별시 중구 태평로1가 31' } } };
  assert.equal((await api.reverseGeocode(coordinate)).address, response.v2.address.jibunAddress);
  status = 'ERROR';
  await assert.rejects(api.reverseGeocode(coordinate), /주소/);
});

test('Android pin lookup can pair a road address with a separate parcel entry at the same geocoder point only', async () => {
  const coordinate = { latitude: 37.5666, longitude: 126.9784 };
  let candidates = [
    { formattedAddress: address, ...coordinate },
    { formattedAddress: '서울특별시 중구 태평로1가 32', ...coordinate, latitude: 37.567 },
  ];
  const api = load('src/components/reverseGeocode.js', {
    'react-native': { Platform: { OS: 'android' }, NativeModules: { OnetaGeocoder: {
      reverseGeocode: async () => candidates,
    } } },
    '../utils/currentLocationRequest': { createCurrentLocationRequest: () => ({}) },
    '../utils/roadAddress': road,
  });
  assert.equal((await api.reverseGeocode(coordinate)).jibunAddress, '');
  candidates = [...candidates, { formattedAddress: parcelAddress, ...coordinate }];
  const resolved = await api.reverseGeocode(coordinate);
  assert.equal(resolved.roadAddress, address);
  assert.equal(resolved.jibunAddress, parcelAddress);
  candidates = [...candidates, { formattedAddress: parcelAddress + '-1', ...coordinate }];
  assert.equal((await api.reverseGeocode(coordinate)).jibunAddress, '');
  // Slight (~4m) geocoder coordinate drift between road & parcel records of the same building is tolerated.
  candidates = [
    { formattedAddress: address, ...coordinate },
    { formattedAddress: parcelAddress, latitude: coordinate.latitude + 0.00004, longitude: coordinate.longitude },
  ];
  assert.equal((await api.reverseGeocode(coordinate)).jibunAddress, parcelAddress);
});

test('typed road address retries shortened variants to discover businesses at that building while filtering out wrong buildings', async () => {
  const seenKeywords = [];
  const api = load('src/api/address/search.js', {
    '../auth/tokens': { getAccessToken: () => 'access' },
    '../client': {
      requestJson: async ({ path }) => {
        const kw = new URLSearchParams(path.split('?')[1]).get('keyword');
        seenKeywords.push(kw);
        if (kw === '강남구 테헤란로 152') {
          return {
            code: 'SUCCESS',
            data: [
              { name: '강남파이낸스센터', address: '서울특별시 강남구 테헤란로 152', x: 127.0365, y: 37.5001 },
              { name: '옆건물 카페', address: '서울특별시 강남구 테헤란로 154', x: 127.0368, y: 37.5002 },
              { name: '다른구 업체', address: '서울특별시 서초구 테헤란로 152', x: 127.01, y: 37.49 },
            ],
          };
        }
        return { code: 'SUCCESS', data: [] };
      },
    },
    '../../components/geocodeAddress': { geocodeAddress: async () => assert.fail('should not geocode when shortened road search finds businesses') },
    '../../utils/roadAddress': road,
  });

  const found = await api.searchAddresses({ keyword: '서울특별시 강남구 테헤란로 152' });
  assert.ok(seenKeywords.includes('강남구 테헤란로 152'));
  assert.equal(found.length, 1);
  assert.equal(found[0].name, '강남파이낸스센터');
});

test('typed road or parcel address returning only 1 result merges additional matching businesses from shortened variants', async () => {
  const seenKeywords = [];
  const api = load('src/api/address/search.js', {
    '../auth/tokens': { getAccessToken: () => 'access' },
    '../client': {
      requestJson: async ({ path }) => {
        const kw = new URLSearchParams(path.split('?')[1]).get('keyword');
        seenKeywords.push(kw);
        if (kw === '경기도 군포시 청백리길 17') {
          return {
            code: 'SUCCESS',
            data: [{ name: '군포의왕교육지원청', address: '경기도 군포시 청백리길 17', x: 126.935, y: 37.362 }],
          };
        }
        if (kw === '군포시 청백리길 17') {
          return {
            code: 'SUCCESS',
            data: [
              { name: '군포의왕교육지원청', address: '경기도 군포시 청백리길 17', x: 126.935, y: 37.362 },
              { name: '군포의왕교육지원청 별관', address: '경기도 군포시 청백리길 17', x: 126.9351, y: 37.3621 },
              { name: '옆건물 식당', address: '경기도 군포시 청백리길 19', x: 126.936, y: 37.3625 },
            ],
          };
        }
        if (kw === '청백리길 17') {
          return {
            code: 'SUCCESS',
            data: [
              { name: '군포의왕교육지원청 Wee센터', address: '경기도 군포시 청백리길 17', x: 126.9352, y: 37.3622 },
            ],
          };
        }
        return { code: 'SUCCESS', data: [] };
      },
    },
    '../../components/geocodeAddress': { geocodeAddress: async () => assert.fail('must not geocode when search found results') },
    '../../utils/roadAddress': road,
  });

  const found = await api.searchAddresses({ keyword: '경기도 군포시 청백리길 17' });
  assert.ok(seenKeywords.includes('군포시 청백리길 17'));
  assert.ok(seenKeywords.includes('청백리길 17'));
  assert.equal(JSON.stringify(found.map(item => item.name)), JSON.stringify([
    '군포의왕교육지원청',
    '군포의왕교육지원청 별관',
    '군포의왕교육지원청 Wee센터',
  ]));
});
