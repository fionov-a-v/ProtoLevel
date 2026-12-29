import * as THREE from 'three';
import { LEAF_N, canCoarsen, coarseErrors, coarseIndex, pickStep, pxPerMeter } from './lod.js';
import { TERRAIN_LAYERS, normalizeCustomLayers } from './catalog.js';
import { t } from './i18n.js';

// Мировые координаты (как в Unity): x — восток, z — север, y — вверх.
// В Three.js север = -Z, поэтому позиция вершины = (x, h, -z).
//
// Террейн — прямоугольник [x0, x0 + sizeX] × [z0, z0 + sizeZ]. Начало (x0, z0) может быть отрицательным:
// при расширении на запад/юг координаты уже расставленных объектов не меняются — сдвигается только край.
//
// Хранение — адаптивная сетка. Карта делится на плитки 64×64 м, привязанные к мировой сетке. Плитка — дерево
// квадратов: 64, 32, 16, 8 м. У каждого квадрата-листа одинаковая сетка 17×17 точек, поэтому шаг 4, 2, 1 или 0,5 м.
// Ровный рельеф хранится крупно, мелко — только там, где его рисовали и где форма этого требует:
// - правка дробит квадраты до шага правки (новые точки — интерполяция, форма не меняется);
// - после правки (кнопка отпущена) четыре соседних квадрата сливаются в один, если крупный передаёт их
//   с ошибкой не больше DETAIL_TOL и внутри один слой краски;
// - соседние квадраты отличаются не больше чем вдвое (правило 2:1), а крайние точки мелкого на стыке с крупным
//   лежат на крае крупного — щелей нет;
// - кисть «Детализация» закрепляет мелкий шаг (1 м или 0,5 м) там, где его нельзя огрублять, и огрубляет обратно.
//
// Как точки лежат в памяти, знает только этот файл. Другие модули читают высоты через heightAt / layerAt,
// а с сеткой работают областями: readRegion даёт копию точек прямоугольника на равномерной сетке, writeRegion
// возвращает правку (только изменённые точки), сам дробит квадраты и обновляет сетку для отрисовки.
// cell (1 м) — шаг сетки по умолчанию: в нём сохраняется проект и выгружаются карты высот (resX × resZ точек).

// Расширение карты у края: готовые шаги и предел одного шага, м. Предела у размера самой карты нет:
// его задаёт память браузера (ровная земля хранится шагом 4 м, мелкие квадраты — только там, где рисовали).
export const EXTEND_STEPS = [128, 256, 512];
export const MAX_EXTEND = 10000;
/** Длина перехода от края к ровной земле, если при расширении не продолжать рельеф края, м. */
export const EXTEND_RAMP = 32;

/** Шаг расширения из поля ввода: целое число метров 1…MAX_EXTEND или null. */
export function parseExtendAmount(v) {
  const s = String(v ?? '').trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n >= 1 && n <= MAX_EXTEND ? n : null;
}

/**
 * Фоновая картинка-подложка (общая для всех террейнов): текстура, прямоугольник [minX, minZ, maxX, maxZ] и прозрачность.
 * alpha = 0 — подложки нет.
 */
export const UNDERLAY = {
  tex: { value: null },
  rect: { value: new THREE.Vector4(0, 0, 1, 1) },
  alpha: { value: 0 },
};

const linearToSrgb = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

export function hash2(x, z) {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return s - Math.floor(s);
}
function valueNoise(x, z) {
  const xi = Math.floor(x), zi = Math.floor(z);
  const xf = x - xi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
  const a = hash2(xi, zi), b = hash2(xi + 1, zi), c = hash2(xi, zi + 1), d = hash2(xi + 1, zi + 1);
  return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
}
export function fbm(x, z) {
  return valueNoise(x, z) * 0.6 + valueNoise(x * 2.1 + 17, z * 2.1 + 5) * 0.3 + valueNoise(x * 4.3 + 3, z * 4.3 + 11) * 0.1;
}

// ---------- плитки и дерево квадратов ----------
export const TILE = 64;                    // плитка, м
const N = LEAF_N, P = N + 1, PP = P * P;       // клеток и точек по стороне квадрата, точек в квадрате
export const MAX_LEVEL = 3;
const SIZE = [64, 32, 16, 8];              // сторона квадрата по уровню, м
export const DETAIL_STEPS = [4, 2, 1, 0.5]; // шаг сетки по уровню, м
const STEP = DETAIL_STEPS;
/** Допуск укрупнения: слияние квадратов меняет высоты не больше чем на столько, м. */
export const DETAIL_TOL = 0.02;
const EPS = 1e-3; // сдвиг пробной точки за край квадрата, м (найти соседа)

/** Уровень с самым крупным шагом, не больше s (но не мельче 0,5 м). */
export function levelForStep(s) {
  for (let L = 0; L < MAX_LEVEL; L++) if (STEP[L] <= s + 1e-9) return L;
  return MAX_LEVEL;
}
/** Шаг кисти радиуса r: не больше трети радиуса, 0,5…4 м. */
export function brushStep(r) { return STEP[levelForStep(r / 3)]; }

const tkey = (tx, tz) => (tx + 32768) * 65536 + (tz + 32768);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smoothstep01 = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

// Квадрат дерева. Лист: h — высоты 17×17 (строки с юга), s — слой краски, b — высоты без горизонталей
// (NaN — точка не под горизонталями; null — нигде), pin — уровень, мельче которого квадрат не огрублять
// (кисть «Детализация»). Внутренний квадрат: kids — четыре четверти [юго-запад, юго-восток, северо-запад,
// северо-восток], данных нет. err — ошибка, уже внесённая укрупнением в текущем проходе; ch, blk — кусок
// отрисовки и номер блока вершин в нём.
// Лист: L — уровень, (ox, oz) — угол, h/s/b — высоты, слои и base в точках 17×17, pin — закреплённый уровень,
// err — накопленная за укрупнение ошибка высот, sl — уровень сетки, на которой слои заданы («исходные»):
// мельче листа, если он получен слиянием (слой в точках той сетки — ближайшей точки листа, как layerAt).
function makeLeaf(L, ox, oz) {
  return { L, ox, oz, kids: null, h: new Float32Array(PP), s: new Uint8Array(PP), b: null, pin: 0, err: 0, sl: L, ch: null, blk: -1 };
}
function cloneNode(n) {
  if (n.kids) return { L: n.L, ox: n.ox, oz: n.oz, kids: n.kids.map(cloneNode), h: null, s: null, b: null, pin: 0, err: 0, sl: n.L, ch: null, blk: -1 };
  return { L: n.L, ox: n.ox, oz: n.oz, kids: null, h: n.h.slice(), s: n.s.slice(), b: n.b ? n.b.slice() : null, pin: n.pin, err: 0, sl: n.sl, ch: null, blk: -1 };
}
/** Два дерева одинаковы: то же деление, те же точки и закрепления (b: null — то же, что NaN везде). */
function nodeEq(a, b) {
  if (!a || !b) return a === b;
  if (!a.kids !== !b.kids) return false;
  if (a.kids) {
    for (let k = 0; k < 4; k++) if (!nodeEq(a.kids[k], b.kids[k])) return false;
    return true;
  }
  if (a.pin !== b.pin || a.sl !== b.sl) return false;
  const ah = a.h, bh = b.h, as = a.s, bs = b.s;
  for (let i = 0; i < PP; i++) if (ah[i] !== bh[i] || as[i] !== bs[i]) return false;
  if (a.b || b.b) {
    for (let i = 0; i < PP; i++) {
      const x = a.b ? a.b[i] : NaN, y = b.b ? b.b[i] : NaN;
      if (x !== y && (x === x || y === y)) return false;
    }
  }
  return true;
}
/** Лист, в котором точка (x, z) квадрата n; на линии деления — восточная/северная четверть. */
function descend(n, x, z) {
  while (n.kids) { const h = SIZE[n.L + 1]; n = n.kids[(z >= n.oz + h ? 2 : 0) + (x >= n.ox + h ? 1 : 0)]; }
  return n;
}
function eachLeaf(n, fn) {
  if (n.kids) for (const k of n.kids) eachLeaf(k, fn);
  else fn(n);
}
/** Билинейно по сетке 17×17 из угла i; точки с нулевым весом не участвуют (NaN в них не портит результат). */
function bilNaN(A, i, tx, tz) {
  const a = tx > 0 ? (tx < 1 ? A[i] * (1 - tx) + A[i + 1] * tx : A[i + 1]) : A[i];
  if (tz <= 0) return a;
  const c = tx > 0 ? (tx < 1 ? A[i + P] * (1 - tx) + A[i + P + 1] * tx : A[i + P + 1]) : A[i + P];
  return tz < 1 ? a * (1 - tz) + c * tz : c;
}
function setBase(lf, k, v) {
  if (v === v) { if (!lf.b) lf.b = new Float32Array(PP).fill(NaN); lf.b[k] = v; } else if (lf.b) lf.b[k] = NaN;
}

// ---------- рельеф в файле проекта ----------
// Двоичный блок (little-endian): 'PLQT', версия 1, байт 0, ntx u16, ntz u16, tx0 i32, tz0 i32 — прямоугольник плиток.
// Дальше плитки по строкам с юга (внутри строки — с запада), каждая — дерево в прямом обходе: байт узла, у листа —
// его точки. Байт узла: бит 0 — делится на четыре (дети: юго-запад, юго-восток, северо-запад, северо-восток);
// у листа биты 1–2 — закреплённый уровень, 3–4 — уровень исходных слоёв (sl), 5 — высоты одинаковы,
// 6 — слой один, 7 — есть base. Точки листа: высоты u16 (значение / 65535 × maxHeight; одна, если одинаковы),
// слои u8 (один, если один), base u16 (значение / 65534 × maxHeight, 65535 — нет), по 17×17 с юго-западной.
const TREE_MAGIC = [0x50, 0x4c, 0x51, 0x54]; // 'PLQT'

function encodeTree(T) {
  let size = 18;
  T._eachNode((n) => { size += 1 + (n.kids ? 0 : PP * 5); });
  const buf = new Uint8Array(size), dv = new DataView(buf.buffer);
  buf.set(TREE_MAGIC, 0); buf[4] = 1;
  dv.setUint16(6, T._ntx, true); dv.setUint16(8, T._ntz, true);
  dv.setInt32(10, T._tx0, true); dv.setInt32(14, T._tz0, true);
  let o = 18;
  const kh = 65535 / T.maxHeight, kb = 65534 / T.maxHeight;
  const q = (v, k, max) => Math.max(0, Math.min(max, Math.round(v * k)));
  const node = (n) => {
    if (n.kids) { buf[o++] = 1; for (const k of n.kids) node(k); return; }
    const H = n.h, S = n.s, B = n.b;
    const h0 = q(H[0], kh, 65535);
    let flat = true, uni = true, hasB = false;
    for (let i = 0; i < PP; i++) {
      if (flat && q(H[i], kh, 65535) !== h0) flat = false;
      if (S[i] !== S[0]) uni = false;
      if (B && B[i] === B[i]) hasB = true;
    }
    buf[o++] = (n.pin << 1) | (n.sl << 3) | (flat ? 32 : 0) | (uni ? 64 : 0) | (hasB ? 128 : 0);
    if (flat) { dv.setUint16(o, h0, true); o += 2; } else for (let i = 0; i < PP; i++, o += 2) dv.setUint16(o, q(H[i], kh, 65535), true);
    if (uni) buf[o++] = S[0]; else { buf.set(S, o); o += PP; }
    if (hasB) for (let i = 0; i < PP; i++, o += 2) dv.setUint16(o, B[i] === B[i] ? q(B[i], kb, 65534) : 65535, true);
  };
  for (const key of T._tileKeys()) node(T._tileByKey(key));
  return buf.slice(0, o);
}

