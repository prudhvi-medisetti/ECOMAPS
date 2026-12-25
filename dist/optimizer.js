export class InputError extends Error {}
export class RoutingError extends Error {}

const MAX_STOPS = 100;
const DEFAULT_WEIGHTS = {
  distance: 0.28,
  duration: 0.24,
  deadline: 0.18,
  priority: 0.12,
  waiting: 0.06,
  detour: 0.07,
  fuel: 0.05,
};
const finite = (v, min, max) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

function normalizeWeights(input) {
  const weights = { ...DEFAULT_WEIGHTS, ...(input || {}) };
  if (
    Object.keys(weights).some(
      (key) => !Object.hasOwn(DEFAULT_WEIGHTS, key) || !finite(weights[key], 0, 1),
    )
  )
    throw new InputError('Route weights must be numbers between 0 and 1.');
  const total = Object.values(weights).reduce((sum, weight) => sum + weight, 0);
  if (!total) throw new InputError('At least one route weight must be greater than zero.');
  return Object.fromEntries(Object.entries(weights).map(([key, weight]) => [key, weight / total]));
}

export function validate(b) {
  if (!b || !Array.isArray(b.stops) || b.stops.length < 2 || b.stops.length > MAX_STOPS)
    throw new InputError(`Add a start location and 1–${MAX_STOPS - 1} destinations.`);
  const stops = b.stops.map((s, i) => {
    if (
      !s ||
      typeof s.name !== 'string' ||
      !s.name.trim() ||
      s.name.length > 100 ||
      !finite(s.lat, -90, 90) ||
      !finite(s.lon, -180, 180)
    )
      throw new InputError(`Invalid stop ${i + 1}.`);
    const type = s.type || (i === 0 ? 'start' : 'destination');
    if (!['start', 'depot', 'pickup', 'delivery', 'destination'].includes(type))
      throw new InputError(`Invalid stop type for ${s.name}.`);
    if ((i === 0) !== ['start', 'depot'].includes(type))
      throw new InputError('The first stop must be the start location; other stops cannot be starts.');
    const orderId = typeof s.orderId === 'string' && s.orderId.trim() ? s.orderId.trim() : null;
    if (orderId?.length > 64) throw new InputError(`Order ID is too long for ${s.name}.`);
    if (['pickup', 'delivery'].includes(type) && !orderId)
      throw new InputError(`${type === 'pickup' ? 'Pickup' : 'Delivery'} stops need an order ID.`);
    if (!['pickup', 'delivery'].includes(type) && orderId)
      throw new InputError('Only pickup and delivery stops can have an order ID.');
    if (s.trackingId != null && (typeof s.trackingId !== 'string' || s.trackingId.length > 100))
      throw new InputError(`Invalid tracking ID for ${s.name}.`);
    const deadlineMinutes =
      s.deadlineMinutes == null ? null : s.deadlineMinutes;
    const readyMinutes = s.readyMinutes == null ? 0 : s.readyMinutes;
    const waitMinutes = s.waitMinutes == null ? 0 : s.waitMinutes;
    const serviceMinutes = s.serviceMinutes == null ? 0 : s.serviceMinutes;
    const ageMinutes = s.ageMinutes == null ? 0 : s.ageMinutes;
    const priority = s.priority == null ? 3 : s.priority;
    if (
      !finite(priority, 1, 5) ||
      !Number.isInteger(priority) ||
      !finite(readyMinutes, 0, 1440) ||
      !finite(waitMinutes, 0, 240) ||
      !finite(serviceMinutes, 0, 240) ||
      !finite(ageMinutes, 0, 1440) ||
      (deadlineMinutes != null && !finite(deadlineMinutes, 0, 1440))
    )
      throw new InputError(`Invalid priority, time or service setting for ${s.name}.`);
    return {
      name: s.name.trim(),
      lat: s.lat,
      lon: s.lon,
      type: i === 0 ? 'start' : type === 'depot' ? 'start' : type,
      orderId,
      trackingId: s.trackingId?.trim() || '',
      priority,
      deadlineMinutes,
      readyMinutes,
      waitMinutes,
      serviceMinutes,
      ageMinutes,
    };
  });
  const orders = new Map();
  for (const [index, stop] of stops.entries()) {
    if (!stop.orderId) continue;
    const order = orders.get(stop.orderId) || {};
    if (order[stop.type] != null)
      throw new InputError(`Order ${stop.orderId} has more than one ${stop.type} stop.`);
    order[stop.type] = index;
    orders.set(stop.orderId, order);
  }
  for (const [id, order] of orders) {
    if (order.pickup == null || order.delivery == null)
      throw new InputError(`Order ${id} needs exactly one pickup and one delivery.`);
  }
  if (
    !['distance', 'time', 'emissions', 'balanced'].includes(b.objective) ||
    !['road', 'estimate'].includes(b.mode) ||
    typeof b.roundTrip !== 'boolean'
  )
    throw new InputError('Invalid routing preferences.');
  if (
    !b.vehicle ||
    !['diesel', 'petrol', 'electric'].includes(b.vehicle.type) ||
    !finite(b.vehicle.efficiency, 0.1, 100) ||
    !finite(b.vehicle.factor, 0, 10) ||
    !finite(b.vehicle.unitCost, 0, 10000)
  )
    throw new InputError('Invalid vehicle settings.');
  if (
    ![
      'delivery',
      'food-delivery',
      'courier',
      'traveller',
      'waste',
      'rideshare',
      'emergency-demo',
    ].includes(b.scenario)
  )
    throw new InputError('Invalid scenario.');
  return {
    stops,
    objective: b.objective,
    mode: b.mode,
    roundTrip: b.roundTrip,
    vehicle: {
      type: b.vehicle.type,
      efficiency: b.vehicle.efficiency,
      factor: b.vehicle.factor,
      unitCost: b.vehicle.unitCost,
    },
    scenario: b.scenario,
    weights: normalizeWeights(b.weights),
  };
}

