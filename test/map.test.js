import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildingHeight, MAP_STYLES, TERRAIN_SOURCE } from '../dist/map-config.js';

test('all configured map styles use the free OpenFreeMap style host', () => {
  assert.deepEqual(Object.keys(MAP_STYLES), ['standard', 'detailed', 'buildings3d', 'night', 'terrain']);
  for (const style of Object.values(MAP_STYLES)) {
    assert.match(style.url, /^https:\/\/tiles\.openfreemap\.org\/styles\//);
    assert.doesNotMatch(style.url, /googleapis|[?&]key=/i);
  }
});

test('terrain uses public Terrarium elevation tiles without a key', () => {
  assert.equal(TERRAIN_SOURCE.type, 'raster-dem');
  assert.equal(TERRAIN_SOURCE.encoding, 'terrarium');
  assert.match(TERRAIN_SOURCE.tiles[0], /^https:\/\/s3\.amazonaws\.com\/elevation-tiles-prod\/terrarium\//);
  assert.doesNotMatch(TERRAIN_SOURCE.tiles[0], /[?&]key=/i);
});

test('building height labels distinguish recorded values from estimates', () => {
  assert.deepEqual(buildingHeight({ height: '12 m' }), { meters: 12, quality: 'recorded' });
  assert.deepEqual(buildingHeight({ 'building:levels': '4' }), { meters: 12, quality: 'estimated-levels' });
  assert.deepEqual(buildingHeight({ render_height: 9 }), { meters: 9, quality: 'estimated-tile' });
  assert.deepEqual(buildingHeight({}), { meters: 8, quality: 'estimated-default' });
});
