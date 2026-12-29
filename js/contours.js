// Горизонтали — инструмент рельефа: замкнутые контуры с уровнем (высотой) и переходом к окружению.
// Рельеф внутри и вокруг горизонталей вычисляется из них. Исходные высоты под ними рельеф хранит рядом с высотами
// (поле base областей readRegion/writeRegion; NaN — точка не под влиянием горизонталей), поэтому контур можно двигать,
// сжимать и удалять без следов (с точностью укрупнения сетки, см. DETAIL_TOL в js/terrain.js).
// Без DOM и Three.js — проверяется юнит-тестами (tests/unit/contours.test.js).
//
// Вложенность: горизонталь внутри другой (все её точки внутри) — дочерняя. Порядок применения — от внешних
// к внутренним; у каждой горизонтали внутри — её уровень, снаружи (или внутри, side: 'in') — полоса перехода
// шириной width. Переход «к соседней» тянет склон от горизонтали до внешней (родительской) — так работают
// промежуточные горизонтали.

import { pointInPolygon, polygonArea } from './geom.js';
import { localize } from './i18n.js';

export const TRANSITIONS = [
  { id: 'smooth', label: 'Плавный', description: 'Мягкий склон: пологий у бровки и у подошвы' }, // i18n-key
  { id: 'linear', label: 'Прямой склон', description: 'Ровный уклон по всей ширине перехода' }, // i18n-key
  { id: 'convex', label: 'Выпуклый', description: 'Пологий у горизонтали, крутой у подошвы (купол)' }, // i18n-key
  { id: 'concave', label: 'Вогнутый', description: 'Крутой у горизонтали, пологий у подошвы (осыпь)' }, // i18n-key
  { id: 'cliff', label: 'Обрыв', description: 'Отвесный край без склона' }, // i18n-key
  { id: 'neighbor', label: 'К соседней горизонтали', description: 'Склон тянется до внешней горизонтали; у промежуточных — так' }, // i18n-key
];
export const DITCH_EDGES = TRANSITIONS.filter((t) => t.id !== 'neighbor');
export const TRANSITION_BY_ID = Object.fromEntries(TRANSITIONS.map((t) => [t.id, t]));
export const SIDES = [
  { id: 'out', label: 'Снаружи', description: 'Склон снаружи: контур — бровка площадки' }, // i18n-key
  { id: 'in', label: 'Внутри', description: 'Склон внутри: контур — подошва, площадка меньше на ширину перехода' }, // i18n-key
];
/** Как распределить промежуточные горизонтали между двумя: где склон круче — там они гуще. */
export const PROFILES = [
  { id: 'even', label: 'Равномерно', description: 'Ровный склон' }, // i18n-key
  { id: 'outer', label: 'Гуще у внешней', description: 'Круче у внешней горизонтали, положе у внутренней (у холма — купол)' }, // i18n-key
  { id: 'inner', label: 'Гуще у внутренней', description: 'Круче у внутренней горизонтали, положе у внешней (у холма — вогнутый склон)' }, // i18n-key
  { id: 'middle', label: 'Гуще посередине', description: 'Положе у обеих горизонталей, круче посередине (S-образный склон)' }, // i18n-key
];
for (const list of [TRANSITIONS, SIDES, PROFILES]) localize(list); // подписи переводятся при чтении

/** Доля окружения в полосе перехода: t = 0 у горизонтали, 1 — у края полосы. */
export function falloff(type, t) {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  switch (type) {
    case 'linear': return t;
    case 'convex': return t * t;
    case 'concave': return t * (2 - t);
    case 'cliff': return 1;
    default: return t * t * (3 - 2 * t);
  }
}

const num = (v, d) => (v !== null && v !== '' && Number.isFinite(+v) ? +v : d);

export function normalizeContour(c = {}) {
  const points = (Array.isArray(c.points) ? c.points : [])
    .filter((p) => Array.isArray(p) && Number.isFinite(+p[0]) && Number.isFinite(+p[1])).map((p) => [+p[0], +p[1]]);
  const out = {
    id: String(c.id ?? 'contour_01'), name: String(c.name ?? ''), level: num(c.level, 0),
    transition: TRANSITION_BY_ID[c.transition] ? c.transition : 'smooth', width: Math.max(0, num(c.width, 6)),
    side: c.side === 'in' ? 'in' : 'out', points,
  };
  if (c.group) out.group = String(c.group);
  if (c.note) out.note = String(c.note);
  return out;
}