/** Плитки из блока encodeTree для рельефа T (его форма уже задана): Map tkey → дерево. Ошибка — блок не подходит. */
function decodeTree(bytes, T) {
  const bad = () => new Error(t('Рельеф в файле проекта повреждён'));
  if (!(bytes instanceof Uint8Array) || bytes.length < 18 || TREE_MAGIC.some((v, i) => bytes[i] !== v)) throw bad();
  if (bytes[4] !== 1) throw new Error(t('Рельеф в файле проекта записан более новой версией ProtoLevel. Обновите редактор.'));
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint16(6, true) !== T._ntx || dv.getUint16(8, true) !== T._ntz || dv.getInt32(10, true) !== T._tx0 || dv.getInt32(14, true) !== T._tz0) throw bad();
  let o = 18;
  const kh = T.maxHeight / 65535, kb = T.maxHeight / 65534;
  const need = (n) => { if (o + n > bytes.length) throw bad(); };
  const node = (L, ox, oz) => {
    need(1);
    const f = bytes[o++];
    if (f & 1) {
      if (L >= MAX_LEVEL || f !== 1) throw bad();
      const hS = SIZE[L + 1];
      const kids = [node(L + 1, ox, oz), node(L + 1, ox + hS, oz), node(L + 1, ox, oz + hS), node(L + 1, ox + hS, oz + hS)];
      return { L, ox, oz, kids, h: null, s: null, b: null, pin: 0, err: 0, sl: L, ch: null, blk: -1 };
    }
    const lf = makeLeaf(L, ox, oz);
    lf.pin = (f >> 1) & 3; lf.sl = (f >> 3) & 3;
    if (lf.pin > L) throw bad();
    if (f & 32) { need(2); lf.h.fill(dv.getUint16(o, true) * kh); o += 2; } else { need(PP * 2); for (let i = 0; i < PP; i++, o += 2) lf.h[i] = dv.getUint16(o, true) * kh; }
    if (f & 64) { need(1); lf.s.fill(bytes[o++]); } else { need(PP); lf.s.set(bytes.subarray(o, o + PP)); o += PP; }
    if (f & 128) {
      need(PP * 2);
      lf.b = new Float32Array(PP);
      for (let i = 0; i < PP; i++, o += 2) { const v = dv.getUint16(o, true); lf.b[i] = v === 65535 ? NaN : v * kb; }
    }
    return lf;
  };
  const tiles = new Map();
  for (let j = 0; j < T._ntz; j++) {
    for (let i = 0; i < T._ntx; i++) {
      const tx = T._tx0 + i, tz = T._tz0 + j;
      tiles.set(tkey(tx, tz), node(0, tx * TILE, tz * TILE));
    }
  }
  if (o !== bytes.length) throw bad();
  return tiles;
}

// ---------- отрисовка кусками ----------
// Сетка рисуется кусками 128×128 м (2×2 плитки), привязанными к мировой сетке. В куске — блоки по 17×17 вершин,
// по блоку на лист. Треугольники всех блоков одинаковы, поэтому индекс общий на все куски рельефа: кусок рисует
// столько блоков, сколько у него листьев (drawRange). Невидимые куски не рисуются, правка обновляет только
// свои листья, а при дроблении и слиянии — свой кусок. Вершины листа за краем карты стягиваются на край
// (треугольники там вырождаются), поэтому карта может кончаться посреди квадрата.
// Вдали у куска другой индекс — через несколько вершин (updateLod, js/lod.js); сами вершины те же.
const CHUNK_TILES = 2;
/** Общий индекс на cap блоков 17×17 (по 16×16 клеток, по два треугольника). */
function leafIndex(cap) {
  const idx = cap * PP > 65536 ? new Uint32Array(cap * N * N * 6) : new Uint16Array(cap * N * N * 6);
  let k = 0;
  for (let b = 0; b < cap; b++) {
    const o = b * PP;
    for (let iz = 0; iz < N; iz++) {
      for (let ix = 0; ix < N; ix++) {
        const a = o + iz * P + ix, b1 = a + 1, c = a + P, d = c + 1;
        idx[k++] = a; idx[k++] = b1; idx[k++] = d;
        idx[k++] = a; idx[k++] = d; idx[k++] = c;
      }
    }
  }
  return new THREE.BufferAttribute(idx, 1);
}
/** Добавить к атрибуту диапазон для отправки в видеопамять, слив его с ещё не отправленным. */
function addRange(a, start, count) {
  const r = a.updateRanges;
  if (r.length) {
    const s = Math.min(r[0].start, start), e = Math.max(r[0].start + r[0].count, start + count);
    r[0].start = s; r[0].count = e - s;
  } else a.addUpdateRange(start, count);
  a.needsUpdate = true;
}

// ---------- источники точек для построения дерева ----------
// { M — самый мелкий уровень, который нужен; h, s, b — высота, слой и высота без горизонталей в точке (x, z) }.
function flatSampler(h0) { return { M: 0, h: () => h0, s: () => 0, b: null }; }
/** Равномерная сетка resX × resZ с шагом cell (старый формат, загрузка проекта). */
function gridSampler(T, H, S, B, h0) {
  const { resX, resZ, cell, x0, z0 } = T;
  const at = (A, x, z) => {
    const fx = clamp((x - x0) / cell, 0, resX - 1), fz = clamp((z - z0) / cell, 0, resZ - 1);
    const ix = Math.min(Math.floor(fx), resX - 2), iz = Math.min(Math.floor(fz), resZ - 2);
    const tx = fx - ix, tz = fz - iz, i = iz * resX + ix;
    if (resX < 2 || resZ < 2) return A[Math.round(fz) * resX + Math.round(fx)];
    const a = tx > 0 ? (A[i] * (1 - tx) + A[i + 1] * tx) : A[i];
    if (tz <= 0) return a;
    const c = tx > 0 ? (A[i + resX] * (1 - tx) + A[i + resX + 1] * tx) : A[i + resX];
    return a * (1 - tz) + c * tz;
  };
  return {
    M: levelForStep(cell),
    h: H ? (x, z) => at(H, x, z) : () => h0,
    s: S ? (x, z) => S[Math.round(clamp((z - z0) / cell, 0, resZ - 1)) * resX + Math.round(clamp((x - x0) / cell, 0, resX - 1))] : () => 0,
    b: B ? (x, z) => at(B, x, z) : null,
  };
}

const sameShape = (a, b) => a.x0 === b.x0 && a.z0 === b.z0 && a.sizeX === b.sizeX && a.sizeZ === b.sizeZ;
const shapeOf = (t) => ({ x0: t.x0, z0: t.z0, sizeX: t.sizeX, sizeZ: t.sizeZ });

