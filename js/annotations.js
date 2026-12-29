import { previewHeights } from './carve.js';
import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { WALL_BY_ID, ZONE_BY_ID, PATH_BY_ID, pathColor } from './catalog.js';
import { roadProfile, sampleAlong, segmentsOf, labelPoint } from './geom.js';
import { clipAtMouth, sampleBand, traceBand } from './rivers.js';
import { t } from './i18n.js';
import { labelOf } from './labels.js';

// Визуализация стен, зон, путей и заметок. Точки — мировые [x, z]; в Three: (x, y, -z).

const lineMats = new Map();
export function lineMat(color, width = 3, opts = {}) {
  const key = `${color}|${width}|${opts.dashed ? 1 : 0}|${opts.opacity ?? 1}`;
  let m = lineMats.get(key);
  if (!m) {
    m = new LineMaterial({ color, linewidth: width, worldUnits: false, dashed: !!opts.dashed, dashSize: 1.5, gapSize: 1,
      transparent: (opts.opacity ?? 1) < 1, opacity: opts.opacity ?? 1 });
    lineMats.set(key, m);
  }
  return m;
}
export function setLineResolution(w, h) { for (const m of lineMats.values()) m.resolution.set(w, h); }

function drapedLine(points, closed, terrain, lift, mat, heights) {
  const pts = sampleAlong(points, closed, Math.max(0.5, terrain.cell));
  const pos = [];
  const profile = roadProfile(terrain, points, closed, heights, Math.max(0.5, terrain.cell));
  pts.forEach(([x, z], i) => pos.push(x, (profile?.[i] ?? terrain.heightAt(x, z)) + lift, -z));
  const g = new LineGeometry();
  g.setPositions(pos);
  const line = new Line2(g, mat);
  line.computeLineDistances();
  line.frustumCulled = false;
  return line;
}

function makeLabel(text, cls = 'obj-label') {
  const el = document.createElement('div');
  el.className = cls;
  el.textContent = text;
  const o = new CSS2DObject(el);
  o.center.set(0.5, 1);
  return o;
}

const wallMats = new Map();
function wallMat(color, ghost, invisible) {
  const key = color + (ghost ? 'g' : '') + (invisible ? 'i' : '');
  let m = wallMats.get(key);
  if (!m) {
    m = new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide, flatShading: true });
    if (ghost || invisible) { m.transparent = true; m.opacity = invisible ? 0.28 : 0.5; m.depthWrite = false; }
    wallMats.set(key, m);
  }
  return m;
}

/** Геометрия стены: каждый сегмент — лента с толщиной, повторяющая рельеф снизу и сверху. */
export function wallGeometry(points, closed, height, thickness, terrain) {
  const P = [];
  const quad = (a, b, c, d) => P.push(...a, ...b, ...c, ...a, ...c, ...d);
  const ext = thickness / 2;
  for (const [a, b] of segmentsOf(points, closed)) {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-3) continue;
    const dx = (b[0] - a[0]) / len, dz = (b[1] - a[1]) / len;
    const nx = -dz, nz = dx;
    const sx = a[0] - dx * ext, sz = a[1] - dz * ext;
    const L = len + ext * 2;
    const n = Math.max(1, Math.ceil(L / 1.5));
    const rows = [];
    for (let k = 0; k <= n; k++) {
      const px = sx + dx * L * k / n, pz = sz + dz * L * k / n;
      const h = terrain.heightAt(px, pz);
      const lx = px + nx * ext, lz = pz + nz * ext, rx = px - nx * ext, rz = pz - nz * ext;
      rows.push({
        lb: [lx, h - 0.5, -lz], lt: [lx, h + height, -lz],
        rb: [rx, h - 0.5, -rz], rt: [rx, h + height, -rz],
      });
    }
    for (let k = 0; k < n; k++) {
      const p = rows[k], q = rows[k + 1];
      quad(p.lb, q.lb, q.lt, p.lt);
      quad(p.rb, p.rt, q.rt, q.rb);
      quad(p.lt, q.lt, q.rt, p.rt);
    }
    const s = rows[0], e = rows[n];
    quad(s.lb, s.lt, s.rt, s.rb);
    quad(e.lb, e.rb, e.rt, e.lt);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.computeVertexNormals();
  return g;
}

export function buildWall(w, terrain, { ghost = false } = {}) {
  const t = WALL_BY_ID[w.type] ?? WALL_BY_ID.wall;
  const group = new THREE.Group();
  if (w.points.length >= 2) {
    const mesh = new THREE.Mesh(wallGeometry(w.points, w.closed, w.height, w.thickness, terrain), wallMat(t.color, ghost, w.type === 'boundary'));
    mesh.userData.entId = w.id;
    mesh.frustumCulled = false;
    group.add(mesh);
  }
  if (!ghost && w.points.length) {
    const [x, z] = w.points[Math.floor((w.points.length - 1) / 2)];
    const [x2, z2] = w.points[Math.min(w.points.length - 1, Math.floor((w.points.length - 1) / 2) + 1)];
    const mx = (x + x2) / 2, mz = (z + z2) / 2;
    const label = makeLabel(labelOf(w));
    label.position.set(mx, terrain.heightAt(mx, mz) + w.height + 0.4, -mz);
    group.add(label);
  }
  return group;
}

