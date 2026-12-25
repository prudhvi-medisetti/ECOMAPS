import { browserAPI } from './browser-planner.js';
const localPlanner = !document.querySelector('meta[name="ecoroute-api"]');
const productionWorkspace =
  document.querySelector('meta[name="ecoroute-mode"]')?.content === 'firebase';
const $ = (id) => document.getElementById(id),
  fmt = (v, n = 1) =>
    Number(v).toLocaleString('en-IN', { minimumFractionDigits: n, maximumFractionDigits: n }),
  escape = (s) =>
    String(s).replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
const sample = [
  { name: 'Mumbai Central depot', lat: 18.969, lon: 72.819 },
  { name: 'Bandra West', lat: 19.0596, lon: 72.8295 },
  { name: 'Colaba', lat: 18.9067, lon: 72.8147 },
  { name: 'Andheri East', lat: 19.1197, lon: 72.8639 },
  { name: 'Dadar', lat: 19.0178, lon: 72.8478 },
  { name: 'Worli', lat: 19.006, lon: 72.817 },
  { name: 'Kurla', lat: 19.0726, lon: 72.8845 },
];
let stops = productionWorkspace
    ? [{ name: 'Starting location', lat: null, lon: null, type: 'start' }]
    : structuredClone(sample),
  result = null,
  history = [],
  config = null,
  auth = null,
  authSDK = null,
  user = null,
  map = null,
  layers = null,
  completedTrips = [],
  session = productionWorkspace ? null : localStorage.getItem('ecoroute-demo');
if (!productionWorkspace && !session) {
  session = crypto.randomUUID();
  localStorage.setItem('ecoroute-demo', session);
}
function notify(message = '', error = false) {
  $('notice').hidden = !message;
  $('notice').textContent = message;
  $('notice').classList.toggle('error', error);
}
async function api(path, options = {}) {
  if (localPlanner) return browserAPI(path, options);
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (config?.mode === 'demo') headers['X-Demo-Session'] = session;
  else if (user) headers.Authorization = 'Bearer ' + (await user.getIdToken());
  const r = await fetch('/api/' + path, { ...options, headers });
  const b = await r.json();
  if (!r.ok) throw Error(b.error || 'Request failed');
  return b;
}
function go(page) {
  if (page !== 'algorithm') stopPlayback();
  document.querySelectorAll('.page').forEach((s) => (s.hidden = s.id !== page));
  document
    .querySelectorAll('[data-page]')
    .forEach((b) => b.classList.toggle('active', b.dataset.page === page));
  $('crumb').textContent = {
    overview: 'Overview',
    planner: 'Route planner',
    history: 'Route history',
    impact: 'Carbon analytics',
    algorithm: 'Greedy algorithm',
    method: 'Methodology',
  }[page];
  if (page === 'planner')
    setTimeout(() => {
      initMap();
      drawMap();
    }, 30);
  if (page === 'algorithm') renderAlgorithm();
  window.scrollTo({ top: 0, behavior: 'instant' });
}
document
  .querySelectorAll('[data-page],[data-go]')
  .forEach((b) =>
    b.addEventListener('click', () => {
      go(b.dataset.page || b.dataset.go);
      closeMobileNavigation();
    }),
  );
const mobileMenuButton = $('mobileMenuButton'),
  sidebarBackdrop = $('sidebarBackdrop');
