const openFreeMap = 'https://tiles.openfreemap.org/styles/';

export const MAP_STYLES = Object.freeze({
  standard: Object.freeze({ label: 'Standard Map', url: openFreeMap + 'liberty' }),
  detailed: Object.freeze({ label: 'Detailed Street Map', url: openFreeMap + 'bright' }),
  buildings3d: Object.freeze({ label: '3D Building Map', url: openFreeMap + 'liberty' }),
  night: Object.freeze({ label: 'Night Mode', url: openFreeMap + 'dark' }),
  terrain: Object.freeze({ label: '3D Terrain Map', url: openFreeMap + 'liberty' }),
});

export const TERRAIN_SOURCE = Object.freeze({
  type: 'raster-dem',
  tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
  tileSize: 256,
  maxzoom: 15,
  encoding: 'terrarium',
  attribution: 'Elevation data © Mapzen · AWS Terrain Tiles',
});

function numericHeight(value) {
  const parsed = Number.parseFloat(String(value ?? '').replace(',', '.'));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function buildingHeight(properties = {}) {
  const recorded =
    numericHeight(properties.height) ?? numericHeight(properties['building:height']);
  if (recorded !== null) return { meters: recorded, quality: 'recorded' };
  const levels = numericHeight(properties['building:levels']) ?? numericHeight(properties.levels);
  if (levels !== null) return { meters: levels * 3, quality: 'estimated-levels' };
  const rendered = numericHeight(properties.render_height);
  if (rendered !== null) return { meters: rendered, quality: 'estimated-tile' };
  return { meters: 8, quality: 'estimated-default' };
}
