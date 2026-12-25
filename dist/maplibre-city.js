import { along } from './navigation.js';
import { buildingHeight, MAP_STYLES, TERRAIN_SOURCE } from './map-config.js';

const routeSource = 'ecoroute-route',
  comparisonSource = 'ecoroute-route-comparison',
  buildingLayer = 'ecoroute-buildings-3d',
  routeColors = { casing: '#ffffffed', main: '#1481ff' },
  emptyCollection = () => ({ type: 'FeatureCollection', features: [] }),
  clamp = (value, min, max) => Math.max(min, Math.min(value, max));
const detailedPoiClasses = [
  'cafe',
  'college',
  'fast_food',
  'fuel',
  'hospital',
  'pharmacy',
  'restaurant',
  'school',
  'shop',
];

function routeFeatures(legs, rider) {
  const features = [];
  for (const [index, leg] of legs.entries()) {
    if (index < (rider?.leg ?? 0) || leg.path.length < 2) continue;
    const at = rider?.shownAt ?? rider?.at ?? 0,
      coordinates =
        index === (rider?.leg ?? -1) && at > 0
          ? [along(leg, at), ...leg.path.filter((_, pointIndex) => leg.dist[pointIndex] > at)]
          : leg.path;
    if (coordinates.length > 1)
      features.push({
        type: 'Feature',
        properties: { leg: index },
        geometry: { type: 'LineString', coordinates },
      });
  }
  return { type: 'FeatureCollection', features };
}

export class City {
  constructor(container, update, maplibregl = globalThis.maplibregl) {
    if (!maplibregl?.Map) throw Error('MapLibre GL JS did not initialize.');
    if (typeof maplibregl.supported === 'function' && !maplibregl.supported())
      throw Error('WebGL is unavailable or disabled in this browser. Enable hardware acceleration to view the map.');
    this.container = container;
    this.update = update;
    this.padding = { left: 0, top: 0, right: 0, bottom: 0 };
    this.pins = [];
    this.legs = [];
    this.comparisonRoutes = null;
    this.rider = null;
    this.picking = false;
    this.focusHome = false;
    this.focusPin = 2;
    this.homeMatch = false;
    this.homeHeight = 0;
    this.status = '';
    this.styleId = 'standard';
    this.styleRequest = 0;
    this.routeSnapshot = null;
    this.map = new maplibregl.Map({
      container,
      style: MAP_STYLES.standard.url,
      center: [77.63881, 12.970105],
      zoom: 12,
      bearing: -14,
      pitch: 0,
      maxPitch: 75,
      attributionControl: false,
      fadeDuration: 120,
    });
    this.map.on('load', () => {
      this._installRuntimeLayers();
      this.status = '';
      this._syncRoute();
      this._syncComparisonRoutes();
      this.update?.();
    });
    this.map.on('style.load', () => {
      if (!this.map.loaded()) return;
      this._installRuntimeLayers();
      this._syncRoute(true);
      this._syncComparisonRoutes();
      this.update?.();
    });
    this.map.on('error', (event) => {
      if (this.styleId === 'terrain' && event.sourceId === 'ecoroute-terrain') {
        this.terrainUnavailable = true;
        this.status = 'Public elevation tiles are unavailable here. Terrain may be incomplete.';
        this.update?.();
      } else if (event.error?.status >= 400) {
        this.status = 'Some OpenFreeMap data could not be loaded. Check your connection and try again.';
        this.update?.();
      }
    });
    this.map.on('sourcedata', (event) => {
      if (
        this.styleId === 'terrain' &&
        event.sourceId === 'ecoroute-terrain' &&
        event.isSourceLoaded &&
        !this.terrainUnavailable
      ) {
        this.status = '';
        this.update?.();
      }
    });
    this.map.on('render', () => {
      this._syncRoute();
      this.update?.();
    });
    this.map.on('click', (event) => {
      const feature = this._buildingFeatureAt(event.point);
      if (feature) {
        const height = buildingHeight(feature.properties),
          label = {
            recorded: 'recorded in OpenStreetMap',
            'estimated-levels': 'estimated from the number of floors',
            'estimated-tile': 'estimated from the map tile',
            'estimated-default': 'estimated because no height data is mapped',
          }[height.quality];
        this._showStatus(`Building height: ${height.meters.toFixed(1)} m (${label}).`);
      }
      this.ontap?.([event.lngLat.lng, event.lngLat.lat]);
    });
    for (const type of ['dragstart', 'zoomstart', 'rotatestart', 'pitchstart'])
      this.map.on(type, (event) => {
        if (event.originalEvent) this.onmove?.();
      });
  }

