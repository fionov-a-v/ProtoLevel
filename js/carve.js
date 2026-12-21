import { sampleAlong } from './geom.js';

// Врезка дорог и рек в рельеф: продольный профиль без резких перепадов и с ограниченным уклоном,
// поперёк дороги — ровно, плавные откосы до исходного рельефа. Река — русло, вода течёт по порядку точек.

/** Наибольший допустимый продольный уклон (доля: 0.08 = 8 %). */
export const MAX_GRADE = { asphalt: 0.08, gravel: 0.12, dirt: 0.15, trail: 0.3 };

export function gradeLimit(p) {
  return p.kind === 'road' ? MAX_GRADE[p.surface] ?? MAX_GRADE.dirt : 1;
}

export const riverDepth = (width) => Math.max(1, width * 0.25);

/** Продольный профиль: точки вдоль пути через ~1 м, длина от начала и высота рельефа. */
function profileOf(terrain, points, closed) {
  const pts = sampleAlong(points, closed, Math.max(0.5, terrain.cell));
  const s = [0];
  for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return { pts, s, h: pts.map(([x, z]) => terrain.heightAt(x, z)) };
}

function smooth(h, s, window) {
  const out = new Array(h.length);
  let a = 0, b = 0, sum = 0;
  for (let i = 0; i < h.length; i++) {
    while (b < h.length && s[b] - s[i] <= window) sum += h[b++];
    while (s[i] - s[a] > window) sum -= h[a++];
    out[i] = sum / (b - a);
  }
  return out;
}

/** Ограничить уклон между соседними точками профиля (несколько проходов вперёд-назад). */
function limitGrade(h, s, g) {
  for (let pass = 0; pass < 6; pass++) {
    let changed = false;
    for (let i = 1; i < h.length; i++) {
      const d = (s[i] - s[i - 1]) * g;
      const v = Math.min(h[i - 1] + d, Math.max(h[i - 1] - d, h[i]));
      if (Math.abs(v - h[i]) > 1e-4) { h[i] = v; changed = true; }
    }
    for (let i = h.length - 2; i >= 0; i--) {
      const d = (s[i + 1] - s[i]) * g;
      const v = Math.min(h[i + 1] + d, Math.max(h[i + 1] - d, h[i]));
      if (Math.abs(v - h[i]) > 1e-4) { h[i] = v; changed = true; }
    }
    if (!changed) break;
  }
  return h;
}

/** Максимальный уклон пути по текущему рельефу (сглаживание 5 м), доля. */
export function maxGrade(terrain, points, closed) {
  if (points.length < 2) return 0;
  const { s, h } = profileOf(terrain, points, closed);
  const hs = smooth(h, s, 2.5);
  let g = 0;
  const span = 5;
  for (let i = 0, j = 0; i < hs.length; i++) {
    while (j < hs.length - 1 && s[j] - s[i] < span) j++;
    if (s[j] - s[i] >= span * 0.8) g = Math.max(g, Math.abs(hs[j] - hs[i]) / (s[j] - s[i]));
  }
  return g;
}

const smoothstep = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/**
 * Врезать путь (дорогу или реку) в рельеф (сетка рельефа обновляется).
 * Возвращает { changed: число изменённых точек сетки, grade: итоговый макс. уклон }.
 */
export function carvePath(terrain, p) {
  const isRiver = p.kind === 'river';
  const width = Math.max(1, p.width || (isRiver ? 6 : 4));
  const half = width / 2;
  const shoulder = Math.max(3, width * 0.75);
  const { pts, s, h } = profileOf(terrain, p.points, p.closed);
  if (pts.length < 2) return { changed: 0, grade: 0 };

  // продольный профиль
  let prof = smooth(h, s, isRiver ? 10 : 6);
  if (isRiver) {
    // вода течёт по порядку точек: уровень не растёт
    for (let i = 1; i < prof.length; i++) prof[i] = Math.min(prof[i], prof[i - 1]);
  } else {
    prof = limitGrade(prof, s, gradeLimit(p));
  }
  const depth = isRiver ? riverDepth(width) : 0;

  // для каждой точки сетки рядом с путём — ближайшая точка профиля
  const reach = half + shoulder;
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const [x, z] of pts) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
  const r = terrain.readRegion({ minX: minX - reach, minZ: minZ - reach, maxX: maxX + reach, maxZ: maxZ + reach });
  if (!r) return { changed: 0, grade: 0 };
  const { w: resX, h: resZ, cell, x0, z0, heights } = r; // точки области вокруг пути
  const best = new Map(); // индекс точки области → [расстояние, длина вдоль пути]
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
    const ix0 = Math.max(0, Math.floor((Math.min(ax, bx) - reach - x0) / cell));
    const ix1 = Math.min(resX - 1, Math.ceil((Math.max(ax, bx) + reach - x0) / cell));
    const iz0 = Math.max(0, Math.floor((Math.min(az, bz) - reach - z0) / cell));
    const iz1 = Math.min(resZ - 1, Math.ceil((Math.max(az, bz) + reach - z0) / cell));
    for (let iz = iz0; iz <= iz1; iz++) {
      const z = z0 + iz * cell;
      for (let ix = ix0; ix <= ix1; ix++) {
        const x = x0 + ix * cell;
        let t = l2 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
        t = Math.max(0, Math.min(1, t));
        const d = Math.hypot(x - (ax + dx * t), z - (az + dz * t));
        if (d > reach) continue;
        const k = iz * resX + ix;
        const prev = best.get(k);
        if (!prev || d < prev[0]) best.set(k, [d, i + t]);
      }
    }
  }

  let changed = 0;
  for (const [k, [d, u]] of best) {
    const i = Math.min(prof.length - 2, Math.floor(u));
    const level = prof[i] + (prof[i + 1] - prof[i]) * (u - i);
    let target, w;
    if (d <= half) {
      // дорога — ровное полотно; река — русло-«корыто», глубже к середине
      target = isRiver ? level - depth * (1 - (d / half) ** 2) : level;
      w = 1;
    } else {
      target = level;
      w = 1 - smoothstep((d - half) / shoulder);
    }
    const nh = heights[k] + (target - heights[k]) * w;
    if (Math.abs(nh - heights[k]) > 1e-3) { heights[k] = Math.max(0, Math.min(terrain.maxHeight, nh)); changed++; }
  }
  if (changed) terrain.writeRegion(r);
  return { changed, grade: isRiver ? 0 : maxGrade(terrain, p.points, p.closed) };
}
