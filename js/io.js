import { DETAIL_STEPS, Terrain } from './terrain.js';
import { normalizeScatter, scatterCount } from './scatter.js';
import { DITCH_EDGES, normalizeContour } from './contours.js';
import { syncJoins, tidyWidths } from './rivers.js';
import { t as tr } from './i18n.js';
import { PRESET_BY_ID, layersOf, KINDS, SCHEMA_VERSION, WALL_TYPES, ZONE_KINDS, PATH_KINDS, WALL_BY_ID, ZONE_BY_ID, PATH_BY_ID, ROAD_SURFACES, SURFACE_BY_ID } from './catalog.js';

// ---------- формат ----------
/** Файл нашего формата `kind` (project | world | scatter | prefab-catalog)?
 *  Файлы, сохранённые до переименования проекта, помечены 'worldsketch/…' — их тоже принимаем. */
export function isFormat(json, kind) {
  const f = json?.format;
  return f === `protolevel/${kind}` || f === `worldsketch/${kind}`;
}

/**
 * Версия файла проекта. Отдельно от SCHEMA_VERSION (world.json, scatter.json, каталог префабов): рельеф проекта
 * меняется, не трогая файлы для ИИ, Unity и Godot.
 * v1 — рельеф сеткой cell (terrain.heights, terrain.splat, terrain.base); v2 — деревом квадратов (terrain.tree).
 */
export const PROJECT_VERSION = 2;

/** Миграции формата: MIGRATIONS[n](json) переводит файл версии n в версию n + 1 (нет шага — файл подходит как есть).
 *  При изменении формата: поднять SCHEMA_VERSION в catalog.js (или PROJECT_VERSION) и добавить сюда шаг. */
const MIGRATIONS = {};

/** Привести файл к текущей версии формата (max — PROJECT_VERSION для проекта). Файл без version считается версией 1. */
export function migrate(json, max = SCHEMA_VERSION) {
  const v = Number.isInteger(json?.version) ? json.version : 1;
  if (v > max) {
    throw new Error(tr('Файл сохранён более новой версией ProtoLevel (формат v{v}, этот редактор понимает до v{max}). Обновите редактор.', { v, max }));
  }
  let out = { ...json, version: v };
  for (let i = v; i < max; i++) out = { ...(MIGRATIONS[i]?.(out) ?? out), version: i + 1 };
  return out;
}

// ---------- base64 ----------
export function bytesToBase64(bytes) {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(s);
}
export function base64ToBytes(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/**
 * Шаги карты высот для экспорта, при которых сетка начинается в углу карты и кончается на её краях
 * (по возрастанию; 0,5 м подходит всегда — края карты на сетке 0,5 м).
 */
export function exportSteps(terrain) {
  const fits = (v, s) => Math.abs(v / s - Math.round(v / s)) < 1e-9;
  const b = terrain.bounds;
  return DETAIL_STEPS.slice().reverse().filter((s) => [b.minX, b.minZ, b.maxX, b.maxZ].every((v) => fits(v, s)));
}
/**
 * Шаг карты высот при экспорте: выбранный (world.exportStep), если он подходит карте, иначе — шаг сетки
 * редактора (cell), но мельче, если на карте есть квадраты мельче (детализация 0,5 м не теряется).
 */
export function exportStep(world) {
  const t = world.terrain, steps = exportSteps(t);
  if (steps.includes(world.exportStep)) return world.exportStep;
  const want = Math.min(t.cell, t.finestStep());
  return steps.filter((s) => s <= want).at(-1) ?? steps[0];
}
/** Размер сетки высот с шагом step: [точек по X, по Z]. */
export function exportResolution(terrain, step) {
  return [Math.round(terrain.sizeX / step) + 1, Math.round(terrain.sizeZ / step) + 1];
}

/** Высоты → 16-бит little-endian (как RAW для Unity): сетка с шагом step, строки с юга. */
export function heightsToU16LE(terrain, step = terrain.cell) {
  const { maxHeight } = terrain, { heights } = terrain.readRegion(terrain.bounds, { step });
  const buf = new ArrayBuffer(heights.length * 2);
  const dv = new DataView(buf);
  const k = 65535 / maxHeight;
  for (let i = 0; i < heights.length; i++) {
    dv.setUint16(i * 2, Math.max(0, Math.min(65535, Math.round(heights[i] * k))), true);
  }
  return new Uint8Array(buf);
}
/** Слои поверхности → байт на точку (индекс слоя), тот же порядок, что у heightsToU16LE. */
export function splatToU8(terrain, step = terrain.cell) {
  return terrain.readRegion(terrain.bounds, { step }).splat;
}
/** Карты высот и слоёв для экспорта (terrain_height.raw, terrain_splat.raw) с шагом exportStep(world). */
export function terrainRaw(world) {
  const step = exportStep(world);
  return { step, height: heightsToU16LE(world.terrain, step), splat: splatToU8(world.terrain, step) };
}
function u16LEToHeights(bytes, maxHeight) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = bytes.byteLength / 2;
  const out = new Float32Array(n);
  const k = maxHeight / 65535;
  for (let i = 0; i < n; i++) out[i] = dv.getUint16(i * 2, true) * k;
  return out;
}

