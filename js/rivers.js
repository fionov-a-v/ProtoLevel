// Реки: ширина в каждой точке и притоки.
//
// Ширина. У реки может быть widths — ширина в каждой точке (столько же чисел, сколько точек). Между точками
// ширина меняется плавно: w = wa + (wb − wa) · smoothstep(t), t — доля отрезка. width — наибольшая из widths
// (её видят программы, которые не знают про widths). Без widths ширина везде width.
//
// Притоки. joins — id реки, в которую впадает эта: её последняя точка лежит на оси той реки. Конец притока
// следует за главной рекой, когда ту двигают; при врезке приток выходит к уровню воды главной реки.

/** Самая узкая река (ручей), м. */
export const MIN_RIVER_WIDTH = 0.5;
/** Наибольшая глубина русла, м: широкая река — не глубже. */
export const MAX_RIVER_DEPTH = 3;
/** Глубина русла врезанной реки шириной width: четверть ширины, от 1 до MAX_RIVER_DEPTH м. */
export const riverDepth = (width) => Math.min(MAX_RIVER_DEPTH, Math.max(1, width * 0.25));
/** Гладь воды в русле — ниже бровки берега на столько, м. */
export const WATER_FREEBOARD = 0.2;
/** Высота глади над дном врезанного русла. */
export const waterLift = (width) => riverDepth(width) - WATER_FREEBOARD;

const smoothstep = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** Ширина в каждой точке пути: widths или одна width на все точки. */
export function widthsOf(p) {
  return Array.isArray(p.widths) && p.widths.length === p.points.length ? p.widths : p.points.map(() => p.width);
}

/**
 * Линии врезанных дорог и рек мира: id → { kind, points, widths, closed, joins, surface } — запомнить до правки
 * (см. recarveEdited в carve.js).
 */
export function carvedBeds(world) {
  const out = new Map();
  for (const p of world.paths) {
    if ((p.kind !== 'river' && p.kind !== 'road') || !p.carved || p.points.length < 2) continue;
    out.set(p.id, {
      kind: p.kind, points: p.points.map((q) => [...q]), widths: [...widthsOf(p)], closed: !!p.closed, joins: p.joins ?? null,
      ...(p.kind === 'road' ? { surface: p.surface, maxGradePermille: p.maxGradePermille, heights: p.heights?.slice() } : {}),
    });
  }
  return out;
}

/** Ширина на отрезке seg (от точки seg к следующей) в доле t. */
export function widthOn(ws, seg, t) {
  const a = ws[seg], b = ws[(seg + 1) % ws.length];
  return a + (b - a) * smoothstep(t);
}

/**
 * Плотная выборка вдоль оси: точки pts, ширина w и длина от начала s. Каждый отрезок делится на ceil(len / step)
 * равных частей — так же режут полосу импортёры Unity и Godot.
 */
export function sampleBand(points, widths, closed, step = 1) {
  const pts = [], w = [], s = [];
  const n = points.length;
  const segs = closed && n > 2 ? n : n - 1;
  let len = 0;
  for (let i = 0; i < segs; i++) {
    const a = points[i], b = points[(i + 1) % n];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const k = Math.max(1, Math.ceil(L / step));
    for (let j = 0; j < k; j++) {
      pts.push([a[0] + (b[0] - a[0]) * j / k, a[1] + (b[1] - a[1]) * j / k]);
      w.push(widthOn(widths, i, j / k));
      s.push(len + L * j / k);
    }
    len += L;
  }
  const last = closed && n > 2 ? 0 : n - 1;
  if (n) { pts.push([points[last][0], points[last][1]]); w.push(widths[last]); s.push(len); }
  return { pts, w, s };
}

/** Ближайшая точка оси пути к (x, z): { d, seg, t, x, z }. */
export function nearestOnAxis(points, closed, x, z) {
  const n = points.length, segs = closed && n > 2 ? n : n - 1;
  let bd = Infinity, bs = 0, bt = 0, bx = points[0]?.[0] ?? 0, bz = points[0]?.[1] ?? 0;
  for (let i = 0; i < segs; i++) {
    const a = points[i], b = points[i + 1 < n ? i + 1 : 0];
    const dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz;
    let t = l2 ? ((x - a[0]) * dx + (z - a[1]) * dz) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = a[0] + dx * t, pz = a[1] + dz * t, d2 = (x - px) ** 2 + (z - pz) ** 2;
    if (d2 < bd) { bd = d2; bs = i; bt = t; bx = px; bz = pz; }
  }
  return { d: n === 1 ? Math.hypot(x - bx, z - bz) : Math.sqrt(bd), seg: bs, t: bt, x: bx, z: bz };
}