  get location() {
    const center = this.map.getCenter();
    return [center.lng, center.lat];
  }

  get zoom() {
    return this.map.getZoom();
  }
  set zoom(value) {
    this.map?.setZoom(clamp(value, 3, 20));
  }

  get yaw() {
    return this.map.getBearing();
  }
  set yaw(value) {
    this.map.setBearing(value);
  }

  get pitch() {
    return this.map.getPitch() >= 30;
  }
  set pitch(value) {
    this.map?.easeTo({ pitch: value ? 60 : 0, duration: 420 });
  }

  get w() {
    return this.container.clientWidth;
  }

  get h() {
    return this.container.clientHeight;
  }

  resize() {
    this.map.resize();
    this.update?.();
  }

  project(point) {
    const projected = this.map.project(point);
    return [projected.x, projected.y];
  }

  unproject(x, y) {
    const point = this.map.unproject([x, y]);
    return [point.lng, point.lat];
  }

  aim(point, zoom = this.zoom) {
    this.map.easeTo({
      center: point,
      zoom: clamp(zoom, 3, 20),
      duration: 480,
      essential: true,
    });
  }

  track(point) {
    this.map.easeTo({ center: point, duration: 360, essential: true });
  }

  fit(points) {
    if (!points.length) return;
    const bounds = points.reduce(
      (extent, point) => [
        Math.min(extent[0], point[0]),
        Math.min(extent[1], point[1]),
        Math.max(extent[2], point[0]),
        Math.max(extent[3], point[1]),
      ],
      [Infinity, Infinity, -Infinity, -Infinity],
    );
    this.map.fitBounds(
      [
        [bounds[0], bounds[1]],
        [bounds[2], bounds[3]],
      ],
      { padding: this.padding, maxZoom: 18.7, duration: 450 },
    );
  }

  zoomAt(delta, x, y) {
    const around = this.map.unproject([x ?? this.w / 2, y ?? this.h / 2]);
    this.map.easeTo({
      zoom: clamp(this.zoom + delta, 3, 20),
      around,
      duration: 180,
    });
  }

