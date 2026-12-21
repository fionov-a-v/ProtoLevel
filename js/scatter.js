import * as THREE from 'three';
import { PRESETS, PRESET_BY_ID } from './catalog.js';
import { shapeParts } from './objects.js';
import { distToPolyline } from './geom.js';
import { bandDist } from './rivers.js';

// Разброс кистью: тысячи деревьев/кустов/камней без отдельных id.
// world.scatter = { [presetId]: [[x, z, rotY, scale], ...] } — y всегда берётся из рельефа.

export const SCATTER_PRESETS = PRESETS.filter((p) => p.kind === 'vegetation' || p.kind === 'rock');
export const SCATTER_IDS = new Set(SCATTER_PRESETS.map((p) => p.id));

const ROAD_LAYERS = new Set([4, 6]); // дорога, вода
const DEG = Math.PI / 180;

/** Масштаб экземпляра, при котором высота пресета будет h метров. */
export function heightToScale(presetId, h) {
  const p = PRESET_BY_ID[presetId];
  return p && p.size[1] > 0 ? Math.max(0.05, h / p.size[1]) : 1;
}

/** Диапазон высот пресета по умолчанию: высота пресета ±25 %. */
export function defaultHeightRange(presetId) {
  const h = PRESET_BY_ID[presetId]?.size[1] ?? 1;
  return [Math.round(h * 0.75 * 10) / 10, Math.round(h * 1.25 * 10) / 10];
}

/** Радиус «пятна» экземпляра: насколько близко к нему можно сажать следующий. */
export function footprint(presetId, s = 1) {
  const p = PRESET_BY_ID[presetId];
  return p ? Math.max(p.size[0], p.size[2]) * 0.4 * s : 1;
}

export function normalizeScatter(sc) {
  const out = {};
  if (!sc || typeof sc !== 'object') return out;
  for (const [id, list] of Object.entries(sc)) {
    if (!SCATTER_IDS.has(id) || !Array.isArray(list)) continue;
    const items = [];
    for (const it of list) {
      if (!Array.isArray(it) || it.length < 2) continue;
      const [x, z, r = 0, s = 1] = it.map(Number);
      if ([x, z, r, s].every(Number.isFinite)) items.push([x, z, r, s > 0 ? s : 1]);
    }
    if (items.length) out[id] = items;
  }
  return out;
}

export function scatterCount(sc) {
  let n = 0;
  for (const list of Object.values(sc ?? {})) n += list.length;
  return n;
}

function slopeDeg(terrain, x, z) {
  const d = Math.max(0.5, terrain.cell);
  const gx = (terrain.heightAt(x + d, z) - terrain.heightAt(x - d, z)) / (2 * d);
  const gz = (terrain.heightAt(x, z + d) - terrain.heightAt(x, z - d)) / (2 * d);
  return Math.atan(Math.hypot(gx, gz)) / DEG;
}

const r2 = (v) => Math.round(v * 100) / 100;

/**
 * Один «мазок» кисти разброса в точке (cx, cz). Досаживает до заданной плотности, не сажает слишком близко.
 * opts: { presets: [id], radius, density (шт. на 100 м²), sizeVar (0..0.5), avoidRoads, maxSlope (° или 0),
 *         heights: { [id]: [мин, макс] } — высота экземпляра в метрах (вместо sizeVar) }
 * Возвращает Set затронутых пресетов.
 */
export function scatterDab(world, cx, cz, opts, rnd = Math.random) {
  const touched = new Set();
  const T = world.terrain;
  const ids = opts.presets.filter((id) => SCATTER_IDS.has(id));
  if (!ids.length) return touched;
  const R = opts.radius;
  const sc = (world.scatter ??= {});

  // соседи в круге (по всем пресетам — разные породы тоже не налезают друг на друга)
  const near = [];
  const reach = R + 6;
  for (const [id, list] of Object.entries(sc)) {
    for (const it of list) {
      const dx = it[0] - cx, dz = it[1] - cz;
      if (dx * dx + dz * dz <= reach * reach) near.push([it[0], it[1], footprint(id, it[3])]);
    }
  }
  const inCircle = near.filter(([x, z]) => (x - cx) ** 2 + (z - cz) ** 2 <= R * R).length;
  const target = Math.round((opts.density * Math.PI * R * R) / 100);
  let need = target - inCircle;
  if (need <= 0) return touched;

  const roads = opts.avoidRoads ? world.paths.filter((p) => (p.kind === 'road' || p.kind === 'river') && p.points.length >= 2) : [];
  const tries = need * 12;
  for (let t = 0; t < tries && need > 0; t++) {
    const a = rnd() * Math.PI * 2, d = Math.sqrt(rnd()) * R;
    const x = cx + Math.cos(a) * d, z = cz + Math.sin(a) * d;
    if (!T.contains(x, z)) continue;
    const id = ids[Math.floor(rnd() * ids.length)];
    const hr = opts.heights?.[id];
    const s = hr ? heightToScale(id, hr[0] + rnd() * (hr[1] - hr[0])) : 1 + (rnd() * 2 - 1) * (opts.sizeVar ?? 0);
    const fp = footprint(id, s);
    if (near.some(([nx, nz, nf]) => (nx - x) ** 2 + (nz - z) ** 2 < (fp + nf) ** 2 * 0.64)) continue;
    if (opts.avoidRoads) {
      if (ROAD_LAYERS.has(T.layerAt(x, z))) continue;
      if (roads.some((p) => (p.width > 0 ? bandDist(p, x, z) : distToPolyline([x, z], p.points, p.closed) - 1) < fp)) continue;
    }
    if (opts.maxSlope && slopeDeg(T, x, z) > opts.maxSlope) continue;
    (sc[id] ??= []).push([r2(x), r2(z), Math.round(rnd() * 360), r2(s)]);
    near.push([x, z, fp]);
    touched.add(id);
    need--;
  }
  return touched;
}