// ---------- геометрия ----------
function bboxOf(points) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const [x, z] of points) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z; }
  return [x0, z0, x1, z1];
}
const grow = (b, d) => [b[0] - d, b[1] - d, b[2] + d, b[3] + d];
const union = (a, b) => (a ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] : b.slice());

/** Рёбра замкнутого контура для быстрого расстояния: [ax, az, dx, dz, 1/len²] на ребро. */
function edgesOf(points) {
  const n = points.length, E = new Float64Array(n * 5);
  for (let i = 0; i < n; i++) {
    const [ax, az] = points[i], [bx, bz] = points[(i + 1) % n];
    const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
    E[i * 5] = ax; E[i * 5 + 1] = az; E[i * 5 + 2] = dx; E[i * 5 + 3] = dz; E[i * 5 + 4] = l2 > 0 ? 1 / l2 : 0;
  }
  return E;
}
function edgeDist(E, x, z) {
  let best = Infinity;
  for (let k = 0; k < E.length; k += 5) {
    const px = x - E[k], pz = z - E[k + 1];
    let t = (px * E[k + 2] + pz * E[k + 3]) * E[k + 4];
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const qx = px - t * E[k + 2], qz = pz - t * E[k + 3];
    const d = qx * qx + qz * qz;
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

/** Заливка многоугольника по строкам сетки (x = gx0 + ix·step, z = gz0 + iz·step) в пределах box (индексы). */
function scanFill(points, gx0, gz0, step, box, fill) {
  const xs = [];
  for (let iz = box[1]; iz <= box[3]; iz++) {
    const z = gz0 + iz * step;
    xs.length = 0;
    for (let i = 0, n = points.length; i < n; i++) {
      const a = points[i], b = points[(i + 1) % n];
      if ((a[1] > z) !== (b[1] > z)) xs.push(a[0] + ((z - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const ia = Math.max(box[0], Math.ceil((xs[k] - gx0) / step - 1e-9));
      const ib = Math.min(box[2], Math.floor((xs[k + 1] - gx0) / step + 1e-9));
      for (let ix = ia; ix <= ib; ix++) fill(ix, iz);
    }
  }
}

// ---------- вложенность ----------
/**
 * Деревья вложенности. nodes[i] = { c, area, bbox, parent, children }; trees — корни в порядке списка,
 * order — обход «родитель, затем дети» (у узла ord и end: его потомки — order[ord + 1 … end − 1]).
 */
export function buildForest(contours) {
  const nodes = contours.filter((c) => c.points.length >= 3).map((c) => ({ c, area: polygonArea(c.points), bbox: bboxOf(c.points), parent: null, children: [] }));
  for (const b of nodes) {
    let best = null;
    for (const a of nodes) {
      if (a === b || a.area <= b.area) continue;
      if (b.bbox[0] < a.bbox[0] || b.bbox[1] < a.bbox[1] || b.bbox[2] > a.bbox[2] || b.bbox[3] > a.bbox[3]) continue;
      if (!b.c.points.every((p) => pointInPolygon(p, a.c.points))) continue;
      if (!best || a.area < best.area) best = a;
    }
    b.parent = best;
  }
  for (const b of nodes) if (b.parent) b.parent.children.push(b);
  const trees = [];
  for (const r of nodes) {
    if (r.parent) continue;
    const order = [];
    const walk = (n) => { n.ord = order.length; order.push(n); for (const k of n.children) walk(k); n.end = order.length; };
    walk(r);
    let bbox = null;
    for (const n of order) bbox = union(bbox, grow(n.bbox, reach(n)));
    trees.push({ root: r, order, bbox });
  }
  return { nodes, trees, byId: new Map(nodes.map((n) => [n.c.id, n])) };
}

/** Тип перехода с учётом вложенности: «к соседней» без внешней горизонтали — плавный. */
export const effectiveTransition = (n) => (n.c.transition === 'neighbor' && !n.parent ? 'smooth' : n.c.transition);
function reach(n) {
  const t = effectiveTransition(n);
  return t === 'neighbor' || t === 'cliff' || n.c.side === 'in' ? 0 : n.c.width;
}

/** Соседние ли горизонтали (одна прямо внутри другой). Возвращает { outer, inner } или null. */
export function adjacentPair(contours, idA, idB) {
  const { byId } = buildForest(contours);
  const a = byId.get(idA), b = byId.get(idB);
  if (!a || !b) return null;
  if (b.parent === a) return { outer: a.c, inner: b.c };
  if (a.parent === b) return { outer: b.c, inner: a.c };
  return null;
}

// ---------- рельеф ----------
// Работа идёт в области сетки r (Terrain.readRegion): индексы точек — от её юго-западного угла.
/** Точки области r в прямоугольнике мира b = [minX, minZ, maxX, maxZ] с запасом pad: [ix0, iz0, ix1, iz1]. */
function indexBox(r, b, pad = 1) {
  const cl = (v, hi) => Math.min(hi, Math.max(0, v));
  return [
    cl(Math.floor((b[0] - r.x0) / r.cell) - pad, r.w - 1), cl(Math.floor((b[1] - r.z0) / r.cell) - pad, r.h - 1),
    cl(Math.ceil((b[2] - r.x0) / r.cell) + pad, r.w - 1), cl(Math.ceil((b[3] - r.z0) / r.cell) + pad, r.h - 1),
  ];
}
const clip = (a, b) => {
  const r = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
  return r[0] > r[2] || r[1] > r[3] ? null : r;
};

/** Применить дерево горизонталей к рабочим высотам W области r — inf отмечает точки под влиянием. */
function applyTree(tree, r, W, inf) {
  const bw = r.w, box = [0, 0, r.w - 1, r.h - 1];
  const cont = new Int16Array(r.w * r.h).fill(-1); // самая внутренняя горизонталь над точкой
  for (const n of tree.order) scanFill(n.c.points, r.x0, r.z0, r.cell, box, (ix, iz) => { cont[iz * bw + ix] = n.ord; });
  const X = (ix) => r.x0 + ix * r.cell, Z = (iz) => r.z0 + iz * r.cell;
  for (const n of tree.order) {
    n.E ??= edgesOf(n.c.points);
    const type = effectiveTransition(n), L = n.c.level;
    const width = type === 'cliff' || type === 'neighbor' ? 0 : n.c.width;
    const out = n.c.side !== 'in';
    const sb = clip(indexBox(r, grow(n.bbox, out ? width : 0)), box);
    if (sb) {
      for (let iz = sb[1]; iz <= sb[3]; iz++) {
        for (let ix = sb[0]; ix <= sb[2]; ix++) {
          const j = iz * bw + ix;
          const o = cont[j];
          if (o >= n.ord && o < n.end) {
            if (!out && width > 0) {
              const d = edgeDist(n.E, X(ix), Z(iz));
              W[j] = d < width ? L + (W[j] - L) * falloff(type, 1 - d / width) : L;
            } else W[j] = L;
            inf[j] = 1;
          } else if (out && width > 0) {
            const d = edgeDist(n.E, X(ix), Z(iz));
            if (d < width) { W[j] = L + (W[j] - L) * falloff(type, d / width); inf[j] = 1; }
          }
        }
      }
    }
    // между горизонталью и её детьми «к соседней» — склон по расстояниям до обеих
    const nk = n.children.filter((k) => k.c.transition === 'neighbor');
    if (!nk.length) continue;
    for (const k of nk) k.E ??= edgesOf(k.c.points);
    const db = clip(indexBox(r, n.bbox), box);
    if (!db) continue;
    for (let iz = db[1]; iz <= db[3]; iz++) {
      for (let ix = db[0]; ix <= db[2]; ix++) {
        const j = iz * bw + ix;
        if (cont[j] !== n.ord) continue;
        const x = X(ix), z = Z(iz);
        const dP = edgeDist(n.E, x, z);
        let dK = Infinity, LK = L;
        for (const k of nk) { const d = edgeDist(k.E, x, z); if (d < dK) { dK = d; LK = k.c.level; } }
        const s = dK + dP;
        W[j] = s > 0 ? LK + (L - LK) * (dK / s) : LK;
        inf[j] = 1;
      }
    }
  }
}

const contourKey = (c) => JSON.stringify([c.level, c.transition, c.width, c.side, c.points]);

/**
 * Пересчитать рельеф после правки горизонталей: prev — какими они были применены, next — какие сейчас.
 * Меняются только деревья, где что-то изменилось; сетка рельефа обновляется. Возвращает число изменённых
 * точек сетки или null, если пересчитывать нечего.
 */
export function applyContours(T, prev, next) {
  const pk = new Map(prev.map((c) => [c.id, contourKey(c)]));
  const changed = new Set();
  for (const c of next) if (pk.get(c.id) !== contourKey(c)) changed.add(c.id);
  const nextIds = new Set(next.map((c) => c.id));
  for (const c of prev) if (!nextIds.has(c.id)) changed.add(c.id);
  if (!changed.size) return null;
  const pf = buildForest(prev), nf = buildForest(next);
  let area = null;
  for (const f of [pf, nf]) for (const tr of f.trees) if (tr.order.some((n) => changed.has(n.c.id))) area = union(area, tr.bbox);
  // горизонталь из 1–2 точек (ещё не контур) тоже могла раньше влиять
  for (const c of prev) if (changed.has(c.id) && !pf.byId.has(c.id) && c.points.length) area = union(area, bboxOf(c.points));
  if (!area) return null;
  const r = T.readRegion({ minX: area[0], minZ: area[1], maxX: area[2], maxZ: area[3] }, { pad: 1, base: true });
  if (!r) return null;
  const H = r.heights, B = r.base ??= new Float32Array(r.w * r.h).fill(NaN);
  const W = new Float32Array(r.w * r.h), inf = new Uint8Array(r.w * r.h);
  for (let j = 0; j < W.length; j++) W[j] = Number.isNaN(B[j]) ? H[j] : B[j];
  const all = [0, 0, r.w - 1, r.h - 1];
  for (const tr of nf.trees) if (clip(indexBox(r, tr.bbox), all)) applyTree(tr, r, W, inf);
  for (let j = 0; j < W.length; j++) {
    if (inf[j]) {
      if (Number.isNaN(B[j])) B[j] = H[j];
      H[j] = Math.min(T.maxHeight, Math.max(0, W[j]));
    } else if (!Number.isNaN(B[j])) { H[j] = B[j]; B[j] = NaN; }
  }
  return T.writeRegion(r);
}

// ---------- промежуточные горизонтали ----------
/** Где между внешней (0) и внутренней (1) горизонталью лежит доля высоты u при профиле склона. */
export function profilePosition(profile, u) {
  switch (profile) {
    case 'outer': return 1 - Math.sqrt(1 - u);
    case 'inner': return Math.sqrt(u);
    case 'middle': { // обратная к smoothstep
      let lo = 0, hi = 1;
      for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (m * m * (3 - 2 * m) < u) lo = m; else hi = m; }
      return (lo + hi) / 2;
    }
    default: return u;
  }
}

/**
 * Промежуточные горизонтали между outer (снаружи) и inner (внутри): count штук, уровни — равным шагом,
 * форма — изолиния поля «доля пути от внешней к внутренней», положение — по профилю склона.
 * Возвращает [{ level, points }] от внешней к внутренней.
 */
export function intermediateContours(outer, inner, count, profile = 'even', { res } = {}) {
  const ob = bboxOf(outer.points);
  const r = res ?? Math.max(0.2, Math.max(ob[2] - ob[0], ob[3] - ob[1]) / 320);
  const gx0 = ob[0] - 2 * r, gz0 = ob[1] - 2 * r;
  const nx = Math.ceil((ob[2] - ob[0]) / r) + 5, nz = Math.ceil((ob[3] - ob[1]) / r) + 5;
  const inO = new Uint8Array(nx * nz), inI = new Uint8Array(nx * nz);
  const full = [0, 0, nx - 1, nz - 1];
  scanFill(outer.points, gx0, gz0, r, full, (ix, iz) => { inO[iz * nx + ix] = 1; });
  scanFill(inner.points, gx0, gz0, r, full, (ix, iz) => { inI[iz * nx + ix] = 1; });
  const Eo = edgesOf(outer.points), Ei = edgesOf(inner.points);
  const F = new Float32Array(nx * nz);
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      const i = iz * nx + ix, x = gx0 + ix * r, z = gz0 + iz * r;
      if (!inO[i]) F[i] = -edgeDist(Eo, x, z);
      else if (inI[i]) F[i] = 1 + edgeDist(Ei, x, z);
      else { const dO = edgeDist(Eo, x, z), dI = edgeDist(Ei, x, z); F[i] = dO + dI > 0 ? dO / (dO + dI) : 0.5; }
    }
  }
  const out = [];
  for (let i = 1; i <= count; i++) {
    const u = i / (count + 1);
    const loop = isoLoop(F, nx, nz, gx0, gz0, r, profilePosition(profile, u));
    if (!loop || loop.length < 3) continue;
    let pts = simplifyClosed(loop, Math.max(0.15, r * 0.6));
    for (let tol = r * 1.2; pts.length > 300; tol *= 1.6) pts = simplifyClosed(loop, tol);
    out.push({ level: outer.level + (inner.level - outer.level) * u, points: pts.map(([x, z]) => [Math.round(x * 100) / 100, Math.round(z * 100) / 100]) });
  }
  return out;
}

/** Самая длинная замкнутая изолиния поля F (сетка nx×nz с шагом r от gx0, gz0) на уровне v. */
function isoLoop(F, nx, nz, gx0, gz0, r, v) {
  // точки пересечения на рёбрах: id ребра → [x, z]; сегменты — пары id
  const pt = new Map();
  const adj = new Map();
  const edgePoint = (id, ia, ib, ax, az, bx, bz) => {
    if (!pt.has(id)) { const f = (v - F[ia]) / (F[ib] - F[ia]); pt.set(id, [gx0 + (ax + (bx - ax) * f) * r, gz0 + (az + (bz - az) * f) * r]); }
    return id;
  };
  const link = (a, b) => {
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a).push(b); adj.get(b).push(a);
  };
  for (let iz = 0; iz < nz - 1; iz++) {
    for (let ix = 0; ix < nx - 1; ix++) {
      const i0 = iz * nx + ix, i1 = i0 + 1, i2 = i0 + nx + 1, i3 = i0 + nx;
      const s0 = F[i0] >= v, s1 = F[i1] >= v, s2 = F[i2] >= v, s3 = F[i3] >= v;
      const code = (s0 ? 1 : 0) | (s1 ? 2 : 0) | (s2 ? 4 : 0) | (s3 ? 8 : 0);
      if (code === 0 || code === 15) continue;
      // рёбра ячейки: низ (0–1), право (1–2), верх (3–2), лево (0–3)
      const e = [];
      if (s0 !== s1) e.push(['b', edgePoint(i0 * 2, i0, i1, ix, iz, ix + 1, iz)]);
      if (s1 !== s2) e.push(['r', edgePoint(i1 * 2 + 1, i1, i2, ix + 1, iz, ix + 1, iz + 1)]);
      if (s3 !== s2) e.push(['t', edgePoint(i3 * 2, i3, i2, ix, iz + 1, ix + 1, iz + 1)]);
      if (s0 !== s3) e.push(['l', edgePoint(i0 * 2 + 1, i0, i3, ix, iz, ix, iz + 1)]);
      if (e.length === 2) link(e[0][1], e[1][1]);
      else if (e.length === 4) {
        // седло: решаем по значению в центре
        const c = (F[i0] + F[i1] + F[i2] + F[i3]) / 4 >= v;
        const id = Object.fromEntries(e);
        if (c === s0) { link(id.b, id.r); link(id.t, id.l); } else { link(id.b, id.l); link(id.r, id.t); }
      }
    }
  }
  const seen = new Set();
  let best = null;
  for (const start of adj.keys()) {
    if (seen.has(start)) continue;
    const loop = [];
    let prev = null, cur = start, closed = false;
    for (;;) {
      seen.add(cur);
      loop.push(pt.get(cur));
      const nb = adj.get(cur);
      const next = nb[0] !== prev ? nb[0] : nb[1];
      if (next == null || (next === prev && nb.length < 2)) break; // открытый конец (край сетки)
      if (next === start) { closed = loop.length > 2; break; }
      if (seen.has(next)) break;
      prev = cur; cur = next;
    }
    if (closed && (!best || loop.length > best.length)) best = loop;
  }
  return best;
}

/** Упростить замкнутую ломаную (Дуглас — Пекер) с допуском tol, м. */
export function simplifyClosed(points, tol) {
  const n = points.length;
  if (n <= 4) return points.slice();
  // делим по самой дальней от первой точки и упрощаем две половины как открытые
  let far = 0, fd = -1;
  for (let i = 1; i < n; i++) { const d = Math.hypot(points[i][0] - points[0][0], points[i][1] - points[0][1]); if (d > fd) { fd = d; far = i; } }
  const a = simplifyOpen(points.slice(0, far + 1), tol), b = simplifyOpen([...points.slice(far), points[0]], tol);
  const res = [...a.slice(0, -1), ...b.slice(0, -1)];
  return res.length >= 3 ? res : points.slice(0, 3);
}
function simplifyOpen(pts, tol) {
  if (pts.length <= 2) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    const [ax, az] = pts[s], [bx, bz] = pts[e];
    const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
    let md = -1, mi = -1;
    for (let i = s + 1; i < e; i++) {
      const px = pts[i][0] - ax, pz = pts[i][1] - az;
      const t = l2 ? Math.max(0, Math.min(1, (px * dx + pz * dz) / l2)) : 0;
      const d = Math.hypot(px - t * dx, pz - t * dz);
      if (d > md) { md = d; mi = i; }
    }
    if (md > tol) { keep[mi] = 1; stack.push([s, mi], [mi, e]); }
  }
  return pts.filter((_, i) => keep[i]);
}

