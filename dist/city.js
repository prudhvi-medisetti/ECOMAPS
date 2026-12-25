import { VectorTile, Pbf } from './vector.js';
import { rad, valid, along } from './navigation.js';
const size = 2 ** 26,
  unit = 4096,
  clamp = (x, a, b) => Math.max(a, Math.min(x, b));
const world = ([lng, lat]) => [
  (lng / 360 + 0.5) * size,
  (0.5 - Math.asinh(Math.tan(lat * rad)) / (2 * Math.PI)) * size,
];
const earth = ([x, y]) => [
  (x / size - 0.5) * 360,
  Math.atan(Math.sinh((0.5 - y / size) * 2 * Math.PI)) / rad,
];
const streets = {
  motorway: 19,
  trunk: 17,
  primary: 14,
  secondary: 12,
  tertiary: 10,
  minor: 7.7,
  service: 4.9,
  track: 3.8,
  path: 2.4,
  pedestrian: 5,
  raceway: 6,
  busway: 6,
};
const treeGreen = ['#81bf84', '#9acf8f', '#86c994', '#76bc83', '#94ce9b'];
function parseTile(data, x, y, z) {
  const tile = new VectorTile(new Pbf(new Uint8Array(data))),
    f = 2 ** (14 - z);
  const out = { blocks: [], roads: [], land: [], names: [], pois: [] };
  for (const key of [
    'landuse',
    'park',
    'landcover',
    'water',
    'waterway',
    'transportation',
    'building',
    'transportation_name',
    'poi',
    'place',
  ]) {
    const layer = tile.layers[key];
    if (!layer) continue;
    for (let i = 0; i < layer.length; i++) {
      const item = layer.feature(i),
        p = item.properties,
        kind = p.class,
        sub = p.subclass,
        name = p.name_en || p['name:en'] || p.name;
      let color;
      if (
        key === 'poi' &&
        (!name ||
          ![
            'park',
            'garden',
            'hospital',
            'school',
            'college',
            'university',
            'library',
            'museum',
            'station',
            'supermarket',
            'mall',
            'stadium',
            'cinema',
            'place_of_worship',
            'hotel',
          ].includes(sub || kind))
      )
        continue;
      if (
        key === 'place' &&
        (!name ||
          !['city', 'town', 'village', 'suburb', 'neighbourhood', 'country', 'state'].includes(kind))
      )
        continue;
      if (key === 'landuse' || key === 'park' || key === 'landcover' || key === 'water') {
        if (key === 'water') color = '#8cd4fd';
        else if (
          key === 'park' ||
          [
            'park',
            'recreation_ground',
            'grass',
            'wood',
            'forest',
            'cemetery',
            'garden',
            'pitch',
            'meadow',
            'village_green',
            'farmland',
            'allotments',
          ].includes(kind)
        )
          color = kind === 'wood' ? '#a2dca7' : '#b2e6ac';
        else if (['hospital', 'school', 'university', 'college'].includes(kind))
          color = kind === 'hospital' ? '#f8ddd7' : '#f5e8ce';
        else if (kind === 'sand') color = '#ffefd2';
        else continue;
      }
      if (key === 'building' && p.render_min_height > 0) continue;
      if (key === 'transportation' && (!streets[kind] || item.type !== 2)) continue;
      for (const geom of item.loadGeometry()) {
        if (!geom.length) continue;
        const points = [];
        let a = Infinity,
          b = Infinity,
          c = -Infinity,
          d = -Infinity;
        for (const point of geom) {
          const u = (x + point.x / layer.extent) * f * unit,
            v = (y + point.y / layer.extent) * f * unit;
          a = Math.min(a, u);
          b = Math.min(b, v);
          c = Math.max(c, u);
          d = Math.max(d, v);
          points.push([u, v]);
        }
        const row = { points, a, b, c, d, kind };
        const mid = [(a + c) / 2, (b + d) / 2];
        if (key === 'building') {
          let winding = 0;
          for (let j = 1; j < points.length; j++)
            winding += (points[j][0] - points[j - 1][0]) * (points[j][1] + points[j - 1][1] - 2 * b);
          if (winding < 0)
            out.blocks.push({ ...row, height: Math.max(2, +p.render_height || 5), mid });
        } else if (key === 'transportation' || key === 'waterway')
          out.roads.push({
            ...row,
            width: key === 'waterway' ? 6 : streets[kind],
            water: key === 'waterway',
            bridge: p.brunnel === 'bridge',
          });
        else if (key === 'transportation_name' && item.type === 2 && name)
          out.names.push({ ...row, name: name.split('/')[0] });
        else if (key === 'place' || key === 'poi')
          out.pois.push({ name, point: points[0], kind: sub || kind, place: key === 'place' });
        else if (color) out.land.push({ ...row, color });
      }
    }
  }
  return out;
}
function contains(point, ring) {
  let inside = false;
  const [x, y] = point;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = ring[i],
      [c, d] = ring[j];
    if (b > y !== d > y && x < ((c - a) * (y - b)) / (d - b) + a) inside = !inside;
  }
  return inside;
}
function path(ctx, p, dx = 0, dy = 0) {
  ctx.beginPath();
  ctx.moveTo(p[0][0] + dx, p[0][1] + dy);
  for (let i = 1; i < p.length; i++) ctx.lineTo(p[i][0] + dx, p[i][1] + dy);
}
function fill(ctx, p, col, x = 0, y = 0) {
  path(ctx, p, x, y);
  ctx.fillStyle = col;
  ctx.fill();
}
function dot(ctx, x, y, r, c) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = c;
  ctx.fill();
}
function label(ctx, t, x, y, angle, size, col, weight = 550) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.font = weight + ' ' + size + 'px system-ui,sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.strokeStyle = '#ffffffef';
  ctx.lineWidth = 3.5;
  ctx.strokeText(t, 0, 0);
  ctx.fillStyle = col;
  ctx.fillText(t, 0, 0);
  ctx.restore();
}
function polyline(ctx, p, w, col) {
  path(ctx, p);
  ctx.lineWidth = w;
  ctx.strokeStyle = col;
  ctx.stroke();
}
function renderTrees(ctx, area, project, scale) {
  const step = 17,
    { a, b, c, d, points } = area;
  if ((c - a) * (d - b) > 1250000 || scale < 0.23) return;
  for (let u = a + 5; u < c; u += step)
    for (let v = b + 5; v < d; v += step) {
      let seed = Math.abs(Math.sin(u * 12.23 + v * 32.1) * 456.67),
        px = u + (seed % 10),
        py = v + ((seed * 7) % 11);
      if (seed % 4 > 2.8 || !contains([px, py], points)) continue;
      let [x, y] = project([px, py]);
      let r = clamp(scale * (4 + (seed % 3)), 1, 14);
      dot(ctx, x + 1, y + r * 0.65, r, '#457f5644');
      dot(ctx, x, y, r, treeGreen[Math.floor(seed) % 5]);
      dot(ctx, x - r * 0.2, y - r * 0.28, r * 0.68, '#c9f6a85e');
    }
}
export class City {
  constructor(canvas, update) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.base = document.createElement('canvas');
    this.center = world([0, 0]);
    this.pitch = true;
    this.yaw = -14;
    this.zoom = 16;
    this.update = update;
    this.padding = { left: 0, top: 0, right: 0, bottom: 0 };
    this.tiles = new Map();
    this.busy = new Set();
    this.errors = new Map();
    this.ids = [];
    this.legs = [];
    this.pins = [];
    this.focusHome = false;
    this.rider = null;
    this.pointers = new Map();
    this.tileSource = () =>
      fetch('https://tiles.openfreemap.org/planet', { referrerPolicy: 'no-referrer' })
        .then((r) => r.json())
        .then((t) => t.tiles[0])
        .catch(() => null);
    this.tilesURL = this.tileSource();
    window.addEventListener('online', () => {
      this.errors.clear();
      this.tilesURL = this.tileSource();
      this.invalidate();
    });
    this.resize();
    this.events();
  }
  resize() {
    this.w = this.canvas.clientWidth;
    this.h = this.canvas.clientHeight;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.margin = this.w < 760 ? 80 : 112;
    for (const c of [this.canvas, this.base]) {
      const extra = c === this.base ? 2 * this.margin : 0;
      c.width = (this.w + extra) * this.dpr;
      c.height = (this.h + extra) * this.dpr;
    }
    this.invalidate();
  }
  get scale() {
    return 2 ** (this.zoom - 17);
  }
  get ppm() {
    return (this.scale * size) / (40075017 * Math.cos(earth(this.center)[1] * rad));
  }
  get location() {
    return earth(this.center);
  }
  get origin() {
    let p = this.padding;
    return [(this.w + p.left - p.right) / 2, (this.h + p.top - p.bottom) / 2];
  }
  projection() {
    const [cx, cy] = this.center,
      [ox, oy] = this.origin,
      s = this.scale,
      a = this.yaw * rad,
      C = Math.cos(a),
      S = Math.sin(a),
      t = this.pitch ? 0.69 : 1;
    return ([x, y]) => [
      ox + ((x - cx) * C + (y - cy) * S) * s,
      oy + ((y - cy) * C - (x - cx) * S) * s * t,
    ];
  }
  project(p) {
    return this.projection()(world(p));
  }
  unproject(x, y) {
    const [ox, oy] = this.origin,
      dx = (x - ox) / this.scale,
      dy = (y - oy) / this.scale / (this.pitch ? 0.69 : 1),
      a = this.yaw * rad;
    return [
      this.center[0] + dx * Math.cos(a) - dy * Math.sin(a),
      this.center[1] + dx * Math.sin(a) + dy * Math.cos(a),
    ];
  }
  bounds() {
    const pts = [
      [0, 0],
      [this.w, 0],
      [this.w, this.h],
      [0, this.h],
    ].map((t) => this.unproject(...t));
    const xs = pts.map((p) => p[0]),
      ys = pts.map((p) => p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  fit(points) {
    if (!points.length) return;
    this.center = [0, 0];
    this.zoom = 17;
    const pts = points.map((p) => this.project(p)),
      xs = pts.map((p) => p[0]),
      ys = pts.map((p) => p[1]);
    const w = Math.max(...xs) - Math.min(...xs),
      h = Math.max(...ys) - Math.min(...ys),
      pad = this.padding;
    this.center = this.unproject(Math.min(...xs) + w / 2, Math.min(...ys) + h / 2);
    const sw = Math.max(100, this.w - pad.left - pad.right),
      sh = Math.max(90, this.h - pad.top - pad.bottom);
    this.zoom = clamp(17 + Math.log2(Math.min(sw / Math.max(1, w), sh / Math.max(1, h))), 3, 18.7);
    this.invalidate();
  }
  aim(point, z = this.zoom) {
    this.center = world(point);
    this.zoom = clamp(z, 3, 20);
    this.invalidate();
  }
  track(point) {
    this.center = world(point);
    this.invalidate(false);
  }
  shift(dx, dy) {
    const [x, y] = this.origin;
    this.center = this.unproject(x - dx, y - dy).map((v) => clamp(v, 2, size - 2));
    this.invalidate(false);
  }
  zoomAt(delta, x = this.origin[0], y = this.origin[1]) {
    const p = this.unproject(x, y);
    this.zoom = clamp(this.zoom + delta, 3, 20);
    const q = this.unproject(x, y);
    this.center = this.center.map((v, i) => clamp(v + p[i] - q[i], 2, size - 2));
    this.invalidate();
  }
  events() {
    const c = this.canvas,
      ps = this.pointers;
    let tap, previous;
    const measure = () => {
      let [a, b] = [...ps.values()];
      return b
        ? {
            x: (a.x + b.x) / 2,
            y: (a.y + b.y) / 2,
            d: Math.hypot(a.x - b.x, a.y - b.y),
            angle: Math.atan2(a.y - b.y, a.x - b.x) / rad,
          }
        : { ...a };
    };
    c.onpointerdown = (e) => {
      c.setPointerCapture(e.pointerId);
      ps.set(e.pointerId, { x: e.clientX, y: e.clientY });
      previous = measure();
      tap = ps.size === 1 ? previous : null;
    };
    c.onpointermove = (e) => {
      if (!ps.has(e.pointerId)) return;
      ps.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const next = measure();
      if (tap && Math.hypot(next.x - tap.x, next.y - tap.y) < 5) return;
      tap = null;
      this.onmove?.();
      if (ps.size === 2 && previous.d > 10 && next.d > 10) {
        this.zoomAt(Math.log2(next.d / previous.d), next.x, next.y);
        this.yaw -= next.angle - previous.angle;
      }
      this.shift(next.x - previous.x, next.y - previous.y);
      previous = next;
    };
    c.onpointerup = c.onpointercancel = (e) => {
      ps.delete(e.pointerId);
      if (!ps.size && tap && e.type === 'pointerup') {
        const point = earth(this.unproject(e.clientX, e.clientY));
        if (valid(point)) this.ontap?.(point);
      }
      previous = ps.size ? measure() : null;
      tap = null;
    };
    c.onwheel = (e) => {
      e.preventDefault();
      this.onmove?.();
      this.zoomAt(clamp(-e.deltaY * 0.003, -1, 1), e.clientX, e.clientY);
    };
    c.ondblclick = (e) => {
      if (!this.picking) {
        this.onmove?.();
        this.zoomAt(1, e.clientX, e.clientY);
      }
    };
    c.onkeydown = (e) => {
      const d = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[
        e.key
      ];
      if (d) {
        e.preventDefault();
        this.onmove?.();
        this.shift(...d);
      }
    };
  }
  async load(key, x, y, z) {
    if (this.tiles.has(key) || this.busy.has(key) || (this.errors.get(key) || 0) > Date.now()) return;
    this.busy.add(key);
    try {
      const src =
        key === '14/11725/7596'
          ? 'indiranagar.pbf'
          : (await this.tilesURL)?.replace('{z}', z).replace('{x}', x).replace('{y}', y);
      if (!src) throw Error();
      const response = await fetch(src, {
        signal: AbortSignal.timeout(12500),
        referrerPolicy: 'no-referrer',
      });
      if (!response.ok && response.status !== 204) throw Error();
      const result = parseTile(await response.arrayBuffer(), x, y, z);
      this.tiles.set(key, result);
      this.errors.delete(key);
      if (this.tiles.size > 26) {
        for (const k of this.tiles.keys())
          if (!this.ids.includes(k)) {
            this.tiles.delete(k);
            break;
          }
      }
    } catch {
      this.errors.set(key, Date.now() + 15000);
    } finally {
      this.busy.delete(key);
      if (this.ids.includes(key)) this.invalidate();
    }
  }
  invalidate(base = true) {
    if (base) this.dirty = true;
    if (!this.frame)
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.draw();
      });
  }
  cityscape() {
    const g = this.base.getContext('2d'),
      w = this.w,
      h = this.h;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.fillStyle = '#edebe6';
    g.fillRect(0, 0, w, h);
    g.lineCap = g.lineJoin = 'round';
    const z = clamp(Math.floor(this.zoom), 1, 14),
      span = unit * 2 ** (14 - z),
      [x0, y0, x1, y1] = this.bounds(),
      project = this.projection(),
      s = this.scale,
      m = this.ppm;
    const blocks = [],
      roads = [],
      places = [],
      names = [],
      trees = [],
      data = [];
    this.ids = [];
    for (
      let x = Math.max(0, Math.floor(x0 / span));
      x <= Math.min(2 ** z - 1, Math.floor(x1 / span));
      x++
    )
      for (
        let y = Math.max(0, Math.floor(y0 / span));
        y <= Math.min(2 ** z - 1, Math.floor(y1 / span));
        y++
      ) {
        const key = [z, x, y].join('/');
        this.ids.push(key);
        if (this.tiles.has(key)) data.push(this.tiles.get(key));
        else this.load(key, x, y, z);
      }
    const centerKey = [z, ...this.center.map((n) => Math.floor(n / span))].join('/');
    this.status = this.errors.has(centerKey)
      ? 'Map tiles offline'
      : !this.tiles.has(centerKey)
        ? 'Loading streets…'
        : '';
    const visible = (r) => r.a < x1 && r.c > x0 && r.b < y1 && r.d > y0;
    for (const tile of data) {
      for (const r of tile.land)
        if (visible(r)) {
          fill(g, r.points.map(project), r.color);
          if (r.color === '#b2e6ac' || r.color === '#a2dca7') trees.push(r);
        }
      for (const r of tile.roads)
        if (visible(r) && !(m < 0.25 && r.width < 4))
          roads.push({
            r,
            line: r.points.map(project),
            width: clamp(r.width * m, r.width > 8 ? 1.5 : 0.65, 120),
          });
      for (const r of tile.names)
        if (visible(r) && r.kind !== 'path' && r.kind !== 'service') names.push(r);
      places.push(...tile.pois);
      if (this.zoom >= 14.4)
        for (const r of tile.blocks)
          if (visible(r)) {
            const [x, y] = project(r.mid);
            if (x < -120 || x > w + 120 || y < -120 || y > h + 240) continue;
            blocks.push({ r, x, y });
          }
    }
    for (const r of trees) renderTrees(g, r, project, s);
    roads.sort((a, b) => a.r.width - b.r.width);
    for (const { line, width } of roads) polyline(g, line, width + clamp(m * 1.8, 1.2, 4), '#dbd9d4');
    for (const { line, width, r } of roads)
      polyline(
        g,
        line,
        width,
        r.water ? '#83cdf5' : r.kind === 'path' ? '#f9f6f0' : r.width >= 14 ? '#fff3c0' : '#fffefa',
      );
    const focus = this.pins[this.focusPin ?? 2];
    const house = focus ? world(focus.point) : null;
    this.homeMatch = false;
    this.homeHeight = 0;
    const raised = this.pitch && this.zoom > 14.8,
      polygons = [];
    blocks.sort((a, b) => a.y - b.y);
    for (const { r, x, y } of blocks) {
      const shape = r.points.map(project),
        high =
          house &&
          r.a <= house[0] &&
          r.c >= house[0] &&
          r.b <= house[1] &&
          r.d >= house[1] &&
          contains(house, r.points);
      const height = raised ? clamp(r.height * m * 0.85, 1.2, Math.min(h * 0.32, 175)) : 0;
      if (high) {
        this.homeMatch = true;
        this.homeHeight = Math.max(height, this.homeHeight);
      }
      if (raised) fill(g, shape, 'rgba(80,90,112,.14)', height * 0.5 + 1, height * 0.35 + 1);
      polygons.push({ shape, height, high });
    }
    for (const { shape: p, height: t, high } of polygons) {
      if (t) {
        for (let i = 1; i < p.length; i++) {
          const a = p[i - 1],
            b = p[i];
          if (a[0] <= b[0]) continue;
          const k = (a[1] - b[1]) / (a[0] - b[0]);
          fill(
            g,
            [a, b, [b[0], b[1] - t], [a[0], a[1] - t]],
            high
              ? k < 0
                ? '#f58473'
                : '#cc4c42'
              : k < -0.3
                ? '#b2bdc9'
                : k > 0.28
                  ? '#d1d3d3'
                  : '#c2c9ce',
          );
        }
      }
      fill(g, p, high ? '#ffb3a1' : t ? '#faf9f6' : '#dededb', 0, -t);
      g.lineWidth = high ? 2 : clamp(0.55 * m, 0.4, 1.3);
      g.strokeStyle = high ? '#ee453e' : t ? '#dadcdb' : '#cecfcd';
      g.stroke();
    }
    this.labels = [];
    const used = [];
    function room(x, y, w, h) {
      if (
        x < 4 ||
        used.some(
          (b) => Math.abs(b.x - x) < (w + b.w) / 2 + 10 && Math.abs(b.y - y) < (h + b.h) / 2 + 10,
        )
      )
        return false;
      used.push({ x, y, w, h });
      return true;
    }
    const seen = new Set();
    for (const r of names.sort((a, b) => (streets[b.kind] || 0) - (streets[a.kind] || 0))) {
      if (seen.has(r.name) || this.zoom < 12 || ((streets[r.kind] || 0) < 9 && this.zoom < 15.4))
        continue;
      const pts = r.points.map(project);
      let best = 0,
        pair = null;
      for (let j = 0; j < pts.length - 1; j++) {
        const a = pts[j];
        let b = pts[j + 1];
        for (let k = j + 2; k < Math.min(j + 12, pts.length); k++) {
          const z = pts[k],
            len = Math.hypot(z[0] - a[0], z[1] - a[1]);
          if (Math.abs((z[0] - a[0]) * (b[1] - a[1]) - (z[1] - a[1]) * (b[0] - a[0])) > len * 5) break;
          b = z;
        }
        const len = Math.hypot(a[0] - b[0], a[1] - b[1]),
          cx = (a[0] + b[0]) / 2,
          cy = (a[1] + b[1]) / 2;
        if (len > best && cx > 0 && cx < w && cy > 0 && cy < h) {
          best = len;
          pair = [a, b, cx, cy];
        }
      }
      if (!pair || best < r.name.length * 6.8) continue;
      const [a, b, x, y] = pair;
      let angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
      if (angle > Math.PI / 2) angle -= Math.PI;
      if (angle < -Math.PI / 2) angle += Math.PI;
      const big = streets[r.kind] >= 10,
        len = r.name.length * 7;
      if (!room(x, y, Math.abs(Math.cos(angle)) * len + 42, Math.abs(Math.sin(angle)) * len + 35))
        continue;
      seen.add(r.name);
      label(g, r.name, x, y, angle, big ? 14 : 12.5, big ? '#606774' : '#727884', 550);
    }
    for (const p of places) {
      const [x, y] = project(p.point);
      if (x < 0 || x > w || y < 0 || y > h || seen.has(p.name) || p.name.length > 28) continue;
      const z = this.zoom;
      if (p.place) {
        if (
          z > 16.9 ||
          z <
            { country: 1, state: 4, city: 6, town: 9, village: 11, suburb: 12, neighbourhood: 14 }[
              p.kind
            ] ||
          z >
            { country: 6, state: 9, city: 13, town: 14, village: 15, suburb: 15, neighbourhood: 17 }[
              p.kind
            ]
        )
          continue;
        if (room(x, y, p.name.length * 11, 70)) {
          seen.add(p.name);
          label(g, p.name.toUpperCase(), x, y, 0, 15, '#687486', 650);
        }
      } else if (z >= 15.5 && room(x, y, p.name.length * 7 + 40, 55)) {
        const green = ['park', 'garden', 'stadium'].includes(p.kind);
        const col = green ? '#309355' : p.kind === 'hospital' ? '#d95862' : '#6775a1';
        dot(g, x, y, 10, 'white');
        dot(g, x, y, 8.5, col);
        label(g, p.name, x, y + 19, 0, 12.5, col, 620);
        g.fillStyle = 'white';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.font = 'bold 12px system-ui';
        g.fillText(green ? '♠' : p.kind === 'hospital' ? '+' : '◆', x, y - 0.5);
        seen.add(p.name);
      }
    }
  }
  draw() {
    if (this.suspended) {
      this.update();
      return;
    }
    // Reuse an oversized street layer while moving. Only the route and marker need every frame.
    const [ox, oy] = this.origin;
    const last = this.cachedCenter ? this.projection()(this.cachedCenter) : [ox, oy];
    let dx = last[0] - ox,
      dy = last[1] - oy;
    const pad = this.margin;
    if (this.dirty || !this.cachedCenter || Math.abs(dx) >= pad - 2 || Math.abs(dy) >= pad - 2) {
      this.cachedCenter = this.center.slice();
      this.w += 2 * pad;
      this.h += 2 * pad;
      try {
        this.cityscape();
      } finally {
        this.w -= 2 * pad;
        this.h -= 2 * pad;
      }
      this.dirty = false;
      dx = 0;
      dy = 0;
    }
    const g = this.ctx,
      s = this.dpr;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(this.base, Math.round((dx - pad) * s), Math.round((dy - pad) * s));
    g.setTransform(s, 0, 0, s, 0, 0);
    g.lineJoin = g.lineCap = 'round';
    const pr = this.projection(),
      screen = (p) => pr(world(p)),
      lines = [];
    for (const [i, leg] of this.legs.entries()) {
      const progress = this.rider?.leg ?? 0,
        at = this.rider?.shownAt ?? this.rider?.at ?? 0;
      if (i < progress) continue;
      let pts = leg.path;
      if (i === progress && at > 0) pts = [along(leg, at), ...pts.filter((p, j) => leg.dist[j] > at)];
      lines.push(pts.map(screen));
    }
    const thickness = this.w < 700 ? 8 : 11;
    for (const [d, c] of [
      [7, '#ffffffed'],
      [3, '#104eba'],
      [0, '#1481ff'],
    ])
      for (const pts of lines) polyline(g, pts, thickness + d, c);
    for (const pts of lines) {
      let next = 74;
      for (let i = 1; i < pts.length; i++) {
        const [x, y] = pts[i - 1],
          dx = pts[i][0] - x,
          dy = pts[i][1] - y,
          len = Math.hypot(dx, dy);
        if (len < 1) continue;
        if (len > 5000) {
          next = 75;
          continue;
        }
        while (next < len) {
          const t = next / len;
          if (next > 9 && len - next > 9) {
            g.save();
            g.translate(x + t * dx, y + t * dy);
            g.rotate(Math.atan2(dy, dx));
            polyline(
              g,
              [
                [-3, -3.3],
                [1, 0],
                [-3, 3.3],
              ],
              2.3,
              '#f8fcff',
            );
            g.restore();
          }
          next += 95;
        }
        next -= len;
      }
    }
    for (const [i, leg] of this.legs.entries()) {
      if (i < (this.rider?.leg ?? 0)) continue;
      const dest = this.pins[i + 1];
      if (!dest) continue;
      const a = screen(leg.path.at(-1)),
        b = screen(dest.point);
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 15) {
        g.setLineDash([2, 6]);
        polyline(g, [a, b], 3, '#4263ae');
        g.setLineDash([]);
        dot(g, a[0], a[1], 5, 'white');
        dot(g, a[0], a[1], 3, '#1971ee');
      }
    }
    this.update();
  }
}
