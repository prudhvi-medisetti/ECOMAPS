// Coordinates throughout the app are [longitude, latitude].
export const example = [
  { name: '5th Cross Road', detail: 'Indiranagar, Bengaluru', point: [77.63881, 12.970105] },
  { name: 'Kerala Pavilion', detail: '1st Cross Road, Indiranagar', point: [77.641523, 12.972322] },
  { name: 'Defence Colony', detail: '3rd Main Road, Indiranagar', point: [77.643813, 12.975921] },
];
export const profiles = {
  motorcycle: 'Motorcycle',
  auto: 'Car',
  bicycle: 'Bicycle',
  pedestrian: 'Walk',
};
export function geolocationError(error, supported = true, secure = true) {
  if (!supported) return 'This browser does not support GPS. Choose a starting location on the map.';
  if (!secure) return 'GPS needs HTTPS or localhost. Open a secure site or choose a map pin.';
  if (error?.code === 1)
    return 'Location permission denied. Allow location access in browser settings, then retry or choose a map pin.';
  if (error?.code === 2)
    return 'Device location is unavailable. Check that location services are enabled, then retry or choose a map pin.';
  if (error?.code === 3)
    return 'Location request timed out. Move to an open area and retry, or choose a map pin.';
  return 'Unable to get a location. Check device location services and try again, or choose a map pin.';
}
const nodeApi = globalThis.document?.querySelector?.('meta[name="ecoroute-api"]')?.content === 'node';
export const rad = Math.PI / 180;
export function valid(p) {
  return (
    Array.isArray(p) &&
    p.length === 2 &&
    p.every(Number.isFinite) &&
    Math.abs(p[0]) <= 180 &&
    Math.abs(p[1]) < 85.05
  );
}
export const meters = (a, b) =>
  111195 * Math.hypot((a[0] - b[0]) * Math.cos(((a[1] + b[1]) * rad) / 2), a[1] - b[1]);
export const heading = (a, b) => Math.atan2((b[0] - a[0]) * Math.cos(a[1] * rad), b[1] - a[1]) / rad;
export const interpolate = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
export const lengthText = (m) =>
  m >= 1000 ? (m / 1000).toFixed(2) + ' km' : Math.round(Math.max(0, m)) + ' m';
