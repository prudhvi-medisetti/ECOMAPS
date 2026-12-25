import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { optimize, osrmProvider, InputError, RoutingError } from './src/optimizer.js';
import { canReadBusinessSustainability, canWriteBusinessTrip } from './src/analytics.js';
import { calculateVehicleImpact, compareRouteImpact, validateVehicleProfile } from './dist/economics.js';
const mode = process.env.APP_MODE || (process.env.VERCEL ? 'firebase' : 'demo'),
  port = Number(process.env.PORT || 8000),
  root = fileURLToPath(new URL('./dist/', import.meta.url)),
  mapLibreRoot = fileURLToPath(new URL('./node_modules/maplibre-gl/dist/', import.meta.url)),
  cesiumRoot = fileURLToPath(new URL('./node_modules/cesium/Build/Cesium/', import.meta.url));
if (!['demo', 'firebase'].includes(mode)) throw Error('APP_MODE must be demo or firebase');
if (process.env.NODE_ENV === 'production' && mode !== 'firebase')
  throw Error('Production requires firebase mode');
const config = {
  apiKey: process.env.FIREBASE_API_KEY,
  authDomain: process.env.FIREBASE_AUTH_DOMAIN,
  projectId: process.env.FIREBASE_PROJECT_ID,
  storageBucket: process.env.FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.FIREBASE_APP_ID,
  measurementId: process.env.FIREBASE_MEASUREMENT_ID,
};
let auth, db, FieldValue, GeoPoint;
let setupRequired = false;
let firebaseAuthVerified = false;
let firestoreVerified = false;
if (mode === 'firebase') {
  if (!process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim())
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (
    !config.apiKey ||
    !config.authDomain ||
    !config.projectId ||
    !config.appId
  ) setupRequired = true;
  else {
    const { initializeApp, applicationDefault, cert } = await import('firebase-admin/app');
    const { getAuth } = await import('firebase-admin/auth');
    const firestore = await import('firebase-admin/firestore');
    try {
      const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
      const credential = serviceAccount
        ? cert(JSON.parse(serviceAccount))
        : applicationDefault();
      const app = initializeApp({ credential, projectId: config.projectId });
      auth = getAuth(app);
      db = firestore.getFirestore(app);
      FieldValue = firestore.FieldValue;
      GeoPoint = firestore.GeoPoint;
      await auth.listUsers(1);
      firebaseAuthVerified = true;
      await db.collection('_health').limit(1).get();
      firestoreVerified = true;
    } catch {
      setupRequired = true;
      console.error('Firebase Admin initialization failed; verify the server-side credential configuration.');
    }
  }
}
const demo = new Map(),
  rates = new Map(),
  analyses = new Map(),
  demoVehicleProfiles = new Map(),
  demoCompletedTrips = new Map(),
  superAdminUIDs = new Set(
    (process.env.SUPER_ADMIN_UIDS || '')
      .split(',')
      .map((uid) => uid.trim())
      .filter(Boolean),
  ),
  provider = osrmProvider(process.env.OSRM_URL || 'https://router.project-osrm.org'),
  photonUrl = (process.env.PHOTON_URL || 'https://photon.komoot.io').replace(/\/$/, ''),
  valhallaUrl = (process.env.VALHALLA_URL || 'https://valhalla1.openstreetmap.de').replace(/\/$/, '');