/**
 * Высоты рельефа без горизонталей (base) на сетке cell — только прямоугольник, где они есть: 16 бит, 65535 — «нет».
 * null — горизонтали рельеф не меняли. Так их хранил проект v1; v2 хранит их в дереве рельефа (terrain.tree).
 */
export function encodeBase(t) {
  const g = t.readRegion(t.bounds, { base: true, step: t.cell }), B = g.base;
  if (!B) return null;
  let ix0 = Infinity, iz0 = Infinity, ix1 = -1, iz1 = -1;
  for (let iz = 0; iz < g.h; iz++) {
    for (let ix = 0; ix < g.w; ix++) {
      if (Number.isNaN(B[iz * g.w + ix])) continue;
      if (ix < ix0) ix0 = ix; if (ix > ix1) ix1 = ix; if (iz < iz0) iz0 = iz; if (iz > iz1) iz1 = iz;
    }
  }
  if (ix1 < 0) return null;
  const w = ix1 - ix0 + 1, h = iz1 - iz0 + 1;
  const dv = new DataView(new ArrayBuffer(w * h * 2));
  const k = 65534 / t.maxHeight;
  for (let iz = 0; iz < h; iz++) {
    for (let ix = 0; ix < w; ix++) {
      const v = B[(iz0 + iz) * g.w + ix0 + ix];
      dv.setUint16((iz * w + ix) * 2, Number.isNaN(v) ? 65535 : Math.max(0, Math.min(65534, Math.round(v * k))), true);
    }
  }
  return { box: [ix0, iz0, w, h], encoding: 'u16le-base64', data: bytesToBase64(new Uint8Array(dv.buffer)) };
}
/** encodeBase → область для Terrain.writeRegion (только base) или null, если данных нет или они не подходят к карте (проект v1). */
function decodeBase(b, terrain) {
  const { resX, resZ, maxHeight, cell } = terrain;
  if (!b?.box || !b.data) return null;
  const [ix0, iz0, w, h] = b.box.map(Number);
  const bytes = base64ToBytes(b.data);
  if (bytes.byteLength !== w * h * 2 || ix0 < 0 || iz0 < 0 || ix0 + w > resX || iz0 + h > resZ) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const base = new Float32Array(w * h);
  const k = maxHeight / 65534;
  for (let i = 0; i < w * h; i++) {
    const v = dv.getUint16(i * 2, true);
    base[i] = v === 65535 ? NaN : v * k;
  }
  return { x0: terrain.x0 + ix0 * cell, z0: terrain.z0 + iz0 * cell, cell, w, h, base };
}

// ---------- объекты ----------
const num = (v, d = 0) => (Number.isFinite(+v) ? +v : d);
/** Поле group (id группы), только если задано. */
const grp = (e) => (e.group ? { group: String(e.group) } : {});

/** Привести объект к каноническому виду (порядок полей важен для читаемости JSON). */
export function normalizeObject(o) {
  const preset = PRESET_BY_ID[o.preset];
  const size = Array.isArray(o.size) && o.size.length === 3 ? o.size.map((v) => Math.max(0.05, num(v, 1))) : [...(preset?.size ?? [1, 1, 1])];
  return {
    id: String(o.id ?? '').trim(),
    kind: o.kind ?? preset?.kind ?? 'prop',
    preset: o.preset ?? 'block',
    name: o.name ?? '',
    pos: Array.isArray(o.pos) ? [num(o.pos[0]), num(o.pos[1]), num(o.pos[2])] : [0, 0, 0],
    rotY: num(o.rotY),
    size,
    ...(o.prefab || preset?.prefab ? { prefab: String(o.prefab || preset.prefab) } : {}),
    ...(o.prefabGuid || preset?.guid ? { prefabGuid: String(o.prefabGuid || preset.guid) } : {}),
    ...grp(o),
    tags: Array.isArray(o.tags) ? o.tags.map(String) : [],
    note: o.note ?? '',
  };
}

