// Application-level test with synthetic location fixes. No device, network or rendering.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { example, unpack } from '../dist/navigation.js';
const sample = JSON.parse(readFileSync(new URL('../dist/example.json', import.meta.url)));
const [pickup, delivery] = unpack(sample, 2);
test('GPS watch, spoken cue, rerouting, pickup confirmation and drop-off', async () => {
  const controls = {},
    spoken = [],
    requests = [];
  let watch,
    currentFixes = 0,
    cleared = 0;
  const el = (id) =>
    (controls[id] ??= {
      id,
      dataset: {},
      style: {},
      classList: { toggle() {} },
      showModal() {
        this.open = true;
      },
      close() {
        this.open = false;
      },
      setAttribute() {},
      addEventListener() {},
      getContext() {
        return {};
      },
      getBoundingClientRect() {
        return { top: 80, bottom: 400 };
      },
    });
  class FakeMap {
    constructor(options) {
      this.center = { lng: options.center[0], lat: options.center[1] };
      this.zoom = options.zoom;
      this.bearing = options.bearing;
      this.pitch = options.pitch;
    }
    on() {}
    once() {}
    getCenter() {
      return this.center;
    }
    getZoom() {
      return this.zoom;
    }
    getBearing() {
      return this.bearing;
    }
    getPitch() {
      return this.pitch;
    }
    setZoom(value) {
      this.zoom = value;
    }
    setBearing(value) {
      this.bearing = value;
    }
    easeTo(options) {
      if (options.center) this.center = { lng: options.center[0], lat: options.center[1] };
      if (options.zoom !== undefined) this.zoom = options.zoom;
      if (options.bearing !== undefined) this.bearing = options.bearing;
      if (options.pitch !== undefined) this.pitch = options.pitch;
    }
    jumpTo(options) {
      this.easeTo(options);
    }
    fitBounds(bounds) {
      this.center = {
        lng: (bounds[0][0] + bounds[1][0]) / 2,
        lat: (bounds[0][1] + bounds[1][1]) / 2,
      };
    }
    project() {
      return { x: 400, y: 300 };
    }
    unproject() {
      return this.center;
    }
    getStyle() {
      return { layers: [] };
    }
    isStyleLoaded() {
      return false;
    }
    loaded() {
      return false;
    }
    getSource() {
      return null;
    }
    queryRenderedFeatures() {
      return [];
    }
    resize() {}
    remove() {}
  }
  globalThis.document = {
    body: el('body'),
    querySelectorAll: () => [],
    getElementById: el,
    createElement: () => el('base'),
  };
  globalThis.window = globalThis;
  globalThis.maplibregl = { Map: FakeMap };
  Object.assign(globalThis, {
    innerWidth: 1250,
    innerHeight: 850,
    addEventListener() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    speechSynthesis: {
      getVoices: () => [],
      cancel() {},
      speak(u) {
        spoken.push(u.text);
      },
    },
    SpeechSynthesisUtterance: class {
      constructor(t) {
        this.text = t;
      }
    },
    isSecureContext: true,
    setInterval: () => 42,
    clearInterval: () => {},
  });
  const fix = (p, accuracy = 5) => ({
    coords: { longitude: p[0], latitude: p[1], accuracy },
    timestamp: Date.now(),
  });
  Object.defineProperty(globalThis, 'navigator', {
    value: {
      geolocation: {
        getCurrentPosition(cb) {
          currentFixes++;
          cb(fix(example[0].point));
        },
        watchPosition(cb) {
          watch = cb;
          return 7;
        },
        clearWatch() {
          cleared++;
        },
      },
    },
    configurable: true,
  });
  globalThis.fetch = async (url) => {
    if (url.includes('/planet')) return { json: async () => ({ tiles: ['dummy'] }) };
    if (url.includes('/route?')) {
      const query = JSON.parse(new URL(url).searchParams.get('json'));
      requests.push(query);
      const result = structuredClone(sample);
      if (query.locations.length === 2) result.trip.legs.shift();
      return { ok: true, json: async () => result };
    }
    return { ok: true, json: async () => sample };
  };
  await import('../dist/drive.js');
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  await settle();
  assert.equal(currentFixes, 1);
  assert.match(el('gpsStatus').textContent, /accuracy ±5 m/);
  el('start').onclick();
  await el('live').onclick();
  assert.equal(currentFixes, 2);
  assert.equal(el('body').dataset.screen, 'nav');
  assert.ok(spoken.length > 0);
  el('here').onclick();
  assert.match(spoken.at(-1), /5th Cross Road.*Kerala Pavilion/);
  watch(fix(pickup.path[2]));
  assert.match(el('streetNow').textContent, /12th Main Road/);
  assert.ok(spoken.some((t) => t.includes('You are on 12th Main Road')));
  watch(fix(example[0].point, 100));
  el('here').onclick();
  assert.match(spoken.at(-1), /clearer GPS/);
  assert.match(el('navNote').textContent, /Weak GPS/);
  const drift = [example[0].point[0], example[0].point[1] - 0.00075];
  watch(fix(drift));
  watch(fix(drift));
  await settle();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].locations[0].lat, drift[1]);
  watch(fix(pickup.path.at(-1)));
  assert.equal(el('action').textContent, 'Confirm pickup');
  el('action').onclick();
  assert.match(el('nextStop').textContent, /Drop-off/);
  const alternate = [delivery.path[0][0] - 0.0008, delivery.path[0][1]];
  watch(fix(alternate));
  watch(fix(alternate));
  await settle();
  assert.equal(requests.at(-1).locations.length, 2);
  watch(fix(delivery.path.at(-1)));
  assert.equal(el('body').dataset.screen, 'home');
  el('closeHome').onclick();
  assert.equal(el('action').textContent, 'Mark delivered');
  el('action').onclick();
  assert.equal(el('modalTitle').textContent, 'Delivery complete');
  assert.equal(cleared, 2);
  assert.ok(spoken.some((t) => t.includes('Defence Colony')));
});
