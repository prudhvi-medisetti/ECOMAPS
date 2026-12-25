import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  example,
  routeQuery,
  unpack,
  along,
  snap,
  cue,
  coords,
  meters,
  profiles,
  geolocationError,
} from '../dist/navigation.js';
import { VectorTile, Pbf } from '../dist/vector.js';
const sample = JSON.parse(readFileSync(new URL('../dist/example.json', import.meta.url)));
const legs = unpack(sample, 2);
const stops = example.map((s) => s.point);
test('delivery preserves pickup before drop-off and requests distance cost', () => {
  for (const type of Object.keys(profiles)) {
    const q = routeQuery(stops, type);
    assert.deepEqual(
      q.locations.map((p) => [p.lon, p.lat]),
      stops,
    );
    assert.equal(q.costing_options[type].shortest, true);
    assert.ok(q.locations.every((p) => p.type === 'break'));
  }
});
test('reject missing stops, duplicate pins and unknown vehicle', () => {
  assert.throws(() => routeQuery([stops[0]], 'auto'));
  assert.throws(() => routeQuery([stops[0], stops[0]], 'auto'));
  assert.throws(() => routeQuery(stops, 'random'));
});
test('address search accepts Indian latitude and longitude in displayed order', () => {
  assert.deepEqual(coords('12.97, 77.63881'), [77.63881, 12.97]);
  assert.throws(() => coords('91, 77.6'));
  assert.equal(coords('Bengaluru'), null);
});
test('GPS failures explain recovery options without substituting a location', () => {
  assert.match(geolocationError({ code: 1 }), /permission denied/i);
  assert.match(geolocationError({ code: 2 }), /location services/i);
  assert.match(geolocationError({ code: 3 }), /timed out/i);
  assert.match(geolocationError(null, false), /does not support GPS/i);
  assert.match(geolocationError(null, true, false), /HTTPS or localhost/i);
});
test('bundled route matches pins, permits a last-metre gap and has continuous geometry', () => {
  assert.deepEqual(
    sample.trip.locations.map((p) => [p.lon, p.lat]),
    stops,
  );
  assert.equal(legs.length, 2);
  assert.ok(meters(legs[0].path.at(-1), legs[1].path[0]) < 2);
  for (const [i, l] of legs.entries()) {
    assert.ok(Math.abs(l.total - l.metres) < 5);
    assert.ok(meters(l.path.at(-1), stops[i + 1]) < 45);
    assert.ok(l.steps.length >= 2);
  }
});
test('simulated fixes advance and turn distances count down', () => {
  for (const leg of legs) {
    let last = 0;
    for (let at = 0; at < leg.total; at += 6) {
      const m = snap(leg, along(leg, at), last);
      assert.ok(Math.abs(m.at - at) < 0.1);
      last = m.at;
      assert.ok(cue(leg, at).distance >= 0);
    }
    assert.equal(cue(leg, leg.total).left, 0);
  }
});
test('off-route fixes have a measurable cross-track gap', () => {
  assert.ok(snap(legs[1], stops[0]).gap > 100);
});
test('reject malformed road responses', () => {
  assert.throws(() => unpack({}, 2));
  assert.throws(() => unpack(sample, 1));
});
test('bundled vector tile includes mapped streets and building geometry', () => {
  const raw = readFileSync(new URL('../dist/indiranagar.pbf', import.meta.url));
  const tile = new VectorTile(new Pbf(raw));
  assert.ok(tile.layers.building.length > 0);
  assert.ok(tile.layers.transportation.length > 0);
});

import { currentRoad, locationReport, nearbyName } from '../dist/navigation.js';
test('street speech follows the current road instead of the upcoming turn', () => {
  const first = legs[0];
  assert.equal(currentRoad(first, 1), '5th Cross Road');
  assert.equal(currentRoad(first, 30), '12th Main Road');
  assert.match(
    locationReport({ at: 30, preview: true }, first, 'Pickup').speech,
    /Route preview.*12th Main Road.*Pickup/,
  );
  assert.doesNotMatch(locationReport({ off: 1, at: 30 }, first, 'Pickup').speech, /12th Main/);
});
test('the GPS place lookup avoids duplicate names and omits door numbers', () => {
  assert.equal(
    nearbyName({
      properties: { street: 'Main Road', housenumber: '9', district: 'Bengaluru', city: 'Bengaluru' },
    }),
    'Main Road, Bengaluru',
  );
  assert.equal(nearbyName(null), '');
});