export function buildPath(p, terrain, { ghost = false } = {}) {
  const heights = previewHeights(p);
  const k = PATH_BY_ID[p.kind] ?? PATH_BY_ID.arrow;
  const group = new THREE.Group();
  if (p.points.length < 2) return group;
  const lift = 0.35;
  const color = pathColor(p);
  group.add(drapedLine(p.points, p.closed, terrain, lift, lineMat(color, ghost ? 2 : 4, { opacity: ghost ? 0.6 : 1 }), heights));
  if (heights && p.width > 0) {
    const { positions, indices } = ribbonPrimitive(p.points, p.closed, p.width, 0.05, terrain, false, null, null, heights);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    const road = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }));
    road.userData.ownMaterial = true;
    group.add(road);
  }
  if (k.arrows) {
    const coneGeo = new THREE.ConeGeometry(0.6, 1.8, 10);
    const coneMat = new THREE.MeshBasicMaterial({ color });
    const segs = segmentsOf(p.points, p.closed);
    segs.forEach(([a, b], i) => {
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 0.5) return;
      const ts = i === segs.length - 1 && !p.closed ? [len > 8 ? 0.5 : null, 1] : [0.5];
      for (const t of ts) {
        if (t === null) continue;
        const x = a[0] + (b[0] - a[0]) * t, z = a[1] + (b[1] - a[1]) * t;
        const cone = new THREE.Mesh(coneGeo, coneMat);
        const dir = new THREE.Vector3(b[0] - a[0], 0, -(b[1] - a[1])).normalize();
        cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
        const s = t === 1 ? 1.4 : 1;
        cone.scale.setScalar(s);
        const back = t === 1 ? 0.9 * s : 0;
        cone.position.set(x - dir.x * back, terrain.heightAt(x, z) + lift + 0.3, -z - dir.z * back);
        group.add(cone);
      }
    });
  }
  if (!ghost) {
    const [x, z] = p.points[0];
    const label = makeLabel(labelOf(p));
    label.position.set(x, (heights?.[0] ?? terrain.heightAt(x, z)) + 1.5, -z);
    group.add(label);
  }
  return group;
}

export function buildZone(zn, terrain, { ghost = false } = {}) {
  const k = ZONE_BY_ID[zn.kind] ?? ZONE_BY_ID.area;
  const group = new THREE.Group();
  if (zn.polygon.length >= 2) {
    group.add(drapedLine(zn.polygon, zn.polygon.length >= 3, terrain, 0.25, lineMat(k.color, ghost ? 2 : 3, { dashed: true })));
  }
  if (!ghost && zn.polygon.length >= 3) {
    const [x, z] = labelPoint(zn.polygon);
    const label = makeLabel(labelOf(zn), 'obj-label zone-label');
    label.position.set(x, terrain.heightAt(x, z) + 1, -z);
    group.add(label);
  }
  return group;
}

/**
 * Горизонталь: замкнутый контур по рельефу и подпись уровня. labelAngle — с какой стороны контура подпись
 * (у вложенных горизонталей — с разных сторон, чтобы подписи не наезжали друг на друга).
 */
export function buildContour(c, terrain, color, labelAngle = 0) {
  const group = new THREE.Group();
  if (c.points.length >= 2) group.add(drapedLine(c.points, c.points.length >= 3, terrain, 0.3, lineMat(color, 3)));
  if (c.points.length >= 3) {
    const [cx, cz] = labelPoint(c.points);
    const dx = Math.sin(labelAngle), dz = Math.cos(labelAngle);
    const [x, z] = c.points.reduce((a, p) => ((p[0] - cx) * dx + (p[1] - cz) * dz > (a[0] - cx) * dx + (a[1] - cz) * dz ? p : a));
    const label = makeLabel(`${c.level} ${t('м')}`, 'obj-label contour-label');
    label.element.title = c.id;
    label.position.set(x, terrain.heightAt(x, z) + 0.8, -z);
    group.add(label);
  }
  return group;
}

export function buildNote(n, anchor) {
  const group = new THREE.Group();
  const el = document.createElement('div');
  el.className = 'note-card';
  el.dataset.id = n.id;
  el.innerHTML = `<b></b><span></span>`;
  el.querySelector('b').textContent = n.id;
  el.querySelector('span').textContent = n.text || t('(пустая заметка)');
  const card = new CSS2DObject(el);
  card.center.set(0.5, 1);
  card.position.set(0, 3, 0);
  group.add(card);
  const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 3, 6).translate(0, 1.5, 0), new THREE.MeshBasicMaterial({ color: '#ffd84a' }));
  pin.userData.entId = n.id;
  group.add(pin);
  group.position.copy(anchor);
  return group;
}