const demoId = /^[a-f0-9-]{36}$/i;
function send(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}
function fail(status, message) {
  return Object.assign(new Error(message), { status });
}
async function identity(req) {
  if (setupRequired)
    throw fail(503, 'Firebase setup required. Configure the web app values in .env before signing in.');
  if (mode === 'demo') {
    const id = req.headers['x-demo-session'];
    if (typeof id !== 'string' || !demoId.test(id)) throw fail(401, 'Missing demo session');
    return { uid: id };
  }
  const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
  if (!token) throw fail(401, 'Sign in to continue');
  let user;
  try {
    user = await auth.verifyIdToken(token);
  } catch {
    throw fail(401, 'Invalid or expired session');
  }
  await ensureUserProfile(user);
  const profile = await db.collection('users').doc(user.uid).get();
  if (profile.exists && profile.get('status') !== 'active')
    throw fail(403, 'This account is not active.');
  return user;
}
async function body(req) {
  if (!req.headers['content-type']?.startsWith('application/json'))
    throw fail(415, 'Expected application/json');
  let chunks = [],
    n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > 64000) throw fail(413, 'Request too large');
    chunks.push(c);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw fail(400, 'Invalid JSON');
  }
}
function rate(key, limit = 12, message = 'Too many requests. Try again in a minute.') {
  const now = Date.now();
  for (const [k, r] of rates) if (r.until < now) rates.delete(k);
  const r = rates.get(key) || { n: 0, until: now + 60000 };
  if (++r.n > limit) throw fail(429, message);
  rates.set(key, r);
}
async function serviceJson(url, timeout = 10000) {
  let response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(timeout), cache: 'no-store' });
  } catch {
    throw fail(502, 'External service unavailable. Check the provider configuration and try again.');
  }
  if (!response.ok)
    throw fail(response.status === 429 ? 503 : 502, 'External service returned an error. Try again later.');
  try {
    return await response.json();
  } catch {
    throw fail(502, 'External service returned an invalid response.');
  }
}
function collection(uid) {
  return db.collection('users').doc(uid).collection('routes');
}
function completedTripCollection(uid) {
  return db.collection('users').doc(uid).collection('completedTrips');
}
function validVehicleProfileBody(input) {
  const keys = new Set([
    'id',
    'name',
    'category',
    'fuelType',
    'efficiencyKmPerUnit',
    'fuelPricePerUnit',
    'efficiencyWhPerKm',
    'electricityPricePerKwh',
    'batteryCapacityKwh',
    'gridEmissionFactorKgPerKwh',
    'vehicleLoadKg',
    'estimateBasis',
  ]);
  if (!input || typeof input !== 'object' || Object.keys(input).some((key) => !keys.has(key)))
    throw fail(400, 'Vehicle profile contains unsupported fields.');
  return validateVehicleProfile({
    ...input,
    id: /^[a-f0-9-]{36}$/i.test(input.id || '') ? input.id : randomUUID(),
    estimateBasis: 'user-configured',
  });
}
async function vehicleProfiles(uid) {
  if (!db) return demoVehicleProfiles.get(uid) || [];
  const snapshot = await db.collection('users').doc(uid).get(),
    profiles = snapshot.get('vehicleProfiles');
  if (!Array.isArray(profiles)) return [];
  return profiles.map(validateVehicleProfile);
}
function tripPayload(snapshot) {
  const value = snapshot.data(),
    completedAt = value.completedAt?.toDate
      ? value.completedAt.toDate().toISOString()
      : value.completedAt;
  return { id: snapshot.id, ...value, completedAt };
}
async function recentTrips(ref) {
  const snapshot = await ref.orderBy('completedAt', 'desc').limit(100).get();
  return snapshot.docs.map(tripPayload);
}
function encode(r) {
  const { baseline, optimized, distanceMatrix, durationMatrix, ...rest } = r;
  const matrix = (rows) =>
    rows && Object.fromEntries(rows.map((row, i) => [String(i), row]));
  return {
    ...rest,
    ...(distanceMatrix ? { distanceMatrix: matrix(distanceMatrix) } : {}),
    ...(durationMatrix ? { durationMatrix: matrix(durationMatrix) } : {}),
    baseline: { ...baseline, geometry: baseline.geometry.map(([lon, lat]) => ({ lon, lat })) },
    optimized: { ...optimized, geometry: optimized.geometry.map(([lon, lat]) => ({ lon, lat })) },
  };
}
function decode(r) {
  for (const k of ['baseline', 'optimized']) r[k].geometry = r[k].geometry.map((p) => [p.lon, p.lat]);
  for (const key of ['distanceMatrix', 'durationMatrix']) {
    if (r[key] && !Array.isArray(r[key]))
      r[key] = Object.keys(r[key])
        .sort((a, b) => Number(a) - Number(b))
        .map((index) => r[key][index]);
  }
  return r;
}
function cache(uid, result) {
  const now = Date.now();
  for (const [id, a] of analyses) if (a.expires < now) analyses.delete(id);
  if (analyses.size >= 200) analyses.delete(analyses.keys().next().value);
  const analysisId = randomUUID();
  analyses.set(analysisId, { uid, result, expires: now + 30 * 60000 });
  return analysisId;
}
function requireFirebase() {
  if (mode !== 'firebase' || setupRequired || !db)
    throw fail(503, 'Firebase is required for business and account management.');
}
async function ensureUserProfile(user) {
  requireFirebase();
  const ref = db.collection('users').doc(user.uid),
    now = FieldValue ? FieldValue.serverTimestamp() : new Date().toISOString();
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref),
      existingRole = snapshot.exists ? snapshot.get('role') : null,
      role = superAdminUIDs.has(user.uid)
        ? 'superAdmin'
        : existingRole && ['customer', 'businessOwner', 'deliveryPartner', 'superAdmin'].includes(existingRole)
          ? existingRole
          : 'customer',
      profile = {
        uid: user.uid,
        email: user.email || '',
        displayName: user.name || '',
        photoURL: user.picture || '',
        role,
        updatedAt: now,
      };
    if (snapshot.exists)
      transaction.update(ref, {
        ...profile,
        ...(snapshot.get('status') === undefined ? { status: 'active' } : {}),
      });
    else
      transaction.create(ref, {
        ...profile,
        status: 'active',
        createdAt: now,
      });
  });
  return (await ref.get()).data();
}
async function listMemberships(uid) {
  requireFirebase();
  const memberships = await db
    .collection('users')
    .doc(uid)
    .collection('memberships')
    .orderBy('createdAt', 'desc')
    .limit(50)
    .get();
  return Promise.all(
    memberships.docs.map(async (membership) => {
      const businessId = membership.id,
        business = await db.collection('businesses').doc(businessId).get();
      return {
        businessId,
        role: membership.get('role'),
        status: membership.get('status'),
        business: business.exists ? business.data() : null,
      };
    }),
  );
}
async function userSummary(user) {
  const profile = await ensureUserProfile(user);
  return {
    user: {
      uid: user.uid,
      email: profile.email,
      displayName: profile.displayName,
      photoURL: profile.photoURL,
      role: profile.role,
      status: profile.status,
    },
    businesses: await listMemberships(user.uid),
  };
}
function isSuperAdmin(uid) {
  return superAdminUIDs.has(uid);
}
function isBusinessOwnerProfile(profile) {
  return profile?.role === 'businessOwner' || profile?.role === 'superAdmin';
}
async function getProfile(uid) {
  const snapshot = await db.collection('users').doc(uid).get();
  return snapshot.exists ? snapshot.data() : null;
}
async function getBusinessMembership(businessId, uid) {
  const snapshot = await db
    .collection('users')
    .doc(uid)
    .collection('memberships')
    .doc(businessId)
    .get();
  return snapshot.exists ? snapshot.data() : null;
}
async function audit(action, actorUid, targetId, details = {}) {
  const ref = db.collection('auditLogs').doc(randomUUID());
  await ref.set({
    action,
    actorUid,
    targetId,
    details,
    createdAt: FieldValue ? FieldValue.serverTimestamp() : new Date().toISOString(),
  });
}
async function approveBusiness(businessId, adminUid) {
  const ref = db.collection('businesses').doc(businessId),
    now = new Date().toISOString();
  const result = await db.runTransaction(async (transaction) => {
    const businessSnapshot = await transaction.get(ref);
    if (!businessSnapshot.exists) throw fail(404, 'Business not found.');
    const business = businessSnapshot.data();
    if (business.status === 'active') return { businessId, status: 'active', alreadyApproved: true };
    if (business.status !== 'pending') throw fail(409, 'Only pending businesses can be approved.');
    if (typeof business.ownerUid !== 'string' || !business.ownerUid)
      throw fail(409, 'Business registration has no valid owner.');
    const memberRef = ref.collection('members').doc(business.ownerUid),
      userMembershipRef = db
        .collection('users')
        .doc(business.ownerUid)
        .collection('memberships')
        .doc(businessId),
      memberSnapshot = await transaction.get(memberRef),
      userMembershipSnapshot = await transaction.get(userMembershipRef);
    if (!memberSnapshot.exists || !userMembershipSnapshot.exists)
      throw fail(409, 'Business owner membership is incomplete; approval was not applied.');
    transaction.update(ref, { status: 'active', approvedAt: now, approvedBy: adminUid, updatedAt: now });
    transaction.update(memberRef, { status: 'active', updatedAt: now });
    transaction.update(userMembershipRef, { status: 'active', updatedAt: now });
    const ownerRef = db.collection('users').doc(business.ownerUid);
    transaction.update(ownerRef, { role: 'businessOwner', updatedAt: now });
    transaction.set(
      db.collection('notifications').doc(randomUUID()),
      {
        userId: business.ownerUid,
        type: 'businessApproved',
        title: 'Business approved',
        message: `${business.name} is now approved and publicly listed.`,
        read: false,
        createdAt: now,
      },
    );
    transaction.set(
      db.collection('businessRegistrations').doc(businessId),
      {
        businessId,
        ownerUid: business.ownerUid,
        status: 'approved',
        reviewedBy: adminUid,
        reviewedAt: now,
        updatedAt: now,
      },
      { merge: true },
    );
    return { businessId, status: 'active' };
  });
  await audit('business.approved', adminUid, businessId, { status: 'approved' });
  return result;
}
async function rejectBusiness(businessId, adminUid, reason) {
  const ref = db.collection('businesses').doc(businessId),
    now = new Date().toISOString();
  const result = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) throw fail(404, 'Business not found.');
    const business = snapshot.data();
    if (business.status !== 'pending') throw fail(409, 'Only pending businesses can be rejected.');
    transaction.update(ref, {
      status: 'rejected',
      rejectionReason: reason,
      rejectedAt: now,
      rejectedBy: adminUid,
      updatedAt: now,
    });
    transaction.update(
      db.collection('users').doc(business.ownerUid).collection('memberships').doc(businessId),
      { status: 'rejected', updatedAt: now },
    );
    transaction.set(
      db.collection('businessRegistrations').doc(businessId),
      {
        businessId,
        ownerUid: business.ownerUid,
        status: 'rejected',
        rejectionReason: reason,
        reviewedBy: adminUid,
        reviewedAt: now,
        updatedAt: now,
      },
      { merge: true },
    );
    transaction.set(db.collection('notifications').doc(randomUUID()), {
      userId: business.ownerUid,
      type: 'businessRejected',
      title: 'Business registration rejected',
      message: reason,
      read: false,
      createdAt: now,
    });
    return { businessId, status: 'rejected' };
  });
  await audit('business.rejected', adminUid, businessId, { status: 'rejected', reason });
  return result;
}
export async function handleRequest(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  try {
    const url = new URL(req.url, 'http://localhost'),
      p = url.pathname,
      m = req.method;
    if (p === '/api/config' && m === 'GET')
      return send(res, 200, {
        mode,
        setupRequired,
        firebase: mode === 'firebase' && !setupRequired ? config : null,
      });
    if (p === '/api/health' && m === 'GET')
      return send(res, 200, {
        status: setupRequired ? 'setup_required' : 'ok',
        mode,
        firebaseAuthVerified,
        firestoreVerified,
      });
    const clientIp = req.socket.remoteAddress || 'unknown';
    if (p === '/api/navigation/optimize' && m === 'POST') {
      rate('ip:' + clientIp);
      return send(res, 200, await optimize(await body(req), provider));
    }
    if (p === '/api/navigation/route' && m === 'POST') {
      rate('navigation-route:' + clientIp);
      const input = await body(req),
        costing = input?.costing,
        objective = input?.objective ?? 'shortest',
        includeAlternates = input?.includeAlternates === true,
        locations = input?.locations;
      if (
        !['motorcycle', 'auto', 'bicycle', 'pedestrian'].includes(costing) ||
        !['fastest', 'shortest'].includes(objective) ||
        !Array.isArray(locations) ||
        locations.length < 2 ||
        locations.length > 50 ||
        locations.some(
          (point) =>
            !point ||
            !Number.isFinite(point.lon) ||
            Math.abs(point.lon) > 180 ||
            !Number.isFinite(point.lat) ||
            Math.abs(point.lat) >= 85.05,
        )
      )
        throw fail(400, 'Choose between 2 and 50 valid route locations and a vehicle.');
      const query = {
        locations: locations.map(({ lon, lat }) => ({ lon, lat, type: 'break' })),
        costing,
        costing_options: { [costing]: { shortest: objective === 'shortest' } },
        units: 'kilometers',
        language: 'en-US',
        shape_format: 'polyline6',
      };
      if (includeAlternates && locations.length === 2) query.alternates = 2;
      return send(
        res,
        200,
        await serviceJson(
          valhallaUrl + '/route?json=' + encodeURIComponent(JSON.stringify(query)),
          20000,
        ),
      );
    }
    if ((p === '/api/navigation/search' || p === '/api/navigation/reverse') && m === 'GET') {
      const reverse = p.endsWith('/reverse'),
        query = url.searchParams,
        lat = Number(query.get('lat')),
        lon = Number(query.get('lon'));
      if (
        !query.has('lat') ||
        !query.has('lon') ||
        !Number.isFinite(lat) ||
        Math.abs(lat) >= 85.05 ||
        !Number.isFinite(lon) ||
        Math.abs(lon) > 180
      )
        throw fail(400, 'Enter a valid map location.');
      let target;
      if (reverse) {
        rate('navigation-reverse:' + clientIp, 60, 'Too many location lookups. Try again in a minute.');
        target =
          photonUrl +
          '/reverse?' +
          new URLSearchParams({ lat: lat.toFixed(4), lon: lon.toFixed(4), lang: 'en', limit: '1' });
      } else {
        const q = query.get('q')?.trim() || '';
        if (q.length < 3 || q.length > 200) throw fail(400, 'Enter at least three characters.');
        rate('navigation-search:' + clientIp, 60, 'Too many searches. Try again in a minute.');
        target =
          photonUrl +
          '/api/?' +
          new URLSearchParams({
            q,
            lang: 'en',
            limit: '7',
            lon: lon.toFixed(3),
            lat: lat.toFixed(3),
          });
      }
      return send(res, 200, await serviceJson(target));
    }
    if (p === '/api/public/businesses' && m === 'GET') {
      requireFirebase();
      const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 20));
      const rows = await db
        .collection('businesses')
        .where('status', '==', 'active')
        .limit(100)
        .get();
      const businesses = rows.docs
        .map((doc) => doc.data())
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
        .slice(0, limit);
      return send(res, 200, businesses);
    }
    if (p.startsWith('/api/')) {
      const user = await identity(req),
        uid = user.uid;
      if (p === '/api/me' && m === 'GET') return send(res, 200, await userSummary(user));
      if (p === '/api/vehicle-profiles' && m === 'GET')
        return send(res, 200, { profiles: await vehicleProfiles(uid) });
      if (p === '/api/vehicle-profiles' && m === 'POST') {
        rate('vehicle-profile:' + uid, 20, 'Too many vehicle profile changes. Try again later.');
        const profile = validVehicleProfileBody(await body(req)),
          profiles = await vehicleProfiles(uid),
          next = [profile, ...profiles.filter((existing) => existing.id !== profile.id)];
        if (next.length > 10) throw fail(409, 'Keep up to ten vehicle profiles per account.');
        if (db) {
          await db.collection('users').doc(uid).set(
            { vehicleProfiles: next, updatedAt: FieldValue.serverTimestamp() },
            { merge: true },
          );
        } else demoVehicleProfiles.set(uid, next);
        return send(res, 200, { profile, profiles: next });
      }
      if (/^\/api\/vehicle-profiles\/[a-f0-9-]{36}$/i.test(p) && m === 'DELETE') {
        const id = p.split('/').at(-1),
          profiles = (await vehicleProfiles(uid)).filter((profile) => profile.id !== id);
        if (db)
          await db.collection('users').doc(uid).set(
            { vehicleProfiles: profiles, updatedAt: FieldValue.serverTimestamp() },
            { merge: true },
          );
        else demoVehicleProfiles.set(uid, profiles);
        return send(res, 200, { profiles });
      }
      if (p === '/api/completed-trips' && m === 'GET') {
        const trips = db
          ? await recentTrips(completedTripCollection(uid))
          : demoCompletedTrips.get(uid) || [];
        return send(res, 200, { trips });
      }
      if (p === '/api/completed-trips' && m === 'POST') {
        rate('completed-trip:' + uid, 60, 'Too many trip records. Try again later.');
        const input = (await body(req)) || {},
          allowed = new Set([
            'journeyId',
            'distanceKm',
            'durationMinutes',
            'profileId',
            'tripMode',
            'completedStops',
            'baselineDistanceKm',
            'baselineMinutes',
            'selectedDistanceKm',
            'selectedMinutes',
            'businessId',
            'deliveryId',
          ]);
        if (Object.keys(input).some((key) => !allowed.has(key)))
          throw fail(400, 'Completed trip contains unsupported fields.');
        const journeyId =
            typeof input.journeyId === 'string' && /^[a-f0-9-]{36}$/i.test(input.journeyId)
              ? input.journeyId
              : '',
          distanceKm = Number(input.distanceKm),
          durationMinutes = Number(input.durationMinutes),
          completedStops = Number(input.completedStops ?? 0),
          tripMode = input.tripMode || 'delivery';
        if (
          !journeyId ||
          !Number.isFinite(distanceKm) ||
          distanceKm <= 0 ||
          distanceKm > 5000 ||
          !Number.isFinite(durationMinutes) ||
          durationMinutes < 0 ||
          durationMinutes > 10080 ||
          !Number.isSafeInteger(completedStops) ||
          completedStops < 0 ||
          completedStops > 100 ||
          !['delivery', 'food', 'courier', 'traveller'].includes(tripMode)
        )
          throw fail(400, 'Enter a valid completed route and trip summary.');
        const profiles = await vehicleProfiles(uid),
          vehicle = profiles.find((profile) => profile.id === input.profileId);
        if (!vehicle) throw fail(409, 'Save a vehicle profile before recording completed-trip estimates.');
        const impact = calculateVehicleImpact(distanceKm, vehicle),
          baselineDistanceKm = Number(input.baselineDistanceKm),
          baselineMinutes = Number(input.baselineMinutes),
          selectedDistanceKm = Number(input.selectedDistanceKm),
          selectedMinutes = Number(input.selectedMinutes);
        let plannedComparison = null;
        if (
          [baselineDistanceKm, baselineMinutes, selectedDistanceKm, selectedMinutes].every(Number.isFinite) &&
          baselineDistanceKm > 0 &&
          selectedDistanceKm > 0 &&
          baselineMinutes >= 0 &&
          selectedMinutes >= 0
        ) {
          const comparison = compareRouteImpact(
            { distanceKm: baselineDistanceKm, durationMinutes: baselineMinutes },
            { distanceKm: selectedDistanceKm, durationMinutes: selectedMinutes },
            vehicle,
          );
          plannedComparison = {
            fuelSavedUnits: comparison.fuelSavedUnits,
            moneySaved: comparison.moneySaved,
            co2AvoidedKg: comparison.co2AvoidedKg,
            fuelSavedPercent: comparison.fuelSavedPercent,
            carbonReductionPercent: comparison.carbonReductionPercent,
          };
        }
        const businessId = typeof input.businessId === 'string' ? input.businessId : '',
          deliveryId = typeof input.deliveryId === 'string' ? input.deliveryId : '';
        let businessRef = null;
        if ('businessId' in input && !businessId)
          throw fail(400, 'Choose a valid business.');
        if ('deliveryId' in input && (!deliveryId || !/^[a-f0-9-]{36}$/i.test(deliveryId)))
          throw fail(400, 'Choose a valid delivery assignment.');
        if (businessId) {
          if (!/^[A-Za-z0-9_-]{1,128}$/.test(businessId))
            throw fail(400, 'Choose a valid business.');
          if (!db) throw fail(403, 'Business sustainability records require Firebase.');
          const [profile, membership, businessSnapshot, deliverySnapshot] = await Promise.all([
              getProfile(uid),
              getBusinessMembership(businessId, uid),
              db.collection('businesses').doc(businessId).get(),
              deliveryId && /^[a-f0-9-]{36}$/i.test(deliveryId)
                ? db.collection('deliveries').doc(deliveryId).get()
                : Promise.resolve(null),
            ]),
            assignedDelivery = deliverySnapshot?.exists ? deliverySnapshot.data() : null,
            admin = isSuperAdmin(uid);
          if (!businessSnapshot.exists) throw fail(404, 'Business not found.');
          if (
            businessSnapshot.get('status') !== 'active' ||
            !canWriteBusinessTrip({
              uid,
              role: profile?.role,
              isSuperAdmin: admin,
              membership,
              businessId,
              assignedDelivery,
            })
          )
            throw fail(403, 'You are not authorized to add a completed trip to this business.');
          businessRef = db
            .collection('businesses')
            .doc(businessId)
            .collection('completedTrips')
            .doc(`${uid}_${journeyId}`);
        } else if (deliveryId) {
          throw fail(400, 'A business is required for delivery-linked sustainability records.');
        }
        const record = {
          journeyId,
          distanceKm,
          durationMinutes,
          profileId: vehicle.id,
          vehicleName: vehicle.name,
          vehicleCategory: vehicle.category,
          fuelType: vehicle.fuelType,
          energyUnits: impact.energyUnits,
          energyUnit: impact.energyUnit,
          estimatedCost: impact.cost,
          tailpipeKgCO2: impact.tailpipeKgCO2,
          gridKgCO2: impact.gridKgCO2,
          estimatedKgCO2: impact.estimatedKgCO2,
          emissionsScope: impact.emissionsScope,
          estimateBasis: 'completed-route-distance-estimate',
          plannedComparison,
          tripMode,
          completedStops,
          ...(businessId ? { businessId } : {}),
          completedAt: db ? FieldValue.serverTimestamp() : new Date().toISOString(),
        };
        if (!db) {
          const existing = demoCompletedTrips.get(uid) || [],
            duplicate = existing.some((trip) => trip.journeyId === journeyId);
          if (!duplicate) demoCompletedTrips.set(uid, [{ ...record, id: journeyId }, ...existing].slice(0, 100));
          return send(res, duplicate ? 200 : 201, { id: journeyId, duplicate, trip: record });
        }
        const personalRef = completedTripCollection(uid).doc(journeyId),
          duplicate = await db.runTransaction(async (transaction) => {
            const refs = businessRef ? [personalRef, businessRef] : [personalRef],
              snapshots = await Promise.all(refs.map((ref) => transaction.get(ref))),
              existed = snapshots.every((snapshot) => snapshot.exists);
            if (existed) return true;
            if (!snapshots[0].exists) transaction.create(personalRef, record);
            if (businessRef && !snapshots[1].exists) transaction.create(businessRef, record);
            return false;
          });
        return send(res, duplicate ? 200 : 201, { id: journeyId, duplicate, trip: { ...record, completedAt: new Date().toISOString() } });
      }
      if (p === '/api/sustainability' && m === 'GET') {
        const businessId = url.searchParams.get('businessId') || '';
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(businessId))
          throw fail(400, 'Choose a valid business.');
        requireFirebase();
        const [profile, membership, businessSnapshot] = await Promise.all([
          getProfile(uid),
          getBusinessMembership(businessId, uid),
          db.collection('businesses').doc(businessId).get(),
        ]);
        if (!businessSnapshot.exists) throw fail(404, 'Business not found.');
        if (
          businessSnapshot.get('status') !== 'active' ||
          !canReadBusinessSustainability({
            uid,
            role: profile?.role,
            isSuperAdmin: isSuperAdmin(uid),
            membership,
            businessId,
          })
        )
          throw fail(403, 'You are not authorized to view this business sustainability report.');
        const trips = await recentTrips(
          db.collection('businesses').doc(businessId).collection('completedTrips'),
        );
        return send(res, 200, { businessId, trips });
      }
      if (p === '/api/businesses' && m === 'GET')
        return send(res, 200, await listMemberships(uid));
      if (p === '/api/businesses' && m === 'POST') {
        requireFirebase();
        rate('business-register:' + uid, 3, 'Too many registration attempts. Try again later.');
        const input = (await body(req)) || {},
          name = typeof input.name === 'string' ? input.name.trim() : '',
          address = typeof input.address === 'string' ? input.address.trim().slice(0, 300) : '',
          lat = Number(input.latitude),
          lon = Number(input.longitude),
          hasLocation = Number.isFinite(lat) && Number.isFinite(lon) &&
            Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
        if (name.length < 2 || name.length > 120)
          throw fail(400, 'Enter a business name between 2 and 120 characters.');
        if ('role' in input)
          throw fail(400, 'Users cannot assign roles during business registration.');
        const profile = await ensureUserProfile(user);
        if (profile.status !== 'active') throw fail(403, 'This account is not active.');
        const businessId = randomUUID(),
          now = new Date().toISOString(),
          business = {
            businessId,
            name,
            address,
            ownerUid: uid,
            status: 'pending',
            ...(hasLocation ? { location: new GeoPoint(lat, lon) } : {}),
            createdAt: now,
            updatedAt: now,
          },
          member = {
            uid,
            role: 'businessOwner',
            status: 'pending',
            createdAt: now,
            updatedAt: now,
          },
          businessRef = db.collection('businesses').doc(businessId),
          memberRef = businessRef.collection('members').doc(uid),
          userMembershipRef = db
            .collection('users')
            .doc(uid)
            .collection('memberships')
            .doc(businessId);
        await db.runTransaction(async (transaction) => {
          transaction.create(businessRef, business);
          transaction.create(memberRef, member);
          transaction.create(userMembershipRef, {
            businessId,
            role: member.role,
            status: member.status,
            createdAt: now,
            updatedAt: now,
          });
          transaction.create(db.collection('businessRegistrations').doc(businessId), {
            businessId,
            ownerUid: uid,
            name,
            address,
            ...(hasLocation ? { location: new GeoPoint(lat, lon) } : {}),
            status: 'pending',
            createdAt: now,
            updatedAt: now,
          });
        });
        return send(res, 201, { ...business, role: member.role });
      }
      const businessMatch = p.match(/^\/api\/businesses\/([a-f0-9-]{36})$/i);
      if (businessMatch && m === 'GET') {
        requireFirebase();
        const businessId = businessMatch[1],
          membership = await db
            .collection('users')
            .doc(uid)
            .collection('memberships')
            .doc(businessId)
            .get();
        if (!membership.exists) throw fail(403, 'You are not a member of this business.');
        const business = await db.collection('businesses').doc(businessId).get();
        if (!business.exists) throw fail(404, 'Business not found.');
        return send(res, 200, {
          business: business.data(),
          membership: { role: membership.get('role'), status: membership.get('status') },
        });
      }
      if (p === '/api/admin/businesses' && m === 'GET') {
        requireFirebase();
        rate('business-admin:' + uid, 30);
        if (!isSuperAdmin(uid)) throw fail(403, 'Super Admin access required.');
        await ensureUserProfile(user);
        const rows = await db.collection('businesses').orderBy('createdAt', 'desc').limit(100).get(),
          requestedStatus = url.searchParams.get('status');
        if (requestedStatus && !['pending', 'active', 'suspended'].includes(requestedStatus))
          throw fail(400, 'Choose a valid business status filter.');
        return send(
          res,
          200,
          rows.docs
            .map((doc) => doc.data())
            .filter((business) => !requestedStatus || business.status === requestedStatus),
        );
      }
      const approvalMatch = p.match(/^\/api\/admin\/businesses\/([a-f0-9-]{36})\/approve$/i);
      if (approvalMatch && m === 'POST') {
        requireFirebase();
        rate('business-admin:' + uid, 30);
        if (!isSuperAdmin(uid)) throw fail(403, 'Super Admin access required.');
        await ensureUserProfile(user);
        return send(res, 200, await approveBusiness(approvalMatch[1], uid));
      }
      const rejectionMatch = p.match(/^\/api\/admin\/businesses\/([a-f0-9-]{36})\/reject$/i);
      if (rejectionMatch && m === 'POST') {
        requireFirebase();
        if (!isSuperAdmin(uid)) throw fail(403, 'Super Admin access required.');
        await ensureUserProfile(user);
        const input = (await body(req)) || {};
        const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 500) : '';
        if (!reason) throw fail(400, 'Enter a rejection reason.');
        return send(res, 200, await rejectBusiness(rejectionMatch[1], uid, reason));
      }
      if (p === '/api/notifications' && m === 'GET') {
        requireFirebase();
        const rows = await db.collection('notifications')
          .where('userId', '==', uid)
          .orderBy('createdAt', 'desc')
          .limit(50)
          .get();
        return send(res, 200, rows.docs.map((doc) => ({ id: doc.id, ...doc.data() })));
      }
      const notificationRead = p.match(/^\/api\/notifications\/([^/]+)\/read$/);
      if (notificationRead && m === 'POST') {
        requireFirebase();
        const ref = db.collection('notifications').doc(notificationRead[1]);
        const snapshot = await ref.get();
        if (!snapshot.exists) throw fail(404, 'Notification not found.');
        if (snapshot.get('userId') !== uid) throw fail(403, 'This notification is private.');
        await ref.update({ read: true, readAt: new Date().toISOString() });
        return send(res, 200, { ok: true });
      }
      if (p === '/api/savedLocations' && m === 'GET') {
        requireFirebase();
        const rows = await db.collection('savedLocations')
          .where('userId', '==', uid)
          .orderBy('createdAt', 'desc')
          .limit(100)
          .get();
        return send(res, 200, rows.docs.map((doc) => ({ id: doc.id, ...doc.data() })));
      }
      if (p === '/api/savedLocations' && m === 'POST') {
        requireFirebase();
        const input = (await body(req)) || {};
        const name = typeof input.name === 'string' ? input.name.trim().slice(0, 120) : '';
        const lat = Number(input.latitude), lon = Number(input.longitude);
        if (!name || !Number.isFinite(lat) || !Number.isFinite(lon) ||
            Math.abs(lat) > 90 || Math.abs(lon) > 180)
          throw fail(400, 'Enter a location name and valid coordinates.');
        const id = randomUUID(), now = new Date().toISOString();
        await db.collection('savedLocations').doc(id).set({
          id, userId: uid, name, location: new GeoPoint(lat, lon),
          createdAt: now, updatedAt: now,
        });
        return send(res, 201, { id, name, location: { latitude: lat, longitude: lon } });
      }
      const savedLocationDelete = p.match(/^\/api\/savedLocations\/([^/]+)$/);
      if (savedLocationDelete && m === 'DELETE') {
        requireFirebase();
        const ref = db.collection('savedLocations').doc(savedLocationDelete[1]);
        const snapshot = await ref.get();
        if (!snapshot.exists) throw fail(404, 'Saved location not found.');
        if (snapshot.get('userId') !== uid) throw fail(403, 'This saved location is private.');
        await ref.delete();
        return send(res, 200, { ok: true });
      }
      const productCreate = p.match(/^\/api\/businesses\/([a-f0-9-]{36})\/products$/i);
      if (productCreate && m === 'POST') {
        requireFirebase();
        const businessId = productCreate[1], membership = await getBusinessMembership(businessId, uid);
        if (!membership || membership.status !== 'active' ||
            !['businessOwner', 'superAdmin'].includes(membership.role)) {
          throw fail(403, 'Active business owner access required.');
        }
        const business = await db.collection('businesses').doc(businessId).get();
        if (!business.exists || business.get('status') !== 'active')
          throw fail(409, 'Only approved businesses can add products.');
        const input = (await body(req)) || {};
        const name = typeof input.name === 'string' ? input.name.trim().slice(0, 120) : '';
        const price = Number(input.price);
        if (!name || !Number.isFinite(price) || price <= 0 || price > 1000000)
          throw fail(400, 'Enter a valid product name and positive price.');
        const id = randomUUID(), now = new Date().toISOString();
        await db.collection('products').doc(id).set({
          id, businessId, name,
          price: Math.round(price * 100) / 100,
          active: input.active !== false,
          createdAt: now, updatedAt: now,
        });
        return send(res, 201, { id, businessId, name, price: Math.round(price * 100) / 100 });
      }
      const productList = p.match(/^\/api\/businesses\/([a-f0-9-]{36})\/products$/i);
      if (productList && m === 'GET') {
        requireFirebase();
        const rows = await db.collection('products')
          .where('businessId', '==', productList[1])
          .where('active', '==', true)
          .limit(100)
          .get();
        return send(res, 200, rows.docs.map((doc) => ({ id: doc.id, ...doc.data() })));
      }
      if (p === '/api/orders' && m === 'POST') {
        requireFirebase();
        const input = (await body(req)) || {};
        const businessId = typeof input.businessId === 'string' ? input.businessId : '';
        const items = Array.isArray(input.items) ? input.items : [];
        if (!businessId || !items.length || items.length > 100)
          throw fail(400, 'Choose a business and between 1 and 100 order items.');
        const business = await db.collection('businesses').doc(businessId).get();
        if (!business.exists || business.get('status') !== 'active')
          throw fail(409, 'Orders require an approved business.');
        let subtotal = 0;
        const trustedItems = [];
        for (const item of items) {
          const productId = typeof item.productId === 'string' ? item.productId : '';
          const quantity = Number(item.quantity);
          if (!productId || !Number.isInteger(quantity) || quantity < 1 || quantity > 100)
            throw fail(400, 'Each order item needs a valid product and quantity.');
          const product = await db.collection('products').doc(productId).get();
          if (!product.exists || product.get('businessId') !== businessId || product.get('active') !== true)
            throw fail(400, 'One or more products are unavailable.');
          const price = Number(product.get('price'));
          if (!Number.isFinite(price) || price <= 0) throw fail(409, 'Product price is invalid.');
          subtotal += price * quantity;
          trustedItems.push({ productId, name: product.get('name'), price, quantity });
        }
        const total = Math.round(subtotal * 100) / 100;
        const id = randomUUID(), now = new Date().toISOString();
        await db.collection('orders').doc(id).set({
          id, customerId: uid, businessId, items: trustedItems,
          subtotal: total, total, status: 'pending',
          deliveryAddress: typeof input.deliveryAddress === 'string'
            ? input.deliveryAddress.trim().slice(0, 500) : '',
          createdAt: now, updatedAt: now,
        });
        await db.collection('notifications').doc(randomUUID()).set({
          userId: uid, type: 'orderPlaced', title: 'Order placed',
          message: `Order ${id} was submitted for ${business.get('name')}.`,
          read: false, createdAt: now,
        });
        await audit('order.created', uid, id, { businessId, total });
        return send(res, 201, { id, businessId, items: trustedItems, subtotal: total, total, status: 'pending' });
      }
      if (p === '/api/orders' && m === 'GET') {
        requireFirebase();
        const profile = await getProfile(uid);
        let rows;
        if (profile?.role === 'superAdmin') {
          rows = await db.collection('orders').orderBy('createdAt', 'desc').limit(100).get();
        } else if (profile?.role === 'deliveryPartner') {
          rows = await db.collection('orders').where('deliveryPartnerUid', '==', uid)
            .orderBy('createdAt', 'desc').limit(100).get();
        } else if (profile?.role === 'businessOwner') {
          const memberships = await db.collection('users').doc(uid).collection('memberships').get();
          const businessIds = memberships.docs
            .filter((doc) => doc.get('status') === 'active')
            .map((doc) => doc.id);
          if (!businessIds.length) return send(res, 200, []);
          rows = await db.collection('orders')
            .where('businessId', 'in', businessIds.slice(0, 10))
            .orderBy('createdAt', 'desc').limit(100).get();
        } else {
          rows = await db.collection('orders').where('customerId', '==', uid)
            .orderBy('createdAt', 'desc').limit(100).get();
        }
        return send(res, 200, rows.docs.map((doc) => ({ id: doc.id, ...doc.data() })));
      }
      const deliveryAssignment = p.match(/^\/api\/orders\/([a-f0-9-]{36})\/assign$/i);
      if (deliveryAssignment && m === 'POST') {
        requireFirebase();
        const orderId = deliveryAssignment[1];
        const orderRef = db.collection('orders').doc(orderId);
        const order = await orderRef.get();
        if (!order.exists) throw fail(404, 'Order not found.');
        const profile = await getProfile(uid);
        const membership = await getBusinessMembership(order.get('businessId'), uid);
        if (profile?.role !== 'superAdmin' &&
            (!membership || membership.status !== 'active' || membership.role !== 'businessOwner'))
          throw fail(403, 'Only the business owner or Super Admin can assign deliveries.');
        const input = (await body(req)) || {};
        const driverUid = typeof input.deliveryPartnerUid === 'string' ? input.deliveryPartnerUid : '';
        const driver = driverUid ? await getProfile(driverUid) : null;
        if (!driverUid || driver?.role !== 'deliveryPartner')
          throw fail(400, 'Choose an active delivery partner.');
        const deliveryId = randomUUID(), now = new Date().toISOString();
        await db.runTransaction(async (transaction) => {
          transaction.set(db.collection('deliveries').doc(deliveryId), {
            id: deliveryId, orderId, businessId: order.get('businessId'),
            driverId: driverUid, status: 'assigned',
            createdAt: now, updatedAt: now,
          });
          transaction.update(orderRef, {
            deliveryPartnerUid: driverUid, status: 'assigned', updatedAt: now,
          });
          transaction.set(db.collection('notifications').doc(randomUUID()), {
            userId: driverUid, type: 'deliveryAssigned', title: 'Delivery assigned',
            message: `You have been assigned order ${orderId}.`,
            read: false, createdAt: now,
          });
        });
        await audit('delivery.assigned', uid, deliveryId, { orderId, driverUid });
        return send(res, 201, { id: deliveryId, orderId, driverId: driverUid, status: 'assigned' });
      }
      const deliveryStatus = p.match(/^\/api\/deliveries\/([^/]+)\/status$/);
      if (deliveryStatus && m === 'POST') {
        requireFirebase();
        const ref = db.collection('deliveries').doc(deliveryStatus[1]);
        const delivery = await ref.get();
        if (!delivery.exists) throw fail(404, 'Delivery not found.');
        if (delivery.get('driverId') !== uid) throw fail(403, 'Only the assigned delivery partner can update status.');
        const input = (await body(req)) || {};
        const status = input.status;
        const allowed = ['pickedUp', 'inTransit', 'delivered', 'cancelled'];
        if (!allowed.includes(status)) throw fail(400, 'Choose a valid delivery status.');
        const now = new Date().toISOString();
        await db.runTransaction(async (transaction) => {
          transaction.update(ref, { status, updatedAt: now });
          transaction.update(db.collection('orders').doc(delivery.get('orderId')), {
            status: status === 'cancelled' ? 'cancelled' : status,
            updatedAt: now,
          });
        });
        await audit('delivery.statusUpdated', uid, deliveryStatus[1], { status });
        return send(res, 200, { id: deliveryStatus[1], status });
      }
      if (p === '/api/optimize' && m === 'POST') {
        rate('ip:' + req.socket.remoteAddress);
        rate('uid:' + uid);
        const result = await optimize(await body(req), provider);
        return send(res, 200, { ...result, analysisId: cache(uid, result) });
      }
      if (p === '/api/routes' && m === 'GET') {
        const rows = db
          ? (await collection(uid).orderBy('createdAt', 'desc').limit(100).get()).docs.map((d) => ({
              id: d.id,
              ...decode(d.data()),
            }))
          : demo.get(uid) || [];
        return send(res, 200, rows);
      }
      if (p === '/api/routes' && m === 'POST') {
        rate('save:' + uid);
        const { analysisId } = (await body(req)) || {},
          entry = analyses.get(analysisId);
        if (!entry || entry.uid !== uid || entry.expires < Date.now())
          throw fail(409, 'Analysis expired. Optimize again before saving.');
        const result = entry.result,
          id = randomUUID();
        if (db) {
          const record = encode(result);
          if (Buffer.byteLength(JSON.stringify(record)) > 650000)
            throw fail(413, 'Route geometry too large to save. Use fewer stops.');
          await collection(uid).doc(id).set(record);
        } else {
          if (!demo.has(uid) && demo.size >= 1000) throw fail(503, 'Demo capacity reached');
          demo.set(uid, [{ id, ...result }, ...(demo.get(uid) || [])].slice(0, 30));
        }
        analyses.delete(analysisId);
        return send(res, 201, { id, ...result });
      }
      if (/^\/api\/routes\/[a-f0-9-]{36}$/.test(p) && m === 'DELETE') {
        const id = p.split('/').at(-1);
        if (db) await collection(uid).doc(id).delete();
        else
          demo.set(
            uid,
            (demo.get(uid) || []).filter((r) => r.id !== id),
          );
        return send(res, 200, { ok: true });
      }
      return send(res, 404, { error: 'Unknown API route' });
    }
    if (m !== 'GET') return send(res, 405, { error: 'Method not allowed' });
    const cesiumPrefix = '/vendor/cesium/';
    if (p.startsWith(cesiumPrefix)) {
      const relative = p.slice(cesiumPrefix.length);
      if (!relative || relative.includes('..') || relative.includes('\\'))
        return send(res, 404, { error: 'Not found' });
      const file = path.resolve(cesiumRoot, relative);
      if (!file.startsWith(cesiumRoot)) return send(res, 404, { error: 'Not found' });
      let data;
      try {
        data = await readFile(file);
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'EISDIR')
          return send(res, 404, { error: 'Not found' });
        throw error;
      }
      const extension = path.extname(file).slice(1),
        type = {
          css: 'text/css',
          html: 'text/html',
          js: 'text/javascript',
          json: 'application/json',
          jpeg: 'image/jpeg',
          jpg: 'image/jpeg',
          png: 'image/png',
          svg: 'image/svg+xml',
          wasm: 'application/wasm',
          webp: 'image/webp',
        }[extension] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': type,
        'Cache-Control': 'public, max-age=3600',
      });
      return res.end(data);
    }
    const mapLibrePrefix = '/vendor/maplibre-gl/';
    if (p.startsWith(mapLibrePrefix)) {
      const relative = p.slice(mapLibrePrefix.length),
        assets = new Set(['maplibre-gl.mjs', 'maplibre-gl-worker.mjs', 'maplibre-gl.css']);
      if (!assets.has(relative)) return send(res, 404, { error: 'Not found' });
      let data;
      try {
        data = await readFile(path.join(mapLibreRoot, relative));
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'EISDIR')
          return send(res, 404, { error: 'Not found' });
        throw error;
      }
      res.writeHead(200, {
        'Content-Type': relative.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8',
        'Cache-Control': 'public, max-age=3600',
      });
      return res.end(data);
    }
    const files = new Set([
      'THIRD-PARTY.txt',
      'app.js',
      'browser-planner.js',
      'city.js',
      'drive.css',
      'drive.js',
      'earth.js',
      'economics.js',
      'example.json',
      'icons.js',
      'index.html',
      'indiranagar.pbf',
      'logo.svg',
      'map-config.js',
      'maplibre-city.js',
      'motion.js',
      'navigation.js',
      'optimizer.js',
      'planner.html',
      'style.css',
      'vector.js',
      'voice-worker.js',
      'ESpeak.js',
      'mespeak.js',
      'voice-config.json',
      'voice-en.json',
      'VOICE-LICENSE.txt',
    ]);
    const file = p === '/' ? 'index.html' : p.slice(1);
    if (!files.has(file)) return send(res, 404, { error: 'Not found' });
    const mime = {
      html: 'text/html',
      css: 'text/css',
      js: 'text/javascript',
      txt: 'text/plain',
      svg: 'image/svg+xml',
      json: 'application/json',
      pbf: 'application/x-protobuf',
    };
    let data = await readFile(path.join(root, file));
    if (file === 'planner.html' || file === 'index.html')
      data = data
        .toString()
        .replace(
          '<head>',
          `<head><meta name="ecoroute-api" content="node"><meta name="ecoroute-mode" content="${mode}">`,
        );
    const headers = {
      'Content-Type': mime[file.split('.').at(-1)] + (file.endsWith('.pbf') ? '' : '; charset=utf-8'),
      'Cache-Control': 'no-cache',
    };
    if (file === 'index.html') headers['Referrer-Policy'] = 'strict-origin-when-cross-origin';
    res.writeHead(200, headers);
    res.end(data);
  } catch (e) {
    const status = e.status || (e instanceof InputError ? 400 : e instanceof RoutingError ? 502 : 500);
    if (status === 500) console.error(e);
    if (!res.headersSent)
      send(res, status, {
        error: status === 500 ? 'Server operation failed. See server logs.' : e.message,
      });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = http.createServer(handleRequest);
  server.listen(port, mode === 'demo' || setupRequired ? '127.0.0.1' : '0.0.0.0', () =>
    console.log(`EcoRoute ${mode} running at http://localhost:${port}`),
  );
}
