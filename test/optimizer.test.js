import { test } from 'node:test';
import assert from 'node:assert/strict';
import { optimize, nearest, haversine, validate, osrmProvider } from '../src/optimizer.js';
const input = {
  stops: [
    { name: 'Depot', lat: 19, lon: 72 },
    { name: 'Far', lat: 19, lon: 72.4 },
    { name: 'Near', lat: 19, lon: 72.1 },
    { name: 'Mid', lat: 19, lon: 72.2 },
  ],
  vehicle: { type: 'diesel', efficiency: 12, factor: 2.68, unitCost: 90 },
  roundTrip: true,
  mode: 'estimate',
  objective: 'distance',
  scenario: 'delivery',
};
test('greedy visits nearest and returns depot', async () => {
  const r = await optimize(input);
  assert.deepEqual(r.optimized.order, [0, 2, 3, 1, 0]);
  assert.ok(r.savings.km > 0);
  assert.ok(Math.abs(r.savings.co2 - (r.savings.km / 12) * 2.68) < 1e-8);
});
test('nearest-neighbour greedy visits the closest next stop and does not return unless requested', () => {
  const result = nearest(
    [
      [0, 7, 2, 5],
      [6, 0, 1, 3],
      [8, 4, 0, 2],
      [5, 3, 4, 0],
    ],
    false,
  );
  assert.deepEqual(result.order, [0, 2, 3, 1]);
  assert.deepEqual(result.steps.map((step) => step.cost), [2, 2, 3]);
});
test('open trip and electric settings', async () => {
  const r = await optimize({
    ...input,
    roundTrip: false,
    vehicle: { type: 'electric', efficiency: 6, factor: 0.7, unitCost: 8 },
  });
  assert.equal(r.optimized.order.length, 4);
  assert.ok(Math.abs(r.optimized.co2 - (r.optimized.km / 6) * 0.7) < 1e-8);
});
test('bad coordinates and missing fields rejected', () => {
  assert.throws(() =>
    validate({ ...input, stops: [...input.stops, { name: 'bad', lat: null, lon: 0 }] }),
  );
  assert.throws(() => validate({}));
});
test('asymmetric and unreachable matrix', () => {
  assert.deepEqual(
    nearest(
      [
        [0, 3, 1],
        [8, 0, 1],
        [9, 2, 0],
      ],
      false,
    ).order,
    [0, 2, 1],
  );
  assert.throws(() =>
    nearest(
      [
        [0, null],
        [1, 0],
      ],
      false,
    ),
  );
});
test('haversine zero and one degree latitude', () => {
  assert.equal(haversine(input.stops[0], input.stops[0]), 0);
  assert.ok(Math.abs(haversine({ lat: 0, lon: 0 }, { lat: 1, lon: 0 }) - 111.195) < 0.01);
});
test('road provider mocked responses retain geometry and source', async () => {
  const provider = {
    matrix: async () => ({
      distance: [
        [0, 5, 2, 3],
        [5, 0, 2, 1],
        [2, 2, 0, 1],
        [3, 1, 1, 0],
      ],
      time: [
        [0, 10, 3, 5],
        [10, 0, 3, 2],
        [3, 3, 0, 1],
        [5, 2, 1, 0],
      ],
    }),
    route: async (stops, order) => ({
      km: order[1] === 1 ? 12 : 8,
      minutes: 20,
      geometry: order.map((i) => [stops[i].lon, stops[i].lat]),
    }),
  };
  const r = await optimize({ ...input, mode: 'road' }, provider);
  assert.equal(r.savings.km, 4);
  assert.match(r.source, /OSRM/);
});
test('road provider failures surfaced without fake road data', async () => {
  const p = osrmProvider('https://example.invalid', async () => {
    throw Error('offline');
  });
  await assert.rejects(() => optimize({ ...input, mode: 'road' }, p), /Road routing unavailable/);
});
test('food delivery greedy route never visits a customer before its pickup', async () => {
  const stops = [
    { name: 'Current location', lat: 19, lon: 72 },
    { name: 'Customer A', lat: 19, lon: 72.001, type: 'delivery', orderId: 'A' },
    { name: 'Restaurant A', lat: 19, lon: 72.01, type: 'pickup', orderId: 'A', waitMinutes: 8 },
    { name: 'Customer B', lat: 19.002, lon: 72.002, type: 'delivery', orderId: 'B' },
    { name: 'Restaurant B', lat: 19.01, lon: 72.01, type: 'pickup', orderId: 'B' },
  ];
  const r = await optimize({ ...input, stops, objective: 'balanced', scenario: 'food-delivery' });
  for (const id of ['A', 'B']) {
    const pickup = r.optimized.order.indexOf(stops.findIndex((s) => s.type === 'pickup' && s.orderId === id));
    const delivery = r.optimized.order.indexOf(
      stops.findIndex((s) => s.type === 'delivery' && s.orderId === id),
    );
    assert.ok(pickup < delivery, `Order ${id} is picked up before delivery`);
  }
  assert.ok(r.optimized.waitMinutes >= 8);
  assert.ok(r.steps[0].ineligible.some((x) => x.index === 1 && /picked up/.test(x.reason)));
});
test('detects missed deadlines and accepts twenty parcel destinations', async () => {
  const stops = [
    { name: 'Warehouse', lat: 19, lon: 72, type: 'start' },
    { name: 'Late parcel', lat: 19, lon: 72.01, deadlineMinutes: 0, trackingId: 'PKG-1' },
    ...Array.from({ length: 19 }, (_, i) => ({
      name: `Parcel ${i + 2}`,
      lat: 19 + (i + 1) * 0.001,
      lon: 72,
    })),
  ];
  const r = await optimize({ ...input, stops, roundTrip: false, scenario: 'courier' });
  assert.equal(r.input.stops.length, 21);
  assert.equal(r.optimized.order.length, 21);
  assert.ok(r.impossibleDeadlines.some((deadline) => deadline.orderId === null));
  assert.equal(r.input.stops[1].trackingId, 'PKG-1');
});
test('rejects unpaired pickup and delivery records', () => {
  assert.throws(
    () =>
      validate({
        ...input,
        stops: [
          input.stops[0],
          { ...input.stops[1], type: 'delivery', orderId: 'orphan' },
        ],
      }),
    /exactly one pickup and one delivery/,
  );
});
test('balanced scoring gives aged orders more priority without changing shortest-distance mode', async () => {
  const stops = [
    { name: 'Start', lat: 19, lon: 72 },
    { name: 'Older', lat: 19.001, lon: 72, priority: 1, ageMinutes: 120 },
    { name: 'Newer', lat: 19.001, lon: 72, priority: 1, ageMinutes: 0 },
  ];
  const distanceStops = [
    stops[0],
    { name: 'Far aged', lat: 19.002, lon: 72, priority: 5, ageMinutes: 120 },
    { name: 'Nearest', lat: 19.0001, lon: 72, priority: 1, ageMinutes: 0 },
  ];
  const balanced = await optimize({ ...input, stops, objective: 'balanced', roundTrip: false });
  const shortest = await optimize({
    ...input,
    stops: distanceStops,
    objective: 'distance',
    roundTrip: false,
  });
  assert.equal(balanced.steps[0].to, 1);
  assert.equal(shortest.steps[0].to, 2);
});
test('traveller visit durations are included in journey ETA', async () => {
  const stops = [
    { name: 'Start', lat: 19, lon: 72 },
    { name: 'Museum', lat: 19.01, lon: 72, serviceMinutes: 45 },
    { name: 'Temple', lat: 19.02, lon: 72, serviceMinutes: 20 },
  ];
  const r = await optimize({ ...input, stops, scenario: 'traveller', roundTrip: false });
  assert.equal(r.optimized.dwellMinutes, 65);
  assert.equal(r.optimized.minutes, r.optimized.travelMinutes + 65);
  assert.equal(r.optimized.arrivals.length, 2);
});
test('rejects invalid routing matrices and all-zero balanced weights', async () => {
  const provider = {
    matrix: async () => ({ distance: [[0, -1], [1, 0]], time: [[0, 1], [1, 0]] }),
    route: async () => ({ km: 1, minutes: 1, geometry: [[72, 19], [72.1, 19]] }),
  };
  await assert.rejects(
    () => optimize({ ...input, stops: input.stops.slice(0, 2), mode: 'road' }, provider),
    /invalid or incomplete matrix/,
  );
  assert.throws(
    () =>
      validate({
        ...input,
        objective: 'balanced',
        weights: {
          distance: 0,
          duration: 0,
          deadline: 0,
          priority: 0,
          waiting: 0,
          detour: 0,
          fuel: 0,
        },
      }),
    /At least one route weight/,
  );
});
