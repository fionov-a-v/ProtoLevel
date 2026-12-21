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
/**
 * Дно русла не ниже этого (м): под ним дно карты. Где воде не хватает высоты на глубину русла, она стоит выше —
 * иначе дно упёрлось бы в 0 м, а гладь (её высота — дно на оси плюс waterLift) встала бы над берегами.
 */
const MIN_BED = 0.1;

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
 * реки заново врезаются её врезанные притоки (берега реки могли засыпать их устья). bed — у врезанной реки
 * линия, под которую вырыто русло, если её с тех пор изменили (см. recarveRiver).
 */
export function carvePath(terrain, p, world = null, bed = null) {
  const r = carveOne(terrain, p, world, bed);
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
 * Врезанную реку изменили — сдвинули точки, сменили ширину, конец притока ушёл за главной рекой; bed — её линия
 * до правки ({ points, widths, closed }, см. riverBeds). Русло перекапывается под новую линию: где новое русло идёт
 * по старому, уровень воды прежний, в стороне — по земле; старое русло вне новой полосы засыпается до бровки.
 * Река остаётся врезанной, её врезанные притоки врезаются заново. Возвращает то же, что carvePath.
 */
export function recarveRiver(terrain, p, bed, world = null) {
  p.carved = true;
  return carvePath(terrain, p, world, bed);
}

/**
 * После правки мира: реки, которые были врезаны (beds — их линии до правки, см. riverBeds), потеряли отметку
 * carved и стали другими — точки, ширина, замкнутость, в какую реку впадают, — перекапываются под новую линию,
 * главные раньше притоков. Отметку, снятую при той же линии (например, сменили перепады высот), не трогает.
 * Возвращает id перекопанных рек.
 */
export function recarveEdited(terrain, world, beds) {
  if (!beds?.size) return [];
  const edited = (p, b) => !!p.closed !== b.closed || (p.joins ?? null) !== b.joins || !samePoints(p.points, b.points) ||
    widthsOf(p).some((w, i) => w !== b.widths[i]);
  const todo = world.paths.filter((p) => p.kind === 'river' && !p.carved && p.points.length >= 2 && beds.has(p.id) && edited(p, beds.get(p.id)));
  const depth = (p) => {
    let d = 0;
    for (const seen = new Set([p.id]); p.joins; d++) {
      const q = riverById(world, p.joins);
      if (!q || seen.has(q.id)) break;
      seen.add(q.id);
      p = q;
    }
    return d;
  };
  todo.sort((a, b) => depth(a) - depth(b));
  for (const p of todo) recarveRiver(terrain, p, beds.get(p.id), world);
  return todo.map((p) => p.id);
}

const samePoints = (a, b) => a.length === b.length && a.every((q, i) => q[0] === b[i][0] && q[1] === b[i][1]);
/** Значение A (по точкам выборки) в месте u = номер точки с долей. */
const along = (A, u) => { const i = Math.min(A.length - 2, Math.floor(u)), f = u - i; return A[i] + (A[i + 1] - A[i]) * f; };

/**
 * Точки области r рядом с полосой (P — точки выборки оси, W — ширина в них, R — докуда брать): индекс точки →
 * [за краем полосы, расстояние до оси, место на оси]. Ближайшее место — по краю полосы: широкий плёс важнее
 * узкого русла рядом.
 */
function bindToAxis(r, P, W, R) {
  const { w: resX, h: resZ, cell, x0, z0 } = r;
  const map = new Map();
  for (let i = 0; i < P.length - 1; i++) {
    const [ax, az] = P[i], [bx, bz] = P[i + 1];
    const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz;
    const reach = Math.max(R[i], R[i + 1]);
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
        if (d > R[i] + (R[i + 1] - R[i]) * t) continue;
        const e = d - (W[i] + (W[i + 1] - W[i]) * t) / 2;
        const k = iz * resX + ix;
        const prev = map.get(k);
        if (!prev || e < prev[0]) map.set(k, [e, d, i + t]);
      }
    }
  }
  return map;
}