export function haversine(a, b) {
  const r = Math.PI / 180,
    d = (b.lat - a.lat) * r,
    l = (b.lon - a.lon) * r;
  const h = Math.sin(d / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(l / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, h)));
}

export function nearest(matrix, roundTrip) {
  const remaining = new Set(matrix.map((_, i) => i).slice(1)),
    order = [0],
    steps = [];
  while (remaining.size) {
    const from = order.at(-1);
    let best = -1,
      cost = Infinity;
    for (const j of remaining) {
      const x = matrix[from][j];
      if (x !== null && Number.isFinite(x) && x < cost) {
        best = j;
        cost = x;
      }
    }
    if (best < 0)
      throw new RoutingError(
        'Some destinations cannot be reached. Check coordinates or choose another route.',
      );
    steps.push({ from, to: best, cost });
    order.push(best);
    remaining.delete(best);
  }
  if (roundTrip) {
    if (matrix[order.at(-1)][0] === null) throw new RoutingError('Depot return is unreachable.');
    order.push(0);
  }
  return { order, steps };
}

function metrics(km, minutes, v) {
  const energy = km / v.efficiency;
  return { km, minutes, energy, co2: energy * v.factor, cost: energy * v.unitCost };
}

function sum(m, order) {
  let total = 0;
  for (let i = 1; i < order.length; i++) {
    const x = m[order[i - 1]][order[i]];
    if (x === null || !Number.isFinite(x)) throw new RoutingError('Route has an unreachable leg.');
    total += x;
  }
  return total;
}

function validateMatrix(matrix, size) {
  if (
    !Array.isArray(matrix) ||
    matrix.length !== size ||
    matrix.some(
      (row) =>
        !Array.isArray(row) ||
        row.length !== size ||
        row.some(
          (value) => value !== null && (typeof value !== 'number' || !Number.isFinite(value) || value < 0),
        ),
    )
  )
    throw new RoutingError('Routing provider returned an invalid or incomplete matrix.');
  return matrix;
}

function eligibleStops(stops, remaining, visited) {
  return [...remaining].filter((i) => {
    const stop = stops[i];
    if (stop.type !== 'delivery') return true;
    const pickup = stops.findIndex(
      (candidate) => candidate.type === 'pickup' && candidate.orderId === stop.orderId,
    );
    return visited.has(pickup);
  });
}