  async setStyle(styleId) {
    if (!Object.hasOwn(MAP_STYLES, styleId)) throw Error('Choose a supported map style.');
    if (styleId === this.styleId && this.map.isStyleLoaded()) return true;
    const request = ++this.styleRequest;
    const center = this.map.getCenter(),
      zoom = this.map.getZoom(),
      bearing = this.map.getBearing(),
      pitch = ['buildings3d', 'terrain'].includes(styleId) ? 60 : 0;
    this.styleId = styleId;
    this.routeSnapshot = null;
    this.terrainUnavailable = false;
    this.status = '';
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        if (request === this.styleRequest) {
          this.styleRequest++;
          reject(Error('Map style is taking too long to load.'));
        } else resolve(false);
      }, 20000);
      let settled = false;
      const finish = () => {
        if (settled) return;
        if (!this.map.isStyleLoaded()) return;
        settled = true;
        clearTimeout(timeout);
        if (request !== this.styleRequest) return resolve(false);
        this.map.jumpTo({ center, zoom, bearing, pitch });
        this._installRuntimeLayers();
        this._syncRoute(true);
        this.update?.();
        resolve(true);
      };
      const fail = (event) => {
        if (settled || request !== this.styleRequest) return;
        if (event?.error?.status >= 400 || event?.error?.status === 0) {
          settled = true;
          clearTimeout(timeout);
          reject(Error('OpenFreeMap style could not be loaded.'));
        }
      };
      this.map.once('style.load', finish);
      this.map.once('idle', finish);
      this.map.on('error', fail);
      try {
        this.map.setStyle(MAP_STYLES[styleId].url, { diff: false });
      } catch (error) {
        clearTimeout(timeout);
        reject(error);
      }
    });
  }

  _insertBeforeLabels() {
    return this.map.getStyle().layers.find((layer) => layer.type === 'symbol')?.id;
  }

  _installRuntimeLayers() {
    if (!this.map.isStyleLoaded()) return;
    const before = this._insertBeforeLabels();
    if (!this.map.getSource(routeSource))
      this.map.addSource(routeSource, { type: 'geojson', data: emptyCollection(), lineMetrics: false });
    if (!this.map.getLayer('ecoroute-route-casing'))
      this.map.addLayer(
        {
          id: 'ecoroute-route-casing',
          type: 'line',
          source: routeSource,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': routeColors.casing, 'line-width': 12, 'line-opacity': 0.95 },
        },
        before,
      );
    if (!this.map.getLayer('ecoroute-route-line'))
      this.map.addLayer(
        {
          id: 'ecoroute-route-line',
          type: 'line',
          source: routeSource,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': routeColors.main, 'line-width': 7 },
        },
        before,
      );
    if (!this.map.getSource(comparisonSource))
      this.map.addSource(comparisonSource, { type: 'geojson', data: emptyCollection() });
    for (const [id, color, dash] of [
      ['ecoroute-route-original', '#707985', [2, 2]],
      ['ecoroute-route-optimized', '#169b62', null],
    ]) {
      if (!this.map.getLayer(id))
        this.map.addLayer(
          {
            id,
            type: 'line',
            source: comparisonSource,
            filter: ['==', ['get', 'route'], id.endsWith('original') ? 'original' : 'optimized'],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-color': color,
              'line-width': id.endsWith('original') ? 5 : 7,
              'line-opacity': 0.92,
              ...(dash ? { 'line-dasharray': dash } : {}),
            },
          },
          before,
        );
    }
    if (this.styleId === 'detailed') {
      if (!this.map.getLayer('ecoroute-detail-building-outlines'))
        this.map.addLayer(
          {
            id: 'ecoroute-detail-building-outlines',
            type: 'line',
            source: 'openmaptiles',
            'source-layer': 'building',
            minzoom: 13,
            filter: ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false],
            paint: {
              'line-color': '#8c8175',
              'line-opacity': 0.62,
              'line-width': ['interpolate', ['linear'], ['zoom'], 13, 0.25, 18, 0.9],
            },
          },
          before,
        );
      if (!this.map.getLayer('ecoroute-detail-paths'))
        this.map.addLayer(
          {
            id: 'ecoroute-detail-paths',
            type: 'line',
            source: 'openmaptiles',
            'source-layer': 'transportation',
            minzoom: 14,
            filter: [
              'all',
              ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false],
              ['match', ['get', 'class'], ['footway', 'path', 'pedestrian', 'service', 'track'], true, false],
            ],
            layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: {
              'line-color': '#b78c5a',
              'line-opacity': 0.9,
              'line-width': ['interpolate', ['linear'], ['zoom'], 14, 0.65, 18, 2.1],
            },
          },
          before,
        );
      if (!this.map.getLayer('ecoroute-detail-poi-dots'))
        this.map.addLayer(
          {
            id: 'ecoroute-detail-poi-dots',
            type: 'circle',
            source: 'openmaptiles',
            'source-layer': 'poi',
            minzoom: 14,
            filter: ['match', ['get', 'class'], detailedPoiClasses, true, false],
            paint: {
              'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, 2, 17, 3.5],
              'circle-color': '#167d6b',
              'circle-stroke-color': '#ffffff',
              'circle-stroke-width': 1,
            },
          },
          before,
        );
      if (!this.map.getLayer('ecoroute-detail-poi-labels'))
        this.map.addLayer(
          {
            id: 'ecoroute-detail-poi-labels',
            type: 'symbol',
            source: 'openmaptiles',
            'source-layer': 'poi',
            minzoom: 15,
            filter: [
              'all',
              ['match', ['get', 'class'], detailedPoiClasses, true, false],
              ['has', 'name'],
            ],
            layout: {
              'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']],
              'text-font': ['Open Sans Regular'],
              'text-size': 10,
              'text-offset': [0, 1],
              'text-anchor': 'top',
              'text-max-width': 10,
            },
            paint: {
              'text-color': '#35495f',
              'text-halo-color': '#ffffff',
              'text-halo-width': 1.2,
            },
          },
          before,
        );
    }
    if (this.styleId === 'buildings3d' && !this.map.getLayer(buildingLayer)) {
      const recordedHeight = [
        'any',
        ['>', ['to-number', ['get', 'height'], 0], 0],
        ['>', ['to-number', ['get', 'building:height'], 0], 0],
      ],
        height = [
          'case',
          recordedHeight,
          ['max', 3, ['to-number', ['coalesce', ['get', 'height'], ['get', 'building:height']], 8]],
          ['>', ['to-number', ['get', 'building:levels'], 0], 0],
          ['max', 3, ['*', ['to-number', ['get', 'building:levels'], 2], 3]],
          ['>', ['to-number', ['get', 'render_height'], 0], 0],
          ['max', 3, ['to-number', ['get', 'render_height'], 8]],
          8,
        ],
        base = [
          'max',
          0,
          [
            'to-number',
            [
              'coalesce',
              ['get', 'min_height'],
              ['get', 'building:min_level'],
              ['get', 'render_min_height'],
            ],
            0,
          ],
        ];
      this.map.addLayer(
        {
          id: buildingLayer,
          type: 'fill-extrusion',
          source: 'openmaptiles',
          'source-layer': 'building',
          minzoom: 14,
          filter: [
            'all',
            ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false],
            ['!=', ['get', 'hide_3d'], true],
          ],
          paint: {
            'fill-extrusion-height': height,
            'fill-extrusion-base': base,
            'fill-extrusion-color': [
              'case',
              recordedHeight,
              '#6f9fd2',
              ['has', 'building:levels'],
              '#d4a450',
              '#aab4c0',
            ],
            'fill-extrusion-opacity': 0.88,
            'fill-extrusion-vertical-gradient': true,
          },
        },
        before,
      );
    }
    if (this.styleId === 'terrain') {
      if (!this.map.getSource('ecoroute-terrain'))
        this.map.addSource('ecoroute-terrain', TERRAIN_SOURCE);
      if (!this.map.getLayer('ecoroute-hillshade'))
        this.map.addLayer(
          {
            id: 'ecoroute-hillshade',
            type: 'hillshade',
            source: 'ecoroute-terrain',
            paint: {
              'hillshade-exaggeration': 0.35,
              'hillshade-shadow-color': '#36445a',
              'hillshade-highlight-color': '#ffffff',
            },
          },
          before,
        );
      this.map.setTerrain({ source: 'ecoroute-terrain', exaggeration: 1.15 });
    } else {
      this.map.setTerrain(null);
    }
    this._applyRouteColors();
  }

  _applyRouteColors() {
    if (this.map.getLayer('ecoroute-route-casing'))
      this.map.setPaintProperty(
        'ecoroute-route-casing',
        'line-color',
        this.styleId === 'night' ? '#142437' : routeColors.casing,
      );
    if (this.map.getLayer('ecoroute-route-line'))
      this.map.setPaintProperty(
        'ecoroute-route-line',
        'line-color',
        this.styleId === 'night' ? '#43dfbd' : routeColors.main,
      );
  }

  _syncRoute(force = false) {
    const source = this.map.getSource(routeSource),
      activeLeg = this.rider?.leg ?? -1,
      at = this.rider?.shownAt ?? this.rider?.at ?? 0;
    if (!source) return;
    if (
      !force &&
      this.routeSnapshot?.legs === this.legs &&
      this.routeSnapshot?.activeLeg === activeLeg &&
      this.routeSnapshot?.at === at
    )
      return;
    this.routeSnapshot = { legs: this.legs, activeLeg, at };
    source.setData(routeFeatures(this.legs, this.rider));
  }

  _syncComparisonRoutes() {
    const source = this.map.getSource(comparisonSource);
    if (!source) return;
    const features = ['original', 'optimized']
      .map((route) => {
        const coordinates = this.comparisonRoutes?.[route];
        return Array.isArray(coordinates) && coordinates.length > 1
          ? {
              type: 'Feature',
              properties: { route },
              geometry: { type: 'LineString', coordinates },
            }
          : null;
      })
      .filter(Boolean);
    source.setData({ type: 'FeatureCollection', features });
  }

  setComparisonRoutes(routes) {
    this.comparisonRoutes = routes;
    this._syncComparisonRoutes();
  }

  _showStatus(value) {
    this.status = value;
    this.update?.();
    clearTimeout(this.statusTimeout);
    this.statusTimeout = setTimeout(() => {
      this.status = '';
      this.update?.();
    }, 5000);
  }

  _buildingFeatureAt(point) {
    const layers =
      this.map
        .getStyle()
        ?.layers.filter(
          (layer) =>
            layer['source-layer'] === 'building' &&
            ['fill', 'fill-extrusion'].includes(layer.type),
        )
        .map((layer) => layer.id) || [];
    if (!layers.length) return null;
    return this.map.queryRenderedFeatures(point, { layers })[0] || null;
  }

  hasBuildingAt(point) {
    if (!point || !this.map.isStyleLoaded()) return false;
    return Boolean(this._buildingFeatureAt(this.map.project(point)));
  }

  invalidate() {
    this._syncRoute();
    if (this.renderFrame) return;
    this.renderFrame = requestAnimationFrame(() => {
      this.renderFrame = null;
      this.update?.();
    });
  }

  destroy() {
    clearTimeout(this.statusTimeout);
    if (this.renderFrame) cancelAnimationFrame(this.renderFrame);
    this.map.remove();
  }
}
