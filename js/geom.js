// Геометрия на плоскости XZ (мировые координаты: x — восток, z — север).
import { t } from './i18n.js';

export const r2 = (v) => Math.round(v * 100) / 100;
export const r1 = (v) => Math.round(v * 10) / 10;

export function segmentsOf(points, closed) {
  const segs = [];
  for (let i = 0; i < points.length - 1; i++) segs.push([points[i], points[i + 1]]);
  if (closed && points.length > 2) segs.push([points[points.length - 1], points[0]]);
  return segs;
}

export function polylineLength(points, closed = false) {
  return segmentsOf(points, closed).reduce((s, [a, b]) => s + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);
}

/** Плотная выборка точек вдоль ломаной с шагом step (для драпировки по рельефу). */
export function sampleAlong(points, closed, step = 1) {
  const out = [];
  for (const [a, b] of segmentsOf(points, closed)) {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(len / step));
    for (let k = 0; k < n; k++) out.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
  }
  const last = closed && points.length > 2 ? points[0] : points[points.length - 1];
  if (last) out.push([last[0], last[1]]);
  return out;
}

export function distToSegment(p, a, b) {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz;
  let t = l2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dz * t));
}

export function distToPolyline(p, points, closed) {
  let d = Infinity;
  for (const [a, b] of segmentsOf(points, closed)) d = Math.min(d, distToSegment(p, a, b));
  if (points.length === 1) d = Math.hypot(p[0] - points[0][0], p[1] - points[0][1]);
  return d;
}

export function pointInPolygon(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i], [xj, zj] = poly[j];
    if ((zi > p[1]) !== (zj > p[1]) && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

export function polygonArea(poly) {
  let s = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) s += (poly[j][0] + poly[i][0]) * (poly[j][1] - poly[i][1]);
  return Math.abs(s / 2);
}

export function centroid(points) {
  if (!points.length) return [0, 0];
  let x = 0, z = 0;
  for (const p of points) { x += p[0]; z += p[1]; }
  return [x / points.length, z / points.length];
}

/** Точка «внутри» полигона для подписи: центроид, если он внутри, иначе ближайшая к нему вершина-середина. */
export function labelPoint(poly) {
  const c = centroid(poly);
  if (poly.length < 3 || pointInPolygon(c, poly)) return c;
  let best = poly[0], bd = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const d = Math.hypot(m[0] - c[0], m[1] - c[1]);
    if (d < bd) { bd = d; best = m; }
  }
  return best;
}

const DIRS = ['север', 'северо-восток', 'восток', 'юго-восток', 'юг', 'юго-запад', 'запад', 'северо-запад']; // i18n-key
/** Название направления по углу rotY (0 = север, 90 = восток). */
export function dirName(deg) { return t(DIRS[Math.round((((deg % 360) + 360) % 360) / 45) % 8]); }
/** Направление вектора (dx на восток, dz на север). */
export function vecDirName(dx, dz) { return dirName(Math.atan2(dx, dz) * 180 / Math.PI); }

const SECTORS = [
  ['юго-запад', 'юг', 'юго-восток'], // i18n-key
  ['запад', 'центр', 'восток'], // i18n-key
  ['северо-запад', 'север', 'северо-восток'], // i18n-key
];
/** Сектор карты 3×3 для точки; b — границы террейна { minX, minZ, maxX, maxZ }. */
export function sectorName(x, z, b) {
  const c = Math.min(2, Math.max(0, Math.floor(((x - b.minX) / (b.maxX - b.minX)) * 3)));
  const r = Math.min(2, Math.max(0, Math.floor(((z - b.minZ) / (b.maxZ - b.minZ)) * 3)));
  return t(SECTORS[r][c]);
}

/** Высоты в отсчётах sampleAlong/sampleBand. null оставляет обычную драпировку по земле. */
export function roadProfile(terrain, points, closed, heights, step = 1) {
  if (!heights) return null;
  const levels = points.map(([x, z], i) => heights[i] ?? terrain.heightAt(x, z));
  const result = [];
  segmentsOf(points, closed).forEach(([a, b], i) => {
    const j = (i + 1) % points.length;
    const fixed = heights[i] != null || heights[j] != null;
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let k = 0; k < n; k++) result.push(fixed ? levels[i] + (levels[j] - levels[i]) * k / n : null);
  });
  const last = closed && points.length > 2 ? 0 : points.length - 1;
  result.push(heights[last] ?? null);
  return result;
}
