import * as THREE from 'three';

// Детализация по расстоянию: вдали рельеф рисуется крупнее, а разброс — простыми формами.
// Меняется только картинка: высоты, экспорт, кисти и выбор мышью работают с полными данными.

export const LEAF_N = 16;                 // клеток по стороне листа рельефа
const P = LEAF_N + 1, PP = P * P;

/** Шаги огрублённой сетки, м (меньший из шагов листьев куска и так рисуется целиком). */
export const COARSE_STEPS = [1, 2, 4, 8];
const STEP_PX = 3;     // клетка огрублённой сетки — не больше стольких пикселей
const PAINT_PX = 1.5;  // где слои краски разные — мельче: иначе узкие дороги рвутся в пунктир
const ERR_PX = 0.7;    // и поверхность сдвигается не больше чем на столько
const SLACK = 1.1;     // запас, чтобы на границе расстояний шаг не прыгал туда-сюда

/** Функция box → сколько пикселей занимает метр в ближайшей к камере точке box (height — высота вида, px). */
export function pxPerMeter(camera, height) {
  if (camera.isOrthographicCamera) {
    const k = height * camera.zoom / (camera.top - camera.bottom);
    return () => k;
  }
  const f = height * camera.zoom / (2 * Math.tan(camera.fov * Math.PI / 360)), eye = camera.position;
  return (box) => f / Math.max(1, box.distanceToPoint(eye));
}

/** Стоит ли вообще думать об огрублении: при масштабе k клетка вдвое крупнее самой мелкой (fine) ещё мала. */
export const canCoarsen = (k, fine) => fine * 2 * k <= STEP_PX * SLACK;

/**
 * Шаг сетки куска при масштабе k (px на метр) или 0 — рисовать целиком.
 * errs — ошибка высоты на каждом из COARSE_STEPS, painted — в куске разные слои, cur — нынешний шаг.
 */
export function pickStep(k, { errs, painted, fine }, cur = 0) {
  let best = 0;
  for (let i = 0; i < COARSE_STEPS.length; i++) {
    const D = COARSE_STEPS[i], m = D <= cur ? SLACK : 1;
    if (D <= fine) continue;
    if (D * k > (painted ? PAINT_PX : STEP_PX) * m || errs[i] * k > ERR_PX * m) break;
    best = D;
  }
  return best;
}

/** Наибольшая ошибка высоты куска на каждом из COARSE_STEPS. pos — вершины куска, steps — шаг листа по уровню. */
export function coarseErrors(leaves, steps, pos) {
  return COARSE_STEPS.map((D) => {
    let err = 0;
    leaves.forEach((lf, b) => {
      const s = Math.min(LEAF_N, Math.round(D / steps[lf.L]));
      if (s < 2) return;
      const y = (i, j) => pos[(b * PP + j * P + i) * 3 + 1];
      for (let cz = 0; cz < LEAF_N; cz += s) {
        for (let cx = 0; cx < LEAF_N; cx += s) {
          const a = y(cx, cz), e = y(cx + s, cz), d = y(cx + s, cz + s), c = y(cx, cz + s);
          for (let j = 0; j <= s; j++) {
            for (let i = 0; i <= s; i++) {
              // те же два треугольника, что рисуются: юго-восточный и северо-западный
              const u = i / s, v = j / s, h = u >= v ? a + (e - a) * u + (d - e) * v : a + (c - a) * v + (d - c) * u;
              const q = Math.abs(h - y(cx + i, cz + j));
              if (q > err) err = q;
            }
          }
        }
      }
    });
    return err;
  });
}

/**
 * Индекс куска с шагом step: лист рисуется через s вершин, но его стороны на границе куска (box) — со всеми.
 * Граница куска одна и та же при любом шаге, поэтому соседние куски сходятся без щелей, как бы они ни были огрублены.
 */
export function coarseIndex(leaves, steps, step, box) {
  const out = [];
  leaves.forEach((lf, b) => {
    const st = steps[lf.L], size = st * LEAF_N, s = Math.min(LEAF_N, Math.max(1, Math.round(step / st)));
    const west = lf.ox <= box.minX, east = lf.ox + size >= box.maxX, south = lf.oz <= box.minZ, north = lf.oz + size >= box.maxZ;
    for (let z = 0; z < LEAF_N; z += s) {
      for (let x = 0; x < LEAF_N; x += s) {
        const at = (i, j) => b * PP + (z + j) * P + x + i;
        const w = west && x === 0, e = east && x + s === LEAF_N, so = south && z === 0, no = north && z + s === LEAF_N;
        if (s === 1 || !(w || e || so || no)) {
          out.push(at(0, 0), at(s, 0), at(s, s), at(0, 0), at(s, s), at(0, s));
          continue;
        }
        // клетка на границе: обход против часовой с юго-запада, на границе — все вершины; веер из угла не на границе
        // (лист не больше половины куска, поэтому на границе — одна сторона клетки или две соседние)
        const ring = [];
        const side = (full, fn) => { for (let i = 0; i < (full ? s : 1); i++) ring.push(fn(i)); };
        const from = [];
        from.push(ring.length); side(so, (i) => at(i, 0));
        from.push(ring.length); side(e, (i) => at(s, i));
        from.push(ring.length); side(no, (i) => at(s - i, s));
        from.push(ring.length); side(w, (i) => at(0, s - i));
        const p = from[!so && !w ? 0 : !so && !e ? 1 : !e && !no ? 2 : 3], n = ring.length;
        for (let k = 1; k < n - 1; k++) out.push(ring[p], ring[(p + k) % n], ring[(p + k + 1) % n]);
      }
    }
  });
  const big = leaves.length * PP > 65536;
  return new THREE.BufferAttribute(big ? new Uint32Array(out) : new Uint16Array(out), 1);
}
