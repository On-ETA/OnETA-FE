const { test } = require('node:test');
const assert = require('node:assert/strict');
const { patchPodspec } = require('../scripts/patch-naver-map-ios.cjs');

test('the iOS map bridge explicitly links the geometry framework once', () => {
  const source = '  s.dependency "NMapsMap", "3.23.2"';
  const patched = patchPodspec(source);
  assert.equal(patched, `${source}\n  s.frameworks = "NMapsGeometry"`);
  assert.equal(patchPodspec(patched), patched);
});

test('a changed map pod dependency requires a review of the geometry linkage', () => {
  assert.throws(() => patchPodspec('  s.dependency "NMapsMap", "4.0.0"'), /Review the Naver map podspec/);
});