function closeMobileNavigation() {
  document.body.classList.remove('mobile-nav-open');
  mobileMenuButton?.setAttribute('aria-expanded', 'false');
  mobileMenuButton?.setAttribute('aria-label', 'Open navigation');
  if (sidebarBackdrop) sidebarBackdrop.hidden = true;
}
mobileMenuButton?.addEventListener('click', () => {
  const open = !document.body.classList.contains('mobile-nav-open');
  document.body.classList.toggle('mobile-nav-open', open);
  mobileMenuButton.setAttribute('aria-expanded', String(open));
  mobileMenuButton.setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation');
  sidebarBackdrop.hidden = !open;
});
sidebarBackdrop?.addEventListener('click', closeMobileNavigation);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeMobileNavigation();
});
function stat(label, value, detail) {
  return `<div class="stat"><span class="tag">${escape(label)}</span><span class="value">${escape(value)}</span><small>${escape(detail)}</small></div>`;
}
function aggregate() {
  return history.reduce(
    (a, r) => ({ km: a.km + r.savings.km, co2: a.co2 + r.savings.co2, cost: a.cost + r.savings.cost }),
    { km: 0, co2: 0, cost: 0 },
  );
}
function renderHistory() {
  const a = aggregate();
  const stats =
    stat('Saved routes', String(history.length), 'Recorded comparisons') +
    stat('Distance saved', fmt(a.km) + ' km', 'Projected net difference') +
    stat('CO₂ avoided', fmt(a.co2) + ' kg', 'Estimated net difference') +
    stat('Cost savings', '₹' + fmt(a.cost, 0), 'Estimated operating energy');
  $('summary').innerHTML = stats;
  $('impactStats').innerHTML = stats;
  function table(rows, actions) {
    return rows.length
      ? `<div class="table-wrap"><table><thead><tr><th>Journey</th><th>Distance</th><th>CO₂ saved</th>${actions ? '<th>Actions</th>' : ''}</tr></thead><tbody>${rows.map((r) => `<tr><td><b>${escape(r.input.stops[0].name)}</b><br><small>${escape(new Date(r.createdAt).toLocaleDateString())} · ${escape(r.input.mode)} · ${r.input.stops.length - 1} stops</small></td><td>${fmt(r.optimized.km)} km</td><td>${fmt(r.savings.co2, 2)} kg</td>${actions ? `<td><button class="link" data-view="${escape(r.id)}">View</button> <button class="link bad" data-delete="${escape(r.id)}">Delete</button></td>` : ''}</tr>`).join('')}</tbody></table></div>`
      : '<div class="empty">No saved routes yet. Optimize a journey and save your report.</div>';
  }
  $('recent').innerHTML = table(history.slice(0, 5), false);
  $('historyList').innerHTML = table(history, true);
  const max = Math.max(1, ...history.map((r) => Math.max(r.baseline.co2, r.optimized.co2)));
  $('impactChart').innerHTML = history.length
    ? history
        .slice(0, 15)
        .map(
          (r) =>
            `<div class="bar-row"><b>${escape(r.input.stops[0].name)}</b> <small>${escape(r.input.mode)}</small><div class="bar baseline" style="width:${(r.baseline.co2 / max) * 100}%"></div><span>${fmt(r.baseline.co2, 2)} kg baseline</span><div class="bar optimized" style="width:${(r.optimized.co2 / max) * 100}%"></div><span>${fmt(r.optimized.co2, 2)} kg optimized</span></div>`,
        )
        .join('')
    : '<div class="empty">Save a route to see carbon comparisons.</div>';
  const completed = completedTrips.filter((trip) => Number.isFinite(trip.distanceKm));
  const totalDistance = completed.reduce((sum, trip) => sum + Number(trip.distanceKm || 0), 0);
  const totalEnergy = completed.reduce((sum, trip) => sum + Number(trip.energyUnits || 0), 0);
  const totalCost = completed.reduce((sum, trip) => sum + Number(trip.estimatedCost || 0), 0);
  const totalCo2 = completed.reduce((sum, trip) => sum + Number(trip.estimatedKgCO2 || trip.tailpipeKgCO2 || 0), 0);
  const avoided = completed.reduce((sum, trip) => sum + Number(trip.plannedComparison?.co2AvoidedKg || 0), 0);
  const energyUnit = completed.find((trip) => trip.energyUnit)?.energyUnit || 'L';
  $('completedTripStats').innerHTML =
    stat('Completed trips', String(completed.length), 'Recorded journeys only') +
    stat('Distance travelled', fmt(totalDistance) + ' km', 'Estimated from route GPS') +
    stat('Energy consumed', fmt(totalEnergy) + ' ' + escape(energyUnit), 'Not vehicle telemetry') +
    stat('Operating cost', '₹' + fmt(totalCost, 0), 'Estimated') +
    stat('CO₂ emissions', fmt(totalCo2, 2) + ' kg', 'Estimated') +
    stat('CO₂ avoided', fmt(avoided, 2) + ' kg', 'Only from recorded comparisons');
  $('completedTripHistory').innerHTML = completed.length
    ? `<div class="table-wrap"><table><thead><tr><th>Completed</th><th>Vehicle</th><th>Distance</th><th>Energy</th><th>Est. CO₂</th></tr></thead><tbody>${completed
        .slice(0, 100)
        .map((trip) =>
          `<tr><td>${escape(trip.completedAt ? new Date(trip.completedAt).toLocaleString() : 'Just now')}</td><td>${escape(trip.vehicleName || trip.vehicleCategory || 'Vehicle')}</td><td>${fmt(trip.distanceKm)} km</td><td>${fmt(trip.energyUnits)} ${escape(trip.energyUnit || '')}</td><td>${fmt(trip.estimatedKgCO2 || trip.tailpipeKgCO2 || 0, 2)} kg</td></tr>`,
        )
        .join('')}</tbody></table></div>`
    : '<div class="empty">No completed trips are recorded yet.</div>';
  $('completedCsv').hidden = !completed.length;
}
async function refresh() {
  try {
    const [savedRoutes, completedResult] = await Promise.all([
      api('routes'),
      user ? api('completed-trips') : Promise.resolve({ trips: [] }),
    ]);
    history = savedRoutes;
    completedTrips = completedResult.trips || [];
    renderHistory();
  } catch (e) {
    history = [];
    renderHistory();
    notify(e.message, true);
  }
}
async function loadWorkspace() {
  if (!user || config?.mode !== 'firebase') {
    $('businessButton').hidden = true;
    $('adminButton').hidden = true;
    return;
  }
  try {
    const summary = await api('me'),
      businesses = summary.businesses || [],
      businessStatus = businesses
        .map((membership) => `${membership.business?.name || 'Business'}: ${membership.status}`)
        .join('; ');
    $('businessButton').hidden = false;
    $('adminButton').hidden = summary.user.role !== 'superAdmin';
    $('businessButton').textContent = businesses.length ? 'Add business' : 'Register business';
    const roleLabels = {
      superAdmin: 'Super Admin',
      businessOwner: 'Business Owner',
      deliveryPartner: 'Delivery Partner',
      customer: 'Customer',
    };
    const role = roleLabels[summary.user.role] || 'Customer';
    notify(
      `Signed in as ${summary.user.displayName || summary.user.email || 'user'} · ${role}` +
        (businessStatus ? ` · ${businessStatus}` : ''),
    );
  } catch (error) {
    $('businessButton').hidden = false;
    $('adminButton').hidden = true;
    notify(error.message, true);
  }
}
$('businessButton').onclick = () => {
  if (!user) return notify('Sign in before registering a business.', true);
  $('businessName').value = '';
  $('businessFormStatus').textContent = '';
  $('businessDialog').showModal();
  $('businessName').focus();
};
$('cancelBusiness').onclick = () => $('businessDialog').close();
$('adminButton').onclick = async () => {
  $('adminDialog').showModal();
  await loadAdminQueue();
};
$('closeAdmin').onclick = () => $('adminDialog').close();
async function loadAdminQueue() {
  const list = $('adminBusinessList');
  list.innerHTML = '<div class="empty">Loading pending registrations…</div>';
  try {
    const businesses = await api('admin/businesses?status=pending');
    list.innerHTML = businesses.length
      ? businesses
          .map(
            (business) =>
              `<div class="business-review-row"><div><b>${escape(business.name)}</b><small>ID ${escape(business.businessId)} · Owner ${escape(business.ownerUid)}</small></div><div><button class="primary" data-approve-business="${escape(business.businessId)}">Approve</button> <button class="outline" data-reject-business="${escape(business.businessId)}">Reject</button></div></div>`,
          )
          .join('')
      : '<div class="empty">No pending business registrations.</div>';
  } catch (error) {
    list.innerHTML = `<div class="notice error">${escape(error.message)}</div>`;
  }
}
$('adminBusinessList').addEventListener('click', async (event) => {
  const approveButton = event.target.closest('[data-approve-business]');
  const rejectButton = event.target.closest('[data-reject-business]');
  const businessId = approveButton?.dataset.approveBusiness || rejectButton?.dataset.rejectBusiness;
  if (!businessId) return;
  const button = approveButton || rejectButton;
  button.disabled = true;
  try {
    if (approveButton) {
      await api(`admin/businesses/${businessId}/approve`, { method: 'POST' });
      notify('Business approved.');
    } else {
      const reason = window.prompt('Enter a rejection reason');
      if (!reason?.trim()) {
        button.disabled = false;
        return;
      }
      await api(`admin/businesses/${businessId}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      });
      notify('Business registration rejected.');
    }
    await loadAdminQueue();
  } catch (error) {
    button.disabled = false;
    notify(error.message, true);
  }
});
$('businessForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('submitBusiness');
  button.disabled = true;
  $('businessFormStatus').textContent = 'Submitting registration…';
  try {
    const business = await api('businesses', {
      method: 'POST',
      body: JSON.stringify({ name: $('businessName').value }),
    });
    $('businessFormStatus').textContent = `${business.name} submitted. It is pending Super Admin approval.`;
    await loadWorkspace();
  } catch (error) {
    $('businessFormStatus').textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
$('historyList').addEventListener('click', async (e) => {
  const id = e.target.dataset.view || e.target.dataset.delete;
  if (!id) return;
  if (e.target.dataset.view) {
    const r = history.find((x) => x.id === id);
    if (!r) return;
    loadInput(r.input);
    result = r;
    go('planner');
    renderResult();
    return;
  }
  if (!confirm('Delete this saved route?')) return;
  try {
    await api('routes/' + id, { method: 'DELETE' });
    await refresh();
    notify('Route deleted.');
  } catch (e) {
    notify(e.message, true);
  }
});
function invalidate() {
  if (result) {
    result = null;
    $('result').hidden = true;
    $('mapSource').textContent = 'Add or edit destinations';
  }
  drawMap();
}
function renderStops() {
  $('stopCount').textContent = `(${stops.length - 1} destinations)`;
  $('stops').innerHTML = stops
    .map((s, i) => {
      const type = s.type || (i === 0 ? 'start' : 'destination');
      return `<div class="stop"><span class="num">${i === 0 ? 'D' : i}</span><div class="stop-fields">
        <input aria-label="Stop ${i} name" data-i="${i}" data-key="name" value="${escape(s.name)}" maxlength="100">
        <div class="coords"><input aria-label="Stop ${i} latitude" type="number" step="any" data-i="${i}" data-key="lat" value="${s.lat ?? ''}" placeholder="Latitude"><input aria-label="Stop ${i} longitude" type="number" step="any" data-i="${i}" data-key="lon" value="${s.lon ?? ''}" placeholder="Longitude"></div>
        <div class="stop-meta">
          <select aria-label="Stop ${i} role" data-i="${i}" data-key="type">
            ${i === 0 ? `<option value="start" selected>Start / warehouse</option>` : ['destination', 'pickup', 'delivery'].map((value) => `<option value="${value}" ${type === value ? 'selected' : ''}>${value === 'destination' ? 'Destination' : value === 'pickup' ? 'Restaurant pickup' : 'Customer delivery'}</option>`).join('')}
          </select>
          <input aria-label="Stop ${i} order ID" data-i="${i}" data-key="orderId" value="${escape(s.orderId || '')}" maxlength="64" placeholder="Order ID">
          <input aria-label="Stop ${i} tracking ID" data-i="${i}" data-key="trackingId" value="${escape(s.trackingId || '')}" maxlength="100" placeholder="Tracking ID">
          <input aria-label="Stop ${i} priority" data-i="${i}" data-key="priority" type="number" min="1" max="5" step="1" value="${s.priority ?? 3}" title="Priority 1 low to 5 high">
          <input aria-label="Stop ${i} order age minutes" data-i="${i}" data-key="ageMinutes" type="number" min="0" max="1440" step="1" value="${s.ageMinutes ?? ''}" placeholder="Order age min">
          <input aria-label="Stop ${i} deadline minutes" data-i="${i}" data-key="deadlineMinutes" type="number" min="0" max="1440" step="1" value="${s.deadlineMinutes ?? ''}" placeholder="Deadline min">
          <input aria-label="Stop ${i} ready minutes" data-i="${i}" data-key="readyMinutes" type="number" min="0" max="1440" step="1" value="${s.readyMinutes ?? ''}" placeholder="Ready min">
          <input aria-label="Stop ${i} wait minutes" data-i="${i}" data-key="waitMinutes" type="number" min="0" max="240" step="1" value="${s.waitMinutes ?? ''}" placeholder="Prep / wait min">
          <input aria-label="Stop ${i} service minutes" data-i="${i}" data-key="serviceMinutes" type="number" min="0" max="240" step="1" value="${s.serviceMinutes ?? ''}" placeholder="Visit min">
        </div>
      </div>${i > 0 ? `<button class="remove" data-remove="${i}" aria-label="Remove stop">×</button>` : '<span></span>'}</div>`;
    })
    .join('');
  drawMap();
}
$('stops').addEventListener('input', (e) => {
  const { i, key } = e.target.dataset;
  if (key) {
    if (['name', 'type', 'orderId', 'trackingId'].includes(key))
      stops[Number(i)][key] = e.target.value;
    else stops[Number(i)][key] = e.target.value === '' ? null : Number(e.target.value);
    invalidate();
  }
});
$('stops').addEventListener('click', (e) => {
  if (e.target.dataset.remove) {
    stops.splice(Number(e.target.dataset.remove), 1);
    invalidate();
    renderStops();
  }
});
function addStop(lat = null, lon = null) {
  if (stops.length >= 100) return notify('This planner supports at most 99 destinations per route.', true);
  stops.push({
    name: 'Destination ' + stops.length,
    lat,
    lon,
    type: 'destination',
    priority: 3,
    ageMinutes: 0,
    waitMinutes: 0,
    serviceMinutes: 0,
  });
  invalidate();
  renderStops();
}
$('add').onclick = () => addStop();
$('sample').onclick = () => {
  if ($('scenario').value === 'food-delivery') {
    const [start, restaurant, ...customers] = structuredClone(sample);
    stops = [
      { ...start, type: 'start' },
      ...customers.slice(0, 3).map((customer, i) => ({
        ...restaurant,
        name: `Demo order ${i + 1} pickup`,
        type: 'pickup',
        orderId: `DEMO-${i + 1}`,
        priority: [5, 3, 4][i],
        waitMinutes: 2,
      })),
      ...customers.slice(0, 3).map((customer, i) => ({
        ...customer,
        name: `Demo customer ${String.fromCharCode(65 + i)}`,
        type: 'delivery',
        orderId: `DEMO-${i + 1}`,
        priority: [5, 3, 4][i],
        deadlineMinutes: [75, 110, 90][i],
      })),
    ];
  } else if ($('scenario').value === 'courier') {
    stops = [
      { ...sample[0], type: 'start', name: 'Demo warehouse' },
      ...sample.slice(1).map((stop, i) => ({
        ...stop,
        type: 'destination',
        name: `Demo parcel ${i + 1}`,
        trackingId: `DEMO-PKG-${String(i + 1).padStart(3, '0')}`,
        priority: i === 0 ? 5 : 3,
      })),
    ];
  } else stops = structuredClone(sample);
  invalidate();
  renderStops();
  notify('Synthetic Mumbai sample loaded. These are not real orders or addresses.');
};
const vehicles = { diesel: [12, 2.68, 90], petrol: [15, 2.31, 105], electric: [6, 0.7, 8] };
function vehicleLabels() {
  const ev = $('vehicle').value === 'electric';
  for (const [id, t] of [
    ['effLabel', ev ? 'Efficiency (km/kWh)' : 'Efficiency (km/L)'],
    ['factorLabel', ev ? 'Grid CO₂ factor (kg/kWh)' : 'Tailpipe CO₂ factor (kg/L)'],
    ['costLabel', ev ? 'Electricity price (₹/kWh)' : 'Fuel price (₹/L)'],
  ])
    $(id).firstChild.nodeValue = t;
}
$('vehicle').onchange = () => {
  const v = vehicles[$('vehicle').value];
  $('eff').value = v[0];
  $('factor').value = v[1];
  $('cost').value = v[2];
  vehicleLabels();
  invalidate();
};
for (const id of ['scenario', 'routeMode', 'objective', 'eff', 'factor', 'cost', 'round'])
  $(id).addEventListener('input', invalidate);
function updateWeightSettings() {
  $('weightSettings').hidden = $('objective').value !== 'balanced';
}
$('objective').addEventListener('input', updateWeightSettings);
$('weightSettings').addEventListener('input', invalidate);
function routeWeights() {
  return Object.fromEntries(
    [...document.querySelectorAll('[data-weight]')].map((input) => [
      input.dataset.weight,
      input.valueAsNumber,
    ]),
  );
}
updateWeightSettings();
$('useGps').onclick = () => {
  if (!navigator.geolocation || !window.isSecureContext)
    return notify('Location needs a secure connection and browser location permission.', true);
  $('useGps').disabled = true;
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      $('useGps').disabled = false;
      if (!Number.isFinite(coords.accuracy) || coords.accuracy > 200)
        return notify('GPS accuracy is too low. Try again outdoors or set the start pin manually.', true);
      stops[0] = {
        ...stops[0],
        name: 'Current location',
        lat: coords.latitude,
        lon: coords.longitude,
        type: 'start',
      };
      invalidate();
      renderStops();
      notify('Start location updated from GPS.');
    },
    (error) => {
      $('useGps').disabled = false;
      notify(
        error.code === 1
          ? 'Location permission denied. Allow location access or set the start pin manually.'
          : 'Could not get GPS. Check your signal or set the start pin manually.',
        true,
      );
    },
    { enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 },
  );
};
function currentInput() {
  return {
    stops: structuredClone(stops),
    scenario: $('scenario').value,
    mode: $('routeMode').value,
    objective: $('objective').value,
    weights: routeWeights(),
    roundTrip: $('round').checked,
    vehicle: {
      type: $('vehicle').value,
      efficiency: $('eff').valueAsNumber,
      factor: $('factor').valueAsNumber,
      unitCost: $('cost').valueAsNumber,
    },
  };
}
function loadInput(b) {
  stops = structuredClone(b.stops);
  $('scenario').value = b.scenario;
  $('routeMode').value = b.mode;
  $('objective').value = b.objective;
  $('round').checked = b.roundTrip;
  $('vehicle').value = b.vehicle.type;
  $('eff').value = b.vehicle.efficiency;
  $('factor').value = b.vehicle.factor;
  $('cost').value = b.vehicle.unitCost;
  for (const input of document.querySelectorAll('[data-weight]'))
    input.value = b.weights?.[input.dataset.weight] ?? input.value;
  vehicleLabels();
  updateWeightSettings();
  renderStops();
}
function initMap() {
  if (map || !window.L) return;
  $('fallbackMap').hidden = true;
  map = L.map('map', { scrollWheelZoom: false }).setView(
    productionWorkspace ? [0, 0] : [19.04, 72.85],
    productionWorkspace ? 2 : 11,
  );
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
  }).addTo(map);
  if (window.ResizeObserver) {
    const mapResizeObserver = new ResizeObserver(() => map?.invalidateSize({ pan: false }));
    mapResizeObserver.observe($('map'));
  } else {
    window.addEventListener('resize', () => map?.invalidateSize({ pan: false }));
    window.addEventListener('orientationchange', () => map?.invalidateSize({ pan: false }));
  }
  layers = L.layerGroup().addTo(map);
  map.on('click', (e) => addStop(+e.latlng.lat.toFixed(6), +e.latlng.lng.toFixed(6)));
}
const valid = (s) =>
  Number.isFinite(s.lat) && Number.isFinite(s.lon) && Math.abs(s.lat) <= 90 && Math.abs(s.lon) <= 180;
function drawMap() {
  const validStops = stops.map((s, i) => ({ ...s, i })).filter(valid);
  if (map) {
    layers.clearLayers();
    if (result) {
      for (const [r, c, d] of [
        [result.baseline, '#b99774', '7 8'],
        [result.optimized, '#167e4b', null],
      ])
        L.polyline(
          r.geometry.map((p) => [p[1], p[0]]),
          { color: c, weight: 4, dashArray: d },
        ).addTo(layers);
    }
    for (const s of validStops)
      L.marker([s.lat, s.lon], {
        icon: L.divIcon({
          className: 'marker',
          html: s.i === 0 ? 'D' : String(s.i),
          iconSize: [27, 27],
        }),
      })
        .bindTooltip(escape(s.name))
        .addTo(layers);
    if (validStops.length) {
      map.invalidateSize();
      map.fitBounds(
        validStops.map((s) => [s.lat, s.lon]),
        { padding: [30, 30], maxZoom: 14 },
      );
    }
    return;
  }
  if (!validStops.length) {
    $('fallbackMap').innerHTML = '<div class="empty">Add valid coordinates.</div>';
    return;
  }
  const points = [
    ...validStops.map((s) => [s.lon, s.lat]),
    ...(result?.baseline.geometry || []),
    ...(result?.optimized.geometry || []),
  ];
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]);
  const x0 = Math.min(...xs),
    y0 = Math.min(...ys),
    dx = Math.max(0.001, Math.max(...xs) - x0),
    dy = Math.max(0.001, Math.max(...ys) - y0);
  const xy = (p) => [30 + ((p[0] - x0) / dx) * 540, 320 - ((p[1] - y0) / dy) * 280];
  const line = (arr, color, dash) =>
    `<polyline points="${arr.map((p) => xy(p).join(',')).join(' ')}" stroke="${color}" stroke-width="3" fill="none" stroke-dasharray="${dash}"/>`;
  $('fallbackMap').innerHTML =
    `<svg viewBox="0 0 600 350" role="img" aria-label="Offline schematic map"><defs><pattern id="g" width="30" height="30" patternUnits="userSpaceOnUse"><path d="M30 0H0V30" fill="none" stroke="#d6e5d7"/></pattern></defs><rect width="600" height="350" fill="url(#g)"/>${result ? line(result.baseline.geometry, '#b99774', '6 5') + line(result.optimized.geometry, '#167e4b', '0') : ''}${validStops
      .map((s) => {
        const [x, y] = xy([s.lon, s.lat]);
        return `<circle cx="${x}" cy="${y}" r="12" fill="#167e4b" stroke="white" stroke-width="2"><title>${escape(s.name)}</title></circle><text x="${x}" y="${y + 4}" text-anchor="middle" fill="white" font-size="11">${s.i === 0 ? 'D' : s.i}</text>`;
      })
      .join('')}</svg>`;
}
function renderResult() {
  if (!result) return;
  const r = result,
    v = r.input.vehicle.type === 'electric' ? 'kWh' : 'L';
  $('result').hidden = false;
  $('mapSource').textContent = r.source;
  $('resultStats').innerHTML =
    stat('Distance saved', fmt(r.savings.km) + ' km', fmt(r.savings.percent) + '% of baseline') +
    stat('Estimated time saved', fmt(r.savings.minutes) + ' min', 'Road travel plus configured wait/service') +
    stat('CO₂ saved', fmt(r.savings.co2, 2) + ' kg', 'Modelled estimate') +
    stat('Energy saved', fmt(r.savings.energy, 2) + ' ' + v, 'Based on efficiency') +
    stat('Cost saved', '₹' + fmt(r.savings.cost, 0), 'Energy only');
  $('comparison').innerHTML =
    `${r.better ? '' : '<p class="bad">Greedy did not improve the selected objective. Keep the original order if it is preferable.</p>'}<div class="table-wrap"><table><thead><tr><th>Metric</th><th>Original</th><th>Greedy</th></tr></thead><tbody>${[
      ['Distance (km)', 'km'],
      ['Estimated duration incl. wait/service (min)', 'minutes'],
      ['Road travel time (min)', 'travelMinutes'],
      ['Configured wait + service time (min)', 'dwellMinutes'],
      ['Energy (' + v + ')', 'energy'],
      ['CO₂ (kg)', 'co2'],
      ['Energy cost (₹)', 'cost'],
    ]
      .map(([l, k]) => {
        const value = (route) =>
          k === 'travelMinutes'
            ? (route.travelMinutes ?? route.minutes)
            : k === 'dwellMinutes'
              ? (route.dwellMinutes ?? 0)
              : route[k];
        return `<tr><td>${l}</td><td>${fmt(value(r.baseline), 2)}</td><td>${fmt(value(r.optimized), 2)}</td></tr>`;
      })
      .join('')}${r.balancedComparison ? `<tr><td>Balanced normalized weighted score</td><td>${fmt(r.balancedComparison.baselineScore, 3)}</td><td>${fmt(r.balancedComparison.optimizedScore, 3)}</td></tr>` : ''}</tbody></table></div>`;
  const stopName = (i) => {
    const stop = r.input.stops[i],
      role = { pickup: 'Pickup', delivery: 'Delivery', start: 'Start', destination: 'Stop' }[
        stop.type || (i === 0 ? 'start' : 'destination')
      ];
    return `${role}: ${stop.name}${stop.orderId ? ' · ' + stop.orderId : ''}`;
  };
  $('sequence').innerHTML = r.optimized.order
    .map((i, j) => `<span>${j + 1}. ${escape(stopName(i))}</span>`)
    .join('');
  $('deadlineWarnings').innerHTML = r.impossibleDeadlines?.length
    ? `<div class="notice error"><b>Missed or infeasible deadlines</b>${r.impossibleDeadlines.map((d) => `<p>${escape(d.name)}${d.orderId ? ' · ' + escape(d.orderId) : ''}: arrives ${fmt(d.lateByMinutes, 1)} min late.</p>`).join('')}</div>`
    : '';
  if (r.distanceMatrix && r.durationMatrix) {
    let cumulativeKm = 0,
      elapsedMinutes = 0;
    $('timeline').innerHTML =
      '<h3>Estimated journey timeline</h3>' +
      r.optimized.order
        .slice(1)
        .map((to, i) => {
          const from = r.optimized.order[i],
            km = r.distanceMatrix[from][to] ?? 0,
            travel = r.durationMatrix[from][to] ?? 0,
            arrival = r.optimized.arrivals?.find((a) => a.index === to),
            dwell = arrival ? arrival.waitMinutes + (r.input.stops[to].serviceMinutes || 0) : 0;
          cumulativeKm += km;
          elapsedMinutes += travel + dwell;
          return `<div class="timeline-row"><b>${escape(r.input.stops[from].name)} → ${escape(r.input.stops[to].name)}</b><span>${fmt(km, 2)} km · ${fmt(travel, 1)} min drive · ${fmt(elapsedMinutes, 1)} min elapsed · ${fmt(cumulativeKm, 2)} km cumulative</span></div>`;
        })
        .join('') +
      '<p class="small muted">Estimated road/straight-line totals only. Actual GPS distance is not recorded by the planner.</p>';
  } else $('timeline').innerHTML = '<p class="small muted">Timeline legs are unavailable for this older saved route.</p>';
  $('decisions').innerHTML = r.steps
    .map(
      (s, i) => {
        const rejected = s.ineligible?.length
          ? `<small>Not selected: ${s.ineligible.map((item) => `${escape(r.input.stops[item.index].name)} — ${escape(item.reason)}`).join('; ')}</small>`
          : '';
          const breakdown = r.input.objective === 'balanced' && s.components
            ? `<small>Normalized components: ${Object.entries(s.components).map(([key, value]) => `${escape(key)} ${fmt(value, 2)} × ${fmt(r.input.weights[key], 2)}`).join(' · ')}</small>`
            : '';
          return `<p><b>${i + 1}. ${escape(stopName(s.from))} → ${escape(stopName(s.to))}</b> · cost ${fmt(s.cost, 2)} ${r.input.objective === 'time' ? 'min' : r.input.objective === 'balanced' ? 'weighted' : 'km'}${s.deadlineFeasible === false ? ' · deadline missed' : ''}<br>${breakdown}<br>${rejected}</p>`;
      },
    )
    .join('');
  $('save').disabled = Boolean(r.id);
  $('save').textContent = r.id ? 'Saved' : 'Save route';
  drawMap();
  renderAlgorithm();
}
let algorithmStep = 0,
  stepTimer = null;
function stopPlayback() {
  if (stepTimer) clearInterval(stepTimer);
  stepTimer = null;
}
function renderAlgorithm() {
  if (!result) {
    $('algorithmFrame').className = 'empty';
    $('algorithmFrame').textContent = 'Optimize a route to inspect the greedy selection trace.';
    $('matrixView').innerHTML = '';
    $('originalSequence').innerHTML = '';
    $('algorithmSequence').innerHTML = '';
    return;
  }
  const r = result,
    steps = r.steps || [],
    last = Math.max(0, steps.length - 1);
  algorithmStep = Math.min(algorithmStep, last);
  $('algorithmFrame').className = 'algorithm-decision';
  if (steps.length) {
    const step = steps[algorithmStep],
      visited = [0, ...steps.slice(0, algorithmStep + 1).map((s) => s.to)],
      visitedSet = new Set(visited),
      unvisited = r.input.stops.map((_, i) => i).filter((i) => i !== 0 && !visitedSet.has(i)),
      list = (indices) => indices.map((i) => escape(r.input.stops[i].name)).join(', ') || 'None';
    $('algorithmFrame').innerHTML = `<h3>Iteration ${algorithmStep + 1} of ${steps.length}</h3>
      <div class="current-choice">Selected: ${escape(r.input.stops[step.to].name)}</div>
      <p>From ${escape(r.input.stops[step.from].name)} · ${fmt(step.cost, 2)} ${r.input.objective === 'time' ? 'minutes' : r.input.objective === 'balanced' ? 'weighted score' : 'km'}${step.deadlineFeasible === false ? ' · deadline is not feasible' : ''}</p>
      <p><b>Selection cost:</b> ${r.input.objective === 'balanced' && step.components ? Object.entries(step.components).map(([key, value]) => `${escape(key)} ${fmt(value, 2)} × ${fmt(r.input.weights[key], 2)}`).join(' · ') : `${r.input.objective === 'time' ? 'Shortest feasible drive and dwell time' : 'Shortest feasible distance'}; other stops are constrained by eligibility/deadline.`}</p>
      <p><b>Visited:</b> ${list([...new Set(visited)])}</p><p><b>Unvisited:</b> ${list(unvisited)}</p>
      <p><b>Ineligible now:</b> ${step.ineligible?.length ? step.ineligible.map((item) => `${escape(r.input.stops[item.index].name)} — ${escape(item.reason)}`).join('; ') : 'None'}</p>
      <small>Time complexity O(n²) after the matrix is available; road-matrix and route requests are provider calls, not included in that bound.</small>`;
    $('originalSequence').innerHTML = r.baseline.order
      .map((i, j) => `<span>${j + 1}. ${escape(r.input.stops[i].name)}</span>`)
      .join('');
    $('algorithmSequence').innerHTML = r.optimized.order
      .map((i, j) => `<span>${j + 1}. ${escape(r.input.stops[i].name)}</span>`)
      .join('');
  } else {
    $('algorithmFrame').textContent = 'This saved route has no decision trace. Optimize it again to generate one.';
  }
  $('matrixView').innerHTML = r.distanceMatrix
    ? `<table class="matrix-table"><thead><tr><th>From / to</th>${r.input.stops.map((s, i) => `<th title="${escape(s.name)}">${i}. ${escape(s.name)}</th>`).join('')}</tr></thead><tbody>${r.distanceMatrix.map((row, i) => `<tr><th title="${escape(r.input.stops[i].name)}">${i}. ${escape(r.input.stops[i].name)}</th>${row.map((value) => `<td>${value == null ? '—' : fmt(value, 2)}</td>`).join('')}</tr>`).join('')}</tbody></table>`
    : '<div class="empty">Distance matrix is unavailable for this older saved route.</div>';
}
function advanceStep() {
  if (!result?.steps?.length) return stopPlayback();
  if (algorithmStep >= result.steps.length - 1) {
    stopPlayback();
    return;
  }
  algorithmStep++;
  renderAlgorithm();
}
$('playSteps').onclick = () => {
  if (!result?.steps?.length) return notify('Optimize a route before playing the algorithm.', true);
  stopPlayback();
  if (algorithmStep >= result.steps.length - 1) algorithmStep = 0;
  renderAlgorithm();
  stepTimer = setInterval(advanceStep, 1200);
};
$('pauseSteps').onclick = stopPlayback;
$('nextStep').onclick = () => {
  stopPlayback();
  advanceStep();
};
$('resetSteps').onclick = () => {
  stopPlayback();
  algorithmStep = 0;
  renderAlgorithm();
};
let busy = false;
function setBusy(value) {
  busy = value;
  $('optimize').disabled = value;
  $('save').disabled = value || Boolean(result?.id);
  $('optimize').textContent = value ? 'Calculating…' : 'Optimize route ↗';
}
$('optimize').onclick = async () => {
  if (busy) return;
  setBusy(true);
  notify('');
  try {
    const input = currentInput(),
      r = await api('optimize', { method: 'POST', body: JSON.stringify(input) });
    if (JSON.stringify(input) !== JSON.stringify(currentInput()))
      return notify('Inputs changed during calculation. Optimize again.', true);
    result = r;
    renderResult();
    notify('Route comparison ready. ' + r.source);
  } catch (e) {
    notify(e.message, true);
  } finally {
    setBusy(false);
  }
};
$('save').onclick = async () => {
  if (!result || busy) return;
  const input = result.input,
    analysisId = result.analysisId;
  setBusy(true);
  try {
    const r = await api('routes', { method: 'POST', body: JSON.stringify({ analysisId }) });
    if (result?.analysisId === analysisId) {
      result = r;
      renderResult();
    }
    await refresh();
    notify(
      'Route saved. ' +
        (localPlanner
          ? 'Saved in this browser.'
          : config.mode === 'demo'
            ? 'Demo history resets when the server restarts.'
            : 'Stored in Firestore.'),
    );
  } catch (e) {
    notify(e.message, true);
  } finally {
    setBusy(false);
  }
};
$('csv').onclick = () => {
  if (!result) return;
  const r = result,
    csv = [
    ['Metric', 'Original', 'Greedy', 'Savings'],
    ...['km', 'travelMinutes', 'dwellMinutes', 'minutes', 'energy', 'co2', 'cost'].map((k) => [
      k,
      r.baseline[k],
      r.optimized[k],
      r.savings[k] ?? '',
    ]),
    ['Source', r.source],
    ...(r.balancedComparison
      ? [['Balanced weighted score', r.balancedComparison.baselineScore, r.balancedComparison.optimizedScore]]
      : []),
    ['Optimized sequence', r.optimized.order.map((i) => r.input.stops[i].name).join(' -> ')],
    [],
    ['Sequence', 'Stop type', 'Name', 'Order ID', 'Tracking ID', 'Priority', 'Order age (min)', 'Deadline (min)', 'Wait (min)', 'Service (min)'],
    ...r.optimized.order.map((i, sequence) => {
      const stop = r.input.stops[i];
      return [
        sequence + 1,
        stop.type || (i === 0 ? 'start' : 'destination'),
        stop.name,
        stop.orderId || '',
        stop.trackingId || '',
        stop.priority,
        stop.ageMinutes || 0,
        stop.deadlineMinutes ?? '',
        stop.waitMinutes,
        stop.serviceMinutes,
      ];
    }),
    [],
    ['Segment', 'From', 'To', 'Distance (km)', 'Travel (min)', 'Cumulative (km)'],
  ];
  let totalKm = 0;
  for (let i = 1; i < r.optimized.order.length; i++) {
    const from = r.optimized.order[i - 1],
      to = r.optimized.order[i],
      km = r.distanceMatrix?.[from]?.[to] ?? '',
      minutes = r.durationMatrix?.[from]?.[to] ?? '';
    if (typeof km === 'number') totalKm += km;
    csv.push([i, r.input.stops[from].name, r.input.stops[to].name, km, minutes, totalKm]);
  }
  const quote = (v) =>
    '"' +
    String(v)
      .replace(/^[=+@\-]/, "'$&")
      .replaceAll('"', '""') +
    '"';
  const blob = new Blob([csv.map((row) => row.map(quote).join(',')).join('\n')], { type: 'text/csv' }),
    a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'ecoroute-report.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
if ($('completedCsv')) {
  $('completedCsv').onclick = () => {
    if (!completedTrips.length) return;
    const columns = [
      'completedAt',
      'journeyId',
      'vehicleName',
      'vehicleCategory',
      'distanceKm',
      'durationMinutes',
      'energyUnits',
      'energyUnit',
      'estimatedCost',
      'estimatedKgCO2',
      'tailpipeKgCO2',
      'gridKgCO2',
      'emissionsScope',
      'estimateBasis',
    ];
    const quote = (value) => '"' + String(value ?? '').replaceAll('"', '""') + '"';
    const csv =
      columns.join(',') +
      '\n' +
      completedTrips
        .map((trip) => columns.map((column) => quote(trip[column])).join(','))
        .join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'ecoroute-completed-trips.csv';
    link.click();
    URL.revokeObjectURL(url);
  };
}
$('pdf').onclick = () => {
  if (!result) return;
  const title = document.title;
  document.title = 'EcoRoute journey report';
  window.print();
  document.title = title;
};
$('authButton').onclick = async () => {
  if (!auth) return;
  try {
    if (user) await authSDK.signOut(auth);
    else await authSDK.signInWithPopup(auth, new authSDK.GoogleAuthProvider());
  } catch (e) {
    notify(e.message, true);
  }
};
async function init() {
  renderStops();
  renderHistory();
  if (productionWorkspace) {
    $('sample').hidden = true;
    $('scenario').querySelector('[value="emergency-demo"]')?.remove();
    $('scenario').querySelector('[value="rideshare"]')?.remove();
  }
  try {
    config = await api('config');
    if (localPlanner) {
      $('modeLabel').textContent = 'Private browser history';
      $('connection').textContent = 'Browser planner';
      $('authButton').hidden = true;
      $('businessButton').hidden = true;
      $('adminButton').hidden = true;
      notify('Saved routes stay in this browser. Open Delivery navigation for GPS and spoken turns.');
      await refresh();
      return;
    }
    $('modeLabel').textContent = config.setupRequired
      ? 'Firebase setup required'
      : config.mode === 'demo'
        ? 'Local demo · temporary data'
        : 'Firebase workspace';
    $('connection').textContent = config.setupRequired ? '● Setup required' : '● API connected';
    if (config.setupRequired) {
      $('authButton').textContent = 'Sign-in unavailable';
      $('authButton').disabled = true;
      $('businessButton').hidden = true;
      $('adminButton').hidden = true;
      notify(
        'Firebase is selected but not configured. Add the web app values to .env and provide server credentials using Application Default Credentials; demo authentication is not enabled.',
        true,
      );
      return;
    }
    if (config.mode === 'demo') {
      $('authButton').textContent = 'Demo workspace';
      $('authButton').disabled = true;
      $('businessButton').hidden = true;
      $('adminButton').hidden = true;
      await refresh();
      notify(
        'Firebase setup required for Google sign-in and persistent route history. This local demo uses temporary data; configure your own Firebase project before enabling persistent workspaces.',
      );
      return;
    }
    const sdk = 'https://www.gstatic.com/firebasejs/11.10.0/';
    const app = await import(sdk + 'firebase-app.js');
    authSDK = await import(sdk + 'firebase-auth.js');
    const firebaseApp = app.initializeApp(config.firebase);
    auth = authSDK.getAuth(firebaseApp);
    if (config.firebase.measurementId) {
      const analyticsSDK = await import(sdk + 'firebase-analytics.js');
      analyticsSDK.getAnalytics(firebaseApp);
    }
    authSDK.onAuthStateChanged(auth, async (u) => {
      user = u;
      result = null;
      $('result').hidden = true;
      history = [];
      renderHistory();
      $('authButton').textContent = u ? 'Sign out' : 'Sign in with Google';
      if (u) {
        notify('Signed in as ' + (u.email || 'Google user'));
        await refresh();
        await loadWorkspace();
      } else {
        $('businessButton').hidden = true;
        $('adminButton').hidden = true;
        notify('Sign in with Google to optimize, save routes, or register a business.');
      }
    });
  } catch (e) {
    $('connection').textContent = '● Configuration error';
    notify(e.message, true);
  }
}
init();
