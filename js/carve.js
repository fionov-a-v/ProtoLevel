import { sampleAlong } from './geom.js';
import { DETAIL_STEPS } from './terrain.js';
import { MIN_RIVER_WIDTH, bandDist, nearestOnPath, riverById, riverDepth, sampleBand, tributariesOf, widthsOf } from './rivers.js';

// Врезка дорог и рек в рельеф: продольный профиль без резких перепадов и с ограниченным уклоном,
// поперёк дороги — ровно, плавные откосы до исходного рельефа. Река — русло, вода течёт по порядку точек.

/** Наибольший допустимый продольный уклон (доля: 0.08 = 8 %). */
export const MAX_GRADE = { asphalt: 0.08, gravel: 0.12, dirt: 0.15, trail: 0.3 };

export function gradeLimit(p) {
  return p.kind === 'road' ? MAX_GRADE[p.surface] ?? MAX_GRADE.dirt : 1;
}

export { riverDepth };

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
const shoulderOf = (width) => Math.max(3, width * 0.75);
/** Наибольший уклон воды у устья притока, который выходит к главной реке сверху. */
const MOUTH_GRADE = 0.25;

/** Уровень воды, который даёт точка русла: дно — «корыто» глубиной riverDepth(w), глубже к середине. */
const levelOverBed = (h, d, w) => h + riverDepth(w) * (1 - (d / (w / 2)) ** 2);
/**
 * Шаг сетки, на котором река врезается: шаг рельефа, у узкого ручья мельче — чтобы русло не потерялось между
 * точками. Всегда свой, а не самый мелкий в округе: иначе мелкий участок у устья ручья сделал бы мелкой сетку
 * вдоль всей реки.
 */
function riverStep(terrain, widths) {
  const narrow = DETAIL_STEPS.find((st) => st <= Math.max(0.5, Math.min(...widths) / 4)) ?? terrain.cell;
  return Math.min(terrain.cell, narrow);
}

/** Высота упёрлась в предел рельефа (0 или потолок) — по ней уровень воды не восстановить. */
const clipped = (h, top) => h <= 1e-3 || h >= top - 1e-3;

/**
 * Точки сетки, которые изменили врезанные притоки реки river: их высота — уже не её русло.
 * Возвращает (x, z) → true, если точка в полосе одного из притоков (с запасом margin).
 */
function tributaryMask(world, river, margin) {
  const tribs = world ? tributariesOf(world, river.id).filter((q) => q.carved && q.points.length >= 2) : [];
  const boxes = tribs.map((q) => {
    const r = Math.max(...widthsOf(q)) / 2 + margin;
    const xs = q.points.map((p) => p[0]), zs = q.points.map((p) => p[1]);
    return [Math.min(...xs) - r, Math.min(...zs) - r, Math.max(...xs) + r, Math.max(...zs) + r];
  });
  return (x, z) => tribs.some((q, i) => {
    const b = boxes[i];
    return x >= b[0] && z >= b[1] && x <= b[2] && z <= b[3] && bandDist(q, x, z) < margin;
  });
}

/**
 * Место на оси выборки band, ближайшее к (x, z) по краю полосы (как при врезке: широкий плёс важнее узкого русла
 * рядом), среди отрезков segs. Возвращает { e, d, u, w } (u — номер точки выборки с долей, w — ширина там) или null.
 */
function placeOnBand(band, segs, x, z) {
  const { pts, w: bw } = band;
  let best = null;
  for (const i of segs) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
    let t = l2 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(x - (ax + dx * t), z - (az + dz * t)), w = bw[i] + (bw[i + 1] - bw[i]) * t;
    if (!best || d - w / 2 < best.e) best = { e: d - w / 2, d, u: i + t, w };
  }
  return best;
}

/**
 * Уровень воды реки river в ближайшем к (x, z) месте её оси. У невырытой реки — земля. У врезанной — по точкам
 * русла вокруг: каждая даёт уровень над собой (высота плюс глубина «корыта» в ней), прямая по ним вдоль оси —
 * уровень в этом месте. Точки привязаны к оси так же, как при врезке, — если русло не трогали, уровень точный.
 * Высота на самой оси не годится: между точками сетки она всегда чуть выше дна. world (необязательно) — не брать
 * точки, которые углубили притоки river.
 */
