// Прогулка по уровню (Playtest): капсула игрока, гравитация, прыжок, столкновения со стенами, объектами и деревьями.
// Без DOM и Three.js — логика проверяется юнит-тестами (tests/unit/playtest.test.js).
// Координаты эскиза: x — восток, z — север, y — высота; курс (yaw) — по часовой от севера, как rotY объектов.

import { PRESET_BY_ID } from './catalog.js';
import { sampleAlong } from './geom.js';

/** Персонаж по умолчанию: «игровые» скорости, а не реальные (человек идёт 1.4 м/с). */
export const DEFAULT_CHARACTER = { height: 1.8, radius: 0.35, walk: 5, run: 8, jump: 1.2, step: 0.4, maxSlope: 45 };
/** Гравитация, м/с². Больше земной: прыжок короче и резче, как в большинстве игр. */
export const GRAVITY = 20;

const DEG = Math.PI / 180;
const WATER_LAYER = 6;
const CELL = 8; // ячейка сетки для поиска препятствий рядом, м
const SUB_DT = 1 / 120;

/**
 * Твёрдое тело объекта, как коллайдеры в импортёрах Unity и Godot: здания, блоки, пропсы, камни — по габариту,
 * деревья и фонари — ствол, колонны и башни — цилиндр; кусты и игровые маркеры (спавны, NPC, цели) — проходимы.
 * Рампа и лестница поднимаются к локальной +Z — по ним можно зайти.
 */
export function objectSolid(o) {
  const p = PRESET_BY_ID[o.preset];
  const kind = o.kind ?? p?.kind;
  const shape = p?.shape ?? 'box';
  if (kind === 'gameplay' || ['bush', 'spawn', 'flag', 'capsule'].includes(shape)) return null;
  const [w, h, d] = o.size ?? p?.size ?? [1, 1, 1];
  const [x, y, z] = o.pos;
  if (shape === 'tree' || shape === 'pine' || shape === 'lamp') {
    return { kind: 'circle', x, z, r: Math.max(0.12, Math.min(w, d) * (shape === 'lamp' ? 0.12 : 0.08)), base: y, top: y + h };
  }
  if (shape === 'cylinder' || shape === 'tower') return { kind: 'circle', x, z, r: Math.min(w, d) / 2, base: y, top: y + h };
  return { kind: 'box', x, z, hx: w / 2, hz: d / 2, rot: (o.rotY || 0) * DEG, base: y, top: y + h, ramp: shape === 'ramp' || shape === 'stairs' };
}

/** Экземпляр разброса: деревья — ствол, камни — по габариту, кусты — проходимы. */
export function scatterSolid(presetId, [x, z, , s], ground) {
  const p = PRESET_BY_ID[presetId];
  if (!p || p.shape === 'bush') return null;
  const [w, h, d] = p.size.map((v) => v * s);
  if (p.shape === 'tree' || p.shape === 'pine') return { kind: 'circle', x, z, r: Math.max(0.15, Math.min(w, d) * 0.07), base: ground, top: ground + h };
  return { kind: 'circle', x, z, r: Math.min(w, d) * 0.4, base: ground, top: ground + h };
}

/** Мир для прогулки: рельеф и твёрдые тела в сетке для быстрого поиска рядом с игроком. */
export class PlayWorld {
  constructor(world) {
    this.T = world.terrain;
    this.grid = new Map();
    const hidden = world.hiddenIds ?? new Set();
    for (const o of world.objects ?? []) if (!hidden.has(o.id)) this.add(objectSolid(o));
    for (const wl of world.walls ?? []) {
      if (hidden.has(wl.id)) continue;
      const pts = wl.points, n = pts.length;
      const segs = n > 1 ? n - 1 + (wl.closed && n > 2 ? 1 : 0) : 0;
      for (let i = 0; i < segs; i++) {
        this.add({ kind: 'seg', a: pts[i], b: pts[(i + 1) % n], half: Math.max(0.05, (wl.thickness ?? 0.3) / 2), height: wl.height ?? 3, id: wl.id });
      }
    }
    for (const [id, items] of Object.entries(world.scatter ?? {})) {
      for (const it of items) this.add(scatterSolid(id, it, this.T.heightAt(it[0], it[1])));
    }
  }

