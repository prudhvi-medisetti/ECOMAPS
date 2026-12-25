const cesiumBase = '/vendor/cesium/';
const empty = Object.freeze([]);
let cesiumPromise;

function loadCesium() {
  if (window.Cesium) return Promise.resolve(window.Cesium);
  if (cesiumPromise) return cesiumPromise;
  window.CESIUM_BASE_URL = cesiumBase;
  if (!document.querySelector('[data-cesium-styles]')) {
    const style = document.createElement('link');
    style.rel = 'stylesheet';
    style.href = cesiumBase + 'Widgets/widgets.css';
    style.dataset.cesiumStyles = 'true';
    document.head.append(style);
  }
  cesiumPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = cesiumBase + 'Cesium.js';
    script.async = true;
    script.onload = () => {
      if (window.Cesium) resolve(window.Cesium);
      else {
        cesiumPromise = null;
        reject(Error('CesiumJS did not initialize.'));
      }
    };
    script.onerror = () => {
      cesiumPromise = null;
      reject(Error('CesiumJS assets could not be loaded from the local server.'));
    };
    document.head.append(script);
  });
  return cesiumPromise;
}

function webglAvailable() {
  const canvas = document.createElement('canvas'),
    context = canvas.getContext('webgl2') || canvas.getContext('webgl');
  if (!context) return false;
  const extension = context.getExtension('WEBGL_lose_context');
  if (extension) extension.loseContext();
  return true;
}

function localeRegion() {
  return navigator.language?.match(/-([A-Z]{2})(?:-|$)/)?.[1] || 'US';
}

async function jsonResponse(response, fallback) {
  if (!response.ok) throw Error(`${fallback} (HTTP ${response.status}).`);
  return response.json();
}

function safeProviderMessage(error) {
  return String(error?.message || 'Google map layer could not be loaded.').replace(
    /([?&](?:key|session)=)[^&\s)]+/gi,
    '$1[redacted]',
  );
}

export class EarthMap {
  constructor(container, status, attribution, callbacks = {}) {
    this.container = container;
    this.status = status;
    this.attribution = attribution;
    this.callbacks = callbacks;
    this.data = null;
    this.viewer = null;
    this.mode = 'standard';
    this.following = false;
    this.threeDimensional = false;
    this.requestId = 0;
    this.lastRoute = null;
    this.lastPins = null;
    this.lastProgress = '';
    this.lastSelected = '';
    this.lastFollowPoint = null;
    this.resize = () => this.viewer?.resize();
    window.addEventListener('resize', this.resize);
  }

  setStatus(value, state = 'loading') {
    this.status.textContent = value;
    this.status.dataset.state = state;
    this.status.hidden = !value;
  }

  async activate(mode, apiKey, data) {
    const requestId = ++this.requestId;
    this.data = data;
    if (mode === 'standard') {
      this.mode = mode;
      this.threeDimensional = false;
      this.destroyViewer();
      this.container.hidden = true;
      this.status.hidden = true;
      this.attribution.hidden = true;
      return;
    }
    if (!apiKey) throw Error('Add VITE_GOOGLE_MAPS_API_KEY to .env to use Google map layers.');
    if (!data?.target) throw Error('Enable GPS or select a real destination first. Demo coordinates are not used in Google map layers.');
    if (!webglAvailable()) throw Error('This browser or device does not support WebGL. Use the Standard Map instead.');

    this.setStatus(mode === 'satellite' ? 'Loading Google satellite imagery…' : 'Loading photorealistic 3D tiles…');
    this.container.hidden = false;
    this.container.classList.add('earth-loading');
    this.attribution.hidden = true;
    this.destroyViewer();
    this.mode = mode;
    try {
      const Cesium = await loadCesium();
      if (requestId !== this.requestId) return false;
      this.createViewer(Cesium, data.target, mode);
      if (mode === 'photorealistic') await this.loadPhotorealisticTiles(Cesium, apiKey, requestId);
      else await this.loadSatelliteTiles(Cesium, apiKey, requestId);
      if (requestId !== this.requestId) return false;
      this.attribution.hidden = false;
      this.sync(this.data || data, true);
      this.container.classList.remove('earth-loading');
      this.viewer.scene.requestRender();
      return true;
    } catch (error) {
      if (requestId !== this.requestId) return false;
      this.destroyViewer();
      this.container.hidden = true;
      this.container.classList.remove('earth-loading');
      this.mode = 'standard';
      this.threeDimensional = false;
      const message = safeProviderMessage(error);
      this.setStatus(message, 'error');
      throw Error(message);
    }
  }