function topologicalOriginal(stops, roundTrip) {
  const remaining = new Set(stops.map((_, i) => i).slice(1)),
    visited = new Set([0]),
    order = [0];
  while (remaining.size) {
    const next = [...remaining].find((i) => {
      const stop = stops[i];
      if (stop.type !== 'delivery') return true;
      const pickup = stops.findIndex(
        (candidate) => candidate.type === 'pickup' && candidate.orderId === stop.orderId,
      );
      return visited.has(pickup);
    });
    if (next == null) throw new InputError('Pickup and delivery order constraints cannot be satisfied.');
    remaining.delete(next);
    visited.add(next);
    order.push(next);
  }
  if (roundTrip) order.push(0);
  return order;
}

function normalizedComponents(candidates) {
  const keys = ['distance', 'duration', 'deadline', 'priority', 'waiting', 'detour', 'fuel'];
  const max = Object.fromEntries(
    keys.map((key) => [key, Math.max(0, ...candidates.map((candidate) => candidate.raw[key]))]),
  );
  return candidates.map((candidate) => {
    const components = Object.fromEntries(
      keys.map((key) => [key, max[key] > 0 ? candidate.raw[key] / max[key] : 0]),
    );
    return {
      ...candidate,
      components,
      score: keys.reduce(
        (score, key) => score + candidate.weights[key] * components[key],
        0,
      ),
    };
  });
}

