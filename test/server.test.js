import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));

async function availablePort() {
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function waitForServer(child, base) {
  let lastError;
  for (let attempt = 0; attempt < 50; attempt++) {
    if (child.exitCode !== null) throw Error('API server exited before becoming ready.');
    try {
      const response = await fetch(base + '/api/health');
      if (response.ok) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw lastError || Error('API server did not become ready.');
}

test('Node server connects the frontend to navigation optimization APIs', async (t) => {
  const port = await availablePort(),
    base = `http://127.0.0.1:${port}`,
    server = spawn(process.execPath, ['server.js'], {
      cwd: projectRoot,
      env: {
        ...process.env,
        APP_MODE: 'demo',
        NODE_ENV: 'test',
        PORT: String(port),
        VITE_GOOGLE_MAPS_API_KEY: 'test-map-key',
      },
      stdio: 'ignore',
    });
  t.after(async () => {
    if (server.exitCode === null) {
      server.kill();
      await once(server, 'exit');
    }
  });
  await waitForServer(server, base);

  const page = await fetch(base + '/');
  const pageHtml = await page.text();
  assert.match(pageHtml, /name="ecoroute-api" content="node"/);
  assert.match(pageHtml, /name="ecoroute-mode" content="demo"/);
  assert.match(pageHtml, /data-map-style="standard"/);
  assert.match(pageHtml, /data-map-style="detailed"/);
  assert.match(pageHtml, /data-map-style="buildings3d"/);
  assert.match(pageHtml, /data-map-style="night"/);
  assert.match(pageHtml, /data-map-style="terrain"/);
  assert.doesNotMatch(pageHtml, /earth\.js|maps\.googleapis\.com/);
  assert.equal(page.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  const mapLibreModule = await fetch(base + '/vendor/maplibre-gl/maplibre-gl.mjs');
  assert.equal(mapLibreModule.status, 200);
  assert.match(mapLibreModule.headers.get('content-type'), /javascript/);
  const mapLibreCss = await fetch(base + '/vendor/maplibre-gl/maplibre-gl.css');
  assert.equal(mapLibreCss.status, 200);
  assert.match(mapLibreCss.headers.get('content-type'), /text\/css/);
  const mapLibreWorker = await fetch(base + '/vendor/maplibre-gl/maplibre-gl-worker.mjs');
  assert.equal(mapLibreWorker.status, 200);
  assert.match(mapLibreWorker.headers.get('content-type'), /javascript/);
  const mapConfig = await (await fetch(base + '/api/config')).json();
  assert.equal(Object.hasOwn(mapConfig, 'googleMapsApiKey'), false);
  const cesiumAsset = await fetch(base + '/vendor/cesium/Assets/Textures/pin.svg');
  assert.equal(cesiumAsset.status, 200);
  assert.equal(cesiumAsset.headers.get('content-type'), 'image/svg+xml');
  assert.equal((await fetch(base + '/vendor/cesium/%2e%2e/server.js')).status, 404);

  const response = await fetch(base + '/api/navigation/optimize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      stops: [
        { name: 'Start', lat: 12.97, lon: 77.63 },
        { name: 'Finish', lat: 12.98, lon: 77.64 },
      ],
      vehicle: { type: 'petrol', efficiency: 12, factor: 2.31, unitCost: 105 },
      roundTrip: false,
      mode: 'estimate',
      objective: 'distance',
      scenario: 'delivery',
    }),
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.match(result.source, /Haversine/);
  assert.deepEqual(result.optimized.order, [0, 1]);

  const invalidRoute = await fetch(base + '/api/navigation/route', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ costing: 'motorcycle', locations: [{ lon: 77.63, lat: 12.97 }] }),
  });
  assert.equal(invalidRoute.status, 400);

  const personalProfile = await fetch(base + '/api/me', {
    headers: { 'X-Demo-Session': '80f1e72c-66e2-44d0-9670-9c084a5f0ad3' },
  });
  assert.equal(personalProfile.status, 503);
  assert.match((await personalProfile.json()).error, /Firebase is required/);
  const demoBusiness = await fetch(base + '/api/businesses', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Demo-Session': '80f1e72c-66e2-44d0-9670-9c084a5f0ad3',
    },
    body: JSON.stringify({ name: 'Demo Logistics', role: 'superAdmin' }),
  });
  assert.equal(demoBusiness.status, 503);
  assert.match((await demoBusiness.json()).error, /Firebase is required/);
});

test('Firebase mode without web configuration serves setup state and blocks user data APIs', async (t) => {
  const port = await availablePort(),
    base = `http://127.0.0.1:${port}`,
    server = spawn(process.execPath, ['server.js'], {
      cwd: projectRoot,
      env: {
        ...process.env,
        APP_MODE: 'firebase',
        NODE_ENV: 'test',
        PORT: String(port),
        FIREBASE_API_KEY: '',
        FIREBASE_AUTH_DOMAIN: '',
        FIREBASE_PROJECT_ID: '',
        FIREBASE_APP_ID: '',
        VITE_GOOGLE_MAPS_API_KEY: '',
      },
      stdio: 'ignore',
    });
  t.after(async () => {
    if (server.exitCode === null) {
      server.kill();
      await once(server, 'exit');
    }
  });
  await waitForServer(server, base);

  const config = await (await fetch(base + '/api/config')).json();
  assert.equal(config.mode, 'firebase');
  assert.equal(config.setupRequired, true);
  assert.equal(config.firebase, null);
  assert.equal(Object.hasOwn(config, 'googleMapsApiKey'), false);

  const page = await fetch(base + '/');
  assert.match(await page.text(), /name="ecoroute-mode" content="firebase"/);

  const routes = await fetch(base + '/api/routes');
  assert.equal(routes.status, 503);
  assert.match((await routes.json()).error, /Firebase setup required/);
  const business = await fetch(base + '/api/businesses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Test business', role: 'superAdmin' }),
  });
  assert.equal(business.status, 503);
  assert.match((await business.json()).error, /Firebase setup required/);
  const planner = await fetch(base + '/planner.html');
  const plannerHtml = await planner.text();
  assert.match(plannerHtml, /id="businessButton"/);
  assert.match(plannerHtml, /id="businessForm"/);
});