/** Стереть экземпляры в круге (только перечисленные пресеты; пустой список — все). */
export function eraseDab(world, cx, cz, radius, presets) {
  const touched = new Set();
  const sc = world.scatter ?? {};
  const only = presets?.length ? new Set(presets) : null;
  for (const [id, list] of Object.entries(sc)) {
    if (only && !only.has(id)) continue;
    const keep = list.filter((it) => (it[0] - cx) ** 2 + (it[1] - cz) ** 2 > radius * radius);
    if (keep.length !== list.length) {
      touched.add(id);
      if (keep.length) sc[id] = keep; else delete sc[id];
    }
  }
  return touched;
}

/** Убрать экземпляры, оказавшиеся за краем карты (после правки рельефа/импорта). */
export function clipScatter(world) {
  const T = world.terrain;
  for (const [id, list] of Object.entries(world.scatter ?? {})) {
    const keep = list.filter((it) => T.contains(it[0], it[1]));
    if (keep.length) world.scatter[id] = keep; else delete world.scatter[id];
  }
}

// ---------- 3D: InstancedMesh на каждую часть формы пресета ----------

const partCache = new Map();
const matCache = new Map();
function parts(id) {
  if (!partCache.has(id)) partCache.set(id, shapeParts(id));
  return partCache.get(id);
}
function mat(color) {
  if (!matCache.has(color)) matCache.set(color, new THREE.MeshLambertMaterial({ color, flatShading: true }));
  return matCache.get(color);
}

export class ScatterView {
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.name = 'scatter';
    scene.add(this.group);
    this.meshes = new Map(); // presetId → InstancedMesh[]
  }

  /** Перестроить экземпляры (все или только перечисленные пресеты). */
  rebuild(world, ids = null) {
    const sc = world.scatter ?? {};
    const list = ids ? [...ids] : [...new Set([...Object.keys(sc), ...this.meshes.keys()])];
    for (const id of list) this.rebuildOne(world, id, sc[id] ?? []);
  }

  rebuildOne(world, id, items) {
    const old = this.meshes.get(id);
    if (old && old[0].instanceMatrix.count < items.length) { this.drop(id); }
    let meshes = this.meshes.get(id);
    if (!items.length) { this.drop(id); return; }
    if (!meshes) {
      const cap = Math.max(64, Math.ceil(items.length * 1.5));
      meshes = parts(id).map(([geo, color]) => {
        const m = new THREE.InstancedMesh(geo, mat(color), cap);
        m.frustumCulled = false;
        m.raycast = () => {}; // экземпляры разброса не выделяются кликом
        this.group.add(m);
        return m;
      });
      this.meshes.set(id, meshes);
    }
    const p = PRESET_BY_ID[id];
    const T = world.terrain;
    const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), pos = new THREE.Vector3(), scl = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    items.forEach(([x, z, r, s], i) => {
      pos.set(x, T.heightAt(x, z), -z);
      q.setFromAxisAngle(up, -r * DEG);
      scl.set(p.size[0] * s, p.size[1] * s, p.size[2] * s);
      mtx.compose(pos, q, scl);
      for (const m of meshes) m.setMatrixAt(i, mtx);
    });
    for (const m of meshes) { m.count = items.length; m.instanceMatrix.needsUpdate = true; }
  }

  drop(id) {
    for (const m of this.meshes.get(id) ?? []) { this.group.remove(m); m.dispose(); }
    this.meshes.delete(id);
  }

  clear() { for (const id of [...this.meshes.keys()]) this.drop(id); }
}