function weightedGreedy(stops, distance, duration, input) {
  const order = [0],
    visited = new Set([0]),
    remaining = new Set(stops.map((_, i) => i).slice(1)),
    steps = [];
  let elapsed = 0;
  while (remaining.size) {
    const from = order.at(-1),
      eligible = eligibleStops(stops, remaining, visited);
    if (!eligible.length)
      throw new RoutingError(
        'No eligible destination remains. Check pickup links and road reachability.',
      );
    const reachable = eligible.filter(
      (i) =>
        Number.isFinite(distance[from][i]) &&
        distance[from][i] !== null &&
        Number.isFinite(duration[from][i]) &&
        duration[from][i] !== null,
    );
    if (!reachable.length)
      throw new RoutingError('Some destinations cannot be reached with the selected routing provider.');
    const candidates = reachable.map((i) => {
      const stop = stops[i],
        km = distance[from][i],
        driveMinutes = duration[from][i],
        arrivalMinutes = elapsed + driveMinutes,
        waitingMinutes =
          Math.max(0, stop.readyMinutes - arrivalMinutes) + stop.waitMinutes,
        dwellMinutes = waitingMinutes + stop.serviceMinutes,
        slackMinutes =
          stop.deadlineMinutes == null
            ? null
            : stop.deadlineMinutes - arrivalMinutes - dwellMinutes,
        alternative = Math.min(
          Infinity,
          ...[...remaining]
            .filter((j) => j !== i)
            .map((j) => distance[from][j])
            .filter((value) => Number.isFinite(value) && value !== null),
        ),
        continuation = Math.min(
          Infinity,
          ...[...remaining]
            .filter((j) => j !== i)
            .map((j) => distance[i][j])
            .filter((value) => Number.isFinite(value) && value !== null),
        ),
        detourKm =
          Number.isFinite(alternative) && Number.isFinite(continuation)
            ? Math.max(0, km + continuation - alternative)
            : km,
        urgency =
          slackMinutes == null
            ? 0
            : slackMinutes < 0
              ? 1 + Math.abs(slackMinutes) / Math.max(1, stop.deadlineMinutes)
              : 1 / (slackMinutes + 1);
      return {
        i,
        stop,
        km,
        driveMinutes,
        arrivalMinutes,
        waitingMinutes,
        dwellMinutes,
        slackMinutes,
        deadlineFeasible: slackMinutes == null || slackMinutes >= 0,
        weights: input.weights,
        raw: {
          distance: km,
          duration: driveMinutes + dwellMinutes,
          deadline: urgency,
          priority: (5 - Math.min(5, stop.priority + Math.floor(stop.ageMinutes / 30))) / 4,
          waiting: waitingMinutes,
          detour: detourKm,
          fuel: km / input.vehicle.efficiency,
        },
      };
    });
    const feasible = candidates.filter((candidate) => candidate.deadlineFeasible),
      scored = normalizedComponents(feasible.length ? feasible : candidates);
    let chosen;
    if (input.objective === 'balanced') {
      chosen = scored.reduce((best, candidate) =>
        candidate.score < best.score ||
        (candidate.score === best.score && candidate.km < best.km)
          ? candidate
          : best,
      );
    } else {
      const metric =
        input.objective === 'time'
          ? (candidate) => candidate.driveMinutes + candidate.dwellMinutes
          : (candidate) => candidate.km;
      chosen = scored.reduce((best, candidate) =>
        metric(candidate) < metric(best) ||
        (metric(candidate) === metric(best) && candidate.km < best.km)
          ? candidate
          : best,
      );
      chosen = { ...chosen, score: metric(chosen) };
    }
    const reasons = eligible
      .filter((i) => !reachable.includes(i))
      .map((i) => ({ index: i, reason: 'Unreachable from the current stop.' }));
    for (const i of remaining) {
      if (eligible.includes(i) && feasible.length && !candidates.find((candidate) => candidate.i === i)?.deadlineFeasible)
        reasons.push({ index: i, reason: 'Deadline cannot be met from the current route position.' });
      if (!eligible.includes(i)) {
        const stop = stops[i];
        reasons.push({
          index: i,
          reason: `Order ${stop.orderId} must be picked up before delivery.`,
        });
      }
    }
    const selected = {
      from,
      to: chosen.i,
      cost:
        input.objective === 'time'
          ? chosen.driveMinutes + chosen.dwellMinutes
          : input.objective === 'balanced'
            ? chosen.score
            : chosen.km,
      score: chosen.score,
      components: chosen.components,
      travelMinutes: chosen.driveMinutes,
      waitMinutes: chosen.waitingMinutes,
      serviceMinutes: chosen.stop.serviceMinutes,
      arrivalMinutes: chosen.arrivalMinutes + chosen.dwellMinutes,
      deadlineSlackMinutes: chosen.slackMinutes,
      deadlineFeasible: chosen.deadlineFeasible,
      ineligible: reasons,
      eligible: scored.map((candidate) => candidate.i),
    };
    steps.push(selected);
    order.push(chosen.i);
    visited.add(chosen.i);
    remaining.delete(chosen.i);
    elapsed += chosen.driveMinutes + chosen.dwellMinutes;
  }
  if (input.roundTrip) {
    if (distance[order.at(-1)][0] === null || !Number.isFinite(distance[order.at(-1)][0]))
      throw new RoutingError('Depot return is unreachable.');
    order.push(0);
  }
  return { order, steps };
}

function schedule(stops, order, duration) {
  let elapsed = 0,
    waitMinutes = 0,
    serviceMinutes = 0;
  const arrivals = [];
  for (let i = 1; i < order.length; i++) {
    const from = order[i - 1],
      to = order[i],
      stop = stops[to];
    elapsed += duration[from][to];
    const arrivalMinutes = elapsed,
      wait = Math.max(0, stop.readyMinutes - arrivalMinutes) + stop.waitMinutes,
      dwell = wait + stop.serviceMinutes;
    elapsed += dwell;
    waitMinutes += wait;
    serviceMinutes += stop.serviceMinutes;
    arrivals.push({
      index: to,
      arrivalMinutes: elapsed,
      waitMinutes: wait,
      deadlineMinutes: stop.deadlineMinutes,
      deadlineFeasible: stop.deadlineMinutes == null || elapsed <= stop.deadlineMinutes,
    });
  }
  return { waitMinutes, serviceMinutes, dwellMinutes: waitMinutes + serviceMinutes, arrivals };
}