export const timeText = (s) => {
  const m = Math.max(1, Math.round(s / 60));
  return m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min';
};
export function coords(text) {
  const pair = text.trim().match(/^(-?\d{1,3}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)$/);
  if (!pair) return null;
  const p = [+pair[2], +pair[1]];
  if (!valid(p)) throw Error('Enter latitude first, then longitude.');
  return p;
}
export function decode(line) {
  let lat = 0,
    lon = 0,
    i = 0,
    points = [];
  function read() {
    let x = 0,
      s = 0,
      b;
    do {
      if (i >= line.length || s > 30) throw Error('Incomplete road path.');
      b = line.charCodeAt(i++) - 63;
      x |= (b & 31) << s;
      s += 5;
    } while (b >= 32);
    return x & 1 ? ~(x >>> 1) : x >>> 1;
  }
  while (i < line.length) {
    lat += read();
    lon += read();
    points.push([lon / 1e6, lat / 1e6]);
  }
  return points;
}
export function unpack(data, expected) {
  const legs = data?.trip?.legs;
  if (!Array.isArray(legs) || legs.length !== expected)
    throw Error('No road route found. Move the pins closer to a public road.');
  return legs.map((l) => {
    const path = typeof l.shape === 'string' ? decode(l.shape) : l.shape?.coordinates;
    if (!path || path.length < 2 || !path.every(valid) || !l.maneuvers?.length)
      throw Error('Incomplete route. Check that your stops are distinct.');
    const dist = [0];
    for (let i = 1; i < path.length; i++) dist.push(dist[i - 1] + meters(path[i - 1], path[i]));
    const steps = l.maneuvers.map((m) => ({
      type: m.type,
      at: dist[m.begin_shape_index],
      to: dist[m.end_shape_index],
      text: m.instruction || 'Continue straight.',
      street: m.street_names?.[0] || '',
      seconds: m.time,
    }));
    if (
      !steps.every((s) => Number.isFinite(s.at) && Number.isFinite(s.to)) ||
      !Number.isFinite(l.summary?.time) ||
      dist.at(-1) < 1
    )
      throw Error('Road directions are incomplete.');
    return {
      path,
      dist,
      steps,
      total: dist.at(-1),
      metres: l.summary.length * 1000,
      seconds: l.summary.time,
    };
  });
}
export function routeQuery(points, mode) {
  if (!Object.hasOwn(profiles, mode) || points.length < 2 || points.length > 50 || !points.every(valid))
    throw Error('Choose valid stops and a vehicle.');
  const locations = points.map(([lon, lat], i) => {
    if (i && meters(points[i - 1], points[i]) < 5)
      throw Error('Choose different stops at least 5 metres apart.');
    return { lon, lat, type: 'break' };
  });
  return {
    locations,
    costing: mode,
    costing_options: { [mode]: { shortest: true } },
    units: 'kilometers',
    language: 'en-US',
    shape_format: 'polyline6',
  };
}
export async function fetchRoute(points, mode, signal) {
  if (!Array.isArray(points) || points.length < 2 || points.length > 50 || !points.every(valid))
    throw Error('Choose between 2 and 50 valid route locations.');
  const routedPoints = [],
    indexMap = [];
  for (const point of points) {
    if (!routedPoints.length || meters(routedPoints.at(-1), point) >= 5) routedPoints.push(point);
    indexMap.push(routedPoints.length - 1);
  }
  if (routedPoints.length < 2) throw Error('Choose route locations at least 5 metres apart overall.');
  const q = routeQuery(routedPoints, mode);
  const url = nodeApi
    ? '/api/navigation/route'
    : 'https://valhalla1.openstreetmap.de/route?json=' + encodeURIComponent(JSON.stringify(q));
  let r;
  try {
    r = await fetch(url, {
      method: nodeApi ? 'POST' : 'GET',
      headers: {
        ...(nodeApi ? { 'Content-Type': 'application/json' } : {}),
        'X-Client-Id': 'EcoRouteDrive/2.0',
      },
      ...(nodeApi ? { body: JSON.stringify(q) } : {}),
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal,
    });
  } catch {
    throw Error('Routing service unavailable. Check your connection and try again.');
  }
  if (r.status === 429) throw Error('Routing service is busy. Please retry in a minute.');
  if (!r.ok)
    throw Error(
      r.status >= 500
        ? 'Road server unavailable. Try again.'
        : 'No route found. Check the pins and vehicle type.',
    );
  const routedLegs = unpack(await r.json(), routedPoints.length - 1),
    legs = [];
  for (let i = 0; i < points.length - 1; i++) {
    if (indexMap[i] === indexMap[i + 1]) {
      const metresAway = meters(points[i], points[i + 1]),
        total = Math.max(1, metresAway);
      legs.push({
        path: [points[i], points[i + 1]],
        dist: [0, total],
        steps: [{ type: 0, at: 0, to: total, text: 'Continue to the next stop.', street: '', seconds: 0 }],
        total,
        metres: metresAway,
        seconds: 0,
      });
    } else legs.push(routedLegs[indexMap[i + 1] - 1]);
  }
  for (let i = 0; i < legs.length; i++) {
    if (meters(legs[i].path[0], points[i]) > 180 || meters(legs[i].path.at(-1), points[i + 1]) > 180)
      throw Error('A pin is too far from a routable road. Choose a closer entrance.');
  }
  return legs;
}