export class Terrain {
  /**
   * @param {object} o
   * sizeX, sizeZ — размеры в метрах; x0, z0 — юго-западный угол; cell — шаг сетки сохранения и выгрузки (1 м).
   * heights, splat, base — необязательно: равномерная сетка resX × resZ (старый формат проекта).
   * Для старых проектов поддерживается { size, resolution }.
   */
  constructor(o = {}) {
    const cell = o.cell ?? (o.resolution && o.size ? o.size / (o.resolution - 1) : 1);
    const half = (v) => Math.round(v * 2) / 2; // края карты — на сетке 0,5 м (самый мелкий шаг)
    this.cell = cell;
    this.sizeX = half(o.sizeX ?? o.size ?? 256);
    this.sizeZ = half(o.sizeZ ?? o.size ?? 256);
    this.x0 = half(o.x0 ?? 0);
    this.z0 = half(o.z0 ?? 0);
    this.resX = Math.round(this.sizeX / cell) + 1;
    this.resZ = Math.round(this.sizeZ / cell) + 1;
    this.maxHeight = o.maxHeight ?? 60;
    // базовая высота: ровная земля нового мира; на ней же новая полоса, если при расширении не продолжать край
    this.baseHeight = clamp(o.baseHeight ?? 5, 0, this.maxHeight);
    const n = this.resX * this.resZ;
    if ((o.heights && o.heights.length !== n) || (o.splat && o.splat.length !== n)) throw new Error(t('Размер данных рельефа не совпадает с размером карты'));
    this._x1 = this.x0 + this.sizeX;
    this._z1 = this.z0 + this.sizeZ;
    this.customLayers = normalizeCustomLayers(o.customLayers);
    this._colorsFromLayers();

    this.version = 0; // растёт при каждом изменении высот/слоёв (для кэшей 2D-вида и миникарты)
    this.gridUniform = { value: 1 };
    this.levelsUniform = { value: 0 }; // показать шаг сетки (кисть «Детализация»)

    // плитки: плотный массив по прямоугольнику плиток, которые задевает карта
    this._tx0 = Math.floor(this.x0 / TILE);
    this._tz0 = Math.floor(this.z0 / TILE);
    this._ntx = Math.max(1, Math.ceil(this._x1 / TILE) - this._tx0);
    this._ntz = Math.max(1, Math.ceil(this._z1 / TILE) - this._tz0);
    this._tiles = new Array(this._ntx * this._ntz);
    this._udirty = new Set();  // плитки, изменённые после последнего refreshCopy/undoCopy (там patchTo ищет правки)
    this._pending = new Set(); // плитки, которые укрупнить в конце мазка (endStroke)
    this._rebuild = new Set(); // куски отрисовки, где поменялось деление
    this._refresh = new Set(); // листья, чьи вершины пересчитать
    this._opKeys = null;       // плитки, задетые текущей операцией
    this._chunks = null;
    const lb = o.base?.length === n ? o.base : null;
    const given = o._tiles ?? (o.tree ? decodeTree(o.tree, this) : null); // tree — блок из encodeTree (файл проекта)
    const smp = o._sampler ?? (o.heights || o.splat || lb ? gridSampler(this, o.heights, o.splat, lb, o.baseHeight ?? 5) : flatSampler(o.baseHeight ?? 5));
    for (let j = 0; j < this._ntz; j++) {
      for (let i = 0; i < this._ntx; i++) {
        const tx = this._tx0 + i, tz = this._tz0 + j;
        this._tiles[j * this._ntx + i] = given?.get(tkey(tx, tz)) ?? this._buildNode(0, tx * TILE, tz * TILE, smp);
      }
    }
    o._prepare?.(this);
    this._alignAll();
    this._balanceAll();
    this._conformAll();
    for (const key of this._tileKeys()) this._udirty.add(key); // первая заплатка сравнивает всю карту

    // Подложка (зоны, дороги, реки): canvas на весь террейн; верх canvas = север.
    const k = Math.min(4, 2048 / Math.max(this.sizeX, this.sizeZ));
    this.overlayCanvas = document.createElement('canvas');
    this.overlayCanvas.width = Math.max(16, Math.round(this.sizeX * k));
    this.overlayCanvas.height = Math.max(16, Math.round(this.sizeZ * k));
    this.overlayTexture = new THREE.CanvasTexture(this.overlayCanvas);
    this.overlayTexture.colorSpace = THREE.SRGBColorSpace;
    this.overlayTexture.anisotropy = 4;
    this.material = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.material.onBeforeCompile = (shader) => {
      shader.uniforms.uGrid = this.gridUniform;
      shader.uniforms.uLevels = this.levelsUniform;
      shader.uniforms.uOverlay = { value: this.overlayTexture };
      shader.uniforms.uOrigin = { value: new THREE.Vector2(this.x0, this.z0) };
      shader.uniforms.uSize = { value: new THREE.Vector2(this.sizeX, this.sizeZ) };
      shader.uniforms.uUnder = UNDERLAY.tex;
      shader.uniforms.uUnderRect = UNDERLAY.rect;
      shader.uniforms.uUnderAlpha = UNDERLAY.alpha;
      shader.vertexShader = 'varying vec3 vWPos;\nvarying float vPLLevel;\n'
        + 'vec3 plSrgbToLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c)); }\n'
        + shader.vertexShader.replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\n  vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;'
        ).replace(
          '#include <color_vertex>',
          // цвет вершины хранится в sRGB; четвёртый байт — уровень квадрата (для показа шага сетки), не прозрачность
          '#include <color_vertex>\n  vColor.rgb = plSrgbToLinear(vColor.rgb);\n  vPLLevel = vColor.a;\n  vColor.a = 1.0;'
        );
      shader.fragmentShader = 'varying vec3 vWPos;\nvarying float vPLLevel;\nuniform float uGrid;\nuniform float uLevels;\nuniform sampler2D uOverlay;\nuniform vec2 uOrigin;\nuniform vec2 uSize;\nuniform sampler2D uUnder;\nuniform vec4 uUnderRect;\nuniform float uUnderAlpha;\n'
        // шум оттенка по мировой сетке 1 м — не зависит от шага сетки рельефа
        + 'float plHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }\n'
        + 'float plNoise(vec2 p) { vec2 i = floor(p), f = fract(p); return mix(mix(plHash(i), plHash(i + vec2(1.0, 0.0)), f.x), mix(plHash(i + vec2(0.0, 1.0)), plHash(i + vec2(1.0, 1.0)), f.x), f.y); }\n'
        + shader.fragmentShader.replace(
          '#include <color_fragment>',
          `#include <color_fragment>
        vec2 gp = vec2(vWPos.x, -vWPos.z);
        vec2 fwn = fwidth(gp);
        float nfw = max(fwn.x, fwn.y);
        diffuseColor.rgb *= mix(0.965, 0.93 + 0.07 * plNoise(gp), 1.0 - smoothstep(0.35, 1.0, nfw));
        if (uLevels > 0.5) {
          float lv = floor(vPLLevel * 3.0 + 0.5);
          vec3 tint = lv < 1.5 ? vec3(0.25, 0.55, 1.0) : lv < 2.5 ? vec3(0.3, 0.9, 0.35) : vec3(1.0, 0.55, 0.15);
          diffuseColor.rgb = mix(diffuseColor.rgb, tint, lv < 0.5 ? 0.0 : 0.3);
          float stp = 4.0 / exp2(lv);
          vec2 gs = gp / stp;
          vec2 dg = abs(fract(gs - 0.5) - 0.5) / fwidth(gs);
          float ln = (1.0 - min(min(dg.x, dg.y), 1.0)) * (1.0 - smoothstep(0.25, 0.6, nfw / stp));
          diffuseColor.rgb *= 1.0 - ln * 0.4;
        }
        if (uUnderAlpha > 0.0) {
          vec2 uvU = (vec2(vWPos.x, -vWPos.z) - uUnderRect.xy) / (uUnderRect.zw - uUnderRect.xy);
          if (uvU.x >= 0.0 && uvU.x <= 1.0 && uvU.y >= 0.0 && uvU.y <= 1.0) {
            vec4 un = texture2D(uUnder, uvU);
            diffuseColor.rgb = mix(diffuseColor.rgb, un.rgb, un.a * uUnderAlpha);
          }
        }
        vec4 ov = texture2D(uOverlay, (vec2(vWPos.x, -vWPos.z) - uOrigin) / uSize);
        diffuseColor.rgb = mix(diffuseColor.rgb, ov.rgb, ov.a);
        if (uGrid > 0.5) {
          vec2 g = vWPos.xz;
          vec2 fw = fwidth(g);
          vec2 d1 = abs(fract(g - 0.5) - 0.5) / fw;
          float l1 = (1.0 - min(min(d1.x, d1.y), 1.0)) * (1.0 - smoothstep(0.15, 0.4, max(fw.x, fw.y)));
          vec2 g10 = g / 10.0;
          vec2 d10 = abs(fract(g10 - 0.5) - 0.5) / fwidth(g10);
          float l10 = (1.0 - min(min(d10.x, d10.y), 1.0)) * (1.0 - smoothstep(1.5, 4.0, max(fw.x, fw.y)));
          diffuseColor.rgb *= 1.0 - l1 * 0.18;
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.08), l10 * 0.4);
        }`
        );
    };
    this.mesh = this._buildMesh();
  }

  /** Все слои окраски: встроенные (0…7) и свои (8…). */
  get layers() { return [...TERRAIN_LAYERS, ...this.customLayers]; }

  _colorsFromLayers() {
    this.layerColors = this.layers.map((l) => new THREE.Color(l.color));
    // colorLut[слой · 3 + канал] — байт sRGB для цвета вершины (оттенок шума добавляет шейдер)
    const lut = new Uint8Array(this.layerColors.length * 3);
    this.layerColors.forEach((col, li) => {
      lut[li * 3] = Math.round(linearToSrgb(col.r) * 255);
      lut[li * 3 + 1] = Math.round(linearToSrgb(col.g) * 255);
      lut[li * 3 + 2] = Math.round(linearToSrgb(col.b) * 255);
    });
    this.colorLut = lut;
  }

  /**
   * Заменить свои слои. remap — массив «старый индекс → новый» (после удаления слоя); точки удалённого слоя
   * и слоёв за концом списка становятся слоем 0.
   */
  setCustomLayers(list, remap = null) {
    this.customLayers = normalizeCustomLayers(list);
    this._colorsFromLayers();
    const n = this.layers.length;
    this._eachLeaf((lf) => {
      const S = lf.s;
      for (let i = 0; i < PP; i++) {
        let v = S[i];
        if (remap) v = remap[v] ?? v;
        S[i] = v < n ? v : 0;
      }
    });
    for (const key of this._tileKeys()) this._udirty.add(key);
    if (this._chunks) this.refreshAll();
  }

  /** Границы в мировых координатах. */
  get bounds() {
    return { minX: this.x0, minZ: this.z0, maxX: this._x1, maxZ: this._z1 };
  }
  /** Центр карты [x, z]. */
  get center() { return [this.x0 + this.sizeX / 2, this.z0 + this.sizeZ / 2]; }

  contains(x, z) {
    return x >= this.x0 && x <= this._x1 && z >= this.z0 && z <= this._z1;
  }

  // ---------- плитки ----------
  _tileKeys() {
    const out = [];
    for (let j = 0; j < this._ntz; j++) for (let i = 0; i < this._ntx; i++) out.push(tkey(this._tx0 + i, this._tz0 + j));
    return out;
  }
  _slot(tx, tz) {
    const i = tx - this._tx0, j = tz - this._tz0;
    return i < 0 || j < 0 || i >= this._ntx || j >= this._ntz ? -1 : j * this._ntx + i;
  }
  _slotOfKey(key) { return this._slot(Math.floor(key / 65536) - 32768, (key % 65536) - 32768); }
  _tileByKey(key) { const s = this._slotOfKey(key); return s < 0 ? null : this._tiles[s]; }
  _eachLeaf(fn) { for (const r of this._tiles) eachLeaf(r, fn); }
  _eachNode(fn) {
    const go = (n) => { fn(n); if (n.kids) for (const k of n.kids) go(k); };
    for (const r of this._tiles) go(r);
  }

  /** Рельеф для файла проекта: деление сетки, точки, закрепления — двоичный блок (см. encodeTree). */
  encodeTree() { return encodeTree(this); }

  /** Лист с точкой (x, z) или null, если там нет плитки. На линии деления — восточный/северный. */
  _leafAt(x, z) {
    const s = this._slot(Math.floor(x / TILE), Math.floor(z / TILE));
    return s < 0 ? null : descend(this._tiles[s], x, z);
  }
  /** Лист с точкой (x, z) внутри карты (на дальнем краю карты — последняя плитка). */
  _leafIn(x, z) {
    let i = Math.floor(x / TILE) - this._tx0, j = Math.floor(z / TILE) - this._tz0;
    if (i >= this._ntx) i = this._ntx - 1; else if (i < 0) i = 0;
    if (j >= this._ntz) j = this._ntz - 1; else if (j < 0) j = 0;
    return descend(this._tiles[j * this._ntx + i], x, z);
  }
  /** Плитки (номера в массиве: i0, i1, j0, j1), чей квадрат с краями задевает box. */
  _tileRange(box) {
    const r = (a, b, o, n) => [Math.max(0, Math.ceil(a / TILE) - 1 - o), Math.min(n - 1, Math.floor(b / TILE) - o)];
    return [...r(box.minX, box.maxX, this._tx0, this._ntx), ...r(box.minZ, box.maxZ, this._tz0, this._ntz)];
  }
  /** Обойти листья, чей квадрат (с краями) пересекает box = { minX, minZ, maxX, maxZ }. */
  _leavesIn(box, fn) {
    const [i0, i1, j0, j1] = this._tileRange(box);
    const visit = (n) => {
      const S = SIZE[n.L];
      if (n.ox > box.maxX || n.ox + S < box.minX || n.oz > box.maxZ || n.oz + S < box.minZ) return;
      if (n.kids) for (const k of n.kids) visit(k);
      else fn(n);
    };
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) visit(this._tiles[j * this._ntx + i]);
  }
  /** Квадрат (с краями) задевает карту не только краем. */
  _inMap(n) {
    const S = SIZE[n.L];
    return n.ox < this._x1 && n.ox + S > this.x0 && n.oz < this._z1 && n.oz + S > this.z0;
  }

  /** Отметить изменение квадрата: для отмены (плитка), для отрисовки (struct — деление, иначе — значения). */
  _mark(n, struct) {
    const tx = Math.floor(n.ox / TILE), tz = Math.floor(n.oz / TILE), key = tkey(tx, tz);
    this._udirty.add(key);
    this._opKeys?.add(key);
    if (struct) { const c = this._chunkIdx(tx, tz); if (c >= 0) this._rebuild.add(c); } else this._refresh.add(n);
  }

  // ---------- построение, дробление, укрупнение ----------
  _sampleLeaf(L, ox, oz, smp) {
    const lf = makeLeaf(L, ox, oz), st = STEP[L];
    const bv = smp.b ? new Float32Array(PP) : null;
    let anyB = false;
    for (let j = 0; j < P; j++) {
      const z = clamp(oz + j * st, this.z0, this._z1);
      for (let i = 0; i < P; i++) {
        const x = clamp(ox + i * st, this.x0, this._x1), k = j * P + i;
        lf.h[k] = smp.h(x, z);
        lf.s[k] = smp.s(x, z);
        if (bv) { const v = smp.b(x, z); bv[k] = v; if (v === v) anyB = true; }
      }
    }
    if (anyB) lf.b = bv;
    return lf;
  }

  /** Квадрат уровня L из источника smp: лист, если он передаёт источник в пределах допуска, иначе — четверти. */
  _buildNode(L, ox, oz, smp) {
    const lf = this._sampleLeaf(L, ox, oz, smp);
    if (L >= MAX_LEVEL) return lf;
    if (!this._misaligned(L, ox, oz) && (L >= smp.M || this._represents(lf, smp))) return lf;
    const S = SIZE[L + 1];
    lf.kids = [this._buildNode(L + 1, ox, oz, smp), this._buildNode(L + 1, ox + S, oz, smp),
      this._buildNode(L + 1, ox, oz + S, smp), this._buildNode(L + 1, ox + S, oz + S, smp)];
    lf.h = lf.s = lf.b = null;
    return lf;
  }

  /**
   * Лист передаёт источник на его самой мелкой сетке (в пределах карты): высоты в допуске, base, слои —
   * ближайшей точкой листа (разные слои — только на уровень крупнее источника, как при слиянии в _collapse).
   */
  _represents(lf, smp) {
    const st = STEP[lf.L], fs = STEP[smp.M], q = Math.round(st / fs), n = N * q, H = lf.h, Bv = lf.b, LS = lf.s;
    let layer = -1, uni = true, nan = -1;
    for (let j = 0; j <= n; j++) {
      const z = lf.oz + j * fs;
      if (z < this.z0 || z > this._z1) continue;
      const fz = j / q, iz = Math.min(Math.floor(fz), N - 1), tz = fz - iz;
      for (let i = 0; i <= n; i++) {
        const x = lf.ox + i * fs;
        if (x < this.x0 || x > this._x1) continue;
        const fx = i / q, ix = Math.min(Math.floor(fx), N - 1), tx = fx - ix, k = iz * P + ix;
        const v = (H[k] * (1 - tx) + H[k + 1] * tx) * (1 - tz) + (H[k + P] * (1 - tx) + H[k + P + 1] * tx) * tz;
        if (Math.abs(smp.h(x, z) - v) > DETAIL_TOL) return false;
        const s = smp.s(x, z);
        if (s !== LS[Math.round(fz) * P + Math.round(fx)]) return false;
        if (layer < 0) layer = s; else if (s !== layer) { if (lf.L + 1 < smp.M) return false; uni = false; }
        if (smp.b) {
          const b = smp.b(x, z), isN = b !== b ? 1 : 0;
          if (nan < 0) nan = isN; else if (nan !== isN) return false;
          if (!isN && (!Bv || Math.abs(bilNaN(Bv, k, tx, tz) - b) > DETAIL_TOL)) return false;
        }
      }
    }
    if (!uni) lf.sl = smp.M;
    return true;
  }

  /** Край карты проходит внутри квадрата не по его сетке — такой квадрат должен быть мельче. */
  _misaligned(L, ox, oz) {
    if (L >= MAX_LEVEL) return false;
    const S = SIZE[L], st = STEP[L];
    const off = (v, o) => v > o && v < o + S && (v - o) % st !== 0;
    const acrossZ = oz < this._z1 && oz + S > this.z0, acrossX = ox < this._x1 && ox + S > this.x0;
    return (acrossZ && (off(this.x0, ox) || off(this._x1, ox))) || (acrossX && (off(this.z0, oz) || off(this._z1, oz)));
  }

  /** Раздробить лист на четыре (точная интерполяция — форма не меняется). Соседи крупнее дробятся раньше (2:1). */
  _split(lf) {
    const L = lf.L, S = SIZE[L], hS = S / 2;
    for (const [x, z] of [[lf.ox - EPS, lf.oz + hS], [lf.ox + S + EPS, lf.oz + hS], [lf.ox + hS, lf.oz - EPS], [lf.ox + hS, lf.oz + S + EPS]]) {
      const nb = this._leafAt(x, z);
      if (nb && nb.L < L) this._split(nb);
    }
    const H = lf.h, Sp = lf.s, Bv = lf.b;
    const kids = [makeLeaf(L + 1, lf.ox, lf.oz), makeLeaf(L + 1, lf.ox + hS, lf.oz), makeLeaf(L + 1, lf.ox, lf.oz + hS), makeLeaf(L + 1, lf.ox + hS, lf.oz + hS)];
    for (let c = 0; c < 4; c++) {
      const kd = kids[c], bx = (c & 1) * 8, bz = (c >> 1) * 8, KH = kd.h, KS = kd.s;
      kd.pin = lf.pin; kd.err = lf.err; kd.sl = lf.sl;
      const KB = Bv ? (kd.b = new Float32Array(PP)) : null;
      for (let j = 0; j < P; j++) {
        const oz = j & 1, pz = bz + (j >> 1);
        for (let i = 0; i < P; i++) {
          const ox = i & 1, a = pz * P + bx + (i >> 1), d = j * P + i;
          // слой — ближайшей точки, при равенстве — восточной/северной (как layerAt)
          KS[d] = Sp[a + (oz ? P : 0) + ox];
          if (ox && oz) {
            KH[d] = (H[a] + H[a + 1] + H[a + P] + H[a + P + 1]) / 4;
            if (KB) KB[d] = (Bv[a] + Bv[a + 1] + Bv[a + P] + Bv[a + P + 1]) / 4;
          } else if (ox) {
            KH[d] = (H[a] + H[a + 1]) / 2;
            if (KB) KB[d] = (Bv[a] + Bv[a + 1]) / 2;
          } else if (oz) {
            KH[d] = (H[a] + H[a + P]) / 2;
            if (KB) KB[d] = (Bv[a] + Bv[a + P]) / 2;
          } else {
            KH[d] = H[a];
            if (KB) KB[d] = Bv[a];
          }
        }
      }
    }
    lf.kids = kids;
    lf.h = lf.s = lf.b = null;
    lf.ch = null; lf.blk = -1;
    this._mark(lf, true);
  }

  /** Есть сосед по краю квадрата n уровня lvl или мельче. */
  _hasFinerNeighbor(n, lvl) {
    if (lvl > MAX_LEVEL) return false;
    const S = SIZE[n.L], d = SIZE[lvl], m = S / d;
    for (let k = 0; k < m; k++) {
      const a = (k + 0.5) * d;
      let nb = this._leafAt(n.ox - EPS, n.oz + a); if (nb && nb.L >= lvl) return true;
      nb = this._leafAt(n.ox + S + EPS, n.oz + a); if (nb && nb.L >= lvl) return true;
      nb = this._leafAt(n.ox + a, n.oz - EPS); if (nb && nb.L >= lvl) return true;
      nb = this._leafAt(n.ox + a, n.oz + S + EPS); if (nb && nb.L >= lvl) return true;
    }
    return false;
  }

  /** Точки посередине края листа, где сосед крупнее, — на крае соседа (иначе щель). Возвращает, менялось ли что-то. */
  _conformLeaf(lf) {
    const S = SIZE[lf.L], hS = S / 2, H = lf.h, Sp = lf.s, Bv = lf.b;
    let changed = false;
    for (let side = 0; side < 4; side++) {
      const nb = side === 0 ? this._leafAt(lf.ox - EPS, lf.oz + hS) : side === 1 ? this._leafAt(lf.ox + S + EPS, lf.oz + hS)
        : side === 2 ? this._leafAt(lf.ox + hS, lf.oz - EPS) : this._leafAt(lf.ox + hS, lf.oz + S + EPS);
      if (!nb || nb.L >= lf.L) continue;
      const base = side === 1 ? N : side === 3 ? N * P : 0, d = side < 2 ? P : 1;
      for (let t = 1; t < N; t += 2) {
        const k = base + t * d, a = k - d, b = k + d;
        const v = Math.fround((H[a] + H[b]) / 2);
        if (H[k] !== v) { H[k] = v; changed = true; }
        if (Sp[k] !== Sp[b]) { Sp[k] = Sp[b]; changed = true; }
        if (Bv) {
          const w = Math.fround((Bv[a] + Bv[b]) / 2);
          if (Bv[k] !== w && (Bv[k] === Bv[k] || w === w)) { Bv[k] = w; changed = true; }
        }
      }
    }
    return changed;
  }

  /**
   * Слить квадрат n в один лист. Без force — только если ошибка (с уже внесённой) не больше допуска, внутри один
   * слой и base везде или нигде. Всегда: закрепления не мельче n, соседи не мельче чем вдвое, край карты на сетке.
   */
  _collapse(n, force) {
    const L = n.L, S = SIZE[L], st = STEP[L];
    if (this._misaligned(L, n.ox, n.oz) || this._hasFinerNeighbor(n, L + 2)) return false;
    const leaves = [];
    eachLeaf(n, (lf) => leaves.push(lf));
    let pin = 0, sl = L;
    for (const lf of leaves) { if (lf.pin > pin) pin = lf.pin; if (lf.sl > sl) sl = lf.sl; }
    if (pin > L) return false;
    const h = new Float32Array(PP), s = new Uint8Array(PP);
    let b = null;
    for (let j = 0; j < P; j++) {
      for (let i = 0; i < P; i++) {
        const x = n.ox + i * st, z = n.oz + j * st, lf = descend(n, x, z), ls = STEP[lf.L];
        const k = Math.round((z - lf.oz) / ls) * P + Math.round((x - lf.ox) / ls), d = j * P + i;
        h[d] = lf.h[k]; s[d] = lf.s[k];
        if (lf.b && lf.b[k] === lf.b[k]) { b ??= new Float32Array(PP).fill(NaN); b[d] = lf.b[k]; }
      }
    }
    let err = 0, uni = true;
    if (!force) {
      // слой и base точек листьев должны передаваться крупной сеткой точно: слой — ближайшей точки
      // (как layerAt), base — интерполяцией (NaN там же, где был). Слои разные — только если они заданы
      // не мельче сетки листьев: иначе точки той, более мелкой сетки после слияния сдвинули бы край слоя.
      let layer0 = -1;
      for (const lf of leaves) {
        const ls = STEP[lf.L], LH = lf.h, LS = lf.s, LB = lf.b;
        for (let j = 0; j < P; j++) {
          const z = lf.oz + j * ls;
          if (z < this.z0 || z > this._z1) continue;
          const fz = (z - n.oz) / st, iz = Math.min(Math.floor(fz), N - 1), tz = fz - iz;
          for (let i = 0; i < P; i++) {
            const x = lf.ox + i * ls;
            if (x < this.x0 || x > this._x1) continue;
            const fx = (x - n.ox) / st, ix = Math.min(Math.floor(fx), N - 1), tx = fx - ix, k0 = iz * P + ix, kk = j * P + i;
            const v = (h[k0] * (1 - tx) + h[k0 + 1] * tx) * (1 - tz) + (h[k0 + P] * (1 - tx) + h[k0 + P + 1] * tx) * tz;
            const e = Math.abs(LH[kk] - v) + lf.err;
            if (e > DETAIL_TOL) return false;
            if (e > err) err = e;
            if (LS[kk] !== s[Math.round(fz) * P + Math.round(fx)]) return false;
            if (layer0 < 0) layer0 = LS[kk]; else if (LS[kk] !== layer0) uni = false;
            const bv = LB ? LB[kk] : NaN, pv = b ? bilNaN(b, k0, tx, tz) : NaN;
            if (bv !== bv ? pv === pv : !(Math.abs(pv - bv) <= DETAIL_TOL)) return false;
          }
        }
      }
    }
    if (force || uni) sl = L;
    else if (sl > L + 1) return false;
    n.kids = null; n.h = h; n.s = s; n.b = b; n.pin = pin; n.err = err; n.sl = sl; n.ch = null; n.blk = -1;
    this._mark(n, true);
    // соседи на уровень мельче: их точки посередине стыка — по новому краю
    const q = S / 4;
    for (const a of [q, 3 * q]) {
      for (const [x, z] of [[n.ox - EPS, n.oz + a], [n.ox + S + EPS, n.oz + a], [n.ox + a, n.oz - EPS], [n.ox + a, n.oz + S + EPS]]) {
        const nb = this._leafAt(x, z);
        if (nb && nb.L === L + 1 && this._conformLeaf(nb)) this._mark(nb, false);
      }
    }
    return true;
  }

  /** Попробовать слить квадраты дерева n сверху вниз. force = { cx, cz, r } — огрубить с потерей в круге. */
  /** Слить квадрат n, где можно; force(n) — квадраты, которые сливаются и с потерей деталей (иначе — в допуске). */
  _tryCollapse(n, force) {
    if (!n.kids) return false;
    if ((!force || force(n)) && this._collapse(n, !!force)) return true;
    let any = false;
    for (const k of n.kids) if (this._tryCollapse(k, force)) any = true;
    return any;
  }

  /** Укрупнить плитки keys в пределах допуска (за один вызов ошибка не накапливается сверх DETAIL_TOL). */
  _coarsen(keys) {
    const roots = [...keys].map((k) => this._tileByKey(k)).filter(Boolean);
    for (const r of roots) eachLeaf(r, (lf) => { lf.err = 0; });
    for (let pass = 0; pass < 4; pass++) {
      let any = false;
      for (const r of roots) if (this._tryCollapse(r, null)) any = true;
      if (!any) break;
    }
  }

  _alignAll() {
    for (let pass = 0; pass < 4; pass++) {
      const bad = [];
      this._eachLeaf((lf) => { if (this._misaligned(lf.L, lf.ox, lf.oz)) bad.push(lf); });
      if (!bad.length) return;
      for (const lf of bad) if (!lf.kids) this._split(lf);
    }
  }
  _balanceAll() {
    for (let changed = true; changed;) {
      changed = false;
      const bad = [];
      this._eachLeaf((lf) => { if (this._hasFinerNeighbor(lf, lf.L + 2)) bad.push(lf); });
      for (const lf of bad) if (!lf.kids) { this._split(lf); changed = true; }
    }
  }
  _conformAll() { this._eachLeaf((lf) => this._conformLeaf(lf)); }

  // ---------- отрисовка ----------
  _chunkIdx(tx, tz) {
    if (!this._chunks) return -1;
    const kx = Math.floor(tx / CHUNK_TILES) - this._kx0, kz = Math.floor(tz / CHUNK_TILES) - this._kz0;
    return kx < 0 || kz < 0 || kx >= this._nkx || kz >= this._nkz ? -1 : kz * this._nkx + kx;
  }

  _buildMesh() {
    this._kx0 = Math.floor(this._tx0 / CHUNK_TILES);
    this._kz0 = Math.floor(this._tz0 / CHUNK_TILES);
    this._nkx = Math.floor((this._tx0 + this._ntx - 1) / CHUNK_TILES) - this._kx0 + 1;
    this._nkz = Math.floor((this._tz0 + this._ntz - 1) / CHUNK_TILES) - this._kz0 + 1;
    this._indexes = new Map();
    this._coarse = new Map(); // индексы огрублённых кусков: шаг и деление куска → индекс
    const group = new THREE.Group();
    group.name = 'terrain';
    this._chunks = [];
    for (let kz = 0; kz < this._nkz; kz++) {
      for (let kx = 0; kx < this._nkx; kx++) {
        const mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
        mesh.name = 'terrain-chunk';
        group.add(mesh);
        const ch = { idx: this._chunks.length, kx: kx + this._kx0, kz: kz + this._kz0, mesh, geom: null, leaves: [], pos: null, nrm: null, col: null,
          box: new THREE.Box3(), step: 0, fine: 0, detail: null, sig: null };
        this._chunks.push(ch);
        this._buildChunk(ch);
      }
    }
    this.mesh = group;
    return group;
  }

  /** Общий индекс для куска из n листьев (вместимость — степень двойки, до 256 листьев: 4 плитки по 64). */
  _leafIndex(n) {
    const cap = n <= 16 ? 16 : n <= 32 ? 32 : n <= 64 ? 64 : n <= 128 ? 128 : 256;
    let a = this._indexes.get(cap);
    if (!a) { a = leafIndex(cap); this._indexes.set(cap, a); }
    return a;
  }

  _buildChunk(ch) {
    const leaves = [];
    for (let dz = 0; dz < CHUNK_TILES; dz++) {
      for (let dx = 0; dx < CHUNK_TILES; dx++) {
        const s = this._slot(ch.kx * CHUNK_TILES + dx, ch.kz * CHUNK_TILES + dz);
        if (s >= 0) eachLeaf(this._tiles[s], (lf) => { if (this._inMap(lf)) leaves.push(lf); });
      }
    }
    const n = leaves.length, V = n * PP;
    ch.leaves = leaves;
    ch.pos = new Float32Array(V * 3);
    ch.nrm = new Int8Array(V * 4);  // нормаль и цвет — по 4 байта (четвёртый — выравнивание/уровень), а не по 12
    ch.col = new Uint8Array(V * 4);
    leaves.forEach((lf, k) => { lf.ch = ch; lf.blk = k; });
    ch.step = 0; // новый кусок рисуется целиком, пока updateLod не решит иначе
    ch.fine = Math.min(...leaves.map((lf) => STEP[lf.L]));
    ch.detail = ch.sig = null;
    for (const lf of leaves) this._fillLeaf(lf, ch.pos, ch.nrm, ch.col);
    const geom = new THREE.BufferGeometry();
    if (n) { geom.setIndex(this._leafIndex(n)); geom.setDrawRange(0, n * N * N * 6); }
    geom.setAttribute('position', new THREE.BufferAttribute(ch.pos, 3));
    geom.setAttribute('normal', new THREE.BufferAttribute(ch.nrm, 4, true));
    geom.setAttribute('color', new THREE.BufferAttribute(ch.col, 4, true));
    geom.boundingSphere = new THREE.Sphere();
    const old = ch.mesh.geometry;
    ch.mesh.geometry = geom;
    ch.geom = geom;
    ch.mesh.visible = n > 0;
    if (old) { old.setIndex(null); old.dispose(); } // общий индекс остаётся — им рисуют другие куски
    this._fitChunkSphere(ch);
  }

  /** Шаг для наклона в точке края листа: мельчайший из листа и соседа в точке (x, z) за краем. */
  _edgeStep(x, z, st) {
    const nb = this._leafAt(x, z);
    return nb && STEP[nb.L] < st ? STEP[nb.L] : st;
  }
  _minStepAt(x, z, st) {
    for (const [dx, dz] of [[-EPS, -EPS], [EPS, -EPS], [-EPS, EPS], [EPS, EPS]]) st = this._edgeStep(x + dx, z + dz, st);
    return st;
  }

  /**
   * Вершины листа lf в его блоке: позиция, нормаль, цвет. Нормаль — по разностям высот через точку; на краю листа
   * шаг — мельчайший из квадратов, что делят точку, — у общих вершин соседей нормали совпадают.
   */
  _fillLeaf(lf, pos, nrm, col) {
    const st = STEP[lf.L], S = SIZE[lf.L], hS = S / 2, H = lf.h, Sp = lf.s;
    const minX = this.x0, minZ = this.z0, maxX = this._x1, maxZ = this._z1;
    const LUT = this.colorLut, nL = this.layerColors.length, lvl = lf.L * 85;
    const es = [this._edgeStep(lf.ox - EPS, lf.oz + hS, st), this._edgeStep(lf.ox + S + EPS, lf.oz + hS, st),
      this._edgeStep(lf.ox + hS, lf.oz - EPS, st), this._edgeStep(lf.ox + hS, lf.oz + S + EPS, st)];
    const v0 = lf.blk * PP;
    for (let j = 0; j < P; j++) {
      const zr = lf.oz + j * st, z = zr < minZ ? minZ : zr > maxZ ? maxZ : zr, jj = Math.round((z - lf.oz) / st);
      for (let i = 0; i < P; i++) {
        // вершина за краем карты — на краю (её треугольники вырождаются)
        const xr = lf.ox + i * st, x = xr < minX ? minX : xr > maxX ? maxX : xr, ii = Math.round((x - lf.ox) / st);
        const k = jj * P + ii, v = v0 + j * P + i;
        pos[v * 3] = x; pos[v * 3 + 1] = H[k]; pos[v * 3 + 2] = -z;
        let dx, dz;
        if (ii > 0 && ii < N && jj > 0 && jj < N && x - st >= minX && x + st <= maxX && z - st >= minZ && z + st <= maxZ) {
          dx = (H[k + 1] - H[k - 1]) / (2 * st);
          dz = (H[k + P] - H[k - P]) / (2 * st);
        } else {
          const ex = ii === 0 || ii === N, ez = jj === 0 || jj === N;
          const s2 = ex && ez ? this._minStepAt(x, z, st) : ex ? es[ii === 0 ? 0 : 1] : ez ? es[jj === 0 ? 2 : 3] : st;
          const xw = Math.max(x - s2, minX), xe = Math.min(x + s2, maxX), zs = Math.max(z - s2, minZ), zn = Math.min(z + s2, maxZ);
          dx = xe > xw ? (this.heightAt(xe, z) - this.heightAt(xw, z)) / (xe - xw) : 0;
          dz = zn > zs ? (this.heightAt(x, zn) - this.heightAt(x, zs)) / (zn - zs) : 0;
        }
        // нормаль в координатах Three: (-dh/dx, 1, +dh/dz_north)
        const kk = 127 / Math.hypot(dx, 1, dz);
        nrm[v * 4] = Math.round(-dx * kk); nrm[v * 4 + 1] = Math.round(kk); nrm[v * 4 + 2] = Math.round(dz * kk);
        const o = (Sp[k] < nL ? Sp[k] : 0) * 3;
        col[v * 4] = LUT[o]; col[v * 4 + 1] = LUT[o + 1]; col[v * 4 + 2] = LUT[o + 2]; col[v * 4 + 3] = lvl;
      }
    }
  }

  /** Сфера вокруг куска для отсечения невидимого. */
  _fitChunkSphere(ch) {
    const p = ch.pos, sph = ch.geom.boundingSphere;
    if (!p.length) { sph.center.set(0, 0, 0); sph.radius = 0; ch.box.makeEmpty(); return; }
    let ax = Infinity, bx = -Infinity, lo = Infinity, hi = -Infinity, az = Infinity, bz = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i], y = p[i + 1], z = p[i + 2];
      if (x < ax) ax = x; if (x > bx) bx = x;
      if (y < lo) lo = y; if (y > hi) hi = y;
      if (z < az) az = z; if (z > bz) bz = z;
    }
    sph.center.set((ax + bx) / 2, (lo + hi) / 2, (az + bz) / 2);
    sph.radius = Math.hypot(bx - ax, hi - lo, bz - az) / 2;
    ch.box.min.set(ax, lo, az);
    ch.box.max.set(bx, hi, bz);
  }

  /**
   * Перед кадром: дальние куски рисовать крупнее — клетка не больше нескольких пикселей. height — высота вида, px.
   * Ошибку огрубления кусок считает один раз после правки; на это — не больше budgetMs за кадр, остальные ждут.
   */
  updateLod(camera, height, { budgetMs = 4 } = {}) {
    if (!this._chunks || !(height > 0)) return;
    const scale = pxPerMeter(camera, height), t0 = performance.now();
    for (const ch of this._chunks) {
      if (!ch.leaves.length) continue;
      const k = scale(ch.box);
      let step = 0;
      if (canCoarsen(k, ch.fine)) {
        if (!ch.detail) {
          if (performance.now() - t0 > budgetMs) continue;
          const s0 = ch.leaves[0].s[0];
          ch.detail = { fine: ch.fine, errs: coarseErrors(ch.leaves, STEP, ch.pos), painted: ch.leaves.some((lf) => lf.s.some((v) => v !== s0)) };
        }
        step = pickStep(k, ch.detail, ch.step);
      }
      if (step !== ch.step) this._setStep(ch, step);
    }
  }

  /** Индекс куска под шаг step (0 — все вершины). У кусков с одинаковым делением индекс общий. */
  _setStep(ch, step) {
    ch.step = step;
    if (!step) {
      ch.geom.setIndex(this._leafIndex(ch.leaves.length));
      ch.geom.setDrawRange(0, ch.leaves.length * N * N * 6);
      return;
    }
    const S = CHUNK_TILES * TILE, x0 = ch.kx * S, z0 = ch.kz * S;
    ch.sig ??= ch.leaves.map((lf) => `${lf.L}:${lf.ox - x0}:${lf.oz - z0}`).join();
    const key = `${step}|${ch.sig}`;
    let a = this._coarse.get(key);
    if (!a) {
      if (this._coarse.size >= 256) this._coarse.delete(this._coarse.keys().next().value);
      a = coarseIndex(ch.leaves, STEP, step, { minX: x0, minZ: z0, maxX: x0 + S, maxZ: z0 + S });
      this._coarse.set(key, a);
    }
    ch.geom.setIndex(a);
    ch.geom.setDrawRange(0, a.count);
  }

  /** Пересчитать вершины листьев в box (с запасом: нормали соседей зависят от высот рядом). */
  _refreshBox(box, pad = 2 * STEP[0]) {
    this._leavesIn({ minX: box.minX - pad, minZ: box.minZ - pad, maxX: box.maxX + pad, maxZ: box.maxZ + pad }, (lf) => this._refresh.add(lf));
  }

  /** Довести отрисовку до данных: перестроить куски с новым делением, обновить вершины изменённых листьев. */
  _syncMesh() {
    if (this._batchBrush) { this._meshPending = true; return; }
    this.version++;
    if (!this._chunks) return;
    for (const c of this._rebuild) this._buildChunk(this._chunks[c]);
    const upd = new Set();
    for (const lf of this._refresh) {
      const ch = lf.ch;
      if (lf.kids || !ch || this._rebuild.has(ch.idx) || ch.leaves[lf.blk] !== lf) continue;
      this._fillLeaf(lf, ch.pos, ch.nrm, ch.col);
      const at = ch.geom.attributes;
      addRange(at.position, lf.blk * PP * 3, PP * 3);
      addRange(at.normal, lf.blk * PP * 4, PP * 4);
      addRange(at.color, lf.blk * PP * 4, PP * 4);
      upd.add(ch);
    }
    for (const ch of upd) { this._fitChunkSphere(ch); ch.detail = null; }
    this._rebuild.clear();
    this._refresh.clear();
  }

  refreshAll() {
    if (!this._chunks) return;
    for (const ch of this._chunks) this._rebuild.add(ch.idx);
    this._syncMesh();
  }

  setGrid(on) { this.gridUniform.value = on ? 1 : 0; }
  /** Показать шаг сетки рельефа: цвет и линии по уровню квадратов. */
  setDetailView(on) { this.levelsUniform.value = on ? 1 : 0; }

  // ---------- чтение ----------

  /** Высота (м) в мировой точке x (восток), z (север). Билинейная интерполяция, за краем — значение края. */
  heightAt(x, z) {
    if (x !== x || z !== z) return NaN;
    x = x < this.x0 ? this.x0 : x > this._x1 ? this._x1 : x;
    z = z < this.z0 ? this.z0 : z > this._z1 ? this._z1 : z;
    const lf = this._leafIn(x, z), st = STEP[lf.L];
    const fx = (x - lf.ox) / st, fz = (z - lf.oz) / st;
    const ix = Math.min(Math.floor(fx), N - 1), iz = Math.min(Math.floor(fz), N - 1);
    const tx = fx - ix, tz = fz - iz, i = iz * P + ix, H = lf.h;
    return (H[i] * (1 - tx) + H[i + 1] * tx) * (1 - tz) + (H[i + P] * (1 - tx) + H[i + P + 1] * tx) * tz;
  }

  /** Слой краски в точке (ближайшая точка сетки). */
  layerAt(x, z) {
    if (x !== x || z !== z) return 0;
    x = clamp(x, this.x0, this._x1); z = clamp(z, this.z0, this._z1);
    const lf = this._leafIn(x, z), st = STEP[lf.L];
    return lf.s[Math.round((z - lf.oz) / st) * P + Math.round((x - lf.ox) / st)];
  }

  /** Высота без горизонталей в точке; NaN — точка не под горизонталями. */
  _baseAt(x, z) {
    x = clamp(x, this.x0, this._x1); z = clamp(z, this.z0, this._z1);
    const lf = this._leafIn(x, z);
    if (!lf.b) return NaN;
    const st = STEP[lf.L], fx = (x - lf.ox) / st, fz = (z - lf.oz) / st;
    const ix = Math.min(Math.floor(fx), N - 1), iz = Math.min(Math.floor(fz), N - 1);
    return bilNaN(lf.b, iz * P + ix, fx - ix, fz - iz);
  }

  /** Шаг сетки рельефа (м) в точке. */
  stepAt(x, z) { return STEP[this._leafIn(clamp(x, this.x0, this._x1), clamp(z, this.z0, this._z1)).L]; }

  /** Самый мелкий шаг сетки рельефа на карте, м. */
  finestStep() { return this._finestStep(this.bounds); }

  /** Самый мелкий шаг сетки среди квадратов, задевающих box. */
  _finestStep(box) {
    let L = 0;
    this._leavesIn(box, (lf) => { if (lf.L > L) L = lf.L; });
    return STEP[L];
  }

  /**
   * Где в box сетка мельче step: по плитке и шагу — прямоугольник таких квадратов в пределах box
   * { minX, minZ, maxX, maxZ, step }, от крупного шага к мелкому. Правка на сетке step пишет туда интерполяцию
   * своих точек — свои детали эти места сохранят, если их точки править отдельно, на их шаге.
   */
  finerParts(box, step) {
    const parts = new Map();
    this._leavesIn(box, (lf) => {
      const st = STEP[lf.L], S = SIZE[lf.L];
      if (st >= step || !this._inMap(lf)) return;
      const minX = Math.max(box.minX, lf.ox), maxX = Math.min(box.maxX, lf.ox + S);
      const minZ = Math.max(box.minZ, lf.oz), maxZ = Math.min(box.maxZ, lf.oz + S);
      if (minX >= maxX || minZ >= maxZ) return;
      const key = `${Math.floor(lf.ox / TILE)},${Math.floor(lf.oz / TILE)},${lf.L}`, p = parts.get(key);
      if (!p) { parts.set(key, { minX, minZ, maxX, maxZ, step: st }); return; }
      p.minX = Math.min(p.minX, minX); p.maxX = Math.max(p.maxX, maxX);
      p.minZ = Math.min(p.minZ, minZ); p.maxZ = Math.max(p.maxZ, maxZ);
    });
    return [...parts.values()].sort((a, b) => b.step - a.step);
  }

  /** Сколько листьев каждого уровня (шаг 4, 2, 1, 0,5 м) и точек в них. */
  leafStats() {
    const leaves = [0, 0, 0, 0];
    let pinned = 0;
    this._eachLeaf((lf) => { if (this._inMap(lf)) { leaves[lf.L]++; if (lf.pin) pinned++; } });
    return { leaves, pinned, points: leaves.reduce((a, b) => a + b, 0) * PP };
  }

  // ---------- Доступ к сетке для других модулей ----------

  /**
   * Копия точек равномерной сетки в прямоугольнике мира box = { minX, minZ, maxX, maxZ } (как bounds) и ещё pad
   * точек с каждой стороны; null — прямоугольник вне карты. Правку вернуть writeRegion.
   * Сетка — мировые кратные шага: opts.step или (по умолчанию) cell, но не крупнее самого мелкого квадрата в box —
   * так правка не теряет мелкие детали. Для чтения всей карты передавайте step явно (иначе мелкий участок
   * сделает мелкой всю копию). opts.maxStep — шаг не крупнее этого (узкое русло ручья). С opts.exact — ещё exact:
   * 1 там, где точка области — точка сетки рельефа (её высота хранится, а не интерполируется), иначе 0.
   * Поля: x0, z0 — мировые координаты первой точки; cell — шаг; w, h — число точек по x и z;
   * heights, splat — по строкам с юга, индекс iz * w + ix; с opts.base — base: высоты без горизонталей
   * (NaN — точка не под горизонталями) или null, если в области горизонтали рельеф не меняли.
   */
  readRegion(box, { pad = 0, base = false, step, maxStep = Infinity, exact = false } = {}) {
    const st = step ?? STEP[levelForStep(Math.min(this.cell, this._finestStep(box), maxStep))];
    const kx0 = Math.max(Math.ceil(this.x0 / st), Math.floor(box.minX / st) - pad), kx1 = Math.min(Math.floor(this._x1 / st), Math.ceil(box.maxX / st) + pad);
    const kz0 = Math.max(Math.ceil(this.z0 / st), Math.floor(box.minZ / st) - pad), kz1 = Math.min(Math.floor(this._z1 / st), Math.ceil(box.maxZ / st) + pad);
    if (!(kx0 <= kx1 && kz0 <= kz1)) return null;
    const w = kx1 - kx0 + 1, h = kz1 - kz0 + 1, x0 = kx0 * st, z0 = kz0 * st;
    const r = { ix0: Math.round((x0 - this.x0) / st), iz0: Math.round((z0 - this.z0) / st), w, h, x0, z0, cell: st,
      heights: new Float32Array(w * h), splat: new Uint8Array(w * h) };
    if (exact) r.exact = new Uint8Array(w * h);
    const anyB = this._sampleGrid(r, base);
    if (base && !anyB) r.base = null;
    return r;
  }

  /** Заполнить r.heights, r.splat (и r.base, если wantBase) значениями поверхности. Возвращает, был ли где-то base. */
  _sampleGrid(r, wantBase) {
    const { x0, z0, cell: st, w, h } = r, RH = r.heights, RS = r.splat;
    const RB = wantBase ? (r.base = new Float32Array(w * h).fill(NaN)) : null;
    const RE = r.exact ?? null;
    let anyB = false;
    this._leavesIn({ minX: x0, minZ: z0, maxX: x0 + (w - 1) * st, maxZ: z0 + (h - 1) * st }, (lf) => {
      const ls = STEP[lf.L], S = SIZE[lf.L];
      const ia = Math.max(0, Math.ceil((lf.ox - x0) / st)), ib = Math.min(w - 1, Math.floor((lf.ox + S - x0) / st));
      const ja = Math.max(0, Math.ceil((lf.oz - z0) / st)), jb = Math.min(h - 1, Math.floor((lf.oz + S - z0) / st));
      if (ia > ib || ja > jb) return;
      const H = lf.h, Sp = lf.s, Bv = RB ? lf.b : null;
      if (Bv) anyB = true;
      for (let j = ja; j <= jb; j++) {
        const fz = (z0 + j * st - lf.oz) / ls, iz = Math.min(Math.floor(fz), N - 1), tz = fz - iz, rz = Math.round(fz) * P;
        for (let i = ia; i <= ib; i++) {
          const fx = (x0 + i * st - lf.ox) / ls, ix = Math.min(Math.floor(fx), N - 1), tx = fx - ix, k = iz * P + ix, o = j * w + i;
          RH[o] = (H[k] * (1 - tx) + H[k + 1] * tx) * (1 - tz) + (H[k + P] * (1 - tx) + H[k + P + 1] * tx) * tz;
          RS[o] = Sp[rz + Math.round(fx)];
          if (RE) RE[o] = fx % 1 === 0 && fz % 1 === 0 ? 1 : 0;
          if (Bv) RB[o] = bilNaN(Bv, k, tx, tz);
        }
      }
    });
    return anyB;
  }

  /**
   * Записать правку области из readRegion: только точки, которые отличаются. Квадраты с изменёнными точками
   * дробятся до шага области, сетка обновляется там же. Пишутся поля, которые есть: heights, splat,
   * base (NaN — убрать точку из-под горизонталей; null — не трогать). Квадраты мельче шага области получают
   * интерполяцию области там, где рядом есть изменённые точки.
   * opts.coarsen (по умолчанию да) — сразу укрупнить задетые плитки; кисть откладывает это до endStroke.
   * opts.tol — разница высот, которая не считается правкой (м). Возвращает число изменённых точек области.
   */
  writeRegion(r, { coarsen = true, tol = 0 } = {}) {
    const { x0, z0, cell: st, w, h } = r;
    const x1 = x0 + (w - 1) * st, z1 = z0 + (h - 1) * st;
    if (!(x0 >= this.x0 && z0 >= this.z0 && x1 <= this._x1 && z1 <= this._z1)) throw new RangeError('Terrain.writeRegion: region is outside the map');
    const Lt = STEP.indexOf(st);
    if (Lt < 0 || x0 % st !== 0 || z0 % st !== 0) throw new RangeError('Terrain.writeRegion: region step must be 4, 2, 1 or 0.5 m on the world grid');
    const rh = r.heights ?? null, rs = r.splat ?? null, rb = r.base ?? null;
    const cur = { x0, z0, cell: st, w, h, heights: new Float32Array(w * h), splat: new Uint8Array(w * h) };
    this._sampleGrid(cur, !!rb);
    const chg = new Uint8Array(w * h);
    let cnt = 0, bx0 = w, bx1 = -1, bz0 = h, bz1 = -1;
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const o = j * w + i;
        let c = false;
        if (rh) { const a = rh[o], v = cur.heights[o]; if (Math.abs(a - v) > Math.max(tol, 1e-6 * Math.max(1, Math.abs(v)))) c = true; }
        if (!c && rs && rs[o] !== cur.splat[o]) c = true;
        if (!c && rb) {
          const a = rb[o], v = cur.base[o];
          if (a === a ? !(v === v && Math.abs(a - v) <= 1e-6 * Math.max(1, Math.abs(v))) : v === v) c = true;
        }
        if (c) {
          chg[o] = 1; cnt++;
          if (i < bx0) bx0 = i; if (i > bx1) bx1 = i; if (j < bz0) bz0 = j; if (j > bz1) bz1 = j;
        }
      }
    }
    if (!cnt) return 0;
    // сумма изменённых точек по прямоугольникам: «есть ли правка в квадрате» за O(1)
    const sw = w + 1, sat = new Int32Array(sw * (h + 1));
    for (let j = 0; j < h; j++) {
      let row = 0;
      for (let i = 0; i < w; i++) { row += chg[j * w + i]; sat[(j + 1) * sw + i + 1] = sat[j * sw + i + 1] + row; }
    }
    const any = (ax, az, S) => {
      const ia = Math.max(0, Math.ceil((ax - x0) / st)), ib = Math.min(w - 1, Math.floor((ax + S - x0) / st));
      const ja = Math.max(0, Math.ceil((az - z0) / st)), jb = Math.min(h - 1, Math.floor((az + S - z0) / st));
      if (ia > ib || ja > jb) return false;
      return sat[(jb + 1) * sw + ib + 1] - sat[ja * sw + ib + 1] - sat[(jb + 1) * sw + ia] + sat[ja * sw + ia] > 0;
    };
    const cb = { minX: x0 + bx0 * st, maxX: x0 + bx1 * st, minZ: z0 + bz0 * st, maxZ: z0 + bz1 * st };
    this._opKeys = new Set();
    // 1. квадраты с изменёнными точками — до шага области
    const refine = (n) => {
      const S = SIZE[n.L];
      if (n.ox > cb.maxX || n.ox + S < cb.minX || n.oz > cb.maxZ || n.oz + S < cb.minZ) return;
      if (!n.kids) {
        if (n.L >= Lt || !any(n.ox, n.oz, S)) return;
        this._split(n);
      }
      for (const k of n.kids) refine(k);
    };
    this._tilesIn(cb, refine);
    // 2. записать точки во все квадраты, где они есть
    const touched = [];
    this._leavesIn(cb, (lf) => {
      const ls = STEP[lf.L], S = SIZE[lf.L];
      if (ls > st || !any(lf.ox, lf.oz, S)) return;
      const q = Math.round(st / ls);
      const ia = Math.max(0, Math.ceil((x0 - lf.ox) / ls)), ib = Math.min(N, Math.floor((x1 - lf.ox) / ls));
      const ja = Math.max(0, Math.ceil((z0 - lf.oz) / ls)), jb = Math.min(N, Math.floor((z1 - lf.oz) / ls));
      let wrote = false;
      for (let j = ja; j <= jb; j++) {
        const gz = Math.round((lf.oz + j * ls - z0) / ls), rz = Math.floor(gz / q), fz = gz - rz * q;
        for (let i = ia; i <= ib; i++) {
          const gx = Math.round((lf.ox + i * ls - x0) / ls), rx = Math.floor(gx / q), fx = gx - rx * q, k = j * P + i;
          if (!fx && !fz) {
            const o = rz * w + rx;
            if (!chg[o]) continue;
            if (rh) lf.h[k] = rh[o];
            if (rs && lf.s[k] !== rs[o]) { lf.s[k] = rs[o]; if (lf.sl < lf.L) lf.sl = lf.L; }
            if (rb) setBase(lf, k, rb[o]);
          } else {
            // точка квадрата между точками области — по ним, если хоть одна изменилась
            const rx1 = fx ? rx + 1 : rx, rz1 = fz ? rz + 1 : rz;
            const o00 = rz * w + rx, o10 = rz * w + rx1, o01 = rz1 * w + rx, o11 = rz1 * w + rx1;
            if (!(chg[o00] | chg[o10] | chg[o01] | chg[o11])) continue;
            const tx = fx / q, tz = fz / q;
            if (rh) lf.h[k] = (rh[o00] * (1 - tx) + rh[o10] * tx) * (1 - tz) + (rh[o01] * (1 - tx) + rh[o11] * tx) * tz;
            if (rs) {
              const v = rs[(tz >= 0.5 ? rz1 : rz) * w + (tx >= 0.5 ? rx1 : rx)];
              if (lf.s[k] !== v) { lf.s[k] = v; if (lf.sl < lf.L) lf.sl = lf.L; }
            }
            if (rb) { // точки с нулевым весом не участвуют: NaN в них не портит результат
              const a = tx > 0 ? rb[o00] * (1 - tx) + rb[o10] * tx : rb[o00];
              const c = tx > 0 ? rb[o01] * (1 - tx) + rb[o11] * tx : rb[o01];
              setBase(lf, k, tz > 0 ? a * (1 - tz) + c * tz : a);
            }
          }
          wrote = true;
        }
      }
      if (wrote) touched.push(lf);
    });
    for (const lf of touched) { this._conformLeaf(lf); this._mark(lf, false); }
    this._refreshBox(cb);
    const keys = this._opKeys;
    this._opKeys = null;
    if (coarsen) {
      this._opKeys = new Set();
      this._coarsen(this._near(keys));
      this._opKeys = null;
    } else for (const k of keys) this._pending.add(k);
    this._syncMesh();
    return cnt;
  }

  /** Плитки keys и их соседи (дробление по правилу 2:1 задевает соседние плитки). */
  _near(keys) {
    const out = new Set();
    for (const key of keys) {
      const tx = Math.floor(key / 65536) - 32768, tz = (key % 65536) - 32768;
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) if (this._slot(tx + dx, tz + dz) >= 0) out.add(tkey(tx + dx, tz + dz));
    }
    return out;
  }

  /** Обойти высоты карты на сетке cell (resX × resZ точек, как в сохранении), полосами: fn(r, row0). */
  _scan(fn) {
    const { resX, resZ, cell } = this;
    for (let a = 0; a < resZ; a += 64) {
      const h = Math.min(64, resZ - a);
      const r = { x0: this.x0, z0: this.z0 + a * cell, cell, w: resX, h, heights: new Float32Array(resX * h), splat: new Uint8Array(resX * h) };
      this._sampleGrid(r, false);
      fn(r, a);
    }
  }

  /** Обойти все высоты карты на сетке cell: fn(h). */
  forEachHeight(fn) {
    this._scan((r) => { for (const h of r.heights) fn(h); });
  }

  /** Пересчитать все высоты (и высоты без горизонталей) функцией fn(h) → h; сетка обновляется. */
  mapHeights(fn) {
    this._eachLeaf((lf) => {
      const H = lf.h, B = lf.b;
      for (let i = 0; i < PP; i++) H[i] = fn(H[i]);
      if (B) for (let i = 0; i < PP; i++) if (B[i] === B[i]) B[i] = fn(B[i]);
    });
    for (const key of this._tileKeys()) this._udirty.add(key);
    this.refreshAll();
  }

  /** Сколько точек сетки cell покрыто каждым слоем: массив по индексу слоя (layers). */
  layerCounts() {
    const c = new Array(this.layers.length).fill(0);
    this._scan((r) => { for (const v of r.splat) c[v < c.length ? v : 0]++; });
    return c;
  }

  /** Наименьшая, наибольшая и средняя высота на сетке cell; minAt, maxAt — где они (первая такая точка с юго-запада), [x, z]. */
  stats() {
    let min = Infinity, max = -Infinity, sum = 0, lo = 0, hi = 0, n = 0;
    this._scan((r, a) => {
      const H = r.heights;
      for (let i = 0; i < H.length; i++) {
        const h = H[i];
        if (h < min) { min = h; lo = a * r.w + i; }
        if (h > max) { max = h; hi = a * r.w + i; }
        sum += h; n++;
      }
    });
    const at = (i) => [this.x0 + (i % this.resX) * this.cell, this.z0 + Math.floor(i / this.resX) * this.cell];
    return { min, max, mean: sum / n, minAt: at(lo), maxAt: at(hi) };
  }

  /** Пересечение луча Three.js с картой высот. Возвращает {x, y, z} в мировых координатах или null. */
  raycast(ray) {
    const ox = ray.origin.x, oy = ray.origin.y, oz = -ray.origin.z;
    const dx = ray.direction.x, dy = ray.direction.y, dz = -ray.direction.z;
    let t0 = 0, t1 = 1e6;
    const clip = (o, d, min, max) => {
      if (Math.abs(d) < 1e-9) { if (o < min || o > max) t1 = -1; return; }
      let a = (min - o) / d, b = (max - o) / d;
      if (a > b) [a, b] = [b, a];
      t0 = Math.max(t0, a); t1 = Math.min(t1, b);
    };
    clip(ox, dx, this.x0, this._x1);
    clip(oz, dz, this.z0, this._z1);
    clip(oy, dy, -1, this.maxHeight + 1);
    if (t1 <= t0) return null;
    const above = (t) => (oy + dy * t) - this.heightAt(ox + dx * t, oz + dz * t);
    if (above(t0) < 0) return null;
    const step = this.cell * 0.5;
    let prev = t0;
    for (let t = t0 + step; ; t += step) {
      const tt = Math.min(t, t1);
      if (above(tt) <= 0) {
        let lo = prev, hi = tt;
        for (let k = 0; k < 14; k++) {
          const mid = (lo + hi) / 2;
          if (above(mid) > 0) lo = mid; else hi = mid;
        }
        const x = ox + dx * hi, z = oz + dz * hi;
        return { x, y: this.heightAt(x, z), z };
      }
      prev = tt;
      if (tt >= t1) return null;
    }
  }

  // ---------- кисть ----------

  /** Шаг кисти над box: по радиусу, не крупнее самого мелкого квадрата там; край карты в кисти — на её сетке. */
  _brushStep(box, radius) {
    let st = Math.min(brushStep(radius), this._finestStep(box));
    const off = (v, a, b) => v >= a && v <= b && v % st !== 0;
    while (st > STEP[MAX_LEVEL] && (off(this.x0, box.minX, box.maxX) || off(this._x1, box.minX, box.maxX)
      || off(this.z0, box.minZ, box.maxZ) || off(this._z1, box.minZ, box.maxZ))) st /= 2;
    return st;
  }

  /**
   * Применить кисть. type: raise|lower|smooth|flatten|noise|paint|detail. cx, cz — мировые координаты.
   * Рельеф дробится под кистью до её шага; укрупнение — в endStroke (кнопка отпущена). Возвращает число
   * изменённых точек (у detail — 0).
   * detail: opts.detail — 1 или 0.5 (закрепить шаг сетки) или 'coarse' (огрубить); opts.invert меняет направление.
   */
  applyBrush(type, cx, cz, radius, strength, dt, opts = {}) {
    if (type === 'detail') { this._detailBrush(cx, cz, radius, opts); return 0; }
    const box = { minX: cx - radius, minZ: cz - radius, maxX: cx + radius, maxZ: cz + radius };
    const r = this.readRegion(box, { step: this._brushStep(box, radius), pad: 1 });
    if (!r) return 0;
    const { w, h, cell: st, x0, z0 } = r, H = r.heights;
    const r2 = radius * radius;
    const rate = strength * dt;
    const sign = opts.invert ? -1 : 1;
    let any = false;
    for (let iz = 0; iz < h; iz++) {
      for (let ix = 0; ix < w; ix++) {
        const wx = x0 + ix * st, wz = z0 + iz * st;
        const px = wx - cx, pz = wz - cz;
        const d2 = px * px + pz * pz;
        if (d2 > r2) continue;
        any = true;
        const t = Math.sqrt(d2) / radius;
        const fall = (1 - t * t) ** 2;
        const i = iz * w + ix;
        switch (type) {
          case 'raise': H[i] += sign * fall * rate * 12; break;
          case 'lower': H[i] -= sign * fall * rate * 12; break;
          case 'flatten': H[i] += (opts.target - H[i]) * Math.min(1, fall * rate * 10); break;
          case 'noise': H[i] += sign * (fbm(wx / 9, wz / 9) * 2 - 1) * fall * rate * 10; break;
          case 'smooth': {
            let sum = 0, cnt = 0;
            for (let kz = -1; kz <= 1; kz++) {
              const zz = iz + kz; if (zz < 0 || zz >= h) continue;
              for (let kx = -1; kx <= 1; kx++) {
                const xx = ix + kx; if (xx < 0 || xx >= w) continue;
                sum += H[zz * w + xx]; cnt++;
              }
            }
            H[i] += (sum / cnt - H[i]) * Math.min(1, fall * rate * 12);
            break;
          }
          case 'paint': if (t < 0.85) r.splat[i] = opts.layer; break;
        }
        if (H[i] < 0) H[i] = 0; else if (H[i] > this.maxHeight) H[i] = this.maxHeight;
      }
    }
    return any ? this.writeRegion(r, { coarsen: false }) : 0;
  }

  /** Несколько отпечатков между кадрами меняют данные сразу, а геометрию обновляют один раз. */
  batchBrush(draw) {
    this._batchBrush = true;
    try { draw(); } finally {
      this._batchBrush = false;
      if (this._meshPending) { this._meshPending = false; this._syncMesh(); }
    }
  }

  /** Конец мазка: укрупнить плитки, которые кисть раздробила. Возвращает, было ли что укрупнять. */
  endStroke() {
    if (!this._pending.size) return false;
    const keys = this._near(this._pending);
    this._pending.clear();
    this._coarsen(keys);
    this._syncMesh();
    return true;
  }

  _detailBrush(cx, cz, radius, opts) {
    const box = { minX: cx - radius, minZ: cz - radius, maxX: cx + radius, maxZ: cz + radius };
    const hit = (n) => {
      const S = SIZE[n.L], dx = clamp(cx, n.ox, n.ox + S) - cx, dz = clamp(cz, n.oz, n.oz + S) - cz;
      return dx * dx + dz * dz <= radius * radius;
    };
    // огрубляются с потерей квадраты, чей центр в круге: чем шире кисть, тем крупнее сетка
    const inside = (n) => { const S = SIZE[n.L]; return Math.hypot(n.ox + S / 2 - cx, n.oz + S / 2 - cz) <= radius; };
    this._detail(box, hit, inside, opts);
  }

  /**
   * Детализация прямоугольником box = { minX, minZ, maxX, maxZ }; opts — как у кисти «Детализация» (detail: 1 | 0.5 |
   * 'coarse', invert — наоборот). Мельчает и закрепляется сетка квадратов, которые заходят в рамку; с потерей мелких
   * деталей огрубляются только квадраты целиком в рамке, остальные — в пределах допуска (как после мазка: endStroke).
   */
  detailZone(box, opts = {}) {
    const hit = (n) => { const S = SIZE[n.L]; return n.ox < box.maxX && n.ox + S > box.minX && n.oz < box.maxZ && n.oz + S > box.minZ; };
    const inside = (n) => { const S = SIZE[n.L]; return n.ox >= box.minX && n.ox + S <= box.maxX && n.oz >= box.minZ && n.oz + S <= box.maxZ; };
    return this._detail(box, hit, inside, opts);
  }

  /**
   * Кисть или рамка «Детализация»: hit(n) — квадрат задет, inside(n) — огрублять его с потерей деталей.
   * Возвращает, изменились ли деление или закрепления (укрупнение в допуске — позже, в endStroke).
   */
  _detail(box, hit, inside, { detail = 1, invert = false } = {}) {
    const coarse = (detail === 'coarse') !== !!invert;
    let changed = false;
    if (!coarse) {
      const Lt = detail === 0.5 ? MAX_LEVEL : MAX_LEVEL - 1;
      const go = (n) => {
        if (!this._inMap(n) || !hit(n)) return;
        if (!n.kids) {
          if (n.L >= Lt) { if (n.pin < Lt) { n.pin = Lt; this._mark(n, false); changed = true; } return; }
          this._split(n);
          changed = true;
        }
        for (const k of n.kids) go(k);
      };
      this._tilesIn(box, go);
    } else {
      this._leavesIn(box, (lf) => { if (lf.pin && hit(lf)) { lf.pin = 0; this._mark(lf, false); changed = true; } });
      // inside — слить с потерей; снятые закрепления дают укрупнить и соседние квадраты в пределах допуска (endStroke)
      this._tilesIn(box, (root) => {
        if (this._tryCollapse(root, inside)) changed = true;
        this._pending.add(tkey(root.ox / TILE, root.oz / TILE));
      });
    }
    this._syncMesh();
    return changed;
  }

  _tilesIn(box, fn) {
    const [i0, i1, j0, j1] = this._tileRange(box);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) fn(this._tiles[j * this._ntx + i]);
  }

  // ---------- расширение ----------

  /**
   * Новый террейн, расширенный на amount метров в сторону dir ('north' | 'south' | 'east' | 'west').
   * Новая полоса продолжает высоты края (без обрыва) и покрыта слоем 0 (трава). Прежние плитки переносятся как есть.
   * opts.flat — высота (м): полоса — ровная земля на ней, от края к ней — плавный переход (EXTEND_RAMP, не длиннее полосы).
   */
  extended(dir, amount, { flat = null } = {}) {
    let { x0, z0, sizeX, sizeZ } = this;
    if (dir === 'east') sizeX += amount;
    else if (dir === 'west') { x0 -= amount; sizeX += amount; }
    else if (dir === 'north') sizeZ += amount;
    else { z0 -= amount; sizeZ += amount; }
    const ob = this.bounds;
    const inOld = (x, z) => x >= ob.minX && x <= ob.maxX && z >= ob.minZ && z <= ob.maxZ;
    const edge = dir === 'east' ? { ...ob, minX: ob.maxX } : dir === 'west' ? { ...ob, maxX: ob.minX } : dir === 'north' ? { ...ob, minZ: ob.maxZ } : { ...ob, maxZ: ob.minZ };
    let anyB = false;
    this._eachLeaf((lf) => { if (lf.b) anyB = true; });
    const ramp = Math.min(EXTEND_RAMP, amount), level = flat === null ? 0 : clamp(flat, 0, this.maxHeight);
    // насколько точка за прежним краем (в сторону расширения)
    const out = dir === 'east' ? (x) => x - ob.maxX : dir === 'west' ? (x) => ob.minX - x : null;
    const outZ = dir === 'north' ? (z) => z - ob.maxZ : dir === 'south' ? (z) => ob.minZ - z : null;
    const smp = {
      M: levelForStep(this._finestStep(edge)),
      h: flat === null ? (x, z) => this.heightAt(x, z) : (x, z) => {
        const t = smoothstep01((out ? out(x) : outZ(z)) / ramp), e = this.heightAt(x, z);
        return e + (level - e) * t;
      },
      s: (x, z) => (inOld(x, z) ? this.layerAt(x, z) : 0),
      b: anyB ? (x, z) => (inOld(x, z) ? this._baseAt(x, z) : NaN) : null,
    };
    const tiles = new Map();
    for (const key of this._tileKeys()) tiles.set(key, cloneNode(this._tileByKey(key)));
    return new Terrain({
      cell: this.cell, maxHeight: this.maxHeight, baseHeight: this.baseHeight, customLayers: this.customLayers,
      sizeX, sizeZ, x0, z0, _tiles: tiles, _sampler: smp,
      _prepare: (T) => { for (const key of tiles.keys()) { const r = T._tileByKey(key); if (r) T._fixOutside(r, ob, smp); } },
    });
  }

  /** Перенесённая плитка: части квадратов за прежним краем карты — продолжение края (см. extended). */
  _fixOutside(n, ob, smp) {
    const S = SIZE[n.L], x1 = n.ox + S, z1 = n.oz + S;
    if (n.ox >= ob.minX && x1 <= ob.maxX && n.oz >= ob.minZ && z1 <= ob.maxZ) return; // целиком в прежней карте
    if (!this._inMap(n)) return; // вне новой карты — неважно
    if (!(n.ox < ob.maxX && x1 > ob.minX && n.oz < ob.maxZ && z1 > ob.minZ)) { // целиком за прежним краем
      Object.assign(n, this._buildNode(n.L, n.ox, n.oz, smp));
      return;
    }
    if (n.kids) { for (const k of n.kids) this._fixOutside(k, ob, smp); return; }
    const st = STEP[n.L];
    for (let j = 0; j < P; j++) {
      for (let i = 0; i < P; i++) {
        const x = n.ox + i * st, z = n.oz + j * st;
        if (x >= ob.minX && x <= ob.maxX && z >= ob.minZ && z <= ob.maxZ) continue;
        const xc = clamp(x, this.x0, this._x1), zc = clamp(z, this.z0, this._z1), k = j * P + i;
        n.h[k] = smp.h(xc, zc);
        n.s[k] = smp.s(xc, zc);
        if (n.sl < n.L) n.sl = n.L;
        if (smp.b) setBase(n, k, smp.b(xc, zc)); else if (n.b) n.b[k] = NaN;
      }
    }
  }

  // ---------- Отмена: заплатки по плиткам вместо копий всей карты ----------
  // История редактора (js/editor/world.js) держит одну копию рельефа (copyState) и для каждой записи —
  // заплатку (patchTo): прежние деревья плиток, которые правка изменила (и деление, и точки, и закрепления).
  // Заплатка меняется с рельефом местами (applyPatch) и становится обратной — для повтора.
  // Правки ищутся только в плитках, помеченных изменёнными (_mark): всё, что меняет данные, обязано их пометить.

  /** Потолок высоты и свои слои — их отмена хранит целиком (это мало). */
  undoSettings() { return { maxHeight: this.maxHeight, baseHeight: this.baseHeight, customLayers: structuredClone(this.customLayers) }; }

  /** Копия формы и всех плиток — опорная точка для patchTo. Плитки копии и заплаток не меняются. */
  copyState() {
    const tiles = new Map();
    for (const key of this._tileKeys()) tiles.set(key, cloneNode(this._tileByKey(key)));
    return { ...shapeOf(this), tiles };
  }

  /** Копия для отмены, с которой рельеф сейчас совпадает: copyState и снятые пометки изменённых плиток. */
  undoCopy() {
    this._udirty.clear();
    return this.copyState();
  }

  /**
   * Заплатка, которая делает рельеф таким, как копия s (copyState); null — рельеф с ней совпадает.
   * Тот же размер — плитки s, которые отличаются (из помеченных). Другой размер (расширение карты и его отмена) —
   * все отличающиеся плитки; null в заплатке — плитки там нет.
   */
  patchTo(s) {
    const same = sameShape(s, this);
    const keys = same ? this._udirty : new Set([...s.tiles.keys(), ...this._tileKeys()]);
    const tiles = new Map();
    for (const key of keys) {
      const old = s.tiles.get(key) ?? null;
      if (!nodeEq(this._tileByKey(key), old)) tiles.set(key, old);
    }
    if (same && !tiles.size) return null;
    return { ...shapeOf(s), tiles };
  }

  /**
   * Наложить заплатку. Возвращает { terrain, inverse }: terrain — этот рельеф или новый (если сменился размер;
   * тогда этот больше не правят), inverse — заплатка обратно.
   */
  applyPatch(p) {
    const inv = new Map();
    if (sameShape(p, this)) {
      for (const [key, node] of p.tiles) {
        const s = this._slotOfKey(key);
        inv.set(key, this._tiles[s]);
        this._tiles[s] = cloneNode(node);
        const tx = Math.floor(key / 65536) - 32768, tz = (key % 65536) - 32768;
        this._rebuild.add(this._chunkIdx(tx, tz));
        this._refreshBox({ minX: tx * TILE, minZ: tz * TILE, maxX: tx * TILE + TILE, maxZ: tz * TILE + TILE });
      }
      this._rebuild.delete(-1);
      this._syncMesh();
      return { terrain: this, inverse: { ...shapeOf(this), tiles: inv } };
    }
    const tiles = new Map();
    for (const key of this._tileKeys()) tiles.set(key, cloneNode(this._tileByKey(key)));
    for (const [key, node] of p.tiles) {
      inv.set(key, this._tileByKey(key));
      if (node) tiles.set(key, cloneNode(node)); else tiles.delete(key);
    }
    const terrain = new Terrain({
      cell: this.cell, maxHeight: this.maxHeight, baseHeight: this.baseHeight, customLayers: this.customLayers,
      x0: p.x0, z0: p.z0, sizeX: p.sizeX, sizeZ: p.sizeZ, _tiles: tiles,
    });
    return { terrain, inverse: { ...shapeOf(this), tiles: inv } };
  }

  /**
   * Подтянуть копию s (copyState) к рельефу там, где его поменяла заплатка p. Возвращает копию (новую, если сменился размер).
   * После этого копия совпадает с рельефом: пометки изменённых плиток снимаются.
   */
  refreshCopy(s, p) {
    if ((p && !sameShape(p, this)) || !sameShape(s, this)) return this.undoCopy();
    this._udirty.clear();
    if (!p) return s;
    for (const key of p.tiles.keys()) s.tiles.set(key, cloneNode(this._tileByKey(key)));
    return s;
  }

  dispose() {
    // видеопамять индекса освобождается вместе с сеткой, на которой он стоит: раздать сеткам все индексы, и снятые тоже
    const idx = [...this._indexes.values(), ...this._coarse.values()];
    (this._chunks ?? []).forEach((ch, i) => { ch.geom.setIndex(idx[i] ?? null); ch.geom.dispose(); });
    this.material.dispose();
    this.overlayTexture.dispose();
  }
}