function balancedRouteMetrics(route, stops, distance, vehicle) {
  const priorityWeight = route.arrivals.reduce((sum, arrival) => {
    const stop = stops[arrival.index],
      priority = Math.min(5, stop.priority + Math.floor(stop.ageMinutes / 30));
    return sum + arrival.arrivalMinutes * priority;
  }, 0);
  const deadlineCost = route.arrivals.reduce((sum, arrival) => {
    if (arrival.deadlineMinutes == null) return sum;
    const slack = arrival.deadlineMinutes - arrival.arrivalMinutes;
    return sum + (slack < 0 ? 1 + Math.abs(slack) : 1 / (slack + 1));
  }, 0);
  const remaining = new Set(stops.map((_, i) => i).slice(1));
  let detour = 0,
    current = 0;
  for (const to of route.order.slice(1).filter((i) => i !== 0)) {
    const leg = distance[current][to];
    remaining.delete(to);
    const direct = Math.min(
        Infinity,
        ...[...remaining].map((i) => distance[current][i]).filter(Number.isFinite),
      ),
      continuation = Math.min(
        Infinity,
        ...[...remaining].map((i) => distance[to][i]).filter(Number.isFinite),
      );
    detour +=
      Number.isFinite(direct) && Number.isFinite(continuation)
        ? Math.max(0, leg + continuation - direct)
        : leg;
    current = to;
  }
  return {
    distance: route.km,
    duration: route.minutes,
    deadline: deadlineCost,
    priority: priorityWeight,
    waiting: route.waitMinutes,
    detour,
    fuel: route.energy,
  };
}

function coords(stops) {
  return stops.map((s) => `${s.lon},${s.lat}`).join(';');
}

export function osrmProvider(base, fetcher = fetch) {
  const root = base.replace(/\/$/, '');
  async function request(path) {
    try {
      const response = await fetcher(root + path, {
        signal: AbortSignal.timeout(12000),
        headers: { 'User-Agent': 'EcoRouteAcademic/1.0' },
      });
      if (!response.ok) throw Error('HTTP ' + response.status);
      const result = await response.json();
      if (result.code !== 'Ok') throw Error(result.message || result.code);
      return result;
    } catch (e) {
      throw new RoutingError(
        'Road routing unavailable: ' + e.message + '. Try again or explicitly select estimated mode.',
      );
    }
  }
  return {
    async matrix(stops) {
      const r = await request(`/table/v1/driving/${coords(stops)}?annotations=distance,duration`);
      if (!r.distances || !r.durations)
        throw new RoutingError('Routing provider did not return both distance and time matrices.');
      return {
        distance: r.distances.map((row) => row.map((x) => (x === null ? null : x / 1000))),
        time: r.durations.map((row) => row.map((x) => (x === null ? null : x / 60))),
      };
    },
    async route(stops, order) {
      const r = await request(
        `/route/v1/driving/${coords(order.map((i) => stops[i]))}?overview=full&geometries=geojson&steps=false`,
      );
      const route = r.routes?.[0];
      if (!route?.geometry?.coordinates) throw new RoutingError('Road geometry missing.');
      return {
        km: route.distance / 1000,
        minutes: route.duration / 60,
        geometry: route.geometry.coordinates,
      };
    },
  };
}

