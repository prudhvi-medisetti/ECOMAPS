import { City } from './maplibre-city.js';
import { icon } from './icons.js';
import { optimize, osrmProvider } from './optimizer.js';
import {
  calculateTripCosts,
  compareAvailableRoutes,
  compareRouteImpact,
  compareTripCosts,
  createVehicleProfile,
  validateVehicleProfile,
  VEHICLE_CATEGORIES,
} from './economics.js';
import { smoothRouteProgress } from './motion.js';
import {
  currentRoad,
  locationReport,
  nearbyName,
  geolocationError,
  example,
  profiles,
  search,
  valid,
  meters,
  heading,
  along,
  snap,
  cue,
  lengthText,
  timeText,
  fetchRoute,
  fetchRouteChoices,
  unpack,
} from './navigation.js';
const $ = (id) => document.getElementById(id);
const nodeApi = document.querySelector?.('meta[name="ecoroute-api"]')?.content === 'node';
const productionMode =
  document.querySelector?.('meta[name="ecoroute-mode"]')?.content === 'firebase';
const esc = (v) =>
  String(v).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const text = (id, t) => {
  if ($(id).textContent !== t) $(id).textContent = t;
};
const show = (id, b) => {
  if ($(id).hidden !== !b) $(id).hidden = !b;
};
const click = (id, fn) => {
  $(id).onclick = fn;
};
const pair = (p) => p[1].toFixed(6) + ', ' + p[0].toFixed(6);
const small = () => innerWidth <= 900;
const types = ['Start', 'Pickup', 'Drop-off'],
  symbols = ['locate', 'fork', 'home'],
  modes = { motorcycle: 'bike', auto: 'car', bicycle: 'vehicle', pedestrian: 'walk' };
const fmt = (v) => esc(v).replace(/ (km|min|m|am|pm|AM|PM)$/, ' <span>$1</span>');
function pinRole(pin, index) {
  if (pin.isReturn) return 'Return to start';
  if (pin.type === 'start' || index === 0) return 'Starting location';
  if (pin.type === 'pickup') return 'Restaurant pickup';
  if (pin.type === 'delivery') return 'Customer delivery';
  if (tripPlan) return `Destination ${index}`;
  return types[index] || 'Destination';
}
function pinIcon(pin, index) {
  if (pin.type === 'pickup' || (!tripPlan && index === 1)) return 'fork';
  if (pin.type === 'delivery' || (!tripPlan && index === 2)) return 'home';
  return index === 0 ? 'locate' : 'pin';
}
const clock = (secs) =>
  new Date(Date.now() + secs * 1000).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });
const signedLengthText = (m) => (m < 0 ? '−' + lengthText(-m) : lengthText(m));
const signedTimeText = (minutes) =>
  (minutes < 0 ? '−' : '') + timeText(Math.abs(minutes) * 60);
const sum = (legs, key) => legs.reduce((n, l) => n + l[key], 0);
async function optimizeViaBackend(input, signal) {
  if (!nodeApi) return optimize(input, osrmProvider('https://router.project-osrm.org'));
  const response = await fetch('/api/navigation/optimize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    signal,
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Route optimization failed.');
  return result;
}
function estimateRouteLegs(points) {
  return points.slice(1).map((point, index) => {
    const from = points[index],
      metres = meters(from, point),
      seconds = (metres / 1000 / 30) * 3600;
    return {
      path: [from, point],
      dist: [0, metres],
      total: metres,
      metres,
      seconds,
      steps: [{ type: 0, at: 0, to: metres, text: 'Continue to the next stop.', street: '', seconds }],
    };
  });
}
function signedValue(value, suffix, digits = 2) {
  const sign = value < 0 ? '−' : value > 0 ? '+' : '';
  return `${sign}${Math.abs(value).toFixed(digits)} ${suffix}`;
}
function renderGreedyResults(report, selected) {
  const profile = activeVehicleProfile,
    fuelType = profile.fuelType,
    fuel = ['petrol', 'diesel'].includes(fuelType) &&
      Number.isFinite(profile.efficiencyKmPerUnit) &&
      profile.efficiencyKmPerUnit > 0
      ? {
          mileage: profile.efficiencyKmPerUnit,
          price: profile.fuelPricePerUnit,
          factor: fuelType === 'diesel' ? 2.68 : 2.31,
          unit: 'L',
        }
      : null,
    baselineKm = report.baseline.km,
    optimizedKm = report.optimized.km,
    distanceSaved = baselineKm - optimizedKm,
    fuelSaved = fuel ? distanceSaved / fuel.mileage : null,
    moneySaved = fuel?.price != null ? fuelSaved * fuel.price : null,
    co2Avoided = fuel ? fuelSaved * fuel.factor : null,
    percent = baselineKm > 0 ? (distanceSaved / baselineKm) * 100 : 0,
    names = report.input.stops.map((stop) => stop.name),
    orderLabel = (order) => order.map((index) => names[index]).join(' → ');
  $('greedyOriginalSequence').textContent = orderLabel(report.baseline.order);
  $('greedyOptimizedSequence').textContent = orderLabel(report.optimized.order);
  $('greedySource').textContent = report.source;
  $('greedyMetrics').innerHTML =
    `<span>Original distance<b>${report.baseline.km.toFixed(2)} km</b></span>` +
    `<span>Greedy distance<b>${report.optimized.km.toFixed(2)} km</b></span>` +
    `<span>Distance saved<b>${signedValue(distanceSaved, 'km')}</b></span>` +
    `<span>Selected route<b>${selected === 'optimized' ? 'Greedy (better valid route)' : 'Original (retained)'}</b></span>` +
    `<span>Estimated fuel used<b>${fuel ? `${(baselineKm / fuel.mileage).toFixed(2)} L → ${(optimizedKm / fuel.mileage).toFixed(2)} L` : 'Set petrol/diesel vehicle rates'}</b></span>` +
    `<span>Fuel saved<b>${fuelSaved == null ? 'Unavailable' : signedValue(fuelSaved, 'L')}</b></span>` +
    `<span>Money saved<b>${moneySaved == null ? 'Set fuel price' : moneySaved < 0 ? `−₹${Math.abs(moneySaved).toFixed(2)}` : `₹${moneySaved.toFixed(2)}`}</b></span>` +
    `<span>CO₂ avoided<b>${co2Avoided == null ? 'Unavailable' : signedValue(co2Avoided, 'kg')}</b></span>` +
    `<span>Optimization<b>${percent.toFixed(1)}%</b></span>`;
  if (fuel && profile.estimateBasis === 'illustrative-defaults')
    $('greedyMetrics').insertAdjacentHTML(
      'beforeend',
      '<span>Vehicle rate<b>Illustrative default; edit under Vehicle & energy</b></span>',
    );
}
async function optimizeDeliveryRoute() {
  if (waiting || nav || pins.length < 3) return;
  const basePins = tripPlan?.places || pins,
    controller = new AbortController(),
    isSimpleDelivery = !tripPlan && basePins.length === 3,
    stops = basePins.map((pin, index) => {
      const type = index === 0
        ? 'start'
        : pin.type ||
          (isSimpleDelivery ? (index === 1 ? 'pickup' : 'delivery') : 'destination');
      return {
        name: pin.name,
        lat: pin.point[1],
        lon: pin.point[0],
        type,
        ...(type === 'pickup' || type === 'delivery'
          ? { orderId: pin.orderId || (isSimpleDelivery ? 'delivery-1' : undefined) }
          : {}),
        priority: pin.priority || 3,
        ageMinutes: pin.ageMinutes || 0,
        deadlineMinutes: pin.deadlineMinutes ?? null,
        readyMinutes: pin.readyMinutes || 0,
        waitMinutes: pin.waitMinutes || 0,
        serviceMinutes: pin.serviceMinutes || 0,
      };
    }),
    profile = activeVehicleProfile,
    efficiency = profile.fuelType === 'electric'
      ? 1000 / profile.efficiencyWhPerKm
      : profile.efficiencyKmPerUnit || 15,
    input = {
      stops,
      vehicle: {
        type: profile.fuelType === 'diesel' ? 'diesel' : profile.fuelType === 'electric' ? 'electric' : 'petrol',
        efficiency,
        factor: profile.fuelType === 'diesel' ? 2.68 : profile.fuelType === 'petrol' ? 2.31 : profile.gridEmissionFactorKgPerKwh || 0,
        unitCost: profile.fuelType === 'electric'
          ? profile.electricityPricePerKwh || 0
          : profile.fuelPricePerUnit || 0,
      },
      roundTrip: Boolean(tripPlan?.returnTrip),
      mode: 'road',
      objective: 'distance',
      scenario: tripPlan?.mode === 'food'
        ? 'food-delivery'
        : tripPlan?.mode === 'courier'
          ? 'courier'
          : tripPlan?.mode === 'traveller'
            ? 'traveller'
            : 'delivery',
    };
  $('optimizeRoute').disabled = true;
  text('optimizeRoute', 'Optimizing…');
  show('greedyResults', false);
  greedyReport = null;
  greedyEstimateOnly = false;
  try {
    let report;
    try {
      report = await optimizeViaBackend(input, controller.signal);
    } catch {
      if (controller.signal.aborted) throw Error('Route optimization was cancelled.');
      report = await optimize({ ...input, mode: 'estimate' });
    }
    const selected = report.optimized.km < report.baseline.km ? 'optimized' : 'baseline',
      chosen = report[selected],
      orderedPins = chosen.order.map((index, position) => ({
        ...basePins[index],
        isReturn: input.roundTrip && index === 0 && position === chosen.order.length - 1,
      }));
    let routedLegs;
    try {
      routedLegs = await fetchRoute(
        orderedPins.map((pin) => pin.point),
        vehicle,
        controller.signal,
      );
    } catch {
      routedLegs = estimateRouteLegs(orderedPins.map((pin) => pin.point));
      greedyEstimateOnly = true;
    }
    pins = orderedPins;
    legs = routedLegs;
    map.pins = pins;
    map.legs = legs;
    map.setComparisonRoutes({
      original: report.baseline.geometry,
      optimized: report.optimized.geometry,
    });
    greedyReport = {
      ...report,
      source: report.source.includes('Haversine')
        ? report.source
        : `${report.source} · distances from routing matrix`,
    };
    renderGreedyResults(report, selected);
    show('greedyResults', true);
    if (tripPlan) {
      tripPlan.report = report;
      tripPlan.selected = selected;
      tripPlan.originalOrder = report.baseline.order;
      tripPlan.optimizedOrder = report.optimized.order;
      showTripResults();
    }
    routeChoices = null;
    selectedRouteId = null;
    show('routeComparison', false);
    sample = false;
    totals();
    fit();
    message(
      selected === 'optimized'
        ? 'Greedy route is shorter; the optimized sequence is selected.'
        : 'Original sequence is no longer than greedy; the original route is retained.',
      5000,
    );
    if (greedyEstimateOnly)
      message('Turn-by-turn road geometry is unavailable. Straight-line route shown; navigation is disabled.', 6500);
  } catch (error) {
    message(`Route optimization failed: ${error.message}`, 6500);
  } finally {
    $('optimizeRoute').disabled = false;
    text('optimizeRoute', 'Optimize Route');
    totals();
  }
}
click('optimizeRoute', optimizeDeliveryRoute);
let pins = productionMode ? [] : structuredClone(example),
  vehicle = 'motorcycle',
  legs = [],
  sample = !productionMode,
  note = '',
  screen = 'plan',
  target = 0,
  editor = null;
let routing = null,
  waiting = false,
  toastTimeout,
  nav = null,
  voice = true,
  priorScreen = 'plan',
  searchID = 0,
  tripMode = null,
  tripDraft = null,
  tripPlan = null,
  tripTarget = null,
  tripSearchResults = [],
  tripPromptedIndex = -1,
  tripRoundTrip = false,
  voiceLang = 'en-IN',
  recognition = null,
  economics = null,
  lastJourney = null,
  idleLocation = null,
  mapExploring = false,
  mapMode = 'standard',
  mapSwitchId = 0,
  routeChoices = null,
  selectedRouteId = null,
  greedyReport = null,
  greedyEstimateOnly = false,
  compareController = null,
  firebaseAuth = null,
  firebaseAuthSDK = null,
  firebaseUser = null,
  workspaceRole = 'customer',
  activeBusinessId = null,
  activeVehicleProfile = createVehicleProfile('petrol-motorcycle'),
  savedVehicleProfiles = [],
  completedTripCache = [];
const motionSensors = {
  enabled: false,
  heading: null,
  acceleration: null,
  lastReading: 0,
  listeners: [],
  devices: [],
  status: 'GPS-only',
};
const previewData = productionMode ? Promise.resolve(null) : fetch('example.json').then((r) => r.json());
document.querySelectorAll('[data-icon]').forEach((e) => (e.innerHTML = icon(e.dataset.icon)));
document.body.dataset.ecorouteMapStyle = mapMode;
const map = new City($('city'), drawPins);
$('preview').setAttribute('aria-label', 'Preview route');
function message(value, delay = 3700) {
  clearTimeout(toastTimeout);
  text('toast', value);
  show('toast', true);
  toastTimeout = setTimeout(() => show('toast', false), delay);
}
function gpsStatus(value, state = 'pending') {
  const status = $('gpsStatus');
  text('gpsStatus', value);
  status.dataset.state = state;
}
function loadLocalVehicleProfiles() {
  if (!globalThis.localStorage) {
    savedVehicleProfiles = [activeVehicleProfile];
    return;
  }
  const raw = localStorage.getItem('ecoroute.vehicleProfiles');
  if (!raw) {
    savedVehicleProfiles = [activeVehicleProfile];
    return;
  }
  try {
    const stored = JSON.parse(raw);
    if (!Array.isArray(stored)) throw Error('Saved vehicle profiles are not a list.');
    savedVehicleProfiles = stored.slice(0, 10).map(validateVehicleProfile);
    const activeId = localStorage.getItem('ecoroute.activeVehicle');
    activeVehicleProfile =
      savedVehicleProfiles.find((profile) => profile.id === activeId) ||
      savedVehicleProfiles[0] ||
      createVehicleProfile('petrol-motorcycle');
  } catch (error) {
    savedVehicleProfiles = [activeVehicleProfile];
    message(`Saved vehicle settings could not be read: ${error.message}`);
  }
}
async function navigationApi(path, options = {}) {
  if (!firebaseUser) throw Error('Sign in with Google before syncing account data.');
  const token = await firebaseUser.getIdToken(),
    response = await fetch('/api/' + path, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
        Authorization: 'Bearer ' + token,
      },
    });
  let result;
  try {
    result = await response.json();
  } catch {
    throw Error('The EcoRoute API returned an invalid response.');
  }
  if (!response.ok) throw Error(result.error || 'EcoRoute account request failed.');
  return result;
}
async function syncSignedInWorkspace(user) {
  firebaseUser = user;
  if (!user) {
    workspaceRole = 'customer';
    activeBusinessId = null;
    completedTripCache = [];
    loadLocalVehicleProfiles();
    return;
  }
  try {
    const [workspace, profiles, completed] = await Promise.all([
      navigationApi('me'),
      navigationApi('vehicle-profiles'),
      navigationApi('completed-trips'),
    ]);
    workspaceRole = workspace.user?.role || 'customer';
    activeBusinessId =
      workspace.businesses?.find((membership) => membership.status === 'active')?.businessId || null;
    savedVehicleProfiles = (profiles.profiles || []).map(validateVehicleProfile);
    completedTripCache = completed.trips || [];
    if (savedVehicleProfiles.length) {
      activeVehicleProfile = savedVehicleProfiles[0];
      localStorage.setItem('ecoroute.activeVehicle', activeVehicleProfile.id || '');
    }
    message(`Signed in as ${user.displayName || user.email || 'Google user'} · ${workspaceRole}`);
  } catch (error) {
    message(`Account sync failed: ${error.message}`, 6500);
  }
}
async function initializeNavigationAuth() {
  if (!productionMode) return;
  try {
    const configResponse = await fetch('/api/config', { cache: 'no-store' }),
      config = await configResponse.json();
    if (!configResponse.ok || config.setupRequired || !config.firebase)
      throw Error('Firebase sign-in is unavailable until the server configuration is healthy.');
    const sdk = 'https://www.gstatic.com/firebasejs/11.10.0/',
      appSDK = await import(sdk + 'firebase-app.js'),
      authSDK = await import(sdk + 'firebase-auth.js'),
      existing = appSDK.getApps().find((app) => app.options.appId === config.firebase.appId),
      app = existing || appSDK.initializeApp(config.firebase);
    firebaseAuthSDK = authSDK;
    firebaseAuth = authSDK.getAuth(app);
    await new Promise((resolve, reject) => {
      let firstState = true;
      const unsubscribe = authSDK.onAuthStateChanged(
        firebaseAuth,
        async (user) => {
          await syncSignedInWorkspace(user);
          if (firstState) {
            firstState = false;
            resolve();
          }
        },
        (error) => {
          unsubscribe();
          reject(error);
        },
      );
    });
  } catch (error) {
    message(`Google account connection unavailable: ${error.message}`, 6500);
  }
}
async function signInOrOut() {
  if (!firebaseAuth || !firebaseAuthSDK)
    return message('Google sign-in is not ready. Check the Firebase connection status.');
  try {
    if (firebaseUser) await firebaseAuthSDK.signOut(firebaseAuth);
    else await firebaseAuthSDK.signInWithPopup(firebaseAuth, new firebaseAuthSDK.GoogleAuthProvider());
  } catch (error) {
    message(`Google sign-in failed: ${error.message}`, 6500);
  }
}
loadLocalVehicleProfiles();
function setScreen(value) {
  screen = value;
  document.body.dataset.screen = value;
  show('inspect', value === 'home');
  show('picker', value === 'pin');
  show('guidance', value === 'nav');
  show('candidate', value === 'pin');
  map.picking = value === 'pin';
  map.focusHome = value === 'home';
  map.pins =
    value === 'pin'
      ? tripTarget != null
        ? tripDraft || pins
        : editor.pins
      : tripDraft || pins;
  map.focusPin = tripTarget ?? (nav ? nav.leg + 1 : tripPlan ? 1 : 2);
  show('menu', value === 'plan');
  show('peek', value === 'plan');
  show('tools', value !== 'pin');
  show('locate', value === 'plan' || value === 'nav');
  show('fit', value === 'plan' || value === 'nav');
  map.legs = value === 'pin' ? [] : legs;
  map.rider = nav;
  layout();
  map.invalidate();
}
function layout() {
  const panel =
    screen === 'home'
      ? 'inspect'
      : screen === 'pin'
        ? 'picker'
        : screen === 'nav'
          ? 'drivePanel'
          : 'stack';
  const top = $(panel).getBoundingClientRect().top;
  if (small()) {
    const lower = Math.max(140, innerHeight - top + 16);
    document.documentElement.style.setProperty('--above', lower + 'px');
    map.padding = {
      left: 39,
      right: 62,
      top:
        screen === 'nav'
          ? $('direction').getBoundingClientRect().bottom + 40
          : Math.min(150, Math.max(98, top * 0.29)),
      bottom: lower + (screen === 'plan' ? 61 : 22),
    };
  } else {
    map.padding = {
      left: 430,
      right: 115,
      top: Math.min(160, innerHeight * 0.24),
      bottom: Math.min(136, innerHeight * 0.19),
    };
  }
}
function fit() {
  layout();
  const pts = pins.map((s) => s.point).concat(legs.flatMap((l) => l.path));
  if (nav) nav.follow = false;
  if (!pts.length) {
    if (idleLocation) map.aim(idleLocation.point, 17.5);
    return;
  }
  if (screen === 'home') map.aim((pins[nav ? nav.leg + 1 : 2] || pins.at(-1)).point, 19.2);
  else if (screen !== 'pin') map.fit(pts);
}
async function setMapMode(mode) {
  const switchId = ++mapSwitchId;
  const selectedCard = document.querySelector(`button[data-map-style="${mode}"]`),
    label = selectedCard?.querySelector('.style-card-copy strong')?.textContent || 'Selected map style',
    previousMode = mapMode,
    previousLabel =
      document.querySelector(`button[data-map-style="${previousMode}"] .style-card-copy strong`)?.textContent ||
      'previous map style';
  if (!selectedCard) return false;
  $('mapStyleStatus').textContent = `Loading ${label}…`;
  selectedCard.setAttribute('aria-busy', 'true');
  try {
    const changed = await map.setStyle(mode);
    if (switchId !== mapSwitchId || !changed) return false;
    mapMode = mode;
    document.body.dataset.ecorouteMapStyle = mode;
    document.querySelectorAll('button[data-map-style]').forEach((card) => {
      card.setAttribute('aria-pressed', String(card.dataset.mapStyle === mode));
      card.removeAttribute('aria-busy');
    });
    show('buildingLegend', mode === 'buildings3d');
    $('mapStyleStatus').textContent =
      mode === 'terrain'
        ? 'Public elevation coverage varies; unavailable tiles are reported on the map.'
        : mode === 'buildings3d'
          ? 'Blue shows recorded heights; amber/gray shows estimated heights.'
          : '';
    map.invalidate();
    setLayersOpen(false);
    if (mode === 'terrain') message('3D terrain selected. Public elevation coverage varies by location.');
    return true;
  } catch (error) {
    if (switchId !== mapSwitchId) return false;
    let failure = error.message || 'Map style could not be loaded.';
    try {
      await map.setStyle(previousMode);
      if (switchId !== mapSwitchId) return false;
    } catch (restoreError) {
      if (switchId !== mapSwitchId) return false;
      failure += ` The previous map could not be restored: ${restoreError.message || 'unknown error'}.`;
    }
    document.querySelectorAll('button[data-map-style]').forEach((card) => {
      card.setAttribute('aria-pressed', String(card.dataset.mapStyle === previousMode));
      card.removeAttribute('aria-busy');
    });
    document.body.dataset.ecorouteMapStyle = previousMode;
    show('buildingLegend', previousMode === 'buildings3d');
    $('mapStyleStatus').textContent = `${label} could not be loaded. ${failure}`;
    map.invalidate();
    message(`${label} unavailable. Restored ${previousLabel}. ${failure}`, 6500);
    return false;
  }
}
function position(id, p, dx, dy) {
  const [x, y] = map.project(p);
  $(id).style.transform = 'translate3d(' + Math.round(x - dx) + 'px,' + Math.round(y - dy) + 'px,0)';
}
function drawPins() {
  const list =
    screen === 'pin'
      ? tripTarget != null
        ? tripDraft || pins
        : editor.pins
      : tripDraft || pins;
  const rider = nav?.shownPoint || nav?.point || idleLocation?.point || list[0]?.point;
  const hide = screen === 'pin';
  const tripPins = Boolean(tripDraft || tripPlan);
  const accuracyHalo = $('accuracyHalo');
  const accuracy = nav && !nav.preview ? nav.accuracy : idleLocation?.accuracy;
  show('accuracyHalo', Boolean(rider && Number.isFinite(accuracy) && !hide));
  if (rider && Number.isFinite(accuracy) && !hide) {
    const [x, y] = map.project(rider),
      pxPerMeter =
        (512 * 2 ** map.zoom) /
        (40075016.686 * Math.max(0.1, Math.cos((rider[1] * Math.PI) / 180))),
      diameter = Math.max(18, Math.min(180, accuracy * 2 * pxPerMeter));
    accuracyHalo.style.width = diameter + 'px';
    accuracyHalo.style.height = diameter + 'px';
    accuracyHalo.style.transform = `translate3d(${Math.round(x - diameter / 2)}px,${Math.round(y - diameter / 2)}px,0)`;
  }
  show('rider', Boolean(rider) && !hide && screen !== 'home' && (Boolean(nav) || Boolean(idleLocation)));
  show('house', list.length > 2 && !tripPins && (!hide || target !== 2));
  show(
    'restaurant',
    list.length > 1 && !tripPins && screen !== 'home' && (!hide || target !== 1) && !(nav?.leg === 1),
  );
  if (rider) position('rider', rider, 23, 23);
  if (!tripPins && list.length > 1) {
    position('restaurant', list[1].point, 22, 49);
  }
  if (!tripPins && list.length > 2) {
    position('house', list[2].point, 22, 49 + (map.homeMatch ? map.homeHeight : 0));
  }
  const waypoints = $('waypoints'),
    markerStops = tripPins ? list.map((pin, index) => ({ pin, index })).filter(({ index, pin }) => index > 0 && !pin.isReturn) : [];
  show('waypoints', tripPins && !hide);
  if (waypoints.children.length !== markerStops.length)
    waypoints.innerHTML = markerStops
      .map(
        ({ index }) =>
          `<button class="waypoint-pin" data-waypoint="${index}" aria-label="Show destination ${index}">${index}</button>`,
      )
      .join('');
  for (const { index, pin } of markerStops) {
    const node = waypoints.querySelector(`[data-waypoint="${index}"]`);
    if (!node) continue;
    node.classList.toggle('active', nav?.leg + 1 === index);
    node.classList.toggle('done', Boolean(tripPlan?.completed?.has(index)));
    const [x, y] = map.project(pin.point);
    node.style.transform =
      'translate3d(' +
      Math.round(x - 15) +
      'px,' +
      Math.round(y - 42 - Math.max(0, index - 1) * 2) +
      'px,0)';
  }
  const bearing =
    nav?.bearing ??
    (Number.isFinite(idleLocation?.heading) && (idleLocation.speed || 0) > 1
      ? idleLocation.heading
      : legs.length
        ? heading(legs[0].path[0], along(legs[0], 35))
        : 0);
  const angle = bearing - map.yaw;
  const last = map.lastHeading ?? angle;
  map.lastHeading = last + ((((angle - last) % 360) + 540) % 360) - 180;
  $('rider').firstElementChild.style.transform = 'rotate(' + map.lastHeading + 'deg)';
  $('compass').querySelector('b').style.transform = 'rotate(' + -map.yaw + 'deg)';
  const is3d = map.pitch;
  $('dimension').setAttribute('aria-pressed', String(is3d));
  text('dimension', is3d ? '3D' : '2D');
  const following = Boolean(nav && !nav.preview && nav.follow),
    locateLabel = following ? 'Stop following GPS location' : 'Use GPS location';
  $('locate').setAttribute('aria-pressed', String(Boolean(following)));
  $('locate').setAttribute('aria-label', locateLabel);
  $('locate').title = locateLabel;
  show('mapStatus', !!map.status);
  text('mapStatus', map.status);
  if (screen === 'pin') {
    position('candidate', map.location, 14, 14);
    text('pinPosition', pair(map.location));
  }
  if (screen === 'home') {
    map.homeMatch = map.hasBuildingAt(list[map.focusPin]?.point);
    text(
      'footprint',
      map.status ||
        (map.homeMatch
          ? 'A mapped building footprint contains this pin. Height is shown only when available; confirm the entrance with the customer.'
          : 'No building footprint is mapped at this coordinate. Use the pin and confirm the entrance.'),
    );
  }
}
$('waypoints').addEventListener('click', (e) => {
  const index = Number(e.target.closest('[data-waypoint]')?.dataset.waypoint),
    pin = pins[index];
  if (!pin) return;
  map.focusPin = index;
  map.aim(pin.point, 18.3);
  if (tripPlan) text('homeTitle', pin.name);
});
let resizeFrame;
window.addEventListener('resize', () => {
  cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(() => {
    map.resize();
    layout();
    if (screen === 'plan' || screen === 'home') fit();
  });
});
window.visualViewport?.addEventListener('resize', () => {
  cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(() => {
    map.resize();
    layout();
    if (screen === 'plan' || screen === 'home') fit();
  });
});
const routeSheet = $('stack'),
  sheetHandle = $('sheetHandle'),
  sheetStates = ['collapsed', 'expanded', 'full'];