const pts2 = (a) => (Array.isArray(a) ? a.filter((p) => Array.isArray(p) && p.length >= 2).map((p) => [num(p[0]), num(p[p.length === 3 ? 2 : 1])]) : []);
const strs = (a) => (Array.isArray(a) ? a.map(String) : []);

export function normalizeWall(w) {
  const t = WALL_BY_ID[w.type] ?? WALL_BY_ID.wall;
  return {
    id: String(w.id ?? '').trim(), type: t.id, name: w.name ?? '',
    points: pts2(w.points), closed: !!w.closed,
    height: Math.max(0.1, num(w.height, t.height)), thickness: Math.max(0.02, num(w.thickness, t.thickness)),
    ...grp(w), tags: strs(w.tags), note: w.note ?? '',
  };
}
export function normalizeZone(z) {
  const k = ZONE_BY_ID[z.kind] ?? ZONE_BY_ID.area;
  return {
    id: String(z.id ?? '').trim(), kind: k.id, name: z.name ?? '',
    polygon: pts2(z.polygon ?? z.points), ...grp(z), refs: strs(z.refs), tags: strs(z.tags), note: z.note ?? '',
  };
}
export function ditchSettings(p) {
  const width = Math.max(1, num(p.width, 4));
  return {
    width, depth: Math.max(0.01, num(p.depth, 1)),
    bottomWidth: Math.min(width, Math.max(0, num(p.bottomWidth, 1))),
    edge: DITCH_EDGES.some((t) => t.id === p.edge) ? p.edge : 'smooth',
  };
}
export function normalizePath(p) {
  const k = PATH_BY_ID[p.kind] ?? PATH_BY_ID.arrow;
  const surface = k.id === 'road' ? (SURFACE_BY_ID[p.surface] ?? SURFACE_BY_ID.dirt) : null;
  const points = pts2(p.points), closed = !!p.closed;
  let width = Math.max(0, num(p.width, surface?.width ?? k.width)), widths = null;
  // река: ширина в каждой точке (widths) и река, в которую впадает (joins)
  if (k.id === 'river') ({ width, widths } = tidyWidths(p.widths, points.length, width));
  const heights = surface && Array.isArray(p.heights) && p.heights.length === points.length
    ? p.heights.map((h) => Number.isFinite(h) ? h : null) : null;
  const hasHeights = heights?.some(Number.isFinite);
  const joins = k.id === 'river' && !closed && typeof p.joins === 'string' && p.joins.trim() ? p.joins.trim() : null;
  return {
    id: String(p.id ?? '').trim(), kind: k.id, name: p.name ?? '',
    ...(surface ? { surface: surface.id } : {}),
    ...(surface && Number.isFinite(p.maxGradePermille) && p.maxGradePermille >= 0 ? { maxGradePermille: p.maxGradePermille } : {}),
    ...(hasHeights ? { heights } : {}),
    ...(hasHeights && p.followTerrain && !p.carved ? { followTerrain: true } : {}),
    points, closed, width, ...(widths ? { widths } : {}), ...(joins ? { joins } : {}),
    ...(k.id === 'ditch' ? ditchSettings(p) : {}),
    ...(k.id === 'ditch' && Array.isArray(p.clipped) ? {
      clipped: p.clipped.filter((v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)),
    } : {}),
    ...(p.carved && (k.id === 'road' || k.id === 'river') ? { carved: true } : {}),
    ...grp(p), refs: strs(p.refs), tags: strs(p.tags), note: p.note ?? '',
  };
}
export function normalizeNote(n) {
  return {
    id: String(n.id ?? '').trim(), text: n.text ?? '',
    pos: Array.isArray(n.pos) ? [num(n.pos[0]), num(n.pos[1]), num(n.pos[2])] : [0, 0, 0],
    attachedTo: n.attachedTo || null,
    ...grp(n),
  };
}