function carveOne(terrain, p, world, bed) {
  const isRiver = p.kind === 'river';
  const riverW = (w) => Math.max(MIN_RIVER_WIDTH, w || 6);
  const ws = isRiver ? widthsOf(p).map(riverW) : p.points.map(() => Math.max(1, p.width || 4));
  const step = Math.max(0.5, terrain.cell);
  const band = sampleBand(p.points, ws, p.closed, step);
  const { pts, s, w: bw } = band;
  if (pts.length < 2) return { changed: 0, grade: 0 };
  const h = pts.map(([x, z]) => terrain.heightAt(x, z));
  const main = isRiver && world && p.joins ? riverById(world, p.joins) : null;

  // вырытое русло: линия и ширина, под которые оно вырыто (у вырытой реки — её же, после правки — прежние);
  // same — те же точки: выборки старой и новой оси совпадают по номерам
  let old = null;
  if (isRiver && p.carved) {
    const bp = bed?.points?.length >= 2 ? bed : null;
    const bws = bp && bp.widths?.length === bp.points.length ? bp.widths.map(riverW) : null;
    if (!bp || (!!bp.closed === !!p.closed && samePoints(bp.points, p.points))) {
      const changedW = bws && bws.some((w, i) => w !== ws[i]);
      old = { same: true, band: changedW ? { pts, s, w: sampleBand(p.points, bws, p.closed, step).w } : band };
    } else {
      old = { same: false, band: sampleBand(bp.points, bws ?? bp.points.map(() => riverW(p.width)), !!bp.closed, step) };
    }
  }

  const reachOf = (w) => w / 2 + shoulderOf(w);
  const rw = bw.map(reachOf); // до края полосы с откосами
  const orw = old ? (old.band === band ? rw : old.band.w.map(reachOf)) : null;
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  const grow = (P, R) => P.forEach(([x, z], i) => {
    minX = Math.min(minX, x - R[i]); maxX = Math.max(maxX, x + R[i]); minZ = Math.min(minZ, z - R[i]); maxZ = Math.max(maxZ, z + R[i]);
  });
  grow(pts, rw);
  if (old && old.band !== band) grow(old.band.pts, orw);
  const r = terrain.readRegion({ minX, minZ, maxX, maxZ }, isRiver ? { step: riverStep(terrain, ws), exact: true } : {});
  if (!r) return { changed: 0, grade: 0 };
  const { w: resX, cell, x0, z0, heights } = r; // точки области вокруг пути
  const best = bindToAxis(r, pts, bw, rw);
  // привязка к оси, по которой вырыто русло (другая линия или ширина — своя)
  const bestOld = !old ? null : old.band === band ? best : bindToAxis(r, old.band.pts, old.band.w, orw);
  const maxReach = Math.max(...rw);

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
  let prof, fill = null, lift = null; // lift — насколько воду подняло дно (см. MIN_BED)
  if (isRiver) {
    // у главной реки (в русле и на её откосах) уровень притока — уровень её воды: рельеф там уже её
    const zoneStart = (P) => {
      let z = P.length;
      if (!main) return z;
      const zone = P.map(([x, zz]) => { const m = nearestOnPath(main, x, zz); return m.d - m.w / 2 < shoulderOf(m.w); });
      while (z > 0 && zone[z - 1]) z--;
      return z;
    };
    const zoneFrom = zoneStart(pts);
    if (mouth) mouth.level = riverLevelAt(terrain, main, mouth.x, mouth.z, world);
    let raw = h.slice(), fixed = null;
    if (old) {
      // русло уже вырыто: уровень воды — по нему, без нового сглаживания (повторная врезка его не сдвигает);
      // не берутся точки, которые углубили притоки этой реки, и у устья — те, что могла задеть главная река
      const O = old.band, oz = old.same ? zoneFrom : zoneStart(O.pts);
      const guess = (old.same ? h : O.pts.map(([x, z]) => terrain.heightAt(x, z))).map((v, i) => v + riverDepth(O.w[i]));
      const oProf = bedLevels(r, bestOld, O.w, guess, (k, u) => u > oz - 1 || inMain(k) || inTrib(k), terrain.maxHeight);
      fill = oProf;
      if (old.same) raw = oProf.slice();
      else {
        // новая линия: где она идёт по старому руслу — его уровень, в стороне — земля (её сгладить); на старых
        // откосах земля не ниже прежней воды (ниже она там лишь у самого русла, между узлами сетки)
        const segs = O.pts.slice(1).map((_, i) => i);
        fixed = pts.map(([x, z], i) => {
          const m = placeOnBand(O, segs, x, z);
          if (!m || m.d > m.w / 2 + shoulderOf(m.w)) return false;
          const level = along(oProf, m.u);
          if (m.d > m.w / 2) { raw[i] = Math.max(raw[i], level); return false; }
          raw[i] = level;
          return true;
        });
      }
    }
    for (let i = zoneFrom; i < pts.length; i++) raw[i] = mouth.level;
    if (!old) prof = smooth(raw, s, 10);
    else if (fixed) { const sm = smooth(raw, s, 10); prof = raw.map((v, i) => (fixed[i] ? v : sm[i])); }
    else prof = raw;
    if (mouth) for (let i = 0; i < prof.length; i++) prof[i] = Math.max(prof[i], mouth.level); // ниже устья вода не уйдёт
    // вода течёт по порядку точек: уровень не растёт
    for (let i = 1; i < prof.length; i++) prof[i] = Math.min(prof[i], prof[i - 1]);
    if (mouth) {
      // к откосам главной реки — спуск к её воде, дальше вода на её уровне
      const from = s[Math.min(zoneFrom, s.length - 1)];
      for (let i = 0; i < prof.length; i++) prof[i] = Math.min(prof[i], mouth.level + Math.max(0, from - s[i]) * MOUTH_GRADE);
    }
    // дно не ниже MIN_BED; вода, поднятая ради этого, поднимает и уровень выше по течению (он не растёт по течению)
    const base = prof.slice();
    for (let i = 0; i < prof.length; i++) prof[i] = Math.max(prof[i], riverDepth(bw[i]) + MIN_BED);
    for (let i = prof.length - 2; i >= 0; i--) prof[i] = Math.max(prof[i], prof[i + 1]);
    if (prof.some((v, i) => v > base[i] + 1e-3)) lift = prof.map((v, i) => v - base[i]);
    if (old?.same) fill = prof; // та же линия: засыпать до нынешнего уровня воды
  } else {
    prof = limitGrade(smooth(h, s, 6), s, gradeLimit(p));
  }

  let changed = 0;
  const keys = bestOld && bestOld !== best ? new Set([...best.keys(), ...bestOld.keys()]) : best.keys();
  for (const k of keys) {
    const n = best.get(k), o = bestOld?.get(k);
    const hn = n ? along(bw, n[2]) / 2 : 0, ho = o ? along(old.band.w, o[2]) / 2 : 0;
    let target, wt;
    if (n && n[1] <= hn) {
      // дорога — ровное полотно; река — русло-«корыто», глубже к середине
      const level = along(prof, n[2]);
      target = isRiver ? level - riverDepth(2 * hn) * (1 - (n[1] / hn) ** 2) : level;
      wt = 1;
    } else if (inMain(k)) {
      continue; // в русле главной реки у притока нет откосов: он только углубляет своим руслом
    } else if (o && o[1] <= ho) {
      target = along(fill, o[2]); // прежнее русло за новым берегом — засыпать до бровки
      wt = 1;
    } else if (n && (!o || n[1] - hn < o[1] - ho - 1e-6 || (lift && along(lift, n[2]) > 1e-3))) {
      // откосы — там, где берег новый (у вырытой реки прежние откосы уже есть: каждое смешивание с рельефом
      // делало бы берег положе), и там, где воду подняло дно: берег поднимается до неё
      target = along(prof, n[2]);
      wt = 1 - smoothstep((n[1] - hn) / shoulderOf(2 * hn));
      if (o && !(n[1] - hn < o[1] - ho - 1e-6) && target < heights[k]) continue;
    } else continue;
    let nh = heights[k] + (target - heights[k]) * wt;
    if (nh > heights[k] && (inMain(k) || inTrib(k))) nh = heights[k];
    nh = Math.max(0, Math.min(terrain.maxHeight, nh));
    if (Math.abs(nh - heights[k]) > 1e-3) { heights[k] = nh; changed++; }
  }
  if (changed) terrain.writeRegion(r);
  return { changed, grade: isRiver ? 0 : maxGrade(terrain, p.points, p.closed) };
}