  createViewer(Cesium, point, mode) {
    const lowBandwidth =
        navigator.connection?.saveData ||
        ['slow-2g', '2g'].includes(navigator.connection?.effectiveType),
      isMobile = matchMedia('(max-width: 760px)').matches,
      viewer = new Cesium.Viewer(this.container, {
        animation: false,
        baseLayer: false,
        baseLayerPicker: false,
        fullscreenButton: false,
        geocoder: false,
        homeButton: false,
        infoBox: false,
        navigationHelpButton: false,
        sceneModePicker: false,
        selectionIndicator: false,
        timeline: false,
        vrButton: false,
        requestRenderMode: true,
        maximumRenderTimeChange: Infinity,
        useBrowserRecommendedResolution: true,
      });
    this.viewer = viewer;
    this.threeDimensional = mode === 'photorealistic';
    viewer.resolutionScale = lowBandwidth ? 0.5 : isMobile ? 0.65 : 1;
    viewer.scene.globe.show = mode === 'satellite';
    viewer.scene.globe.showGroundAtmosphere = false;
    viewer.scene.globe.depthTestAgainstTerrain = false;
    viewer.scene.screenSpaceCameraController.minimumZoomDistance = 25;
    viewer.camera.setView({
      destination: Cesium.Cartesian3.fromDegrees(point[0], point[1], mode === 'satellite' ? 3500 : 1250),
      orientation: {
        heading: 0,
        pitch: Cesium.Math.toRadians(mode === 'satellite' ? -90 : -48),
        roll: 0,
      },
    });
    this.overlay = viewer.entities;
    this.lastRoute = null;
    this.lastPins = null;
    this.lastProgress = '';
    this.lastSelected = '';
    this.lastFollowPoint = point;
    this.container.querySelector('.cesium-viewer')?.setAttribute('aria-label', 'Interactive Earth map');
    viewer.camera.changed.addEventListener(() => {
      this.updateHeading();
      viewer.scene.requestRender();
    });
    this.updateHeading();
    viewer.screenSpaceEventHandler.setInputAction((movement) => {
      const selected = viewer.scene.pick(movement.position),
        id = selected?.id?.id || selected?.id;
      if (typeof id === 'string' && id.startsWith('stop-'))
        this.callbacks.onSelectStop?.(Number(id.slice(5)));
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    const userMove = () => this.callbacks.onUserMove?.();
    viewer.canvas.addEventListener('pointerdown', userMove, { passive: true });
    viewer.canvas.addEventListener('wheel', userMove, { passive: true });
    this.contextLostHandler = (event) => {
      event.preventDefault();
      this.callbacks.onFallback?.('WebGL context was lost. Returned to the Standard Map.');
    };
    viewer.canvas.addEventListener('webglcontextlost', this.contextLostHandler);
    this.viewerMoveHandler = userMove;
  }

  async loadPhotorealisticTiles(Cesium, apiKey, requestId) {
    this.setStatus('Connecting to Google Photorealistic 3D Tiles…');
    const tileset = await Cesium.Cesium3DTileset.fromUrl(
      `https://tile.googleapis.com/v1/3dtiles/root.json?key=${encodeURIComponent(apiKey)}`,
      {
        cacheBytes: matchMedia('(max-width: 760px)').matches ? 67108864 : 134217728,
        maximumCacheOverflowBytes: 33554432,
        maximumScreenSpaceError: navigator.connection?.saveData ? 24 : 16,
        dynamicScreenSpaceError: true,
        showCreditsOnScreen: true,
      },
    );
    if (requestId !== this.requestId) {
      tileset.destroy();
      return;
    }
    this.tileset = tileset;
    this.viewer.scene.primitives.add(tileset);
    let hasVisibleTile = false,
      initialCoverageChecked = false;
    tileset.tileVisible.addEventListener(() => {
      hasVisibleTile = true;
    });
    tileset.tileFailed.addEventListener(() => {
      if (requestId === this.requestId && this.mode === 'photorealistic')
        this.setStatus('Some 3D tiles failed to load. Coverage or network availability may be limited; try Satellite or Standard Map.', 'error');
    });
    tileset.allTilesLoaded.addEventListener(() => {
      if (requestId !== this.requestId || this.mode !== 'photorealistic') return;
      if (!initialCoverageChecked) {
        initialCoverageChecked = true;
        if (!hasVisibleTile) {
          this.setStatus('No Photorealistic 3D tiles are available for this view. Switching to Satellite Map.', 'error');
          this.callbacks.onCoverageUnavailable?.();
          return;
        }
      }
      this.setStatus('3D tiles loaded for this view · detail and geographic coverage vary.', 'ready');
    });
    this.setStatus('Photorealistic tiles are streaming · coverage and detail vary by location.');
  }

  async loadSatelliteTiles(Cesium, apiKey, requestId) {
    const key = encodeURIComponent(apiKey),
      sessionResponse = await fetch(`https://tile.googleapis.com/v1/createSession?key=${key}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mapType: 'satellite',
          language: navigator.language || 'en-US',
          region: localeRegion(),
        }),
        cache: 'no-store',
        referrerPolicy: 'strict-origin',
        signal: AbortSignal.timeout(12000),
      }),
      session = await jsonResponse(sessionResponse, 'Google satellite session could not be created');
    if (requestId !== this.requestId) return;
    if (typeof session.session !== 'string' || !session.session)
      throw Error('Google satellite session response was incomplete.');
    const url =
        `https://tile.googleapis.com/v1/2dtiles/{z}/{x}/{y}?session=${encodeURIComponent(session.session)}&key=${key}`,
      provider = new Cesium.UrlTemplateImageryProvider({
        url,
        tilingScheme: new Cesium.WebMercatorTilingScheme(),
        tileWidth: Number(session.tileWidth) || 256,
        tileHeight: Number(session.tileHeight) || 256,
        maximumLevel: 22,
        credit: new Cesium.Credit('Google Maps'),
        enablePickFeatures: false,
      });
    if (requestId !== this.requestId) return;
    this.viewer.imageryLayers.addImageryProvider(provider);
    provider.errorEvent.addEventListener(() => {
      if (this.mode === 'satellite')
        this.setStatus('Satellite tiles are unavailable for this view. Check Map Tiles API access and coverage.', 'error');
    });
    this.viewer.camera.moveEnd.addEventListener(() => {
      void this.updateSatelliteCredits(Cesium, apiKey, session.session, requestId).catch((error) =>
        requestId === this.requestId && this.setStatus(safeProviderMessage(error), 'error'),
      );
    });
    await this.updateSatelliteCredits(Cesium, apiKey, session.session, requestId);
    if (requestId !== this.requestId) return;
    this.setStatus('Google satellite imagery · resolution varies by location.', 'ready');
  }

  async updateSatelliteCredits(Cesium, apiKey, session, requestId) {
    if (!this.viewer || this.mode !== 'satellite' || requestId !== this.requestId) return;
    const target = this.data?.target;
    const rectangle =
        this.viewer.camera.computeViewRectangle(this.viewer.scene.globe.ellipsoid) ||
        Cesium.Rectangle.fromDegrees(
          Math.max(-180, target[0] - 0.02),
          Math.max(-85, target[1] - 0.02),
          Math.min(180, target[0] + 0.02),
          Math.min(85, target[1] + 0.02),
        ),
      height = this.viewer.camera.positionCartographic.height,
      zoom = Math.max(0, Math.min(22, Math.round(Math.log2(40075016 / Math.max(1, height * 2))))),
      params = new URLSearchParams({
        session,
        key: apiKey,
        zoom: String(zoom),
        north: Cesium.Math.toDegrees(rectangle.north).toFixed(6),
        south: Cesium.Math.toDegrees(rectangle.south).toFixed(6),
        east: Cesium.Math.toDegrees(rectangle.east).toFixed(6),
        west: Cesium.Math.toDegrees(rectangle.west).toFixed(6),
      }),
      response = await fetch(`https://tile.googleapis.com/tile/v1/viewport?${params}`, {
        cache: 'no-store',
        referrerPolicy: 'strict-origin',
        signal: AbortSignal.timeout(10000),
      }),
      viewport = await jsonResponse(response, 'Google satellite attribution could not be loaded');
    if (this.mode !== 'satellite' || requestId !== this.requestId) return;
    if (typeof viewport.copyright !== 'string' || !viewport.copyright)
      throw Error('Google did not return the required satellite map attribution.');
    this.attribution.querySelector('[data-map-credit]').textContent = viewport.copyright;
  }

  update(data) {
    this.data = data;
    if (this.viewer) this.sync(data);
  }

  updateHeading() {
    if (this.viewer) this.callbacks.onHeading?.(window.Cesium.Math.toDegrees(this.viewer.camera.heading));
  }

  sync(data, force = false) {
    if (!this.viewer || !data) return;
    const Cesium = window.Cesium,
      realPins = data.demo ? empty : data.pins || empty,
      legs = data.demo ? empty : data.legs || empty,
      nav = data.nav || null,
      progressKey = nav ? `${nav.leg}:${Math.floor((nav.at || 0) / 20)}` : 'none',
      shouldRebuild = force || legs !== this.lastRoute || realPins !== this.lastPins || progressKey !== this.lastProgress;
    if (shouldRebuild) {
      this.overlay.removeAll();
      this.riderEntity = null;
      this.accuracyEntity = null;
      for (let i = 0; i < legs.length; i++) this.addRouteLeg(Cesium, legs[i], i, nav);
      for (let i = 0; i < realPins.length; i++) this.addStop(Cesium, realPins[i], i, data.activeStop === i);
      this.lastRoute = legs;
      this.lastPins = realPins;
      this.lastProgress = progressKey;
    }
    this.updateRider(Cesium, data.gps);
    if (data.selected && !data.demo) {
      const key = data.selected.point.join(',');
      if (key !== this.lastSelected) {
        this.lastSelected = key;
        if (data.selectedFly) this.flyTo(data.selected.point, data.heading, this.mode === 'photorealistic' ? 260 : 700);
      }
    } else this.lastSelected = '';
    if ((nav?.follow || this.following) && data.gps?.point) this.follow(data.gps.point, data.heading);
    this.viewer.scene.requestRender();
  }

  addRouteLeg(Cesium, leg, index, nav) {
    if (!Array.isArray(leg.path) || leg.path.length < 2) return;
    const progress = nav?.leg === index ? Number(nav.at) || 0 : nav ? index < nav.leg ? Infinity : 0 : 0,
      split = Math.max(0, leg.dist?.findIndex((distance) => distance >= progress) ?? 0);
    if (Number.isFinite(progress) && progress >= (Number(leg.total) || Infinity)) {
      this.overlay.add({
        id: `route-done-${index}`,
        polyline: {
          positions: leg.path.map((point) =>
            Cesium.Cartesian3.fromDegrees(point[0], point[1], this.mode === 'photorealistic' ? 24 : 2),
          ),
          width: 6,
          clampToGround: this.mode === 'satellite',
          material: Cesium.Color.GRAY.withAlpha(0.75),
        },
      });
      return;
    }
    const toPositions = (points) =>
        points.map((point) => Cesium.Cartesian3.fromDegrees(point[0], point[1], this.mode === 'photorealistic' ? 24 : 2)),
      addLine = (points, color, id) => {
        if (points.length < 2) return;
        this.overlay.add({
          id,
          polyline: {
            positions: toPositions(points),
            width: this.mode === 'photorealistic' ? 7 : 6,
            clampToGround: this.mode === 'satellite',
            material: color,
            depthFailMaterial: color.withAlpha(0.6),
          },
        });
      };
    if (progress === Infinity) {
      addLine(leg.path, Cesium.Color.GRAY.withAlpha(0.75), `route-done-${index}`);
      return;
    }
    if (progress <= 0) {
      addLine(leg.path, Cesium.Color.fromCssColorString('#1681ff'), `route-${index}`);
      return;
    }
    const distances = leg.dist || [],
      previous = Math.max(0, split - 1),
      d0 = distances[previous] || 0,
      d1 = distances[split] || d0,
      ratio = d1 > d0 ? Math.max(0, Math.min(1, (progress - d0) / (d1 - d0))) : 0,
      point = [
        leg.path[previous][0] + (leg.path[split][0] - leg.path[previous][0]) * ratio,
        leg.path[previous][1] + (leg.path[split][1] - leg.path[previous][1]) * ratio,
      ];
    addLine([...leg.path.slice(0, previous + 1), point], Cesium.Color.GRAY.withAlpha(0.75), `route-done-${index}`);
    addLine([point, ...leg.path.slice(split)], Cesium.Color.fromCssColorString('#1681ff'), `route-${index}`);
  }

  addStop(Cesium, pin, index, active) {
    const color =
      pin.type === 'pickup'
        ? Cesium.Color.fromCssColorString('#ed9a16')
        : pin.type === 'delivery'
          ? Cesium.Color.fromCssColorString('#db3e40')
          : Cesium.Color.fromCssColorString('#19a66a'),
      point = Cesium.Cartesian3.fromDegrees(pin.point[0], pin.point[1], this.mode === 'photorealistic' ? 18 : 1);
    this.overlay.add({
      id: `stop-${index}`,
      position: point,
      point: {
        pixelSize: active ? 17 : 13,
        color,
        outlineColor: Cesium.Color.WHITE,
        outlineWidth: 3,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
      label: {
        text: pin.name || (pin.type === 'delivery' ? 'Delivery pin' : `Stop ${index + 1}`),
        font: '600 13px system-ui',
        fillColor: Cesium.Color.WHITE,
        outlineColor: Cesium.Color.BLACK.withAlpha(0.8),
        outlineWidth: 3,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        pixelOffset: new Cesium.Cartesian2(0, -22),
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
        showBackground: true,
        backgroundColor: Cesium.Color.fromCssColorString('#12243c').withAlpha(0.78),
      },
    });
  }

  updateRider(Cesium, location) {
    if (!location?.point) {
      if (this.riderEntity) this.overlay.remove(this.riderEntity);
      if (this.accuracyEntity) this.overlay.remove(this.accuracyEntity);
      this.riderEntity = this.accuracyEntity = null;
      return;
    }
    const position = Cesium.Cartesian3.fromDegrees(
      location.point[0],
      location.point[1],
      this.mode === 'photorealistic' ? 20 : 2,
    );
    if (!this.riderEntity)
      this.riderEntity = this.overlay.add({
        id: 'current-location',
        point: {
          pixelSize: 15,
          color: Cesium.Color.fromCssColorString('#1681ff'),
          outlineColor: Cesium.Color.WHITE,
          outlineWidth: 4,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        label: {
          text: 'Current location',
          font: '600 13px system-ui',
          fillColor: Cesium.Color.WHITE,
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 3,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          pixelOffset: new Cesium.Cartesian2(0, -23),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      });
    this.riderEntity.position = position;
    this.riderEntity.label.text = Number.isFinite(location.accuracy)
      ? `Current location · ±${Math.round(location.accuracy)} m`
      : 'Current location';
    if (Number.isFinite(location.accuracy) && location.accuracy > 0) {
      if (!this.accuracyEntity)
        this.accuracyEntity = this.overlay.add({
          id: 'gps-accuracy',
          position,
          ellipse: {
            semiMajorAxis: location.accuracy,
            semiMinorAxis: location.accuracy,
            material: Cesium.Color.fromCssColorString('#1681ff').withAlpha(0.16),
            outline: true,
            outlineColor: Cesium.Color.fromCssColorString('#1681ff').withAlpha(0.7),
            height: 1,
          },
        });
      this.accuracyEntity.position = position;
      this.accuracyEntity.ellipse.semiMajorAxis = location.accuracy;
      this.accuracyEntity.ellipse.semiMinorAxis = location.accuracy;
    } else if (this.accuracyEntity) {
      this.overlay.remove(this.accuracyEntity);
      this.accuracyEntity = null;
    }
  }

  follow(point, heading = 0) {
    if (!this.viewer || !point) return;
    const C = window.Cesium,
      last = this.lastFollowPoint,
      moved = !last || C.Cartesian3.distance(C.Cartesian3.fromDegrees(...point), C.Cartesian3.fromDegrees(...last)) > 25;
    if (!moved) return;
    this.threeDimensional = true;
    this.lastFollowPoint = point.slice();
    this.viewer.camera.cancelFlight();
    this.viewer.camera.flyTo({
      destination: C.Cartesian3.fromDegrees(point[0], point[1], this.mode === 'photorealistic' ? 1100 : 3500),
      orientation: {
        heading: C.Math.toRadians(Number.isFinite(heading) ? heading : 0),
        pitch: C.Math.toRadians(-42),
        roll: 0,
      },
      duration: 0.55,
      complete: () => this.viewer?.scene.requestRender(),
    });
  }

  flyTo(point, heading = 0, height) {
    if (!this.viewer || !point) return;
    const C = window.Cesium;
    this.threeDimensional = this.mode === 'photorealistic';
    this.viewer.camera.cancelFlight();
    this.viewer.camera.flyTo({
      destination: C.Cartesian3.fromDegrees(point[0], point[1], height || (this.mode === 'photorealistic' ? 1000 : 3500)),
      orientation: {
        heading: C.Math.toRadians(Number.isFinite(heading) ? heading : 0),
        pitch: C.Math.toRadians(this.mode === 'satellite' ? -90 : -48),
        roll: 0,
      },
      duration: 1.35,
    });
    this.lastFollowPoint = point.slice();
  }

  zoom(delta) {
    if (!this.viewer) return;
    const height = this.viewer.camera.positionCartographic.height;
    if (delta > 0) this.viewer.camera.zoomIn(Math.max(20, height * 0.35));
    else this.viewer.camera.zoomOut(Math.max(20, height * 0.35));
  }

  toggleTilt() {
    if (!this.viewer) return;
    const C = window.Cesium,
      camera = this.viewer.camera,
      pitch = camera.pitch > -1.2 ? -Math.PI / 2 : C.Math.toRadians(-48);
    this.threeDimensional = pitch < -1.2;
    camera.flyTo({
      destination: camera.position,
      orientation: { heading: camera.heading, pitch, roll: camera.roll },
      duration: 0.75,
    });
    return this.threeDimensional;
  }

  resetOrientation() {
    if (!this.viewer) return;
    this.threeDimensional = false;
    const camera = this.viewer.camera;
    camera.flyTo({
      destination: camera.position,
      orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
      duration: 0.75,
    });
  }

  rotate() {
    if (!this.viewer) return;
    const camera = this.viewer.camera;
    camera.flyTo({
      destination: camera.position,
      orientation: { heading: camera.heading + window.Cesium.Math.toRadians(45), pitch: camera.pitch, roll: camera.roll },
      duration: 0.75,
    });
  }

  fit() {
    if (!this.viewer) return;
    void this.viewer.zoomTo(this.overlay).catch((error) => this.setStatus(safeProviderMessage(error), 'error'));
  }

  destroyViewer() {
    if (!this.viewer) return;
    if (this.viewerMoveHandler) {
      this.viewer.canvas.removeEventListener('pointerdown', this.viewerMoveHandler);
      this.viewer.canvas.removeEventListener('wheel', this.viewerMoveHandler);
    }
    if (this.contextLostHandler)
      this.viewer.canvas.removeEventListener('webglcontextlost', this.contextLostHandler);
    if (!this.viewer.isDestroyed()) this.viewer.destroy();
    this.viewer = null;
    this.tileset = null;
    this.overlay = null;
    this.riderEntity = null;
    this.accuracyEntity = null;
    this.viewerMoveHandler = null;
    this.contextLostHandler = null;
    this.lastRoute = null;
    this.lastPins = null;
    this.lastFollowPoint = null;
    this.attribution.querySelector('[data-map-credit]').textContent = '';
  }

  destroy() {
    this.requestId++;
    this.destroyViewer();
    window.removeEventListener('resize', this.resize);
  }
}