let sheetPointerY = null,
  sheetDragHandled = false;
document.body.dataset.routeSheet = routeSheet.dataset.sheetState || 'expanded';
function setSheetState(state) {
  if (!routeSheet || !sheetStates.includes(state)) return;
  routeSheet.dataset.sheetState = state;
  document.body.dataset.routeSheet = state;
  sheetHandle.setAttribute('aria-expanded', String(state !== 'collapsed'));
  sheetHandle.setAttribute(
    'aria-label',
    state === 'collapsed'
      ? 'Expand route sheet'
      : state === 'expanded'
        ? 'Show route details'
        : 'Collapse route sheet',
  );
  requestAnimationFrame(() => {
    layout();
    map.resize();
  });
}
sheetHandle?.addEventListener('click', () => {
  if (sheetDragHandled) {
    sheetDragHandled = false;
    return;
  }
  const state = routeSheet.dataset.sheetState || 'expanded';
  setSheetState(state === 'collapsed' ? 'expanded' : state === 'expanded' ? 'full' : 'collapsed');
});
sheetHandle?.addEventListener('pointerdown', (event) => {
  sheetPointerY = event.clientY;
  sheetDragHandled = false;
  sheetHandle.setPointerCapture?.(event.pointerId);
});
sheetHandle?.addEventListener('pointerup', (event) => {
  if (sheetPointerY === null) return;
  const delta = event.clientY - sheetPointerY;
  sheetPointerY = null;
  if (Math.abs(delta) < 36) return;
  sheetDragHandled = true;
  const state = routeSheet.dataset.sheetState || 'expanded';
  if (delta < 0) setSheetState(state === 'collapsed' ? 'expanded' : 'full');
  else setSheetState(state === 'full' ? 'expanded' : 'collapsed');
});
sheetHandle?.addEventListener('pointercancel', () => {
  sheetPointerY = null;
});
function adaptSheetToViewport() {
  if (
    small() &&
    innerHeight <= 440 &&
    routeSheet.dataset.sheetState === 'expanded'
  ) {
    setSheetState('collapsed');
  }
}
window.addEventListener('resize', adaptSheetToViewport);
window.visualViewport?.addEventListener('resize', adaptSheetToViewport);
adaptSheetToViewport();
const layersButton = $('layersButton'),
  mapLayers = $('mapLayers');