export function riverLevelAt(terrain, river, x, z, world = null) {
  const r = nearestOnPath(river, x, z);
  const guess = terrain.heightAt(r.x, r.z) + (river.carved ? riverDepth(r.w) : 0);
  if (!river.carved) return guess;
  const ws = widthsOf(river).map((w) => Math.max(MIN_RIVER_WIDTH, w || 6));
  const band = sampleBand(river.points, ws, river.closed, Math.max(0.5, terrain.cell));
  if (band.pts.length < 2) return guess;
  const R = r.w / 2 + 2 * terrain.cell, maxW = Math.max(...ws);
  // отрезки выборки рядом с местом — только они могут быть ближайшими к точкам вокруг
  const segs = [];
  for (let i = 0; i < band.pts.length - 1; i++) {
    const [ax, az] = band.pts[i], [bx, bz] = band.pts[i + 1];
    const lim = R + maxW / 2 + terrain.cell;
    if (Math.min(ax, bx) - lim <= r.x && Math.max(ax, bx) + lim >= r.x && Math.min(az, bz) - lim <= r.z && Math.max(az, bz) + lim >= r.z) segs.push(i);
  }
  const here = placeOnBand(band, segs, r.x, r.z);
  const g = terrain.readRegion({ minX: r.x - R, minZ: r.z - R, maxX: r.x + R, maxZ: r.z + R }, { step: riverStep(terrain, ws), exact: true });
  if (!g || !here) return guess;
  const skip = tributaryMask(world, river, g.cell);
  const sAt = (u) => { const i = Math.min(band.s.length - 2, Math.floor(u)); return band.s[i] + (band.s[i + 1] - band.s[i]) * (u - i); };
  const s0 = sAt(here.u);
  // наименьшие квадраты: L = a + b·(s − s0), s — длина вдоль оси
  let n = 0, ss = 0, sss = 0, sl = 0, ssl = 0;
  for (let iz = 0; iz < g.h; iz++) {
    for (let ix = 0; ix < g.w; ix++) {
      const k = iz * g.w + ix, px = g.x0 + ix * g.cell, pz = g.z0 + iz * g.cell, hk = g.heights[k];
      if (!g.exact[k] || clipped(hk, terrain.maxHeight) || skip(px, pz)) continue;
      const m = placeOnBand(band, segs, px, pz);
      if (!m || m.d > m.w / 2) continue;
      const L = levelOverBed(hk, m.d, m.w), ds = sAt(m.u) - s0;
      n++; ss += ds; sss += ds * ds; sl += L; ssl += ds * L;
    }
  }
  if (!n) return guess;
  const det = n * sss - ss * ss;
  return Math.abs(det) < 1e-9 * n * n ? sl / n : (sl * sss - ss * ssl) / det;
}

/**
 * Уровень воды вырытой реки в точках выборки оси (pts) по её руслу. Каждая точка сетки в русле даёт уровень над
 * собой; между точками оси уровень меняется линейно, как при врезке, — наименьшие квадраты по всем точкам русла
 * (трёхдиагональная система). Если русло не трогали, уровень выходит прежним, и повторная врезка его не сдвигает.
 * guess — запасной уровень там, где точек русла нет (очень узкий ручей), skip(k, u) — точки, которые не брать
 * (k — индекс в области, u — место на оси).
 */
function bedLevels(region, best, bw, guess, skip, top) {
  const n = guess.length;
  const a = new Float64Array(n), b = new Float64Array(n), c = new Float64Array(n), y = new Float64Array(n);
  const PRIOR = 1e-4;
  for (let i = 0; i < n; i++) { b[i] = PRIOR; y[i] = PRIOR * guess[i]; }
  for (const [k, [, d, u]] of best) {
    const i = Math.min(n - 2, Math.floor(u)), f = u - i, g = 1 - f;
    const wd = bw[i] + (bw[i + 1] - bw[i]) * f;
    if (!region.exact[k] || d > wd / 2 || clipped(region.heights[k], top) || skip(k, u)) continue;
    const L = levelOverBed(region.heights[k], d, wd);
    b[i] += g * g; b[i + 1] += f * f; c[i] += g * f; a[i + 1] += g * f; y[i] += g * L; y[i + 1] += f * L;
  }
  for (let i = 1; i < n; i++) { const m = a[i] / b[i - 1]; b[i] -= m * c[i - 1]; y[i] -= m * y[i - 1]; }
  const out = new Array(n);
  out[n - 1] = y[n - 1] / b[n - 1];
  for (let i = n - 2; i >= 0; i--) out[i] = (y[i] - c[i] * out[i + 1]) / b[i];
  return out;
}