  add(s) {
    if (!s) return;
    const [x0, z0, x1, z1] = this.aabb(s);
    for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) {
      for (let cz = Math.floor(z0 / CELL); cz <= Math.floor(z1 / CELL); cz++) {
        const k = `${cx},${cz}`;
        let cell = this.grid.get(k);
        if (!cell) this.grid.set(k, (cell = []));
        cell.push(s);
      }
    }
  }

  aabb(s) {
    if (s.kind === 'circle') return [s.x - s.r, s.z - s.r, s.x + s.r, s.z + s.r];
    if (s.kind === 'seg') {
      return [Math.min(s.a[0], s.b[0]) - s.half, Math.min(s.a[1], s.b[1]) - s.half, Math.max(s.a[0], s.b[0]) + s.half, Math.max(s.a[1], s.b[1]) + s.half];
    }
    const e = Math.hypot(s.hx, s.hz);
    return [s.x - e, s.z - e, s.x + e, s.z + e];
  }

  near(x, z, r) {
    const out = new Set();
    for (let cx = Math.floor((x - r) / CELL); cx <= Math.floor((x + r) / CELL); cx++) {
      for (let cz = Math.floor((z - r) / CELL); cz <= Math.floor((z + r) / CELL); cz++) {
        for (const s of this.grid.get(`${cx},${cz}`) ?? []) out.add(s);
      }
    }
    return out;
  }

  ground(x, z) { return this.T.heightAt(x, z); }
  isWater(x, z) { return this.T.layerAt(x, z) === WATER_LAYER; }

  /** Ближайшая к (x, z) точка тела и расстояние до неё (0 — точка внутри). */
  closest(s, x, z) {
    if (s.kind === 'circle') {
      const dx = x - s.x, dz = z - s.z, d = Math.hypot(dx, dz);
      if (d <= s.r) return { x, z, d: 0, nx: d > 1e-6 ? dx / d : 1, nz: d > 1e-6 ? dz / d : 0, inside: s.r - d };
      return { x: s.x + dx / d * s.r, z: s.z + dz / d * s.r, d: d - s.r, nx: dx / d, nz: dz / d };
    }
    if (s.kind === 'seg') {
      const [ax, az] = s.a, bx = s.b[0] - ax, bz = s.b[1] - az;
      const l2 = bx * bx + bz * bz;
      const t = l2 ? Math.max(0, Math.min(1, ((x - ax) * bx + (z - az) * bz) / l2)) : 0;
      const px = ax + bx * t, pz = az + bz * t;
      const dx = x - px, dz = z - pz, d = Math.hypot(dx, dz);
      // нормаль у самой оси стены — поперёк отрезка
      const nx = d > 1e-6 ? dx / d : (l2 ? -bz / Math.sqrt(l2) : 1), nz = d > 1e-6 ? dz / d : (l2 ? bx / Math.sqrt(l2) : 0);
      if (d <= s.half) return { x, z, d: 0, nx, nz, inside: s.half - d, axis: [px, pz] };
      return { x: px + nx * s.half, z: pz + nz * s.half, d: d - s.half, nx, nz, axis: [px, pz] };
    }
    // повёрнутый бокс: в локальные координаты (lx — вправо, lz — вперёд)
    const c = Math.cos(s.rot), sn = Math.sin(s.rot);
    const dx = x - s.x, dz = z - s.z;
    const lx = dx * c - dz * sn, lz = dx * sn + dz * c;
    const qx = Math.max(-s.hx, Math.min(s.hx, lx)), qz = Math.max(-s.hz, Math.min(s.hz, lz));
    const toWorld = (ux, uz) => [ux * c + uz * sn, -ux * sn + uz * c];
    if (qx === lx && qz === lz) {
      // внутри: выталкивать к ближайшей грани
      const ex = s.hx - Math.abs(lx), ez = s.hz - Math.abs(lz);
      const [nx, nz] = ex < ez ? toWorld(Math.sign(lx) || 1, 0) : toWorld(0, Math.sign(lz) || 1);
      return { x, z, d: 0, nx, nz, inside: Math.min(ex, ez), lz };
    }
    const [wx, wz] = toWorld(qx, qz);
    const ox = dx - wx, oz = dz - wz, d = Math.hypot(ox, oz);
    return { x: s.x + wx, z: s.z + wz, d, nx: ox / d, nz: oz / d, lz: qz };
  }

  /** Верх тела в точке касания (у рампы растёт к локальной +Z, у стены — рельеф под ней плюс высота). */
  topAt(s, hit) {
    if (s.kind === 'seg') return this.T.heightAt(hit.axis[0], hit.axis[1]) + s.height;
    if (s.kind === 'box' && s.ramp) return s.base + (s.top - s.base) * Math.max(0, Math.min(1, (hit.lz + s.hz) / (2 * s.hz)));
    return s.top;
  }

  baseAt(s, hit) { return s.kind === 'seg' ? this.T.heightAt(hit.axis[0], hit.axis[1]) - 1 : s.base; }

  /** Высота того, на что можно встать в точке: рельеф или верх тела не выше feet + step. */
  surface(x, z, feet, step) {
    let g = this.T.heightAt(x, z);
    for (const s of this.near(x, z, 0.5)) {
      const hit = this.closest(s, x, z);
      if (hit.d > 0) continue;
      const top = this.topAt(s, hit);
      if (top > g && top <= feet + step) g = top;
    }
    return g;
  }

  /** Самая высокая поверхность в точке — без учёта роста игрока (для щупа уступов впереди). */
  heightAt(x, z) {
    let g = this.T.heightAt(x, z);
    for (const s of this.near(x, z, 0.5)) {
      const hit = this.closest(s, x, z);
      if (hit.d === 0) g = Math.max(g, this.topAt(s, hit));
    }
    return g;
  }
}