function setLayersOpen(open) {
  mapLayers.classList.toggle('is-open', open);
  layersButton.setAttribute('aria-expanded', String(open));
}
layersButton?.addEventListener('click', () => {
  setLayersOpen(!mapLayers.classList.contains('is-open'));
});
document.addEventListener?.('click', (event) => {
  if (mapLayers && !mapLayers.contains(event.target)) setLayersOpen(false);
});
document.addEventListener?.('keydown', (event) => {
  if (event.key === 'Escape') setLayersOpen(false);
});
if (window.ResizeObserver) {
  const sheetResizeObserver = new ResizeObserver(() => {
    layout();
    map.resize();
  });
  sheetResizeObserver.observe(routeSheet);
}
map.onmove = () => {
  if (!nav) mapExploring = true;
  if (nav) nav.follow = false;
};
map.ontap = (p) => {
  if (screen === 'pin') map.aim(p);
  else if (screen === 'plan') chooseStopAt(p);
};
click('dimension', () => {
  map.pitch = !map.pitch;
  map.invalidate();
});
click('compass', () => {
  map.yaw = 0;
  map.invalidate();
});
click('plus', () => map.zoomAt(0.75));
click('minus', () => map.zoomAt(-0.75));
click('fit', fit);
click('rotate', () => {
  map.yaw += 45;
  map.invalidate();
});
function stopsHTML(list) {
  return list
    .map(
      (p, i) =>
        '<button class="stop" data-stop="' +
        i +
        '"><span class="symbol c' +
        (i % 3) +
        '">' +
        icon(pinIcon(p, i)) +
        '</span><div><small>' +
        esc(pinRole(p, i)) +
        '</small><strong>' +
        esc(p.name) +
        '</strong></div><span class="trail">' +
        icon('next', 16) +
        '</span></button>',
    )
    .join('');
}
function row(id, sym, title, detail = '') {
  return (
    '<button class="row" id="' +
    id +
    '"><span class="symbol">' +
    icon(sym) +
    '</span><div><strong>' +
    esc(title) +
    '</strong>' +
    (detail ? '<small>' + esc(detail) + '</small>' : '') +
    '</div><span class="trail">' +
    icon('next', 16) +
    '</span></button>'
  );
}
function modal(title, html) {
  text('modalTitle', title);
  $('context').innerHTML = html;
  $('modal').classList.toggle(
    'trip-modal',
    html.includes('trip-place-list') || title === 'Plan a Trip' || title.startsWith('How many'),
  );
  if (!$('modal').open) $('modal').showModal();
  $('modal').scrollTop = 0;
}
function dismiss() {
  $('modal').close();
  searchID++;
}
click('dismiss', dismiss);
$('modal').onclick = (e) => {
  if (
    e.target === $('modal') &&
    (e.clientX < $('modal').getBoundingClientRect().left ||
      e.clientX > $('modal').getBoundingClientRect().right ||
      e.clientY < $('modal').getBoundingClientRect().top ||
      e.clientY > $('modal').getBoundingClientRect().bottom)
  )
    dismiss();
};
function updateStops() {
  $('stopList').innerHTML = stopsHTML(pins);
  text('restaurantName', pins[1]?.name || '');
  text('houseName', pins.at(-1)?.name || '');
  text('stopsTitle', tripPlan ? `${tripMode === 'traveller' ? 'Trip' : tripMode === 'food' ? 'Food delivery' : 'Courier route'}` : 'Delivery route');
  $('profile').innerHTML = icon(modes[vehicle]) + profiles[vehicle] + icon('down', 14);
  $('edit').hidden = productionMode && pins.length === 0;
  map.pins = pins;
}
function totals() {
  const ready = legs.length === pins.length - 1 && legs.length > 0 && !waiting;
  $('mins').innerHTML = ready ? fmt(timeText(sum(legs, 'seconds'))) : '—';
  $('km').innerHTML = ready ? fmt(lengthText(sum(legs, 'metres'))) : '—';
  $('eta').innerHTML = ready ? fmt(clock(sum(legs, 'seconds'))) : '—';
  text(
    'source',
    waiting
      ? 'Finding roads…'
      : sample
        ? 'Sample delivery'
        : ready
          ? greedyReport
            ? greedyReport.source
            : tripPlan
              ? 'Road route · OSRM + Valhalla'
              : 'Road route · Valhalla'
          : productionMode && pins.length === 0
            ? 'Choose real route locations'
            : 'Check your route',
  );
  $('steps').disabled = !ready;
  $('preview').disabled = !ready || greedyEstimateOnly;
  $('start').disabled = waiting || !ready || greedyEstimateOnly;
  $('optimizeRoute').disabled = waiting || !ready || Boolean(nav) || pins.length < 3;
  $('compareRoutes').disabled = waiting || !ready || Boolean(nav);
  $('start').innerHTML = ready
    ? greedyEstimateOnly
      ? 'Road route unavailable · estimate only'
      : icon('locate') + 'Start navigation'
    : waiting
      ? 'Calculating…'
      : icon('rotate') + 'Retry route';
}
setInterval(totals, 30000);
function beginEdit() {
  editor = { pins: structuredClone(pins), note, vehicle };
}
function edit() {
  modal(
    'Edit delivery',
    '<div id="draft">' +
      stopsHTML(editor.pins) +
      '</div><label class="field" for="note">Entrance or landmark</label><textarea maxlength="180" id="note" rows="2" placeholder="Blue gate next to the pharmacy">' +
      esc(editor.note) +
      '</textarea><p>Route requests send stop coordinates to Valhalla. Your note stays in this tab.</p><button class="primary full" id="apply">Find shortest route</button>',
  );
  $('draft').onclick = (e) => {
    const b = e.target.closest('[data-stop]');
    if (b) choose(+b.dataset.stop);
  };
  $('note').oninput = (e) => (editor.note = e.target.value);
  click('apply', () => {
    const missing = editor.pins.findIndex((p) => p.name.startsWith('Choose '));
    if (missing >= 0) {
      choose(missing);
      return;
    }
    dismiss();
    applyDraft();
  });
}
function chooseTripMode() {
  tripDraft = null;
  tripPlan = null;
  tripMode = null;
  economics = null;
  tripPromptedIndex = -1;
  $('tripResults').hidden = true;
  speak('How many places would you like to visit?');
  modal(
    'Plan a Trip',
    '<p>Choose your journey mode. All places stay on this full-screen 3D map.</p>' +
      row('modeTraveller', 'pin', 'Traveller', 'Plan a sightseeing route') +
      row('modeFood', 'fork', 'Food Delivery', 'Restaurants, pickups and customer deadlines') +
      row('modeCourier', 'home', 'Courier Delivery', 'Warehouse and parcel destinations'),
  );
  click('modeTraveller', () => showTripCount('traveller'));
  click('modeFood', () => showTripCount('food'));
  click('modeCourier', () => showTripCount('courier'));
}
function showTripCount(mode) {
  tripMode = mode;
  const prompt =
    mode === 'food'
      ? 'How many orders do you want to deliver?'
      : mode === 'courier'
        ? 'How many parcels do you want to deliver?'
        : 'How many places do you want to visit?';
  modal(
    prompt,
    `<p>Choose between 1 and 20 ${mode === 'food' ? 'orders' : mode === 'courier' ? 'parcels' : 'destinations'}.</p>
      <div class="trip-count"><button id="countMinus" aria-label="Decrease count">−</button><input id="tripCount" type="number" min="1" max="20" value="1" aria-label="Number of places"><button id="countPlus" aria-label="Increase count">+</button></div>
      <div class="trip-voice-row"><label>Voice language<select id="tripVoiceLang"><option value="en-IN">English</option><option value="te-IN">Telugu</option><option value="hi-IN">Hindi</option></select></label><button id="speakCount" class="secondary">Speak number</button></div>
      <div id="tripCountStatus" role="status"></div>
      <label class="trip-check"><input id="tripReturn" type="checkbox"> Return to starting location</label>
      <button id="continueTrip" class="primary full">Continue</button>`,
  );
  const input = $('tripCount'),
    clampCount = (value) => Math.min(20, Math.max(1, Number(value) || 1));
  click('countMinus', () => (input.value = clampCount(Number(input.value) - 1)));
  click('countPlus', () => (input.value = clampCount(Number(input.value) + 1)));
  input.onchange = () => (input.value = clampCount(input.value));
  $('tripVoiceLang').value = voiceLang;
  $('tripVoiceLang').onchange = () => (voiceLang = $('tripVoiceLang').value);
  speak(prompt);
  click('speakCount', () =>
    listenOnce(
      (transcript) => {
        const spokenCount = parseCount(transcript);
        if (!spokenCount || spokenCount > 20) {
          text('tripCountStatus', 'Please say a number from 1 to 20.');
          return;
        }
        input.value = spokenCount;
        text('tripCountStatus', `${spokenCount} selected. Press Continue when ready.`);
      },
      'tripCountStatus',
    ),
  );
  click('continueTrip', () => {
    const count = clampCount(input.value);
    tripRoundTrip = $('tripReturn').checked;
    tripDraft = [
      {
        ...pins[0],
        name: 'Choose starting location',
        type: 'start',
        point: map.location,
      },
    ];
    if (mode === 'food') {
      for (let i = 1; i <= count; i++) {
        const orderId = 'ORDER-' + i;
        tripDraft.push(
          {
            name: 'Choose restaurant for ' + orderId,
            detail: '',
            point: map.location,
            type: 'pickup',
            orderId,
            priority: 3,
            ageMinutes: 0,
            waitMinutes: 0,
            serviceMinutes: 0,
          },
          {
            name: 'Choose customer for ' + orderId,
            detail: '',
            point: map.location,
            type: 'delivery',
            orderId,
            priority: 3,
            ageMinutes: 0,
            deadlineMinutes: null,
            serviceMinutes: 0,
          },
        );
      }
    } else {
      for (let i = 1; i <= count; i++)
        tripDraft.push({
          name: mode === 'courier' ? `Choose parcel ${i} destination` : `Choose destination ${i}`,
          detail: '',
          point: map.location,
          type: 'destination',
          trackingId: mode === 'courier' ? `PARCEL-${i}` : '',
          priority: 3,
          ageMinutes: 0,
          serviceMinutes: 0,
        });
    }
    tripSearchResults = [];
    tripPromptedIndex = -1;
    renderTripEditor();
  });
}
const ordinals = [
  'first',
  'second',
  'third',
  'fourth',
  'fifth',
  'sixth',
  'seventh',
  'eighth',
  'ninth',
  'tenth',
  'eleventh',
  'twelfth',
  'thirteenth',
  'fourteenth',
  'fifteenth',
  'sixteenth',
  'seventeenth',
  'eighteenth',
  'nineteenth',
  'twentieth',
];
function tripPlacePrompt(pin, index) {
  const ordinalIndex = tripMode === 'food' ? Math.floor((index - 1) / 2) : index - 1,
    ordinal = ordinals[Math.max(0, ordinalIndex)] || `number ${index}`;
  if (!pin.name.startsWith('Choose '))
    return `Please confirm ${pin.name} for ${pinRole(pin, index)}.`;
  if (index === 0) return 'Please enter your starting location.';
  if (pin.type === 'pickup') return `Please enter the restaurant for order ${ordinal}.`;
  if (pin.type === 'delivery') return `Please enter the customer destination for order ${ordinal}.`;
  if (tripMode === 'courier') return `Please enter parcel destination ${ordinal}.`;
  return `Please enter your ${ordinal} destination.`;
}
function promptNextTripPlace() {
  if (!tripDraft) return;
  const index = tripDraft.findIndex((pin) => !pin.confirmed);
  if (index < 0 || index === tripPromptedIndex) return;
  tripPromptedIndex = index;
  const prompt = tripPlacePrompt(tripDraft[index], index);
  text('tripStatus', `${prompt} Select a place, then press Confirm & add stop.`);
  speak(prompt);
}
function confirmTripPlace(index) {
  const pin = tripDraft?.[index];
  if (!pin || !valid(pin.point) || pin.name.startsWith('Choose ')) {
    text('tripStatus', 'Select a place before confirming this stop.');
    return;
  }
  pin.confirmed = true;
  advanceTripPlace();
}
function advanceTripPlace() {
  tripPromptedIndex = -1;
  renderTripEditor();
  if (tripDraft.every((place) => place.confirmed)) {
    text('tripStatus', 'All destinations confirmed. Calculating your recommended route.');
    speak('All destinations confirmed. Calculating your recommended route.');
    void optimizeTrip();
  } else promptNextTripPlace();
}
function chooseTripSearchResult(index, placeIndex) {
  const place = tripSearchResults[index]?.[placeIndex];
  if (!tripDraft || !place) return;
  tripDraft[index] = { ...tripDraft[index], ...place, confirmed: true };
  advanceTripPlace();
}
function renderTripEditor(status = '') {
  if (!tripDraft) return;
  const context = $('context'),
    previousList = context.querySelector('.trip-place-list'),
    previousModalScroll = $('modal').scrollTop,
    previousListScroll = previousList?.scrollTop || 0,
    savedSearches = [...context.querySelectorAll('form[data-trip-search]')].map((form) => [
      form.dataset.tripSearch,
      form.querySelector('input').value,
    ]);
  map.pins = tripDraft;
  map.focusPin = tripTarget ?? 0;
  map.invalidate();
  const title =
    tripMode === 'food'
      ? 'Food delivery stops'
      : tripMode === 'courier'
        ? 'Courier delivery stops'
        : 'Traveller destinations';
  const role = (pin) =>
    pin.type === 'start'
      ? 'Starting location'
      : pin.type === 'pickup'
        ? `Restaurant · ${pin.orderId}`
        : pin.type === 'delivery'
          ? `Customer · ${pin.orderId}`
          : tripMode === 'courier'
            ? 'Parcel destination'
            : 'Destination';
  const fields = tripDraft
    .map(
      (pin, index) =>
        `<article class="trip-place" data-trip-index="${index}"><div class="trip-place-head"><div><small>${role(pin)}</small><strong>${esc(pin.name.startsWith('Choose ') ? role(pin) : pin.name)}</strong></div>${index ? `<button class="trip-remove" data-trip-remove="${index}" aria-label="Remove destination">Remove</button>` : ''}</div>
          <form class="trip-search" data-trip-search="${index}"><input type="search" aria-label="Search ${role(pin)}" placeholder="Search a place, landmark or coordinates" autocomplete="off" maxlength="145"><button class="primary">Search</button></form>
          <div class="trip-place-actions"><button class="secondary" data-trip-voice="${index}">Speak location</button><button class="secondary" data-trip-confirm="${index}" ${pin.confirmed ? 'disabled' : ''}>${pin.confirmed ? 'Added to trip' : 'Confirm & add stop'}</button></div>
          <div class="trip-suggestions" id="tripSuggestions${index}"></div>
          <div class="trip-place-actions"><button class="secondary" data-trip-map="${index}">Choose on map</button>${index === 0 ? '<button class="secondary" data-trip-gps="0">Use my current GPS</button>' : ''}</div>
          ${pin.type === 'delivery' ? `<label class="trip-meta">Delivery deadline (minutes from departure)<input type="number" min="0" max="1440" step="1" value="${pin.deadlineMinutes ?? ''}" data-trip-meta="${index}" data-key="deadlineMinutes" placeholder="Optional"></label>` : ''}
          ${tripMode === 'courier' && index > 0 ? `<label class="trip-meta">Parcel tracking ID<input value="${esc(pin.trackingId || '')}" maxlength="100" data-trip-meta="${index}" data-key="trackingId"></label>` : ''}
          ${(pin.type === 'destination' && tripMode === 'traveller') || pin.type === 'pickup' ? `<label class="trip-meta">${pin.type === 'pickup' ? 'Preparation wait' : 'Visit duration'} (minutes)<input type="number" min="0" max="240" step="1" value="${pin.type === 'pickup' ? pin.waitMinutes || 0 : pin.serviceMinutes || 0}" data-trip-meta="${index}" data-key="${pin.type === 'pickup' ? 'waitMinutes' : 'serviceMinutes'}"></label>` : ''}
        </article>`,
    )
    .join('');
  modal(
    title,
    `<p>Choose each location from search results, use GPS or place a map pin to confirm it. You can also press “Confirm & add stop” after selecting a place. The route calculates after all stops are confirmed. Places are sent to OSRM and Valhalla for routing.</p>
      <div class="trip-place-list">${fields}</div>
      ${tripMode !== 'food' ? '<button id="addTripDestination" class="secondary full">+ Add another destination</button>' : '<button id="addTripOrder" class="secondary full">+ Add another order</button>'}
      <label class="trip-check"><input id="tripReturnEdit" type="checkbox" ${tripRoundTrip ? 'checked' : ''}> Return to starting location</label>
      <div id="tripStatus" role="status">${esc(status)}</div>
      <button id="findTripRoute" class="primary trip-route-button">Find Shortest Route</button>`,
  );
  const newList = $('context').querySelector('.trip-place-list');
  for (const [index, value] of savedSearches) {
    const input = $('context').querySelector(`form[data-trip-search="${index}"] input`);
    if (input) input.value = value;
  }
  $('modal').scrollTop = previousModalScroll;
  if (newList) newList.scrollTop = previousListScroll;
  const pendingIndex = tripDraft.findIndex((pin) => !pin.confirmed);
  if (pendingIndex >= 0)
    newList?.querySelector(`[data-trip-index="${pendingIndex}"]`)?.scrollIntoView({ block: 'nearest' });
  $('context').querySelectorAll('form[data-trip-search]').forEach((form) => {
    form.onsubmit = async (event) => {
      event.preventDefault();
      const index = Number(form.dataset.tripSearch),
        input = form.querySelector('input'),
        id = ++searchID;
      text('tripStatus', 'Searching nearby places…');
      try {
        const places = await search(
          input.value,
          tripDraft[0].point || map.location,
          AbortSignal.timeout(12000),
        );
        if (id !== searchID || !$('modal').open || !tripDraft) return;
        tripSearchResults[index] = places;
        const results = $('tripSuggestions' + index);
        results.onclick = (event) => {
          const button = event.target.closest('[data-trip-place]');
          if (button) chooseTripSearchResult(index, Number(button.dataset.placeIndex));
        };
        results.innerHTML = places.length
          ? places
              .map(
                (place, placeIndex) =>
                  `<button class="trip-suggestion" data-trip-place="${index}" data-place-index="${placeIndex}"><strong>${esc(place.name)}</strong><small>${esc(place.detail || pair(place.point))}</small></button>`,
              )
              .join('')
          : '<p>No places found. Try a landmark, full address or latitude, longitude.</p>';
        text('tripStatus', '');
      } catch (error) {
        if (id === searchID && $('modal').open) text('tripStatus', error.message);
      }
    };
  });
  $('context').querySelectorAll('[data-trip-map]').forEach((button) => {
    button.onclick = () => {
      tripTarget = Number(button.dataset.tripMap);
      dismiss();
      setScreen('pin');
      map.aim(tripDraft[tripTarget].point || map.location, 18.3);
    };
  });
  $('context').querySelectorAll('[data-trip-gps]').forEach((button) => {
    button.onclick = async () => {
      const id = ++searchID;
      text('tripStatus', 'Getting current location…');
      try {
        const place = await gps();
        if (id !== searchID || !$('modal').open || !tripDraft) return;
        tripDraft[0] = { ...tripDraft[0], ...place, type: 'start', confirmed: true };
        advanceTripPlace();
      } catch (error) {
        if (id === searchID && $('modal').open) text('tripStatus', error.message);
      }
    };
  });
  $('context').querySelectorAll('[data-trip-remove]').forEach((button) => {
    button.onclick = () => removeTripPlace(Number(button.dataset.tripRemove));
  });
  $('context').querySelectorAll('[data-trip-confirm]').forEach((button) => {
    button.onclick = () => confirmTripPlace(Number(button.dataset.tripConfirm));
  });
  $('context').querySelectorAll('[data-trip-voice]').forEach((button) => {
    button.onclick = () => {
      const index = Number(button.dataset.tripVoice),
        form = $('context').querySelector(`form[data-trip-search="${index}"]`),
        input = form?.querySelector('input');
      listenOnce((transcript) => {
        input.value = transcript;
        form.requestSubmit();
      });
    };
  });
  $('context').querySelectorAll('[data-trip-meta]').forEach((input) => {
    input.oninput = () => {
      const index = Number(input.dataset.tripMeta),
        key = input.dataset.key;
      tripDraft[index][key] =
        key === 'trackingId' ? input.value : input.value === '' ? null : Number(input.value);
    };
  });
  if ($('addTripDestination')) $('addTripDestination').onclick = () => addTripPlaces(1);
  if ($('addTripOrder')) $('addTripOrder').onclick = () => addTripPlaces(1);
  click('tripReturnEdit', () => {});
  $('tripReturnEdit').onchange = () => (tripRoundTrip = $('tripReturnEdit').checked);
  click('findTripRoute', optimizeTrip);
  promptNextTripPlace();
}
function addTripPlaces(amount) {
  const currentCount = tripMode === 'food' ? (tripDraft.length - 1) / 2 : tripDraft.length - 1;
  if (currentCount + amount > 20) return message('You can add up to 20 destinations or orders.');
  if (tripMode === 'food') {
    for (let i = 1; i <= amount; i++) {
      const orderId = 'ORDER-' + (currentCount + i);
      tripDraft.push(
        {
          name: 'Choose restaurant for ' + orderId,
          point: map.location,
          type: 'pickup',
          orderId,
          priority: 3,
          waitMinutes: 0,
        },
        {
          name: 'Choose customer for ' + orderId,
          point: map.location,
          type: 'delivery',
          orderId,
          priority: 3,
          deadlineMinutes: null,
        },
      );
    }
  } else {
    for (let i = 1; i <= amount; i++)
      tripDraft.push({
        name: `Choose destination ${currentCount + i}`,
        point: map.location,
        type: 'destination',
        trackingId: tripMode === 'courier' ? `PARCEL-${currentCount + i}` : '',
        priority: 3,
        serviceMinutes: 0,
      });
  }
  renderTripEditor();
}
function removeTripPlace(index) {
  if (index === 0) return;
  if (tripMode === 'food') {
    const orderId = tripDraft[index].orderId;
    tripDraft = tripDraft.filter((pin, i) => i === 0 || pin.orderId !== orderId);
  } else tripDraft.splice(index, 1);
  if ((tripMode === 'food' && tripDraft.length === 1) || tripDraft.length === 1)
    return showTripCount(tripMode);
  renderTripEditor();
}
async function optimizeTrip() {
  if (!tripDraft) return;
  const missing = tripDraft.findIndex(
    (pin) => !valid(pin.point) || pin.name.startsWith('Choose ') || !pin.confirmed,
  );
  if (missing >= 0) {
    text('tripStatus', 'Select and confirm every location before routing.');
    return;
  }
  const button = $('findTripRoute'),
    controller = new AbortController(),
    stops = tripDraft.map((pin) => ({
      name: pin.name,
      lat: pin.point[1],
      lon: pin.point[0],
      type: pin.type,
      orderId: pin.orderId,
      trackingId: pin.trackingId,
      priority: pin.priority || 3,
      ageMinutes: pin.ageMinutes || 0,
      deadlineMinutes: pin.deadlineMinutes,
      readyMinutes: pin.readyMinutes || 0,
      waitMinutes: pin.waitMinutes || 0,
      serviceMinutes: pin.serviceMinutes || 0,
    })),
    input = {
      stops,
      vehicle: { type: 'petrol', efficiency: 12, factor: 2.31, unitCost: 105 },
      roundTrip: tripRoundTrip,
      mode: 'road',
      objective: 'distance',
      scenario: tripMode === 'food' ? 'food-delivery' : tripMode,
    };
  button.disabled = true;
  text('tripStatus', 'Building the real road-distance matrix…');
  try {
    const report = await optimizeViaBackend(input, controller.signal);
    if (!tripDraft || ! $('modal').open) return;
    const recommended = report.better ? report.optimized : report.baseline,
      routePins = recommended.order.map((index, i) => ({
        ...tripDraft[index],
        isReturn: tripRoundTrip && i === recommended.order.length - 1 && index === 0,
      }));
    text('tripStatus', 'Loading turn-by-turn road geometry…');
    const route = await fetchRoute(
      routePins.map((pin) => pin.point),
      vehicle,
      controller.signal,
    );
    if (!tripDraft || ! $('modal').open) return;
    tripPlan = {
      mode: tripMode,
      report,
      places: structuredClone(tripDraft),
      selected: report.better ? 'optimized' : 'baseline',
      returnTrip: tripRoundTrip,
      completed: new Set(),
      originalOrder: report.baseline.order,
      optimizedOrder: report.optimized.order,
      destinations: routePins.slice(1).filter((pin) => !pin.isReturn),
    };
    speakJourneyPlan(report, tripPlan.selected);
    pins = routePins;
    tripDraft = null;
    sample = false;
    legs = route;
    map.legs = legs;
    map.pins = pins;
    dismiss();
    setScreen('plan');
    updateStops();
    totals();
    showTripResults();
    fit();
    message(
      report.better
        ? 'Shortest greedy road route is ready.'
        : 'The original stop order is shorter; it is recommended over greedy.',
      5000,
    );
  } catch (error) {
    if ($('modal').open) text('tripStatus', error.message);
  } finally {
    if ($('findTripRoute')) $('findTripRoute').disabled = false;
  }
}
function showTripResults() {
  if (!tripPlan) return;
  const report = tripPlan.report,
    chosen = tripPlan.selected === 'optimized' ? report.optimized : report.baseline,
    routeOrder = chosen.order,
    name = (index) => report.input.stops[index].name,
    rows = [];
  let cumulativeKm = 0;
  for (let i = 1; i < routeOrder.length; i++) {
    const from = routeOrder[i - 1],
      to = routeOrder[i],
      km = report.distanceMatrix[from][to],
      minutes = report.durationMatrix[from][to];
    cumulativeKm += km;
    rows.push(
      `<div class="trip-segment"><b>${i}. ${esc(name(from))} → ${esc(name(to))}</b><small>${lengthText(km * 1000)} · ${timeText(minutes * 60)} · ${lengthText(cumulativeKm * 1000)} cumulative</small></div>`,
    );
  }
  const estimate = chosen,
    turnByTurnKm = sum(legs, 'metres') / 1000,
    turnByTurnMinutes = sum(legs, 'seconds') / 60,
    economicsComparison = economics
      ? compareTripCosts(
          report.baseline.km,
          report.optimized.km,
          report.baseline.minutes,
          report.optimized.minutes,
          economics,
        )
      : null;
  $('tripResults').hidden = false;
  text(
    'tripModeLabel',
    `${tripMode === 'food' ? 'Food delivery' : tripMode === 'courier' ? 'Courier delivery' : 'Traveller'} · ${tripPlan.selected === 'optimized' ? 'Greedy sequence recommended' : 'Original order recommended'}`,
  );
  $('tripSequence').innerHTML = routeOrder
    .map((index, i) => `<span>${i + 1}. ${esc(name(index))}</span>`)
    .join('');
  $('tripMetrics').innerHTML =
    `<span>${lengthText(turnByTurnKm * 1000)} total road distance</span><span>${timeText(turnByTurnMinutes * 60)} road travel</span><span>${clock(turnByTurnMinutes * 60)} ETA</span><span class="${report.savings.km >= 0 ? 'positive' : 'negative'}">${signedLengthText(report.savings.km * 1000)} OSRM matrix distance difference</span><span class="${report.baseline.minutes >= report.optimized.minutes ? 'positive' : 'negative'}">${signedTimeText(report.baseline.minutes - report.optimized.minutes)} time saved vs original</span>${economicsComparison ? `<span>${economicsComparison.fuelSaved.toFixed(2)} ${economics.vehicleType === 'electric' ? 'kWh' : 'L'} saved vs original order</span><span class="${economicsComparison.additionalProfit >= 0 ? 'positive' : 'negative'}">${tripMode === 'traveller' ? `₹${economicsComparison.additionalProfit.toFixed(0)} estimated cost saved` : `₹${economicsComparison.optimized.netProfit.toFixed(0)} estimated net profit`}</span>` : '<span>Enter vehicle mileage and fuel price for cost estimates</span>'}`;
  $('tripComparison').innerHTML =
    `<details><summary>Segment distances and original-order comparison</summary>${rows.join('')}<p>OSRM matrix: original ${lengthText(report.baseline.km * 1000)} · greedy ${lengthText(report.optimized.km * 1000)} · savings ${signedLengthText(report.savings.km * 1000)}. The displayed route uses Valhalla turn-by-turn geometry; providers may return different road estimates. Live traffic is not included.</p>${economicsComparison ? `<p>Original expenses ₹${economicsComparison.original.totalExpenses.toFixed(0)} · greedy expenses ₹${economicsComparison.optimized.totalExpenses.toFixed(0)} · additional profit ${economicsComparison.additionalProfit < 0 ? '−' : ''}₹${Math.abs(economicsComparison.additionalProfit).toFixed(0)}.</p>` : ''}</details>`;
}
function speakJourneyPlan(report = tripPlan?.report, selected = tripPlan?.selected) {
  if (!report || !selected) return;
  const route = selected === 'optimized' ? report.optimized : report.baseline,
    names = report.input.stops,
    segments = [];
  for (let i = 1; i < route.order.length; i++) {
    const from = route.order[i - 1],
      to = route.order[i],
      distance = report.distanceMatrix[from][to];
    segments.push(
      `${names[from].name} to ${names[to].name} is ${distance.toFixed(1)} kilometres.`,
    );
  }
  const timeSaved = report.baseline.minutes - report.optimized.minutes,
    statements = [
      `Your journey starts from ${names[route.order[0]].name}.`,
      ...segments,
      `The recommended journey covers ${route.km.toFixed(1)} kilometres and is estimated to take ${Math.round(route.minutes)} minutes.`,
      `Compared with the original valid order, the greedy route saves ${report.savings.km.toFixed(1)} kilometres and ${timeSaved.toFixed(0)} minutes.`,
    ];
  if (economics) {
    const costs = compareTripCosts(
      report.baseline.km,
      report.optimized.km,
      report.baseline.minutes,
      report.optimized.minutes,
      economics,
    );
    statements.push(
      `Estimated energy saved is ${costs.fuelSaved.toFixed(2)} ${economics.vehicleType === 'electric' ? 'kilowatt hours' : 'litres'}.`,
    );
    statements.push(
      tripMode === 'traveller'
        ? costs.additionalProfit >= 0
          ? `Estimated travel-cost savings are ${costs.additionalProfit.toFixed(0)} rupees.`
          : `The recommended route is estimated to cost ${Math.abs(costs.additionalProfit).toFixed(0)} rupees more than the original route.`
        : `Estimated additional profit is ${costs.additionalProfit.toFixed(0)} rupees.`,
    );
  }
  speak(statements.join(' '));
}
function updateTripInsights(n, remainingMeters, remainingSeconds) {
  if (!tripPlan) return;
  const report = tripPlan.report,
    actualKm = Math.max(0, n.traveledMeters || 0) / 1000,
    projectedKm = ((n.traveledMeters || 0) + remainingMeters) / 1000,
    places = pins.slice(1).filter((pin) => !pin.isReturn),
    deliveries =
      tripPlan.mode === 'food'
        ? places.filter((pin) => pin.type === 'delivery')
        : places,
    done = deliveries.filter((pin) => {
      const index = pins.indexOf(pin);
      return tripPlan.completed.has(index);
    }).length;
  text('insightDistance', lengthText(projectedKm * 1000));
  text('insightTime', timeText(remainingSeconds));
  text('insightCompletedLabel', tripPlan.mode === 'traveller' ? 'Completed destinations' : 'Completed orders');
  text('insightCompleted', `${done} / ${deliveries.length}`);
  text('insightPendingLabel', tripPlan.mode === 'traveller' ? 'Pending destinations' : 'Pending orders');
  text('insightPending', String(Math.max(0, deliveries.length - done)));
  const gps = n.gpsPoint || n.point;
  text('insightLocation', n.preview ? 'Route preview position' : gps ? pair(gps) : 'Waiting for GPS');
  text(
    'insightMotion',
    n.preview
      ? 'GPS not used in preview'
      : n.accuracy == null
        ? 'Waiting for GPS'
        : `${n.speedKph.toFixed(1)} km/h · ±${Math.round(n.accuracy)} m · ${n.status?.match(/Stationary|Moving|Slow movement/)?.[0] || 'Acquiring motion'} · ${motionSensors.status}`,
  );
  $('profitInsight').hidden = tripPlan.mode === 'traveller';
  $('completedInsight').hidden = false;
  if (!economics) {
    text('insightSavings', 'Enter vehicle costs');
    text('insightFuelSaved', 'Enter vehicle costs');
    text('insightProfit', 'Enter earnings and costs');
    text('insightFuel', 'Enter vehicle mileage');
    text('insightExpenses', 'Enter vehicle costs');
    text('insightEarnings', tripPlan.mode === 'traveller' ? 'Not applicable' : 'Enter earnings');
    text('insightNote', 'No fuel or earnings values are assumed. Add your rates to calculate estimates.');
    return;
  }
  const comparison = compareTripCosts(
      report.baseline.km,
      report.optimized.km,
      report.baseline.minutes,
      report.optimized.minutes,
      economics,
    ),
    projected = calculateTripCosts(projectedKm, economics),
    used = calculateTripCosts(actualKm, economics),
    runningExpenses =
      used.fuelCost +
      used.maintenanceCost +
      (economics.tolls + economics.parking + economics.other) *
        Math.min(
          1,
          actualKm / Math.max(0.001, report[tripPlan.selected].km),
        ),
    confirmedEarnings =
      economics.orderCount > 0
        ? done * economics.earningsPerOrder +
          economics.incentives * (done / economics.orderCount)
        : 0,
    savedMoney = comparison.additionalProfit,
    fuelUnit = economics.vehicleType === 'electric' ? ' kWh' : ' L';
  text('insightSavings', `${savedMoney < 0 ? '−' : ''}₹${Math.abs(savedMoney).toFixed(0)}`);
  text('insightFuelSaved', `${comparison.fuelSaved.toFixed(2)}${fuelUnit}`);
  text('insightProfit', `${projected.netProfit < 0 ? 'Loss ' : ''}₹${Math.abs(projected.netProfit).toFixed(0)}`);
  text('insightFuel', `${used.fuelConsumed.toFixed(2)}${fuelUnit}`);
  text('insightRunningCosts', `₹${runningExpenses.toFixed(0)} estimated`);
  text('insightExpenses', `₹${projected.totalExpenses.toFixed(0)} projected`);
  text('insightEarnings', `₹${confirmedEarnings.toFixed(0)} confirmed`);
  for (const [id, value] of [
    ['insightSavings', savedMoney],
    ['insightFuelSaved', comparison.fuelSaved],
    ['insightProfit', projected.netProfit],
  ]) {
    $(id).classList.toggle('positive', value >= 0);
    $(id).classList.toggle('negative', value < 0);
  }
  text(
    'insightNote',
    `Costs are estimated from your rates. Fixed toll, parking and other expenses are apportioned by distance; fuel use is based on accepted GPS distance.`,
  );
}
function completedDeliveryCount(journey) {
  const savedPlan = journey.tripPlan;
  if (!savedPlan || savedPlan.mode === 'traveller') return 0;
  return (journey.pins || pins).filter((pin, index) => {
    if (index === 0 || pin.isReturn || !savedPlan.completed?.has(index)) return false;
    return savedPlan.mode === 'food' ? pin.type === 'delivery' : true;
  }).length;
}
function completedEconomics(journey) {
  const configured = journey.economics || economics;
  if (!configured) return null;
  const count = completedDeliveryCount(journey);
  return {
    ...configured,
    orderCount: count,
    incentives:
      configured.orderCount > 0 ? configured.incentives * (count / configured.orderCount) : 0,
  };
}
function reportLines(journey) {
  const report = journey.tripPlan?.report,
    routeDistance = journey.legs.reduce((total, leg) => total + leg.metres, 0) / 1000,
    elapsedMinutes = Math.max(0, (journey.finishedAt - journey.startedAt) / 60000),
    actualKm = Math.max(0, journey.traveledMeters || 0) / 1000,
    lines = [
      'EcoRoute Journey Summary',
      `Mode: ${journey.tripPlan?.mode || 'Delivery'}`,
      `Route: ${(journey.pins || pins).map((pin) => pin.name).join(' -> ')}`,
      `Planned route distance: ${routeDistance.toFixed(2)} km`,
      `Actual GPS-recorded distance: ${journey.preview ? 'Not recorded (preview)' : actualKm.toFixed(2) + ' km'}`,
      `Elapsed journey time: ${journey.preview ? 'Preview only' : elapsedMinutes.toFixed(1) + ' minutes'}`,
      `Confirmed stops: ${journey.tripPlan?.completed?.size || 0}`,
      `Original-order distance: ${report ? report.baseline.km.toFixed(2) + ' km' : 'Not available'}`,
      `Greedy route distance: ${report ? report.optimized.km.toFixed(2) + ' km' : 'Not available'}`,
      `Distance saved: ${report ? report.savings.km.toFixed(2) + ' km' : 'Not available'}`,
    ];
  if (journey.economics) {
    const configured = journey.economics,
      actual = calculateTripCosts(actualKm, completedEconomics(journey)),
      planned = calculateTripCosts(routeDistance, configured);
    lines.push(
      `Confirmed earnings: INR ${actual.totalEarnings.toFixed(2)}`,
      `Estimated actual-distance energy expense: INR ${actual.fuelCost.toFixed(2)}`,
      `Estimated planned-route expenses: INR ${planned.totalExpenses.toFixed(2)}`,
      `Estimated planned-route net: INR ${planned.netProfit.toFixed(2)}`,
      `Vehicle energy consumed: ${actual.fuelConsumed.toFixed(2)} ${configured.vehicleType === 'electric' ? 'kWh' : 'L'}`,
    );
  } else lines.push('Profit and energy costs: Not calculated; user rates were not provided.');
  lines.push('Confirmed journey history:');
  for (const [index, stop] of (journey.history || []).entries())
    lines.push(
      `${index + 1}. ${stop.type}: ${stop.name} | ${stop.distanceKm.toFixed(2)} km since last confirmation | ${stop.confirmedAt}`,
    );
  lines.push('Road estimates do not include live traffic. GPS distance is an estimate based on accepted fixes.');
  return lines;
}
function pdfEscape(value) {
  return String(value)
    .normalize('NFD')
    .replace(/[^\x20-\x7E]/g, '?')
    .replace(/([\\()])/g, '\\$1');
}
function downloadPdf(lines) {
  const pages = [];
  for (let i = 0; i < lines.length; i += 48) pages.push(lines.slice(i, i + 48));
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  for (let index = 0; index < pages.length; index++) {
    const content = `BT /F1 10 Tf 50 790 Td 12 TL\n${pages[index]
      .map((line) => `(${pdfEscape(line)}) Tj T*`)
      .join('\n')}\nET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`,
      `<< /Length ${new TextEncoder().encode(content).length} >>\nstream\n${content}\nendstream`,
    );
  }
  let pdf = '%PDF-1.4\n',
    offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(new TextEncoder().encode(pdf).length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = new TextEncoder().encode(pdf).length;
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  const url = URL.createObjectURL(new Blob([pdf], { type: 'application/pdf' })),
    link = document.createElement('a');
  link.href = url;
  link.download = 'ecoroute-journey-report.pdf';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function downloadCsv(journey) {
  const escape = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`,
    rows = [
      ['Stop', 'Type', 'GPS distance since previous stop (km)', 'Confirmed at'],
      ...(journey.history || []).map((stop) => [
        stop.name,
        stop.type,
        stop.distanceKm.toFixed(3),
        stop.confirmedAt,
      ]),
    ],
    csv = rows.map((row) => row.map(escape).join(',')).join('\r\n'),
    url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })),
    link = document.createElement('a');
  link.href = url;
  link.download = 'ecoroute-journey-history.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function downloadJourneyReport(format = 'pdf') {
  const journey = nav
    ? {
        ...nav,
        finishedAt: Date.now(),
        tripPlan: tripPlan ? structuredClone(tripPlan) : null,
        pins: structuredClone(pins),
        legs: structuredClone(nav.original),
        economics: economics ? structuredClone(economics) : null,
      }
    : lastJourney ||
      (tripPlan
        ? {
            preview: true,
            startedAt: Date.now(),
            finishedAt: Date.now(),
            traveledMeters: 0,
            history: [],
            tripPlan: structuredClone(tripPlan),
            pins: structuredClone(pins),
            legs: structuredClone(legs),
            economics: economics ? structuredClone(economics) : null,
          }
        : null);
  if (!journey) return message('Start or complete a trip before downloading its report.');
  if (format === 'csv') downloadCsv(journey);
  else downloadPdf(reportLines(journey));
}
function speakCompletion(journey) {
  if (journey.preview) {
    speak('Your route preview is complete. GPS distance and actual expenses were not recorded.');
    return;
  }
  const actualKm = (journey.traveledMeters || 0) / 1000,
    count = completedDeliveryCount(journey),
    placeCount = journey.tripPlan?.mode === 'food'
      ? (journey.pins || pins).filter((pin) => pin.type === 'delivery' && !pin.isReturn).length
      : (journey.pins || pins).filter((pin) => pin.type === 'destination' && !pin.isReturn).length;
  let announcement =
    `Congratulations. You have completed ${placeCount} ${placeCount === 1 ? 'destination' : 'destinations'}. Your accepted GPS distance travelled is ${actualKm.toFixed(1)} kilometres.`;
  if (journey.economics) {
    const actual = calculateTripCosts(actualKm, completedEconomics(journey));
    announcement += ` Your estimated energy expense is ${actual.fuelCost.toFixed(0)} rupees.`;
    if (journey.tripPlan?.mode !== 'traveller')
      announcement += ` Your estimated net profit is ${actual.netProfit.toFixed(0)} rupees from ${count} confirmed deliveries.`;
  } else announcement += ' Add your rates to calculate fuel expense and profit.';
  speak(announcement);
}
function showEconomicsForm() {
  if (!tripPlan) return;
  const delivery = tripMode === 'food' || tripMode === 'courier',
    orderCount =
      tripMode === 'food'
        ? tripPlan.places.filter((pin) => pin.type === 'delivery').length
        : tripMode === 'courier'
          ? tripPlan.places.filter((pin) => pin.type === 'destination').length
          : 0,
    prior = economics || {};
  modal(
    tripMode === 'traveller' ? 'Travel cost estimates' : 'Earnings and expenses',
    `<p>Use your actual rates. Empty prices or costs are not estimated automatically.</p>
      ${delivery ? `<label class="trip-meta">Number of orders / parcels<input id="econOrders" type="number" value="${orderCount}" readonly></label><label class="trip-meta">Earnings per order (₹)<input id="econPerOrder" type="number" min="0" step="0.01" value="${prior.earningsPerOrder ?? ''}" required></label><label class="trip-meta">Total incentives (₹)<input id="econIncentives" type="number" min="0" step="0.01" value="${prior.incentives ?? ''}" required></label>` : ''}
      <label class="trip-meta">Vehicle type<select id="econVehicle" required><option value="" disabled ${prior.vehicleType ? '' : 'selected'}>Select vehicle</option><option value="petrol" ${prior.vehicleType === 'petrol' ? 'selected' : ''}>Petrol</option><option value="diesel" ${prior.vehicleType === 'diesel' ? 'selected' : ''}>Diesel</option><option value="electric" ${prior.vehicleType === 'electric' ? 'selected' : ''}>Electric</option></select></label>
      <label class="trip-meta"><span id="econMileageLabel">Mileage (km/L or km/kWh)</span><input id="econMileage" type="number" min="0.01" step="0.01" value="${prior.mileage ?? ''}" required></label>
      <label class="trip-meta"><span id="econPriceLabel">Fuel price per litre (₹)</span><input id="econEnergyPrice" type="number" min="0" step="0.01" value="${prior.energyPrice ?? ''}" required></label>
      <label class="trip-meta">Maintenance per kilometre (₹)<input id="econMaintenance" type="number" min="0" step="0.01" value="${prior.maintenancePerKm ?? ''}" required></label>
      <label class="trip-meta">Tolls (₹)<input id="econTolls" type="number" min="0" step="0.01" value="${prior.tolls ?? ''}" required></label>
      <label class="trip-meta">Parking (₹)<input id="econParking" type="number" min="0" step="0.01" value="${prior.parking ?? ''}" required></label>
      <label class="trip-meta">Other expenses (₹)<input id="econOther" type="number" min="0" step="0.01" value="${prior.other ?? ''}" required></label>
      <div id="econError" role="alert"></div><button id="saveEconomics" class="primary full">Calculate estimates</button>`,
  );
  const updateLabels = () => {
    const electric = $('econVehicle').value === 'electric';
    text('econMileageLabel', electric ? 'Efficiency (km/kWh)' : 'Mileage (km/L)');
    text('econPriceLabel', electric ? 'Electricity price per kWh (₹)' : 'Fuel price per litre (₹)');
  };
  $('econVehicle').onchange = updateLabels;
  updateLabels();
  click('saveEconomics', () => {
    const value = (id) => $(id).value,
      required = [
        'econMileage',
        'econEnergyPrice',
        'econMaintenance',
        'econTolls',
        'econParking',
        'econOther',
        'econVehicle',
        ...(delivery ? ['econPerOrder', 'econIncentives'] : []),
      ];
    if (required.some((id) => value(id) === '')) {
      text('econError', 'Enter every requested value. Use 0 where a cost does not apply.');
      return;
    }
    const settings = {
      orderCount,
      earningsPerOrder: delivery ? Number(value('econPerOrder')) : 0,
      incentives: delivery ? Number(value('econIncentives')) : 0,
      vehicleType: value('econVehicle'),
      mileage: Number(value('econMileage')),
      energyPrice: Number(value('econEnergyPrice')),
      maintenancePerKm: Number(value('econMaintenance')),
      tolls: Number(value('econTolls')),
      parking: Number(value('econParking')),
      other: Number(value('econOther')),
    };
    try {
      calculateTripCosts(0, settings);
      economics = settings;
      dismiss();
      showTripResults();
      if (nav) updateTrip();
      speakJourneyPlan();
    } catch (error) {
      text('econError', error.message);
    }
  });
}
const fuelLabels = { petrol: 'Petrol', diesel: 'Diesel', cng: 'CNG', electric: 'Electric', none: 'No fuel' };
const currencyText = (value) => value === null ? 'Set energy price' : `₹${value.toFixed(2)}`;
const signedMetric = (value, unit, digits = 2) =>
  `${value < 0 ? '−' : '+'}${Math.abs(value).toFixed(digits)} ${unit}`;
function routeRoles(id) {
  const roles = [];
  if (routeChoices.fastest.id === id) roles.push('Fastest baseline');
  if (routeChoices.shortest.id === id) roles.push('Shortest');
  if (routeChoices.eco.id === id) roles.push('Lowest estimated energy');
  return roles;
}
function renderRouteChoices() {
  if (!routeChoices) return;
  const list = $('routeChoiceCards');
  text('comparisonBaseline', 'Fastest provider route is the comparison baseline');
  $('comparisonWarning').textContent = [
    'Energy is estimated from your vehicle efficiency and route distance; traffic, road gradient and stop-and-go data are not connected.',
    ...(routeChoices.warnings || []),
    activeVehicleProfile.fuelType !== 'none' &&
    (activeVehicleProfile.fuelType === 'electric'
      ? activeVehicleProfile.electricityPricePerKwh === null
      : activeVehicleProfile.fuelPricePerUnit === null)
      ? 'Add your current energy price to calculate money savings.'
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  list.innerHTML = routeChoices.available
    .map((route) => {
      const impact = route.impact,
        comparison = route.comparison,
        roles = routeRoles(route.id),
        fuelLabel = impact.energyUnit === 'none'
          ? 'No fuel model'
          : `${impact.energyUnits.toFixed(2)} ${impact.energyUnit}`,
        co2Label = activeVehicleProfile.fuelType === 'electric'
          ? `${impact.tailpipeKgCO2.toFixed(2)} kg tailpipe · ${
              impact.gridKgCO2 === null ? 'grid factor not set' : `${impact.gridKgCO2.toFixed(2)} kg grid est.`
            }`
          : `${impact.tailpipeKgCO2.toFixed(2)} kg tailpipe`,
        selected = selectedRouteId === route.id,
        eco = routeChoices.eco.id === route.id;
      return `<article class="route-choice${eco ? ' is-eco' : ''}${selected ? ' is-selected' : ''}">
        <div class="route-choice-head"><strong>${esc(roles.join(' · ') || `Alternative ${route.id.split('-').at(-1)}`)}</strong><small>${lengthText(route.distanceKm * 1000)} · ${timeText(route.durationMinutes * 60)}</small></div>
        <div class="route-choice-metrics">
          <span>Arrival<b>${new Date(comparison.selected.arrivalAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</b></span>
          <span>Estimated energy<b>${esc(fuelLabel)}${activeVehicleProfile.estimateBasis === 'illustrative-defaults' ? ' · sample rate' : ''}</b></span>
          <span>Estimated cost<b>${currencyText(impact.cost)}</b></span>
          <span>CO₂<b>${esc(co2Label)}</b></span>
          <span>Energy vs fastest<b>${signedMetric(comparison.fuelSavedUnits, impact.energyUnit, 2)}</b></span>
          <span>Cost vs fastest<b>${comparison.moneySaved === null ? 'Add energy price' : signedMetric(comparison.moneySaved, '₹', 2)}</b></span>
          <span>CO₂ avoided vs fastest<b>${signedMetric(comparison.co2AvoidedKg, 'kg', 2)}</b></span>
          <span>Time vs fastest<b>${signedMetric(-comparison.timeDifferenceMinutes, 'min', 0)}</b></span>
        </div>
        <button type="button" data-select-route="${esc(route.id)}" ${selected || nav ? 'disabled' : ''}>${selected ? 'Selected route' : nav ? 'End navigation to change' : 'Use this route'}</button>
      </article>`;
    })
    .join('');
}
async function compareRoutes() {
  if (waiting || pins.length < 2 || pins.some((pin) => !valid(pin.point)))
    return message('Choose valid route locations before comparing routes.');
  compareController?.abort();
  const controller = (compareController = new AbortController()),
    button = $('compareRoutes');
  button.disabled = true;
  button.textContent = 'Comparing…';
  $('comparisonWarning').textContent = 'Requesting fastest, shortest and provider-returned alternatives…';
  show('routeComparison', true);
  try {
    const result = await fetchRouteChoices(
        pins.map((pin) => pin.point),
        vehicle,
        controller.signal,
      ),
      comparison = compareAvailableRoutes(result.routes, activeVehicleProfile, Date.now());
    if (controller !== compareController) return;
    routeChoices = { ...comparison, warnings: result.warnings };
    selectedRouteId = comparison.fastest.id;
    legs = comparison.fastest.legs;
    map.legs = legs;
    map.fit(pins.map((pin) => pin.point).concat(legs.flatMap((leg) => leg.path)));
    totals();
    renderRouteChoices();
    if (!result.hasDistinctAlternative)
      $('comparisonWarning').textContent += ' The provider returned no distinct path alternatives for these stops.';
  } catch (error) {
    if (controller === compareController && !controller.signal.aborted) {
      show('routeComparison', false);
      message(`Route comparison failed: ${error.message}`, 6500);
    }
  } finally {
    if (controller === compareController) {
      button.disabled = false;
      button.textContent = 'Compare routes';
    }
  }
}
function selectRouteChoice(id) {
  if (!routeChoices || nav) return;
  const route = routeChoices.available.find((choice) => choice.id === id);
  if (!route) return message('That route is no longer available. Compare routes again.');
  selectedRouteId = id;
  legs = route.legs;
  map.legs = legs;
  map.fit(pins.map((pin) => pin.point).concat(legs.flatMap((leg) => leg.path)));
  totals();
  renderRouteChoices();
}
function ecoAnswer(question) {
  const normalized = question.toLowerCase();
  if (!routeChoices) return 'Compare routes first so I can use actual provider route metrics.';
  const eco = routeChoices.eco,
    fastest = routeChoices.fastest,
    comparison = eco.comparison,
    fuelUnit = comparison.selected.energyUnit;
  if (/deliveries today|fuel.*today|today.*fuel/.test(normalized)) {
    const today = completedTripCache.filter((trip) => {
      const date = new Date(trip.completedAt);
      return date.toDateString() === new Date().toDateString();
    });
    const energy = today.reduce((total, trip) => total + (trip.energyUnits || 0), 0);
    return today.length
      ? `Completed trips recorded today used an estimated ${energy.toFixed(2)} ${today[0].energyUnit}. GPS distance is an estimate, not vehicle telemetry.`
      : 'No completed trips are recorded for today.';
  }
  if (/this month|month|avoided.*carbon|co.?2.*month/.test(normalized)) {
    const month = completedTripCache.filter((trip) => {
      const date = new Date(trip.completedAt),
        now = new Date();
      return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth();
    });
    const avoided = month.reduce((total, trip) => total + (trip.co2AvoidedKg || 0), 0);
    return month.length
      ? `Completed-trip route estimates this month show ${avoided.toFixed(2)} kg CO₂ avoided. This is a route-model estimate, not measured emissions.`
      : 'No completed trips are recorded for this month.';
  }
  if (/money|cost|rupee|₹/.test(normalized)) {
    if (comparison.moneySaved === null) return 'Add your current fuel or electricity price in Vehicle & energy to calculate money saved.';
    return comparison.moneySaved >= 0
      ? `The eco-friendly route is estimated to save ₹${comparison.moneySaved.toFixed(2)} versus the fastest route.`
      : `The eco-friendly route is estimated to cost ₹${Math.abs(comparison.moneySaved).toFixed(2)} more than the fastest route.`;
  }
  if (/time|worth|minutes/.test(normalized)) {
    const minutes = eco.durationMinutes - fastest.durationMinutes;
    return minutes <= 0
      ? `The eco-friendly option is ${Math.abs(minutes).toFixed(0)} minutes faster and uses an estimated ${comparison.fuelSavedUnits.toFixed(2)} ${fuelUnit} less than the fastest baseline.`
      : `It takes about ${minutes.toFixed(0)} extra minutes. Estimated energy change is ${signedMetric(comparison.fuelSavedUnits, fuelUnit)} versus the fastest baseline.`;
  }
  if (/carbon|co.?2|emission/.test(normalized)) {
    const less = routeChoices.available.reduce((a, b) =>
      a.impact.estimatedKgCO2 <= b.impact.estimatedKgCO2 ? a : b,
    );
    return `${less.id === fastest.id ? 'The fastest route' : less.label || 'The selected available route'} has the lowest estimated emissions among the returned routes: ${less.impact.estimatedKgCO2.toFixed(2)} kg CO₂.`;
  }
  if (/fuel|petrol|diesel|motorcycle|vehicle|route/.test(normalized)) {
    const difference = comparison.fuelSavedUnits;
    return difference >= 0
      ? `Choose the eco-friendly route to save an estimated ${difference.toFixed(2)} ${fuelUnit} and ${comparison.co2AvoidedKg.toFixed(2)} kg CO₂ compared with the fastest route.${activeVehicleProfile.estimateBasis === 'illustrative-defaults' ? ' The vehicle efficiency is an illustrative sample; set your own rate for a better estimate.' : ''}`
      : `The eco-friendly option selected from provider routes uses an estimated ${Math.abs(difference).toFixed(2)} ${fuelUnit} more than the fastest route. No savings are claimed.`;
  }
  return 'I can compare fuel or energy, CO₂, cost, travel time, and completed-trip totals using the available route estimates.';
}
function vehicleOptionMarkup(categoryId) {
  return VEHICLE_CATEGORIES.map(
    (category) =>
      `<option value="${category.id}" ${category.id === categoryId ? 'selected' : ''}>${esc(category.label)}</option>`,
  ).join('');
}
function updateVehicleFuelOptions(categoryId, selectedFuel, reset = false) {
  const category = VEHICLE_CATEGORIES.find((entry) => entry.id === categoryId);
  if (!category) throw Error('Choose a supported vehicle category.');
  const fuels = category.allowedFuelTypes || [category.fuelType];
  $('vehicleFuelType').innerHTML = fuels
    .map((fuel) => `<option value="${fuel}">${fuelLabels[fuel]}</option>`)
    .join('');
  $('vehicleFuelType').value = fuels.includes(selectedFuel) ? selectedFuel : category.fuelType;
  if (reset) {
    const defaults = createVehicleProfile(categoryId, { fuelType: $('vehicleFuelType').value });
    $('vehicleName').value = defaults.name;
    $('vehicleEfficiency').value = defaults.efficiencyKmPerUnit ?? '';
    $('vehicleFuelPrice').value = defaults.fuelPricePerUnit ?? '';
    $('vehicleWhPerKm').value = defaults.efficiencyWhPerKm ?? '';
    $('vehicleElectricPrice').value = defaults.electricityPricePerKwh ?? '';
    $('vehicleBattery').value = defaults.batteryCapacityKwh ?? '';
  }
  const fuel = $('vehicleFuelType').value,
    combustion = ['petrol', 'diesel', 'cng'].includes(fuel);
  show('vehicleCombustionFields', combustion);
  show('vehicleElectricFields', fuel === 'electric');
  text(
    'vehicleEfficiencyLabel',
    fuel === 'cng' ? 'Efficiency (km/kg)' : 'Mileage (km/L)',
  );
  text('vehicleFuelPriceLabel', fuel === 'cng' ? 'CNG price (₹/kg)' : 'Fuel price (₹/L)');
  if (fuel === 'electric' && reset) {
    const defaults = createVehicleProfile(categoryId, { fuelType: fuel });
    $('vehicleWhPerKm').value = defaults.efficiencyWhPerKm;
  }
}
function showVehicleSettings() {
  const profile = activeVehicleProfile;
  modal(
    'Vehicle & energy profile',
    `<p>Efficiency defaults are illustrative estimates, not measured or manufacturer-verified. Use your own observed mileage and current prices. Fuel use and emissions remain estimates without vehicle telemetry.</p>
      <label class="trip-meta">Vehicle name<input id="vehicleName" type="text" minlength="2" maxlength="60" value="${esc(profile.name)}" required></label>
      <label class="trip-meta">Vehicle category<select id="vehicleCategory">${vehicleOptionMarkup(profile.category)}</select></label>
      <label class="trip-meta">Fuel type<select id="vehicleFuelType"></select></label>
      <div id="vehicleCombustionFields"><label class="trip-meta"><span id="vehicleEfficiencyLabel">Mileage (km/L)</span><input id="vehicleEfficiency" type="number" min="0.01" step="0.01" value="${profile.efficiencyKmPerUnit ?? ''}" required></label>
      <label class="trip-meta"><span id="vehicleFuelPriceLabel">Fuel price (₹/L)</span><input id="vehicleFuelPrice" type="number" min="0" step="0.01" value="${profile.fuelPricePerUnit ?? ''}" placeholder="Enter your current price"></label></div>
      <div id="vehicleElectricFields"><label class="trip-meta">Electric efficiency (Wh/km)<input id="vehicleWhPerKm" type="number" min="1" max="3000" step="1" value="${profile.efficiencyWhPerKm ?? ''}"></label>
      <label class="trip-meta">Electricity price (₹/kWh)<input id="vehicleElectricPrice" type="number" min="0" step="0.01" value="${profile.electricityPricePerKwh ?? ''}" placeholder="Enter your tariff"></label>
      <label class="trip-meta">Battery capacity (kWh)<input id="vehicleBattery" type="number" min="0.01" step="0.1" value="${profile.batteryCapacityKwh ?? ''}"></label>
      <label class="trip-meta">Grid emission factor (kg CO₂/kWh)<input id="vehicleGridFactor" type="number" min="0" max="5" step="0.001" value="${profile.gridEmissionFactorKgPerKwh ?? ''}" placeholder="Optional documented factor"></label></div>
      <label class="trip-meta">Vehicle load (kg, optional)<input id="vehicleLoad" type="number" min="0" max="10000" step="1" value="${profile.vehicleLoadKg ?? ''}"></label>
      <div id="vehicleProfileError" role="alert"></div>
      <button id="saveVehicleProfile" class="primary full">Save vehicle profile</button>`,
  );
  updateVehicleFuelOptions(profile.category, profile.fuelType);
  $('vehicleCategory').onchange = () => {
    const category = $('vehicleCategory').value,
      next = createVehicleProfile(category);
    updateVehicleFuelOptions(category, next.fuelType, true);
  };
  $('vehicleFuelType').onchange = () =>
    updateVehicleFuelOptions($('vehicleCategory').value, $('vehicleFuelType').value);
  click('saveVehicleProfile', async () => {
    try {
      const id = profile.id || crypto.randomUUID(),
        next = validateVehicleProfile({
          id,
          name: $('vehicleName').value,
          category: $('vehicleCategory').value,
          fuelType: $('vehicleFuelType').value,
          efficiencyKmPerUnit: $('vehicleEfficiency').value,
          fuelPricePerUnit: $('vehicleFuelPrice').value,
          efficiencyWhPerKm: $('vehicleWhPerKm').value,
          electricityPricePerKwh: $('vehicleElectricPrice').value,
          batteryCapacityKwh: $('vehicleBattery').value,
          gridEmissionFactorKgPerKwh: $('vehicleGridFactor').value,
          vehicleLoadKg: $('vehicleLoad').value,
        });
      if (productionMode && firebaseUser) {
        const saved = await navigationApi('vehicle-profiles', {
          method: 'POST',
          body: JSON.stringify(next),
        });
        savedVehicleProfiles = (saved.profiles || []).map(validateVehicleProfile);
        activeVehicleProfile =
          savedVehicleProfiles.find((item) => item.id === saved.profile?.id) || next;
      } else {
        savedVehicleProfiles = [
          next,
          ...savedVehicleProfiles.filter((item) => item.id !== next.id),
        ].slice(0, 10);
        activeVehicleProfile = next;
        localStorage.setItem('ecoroute.vehicleProfiles', JSON.stringify(savedVehicleProfiles));
      }
      localStorage.setItem('ecoroute.activeVehicle', activeVehicleProfile.id || '');
      vehicle =
        activeVehicleProfile.category === 'bicycle'
          ? 'bicycle'
          : activeVehicleProfile.category === 'walking'
            ? 'pedestrian'
            : ['petrol-motorcycle', 'petrol-scooter'].includes(activeVehicleProfile.category)
              ? 'motorcycle'
              : 'auto';
      routeChoices = null;
      selectedRouteId = null;
      show('routeComparison', false);
      updateStops();
      dismiss();
      message(
        productionMode && !firebaseUser
          ? 'Vehicle profile saved on this device only. Sign in with Google from Menu to sync it.'
          : 'Vehicle profile saved. Estimates use the configured vehicle rates.',
      );
      if (legs.length && screen === 'plan') plan();
    } catch (error) {
      text('vehicleProfileError', error.message);
    }
  });
}
click('compareRoutes', () => void compareRoutes());
click('vehicleSettings', showVehicleSettings);
$('routeChoiceCards').addEventListener('click', (event) => {
  const button = event.target.closest('[data-select-route]');
  if (button) selectRouteChoice(button.dataset.selectRoute);
});
document.querySelectorAll('[data-eco-question]').forEach((button) => {
  button.addEventListener('click', () => text('ecoAnswer', ecoAnswer(button.dataset.ecoQuestion)));
});
$('ecoQuestionForm').addEventListener('submit', (event) => {
  event.preventDefault();
  text('ecoAnswer', ecoAnswer($('ecoQuestion').value));
});
click('profitSetup', showEconomicsForm);
click('editEconomics', showEconomicsForm);
click('insightReport', () => downloadJourneyReport());
click('downloadReport', () => downloadJourneyReport());
click('insightCsv', () => downloadJourneyReport('csv'));
click('downloadCsvReport', () => downloadJourneyReport('csv'));
click('planTrip', chooseTripMode);
function editTrip() {
  if (!tripPlan) return;
  tripDraft = structuredClone(tripPlan.places);
  tripMode = tripPlan.mode;
  tripRoundTrip = tripPlan.returnTrip;
  $('tripResults').hidden = true;
  renderTripEditor();
}
function applyDraft() {
  const changed =
    vehicle !== editor.vehicle || editor.pins.some((p, i) => meters(p.point, pins[i].point) > 0.1);
  pins = editor.pins;
  vehicle = editor.vehicle;
  note = editor.note;
  editor = null;
  tripMode = null;
  tripDraft = null;
  tripPlan = null;
  $('tripResults').hidden = true;
  if (changed) {
    sample = false;
    plan();
  } else {
    updateStops();
    setScreen('plan');
    fit();
  }
}
click('edit', () => {
  if (productionMode && pins.length === 0) {
    message('Choose New delivery or Plan a Trip to enter real locations.');
    return;
  }
  if (tripPlan) return editTrip();
  beginEdit();
  edit();
});
$('stopList').onclick = (e) => {
  const b = e.target.closest('[data-stop]');
  if (b) {
    if (tripPlan) {
      editTrip();
      return;
    }
    beginEdit();
    choose(+b.dataset.stop);
  }
};
function chooseStopAt(p) {
  modal(
    'Use this map pin',
    '<p>' + pair(p) + '</p>' + types.map((t, i) => row('as' + i, symbols[i], t)).join(''),
  );
  types.forEach((t, i) =>
    click('as' + i, () => {
      beginEdit();
      editor.pins[i] = { name: t + ' pin', point: p, detail: pair(p) };
      if (i === 2) editor.note = '';
      edit();
    }),
  );
}
function setDraft(index, place) {
  const previous = editor.pins[index];
  editor.pins[index] = place;
  if (index === 2 && meters(previous.point, place.point) > 60) editor.note = '';
  for (let i = index + 1; i < 3; i++) {
    if (editor.pins[i].name.startsWith('Choose ')) editor.pins[i].point = place.point;
  }
}
function choose(index) {
  target = index;
  let current = editor.pins[index];
  modal(
    types[index] + ' location',
    '<form id="find"><input aria-label="Place or coordinates" id="query" type="search" autocomplete="off" placeholder="Place or latitude, longitude" maxlength="145" required><button aria-label="Search" class="primary">' +
      icon('search') +
      '</button></form><div id="results"></div>' +
      row('useGPS', 'target', 'Use my location') +
      row('drop', 'pin', 'Choose on map', current.name + ' · ' + pair(current.point)) +
      row('back', 'list', 'Review delivery') +
      '<p>Include the city in your search. Photon receives your query and approximate map centre.</p>',
  );
  click('back', edit);
  click('drop', () => pick(index));
  click('useGPS', () => gpsChoice(index));
  $('find').onsubmit = async (e) => {
    e.preventDefault();
    const id = ++searchID;
    let val = $('query').value;
    text('results', 'Searching…');
    try {
      const places = await search(val, editor.pins[0].point, AbortSignal.timeout(12000));
      if (searchID !== id || !$('results')) return;
      $('results').innerHTML = places.length
        ? places.map((p, i) => row('p' + i, 'pin', p.name, p.detail)).join('')
        : '<p>No places found. Try a landmark or a map pin.</p>';
      places.forEach((p, i) =>
        click('p' + i, () => {
          setDraft(index, p);
          edit();
        }),
      );
    } catch (err) {
      if (id === searchID && $('results')) text('results', err.message);
    }
  };
}
function gps() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation || !window.isSecureContext)
      return reject(
        Error(geolocationError(null, Boolean(navigator.geolocation), Boolean(window.isSecureContext))),
      );
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude, accuracy } = pos.coords;
        if (!valid([longitude, latitude]) || !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 150)
          return reject(Error('Location is too imprecise. Move outdoors or place a pin.'));
        resolve({
          name: 'My location',
          point: [longitude, latitude],
          accuracy,
          detail: 'GPS accuracy ±' + Math.round(accuracy) + ' m',
        });
      },
      (e) => reject(Error(geolocationError(e))),
      { enableHighAccuracy: true, timeout: 14000, maximumAge: 5000 },
    );
  });
}
function locationTime(timestamp) {
  return new Date(timestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
}
async function reverseLocation(point) {
  const [lon, lat] = point,
    params = new URLSearchParams({
      lat: lat.toFixed(4),
      lon: lon.toFixed(4),
      lang: 'en',
      limit: '1',
    }),
    url = nodeApi
      ? '/api/navigation/reverse?' + params
      : 'https://photon.komoot.io/reverse?' + params;
  const response = await fetch(url, {
    signal: AbortSignal.timeout(7000),
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
  });
  if (!response.ok) throw Error(`Address lookup unavailable (HTTP ${response.status}).`);
  return nearbyName((await response.json()).features?.[0]);
}
async function requestInitialLocation() {
  if (!navigator.geolocation || !window.isSecureContext) {
    gpsStatus(geolocationError(null, Boolean(navigator.geolocation), Boolean(window.isSecureContext)), 'error');
    return;
  }
  gpsStatus('Requesting permission for a one-time current-location fix…');
  const pendingPermissionTimer = setTimeout(() => {
    if (!idleLocation)
      gpsStatus('Location permission is pending. The map remains available at its default location.', 'pending');
  }, 8000);
  try {
    const position = await new Promise((resolve, reject) =>
      navigator.geolocation.getCurrentPosition(
        resolve,
        (error) => reject(Error(geolocationError(error))),
        { enableHighAccuracy: true, timeout: 14000, maximumAge: 5000 },
      ),
    );
    const { latitude, longitude, accuracy, heading: direction, speed } = position.coords,
      point = [longitude, latitude],
      timestamp = Number.isFinite(position.timestamp) ? position.timestamp : Date.now();
    if (!valid(point) || !Number.isFinite(accuracy) || accuracy < 0)
      throw Error('GPS returned an invalid coordinate. Try again or choose a map pin.');
    idleLocation = { point, accuracy, heading: direction, speed, timestamp };
    gpsStatus(
      accuracy > 60
        ? `Location signal is weak (±${Math.round(accuracy)} m). Enable precise location or choose a map pin.`
        : `Current location ready · accuracy ±${Math.round(accuracy)} m`,
      accuracy > 60 ? 'weak' : 'ready',
    );
    if (!mapExploring && screen === 'plan') map.aim(point, 17.5);
    map.invalidate();
  } catch (error) {
    gpsStatus(error.message, 'error');
  } finally {
    clearTimeout(pendingPermissionTimer);
  }
}
async function gpsChoice(index) {
  const id = ++searchID;
  text('results', 'Getting GPS location…');
  try {
    const loc = await gps();
    if (id !== searchID || !$('results')) return;
    setDraft(index, loc);
    if (
      index === 0 &&
      sample &&
      editor.pins[1].name === example[1].name &&
      editor.pins[2].name === example[2].name &&
      meters(loc.point, example[0].point) > 3000
    ) {
      editor.pins[1] = { name: 'Choose restaurant', point: loc.point };
      editor.pins[2] = { name: 'Choose customer', point: loc.point };
    }
    edit();
  } catch (e) {
    if (id === searchID && $('results')) text('results', e.message);
  }
}
function pick(i) {
  target = i;
  dismiss();
  text('pickLabel', 'Set ' + types[i].toLowerCase() + ' pin');
  setScreen('pin');
  map.aim(editor.pins[i].point, 18.3);
}
click('placePin', () => {
  const p = map.location;
  if (!valid(p)) return message('Choose a valid map location.');
  if (tripTarget != null) {
    if (!tripDraft && tripPlan) {
      tripDraft = structuredClone(pins.filter((pin) => !pin.isReturn));
      tripPlan = null;
      $('tripResults').hidden = true;
    }
    const index = tripTarget,
      existing = (tripDraft || pins)[index];
    (tripDraft || pins)[index] = {
      ...existing,
      point: p,
      confirmed: true,
      name:
        existing.name.startsWith('Choose ')
          ? 'Map pin'
          : existing.name,
      detail: pair(p),
    };
    tripTarget = null;
    setScreen('plan');
    if (tripDraft) advanceTripPlace();
    else {
      plan();
      message('Pin updated. Recalculating the route.');
    }
    return;
  }
  const prev = editor.pins[target];
  setDraft(target, {
    point: p,
    name:
      meters(prev.point, p) < 60 && !prev.name.startsWith('Choose ')
        ? prev.name
        : types[target] + ' pin',
    detail: pair(p),
  });
  if (target === 2 && meters(prev.point, p) > 60) editor.note = '';
  setScreen('plan');
  fit();
  edit();
});
click('cancelPin', () => {
  if (tripTarget != null) {
    tripTarget = null;
    setScreen('plan');
    if (tripDraft) renderTripEditor();
    return;
  }
  setScreen('plan');
  fit();
  edit();
});
click('locate', () => {
  if (nav) {
    nav.follow = true;
    map.aim(nav.gpsPoint || nav.point, 18.4);
    return;
  }
  if (idleLocation) {
    mapExploring = false;
    map.aim(idleLocation.point, 18.3);
    return;
  }
  void requestInitialLocation();
  return;
});
click('profile', () => {
  modal(
    'Travel by',
    Object.entries(profiles)
      .map(([v, name]) => row(v, modes[v], name, v === vehicle ? 'Selected' : ''))
      .join(''),
  );
  for (const v of Object.keys(profiles))
    click(v, () => {
      dismiss();
      if (vehicle !== v) {
        vehicle = v;
        sample = false;
        plan();
      }
    });
});
function home() {
  if (screen === 'pin') return;
  const index = nav ? nav.leg + 1 : tripPlan ? 1 : 2,
    place = pins[index] || pins.at(-1);
  if (!place) return message('Choose a delivery destination before opening its building view.');
  map.focusPin = index;
  priorScreen = nav ? 'nav' : 'plan';
  if (nav) {
    nav.follow = false;
    if (nav.preview && !nav.arrived) {
      nav.resumeAfterHome = !nav.paused;
      pause(true);
    }
  }
  text('homeTitle', place.name);
  text('homeNote', place.note || note || place.detail || '');
  text('exact', pair(place.point));
  text('fine', nav ? 'Back to navigation' : 'Adjust pin');
  map.pitch = true;
  setScreen('home');
  fit();
}
function closeHome() {
  setScreen(priorScreen);
  if (nav) {
    nav.follow = true;
    if (nav.resumeAfterHome) {
      nav.resumeAfterHome = false;
      pause(false);
    }
    map.aim(nav.gpsPoint || nav.point, 18.3);
  } else fit();
}
click('peek', home);
click('house', home);
click('closeHome', closeHome);
click('fine', () => {
  closeHome();
  if (tripPlan) {
    if (nav) return message('End navigation before changing trip destinations.');
    editTrip();
  } else if (!nav) {
    beginEdit();
    pick(2);
  }
});
document.querySelectorAll('[data-map-style]').forEach((button) => {
  button.addEventListener('click', () => void setMapMode(button.dataset.mapStyle));
});
for (const [i, key] of ['rider', 'restaurant'].entries())
  click(key, () => {
    if (nav) {
      map.aim(i ? pins[1].point : nav.point, 18.5);
      nav.follow = !i;
    } else if (screen === 'plan') {
      if (tripPlan) {
        editTrip();
        if (!i) $('context').querySelector('[data-trip-gps="0"]')?.click();
        return;
      }
      beginEdit();
      choose(i);
    }
  });
function details() {
  modal(
    'Shortest road route',
    `<p>${tripPlan ? 'EcoRoute compares OSRM road-distance and duration matrices, applies a greedy nearest-neighbour sequence with pickup-before-delivery constraints, then requests Valhalla turn-by-turn geometry for the recommended route.' : 'EcoRoute asks Valhalla to minimise road distance for your selected vehicle, first to the restaurant and then to the customer.'} Traffic is not live. The blue line follows mapped roads; verify the final approach on site. 3D building footprints and heights depend on geographic coverage.</p><button id="refresh" class="primary full">${tripPlan ? 'Edit and recalculate trip' : 'Refresh from road server'}</button>`,
  );
  click('refresh', () => {
    dismiss();
    if (tripPlan) return editTrip();
    plan();
  });
}
click('routeInfo', details);
click('menu', () => {
  modal(
    'EcoRoute',
    row('newTrip', 'plus', 'New delivery', 'Start with GPS or search for a place') +
      row('planAtrip', 'road', 'Plan a Trip', 'Traveller, Food Delivery or Courier Delivery') +
      row(
        'account',
        'target',
        firebaseUser ? 'Sign out' : 'Sign in with Google',
        firebaseUser?.email || 'Sync vehicle profiles and completed-trip estimates',
      ) +
      (productionMode ? '' : row('load', 'road', 'Bengaluru example', 'Restore the sample route')) +
      row('whereNow', 'target', 'Where am I?', 'Hear your current location using GPS') +
      row('testVoice', 'sound', 'Test spoken directions', 'English · Device voice') +
      row('how', 'cube', 'Maps and routing') +
      '<p>Navigation runs while this tab is open. Map tiles come from OpenFreeMap. Respect local signs and restrictions.</p>',
  );
  click('planAtrip', chooseTripMode);
  click('account', () => {
    dismiss();
    void signInOrOut();
  });
  if (!productionMode)
    click('load', () => {
      dismiss();
      tripMode = null;
      tripDraft = null;
      tripPlan = null;
      $('tripResults').hidden = true;
      pins = structuredClone(example);
      note = '';
      vehicle = 'motorcycle';
      map.pitch = true;
      map.yaw = -14;
      plan(true);
    });
  click('newTrip', () => {
    tripMode = null;
    tripDraft = null;
    tripPlan = null;
    $('tripResults').hidden = true;
    beginEdit();
    editor.note = '';
    editor.pins = types.map((t) => ({ point: map.location, name: 'Choose ' + t.toLowerCase() }));
    choose(0);
  });
  click('whereNow', () => {
    modal(
      'Where am I?',
      '<p id="whereText">Use a single GPS fix to hear your nearest street and area. Photon receives a rounded position to look up the place name.</p><button id="findMe" class="primary full">Locate and speak</button>',
    );
    click('findMe', async () => {
      const id = ++searchID;
      const current = () => id === searchID && $('modal').open && $('findMe');
      $('findMe').disabled = true;
      text('whereText', 'Getting GPS location…');
      try {
        const fix = await gps();
        if (!current()) return;
        const [lon, lat] = fix.point;
        let name = '';
        try {
          const url =
            (nodeApi ? '/api/navigation/reverse?lat=' : 'https://photon.komoot.io/reverse?lat=') +
            lat.toFixed(4) +
            '&lon=' +
            lon.toFixed(4) +
            '&lang=en&limit=1';
          const r = await fetch(url, {
            signal: AbortSignal.timeout(7000),
            referrerPolicy: 'no-referrer',
            cache: 'no-store',
          });
          if (r.ok) name = nearbyName((await r.json()).features?.[0]);
        } catch {}
        if (!current()) return;
        const description = name
          ? 'You are near ' + name + '.'
          : 'Your approximate coordinates are ' + lat.toFixed(4) + ', ' + lon.toFixed(4) + '.';
        text('whereText', description + ' ' + fix.detail);
        voice = true;
        voiceButton();
        audioError = false;
        speak(description);
        text('findMe', 'Refresh location');
      } catch (e) {
        if (current()) text('whereText', e.message);
      } finally {
        if (current()) $('findMe').disabled = false;
      }
    });
  });
  click('testVoice', () => {
    dismiss();
    voice = true;
    voiceButton();
    speak('Voice navigation is on. Turn left in one hundred metres.');
  });
  click('how', details);
});
function directions() {
  let html = '';
  for (const [i, leg] of legs.entries()) {
    if (nav && i < nav.leg) continue;
    html +=
      '<h3>' +
      types[i + 1] +
      ' · ' +
      esc(pins[i + 1].name) +
      '</h3><small>' +
      lengthText(leg.metres) +
      ' · ' +
      timeText(leg.seconds) +
      '</small>';
    leg.steps.forEach((s, j) => {
      html += row(
        's' + i + '_' + j,
        j === leg.steps.length - 1 ? symbols[i + 1] : 'road',
        s.text,
        s.to > s.at ? lengthText(s.to - s.at) : '',
      );
    });
  }
  modal('Turn by turn', html);
  for (const [i, l] of legs.entries())
    l.steps.forEach((s, j) => {
      const id = 's' + i + '_' + j;
      if ($(id))
        click(id, () => {
          dismiss();
          if (nav) nav.follow = false;
          map.aim(along(l, s.at), 18.4);
          speak(s.text);
        });
    });
}
click('steps', directions);
click('navSteps', directions);
async function plan(saved = false) {
  routing?.abort();
  const token = (routing = new AbortController());
  greedyReport = null;
  greedyEstimateOnly = false;
  show('greedyResults', false);
  map.setComparisonRoutes(null);
  compareController?.abort();
  routeChoices = null;
  selectedRouteId = null;
  show('routeComparison', false);
  waiting = true;
  sample = saved;
  legs = [];
  map.legs = [];
  show('problem', false);
  setScreen('plan');
  updateStops();
  totals();
  fit();
  const timer = setTimeout(() => token.abort(), 18000);
  try {
    if (pins.some((p) => p.name.startsWith('Choose ')))
      throw Error('Select all three locations under Edit.');
    const data = saved
      ? unpack(await previewData, 2)
      : await fetchRoute(
          pins.map((p) => p.point),
          vehicle,
          token.signal,
        );
    if (token !== routing) return;
    legs = data;
    map.legs = legs;
  } catch (err) {
    if (token === routing) {
      text('problem', err.message);
      show('problem', true);
    }
  } finally {
    clearTimeout(timer);
    if (token === routing) {
      waiting = false;
      totals();
      if (screen === 'plan') fit();
    }
  }
}

const synth = window.speechSynthesis;
function voiceButton() {
  $('sound').innerHTML = icon(voice ? 'sound' : 'mute');
  $('sound').title = voice ? 'Mute voice' : 'Enable voice';
  $('sound').setAttribute('aria-label', $('sound').title);
}
let audioError = false,
  backup = false,
  voiceWorker,
  player,
  playing,
  voiceId = 0;
function prepareAudio() {
  try {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) return;
    player ??= new Audio();
    if (player.state === 'suspended') player.resume().catch(() => {});
  } catch {}
}
window.addEventListener(
  'click',
  (e) => {
    if (
      e.target.closest?.(
        '#live,#try,#preview,#here,#testVoice,#sound,#repeat,#findMe,#action,#steps,#navSteps',
      )
    )
      prepareAudio();
  },
  true,
);
function stopVoice() {
  voiceId++;
  synth?.cancel();
  if (playing) {
    try {
      playing.stop();
    } catch {}
    playing = null;
  }
}
function unavailable() {
  if (!audioError) message('Audio unavailable. Follow the written turns.');
  audioError = true;
}
function localSpeech(id, t) {
  if (id !== voiceId || !voice) return;
  backup = true;
  prepareAudio();
  if (!player || !window.Worker) return unavailable();
  try {
    if (!voiceWorker) {
      voiceWorker = new Worker('voice-worker.js');
      voiceWorker.onerror = () => {
        voiceWorker.terminate();
        voiceWorker = null;
        unavailable();
      };
      voiceWorker.onmessage = async ({ data }) => {
        if (data.id !== voiceId || !voice) return;
        try {
          if (data.error) throw Error();
          const buffer = await player.decodeAudioData(data.wav);
          if (data.id !== voiceId || !voice) return;
          if (player.state !== 'running') await player.resume();
          if (data.id !== voiceId || !voice) return;
          const out = player.createBufferSource();
          out.buffer = buffer;
          out.connect(player.destination);
          playing = out;
          out.onended = () => {
            if (playing === out) playing = null;
          };
          out.start();
          $('sound').title = 'Local voice · Mute';
        } catch {
          unavailable();
        }
      };
    }
    voiceWorker.postMessage({ id, text: t });
  } catch {
    unavailable();
  }
}
function speak(t) {
  if (!voice || !t) return;
  stopVoice();
  const id = voiceId;
  if (backup || !synth || !window.SpeechSynthesisUtterance) return localSpeech(id, t);
  try {
    const u = new SpeechSynthesisUtterance(t);
    const voices = synth.getVoices();
    u.voice =
      voices.find((v) => v.lang.toLowerCase() === voiceLang.toLowerCase()) ||
      voices.find((v) => v.lang.toLowerCase().startsWith(voiceLang.slice(0, 2).toLowerCase())) ||
      null;
    u.lang = u.voice?.lang || voiceLang;
    u.rate = 1;
    u.onerror = (e) => {
      if (!['canceled', 'interrupted'].includes(e.error)) localSpeech(id, t);
    };
    synth.speak(u);
  } catch {
    localSpeech(id, t);
  }
}
function parseCount(transcript) {
  const textValue = transcript.toLowerCase().trim(),
    digit = textValue.match(/\b\d{1,2}\b/);
  if (digit) return Number(digit[0]);
  const ones = {
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
    eleven: 11,
    twelve: 12,
    thirteen: 13,
    fourteen: 14,
    fifteen: 15,
    sixteen: 16,
    seventeen: 17,
    eighteen: 18,
    nineteen: 19,
    twenty: 20,
  };
  return ones[textValue.match(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b/)?.[0]] || null;
}
function listenOnce(onTranscript, statusId = 'tripStatus') {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    text(statusId, 'Voice input is unavailable in this browser. You can type or choose a map pin.');
    return;
  }
  recognition?.stop();
  const active = new SpeechRecognition();
  recognition = active;
  active.lang = voiceLang;
  active.interimResults = false;
  active.maxAlternatives = 1;
  active.onstart = () => text(statusId, 'Listening…');
  active.onresult = (event) => {
    const transcript = event.results?.[0]?.[0]?.transcript;
    if (transcript) onTranscript(transcript);
    else text(statusId, 'No speech detected. Please try again or type.');
  };
  active.onerror = (event) => {
    text(statusId, event.error === 'not-allowed' ? 'Microphone permission denied.' : 'Voice input failed. Please type or try again.');
  };
  active.onend = () => {
    if (recognition === active) recognition = null;
  };
  try {
    active.start();
  } catch (error) {
    recognition = null;
    text(statusId, error.message || 'Voice input could not start.');
  }
}
click('sound', () => {
  voice = !voice;
  voiceButton();
  if (voice) {
    audioError = false;
    speak(nav?.spoken || 'Voice guidance on.');
  } else {
    stopVoice();
    message('Voice muted');
  }
});
click('repeat', () => {
  voice = true;
  voiceButton();
  speak(nav?.spoken);
});
function stopWatch(n) {
  clearInterval(n.timer);
  if (n.motion) cancelAnimationFrame(n.motion);
  if (n.watch != null) navigator.geolocation.clearWatch(n.watch);
  n.controller?.abort();
  n.watch = null;
}
async function recordCompletedNavigation(current) {
  if (current.preview || !firebaseUser || !activeVehicleProfile) return;
  const distanceKm = Math.max(0, (current.traveledMeters || 0) / 1000);
  if (distanceKm <= 0) return;
  const durationMinutes = Math.max(0, (current.finishedAt - current.startedAt) / 60000);
  const planned = economics?.[0];
  const baseline = routeChoices?.fastest;
  const selected = routeChoices?.available?.find((route) => route.id === selectedRouteId);
  try {
    const result = await navigationApi('completed-trips', {
      method: 'POST',
      body: JSON.stringify({
        journeyId: crypto.randomUUID(),
        distanceKm,
        durationMinutes,
        profileId: activeVehicleProfile.id,
        tripMode: tripPlan?.mode === 'food' ? 'food'
          : tripPlan?.mode === 'traveller' ? 'traveller'
          : tripPlan ? 'delivery'
          : 'courier',
        completedStops: tripPlan?.completed?.size || 0,
        ...(baseline && selected
          ? {
              baselineDistanceKm: baseline.impact?.distanceKm,
              baselineMinutes: baseline.durationMinutes,
              selectedDistanceKm: selected.impact?.distanceKm,
              selectedMinutes: selected.durationMinutes,
            }
          : {}),
        ...(activeBusinessId ? { businessId: activeBusinessId } : {}),
      }),
    });
    if (!result.duplicate) completedTripCache.unshift(result.trip);
  } catch (error) {
    message(`Completed-trip estimate was not saved: ${error.message}`, 6500);
  }
}
function stopNavigation(finished = false) {
  if (!nav) return;
  const current = nav;
  current.finishedAt = Date.now();
  current.tripPlan = tripPlan ? structuredClone(tripPlan) : null;
  current.pins = structuredClone(pins);
  current.legs = structuredClone(current.original);
  current.economics = economics ? structuredClone(economics) : null;
  lastJourney = {
    ...current,
  };
  stopWatch(current);
  stopMotionSensors();
  nav = null;
  if (idleLocation)
    gpsStatus(
      `GPS paused · last fix ${locationTime(idleLocation.timestamp)} · tracking stops outside navigation`,
      'ready',
    );
  stopVoice();
  legs = current.original;
  map.rider = null;
  map.legs = legs;
  setScreen('plan');
  updateStops();
  totals();
  fit();
  if (finished) {
    void recordCompletedNavigation(current);
    const title = tripPlan
      ? current.preview
        ? 'Trip preview complete'
        : 'Journey complete'
      : current.preview
        ? 'Preview complete'
        : 'Delivery complete';
    const summary = tripPlan
      ? `<p>${tripPlan.completed.size} stop${tripPlan.completed.size === 1 ? '' : 's'} confirmed.</p><p>${lengthText(sum(legs, 'metres'))} planned · ${timeText(sum(legs, 'seconds'))} estimated · ${current.preview ? 'GPS not used' : lengthText(current.traveledMeters || 0) + ' actually travelled'}</p><p>${economics ? `Estimated expenses ₹${calculateTripCosts((current.traveledMeters || 0) / 1000, completedEconomics(current)).totalExpenses.toFixed(0)} · estimated net ₹${calculateTripCosts((current.traveledMeters || 0) / 1000, completedEconomics(current)).netProfit.toFixed(0)}` : 'Add your actual rates to calculate profit and expenses.'}</p>`
      : `<p>${esc(pins[1]?.name || 'Start')} to ${esc(pins[2]?.name || pins.at(-1)?.name || 'Destination')}</p><p>${lengthText(sum(legs, 'metres'))} planned · ${timeText(sum(legs, 'seconds'))} estimated</p>`;
    modal(
      title,
      summary +
        '<div class="trip-results-actions"><button id="completionPdf" class="secondary">Download PDF</button><button id="completionCsv" class="secondary">Download CSV</button><button id="done" class="primary">Done</button></div>',
    );
    click('done', dismiss);
    click('completionPdf', () => downloadJourneyReport('pdf'));
    click('completionCsv', () => downloadJourneyReport('csv'));
    if (tripPlan) speakCompletion(current);
  }
}
click('end', () => stopNavigation());
function pause(flag) {
  if (!nav?.preview) return;
  nav.paused = flag;
  nav.tick = performance.now();
  $('pause').innerHTML = icon(flag ? 'play' : 'pause');
  $('pause').setAttribute('aria-label', flag ? 'Resume preview' : 'Pause preview');
  if (flag) stopVoice();
  text('liveTag', flag ? 'Preview paused' : 'Route preview');
}
click('pause', () => pause(!nav.paused));
click('insightsToggle', () => {
  const expanded = $('insightsPanel').hidden;
  $('insightsPanel').hidden = !expanded;
  $('insightsToggle').setAttribute('aria-expanded', String(expanded));
  layout();
  map.invalidate();
});
click('here', () => {
  if (!nav) return;
  voice = true;
  voiceButton();
  audioError = false;
  const report = locationReport(nav, legs[nav.leg], pins[nav.leg + 1].name);
  speak(report.speech);
  message(report.speech, 3500);
});

// Interpolate only the displayed position. Speech and rerouting always use the latest fix.
const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
function followTrip(n, leg) {
  const from = n.shownAt ?? n.at,
    target = n.at,
    started = performance.now();
  const smooth =
    !n.arrived &&
    !n.off &&
    !n.weak &&
    !reduced?.matches &&
    n.drawLeg === leg &&
    Math.abs(target - from) < 100;
  n.drawLeg = leg;
  if (n.motion) cancelAnimationFrame(n.motion);
  const duration = smooth
    ? n.preview
      ? 150
      : Math.min(850, Math.max(170, started - (n.lastMove ?? started)))
    : 0;
  n.lastMove = started;
  function step(now) {
    n.motion = 0;
    if (nav !== n) return;
    const t = duration ? Math.min(1, Math.max(0, (now - started) / duration)) : 1;
    n.shownAt = from + (target - from) * t;
    n.shownPoint = t === 1 ? n.point : along(leg, n.shownAt);
    if (n.follow && screen === 'nav') {
      if (!n.center || n.arrived) map.aim(n.shownPoint, n.arrived ? 18.9 : map.zoom);
      else map.track(n.shownPoint);
      n.center = n.shownPoint;
    } else map.invalidate(false);
    if (t < 1) n.motion = requestAnimationFrame(step);
  }
  step(started);
}
function updateTrip() {
  const n = nav,
    leg = legs[n.leg];
  if (!leg || !pins[n.leg + 1]) return;
  const idx = n.leg + 1,
    c = cue(leg, n.at),
    remaining = Math.max(0, leg.total - n.at);
  const destination = pins[idx],
    next = along(leg, Math.min(leg.total, n.at + 18));
  map.focusPin = idx;
  if (remaining > 4 && !n.off) n.bearing = heading(along(leg, n.at), next);
  if (!n.off) n.point = along(leg, n.at);
  const compassIsFresh = Date.now() - motionSensors.lastReading < 8000,
    headingTarget =
      n.speedKph > 3 || !compassIsFresh || !Number.isFinite(motionSensors.heading)
        ? n.bearing
        : motionSensors.heading;
  if (n.follow && !n.preview && Number.isFinite(headingTarget)) {
    const delta = ((((headingTarget - map.yaw) % 360) + 540) % 360) - 180;
    map.yaw += delta * 0.16;
  }
  const nearEnd = remaining <= (n.preview ? 1 : 16) && !n.off;
  if (nearEnd && !n.arrived) {
    n.arrived = true;
    if (!n.preview && n.watch != null) {
      navigator.geolocation.clearWatch(n.watch);
      n.watch = null;
      gpsStatus(`At destination · GPS paused · last fix ${locationTime(n.lastFix)}`, 'ready');
    }
    const nextPin = pins[idx + 1],
      nextDistance = legs[idx]?.metres,
      ordinal = pins.slice(1, idx + 1).filter((pin) => !pin.isReturn).length;
    n.spoken = tripPlan
      ? destination.type === 'pickup'
        ? `You have reached restaurant pickup for order ${destination.orderId}. Confirm collection at ${destination.name}.`
        : destination.type === 'delivery'
          ? `You have reached customer delivery for order ${destination.orderId}. Confirm delivery at ${destination.name}.`
          : `You have reached destination ${ordinal}, ${destination.name}.${nextPin && Number.isFinite(nextDistance) ? ` Your next destination is ${nextPin.name}, ${lengthText(nextDistance)} away.` : ''}`
      : (idx === 1
          ? 'At the pickup stop. Confirm collection at '
          : 'Near the drop-off. Check the entrance at ') +
        destination.name +
        '.';
    speak(n.spoken);
  }
  const isLeft = /left/i.test(c.step.text),
    isTurn = /turn|bear|keep|exit/i.test(c.step.text);
  const symbol = n.arrived || c.final ? pinIcon(destination, idx) : isTurn ? 'turn' : 'nav';
  if (n.symbol !== symbol) {
    $('repeat').innerHTML = icon(symbol);
    n.symbol = symbol;
  }
  const here = locationReport(n, leg, destination.name);
  text('streetNow', here.label);
  $('repeat').style.transform = isLeft && isTurn ? 'scaleX(-1)' : 'none';
  text(
    'turnDistance',
    n.arrived
      ? destination.type === 'pickup'
        ? 'At pickup'
        : destination.type === 'delivery'
          ? 'At delivery'
          : 'At destination'
      : lengthText(c.distance),
  );
  const instruction = c.final ? 'Approach ' + destination.name : c.step.text;
  text('turnText', n.arrived ? destination.name : instruction);
  text('nextStop', pinRole(destination, idx) + ' · ' + destination.name);
  const remainingJourney = remaining + sum(legs.slice(n.leg + 1), 'metres'),
    remainingSeconds = c.left + sum(legs.slice(n.leg + 1), 'seconds');
  text(
    'remaining',
    n.arrived
      ? 'Confirm the entrance before continuing.'
      : lengthText(remaining) + ' to this stop · ' + timeText(remainingSeconds) + ' · ' + clock(remainingSeconds),
  );
  text('travelled', n.preview ? 'Preview' : lengthText(n.traveledMeters || 0));
  text('journeyRemaining', lengthText(remainingJourney));
  $('progress').style.width = (100 * n.at) / leg.total + '%';
  const gap = meters(leg.path.at(-1), destination.point);
  let info = n.arrived && gap > 7 ? 'Pin is ' + lengthText(gap) + ' from the mapped road. ' : '';
  if (!tripPlan && idx === 2 && note) info += note;
  if (!info)
    info = n.preview
      ? 'Simulated movement · GPS is off'
      : `${n.status || 'GPS active'} · ${motionSensors.status}`;
  text('navNote', info);
  updateTripInsights(n, remainingJourney, remainingSeconds);
  text(
    'action',
    n.arrived
      ? tripPlan
        ? destination.isReturn
          ? 'Finish Journey'
          : destination.type === 'pickup'
            ? 'Confirm pickup'
            : destination.type === 'delivery'
              ? 'Confirm delivery'
              : 'Continue to Next Destination'
        : idx === 1
          ? 'Confirm pickup'
          : 'Mark delivered'
      : n.preview
        ? 'Next turn'
        : !tripPlan && idx === 2
          ? '3D drop-off'
          : 'Recenter',
  );
  show('pause', n.preview && !n.arrived);
  if (!n.arrived && !n.off) {
    const band = c.distance > 160 ? 2 : c.distance > 32 ? 1 : 0;
    const mark = [n.leg, c.i, band].join('/');
    const spoken =
      (band ? 'In ' + Math.max(10, Math.round(c.distance / 10) * 10) + ' metres, ' : '') + instruction;
    if (n.last !== mark) {
      n.last = mark;
      n.spoken = spoken;
      const road = currentRoad(leg, n.at);
      const alert =
        road &&
        road !== n.announcedRoad &&
        c.distance > 55 &&
        (!n.streetTime || Date.now() - n.streetTime > 15000);
      if (alert) {
        n.announcedRoad = road;
        n.streetTime = Date.now();
      }
      speak((alert ? (n.preview ? 'Preview on ' : 'You are on ') + road + '. ' : '') + spoken);
    }
  }
  if (n.off) {
    text('turnDistance', 'Off route');
    text('turnText', n.status);
    text('navNote', 'Check the road before continuing.');
  }
  followTrip(n, leg);
  if (
    n.arrived &&
    (tripPlan ? destination.type === 'delivery' || tripMode === 'courier' : idx === 2) &&
    screen === 'nav' &&
    !n.inspected
  ) {
    n.inspected = true;
    home();
  }
}
async function reroute(n, fix) {
  if (n.controller || Date.now() - n.rerouted < 15000) return;
  const index = n.leg;
  n.rerouted = Date.now();
  n.controller = new AbortController();
  n.status = 'Recalculating from GPS…';
  speak(n.status);
  const timer = setTimeout(() => n.controller?.abort(), 15000);
  try {
    const stops = [fix, ...pins.slice(index + 1).map((p) => p.point)];
    const fresh = await fetchRoute(stops, vehicle, n.controller.signal);
    if (nav !== n || n.leg !== index || !n.off || n.arrived) return;
    legs = [...legs.slice(0, index), ...fresh];
    map.legs = legs;
    n.at = 0;
    n.filter = null;
    n.lastFixAt = null;
    n.lastAcceptedPoint = null;
    n.lastMatchedAt = 0;
    n.last = '';
    n.off = 0;
    n.status = 'Route updated';
    updateTrip();
  } catch {
    if (nav === n && n.off) {
      n.status = 'Could not reroute. Check your network.';
      updateTrip();
    }
  } finally {
    clearTimeout(timer);
    n.controller = null;
  }
}
function stopMotionSensors() {
  for (const [event, listener] of motionSensors.listeners)
    window.removeEventListener?.(event, listener);
  motionSensors.listeners = [];
  for (const sensor of motionSensors.devices) {
    try {
      sensor.stop();
    } catch {}
  }
  motionSensors.devices = [];
  motionSensors.enabled = false;
}
async function enableMotionSensors() {
  if (motionSensors.enabled) return motionSensors.status;
  const permissions = [window.DeviceMotionEvent, window.DeviceOrientationEvent];
  let permitted = true,
    supported = false;
  const permissionRequests = [];
  for (const Api of permissions) {
    if (!Api) continue;
    supported = true;
    if (typeof Api.requestPermission === 'function') {
      try {
        permissionRequests.push(Promise.resolve(Api.requestPermission()).catch(() => 'denied'));
      } catch {
        permissionRequests.push(Promise.resolve('denied'));
      }
    }
  }
  if ((await Promise.all(permissionRequests)).some((permission) => permission !== 'granted'))
    permitted = false;
  if (!permitted) {
    motionSensors.status = 'GPS-only · motion permission unavailable';
    return motionSensors.status;
  }
  const onOrientation = (event) => {
    let headingDegrees = Number(event.webkitCompassHeading);
    if (!Number.isFinite(headingDegrees) && event.absolute && Number.isFinite(event.alpha))
      headingDegrees = (360 - event.alpha + 360) % 360;
    if (Number.isFinite(headingDegrees)) {
      motionSensors.heading = (headingDegrees + 360) % 360;
      motionSensors.lastReading = Date.now();
    }
  };
  const onMotion = (event) => {
    const acceleration = event.acceleration;
    if (
      acceleration &&
      [acceleration.x, acceleration.y, acceleration.z].every(Number.isFinite)
    ) {
      motionSensors.acceleration = Math.hypot(
        acceleration.x,
        acceleration.y,
        acceleration.z,
      );
      motionSensors.lastReading = Date.now();
    }
  };
  for (const event of ['deviceorientationabsolute', 'deviceorientation', 'devicemotion']) {
    const listener =
      event === 'devicemotion'
        ? onMotion
        : onOrientation;
    window.addEventListener(event, listener, { passive: true });
    motionSensors.listeners.push([event, listener]);
  }
  const startGenericSensor = (SensorType, onReading) => {
    if (typeof SensorType !== 'function') return;
    try {
      const sensor = new SensorType({ frequency: 10 });
      sensor.addEventListener('reading', () => {
        onReading(sensor);
        motionSensors.lastReading = Date.now();
      });
      sensor.addEventListener('error', () => {
        motionSensors.status = 'GPS + device compass';
      });
      sensor.start();
      motionSensors.devices.push(sensor);
      supported = true;
    } catch {
      motionSensors.status = 'GPS + browser motion sensors';
    }
  };
  startGenericSensor(window.Accelerometer, (sensor) => {
    motionSensors.acceleration = Math.hypot(sensor.x || 0, sensor.y || 0, sensor.z || 0);
  });
  startGenericSensor(window.Gyroscope, (sensor) => {
    motionSensors.rotationRate = Math.hypot(sensor.x || 0, sensor.y || 0, sensor.z || 0);
  });
  motionSensors.enabled = true;
  motionSensors.status = supported ? 'GPS + motion sensors' : 'GPS-only · sensors unsupported';
  return motionSensors.status;
}
function watch(n) {
  n.weak = false;
  n.lastFix = Date.now();
  n.watch = navigator.geolocation.watchPosition(
    (pos) => {
      if (nav !== n || n.arrived) return;
      const { latitude, longitude, accuracy, speed, heading: gpsHeading } = pos.coords,
        point = [longitude, latitude],
        fixTime = Number.isFinite(pos.timestamp) ? pos.timestamp : Date.now();
      if (
        !valid(point) ||
        !Number.isFinite(accuracy) ||
        accuracy > 60 ||
        Date.now() - pos.timestamp > 20000
      ) {
        n.last = '';
        stopVoice();
        n.weak = true;
        text('streetNow', 'GPS unavailable');
        text('navNote', 'Weak GPS signal. Guidance paused.');
        gpsStatus(
          `Weak GPS · accuracy ${Number.isFinite(accuracy) ? '±' + Math.round(accuracy) + ' m' : 'unknown'} · last good fix ${locationTime(n.lastFix)}`,
          'weak',
        );
        return;
      }
      n.weak = false;
      n.lastFix = Date.now();
      n.accuracy = accuracy;
      n.gpsPoint = point;
      const elapsedSeconds = n.lastFixAt ? Math.max(0.1, (fixTime - n.lastFixAt) / 1000) : 0,
        derivedSpeed =
          n.lastAcceptedPoint && elapsedSeconds
            ? meters(n.lastAcceptedPoint, point) / elapsedSeconds
            : 0,
        speedMps = Number.isFinite(speed) && speed >= 0 ? speed : derivedSpeed,
        speedKph = Math.max(0, speedMps * 3.6);
      if (n.lastAcceptedPoint && n.lastFixAt) {
        const maxPlausibleMovement = Math.max(
          100,
          speedMps * Math.max(elapsedSeconds, 1) * 2.5 + accuracy * 2,
        );
        if (meters(n.lastAcceptedPoint, point) > maxPlausibleMovement) {
          n.status = 'Ignoring an implausible GPS jump';
          gpsStatus('GPS jump ignored · waiting for a consistent fix', 'weak');
          updateTrip();
          return;
        }
      }
      idleLocation = {
        point,
        accuracy,
        heading: gpsHeading,
        speed,
        timestamp: fixTime,
      };
      gpsStatus(
        `Live GPS · ±${Math.round(accuracy)} m · ${speedKph.toFixed(1)} km/h · updated ${locationTime(fixTime)}`,
        'live',
      );
      n.speedKph = speedKph;
      const match = snap(legs[n.leg], point, n.at);
      if (match.gap > Math.max(32, accuracy * 1.25)) {
        n.off++;
        n.point = point;
        if (n.off === 1) {
          n.status = 'Checking your position…';
          n.last = '';
          n.spoken = 'Route check in progress.';
          stopVoice();
        }
        if (n.off >= 2) reroute(n, point);
      } else {
        n.off = 0;
        const progressMeasurement =
          match.at > legs[n.leg].total - 16 &&
          meters(point, legs[n.leg].path.at(-1)) > 22
            ? Math.max(0, legs[n.leg].total - 18)
            : match.at;
        n.filter = smoothRouteProgress(
          n.filter,
          progressMeasurement,
          accuracy,
          elapsedSeconds,
          speedMps,
          legs[n.leg].total,
        );
        n.at = n.filter.position;
        if (match.at > (n.lastMatchedAt || 0))
          n.traveledMeters = (n.traveledMeters || 0) + Math.max(0, n.at - (n.lastMatchedAt || 0));
        n.lastMatchedAt = n.at;
        n.lastAcceptedPoint = point;
        n.lastFixAt = fixTime;
        if (Number.isFinite(gpsHeading) && speedKph > 2) n.bearing = gpsHeading;
        n.stationaryFixes = speedKph < 1 ? (n.stationaryFixes || 0) + 1 : 0;
        const stationary =
          n.stationaryFixes >= 2 &&
          (motionSensors.acceleration == null || motionSensors.acceleration < 0.45);
        n.status =
          `GPS accuracy ±${Math.round(accuracy)} m · ${speedKph.toFixed(1)} km/h · ${stationary ? 'Stationary' : speedKph > 2 ? 'Moving' : 'Slow movement'}`;
      }
      updateTrip();
    },
    (err) => {
      if (nav !== n) return;
      n.weak = true;
      text('streetNow', 'GPS unavailable');
      stopVoice();
      text(
        'navNote',
        err.code === 1
          ? 'Location permission denied. End navigation to retry.'
          : 'GPS unavailable. Guidance paused.',
      );
    },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
  );
}
function beginNavigation(preview, atStore = false) {
  if (nav || legs.length !== pins.length - 1) return;
  const n = (nav = {
    preview,
    original: legs,
    point: legs[0].path[0],
    at: atStore ? legs[0].total : 0,
    leg: 0,
    last: '',
    center: null,
    off: 0,
    follow: true,
    arrived: false,
    paused: false,
    tick: performance.now(),
    rerouted: 0,
    inspected: false,
    traveledMeters: 0,
    lastMatchedAt: atStore ? legs[0].total : 0,
    startedAt: Date.now(),
    history: [],
    speedKph: 0,
    stationaryFixes: 0,
  });
  map.rider = n;
  setScreen('nav');
  show('insightsToggle', Boolean(tripPlan));
  $('insightsPanel').hidden = true;
  $('insightsToggle').setAttribute('aria-expanded', 'false');
  map.pitch = true;
  map.zoom = 18;
  text('liveTag', preview ? 'Route preview' : 'GPS navigation');
  if (preview) {
    pause(false);
    n.timer = setInterval(() => {
      if (nav !== n || n.paused || n.arrived || $('modal').open) {
        n.tick = performance.now();
        return;
      }
      const now = performance.now(),
        dt = Math.min(500, now - n.tick);
      n.tick = now;
      n.at = Math.min(legs[n.leg].total, n.at + dt * 0.023);
      updateTrip();
    }, 150);
  } else {
    watch(n);
    n.timer = setInterval(() => {
      if (n === nav && !n.arrived && Date.now() - n.lastFix > 20000) {
        n.weak = true;
        text('streetNow', 'GPS unavailable');
        text('navNote', 'GPS signal lost. Guidance paused.');
        gpsStatus(`Stale GPS · last good fix ${locationTime(n.lastFix)}`, 'stale');
        stopVoice();
      }
    }, 4000);
  }
  updateTrip();
}
click('action', () => {
  const n = nav;
  if (!n) return;
  if (n.arrived) {
    if (tripPlan) {
      if (!pins[n.leg + 1].isReturn) tripPlan.completed.add(n.leg + 1);
      const arrivedPin = pins[n.leg + 1];
      n.history.push({
        name: arrivedPin.name,
        type: arrivedPin.type || 'destination',
        distanceKm: Math.max(0, (n.traveledMeters || 0) - (n.historyMeters || 0)) / 1000,
        confirmedAt: new Date().toISOString(),
      });
      n.historyMeters = n.traveledMeters || 0;
      if (n.leg >= legs.length - 1) {
        stopNavigation(true);
        return;
      }
      n.leg++;
      n.lastMatchedAt = 0;
      n.filter = null;
      n.lastFixAt = null;
      n.lastAcceptedPoint = null;
      n.announcedRoad = '';
      n.streetTime = 0;
      n.rerouted = 0;
      n.arrived = false;
      n.at = 0;
      n.lastMatchedAt = 0;
      n.off = 0;
      n.last = '';
      n.center = null;
      n.follow = true;
      n.tick = performance.now();
      n.inspected = false;
      map.zoom = 18;
      if (!n.preview) watch(n);
      else pause(false);
      updateTrip();
      return;
    } else if (n.leg === 1) {
      stopNavigation(true);
      return;
    }
    if (!tripPlan) n.leg = 1;
    n.announcedRoad = '';
    n.streetTime = 0;
    n.rerouted = 0;
    n.arrived = false;
    n.at = 0;
    n.off = 0;
    n.last = '';
    n.center = null;
    n.follow = true;
    n.tick = performance.now();
    map.zoom = 18;
    if (!n.preview) watch(n);
    else pause(false);
    updateTrip();
  } else if (n.preview) {
    const l = legs[n.leg];
    n.at = Math.min(l.total, cue(l, n.at).step.at + 2);
    n.tick = performance.now();
    updateTrip();
  } else if (!tripPlan && n.leg === 1) home();
  else {
    n.follow = true;
    map.aim(n.point, 18.2);
  }
});
if (productionMode) $('preview').hidden = true;
click('preview', () => beginNavigation(true));
function startTripNavigation() {
  modal(
    'Start your trip',
    '<p>Hear the road-distance summary before navigation. Live mode requests GPS and optional motion permissions, then recalculates from your current position.</p><div id="gpsMsg" role="status"></div><button id="replayBriefing" class="secondary full">Speak journey summary</button><button id="live" class="primary full">Use GPS and start</button><button id="try" class="secondary full">Preview route without GPS</button>',
  );
  click('replayBriefing', () => speakJourneyPlan());
  click('try', () => {
    dismiss();
    beginNavigation(true);
  });
  click('live', async () => {
    const id = ++searchID,
      current = () => id === searchID && $('modal').open && $('live');
    $('live').disabled = true;
    text('gpsMsg', 'Requesting motion permission where available…');
    try {
      const sensorStatus = await enableMotionSensors();
      if (!current()) return;
      text('gpsMsg', `${sensorStatus}. Getting a fresh GPS location…`);
      const fix = await gps();
      if (!current()) return;
      text('gpsMsg', 'Recalculating the road-distance matrix…');
      const input = structuredClone(tripPlan.report.input);
      input.stops[0] = {
        ...input.stops[0],
        name: 'Current GPS location',
        lat: fix.point[1],
        lon: fix.point[0],
        type: 'start',
      };
      const report = await optimizeViaBackend(input, AbortSignal.timeout(20000)),
        route = report.better ? report.optimized : report.baseline,
        routePins = route.order.map((index, i) => ({
          ...(index === 0 ? { ...fix, type: 'start' } : tripPlan.places[index]),
          isReturn: tripPlan.returnTrip && i === route.order.length - 1 && index === 0,
        }));
      text('gpsMsg', 'Loading turn-by-turn directions…');
      const directions = await fetchRoute(
        routePins.map((pin) => pin.point),
        vehicle,
        AbortSignal.timeout(20000),
      );
      if (!current()) return;
      tripPlan.report = report;
      tripPlan.selected = report.better ? 'optimized' : 'baseline';
      tripPlan.places[0] = {
        ...tripPlan.places[0],
        ...fix,
        type: 'start',
        confirmed: true,
      };
      tripPlan.originalOrder = report.baseline.order;
      tripPlan.optimizedOrder = report.optimized.order;
      tripPlan.completed = new Set();
      tripPlan.destinations = routePins.slice(1).filter((pin) => !pin.isReturn);
      pins = routePins;
      legs = directions;
      map.legs = legs;
      map.pins = pins;
      sample = false;
      updateStops();
      totals();
      showTripResults();
      dismiss();
      beginNavigation(false);
    } catch (error) {
      if (current()) {
        text('gpsMsg', error.message);
        $('live').disabled = false;
      }
    }
  });
}
click('start', () => {
  if (tripPlan) {
    startTripNavigation();
    return;
  }
  if (legs.length !== pins.length - 1) {
    plan();
    return;
  }
  modal(
    'Start navigation',
    '<p>Use your GPS location as the starting point. EcoRoute sends the start, restaurant and drop-off coordinates to Valhalla for routing and recalculates if you leave the route.</p><p>Keep the page open and screen awake. Check road signs and stop safely before using controls.</p><div id="gpsMsg" role="status"></div><button id="live" class="primary full">Use GPS and start</button><button id="try" class="secondary full">Preview without GPS</button>',
  );
  click('try', () => {
    dismiss();
    beginNavigation(true);
  });
  click('live', async () => {
    const id = ++searchID;
    const current = () => id === searchID && $('modal').open && $('live');
    $('live').disabled = true;
    text('gpsMsg', 'Requesting motion permission where available…');
    try {
      const sensorStatus = await enableMotionSensors();
      if (!current()) return;
      text('gpsMsg', `${sensorStatus}. Getting your position…`);
      const fix = await gps();
      if (!current()) return;
      if (
        meters(fix.point, pins[0].point) > 3000 &&
        pins.slice(1).every((p, i) => meters(p.point, example[i + 1].point) < 1)
      )
        throw Error(
          'You are outside the example area. Choose New delivery in the menu and set your own stops.',
        );

      text('gpsMsg', 'Updating the route…');
      const atStore =
        meters(fix.point, pins[1].point) < 15 || meters(fix.point, legs[0].path.at(-1)) < 12;
      const data = await fetchRoute(
        atStore ? [pins[1].point, pins[2].point] : [fix.point, pins[1].point, pins[2].point],
        vehicle,
        AbortSignal.timeout(18000),
      );
      if (!current()) return;
      if (atStore) {
        legs = [legs[0], data[0]];
      } else {
        pins[0] = fix;
        legs = data;
      }
      sample = false;
      updateStops();
      totals();
      dismiss();
      beginNavigation(false, atStore);
    } catch (e) {
      if (current()) {
        text('gpsMsg', e.message);
        $('live').disabled = false;
      }
    }
  });
});
window.addEventListener('pagehide', () => {
  if (nav) stopNavigation();
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) map.resize();
});
void initializeNavigationAuth();
if (productionMode) {
  sample = false;
  setScreen('plan');
  updateStops();
  totals();
} else plan(true);
void requestInitialLocation();