export async function optimize(input, provider) {
  const b = validate(input),
    { stops, vehicle, roundTrip, mode, objective } = b;
  let distance, time;
  if (mode === 'road') {
    if (!provider?.matrix || !provider?.route)
      throw new RoutingError('Road routing provider is not configured.');
    ({ distance, time } = await provider.matrix(stops));
    validateMatrix(distance, stops.length);
    validateMatrix(time, stops.length);
  } else {
    distance = stops.map((a) => stops.map((z) => haversine(a, z)));
    time = distance.map((row) => row.map((km) => (km / 30) * 60));
  }
  const matrix =
    objective === 'time'
      ? time
      : objective === 'emissions'
        ? distance.map((row) =>
            row.map((km) => (km === null ? null : (km / vehicle.efficiency) * vehicle.factor)),
          )
        : distance;
  const constrained = stops.some(
    (stop) =>
      stop.type === 'pickup' ||
      stop.type === 'delivery' ||
      stop.priority !== 3 ||
      stop.deadlineMinutes != null ||
      stop.readyMinutes > 0 ||
      stop.waitMinutes > 0 ||
      stop.serviceMinutes > 0,
  );
  const { order, steps } =
    constrained || objective === 'balanced'
      ? weightedGreedy(stops, distance, time, b)
      : nearest(matrix, roundTrip);
  const baselineOrder = topologicalOriginal(stops, roundTrip);
  async function calc(seq) {
    const timing = schedule(stops, seq, time);
    if (mode === 'road') {
      const r = await provider.route(stops, seq);
      if (
        !r ||
        !finite(r.km, 0, Number.MAX_VALUE) ||
        !finite(r.minutes, 0, Number.MAX_VALUE) ||
        !Array.isArray(r.geometry) ||
        r.geometry.length < 2 ||
        r.geometry.some(
          (point) =>
            !Array.isArray(point) ||
            point.length !== 2 ||
            !finite(point[0], -180, 180) ||
            !finite(point[1], -90, 90),
        )
      )
        throw new RoutingError('Routing provider returned invalid route geometry or totals.');
      return {
        ...metrics(r.km, r.minutes + timing.dwellMinutes, vehicle),
        travelMinutes: r.minutes,
        dwellMinutes: timing.dwellMinutes,
        waitMinutes: timing.waitMinutes,
        serviceMinutes: timing.serviceMinutes,
        arrivals: timing.arrivals,
        geometry: r.geometry,
        order: seq,
      };
    }
    const travelKm = sum(distance, seq),
      travelMinutes = sum(time, seq);
    return {
      ...metrics(travelKm, travelMinutes + timing.dwellMinutes, vehicle),
      travelMinutes,
      dwellMinutes: timing.dwellMinutes,
      waitMinutes: timing.waitMinutes,
      serviceMinutes: timing.serviceMinutes,
      arrivals: timing.arrivals,
      geometry: seq.map((i) => [stops[i].lon, stops[i].lat]),
      order: seq,
    };
  }
  const baseline = await calc(baselineOrder),
    optimized = await calc(order),
    savings = {};
  for (const k of ['km', 'minutes', 'energy', 'co2', 'cost']) savings[k] = baseline[k] - optimized[k];
  savings.percent = baseline.km ? (100 * savings.km) / baseline.km : 0;
  const objectiveKey = { distance: 'km', time: 'minutes', emissions: 'co2' }[objective];
  let better,
    balancedComparison = null;
  if (objective === 'balanced') {
    const baselineMetrics = balancedRouteMetrics(baseline, stops, distance, vehicle),
      optimizedMetrics = balancedRouteMetrics(optimized, stops, distance, vehicle),
      ranges = Object.fromEntries(
        Object.keys(b.weights).map((key) => [
          key,
          Math.max(1e-9, baselineMetrics[key], optimizedMetrics[key]),
        ]),
      );
    const score = (components) =>
      Object.keys(b.weights).reduce(
        (total, key) => total + b.weights[key] * (components[key] / ranges[key]),
        0,
      );
    balancedComparison = {
      baselineScore: score(baselineMetrics),
      optimizedScore: score(optimizedMetrics),
    };
    better = balancedComparison.optimizedScore <= balancedComparison.baselineScore + 1e-9;
  } else better = optimized[objectiveKey] <= baseline[objectiveKey] + 1e-9;
  const impossibleDeadlines = optimized.arrivals
    .filter((arrival) => !arrival.deadlineFeasible)
    .map((arrival) => ({
      index: arrival.index,
      name: stops[arrival.index].name,
      orderId: stops[arrival.index].orderId,
      deadlineMinutes: arrival.deadlineMinutes,
      arrivalMinutes: arrival.arrivalMinutes,
      lateByMinutes: arrival.arrivalMinutes - arrival.deadlineMinutes,
    }));
  return {
    input: b,
    baseline,
    optimized,
    savings,
    steps,
    distanceMatrix: distance,
    durationMatrix: time,
    impossibleDeadlines,
    balancedComparison,
    better,
    source:
      mode === 'road'
        ? 'OSRM road network (no live traffic)'
        : 'Haversine straight-line estimate; 30 km/h assumed',
    createdAt: new Date().toISOString(),
  };
}