async function fetchRouteResponse(points, mode, objective, includeAlternates, signal) {
  const query = routeQuery(points, mode);
  query.costing_options[mode].shortest = objective === 'shortest';
  if (includeAlternates) query.alternates = 2;
  const url = nodeApi
    ? '/api/navigation/route'
    : 'https://valhalla1.openstreetmap.de/route?json=' + encodeURIComponent(JSON.stringify(query));
  let response;
  try {
    response = await fetch(url, {
      method: nodeApi ? 'POST' : 'GET',
      headers: {
        ...(nodeApi ? { 'Content-Type': 'application/json' } : {}),
        'X-Client-Id': 'EcoRouteDrive/2.0',
      },
      ...(nodeApi
        ? { body: JSON.stringify({ ...query, objective, includeAlternates }) }
        : {}),
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal,
    });
  } catch {
    throw Error('Routing service unavailable. Check your connection and try again.');
  }
  if (response.status === 429) throw Error('Routing service is busy. Please retry in a minute.');
  if (!response.ok)
    throw Error(
      response.status >= 500
        ? 'Road server unavailable. Try again.'
        : 'No route found. Check the pins and vehicle type.',
    );
  return response.json();
}

function routeCandidate(id, response, expectedLegs) {
  const value = response?.trip ? response : { trip: response },
    legs = unpack(value, expectedLegs);
  return {
    id,
    provider: 'Valhalla',
    legs,
    distanceKm: legs.reduce((total, leg) => total + leg.metres / 1000, 0),
    durationMinutes: legs.reduce((total, leg) => total + leg.seconds / 60, 0),
    signature: legs
      .map((leg) => {
        const path = leg.path,
          points = [path[0], path[Math.floor(path.length / 2)], path.at(-1)];
        return points.map((point) => point.map((coordinate) => coordinate.toFixed(5)).join(',')).join('>');
      })
      .join('|'),
  };
}