/** Игрок-капсула: шаг физики, щуп уступа впереди. */
export class Walker {
  constructor(pw, char = {}, { x, z, yaw = 0, y } = {}) {
    this.pw = pw;
    this.c = { ...DEFAULT_CHARACTER, ...char };
    this.yaw = yaw;
    this.pitch = 0;
    this.reset(x, z, yaw, y);
  }

  /** В точку (x, z); y — высота старта (например, спавн на платформе), иначе — на земле. */
  reset(x, z, yaw = this.yaw, y = null) {
    this.x = x; this.z = z; this.yaw = yaw; this.pitch = 0;
    this.y = this.pw.surface(x, z, y ?? this.pw.ground(x, z), this.c.step);
    this.vy = 0;
    this.onGround = true;
    this.dist = 0;
    this.speed = 0;
    this.inWater = false;
  }

  /** input: { fwd, right } от −1 до 1, run, jump (нажат в этом кадре). */
  step(dt, input = {}) {
    let jump = !!input.jump;
    const n = Math.max(1, Math.ceil(dt / SUB_DT));
    const x0 = this.x, z0 = this.z;
    for (let i = 0; i < n; i++) { this.sub(dt / n, input, jump); jump = false; }
    this.speed = dt > 0 ? Math.hypot(this.x - x0, this.z - z0) / dt : 0;
  }

