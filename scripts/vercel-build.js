import { cp, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url)),
  output = path.join(root, 'public'),
  vendor = path.join(output, 'vendor'),
  mapLibreOutput = path.join(vendor, 'maplibre-gl'),
  cesiumOutput = path.join(vendor, 'cesium');

await mkdir(output, { recursive: true });
await cp(path.join(root, 'dist'), output, { recursive: true, force: true });
await mkdir(mapLibreOutput, { recursive: true });
for (const asset of ['maplibre-gl.mjs', 'maplibre-gl-worker.mjs', 'maplibre-gl.css'])
  await cp(path.join(root, 'node_modules/maplibre-gl/dist', asset), path.join(mapLibreOutput, asset));
await cp(path.join(root, 'node_modules/cesium/Build/Cesium'), cesiumOutput, {
  recursive: true,
  force: true,
});
console.log('Vercel static assets prepared.');