/** Ближайшая точка оси пути p и ширина там: { d, seg, t, x, z, w }. */
export function nearestOnPath(p, x, z) {
  const r = nearestOnAxis(p.points, p.closed, x, z);
  r.w = p.points.length > 1 && Array.isArray(p.widths) && p.widths.length === p.points.length ? widthOn(p.widths, r.seg, r.t) : p.width;
  return r;
}

/** Расстояние от (x, z) до края полосы пути (внутри полосы — отрицательное). */
export function bandDist(p, x, z) {
  const r = nearestOnPath(p, x, z);
  return r.d - r.w / 2;
}

/**
 * Ширины для новой ломаной newPoints, когда точек стало больше или меньше: у каждой новой точки — ширина старой
 * реки в ближайшем месте оси. Точка, оставшаяся на месте, сохраняет свою ширину.
 */
export function remapWidths(oldPoints, oldWidths, closed, newPoints) {
  if (oldPoints.length < 2) return newPoints.map(() => oldWidths[0]);
  return newPoints.map(([x, z]) => {
    const r = nearestOnAxis(oldPoints, closed, x, z);
    return Math.round(widthOn(oldWidths, r.seg, r.t) * 100) / 100;
  });
}

/**
 * Привести ширины реки в порядок: числа не меньше MIN_RIVER_WIDTH, столько же, сколько точек.
 * Все одинаковые — widths не нужен. Возвращает { width, widths } (widths — массив или null).
 */
export function tidyWidths(widths, count, fallback) {
  if (!Array.isArray(widths) || widths.length !== count || !count) return { width: fallback, widths: null };
  const ws = widths.map((v) => Math.max(MIN_RIVER_WIDTH, Math.round((Number.isFinite(+v) ? +v : fallback) * 100) / 100));
  const max = Math.max(...ws);
  return ws.every((v) => v === ws[0]) ? { width: ws[0], widths: null } : { width: max, widths: ws };
}

/** Задать ширину реки в точке i (остальные точки сохраняют свою). */
export function setWidthAt(p, i, w) {
  const ws = widthsOf(p).slice();
  ws[i] = w;
  const r = tidyWidths(ws, p.points.length, p.width);
  p.width = r.width;
  if (r.widths) p.widths = r.widths; else delete p.widths;
}

/** Ширина всей реки: наибольшая становится w, остальные — в той же пропорции. */
export function scaleWidths(p, w) {
  if (!p.widths || !(p.width > 0)) { p.width = w; delete p.widths; return; }
  const k = w / p.width;
  const r = tidyWidths(p.widths.map((v) => v * k), p.points.length, w);
  p.width = r.width;
  if (r.widths) p.widths = r.widths; else delete p.widths;
}

/** После смены числа точек реки (вставка, удаление, правка списком): ширины перенести на новые точки. */
export function keepWidths(p, oldPoints) {
  // При вставке, удалении и продлении высота остаётся у прежней вершины.
  if (p.heights && p.heights.length !== p.points.length) {
    const byPoint = new Map(oldPoints.map((pt, i) => [pt.join(','), p.heights[i]]));
    p.heights = p.points.map((pt) => byPoint.get(pt.join(',')) ?? null);
    if (!p.heights.some(Number.isFinite)) { delete p.heights; delete p.followTerrain; }
  }
  if (!p.widths) return;
  if (p.widths.length === p.points.length && oldPoints.length === p.points.length) return;
  const r = tidyWidths(remapWidths(oldPoints, p.widths, p.closed, p.points), p.points.length, p.width);
  p.width = r.width;
  if (r.widths) p.widths = r.widths; else delete p.widths;
}

// ---------------------------------------------------------------- притоки

const isRiver = (p) => p?.kind === 'river' && p.points.length >= 2;
export const riverById = (world, id) => world.paths.find((p) => p.id === id && isRiver(p)) ?? null;
/** Реки, которые впадают в реку id. */
export const tributariesOf = (world, id) => world.paths.filter((p) => p.joins === id);

/** Можно ли реке river впадать в target: другая открытая река, и вниз по течению от target нет river. */
export function canJoin(world, river, target) {
  if (!isRiver(river) || !isRiver(target) || river.closed || river === target) return false;
  const seen = new Set([river.id]);
  for (let t = target; t; t = t.joins ? riverById(world, t.joins) : null) {
    if (seen.has(t.id)) return false;
    seen.add(t.id);
  }
  return true;
}

/**
 * Река, в полосу которой попадает точка (x, z) (кроме river и тех, куда ей впадать нельзя), с запасом tol.
 * Возвращает { target, x, z } — ближайшую точку оси этой реки — или null.
 */