/**
 * Врезать путь (дорогу или реку) в рельеф (сетка рельефа обновляется) и отметить его carved.
 * Возвращает { changed: число изменённых точек сетки, grade: итоговый макс. уклон }.
 * world (необязательно) — для рек: приток выходит к уровню воды реки joins и не засыпает её русло; после
 * реки заново врезаются её врезанные притоки (берега реки могли засыпать их устья).
 */
export function carvePath(terrain, p, world = null, bedWidths = null) {
  const r = carveOne(terrain, p, world, bedWidths);
  if (r.changed) p.carved = true;
  if (world && p.kind === 'river' && p.carved) {
    const done = new Set([p.id]);
    const next = (id) => tributariesOf(world, id).filter((q) => q.carved && !done.has(q.id));
    for (let queue = next(p.id); queue.length;) {
      const q = queue.shift();
      done.add(q.id);
      r.changed += carveOne(terrain, q, world).changed;
      queue.push(...next(q.id));
    }
  }
  return r;
}

/**
 * У врезанной реки сменили ширину (oldWidths — ширина, под которую вырыто русло): русло перекапывается под новую
 * ширину на прежнем уровне воды, за новым берегом старое русло засыпается до бровки. Река остаётся врезанной,
 * её врезанные притоки врезаются заново. Возвращает то же, что carvePath.
 */
export function recarveWidths(terrain, p, oldWidths, world = null) {
  p.carved = true;
  return carvePath(terrain, p, world, oldWidths);
}