// ---------- изолинии рельефа (режим «Горизонтали») ----------
/** Шаг изолиний по перепаду высот, м — как на 2D-карте. */
export function autoStep(range) {
  return range > 120 ? 20 : range > 50 ? 10 : range > 12 ? 5 : range > 4 ? 2 : range > 1.5 ? 1 : 0.5;
}

/**
 * Изолинии карты высот с шагом step: { minor, major } — массивы отрезков [x, z, h, x, z, h, …]
 * (каждая majorEvery-я линия — основная, толще). Обходит только ячейки, через которые линия проходит.
 */
export function isolineSegments(T, step, majorEvery = 5) {
  const { w: resX, h: resZ, heights: H, cell, x0, z0 } = T.readRegion(T.bounds, { step: T.cell });
  const minor = [], major = [];
  const p = [];
  for (let iz = 0; iz < resZ - 1; iz++) {
    for (let ix = 0; ix < resX - 1; ix++) {
      const i = iz * resX + ix;
      const a = H[i], b = H[i + 1], c = H[i + resX + 1], d = H[i + resX];
      const lo = Math.min(a, b, c, d), hi = Math.max(a, b, c, d);
      if (hi - lo < 1e-6) continue;
      for (let k = Math.ceil(lo / step); k * step <= hi; k++) {
        const lv = k * step;
        p.length = 0;
        const edge = (h1, h2, ax, az, bx, bz) => {
          if ((h1 < lv) !== (h2 < lv)) { const f = (lv - h1) / (h2 - h1); p.push(x0 + (ax + (bx - ax) * f) * cell, z0 + (az + (bz - az) * f) * cell); }
        };
        edge(a, b, ix, iz, ix + 1, iz);
        edge(b, c, ix + 1, iz, ix + 1, iz + 1);
        edge(c, d, ix + 1, iz + 1, ix, iz + 1);
        edge(d, a, ix, iz + 1, ix, iz);
        const out = Math.abs(k % majorEvery) === 0 ? major : minor;
        for (let q = 0; q + 3 < p.length; q += 4) out.push(p[q], p[q + 1], lv, p[q + 2], p[q + 3], lv);
      }
    }
  }
  return { minor, major };
}