export async function fetchRouteChoices(points, mode, signal) {
  if (!Array.isArray(points) || points.length < 2 || points.length > 50 || !points.every(valid))
    throw Error('Choose between 2 and 50 valid route locations.');
  routeQuery(points, mode);
  let alternateWarning = '';
  const fastestRequest = async () => {
    if (points.length !== 2)
      return fetchRouteResponse(points, mode, 'fastest', false, signal);
    try {
      return await fetchRouteResponse(points, mode, 'fastest', true, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      alternateWarning = 'The provider could not return extra alternates; comparing its primary routes.';
      return fetchRouteResponse(points, mode, 'fastest', false, signal);
    }
  };
  const [fastestResult, shortestResult] = await Promise.allSettled([
    fastestRequest(),
    fetchRouteResponse(points, mode, 'shortest', false, signal),
  ]);
  if (fastestResult.status === 'rejected') throw fastestResult.reason;
  const fastestData = fastestResult.value,
    fastest = routeCandidate('fastest', fastestData, points.length - 1),
    routes = [fastest],
    warnings = alternateWarning ? [alternateWarning] : [];
  if (shortestResult.status === 'fulfilled') {
    routes.push(routeCandidate('shortest', shortestResult.value, points.length - 1));
  } else {
    warnings.push(`Shortest route unavailable: ${shortestResult.reason.message}`);
  }
  const alternates = Array.isArray(fastestData.alternates) ? fastestData.alternates : [];
  for (const [index, response] of alternates.entries()) {
    try {
      const candidate = routeCandidate(`alternative-${index + 1}`, response, points.length - 1);
      if (!routes.some((route) => route.signature === candidate.signature))
        routes.push(candidate);
    } catch {
      warnings.push('An incomplete route alternative returned by the provider was omitted.');
    }
  }
  return { routes, warnings, hasDistinctAlternative: new Set(routes.map((route) => route.signature)).size > 1 };
}
export async function search(text, center, signal) {
  const q = text.trim(),
    p = coords(q);
  if (p) return [{ point: p, name: 'Map pin', detail: q }];
  if (q.length < 3) throw Error('Enter at least three characters.');
  const args = new URLSearchParams({
    q,
    lang: 'en',
    limit: '7',
    lon: center[0].toFixed(3),
    lat: center[1].toFixed(3),
  });
  let response;
  try {
    response = await fetch(
      (nodeApi ? '/api/navigation/search?' : 'https://photon.komoot.io/api/?') + args,
      {
        signal,
        referrerPolicy: 'no-referrer',
      },
    );
  } catch {}
  if (!response?.ok) throw Error('Search unavailable. Use a map pin or paste latitude, longitude.');
  const result = await response.json();
  return result.features
    .filter((f) => valid(f.geometry?.coordinates))
    .map(({ properties: a, geometry: g }) => {
      const street = [a.housenumber, a.street].filter(Boolean).join(' ');
      const name = a.name || street || a.city || a.district || 'Map pin';
      const detail = [
        ...new Set([street, a.district, a.city, a.state, a.country].filter((t) => t && t !== name)),
      ].join(', ');
      return { name, detail, point: g.coordinates };
    });
}
export function along(leg, m) {
  const { dist, path } = leg;
  let j = 1;
  while (j < dist.length - 1 && dist[j] < m) j++;
  return interpolate(
    path[j - 1],
    path[j],
    Math.min(1, Math.max(0, (m - dist[j - 1]) / (dist[j] - dist[j - 1] || 1))),
  );
}
// Snap only to the active leg. At crossings prefer a segment near the last fix.
export function snap(leg, point, last = 0) {
  let best = { score: Infinity };
  for (let i = 1; i < leg.path.length; i++) {
    const a = leg.path[i - 1],
      b = leg.path[i],
      scale = Math.cos(point[1] * rad);
    const x = (b[0] - a[0]) * scale,
      y = b[1] - a[1];
    const t = Math.max(
      0,
      Math.min(1, ((point[0] - a[0]) * scale * x + (point[1] - a[1]) * y) / (x * x + y * y || 1)),
    );
    const p = interpolate(a, b, t),
      gap = meters(point, p),
      at = leg.dist[i - 1] + t * (leg.dist[i] - leg.dist[i - 1]);
    const score = gap + Math.min(20, Math.abs(at - last) * 0.06);
    if (score < best.score) best = { point: p, at, gap, score };
  }
  return best;
}
export function cue(leg, at) {
  const steps = leg.steps;
  let i = steps.findIndex((s, k) => k > 0 && s.at > at + 1.5);
  if (i === -1) i = steps.length - 1;
  const step = steps[i];
  const distance = Math.max(0, step.at - at);
  const left = steps.reduce(
    (sum, s) => sum + (s.to > at ? s.seconds * Math.min(1, (s.to - at) / (s.to - s.at || 1)) : 0),
    0,
  );
  return { step, i, distance, left, final: i === steps.length - 1 };
}

// Use the active road segment, never the street on the next turn.
export function currentRoad(leg, at) {
  const segment = leg.steps.findLast((s) => s.at <= at && s.to > s.at);
  return segment?.street?.trim() || '';
}
export function locationReport(n, leg, place) {
  if (n.weak)
    return { label: 'GPS unavailable', speech: 'I need a clearer GPS signal to locate you.' };
  const prefix = n.preview ? 'Route preview. ' : '';
  if (n.off)
    return { label: 'Off route', speech: 'You are off the planned route. Checking your location.' };
  if (n.arrived)
    return { label: place, speech: prefix + 'You are near ' + place + '. Check the entrance.' };
  const street = currentRoad(leg, n.at);
  const distance = Math.max(0, leg.total - n.at);
  const remaining =
    distance >= 1000 ? (distance / 1000).toFixed(1) + ' kilometres' : Math.round(distance) + ' metres';
  const speech =
    prefix + (street ? 'You are on ' + street + '. ' : '') + remaining + ' to ' + place + '.';
  return { label: street || 'On the route', speech };
}
export function nearbyName(feature) {
  const p = feature?.properties || {};
  return [
    ...new Set(
      [
        p.street || p.name,
        p.suburb || p.neighbourhood || p.locality,
        p.district,
        p.city || p.town || p.village,
        p.state,
        p.postcode,
      ].filter(Boolean),
    ),
  ].join(', ');
}