/** Группы: [{ id, name, hidden, locked }]; у сущностей без существующей группы поле group снимается. */
export function normalizeGroups(list, layers) {
  const out = [];
  const seen = new Set();
  for (const g of Array.isArray(list) ? list : []) {
    const id = String(g?.id ?? '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: String(g.name ?? id), hidden: !!(g.hidden ?? g.hiddenInEditor), locked: !!g.locked });
    // world.json перечисляет состав группы в members: сущности без своего group получают эту группу
    if (Array.isArray(g.members)) {
      const mem = new Set(g.members.map(String));
      for (const k of LAYER_KEYS) for (const e of layers[k] ?? []) if (!e.group && mem.has(e.id)) e.group = id;
    }
  }
  // group у сущности без описания в списке (например, world.json написан ИИ) — заводим группу с таким названием
  for (const k of LAYER_KEYS) {
    for (const e of layers[k] ?? []) {
      if (e.group && !seen.has(e.group)) { seen.add(e.group); out.push({ id: e.group, name: e.group, hidden: false, locked: false }); }
    }
  }
  return out;
}

function normalizeUnderlay(u) {
  if (!u || typeof u.src !== 'string' || !u.src.startsWith('data:image/')) return null;
  const r = Array.isArray(u.rect) && u.rect.length === 4 ? u.rect.map((v) => num(v)) : null;
  return {
    src: u.src, name: String(u.name ?? ''),
    opacity: Math.min(1, Math.max(0, num(u.opacity, 0.6))), visible: u.visible !== false,
    rect: r && r[2] > r[0] && r[3] > r[1] ? r : null,
  };
}
export const NORMALIZE = { objects: normalizeObject, walls: normalizeWall, zones: normalizeZone, paths: normalizePath, notes: normalizeNote };
export const LAYER_KEYS = Object.keys(NORMALIZE);
/** Сущности редактора: слои мира и горизонтали (горизонтали — только в проекте, не в world.json). */
export const NORMALIZE_ALL = { ...NORMALIZE, contours: normalizeContour };

export function emptyWorld({ name = tr('Новый мир'), size = 256, sizeX = size, sizeZ = size, baseHeight = 5, maxHeight = 60 } = {}) {
  return {
    name,
    terrain: new Terrain({ sizeX, sizeZ, cell: 1, maxHeight, baseHeight }),
    objects: [],
    walls: [], zones: [], paths: [], notes: [],
    contours: [],
    scatter: {},
    groups: [],
    underlay: null,
  };
}

// ---------- проект (полное сохранение) ----------
export function serializeProject(world) {
  const t = world.terrain;
  return {
    format: 'protolevel/project',
    version: PROJECT_VERSION,
    savedAt: new Date().toISOString(),
    name: world.name,
    terrain: {
      origin: [t.x0, t.z0],
      sizeX: t.sizeX,
      sizeZ: t.sizeZ,
      cell: t.cell,
      maxHeight: t.maxHeight,
      baseHeight: t.baseHeight,
      ...(t.customLayers?.length ? { customLayers: t.customLayers } : {}),
      // деление сетки, высоты, слои, высоты без горизонталей и закрепления шага — двоичный блок Terrain.encodeTree
      tree: { encoding: 'quadtree-base64', data: bytesToBase64(t.encodeTree()) },
      ...(world.exportStep ? { exportStep: world.exportStep } : {}),
    },
    objects: world.objects,
    walls: world.walls, zones: world.zones, paths: world.paths, notes: world.notes,
    ...(world.contours?.length ? { contours: world.contours } : {}),
    scatter: world.scatter ?? {},
    groups: world.groups ?? [],
    ...(world.underlay ? { underlay: world.underlay } : {}),
    ...(world.catalog ? { catalog: world.catalog } : {}),
  };
}

export function deserializeProject(json) {
  if (!isFormat(json, 'project')) throw new Error(tr('Это не проект ProtoLevel'));
  json = migrate(json, PROJECT_VERSION);
  const tj = json.terrain;
  // Старые проекты: { size, resolution } — квадрат от (0, 0).
  const shape = {
    sizeX: tj.sizeX ?? tj.size, sizeZ: tj.sizeZ ?? tj.size,
    x0: tj.origin?.[0] ?? 0, z0: tj.origin?.[1] ?? 0,
    cell: tj.cell ?? (tj.resolution ? tj.size / (tj.resolution - 1) : 1),
    maxHeight: tj.maxHeight,
    baseHeight: tj.baseHeight,
    customLayers: tj.customLayers,
  };
  let terrain;
  if (tj.tree) terrain = new Terrain({ ...shape, tree: base64ToBytes(tj.tree.data) });
  else { // проект v1: сетка cell
    terrain = new Terrain({ ...shape, heights: u16LEToHeights(base64ToBytes(tj.heights.data), tj.maxHeight), splat: base64ToBytes(tj.splat.data) });
    const base = decodeBase(tj.base, terrain);
    if (base) terrain.writeRegion(base);
  }
  const layers = Object.fromEntries(LAYER_KEYS.map((k) => [k, (json[k] ?? []).map(NORMALIZE[k])]));
  syncJoins(layers);
  const underlay = normalizeUnderlay(json.underlay);
  if (underlay && !underlay.rect) { const b = terrain.bounds; underlay.rect = [b.minX, b.minZ, b.maxX, b.maxZ]; }
  return {
    name: json.name ?? tr('Мир'),
    terrain,
    ...layers,
    contours: (Array.isArray(json.contours) ? json.contours : []).map(normalizeContour).filter((c) => c.points.length >= 3),
    scatter: normalizeScatter(json.scatter),
    groups: normalizeGroups(json.groups, layers),
    underlay,
    catalog: json.catalog ?? null,
    ...(DETAIL_STEPS.includes(tj.exportStep) ? { exportStep: tj.exportStep } : {}),
  };
}

// ---------- разброс: scatter.json и сводка для world.json ----------
/** Полный список экземпляров разброса (отдельный файл — может быть большим). */
export function buildScatterJson(world) {
  const sc = world.scatter ?? {};
  return {
    format: 'protolevel/scatter',
    version: SCHEMA_VERSION,
    note: tr('Экземпляры разброса (лес, кусты, камни). items[preset] = [[x, z, rotY, scale], ...]. y — по рельефу в точке (x, z). Габарит = presets[preset].defaultSize × scale. rotY — градусы, как у объектов.'),
    presets: Object.fromEntries(Object.keys(sc).map((id) => {
      const p = PRESET_BY_ID[id];
      return [id, { kind: p.kind, label: p.label, shape: p.shape, color: p.color, defaultSize: p.size }];
    })),
    items: sc,
  };
}

function scatterSummary(world, xs, zs, step) {
  const sc = world.scatter ?? {};
  const total = scatterCount(sc);
  if (!total) return null;
  const counts = {};
  for (const [id, list] of Object.entries(sc)) counts[id] = list.length;
  // грубая карта: что растёт в каждой клетке overview
  const cells = new Map();
  for (const [id, list] of Object.entries(sc)) {
    const kind = PRESET_BY_ID[id]?.kind;
    for (const [x, z] of list) {
      const key = `${Math.round((x - xs[0]) / step)},${Math.round((z - zs[zs.length - 1]) / step)}`;
      const c = cells.get(key) ?? { trees: 0, bushes: 0, rocks: 0 };
      if (kind === 'rock') c.rocks++; else if (id === 'bush') c.bushes++; else c.trees++;
      cells.set(key, c);
    }
  }
  const area = step * step;
  const map = zs.map((z) => ({
    z,
    map: xs.map((x) => {
      const c = cells.get(`${Math.round((x - xs[0]) / step)},${Math.round((z - zs[zs.length - 1]) / step)}`);
      if (!c) return '.';
      const dense = (c.trees * 100) / area;
      if (c.trees && dense >= 0.5) return 'T';
      if (c.trees) return 't';
      if (c.bushes >= c.rocks) return 'b';
      return 'r';
    }).join(''),
  }));
  return {
    file: 'scatter.json',
    note: tr('Растительность и камни, расставленные кистью «Разброс»: тысячи экземпляров без id. Полный список — в scatter.json. map — грубая карта на сетке overview: T густой лес (≥ 0.5 дерева на 100 м²), t редкие деревья, b кусты, r камни, . пусто.'),
    total,
    counts,
    map,
  };
}

// ---------- world.json для ИИ и Unity ----------
// Отметки, которые перекрыла кисть, сохраняются только в проекте.
// Без них импортёры (включая старые версии) возьмут фактический профиль из карты высот.
function exportPath(p) {
  return normalizePath(p.followTerrain ? { ...p, heights: undefined } : p);
}

export function buildWorldJson(world) {
  const t = world.terrain;
  const st = t.stats();
  const r1 = (v) => Math.round(v * 10) / 10;
  const cell = exportStep(world), [resX, resZ] = exportResolution(t, cell); // сетка terrain_height.raw
  const b = t.bounds;
  const span = Math.max(t.sizeX, t.sizeZ);
  const step = [2, 4, 5, 8, 10, 16, 20, 25, 32, 40, 50, 64].find((v) => span / v <= 40) ?? Math.ceil(span / 40);
  const xs = [];
  for (let x = b.minX; x <= b.maxX + 1e-6; x += step) xs.push(r1(x));
  const heightRows = [], layerRows = [], zs = [];
  for (let z = b.maxZ; z >= b.minZ - 1e-6; z -= step) {
    zs.push(r1(z));
    heightRows.push({ z: r1(z), h: xs.map((x) => r1(t.heightAt(x, z))) });
    layerRows.push({ z: r1(z), map: xs.map((x) => layersOf(t)[t.layerAt(x, z)]?.char ?? '?').join('') });
  }

  const used = {};
  const counts = {};
  for (const o of world.objects) {
    counts[o.kind] = (counts[o.kind] ?? 0) + 1;
    const p = PRESET_BY_ID[o.preset];
    if (p && !used[p.id]) {
      used[p.id] = { kind: p.kind, label: p.label, shape: p.shape, color: p.color, defaultSize: p.size, description: p.description };
      if (p.prefab) Object.assign(used[p.id], { prefab: p.prefab, ...(p.guid ? { prefabGuid: p.guid } : {}) });
    }
  }

  return {
    format: 'protolevel/world',
    version: SCHEMA_VERSION,
    name: world.name,
    generatedAt: new Date().toISOString(),
    conventions: {
      units: tr('метры'),
      axes: tr('Как в Unity: +X = восток, +Y = вверх, +Z = север. Координаты мировые; террейн занимает прямоугольник terrain.bounds (его угол может быть в отрицательных координатах — карту расширяли на запад/юг).'),
      pos: tr('Опорная точка объекта — центр его нижней грани: низ объекта стоит на высоте pos[1].'),
      rotY: tr('Поворот вокруг Y в градусах = transform.eulerAngles.y в Unity. 0 — лицом на север (+Z), 90 — на восток (+X).'),
      size: tr('Габарит в метрах [X ширина, Y высота, Z глубина] в локальных осях, до поворота.'),
      forward: tr('Лицевая сторона (вход дома, взгляд спавна/NPC, подъём рампы и лестницы) — локальная +Z.'),
      ids: tr('id стабильны и уникальны во всём мире (объекты, стены, зоны, пути, заметки) — ссылайтесь по id.'),
      walls: tr('Стена — ломаная points [[x,z],...] по земле; низ повторяет рельеф, верх = рельеф + height; closed = последняя точка соединена с первой.'),
      zones: tr('Зона — полигон polygon [[x,z],...] на земле (вертикально не ограничена).'),
      paths: tr('Путь — ломаная points [[x,z],...] по земле; направление движения = порядок точек; width > 0 — ширина полосы (дорога, река); carved: true — рельеф под дорогой/рекой уже выровнен (врезан), у реки там русло. У реки widths — ширина в каждой точке (между точками плавный переход), width — наибольшая из них; joins — id реки, в которую она впадает (последняя точка лежит на оси той реки).'),
      notes: tr('Заметка — текст в точке pos [x,y,z]; attachedTo — id объекта/стены/зоны/пути, к которому она относится.'),
      groups: tr('Группа — именованный набор сущностей (например, «Деревня»): у сущности поле group = id группы из groups. В Unity группа — родительский объект.'),
      prefab: tr('prefab (у объекта) — путь ассета префаба в проекте Unity (из каталога префабов); импортёр ставит этот префаб. size — габарит, под который его подогнать.'),
    },
    terrain: {
      bounds: { minX: b.minX, minZ: b.minZ, maxX: b.maxX, maxZ: b.maxZ },
      size: [t.sizeX, t.sizeZ],
      heightRange: [0, t.maxHeight],
      cell,
      resolution: [resX, resZ],
      heightmap: {
        file: 'terrain_height.raw',
        format: tr('RAW 16-bit unsigned little-endian, {rx} столбцов × {rz} строк, шаг {cell} м. Высота_м = значение / 65535 * {max}. Первая строка — южный край (z = {z0}), внутри строки x растёт на восток от x = {x0}.', {
          rx: resX, rz: resZ, cell, max: t.maxHeight, z0: b.minZ, x0: b.minX,
        }),
        unity: resX === resZ
          ? tr('Terrain в позиции ({x0}, 0, {z0}); Import Raw: Depth 16 bit, Byte Order Windows, Resolution {res}, Terrain Size ({sx}, {max}, {sz}). Если рельеф отражён по Z — Flip Vertically.', {
            x0: b.minX, z0: b.minZ, res: resX, sx: t.sizeX, max: t.maxHeight, sz: t.sizeZ,
          })
          : tr('Карта прямоугольная ({sx}×{sz} м): одним Unity Terrain её не импортировать — нужна сетка тайлов (это делает импортёр ProtoLevel для Unity). Тайл в Unity — квадрат со стороной 2^n м, соседние тайлы делят крайнюю строку высот.', { sx: t.sizeX, sz: t.sizeZ }),
      },
      splatmap: {
        file: 'terrain_splat.raw',
        format: tr('RAW 8-bit, тот же порядок и размер, что у heightmap ({rx} × {rz}); значение = index слоя из layers.', { rx: resX, rz: resZ }),
      },
      stats: { minHeight: r1(st.min), maxHeight: r1(st.max), meanHeight: r1(st.mean) },
      layers: layersOf(t).map((l) => ({ index: l.index, char: l.char, id: l.id, label: l.label, color: l.color })),
      overview: {
        note: tr('Грубая сетка рельефа с шагом {step} м для понимания формы мира. Строки — с севера на юг (у каждой указан z), столбцы — значения x из xs.', { step: r1(step) }),
        step: r1(step),
        xs,
        heights: heightRows,
        layerMap: layerRows,
      },
    },
    kinds: Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, v.description])),
    presets: used,
    wallTypes: Object.fromEntries(WALL_TYPES.map((t) => [t.id, t.description])),
    zoneKinds: Object.fromEntries(ZONE_KINDS.map((t) => [t.id, t.description])),
    pathKinds: Object.fromEntries(PATH_KINDS.map((t) => [t.id, t.description])),
    roadSurfaces: Object.fromEntries(ROAD_SURFACES.map((t) => [t.id, tr('{label}: {description}, обычная ширина {width} м', t)])),
    scatter: scatterSummary(world, xs, zs, step) ?? undefined,
    groups: (world.groups ?? []).length ? world.groups.map((g) => ({
      id: g.id, name: g.name,
      members: LAYER_KEYS.flatMap((k) => world[k].filter((e) => e.group === g.id).map((e) => e.id)),
      ...(g.hidden ? { hiddenInEditor: true } : {}),
    })) : undefined,
    summary: {
      objectCount: world.objects.length, byKind: counts, scatterCount: scatterCount(world.scatter),
      walls: world.walls.length, zones: world.zones.length, paths: world.paths.length, notes: world.notes.length,
    },
    ...Object.fromEntries(LAYER_KEYS.map((k) => [k, world[k].map(k === 'paths' ? exportPath : NORMALIZE[k])])),
  };
}

/** Все слои (объекты, стены, зоны, пути, заметки) из world.json — например, отредактированного ИИ. */
export function layersFromWorldJson(json) {
  if (!isFormat(json, 'world')) throw new Error(tr('Это не world.json'));
  json = migrate(json);
  const layers = Object.fromEntries(LAYER_KEYS.map((k) => [k, (json[k] ?? []).map(NORMALIZE[k])]));
  syncJoins(layers);
  layers.groups = normalizeGroups(json.groups, layers);
  const seen = new Set();
  for (const k of LAYER_KEYS) {
    for (const e of layers[k]) {
      if (!e.id || seen.has(e.id)) throw new Error(tr('Пустой или повторяющийся id: "{id}"', { id: e.id }));
      seen.add(e.id);
    }
  }
  return layers;
}

// ---------- файлы ----------
export function download(filename, data, mime = 'application/json') {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export const fileSlug = (name) => (name || 'world').trim().replace(/[\\/:*?"<>|\s]+/g, '_') || 'world';