/** Нарисовать подложку террейна: дороги и реки шириной width, заливка зон. */
export function paintOverlay(terrain, world, selected, hidden = null) {
  const isSel = (id) => (selected instanceof Set ? selected.has(id) : selected === id);
  const shown = (e) => !hidden || !hidden.has(e.id);
  const cv = terrain.overlayCanvas;
  const ctx = cv.getContext('2d');
  const k = cv.width / terrain.sizeX;
  const top = terrain.z0 + terrain.sizeZ;
  ctx.clearRect(0, 0, cv.width, cv.height);
  const P = ([x, z]) => [(x - terrain.x0) * k, (top - z) * k];
  const trace = (pts, close) => {
    ctx.beginPath();
    pts.forEach((p, i) => { const [cx, cy] = P(p); i ? ctx.lineTo(cx, cy) : ctx.moveTo(cx, cy); });
    if (close) ctx.closePath();
  };
  for (const zn of world.zones.filter(shown)) {
    if (zn.polygon.length < 3) continue;
    const c = ZONE_BY_ID[zn.kind]?.color ?? '#fff';
    trace(zn.polygon, true);
    ctx.globalAlpha = isSel(zn.id) ? 0.42 : zn.kind === 'area' ? 0.12 : 0.26;
    ctx.fillStyle = c;
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const p of world.paths.filter(shown)) {
    const kd = PATH_BY_ID[p.kind];
    if (previewHeights(p) || p.kind === 'ditch' || !kd?.width || p.points.length < 2) continue;
    ctx.globalAlpha = 0.92;
    if (p.widths) {
      // река разной ширины: полоса, а не линия одной толщины
      traceBand(ctx, sampleBand(p.points, p.widths, p.closed, Math.max(0.5, 2 / k)), P, k, 1);
      ctx.fillStyle = pathColor(p);
      ctx.fill();
      continue;
    }
    trace(p.points, p.closed);
    ctx.strokeStyle = pathColor(p);
    ctx.lineWidth = Math.max(1, (p.width || kd.width) * k);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  terrain.overlayTexture.needsUpdate = true;
}

/** Освободить ресурсы визуала (кроме общих материалов) и убрать DOM-подписи. */
export function disposeVisual(obj) {
  obj.traverse((o) => {
    if (o.userData.ownMaterial) o.material.dispose();
    if (o.isCSS2DObject) o.element.remove();
    if (o.geometry && !o.geometry.userData?.shared) o.geometry.dispose();
  });
}

// Общая геометрия полосы для редактора и glTF.
export function ribbonPrimitive(points, closed, width, lift, terrain, levelAcross, material, main = null, heights = null) {
  let band = sampleBand(points, Array.isArray(width) ? width : points.map(() => width), closed, 1);
  if (main) band = clipAtMouth(band, main);
  const line = band.pts;
  const profile = roadProfile(terrain, points, closed, heights);
  const liftAt = typeof lift === 'function' ? lift : () => lift;
  const pos = [];
  for (let i = 0; i < line.length; i++) {
    const half = band.w[i] / 2, up = liftAt(band.w[i]);
    let prev = line[Math.max(0, i - 1)], next = line[Math.min(line.length - 1, i + 1)];
    if (closed && i === 0) prev = line[line.length - 2];
    if (closed && i === line.length - 1) next = line[1];
    let dx = next[0] - prev[0], dz = next[1] - prev[1];
    const l = Math.hypot(dx, dz);
    if (l > 1e-6) { dx /= l; dz /= l; } else { dx = 0; dz = 1; }
    const nx = -dz, nz = dx;
    const [x, z] = line[i];
    const lx = x + nx * half, lz = z + nz * half, rx = x - nx * half, rz = z - nz * half;
    const yc = (profile?.[i] ?? terrain.heightAt(x, z)) + up;
    const flat = levelAcross || profile?.[i] != null;
    pos.push(lx, flat ? yc : terrain.heightAt(lx, lz) + up, -lz, rx, flat ? yc : terrain.heightAt(rx, rz) + up, -rz);
  }
  const n = pos.length / 3;
  const indices = [];
  for (let i = 0; i < n / 2 - 1; i++) {
    const L0 = i * 2, R0 = L0 + 1, L1 = L0 + 2, R1 = L0 + 3;
    // нормаль вверх: при взгляде сверху обход L0 → R0 → R1 против часовой
    indices.push(L0, R0, R1, L0, R1, L1);
  }
  const normals = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) normals[i * 3 + 1] = 1;
  const positions = Float32Array.from(pos);
  // ориентацию треугольников выравниваем по факту: нормаль грани должна смотреть вверх
  const idx = Uint32Array.from(indices);
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]];
    const ux = positions[b * 3] - positions[a * 3], uz = positions[b * 3 + 2] - positions[a * 3 + 2];
    const vx = positions[c * 3] - positions[a * 3], vz = positions[c * 3 + 2] - positions[a * 3 + 2];
    if (uz * vx - ux * vz < 0) { idx[t + 1] = c; idx[t + 2] = b; } // y-компонента векторного произведения
  }
  return { positions, normals, indices: idx, material };
}