export function mouthAt(world, river, x, z, tol = 0) {
  let best = null, bd = Infinity;
  for (const t of world.paths) {
    if (!isRiver(t) || t === river || !canJoin(world, river, t)) continue;
    const r = nearestOnPath(t, x, z);
    const e = r.d - r.w / 2 - tol;
    if (e <= 0 && r.d < bd) { bd = r.d; best = { target: t, x: Math.round(r.x * 100) / 100, z: Math.round(r.z * 100) / 100 }; }
  }
  return best;
}

/**
 * Притоки снова на своих реках: последняя точка — на оси главной реки (ближайшее место), оборванная или
 * невозможная связь снимается. Сдвинутый конец снимает врезку притока. Возвращает id изменённых рек.
 */
export function syncJoins(world) {
  const changed = [];
  for (const p of world.paths) {
    if (p.joins === undefined) continue;
    const t = riverById(world, p.joins);
    if (!t || !canJoin(world, p, t)) { delete p.joins; changed.push(p.id); continue; }
    const end = p.points[p.points.length - 1];
    const r = nearestOnAxis(t.points, t.closed, end[0], end[1]);
    const x = Math.round(r.x * 100) / 100, z = Math.round(r.z * 100) / 100;
    if (Math.abs(x - end[0]) > 0.01 || Math.abs(z - end[1]) > 0.01) {
      p.points[p.points.length - 1] = [x, z];
      delete p.carved;
      changed.push(p.id);
    }
  }
  return changed;
}

/**
 * Полоса притока обрезается у берега главной реки, чтобы гладь не ложилась на гладь: из выборки { pts, w, s }
 * убираются точки внутри полосы main, последней становится точка на её берегу (с заходом overlap внутрь).
 */
export function clipAtMouth(band, main, overlap = 0.3) {
  const inside = (q) => bandDist(main, q[0], q[1]) < -overlap;
  const n = band.pts.length;
  let k = n - 1;
  while (k > 0 && inside(band.pts[k])) k--;
  if (k === n - 1 || k === 0 && inside(band.pts[0])) return band;
  // граница между k (снаружи) и k + 1 (внутри) — делением пополам
  let lo = 0, hi = 1;
  const a = band.pts[k], b = band.pts[k + 1];
  const at = (u) => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
  for (let i = 0; i < 20; i++) { const m = (lo + hi) / 2; if (inside(at(m))) hi = m; else lo = m; }
  const out = { pts: band.pts.slice(0, k + 1), w: band.w.slice(0, k + 1), s: band.s.slice(0, k + 1) };
  if (lo > 1e-3) {
    out.pts.push(at(lo));
    out.w.push(band.w[k] + (band.w[k + 1] - band.w[k]) * lo);
    out.s.push(band.s[k] + (band.s[k + 1] - band.s[k]) * lo);
  }
  return out;
}

/**
 * Залить полосу переменной ширины на канве: кружки в точках выборки и трапеции между ними. Все фигуры обходятся
 * в одну сторону, поэтому одна заливка «nonzero» даёт их объединение без двойной прозрачности.
 * P([x, z]) → [cx, cy] — перевод в пиксели, k — пикселей на метр.
 */
export function traceBand(ctx, band, P, k, minPx = 1) {
  const { pts, w } = band;
  const rad = (i) => Math.max(minPx / 2, (w[i] / 2) * k);
  const C = pts.map(P);
  ctx.beginPath();
  for (let i = 0; i < C.length; i++) {
    ctx.moveTo(C[i][0] + rad(i), C[i][1]);
    ctx.arc(C[i][0], C[i][1], rad(i), 0, Math.PI * 2);
  }
  for (let i = 0; i + 1 < C.length; i++) {
    const [x0, y0] = C[i], [x1, y1] = C[i + 1];
    const L = Math.hypot(x1 - x0, y1 - y0);
    if (L < 1e-6) continue;
    const nx = -(y1 - y0) / L, ny = (x1 - x0) / L;
    const q = [[x0 + nx * rad(i), y0 + ny * rad(i)], [x1 + nx * rad(i + 1), y1 + ny * rad(i + 1)],
      [x1 - nx * rad(i + 1), y1 - ny * rad(i + 1)], [x0 - nx * rad(i), y0 - ny * rad(i)]];
    // обход как у arc (по часовой на экране): площадь по формуле шнурков > 0 в координатах канвы
    let area = 0;
    for (let j = 0; j < 4; j++) area += q[j][0] * q[(j + 1) % 4][1] - q[(j + 1) % 4][0] * q[j][1];
    if (area < 0) q.reverse();
    ctx.moveTo(q[0][0], q[0][1]);
    for (let j = 1; j < 4; j++) ctx.lineTo(q[j][0], q[j][1]);
    ctx.closePath();
  }
}