function carveOne(terrain, p, world, bedWidths) {
  const isRiver = p.kind === 'river';
  const ws = isRiver ? widthsOf(p).map((w) => Math.max(MIN_RIVER_WIDTH, w || 6)) : p.points.map(() => Math.max(1, p.width || 4));
  const band = sampleBand(p.points, ws, p.closed, Math.max(0.5, terrain.cell));
  const { pts, s, w: bw } = band;
  if (pts.length < 2) return { changed: 0, grade: 0 };
  const h = pts.map(([x, z]) => terrain.heightAt(x, z));
  const main = isRiver && world && p.joins ? riverById(world, p.joins) : null;

  // для каждой точки сетки рядом с путём — ближайшее место оси (по краю полосы: широкий плёс важнее узкого русла рядом)
  // ширина, под которую вырыто русло (у вырытой реки; если её сменили — прежняя)
  let ow = null;
  if (isRiver && p.carved) {
    ow = bw;
    if (bedWidths?.length === p.points.length) {
      const old = sampleBand(p.points, bedWidths.map((w) => Math.max(MIN_RIVER_WIDTH, w || 6)), p.closed, Math.max(0.5, terrain.cell)).w;
      if (old.length === bw.length) ow = old;
    }
  }
  const reachOf = (w) => w / 2 + shoulderOf(w);
  // до края полосы с откосами, а у суженной реки — ещё и до края прежнего русла (его засыпать)
  const rw = bw.map((w, i) => Math.max(reachOf(w), ow ? ow[i] / 2 + 1 : 0));
  const maxReach = Math.max(...rw);
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const [x, z] of pts) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
  const r = terrain.readRegion({ minX: minX - maxReach, minZ: minZ - maxReach, maxX: maxX + maxReach, maxZ: maxZ + maxReach },
    isRiver ? { step: riverStep(terrain, ws), exact: true } : {});
  if (!r) return { changed: 0, grade: 0 };
  const { w: resX, h: resZ, cell, x0, z0, heights } = r; // точки области вокруг пути
  const best = new Map(); // индекс точки области → [за краем полосы, расстояние до оси, место на оси]
  // у реки, которой сменили ширину, — то же по прежней ширине: по ней точки русла были привязаны к оси при врезке
  const bestOld = ow && ow !== bw ? new Map() : best;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
    const reach = Math.max(rw[i], rw[i + 1]);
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
        const wd = bw[i] + (bw[i + 1] - bw[i]) * t;
        if (d > rw[i] + (rw[i + 1] - rw[i]) * t) continue;
        const e = d - wd / 2;
        const k = iz * resX + ix;
        const prev = best.get(k);
        if (!prev || e < prev[0]) best.set(k, [e, d, i + t]);
        if (bestOld !== best) {
          const eo = d - (ow[i] + (ow[i + 1] - ow[i]) * t) / 2, po = bestOld.get(k);
          if (!po || eo < po[0]) bestOld.set(k, [eo, d, i + t]);
        }
      }
    }
  }

  // устье: внутри полосы главной реки приток только углубляет (дно и берега главной реки не засыпаются)
  const mouth = main ? { main, x: pts[pts.length - 1][0], z: pts[pts.length - 1][1] } : null;
  const mouthR = mouth ? mouth.main.width / 2 + maxReach + cell : 0;
  const inMain = (k) => {
    if (!mouth) return false;
    const x = x0 + (k % resX) * cell, z = z0 + Math.floor(k / resX) * cell;
    if (Math.hypot(x - mouth.x, z - mouth.z) > mouthR) return false;
    const m = nearestOnPath(mouth.main, x, z);
    return m.d <= m.w / 2 + cell;
  };

  // притоки этой реки, уже врезанные: их русло в её полосе — не её дно, и засыпать их устья нельзя
  const inTribXZ = isRiver ? tributaryMask(world, p, cell) : () => false;
  const inTrib = (k) => inTribXZ(x0 + (k % resX) * cell, z0 + Math.floor(k / resX) * cell);

  // продольный профиль: у дороги — полотно, у реки — уровень воды
  let prof;
  if (isRiver) {
    // у главной реки (в русле и на её откосах) уровень притока — уровень её воды: рельеф там уже её
    let zoneFrom = pts.length;
    if (mouth) {
      mouth.level = riverLevelAt(terrain, main, mouth.x, mouth.z, world);
      const zone = pts.map(([x, z]) => { const m = nearestOnPath(main, x, z); return m.d - m.w / 2 < shoulderOf(m.w); });
      while (zoneFrom > 0 && zone[zoneFrom - 1]) zoneFrom--;
    }
    let raw;
    if (p.carved) {
      // русло уже вырыто: уровень воды — по руслу, без нового сглаживания (повторная врезка его не сдвигает);
      // не берутся точки, которые углубили притоки этой реки, и у устья — те, что могла задеть главная река
      raw = bedLevels(r, bestOld, ow, h.map((v, i) => v + riverDepth(ow[i])),
        (k, u) => u > zoneFrom - 1 || inMain(k) || inTrib(k), terrain.maxHeight);
    } else {
      raw = h.slice();
    }
    for (let i = zoneFrom; i < pts.length; i++) raw[i] = mouth.level;
    prof = p.carved ? raw : smooth(raw, s, 10);
    if (mouth) for (let i = 0; i < prof.length; i++) prof[i] = Math.max(prof[i], mouth.level); // ниже устья вода не уйдёт
    // вода течёт по порядку точек: уровень не растёт
    for (let i = 1; i < prof.length; i++) prof[i] = Math.min(prof[i], prof[i - 1]);
    if (mouth) {
      // к откосам главной реки — спуск к её воде, дальше вода на её уровне
      const from = s[Math.min(zoneFrom, s.length - 1)];
      for (let i = 0; i < prof.length; i++) prof[i] = Math.min(prof[i], mouth.level + Math.max(0, from - s[i]) * MOUTH_GRADE);
    }
  } else {
    prof = limitGrade(smooth(h, s, 6), s, gradeLimit(p));
  }

  let changed = 0;
  for (const [k, [, d, u]] of best) {
    const i = Math.min(prof.length - 2, Math.floor(u)), f = u - i;
    const level = prof[i] + (prof[i + 1] - prof[i]) * f;
    const wd = bw[i] + (bw[i + 1] - bw[i]) * f, half = wd / 2;
    // у вырытой реки откосы уже сделаны (каждое смешивание с рельефом делало бы берег положе): за берегом
    // правится только прежнее русло, если река стала уже, и откосы, если шире
    const oldHalf = ow ? (ow[i] + (ow[i + 1] - ow[i]) * f) / 2 : 0;
    let target, wt;
    if (d <= half) {
      // дорога — ровное полотно; река — русло-«корыто», глубже к середине
      target = isRiver ? level - riverDepth(wd) * (1 - (d / half) ** 2) : level;
      wt = 1;
    } else if (d <= oldHalf) {
      target = level; // прежнее русло за новым берегом — засыпать до бровки
      wt = 1;
    } else if (ow && half <= oldHalf + 1e-6) {
      continue;
    } else {
      target = level;
      wt = 1 - smoothstep((d - half) / shoulderOf(wd));
    }
    let nh = heights[k] + (target - heights[k]) * wt;
    if (nh > heights[k] && (inMain(k) || inTrib(k))) nh = heights[k];
    nh = Math.max(0, Math.min(terrain.maxHeight, nh));
    if (Math.abs(nh - heights[k]) > 1e-3) { heights[k] = nh; changed++; }
  }
  if (changed) terrain.writeRegion(r);
  return { changed, grade: isRiver ? 0 : maxGrade(terrain, p.points, p.closed) };
}