  sub(dt, { fwd = 0, right = 0, run = false }, jump) {
    const { c, pw } = this;
    this.inWater = pw.isWater(this.x, this.z);
    const speed = (run ? c.run : c.walk) * (this.inWater ? 0.5 : 1);
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    let dx = fwd * sy + right * cy, dz = fwd * cy - right * sy;
    const len = Math.hypot(dx, dz);
    if (len > 1) { dx /= len; dz /= len; }
    let vx = dx * speed, vz = dz * speed;

    // по рельефу круче maxSlope вверх не идём (вниз и поперёк — можно)
    if (this.onGround && (vx || vz)) {
      const e = 0.5, T = pw.T;
      const gx = (T.heightAt(this.x + e, this.z) - T.heightAt(this.x - e, this.z)) / (2 * e);
      const gz = (T.heightAt(this.x, this.z + e) - T.heightAt(this.x, this.z - e)) / (2 * e);
      const g = Math.hypot(gx, gz);
      if (g > Math.tan(c.maxSlope * DEG) && this.y <= T.heightAt(this.x, this.z) + 0.05) {
        const up = (vx * gx + vz * gz) / g;
        if (up > 0) { vx -= (gx / g) * up; vz -= (gz / g) * up; }
      }
    }

    let nx = this.x + vx * dt, nz = this.z + vz * dt;
    // столкновения: выталкиваем из всего, что выше ступеньки и не над головой; скольжение вдоль стен выходит само
    for (let it = 0; it < 4; it++) {
      let pushed = false;
      for (const s of pw.near(nx, nz, c.radius + 0.5)) {
        const hit = pw.closest(s, nx, nz);
        if (hit.d >= c.radius) continue;
        if (pw.topAt(s, hit) <= this.y + c.step + 1e-3 || pw.baseAt(s, hit) >= this.y + c.height) continue;
        const depth = hit.d > 0 ? c.radius - hit.d : c.radius + hit.inside;
        nx += hit.nx * depth; nz += hit.nz * depth;
        pushed = true;
      }
      if (!pushed) break;
    }
    const b = pw.T.bounds;
    nx = Math.max(b.minX + c.radius, Math.min(b.maxX - c.radius, nx));
    nz = Math.max(b.minZ + c.radius, Math.min(b.maxZ - c.radius, nz));
    this.dist += Math.hypot(nx - this.x, nz - this.z);
    this.x = nx; this.z = nz;

    // вертикаль: прыжок, гравитация, приземление, «прилипание» к земле на спуске
    if (jump && this.onGround) { this.vy = Math.sqrt(2 * GRAVITY * c.jump); this.onGround = false; }
    this.vy -= GRAVITY * dt;
    const ny = this.y + this.vy * dt;
    const ground = pw.surface(this.x, this.z, this.y, c.step);
    if (ny <= ground) { this.y = ground; this.vy = 0; this.onGround = true; }
    else if (this.onGround && this.vy <= 0 && this.y - ground <= c.step) { this.y = ground; this.vy = 0; }
    else { this.y = ny; this.onGround = false; }
  }

  /**
   * Уступ впереди по курсу: где поверхность резко поднимается выше ступеньки (стена, ящик, обрыв, крутой склон).
   * Возвращает { dist, height, reachable } или null, если впереди на maxDist метров ровно.
   */
  probeLedge(maxDist = 4) {
    const { c, pw } = this;
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    const ds = 0.1, tanMax = Math.tan(c.maxSlope * DEG);
    let prev = pw.heightAt(this.x + fx * c.radius, this.z + fz * c.radius);
    let run = null;
    const result = (top) => {
      const height = top - this.y;
      return { dist: Math.max(0, run.d - ds), height, reachable: height <= c.jump + 1e-6 };
    };
    for (let d = ds; d <= maxDist + 1e-9; d += ds) {
      const top = pw.heightAt(this.x + fx * (c.radius + d), this.z + fz * (c.radius + d));
      const rise = top - prev;
      if (rise > 1e-3 && rise / ds > tanMax) run ??= { d, from: prev };
      else if (run) {
        if (prev - run.from > c.step) return result(prev);
        run = null;
      }
      prev = top;
    }
    if (run && prev - run.from > c.step) return result(prev);
    return null;
  }
}

/** Длина маршрута по земле (с подъёмами и спусками), м. */
export function routeLength3D(terrain, points) {
  const s = sampleAlong(points, false, 1);
  let len = 0;
  for (let i = 1; i < s.length; i++) {
    const dy = terrain.heightAt(s[i][0], s[i][1]) - terrain.heightAt(s[i - 1][0], s[i - 1][1]);
    len += Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1], dy);
  }
  return len;
}

/** Секунды → «м:сс». */
export function formatTime(sec) {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
