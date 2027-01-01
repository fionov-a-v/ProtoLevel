// Операции с миром для ИИ (MCP-сервер ProtoLevel). Один и тот же код работает в редакторе (вживую, каждая правка —
// шаг Ctrl+Z) и в сервере (файл проекта без открытого редактора). Чистые функции над объектом мира (как app.world):
// без DOM, сцены и истории — об этом заботится вызывающий.
// Тексты результатов и ошибок — на английском: их читает ИИ, а не пользователь.

import { KINDS, PATH_BY_ID, PATH_KINDS, PRESET_BY_ID, PRESETS, ROAD_SURFACES, SURFACE_BY_ID, WALL_BY_ID, WALL_TYPES, ZONE_BY_ID, ZONE_KINDS } from '../catalog.js';
import { buildWorldJson, normalizeNote, normalizeObject, normalizePath, normalizeWall, normalizeZone } from '../io.js';
import { DITCH_EDGES, SIDES, TRANSITIONS, TRANSITION_BY_ID, normalizeContour } from '../contours.js';
import { ditchBeds, syncDitches, carvePath, maxGrade, recarveEdited } from '../carve.js';
import { MIN_RIVER_WIDTH, canJoin, carvedBeds, keepWidths, riverById, scaleWidths, syncJoins, tributariesOf } from '../rivers.js';
import { SCATTER_IDS, SCATTER_PRESETS, defaultHeightRange, scatterDab } from '../scatter.js';
import { buildBrief } from '../brief.js';
import { centroid, pointInPolygon, polygonArea, polylineLength, r2 } from '../geom.js';
import { getLang, setLang } from '../i18n.js';
import { MAX_EXTEND } from '../terrain.js';

/** Ошибка, понятная ИИ: показывается ему как результат инструмента. */
export class OpError extends Error {}

const KEY = { object: 'objects', wall: 'walls', zone: 'zones', path: 'paths', note: 'notes', contour: 'contours' };
const TYPES = Object.keys(KEY);
const NORM = { object: normalizeObject, wall: normalizeWall, zone: normalizeZone, path: normalizePath, note: normalizeNote, contour: normalizeContour };
const ID_RE = /^[a-z0-9_]+$/;
const MAX_BATCH = 500;
const MAX_SAMPLES = 4000;
const MAX_SCATTER = 20000;
const EXTEND_SIDES = ['north', 'south', 'east', 'west'];

// ======================= Общие помощники =======================

function* entities(world) {
  for (const type of TYPES) for (const e of world[KEY[type]] ?? []) yield { type, e };
}
export function findEntity(world, id) {
  for (const f of entities(world)) if (f.e.id === id) return f;
  return null;
}
function allIds(world) {
  const s = new Set();
  for (const { e } of entities(world)) s.add(e.id);
  return s;
}
function nextId(world, prefix) {
  const re = new RegExp(`^${prefix}_(\\d+)$`);
  let max = 0;
  for (const id of allIds(world)) { const m = id.match(re); if (m) max = Math.max(max, +m[1]); }
  return `${prefix}_${String(max + 1).padStart(2, '0')}`;
}
/** Префикс id как в редакторе: house_small_01, fence_01, zone_combat_01, road_01, note_01, contour_01. */
function idPrefix(type, e) {
  if (type === 'object') return String(e.preset).replace(/^prefab:/, '').toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'prefab';
  return { wall: e.type, zone: `zone_${e.kind}`, path: e.kind, note: 'note', contour: 'contour' }[type];
}
/** Заданные id пакета: формат, не заняты и не повторяются (проверка до первой правки). */
function checkExplicitIds(world, ids) {
  const seen = new Set();
  for (const raw of ids) {
    if (raw === undefined || raw === null || raw === '') continue;
    const id = String(raw);
    if (!ID_RE.test(id)) throw new OpError(`Invalid id "${id}": use lowercase latin letters, digits and _ only.`);
    if (findEntity(world, id) || seen.has(id)) throw new OpError(`Id "${id}" is already used. Omit id to get a unique one.`);
    seen.add(id);
  }
}
function assignId(world, type, e, wanted) {
  if (wanted != null && wanted !== '') {
    const id = String(wanted);
    if (!ID_RE.test(id)) throw new OpError(`Invalid id "${id}": use lowercase latin letters, digits and _ only.`);
    if (findEntity(world, id)) throw new OpError(`Id "${id}" is already used. Omit id to get a unique one.`);
    return id;
  }
  return nextId(world, idPrefix(type, e));
}

const num = (v, name) => {
  const n = +v;
  if (v === null || v === undefined || v === '' || !Number.isFinite(n)) throw new OpError(`"${name}" must be a number.`);
  return n;
};
const optNum = (v, name, def) => (v === undefined || v === null ? def : num(v, name));
const strList = (v, name) => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new OpError(`"${name}" must be an array of strings.`);
  return v.map(String);
};
function bounds(world) {
  const b = world.terrain.bounds;
  return `X ${b.minX}…${b.maxX}, Z ${b.minZ}…${b.maxZ}`;
}
function checkInside(world, x, z, what) {
  if (!world.terrain.contains(x, z)) throw new OpError(`${what} (${r2(x)}, ${r2(z)}) is outside the map (${bounds(world)}). Use extend_map first if more land is needed.`);
}
/** Список точек [[x, z], ...]: числа, внутри карты, не меньше min. */
function points(world, v, name, min) {
  if (!Array.isArray(v)) throw new OpError(`"${name}" must be an array of [x, z] points.`);
  const out = v.map((p, i) => {
    if (!Array.isArray(p) || p.length < 2) throw new OpError(`"${name}[${i}]" must be [x, z].`);
    const x = num(p[0], `${name}[${i}][0]`), z = num(p[p.length === 3 ? 2 : 1], `${name}[${i}][1]`);
    checkInside(world, x, z, `Point ${name}[${i}]`);
    return [r2(x), r2(z)];
  });
  if (out.length < min) throw new OpError(`"${name}" needs at least ${min} points, got ${out.length}.`);
  return out;
}
/** Ширина реки в каждой из n точек. */
function widthList(v, n, name) {
  if (!Array.isArray(v) || v.length !== n) throw new OpError(`"${name}" must be an array of ${n} numbers: the river width at each point.`);
  return v.map((w, i) => {
    const x = num(w, `${name}[${i}]`);
    if (x < MIN_RIVER_WIDTH) throw new OpError(`"${name}[${i}]": a river is at least ${MIN_RIVER_WIDTH} m wide.`);
    return x;
  });
}
/** Река, в которую впадает river: есть, другая, без петли по течению. */
function mainRiver(world, river, id, at) {
  const m = riverById(world, String(id));
  if (!m) throw new OpError(`${at}: no river "${id}".`);
  if (!canJoin(world, river, m)) throw new OpError(`${at}: ${river.id || 'this river'} cannot flow into ${m.id} (it is closed, the same river, or ${m.id} already flows into it).`);
  return m.id;
}
/** Группа по id или названию (без учёта регистра); null — без группы. */
function resolveGroup(world, g) {
  if (g === undefined) return undefined;
  if (g === null || g === '') return null;
  const s = String(g);
  const found = (world.groups ?? []).find((x) => x.id === s) ?? (world.groups ?? []).find((x) => x.name.toLowerCase() === s.toLowerCase());
  if (!found) throw new OpError(`Unknown group "${s}". Create it with create_group or omit "group".`);
  return found.id;
}
function setGroup(e, gid) {
  if (gid === undefined) return;
  if (gid) e.group = gid; else delete e.group;
}
const ground = (world, x, z) => r2(world.terrain.heightAt(x, z));

/** Слой окраски по id ("grass", свой слой) или номеру. */
function resolveLayer(world, v) {
  const layers = world.terrain.layers;
  const l = typeof v === 'number' || /^\d+$/.test(String(v)) ? layers.find((x) => x.index === +v) : layers.find((x) => x.id === String(v));
  if (!l) throw new OpError(`Unknown terrain layer "${v}". Layers: ${layers.map((x) => x.id).join(', ')}.`);
  return l;
}

/** Где находится сущность: точка (объект, заметка) или центр и рамка (линии, зоны). */
function placeOf(type, e) {
  if (type === 'object' || type === 'note') return { x: e.pos[0], z: e.pos[2] };
  const pts = type === 'zone' ? e.polygon : e.points;
  if (!pts?.length) return {};
  const [cx, cz] = centroid(pts);
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const [x, z] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  return { x: r2(cx), z: r2(cz), bbox: [r2(x0), r2(z0), r2(x1), r2(z1)] };
}
function summaryOf({ type, e }) {
  const p = placeOf(type, e);
  const out = { id: e.id, type };
  if (type === 'object') Object.assign(out, { preset: e.preset, kind: e.kind });
  else if (type === 'wall') out.wallType = e.type;
  else if (type === 'zone' || type === 'path') out.kind = e.kind;
  else if (type === 'contour') Object.assign(out, { level: e.level, transition: e.transition });
  if (e.name) out.name = e.name;
  if (type === 'note') out.text = e.text.length > 80 ? e.text.slice(0, 77) + '…' : e.text;
  if (p.x !== undefined) { out.x = r2(p.x); out.z = r2(p.z); }
  if (p.bbox) out.bbox = p.bbox;
  if (e.group) out.group = e.group;
  if (e.tags?.length) out.tags = e.tags;
  return out;
}
/** Полная запись + полезные расчёты (длина, площадь, уклон). */
function detailOf(world, { type, e }) {
  const out = { type, ...structuredClone(e) };
  if (type === 'wall' || type === 'path') out.length = r2(polylineLength(e.points, e.closed));
  if (type === 'zone') out.area = Math.round(polygonArea(e.polygon));
  if (type === 'contour') out.area = Math.round(polygonArea(e.points));
  if (type === 'path' && e.kind === 'road' && e.points.length >= 2) out.maxGrade = r2(maxGrade(world.terrain, e.points, e.closed));
  if (type === 'path' && e.kind === 'river') { const t = tributariesOf(world, e.id).map((p) => p.id); if (t.length) out.tributaries = t; }
  if (type === 'object') out.groundHeight = ground(world, e.pos[0], e.pos[2]);
  return out;
}

function withLang(lang, fn) {
  const was = getLang();
  if (lang && lang !== was) setLang(lang, { persist: false });
  try { return fn(); } finally { if (lang && lang !== was) setLang(was, { persist: false }); }
}

/** Детерминированный генератор (mulberry32). */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hashStr = (s) => { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };

function polyBox(poly) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const [x, z] of poly) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  return { x0, z0, x1, z1 };
}
/** Средняя высота рельефа внутри многоугольника (по сетке). */
function meanHeightIn(world, poly) {
  const T = world.terrain;
  const b = polyBox(poly);
  const step = Math.max(T.cell, Math.max(b.x1 - b.x0, b.z1 - b.z0) / 100);
  let sum = 0, n = 0;
  for (let z = b.z0; z <= b.z1; z += step) for (let x = b.x0; x <= b.x1; x += step) {
    if (pointInPolygon([x, z], poly)) { sum += T.heightAt(x, z); n++; }
  }
  return n ? sum / n : T.heightAt(...centroid(poly));
}

// ======================= Изменения (что перерисовать) =======================

function newChanges() {
  return { created: [], updated: [], removed: [], terrain: false, resized: false, scatter: false, contours: false, groups: false };
}
export const hasChanges = (c) => !!(c.created.length || c.updated.length || c.removed.length || c.terrain || c.resized || c.scatter || c.contours || c.groups);

// ======================= Операции =======================
// Каждая: (world, args, ch) → результат (JSON). ch — накопитель изменений.

const OPS = {
  // ---------- чтение ----------
  world_info(world) {
    const T = world.terrain;
    const st = T.stats();
    const counts = {};
    for (const t of TYPES) counts[KEY[t]] = (world[KEY[t]] ?? []).length;
    let scatter = 0;
    for (const l of Object.values(world.scatter ?? {})) scatter += l.length;
    return {
      name: world.name,
      bounds: T.bounds, size: [T.sizeX, T.sizeZ], cell: T.cell,
      heights: { min: r2(st.min), max: r2(st.max), mean: r2(st.mean), limit: T.maxHeight },
      counts: { ...counts, scatterInstances: scatter },
      groups: (world.groups ?? []).map((g) => ({ id: g.id, name: g.name })),
    };
  },

  get_brief(world, a) {
    return withLang(a.lang, () => buildBrief(world));
  },

  get_world_json(world, a) {
    const json = buildWorldJson(world);
    if (!a.include_terrain_overview && json.terrain) delete json.terrain.overview;
    delete json.conventions;
    return json;
  },

  get_catalog(world, a) {
    return withLang(a.lang, () => ({
      objectKinds: Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, `${v.label}: ${v.description}`])),
      presets: [...PRESETS, ...Object.values(PRESET_BY_ID).filter((p) => p.fromCatalog)].map((p) => ({
        id: p.id, kind: p.kind, label: p.label, size: p.size, description: p.description,
        ...(p.prefab ? { prefab: p.prefab } : {}), ...(SCATTER_IDS.has(p.id) ? { scatter: true, scatterHeights: defaultHeightRange(p.id) } : {}),
      })),
      wallTypes: WALL_TYPES.map((t) => ({ id: t.id, label: t.label, height: t.height, thickness: t.thickness, description: t.description })),
      zoneKinds: ZONE_KINDS.map((t) => ({ id: t.id, label: t.label, description: t.description })),
      pathKinds: PATH_KINDS.map((t) => ({ id: t.id, label: t.label, width: t.width, description: t.description })),
      roadSurfaces: ROAD_SURFACES.map((t) => ({ id: t.id, label: t.label, width: t.width, description: t.description })),
      terrainLayers: world.terrain.layers.map((l) => ({ index: l.index, id: l.id, label: l.label })),
      terrainTransitions: TRANSITIONS.filter((t) => t.id !== 'neighbor').map((t) => ({ id: t.id, label: t.label, description: t.description })),
      slopeSides: SIDES.map((s) => ({ id: s.id, label: s.label, description: s.description })),
      scatterPresets: SCATTER_PRESETS.map((p) => p.id),
      groups: (world.groups ?? []).map((g) => ({ id: g.id, name: g.name })),
    }));
  },

  find_entities(world, a) {
    const types = a.types?.length ? strList(a.types, 'types') : TYPES;
    for (const t of types) if (!KEY[t]) throw new OpError(`Unknown type "${t}". Types: ${TYPES.join(', ')}.`);
    const gid = a.group !== undefined ? resolveGroup(world, a.group) : undefined;
    const text = a.text ? String(a.text).toLowerCase() : null;
    const area = a.area ? a.area.map((v, i) => num(v, `area[${i}]`)) : null;
    if (area && area.length !== 4) throw new OpError('"area" must be [minX, minZ, maxX, maxZ].');
    const near = a.near ? { x: num(a.near.x, 'near.x'), z: num(a.near.z, 'near.z'), r: num(a.near.radius, 'near.radius') } : null;
    const out = [];
    for (const f of entities(world)) {
      const { type, e } = f;
      if (!types.includes(type)) continue;
      if (a.kind && e.kind !== a.kind && e.type !== a.kind) continue;
      if (a.preset && e.preset !== a.preset) continue;
      if (gid !== undefined && (e.group ?? null) !== gid) continue;
      if (a.tag && !e.tags?.includes(a.tag)) continue;
      if (text && ![e.id, e.name, e.note, e.text].some((s) => s && String(s).toLowerCase().includes(text))) continue;
      const p = placeOf(type, e);
      if (area && !(p.x >= area[0] && p.x <= area[2] && p.z >= area[1] && p.z <= area[3])) continue;
      if (near && !(Math.hypot(p.x - near.x, p.z - near.z) <= near.r)) continue;
      out.push(f);
    }
    const offset = Math.max(0, Math.floor(optNum(a.offset, 'offset', 0)));
    const limit = Math.min(500, Math.max(1, Math.floor(optNum(a.limit, 'limit', 100))));
    return { total: out.length, offset, items: out.slice(offset, offset + limit).map(summaryOf) };
  },

  get_entities(world, a) {
    const ids = strList(a.ids, 'ids');
    if (!ids.length) throw new OpError('"ids" is empty.');
    const missing = [];
    const items = [];
    for (const id of ids) {
      const f = findEntity(world, id);
      if (f) items.push(detailOf(world, f)); else missing.push(id);
    }
    return missing.length ? { items, missing } : { items };
  },

  sample_terrain(world, a) {
    if (!Array.isArray(a.points) || !a.points.length) throw new OpError('"points" must be a non-empty array of [x, z].');
    if (a.points.length > MAX_SAMPLES) throw new OpError(`At most ${MAX_SAMPLES} points per call.`);
    const T = world.terrain;
    const layers = T.layers;
    return {
      samples: a.points.map((p, i) => {
        const x = num(p?.[0], `points[${i}][0]`), z = num(p?.[1], `points[${i}][1]`);
        if (!T.contains(x, z)) return { x, z, outside: true };
        const d = Math.max(0.5, T.cell);
        const gx = (T.heightAt(x + d, z) - T.heightAt(x - d, z)) / (2 * d);
        const gz = (T.heightAt(x, z + d) - T.heightAt(x, z - d)) / (2 * d);
        return { x, z, h: ground(world, x, z), slopeDeg: Math.round(Math.atan(Math.hypot(gx, gz)) * 180 / Math.PI), layer: layers.find((l) => l.index === T.layerAt(x, z))?.id };
      }),
    };
  },

  // ---------- создание ----------
  place_objects(world, a, ch) {
    if (!Array.isArray(a.objects) || !a.objects.length) throw new OpError('"objects" must be a non-empty array.');
    if (a.objects.length > MAX_BATCH) throw new OpError(`At most ${MAX_BATCH} objects per call.`);
    // сначала проверяем всё, потом добавляем: ошибка в одном — не добавляется ничего
    const ready = a.objects.map((o, i) => {
      const at = `objects[${i}]`;
      const preset = PRESET_BY_ID[o?.preset];
      if (!preset) throw new OpError(`${at}: unknown preset "${o?.preset}". Call get_catalog for the list.`);
      const x = num(o.x, `${at}.x`), z = num(o.z, `${at}.z`);
      checkInside(world, x, z, `${at} position`);
      const y = optNum(o.y, `${at}.y`, ground(world, x, z));
      let size = preset.size;
      if (o.size !== undefined) {
        if (!Array.isArray(o.size) || o.size.length !== 3) throw new OpError(`${at}.size must be [width, height, depth].`);
        size = o.size.map((v, k) => num(v, `${at}.size[${k}]`));
      }
      return normalizeObject({
        preset: preset.id, kind: preset.kind, name: o.name ?? '', pos: [r2(x), r2(y), r2(z)], rotY: r2(optNum(o.rotY, `${at}.rotY`, 0)),
        size, tags: strList(o.tags, `${at}.tags`), note: o.note ?? '', group: resolveGroup(world, o.group) ?? undefined, id: o.id,
      });
    });
    checkExplicitIds(world, a.objects.map((o) => o.id));
    const created = [];
    for (let i = 0; i < ready.length; i++) {
      const e = ready[i];
      e.id = assignId(world, 'object', e, a.objects[i].id);
      world.objects.push(e);
      ch.created.push(e.id);
      created.push({ id: e.id, preset: e.preset, pos: e.pos });
    }
    return { created };
  },

  draw_wall(world, a, ch) {
    const t = WALL_BY_ID[a.type ?? 'wall'];
    if (!t) throw new OpError(`Unknown wall type "${a.type}". Types: ${WALL_TYPES.map((x) => x.id).join(', ')}.`);
    const e = normalizeWall({
      type: t.id, name: a.name ?? '', points: points(world, a.points, 'points', 2), closed: !!a.closed,
      height: optNum(a.height, 'height', t.height), thickness: optNum(a.thickness, 'thickness', t.thickness),
      tags: strList(a.tags, 'tags'), note: a.note ?? '', group: resolveGroup(world, a.group) ?? undefined,
    });
    e.id = assignId(world, 'wall', e, a.id);
    world.walls.push(e);
    ch.created.push(e.id);
    return { created: e.id, length: r2(polylineLength(e.points, e.closed)) };
  },

  draw_zone(world, a, ch) {
    const k = ZONE_BY_ID[a.kind ?? 'area'];
    if (!k) throw new OpError(`Unknown zone kind "${a.kind}". Kinds: ${ZONE_KINDS.map((x) => x.id).join(', ')}.`);
    const e = normalizeZone({
      kind: k.id, name: a.name ?? '', polygon: points(world, a.polygon, 'polygon', 3), refs: strList(a.refs, 'refs'),
      tags: strList(a.tags, 'tags'), note: a.note ?? '', group: resolveGroup(world, a.group) ?? undefined,
    });
    e.id = assignId(world, 'zone', e, a.id);
    world.zones.push(e);
    ch.created.push(e.id);
    const unknown = e.refs.filter((r) => !findEntity(world, r));
    return { created: e.id, area: Math.round(polygonArea(e.polygon)), ...(unknown.length ? { warning: `refs not found: ${unknown.join(', ')}` } : {}) };
  },

  draw_path(world, a, ch) {
    const k = PATH_BY_ID[a.kind ?? 'route'];
    if (!k) throw new OpError(`Unknown path kind "${a.kind}". Kinds: ${PATH_KINDS.map((x) => x.id).join(', ')}.`);
    if (a.surface !== undefined && k.id !== 'road') throw new OpError('"surface" is only for kind "road".');
    if (a.surface !== undefined && !SURFACE_BY_ID[a.surface]) throw new OpError(`Unknown road surface "${a.surface}". Surfaces: ${ROAD_SURFACES.map((s) => s.id).join(', ')}.`);
    for (const f of ['widths', 'joins']) if (a[f] !== undefined && a[f] !== null && k.id !== 'river') throw new OpError(`"${f}" is only for kind "river".`);
    const pts = points(world, a.points, 'points', 2);
    const e = normalizePath({
      ...ditchFields(a, k.id), kind: k.id, name: a.name ?? '', surface: a.surface, points: pts, closed: !!a.closed,
      width: a.width === undefined ? undefined : num(a.width, 'width'),
      widths: a.widths == null ? undefined : widthList(a.widths, pts.length, 'widths'),
      refs: strList(a.refs, 'refs'), tags: strList(a.tags, 'tags'), note: a.note ?? '', group: resolveGroup(world, a.group) ?? undefined,
    });
    e.id = assignId(world, 'path', e, a.id);
    if (a.joins != null) e.joins = mainRiver(world, e, a.joins, 'joins');
    world.paths.push(e);
    ch.created.push(e.id);
    syncJoins(world); // устье — на ось главной реки
    const out = { created: e.id, length: r2(polylineLength(e.points, e.closed)), width: e.width };
    if (e.widths) out.widths = e.widths;
    if (e.joins) Object.assign(out, { joins: e.joins, mouth: e.points[e.points.length - 1] });
    if (e.kind === 'ditch') Object.assign(out, { depth: e.depth, bottomWidth: e.bottomWidth, edge: e.edge });
    else if (a.carve) Object.assign(out, carve(world, e, ch));
    else if (k.id === 'road') out.maxGrade = r2(maxGrade(world.terrain, e.points, e.closed));
    return out;
  },

  add_note(world, a, ch) {
    const text = String(a.text ?? '').trim();
    if (!text) throw new OpError('"text" is empty.');
    let x, z;
    const target = a.attachedTo ? findEntity(world, String(a.attachedTo)) : null;
    if (a.attachedTo && !target) throw new OpError(`attachedTo: no entity "${a.attachedTo}".`);
    if (a.x !== undefined || a.z !== undefined) {
      x = num(a.x, 'x'); z = num(a.z, 'z');
      checkInside(world, x, z, 'Note position');
    } else if (target) ({ x, z } = placeOf(target.type, target.e));
    else throw new OpError('Give x and z, or attachedTo.');
    const e = normalizeNote({ text, pos: [r2(x), ground(world, x, z), r2(z)], attachedTo: target?.e.id ?? null, group: resolveGroup(world, a.group) ?? undefined });
    e.id = assignId(world, 'note', e, a.id);
    world.notes.push(e);
    ch.created.push(e.id);
    return { created: e.id };
  },

  create_group(world, a, ch) {
    const name = String(a.name ?? '').trim();
    if (!name) throw new OpError('"name" is empty.');
    world.groups ??= [];
    if (world.groups.some((g) => g.name.toLowerCase() === name.toLowerCase())) throw new OpError(`A group named "${name}" already exists.`);
    const members = strList(a.members, 'members');
    const missing = members.filter((id) => !findEntity(world, id));
    if (missing.length) throw new OpError(`members not found: ${missing.join(', ')}.`);
    let n = world.groups.length + 1;
    while (world.groups.some((g) => g.id === `group_${String(n).padStart(2, '0')}`)) n++;
    const id = `group_${String(n).padStart(2, '0')}`;
    world.groups.push({ id, name, hidden: false, locked: false });
    for (const m of members) { findEntity(world, m).e.group = id; ch.updated.push(m); }
    ch.groups = true;
    return { created: id, members: members.length };
  },

  // ---------- правка ----------
  update_entities(world, a, ch) {
    if (!Array.isArray(a.updates) || !a.updates.length) throw new OpError('"updates" must be a non-empty array of {id, ...fields}.');
    if (a.updates.length > MAX_BATCH) throw new OpError(`At most ${MAX_BATCH} updates per call.`);
    const plan = a.updates.map((u, i) => {
      const f = findEntity(world, String(u?.id));
      if (!f) throw new OpError(`updates[${i}]: no entity "${u?.id}".`);
      return { f, next: patched(world, f, u, `updates[${i}]`) };
    });
    for (const { f, next } of plan) {
      Object.keys(f.e).forEach((k) => delete f.e[k]);
      Object.assign(f.e, next); // тот же объект: ссылки редактора (выделение, визуал) остаются верными
      ch.updated.push(f.e.id);
      if (f.type === 'contour') ch.contours = true;
    }
    return { updated: plan.map((p) => p.f.e.id) };
  },

  move_entities(world, a, ch) {
    const ids = strList(a.ids, 'ids');
    if (!ids.length) throw new OpError('"ids" is empty.');
    const dx = optNum(a.dx, 'dx', 0), dz = optNum(a.dz, 'dz', 0);
    const fs = ids.map((id) => findEntity(world, id) ?? (() => { throw new OpError(`No entity "${id}".`); })());
    const moved = fs.map((f) => {
      const e = structuredClone(f.e);
      if (f.type === 'object' || f.type === 'note') {
        const [x, y, z] = e.pos;
        const above = y - world.terrain.heightAt(x, z);
        checkInside(world, x + dx, z + dz, `${e.id} new position`);
        e.pos = [r2(x + dx), r2(world.terrain.heightAt(x + dx, z + dz) + above), r2(z + dz)];
      } else {
        const k = f.type === 'zone' ? 'polygon' : 'points';
        e[k] = e[k].map(([x, z]) => { checkInside(world, x + dx, z + dz, `${e.id} point`); return [r2(x + dx), r2(z + dz)]; });
        delete e.carved;
      }
      return { f, e };
    });
    for (const { f, e } of moved) {
      Object.assign(f.e, e);
      if (!e.carved) delete f.e.carved;
      ch.updated.push(f.e.id);
      if (f.type === 'contour') ch.contours = true;
    }
    return { moved: ids, dx, dz };
  },

  delete_entities(world, a, ch) {
    const ids = strList(a.ids, 'ids');
    if (!ids.length) throw new OpError('"ids" is empty.');
    const missing = ids.filter((id) => !findEntity(world, id));
    if (missing.length) throw new OpError(`No such entities: ${missing.join(', ')}. Nothing was deleted.`);
    const del = new Set(ids);
    for (const type of TYPES) {
      const list = world[KEY[type]] ?? [];
      if (list.some((e) => del.has(e.id))) {
        if (type === 'contour') ch.contours = true;
        world[KEY[type]] = list.filter((e) => !del.has(e.id));
      }
    }
    // ссылки на удалённое снимаем, как редактор
    for (const n of world.notes) if (del.has(n.attachedTo)) { n.attachedTo = null; ch.updated.push(n.id); }
    for (const { e } of entities(world)) {
      if (e.refs?.some((r) => del.has(r))) { e.refs = e.refs.filter((r) => !del.has(r)); ch.updated.push(e.id); }
    }
    ch.removed.push(...ids);
    return { deleted: ids };
  },

  // ---------- рельеф и разброс ----------
  carve_path(world, a, ch) {
    const f = findEntity(world, String(a.id));
    if (f?.type !== 'path') throw new OpError(`No path "${a.id}".`);
    ch.updated.push(f.e.id);
    return { id: f.e.id, ...carve(world, f.e, ch) };
  },

  // world.terrain становится новым объектом; прежний освобождает вызывающий (в редакторе он стоит в сцене)
  extend_map(world, a, ch) {
    const sides = EXTEND_SIDES.filter((dir) => a[dir] !== undefined).map((dir) => [dir, num(a[dir], dir)]);
    if (!sides.length) throw new OpError('Give at least one side: "north", "south", "east" or "west" (meters of land to add).');
    for (const [dir, n] of sides) if (!Number.isInteger(n) || n < 1 || n > MAX_EXTEND) throw new OpError(`"${dir}" must be a whole number of meters, 1…${MAX_EXTEND}.`);
    const T = world.terrain;
    const flat = a.height === undefined ? null : num(a.height, 'height');
    if (flat !== null && (flat < 0 || flat > T.maxHeight)) throw new OpError(`"height" must be within 0…${T.maxHeight} m (the height limit of this map).`);
    let next = T;
    try {
      for (const [dir, n] of sides) {
        const t = next.extended(dir, n, { flat });
        if (next !== T) next.dispose();
        next = t;
      }
    } catch (e) {
      if (next !== T) next.dispose();
      if (e instanceof RangeError) throw new OpError(`Not enough memory for a map that large (now ${T.sizeX}×${T.sizeZ} m). The map was not changed.`);
      throw e;
    }
    world.terrain = next;
    ch.terrain = ch.resized = true;
    return { bounds: next.bounds, size: [next.sizeX, next.sizeZ], added: Object.fromEntries(sides) };
  },

  shape_terrain(world, a, ch) {
    const poly = points(world, a.polygon, 'polygon', 3);
    if (polygonArea(poly) < 2) throw new OpError('The polygon is too small (area under 2 m²).');
    const transition = a.transition ?? 'smooth';
    if (!TRANSITION_BY_ID[transition] || transition === 'neighbor') throw new OpError(`Unknown transition "${transition}". Use: ${TRANSITIONS.filter((t) => t.id !== 'neighbor').map((t) => t.id).join(', ')}.`);
    if (a.side !== undefined && !SIDES.some((s) => s.id === a.side)) throw new OpError('"side" must be "out" or "in".');
    if ((a.level === undefined) === (a.raise_by === undefined)) throw new OpError('Give exactly one of "level" (absolute height, m) or "raise_by" (relative to the current mean height inside, m).');
    const mean = meanHeightIn(world, poly);
    let level = a.level !== undefined ? num(a.level, 'level') : mean + num(a.raise_by, 'raise_by');
    level = Math.min(world.terrain.maxHeight, Math.max(0, r2(level)));
    world.contours ??= [];
    const e = normalizeContour({
      name: a.name ?? '', level, transition, width: optNum(a.width, 'width', 6), side: a.side ?? 'out', points: poly,
    });
    e.id = assignId(world, 'contour', e, a.id);
    world.contours.push(e);
    ch.created.push(e.id);
    ch.contours = true;
    return {
      created: e.id, level, previousMeanHeight: r2(mean),
      hint: 'This is a contour: the terrain inside is set to the level with a transition around. Change it with update_entities (level, transition, width, side, points) or delete it to restore the terrain.',
    };
  },

  paint_terrain(world, a, ch) {
    const poly = points(world, a.polygon, 'polygon', 3);
    const layer = resolveLayer(world, a.layer);
    const T = world.terrain;
    const b = polyBox(poly);
    const r = T.readRegion({ minX: b.x0, minZ: b.z0, maxX: b.x1, maxZ: b.z1 });
    let n = 0;
    for (let iz = 0; r && iz < r.h; iz++) {
      for (let ix = 0; ix < r.w; ix++) {
        if (!pointInPolygon([r.x0 + ix * r.cell, r.z0 + iz * r.cell], poly)) continue;
        const i = iz * r.w + ix;
        if (r.splat[i] !== layer.index) { r.splat[i] = layer.index; n++; }
      }
    }
    if (n) { T.writeRegion(r); ch.terrain = true; }
    return { layer: layer.id, cellsPainted: n };
  },

  scatter(world, a, ch) {
    const poly = points(world, a.polygon, 'polygon', 3);
    const presets = strList(a.presets, 'presets');
    if (!presets.length) throw new OpError('"presets" is empty.');
    const bad = presets.filter((id) => !SCATTER_IDS.has(id));
    if (bad.length) throw new OpError(`Not scatter presets: ${bad.join(', ')}. Scatter presets: ${[...SCATTER_IDS].join(', ')}.`);
    const density = optNum(a.density, 'density', 4);
    if (density <= 0 || density > 50) throw new OpError('"density" is instances per 100 m², 0…50.');
    const heights = {};
    for (const [id, r] of Object.entries(a.heights ?? {})) {
      if (!presets.includes(id) || !Array.isArray(r) || r.length !== 2) throw new OpError(`heights.${id} must be [min, max] for one of the presets.`);
      heights[id] = [num(r[0], `heights.${id}[0]`), num(r[1], `heights.${id}[1]`)];
    }
    const area = polygonArea(poly);
    if ((area * density) / 100 > MAX_SCATTER) throw new OpError(`That would be about ${Math.round((area * density) / 100)} instances; the limit is ${MAX_SCATTER} per call. Use a smaller polygon or density.`);
    world.scatter ??= {};
    const before = Object.fromEntries(presets.map((id) => [id, world.scatter[id]?.length ?? 0]));
    const rnd = rng(a.seed !== undefined ? num(a.seed, 'seed') : hashStr(JSON.stringify(poly) + presets.join()));
    const R = 6;
    const b = polyBox(poly);
    const opts = { presets, radius: R, density, sizeVar: 0.2, avoidRoads: a.avoid_roads !== false, maxSlope: optNum(a.max_slope, 'max_slope', 0), heights };
    for (let z = b.z0; z <= b.z1 + R; z += R) for (let x = b.x0; x <= b.x1 + R; x += R) {
      if (pointInPolygon([x, z], poly) || pointInPolygon([x - R / 2, z - R / 2], poly)) scatterDab(world, x, z, opts, rnd);
    }
    // дабы — круги; всё, что вышло за многоугольник, убираем
    let added = 0;
    for (const id of presets) {
      const list = world.scatter[id];
      if (!list) continue;
      const keep = list.slice(0, before[id]).concat(list.slice(before[id]).filter(([x, z]) => pointInPolygon([x, z], poly)));
      added += keep.length - before[id];
      if (keep.length) world.scatter[id] = keep; else delete world.scatter[id];
    }
    if (added) ch.scatter = true;
    return { added, area: Math.round(area) };
  },

  clear_scatter(world, a, ch) {
    const presets = strList(a.presets, 'presets');
    let poly = null;
    if (a.polygon !== undefined) poly = points(world, a.polygon, 'polygon', 3);
    else if (a.everywhere !== true) throw new OpError('Give "polygon", or "everywhere": true to clear the whole map.');
    let removed = 0;
    for (const [id, list] of Object.entries(world.scatter ?? {})) {
      if (presets.length && !presets.includes(id)) continue;
      const keep = poly ? list.filter(([x, z]) => !pointInPolygon([x, z], poly)) : [];
      removed += list.length - keep.length;
      if (keep.length) world.scatter[id] = keep; else delete world.scatter[id];
    }
    if (removed) ch.scatter = true;
    return { removed };
  },
};

/** Врезать путь (дорога или река) в рельеф. */
function carve(world, p, ch) {
  if (p.kind !== 'road' && p.kind !== 'river') throw new OpError(`Only roads and rivers can be carved; "${p.id}" is a ${p.kind}.`);
  // у реки заново врезаются и её врезанные притоки (устья под новым руслом)
  const r = carvePath(world.terrain, p, world);
  if (r.conflict) throw new OpError(`Points ${r.conflict.a}–${r.conflict.b} require ${r.conflict.need}‰.`);
  if (r.changed) ch.terrain = true;
  const out = { carvedCells: r.changed, maxGrade: r2(r.grade) };
  const trib = p.kind === 'river' ? tributariesOf(world, p.id).filter((q) => q.carved).map((q) => q.id) : [];
  if (trib.length) out.recarvedTributaries = trib;
  return out;
}

/** Новая запись сущности после правки u (проверенная и нормализованная). */
function patched(world, { type, e }, u, at) {
  const ALLOWED = {
    object: ['name', 'preset', 'x', 'y', 'z', 'rotY', 'size', 'tags', 'note', 'group'],
    wall: ['name', 'type', 'points', 'closed', 'height', 'thickness', 'tags', 'note', 'group'],
    zone: ['name', 'kind', 'polygon', 'refs', 'tags', 'note', 'group'],
    path: ['name', 'kind', 'surface', 'points', 'closed', 'width', 'widths', 'joins', 'depth', 'bottomWidth', 'edge', 'refs', 'tags', 'note', 'group'],
    note: ['text', 'x', 'z', 'attachedTo', 'group'],
    contour: ['name', 'level', 'transition', 'width', 'side', 'points', 'group', 'note'],
  }[type];
  const extra = Object.keys(u).filter((k) => k !== 'id' && !ALLOWED.includes(k));
  if (extra.length) throw new OpError(`${at}: fields not allowed for a ${type}: ${extra.join(', ')}. Allowed: ${ALLOWED.join(', ')}. Ids cannot be changed.`);
  const n = structuredClone(e);
  if (u.name !== undefined) n.name = String(u.name);
  if (u.note !== undefined) n.note = String(u.note);
  if (u.tags !== undefined) n.tags = strList(u.tags, `${at}.tags`);
  if (u.refs !== undefined) n.refs = strList(u.refs, `${at}.refs`);
  if (u.group !== undefined) setGroup(n, resolveGroup(world, u.group));
  if (type === 'object') {
    if (u.preset !== undefined) {
      const p = PRESET_BY_ID[u.preset];
      if (!p) throw new OpError(`${at}: unknown preset "${u.preset}".`);
      n.preset = p.id; n.kind = p.kind;
      if (u.size === undefined) n.size = [...p.size];
      if (p.prefab) { n.prefab = p.prefab; if (p.guid) n.prefabGuid = p.guid; } else { delete n.prefab; delete n.prefabGuid; }
    }
    if (u.size !== undefined) {
      if (!Array.isArray(u.size) || u.size.length !== 3) throw new OpError(`${at}.size must be [width, height, depth].`);
      n.size = u.size.map((v, k) => num(v, `${at}.size[${k}]`));
    }
    if (u.rotY !== undefined) n.rotY = r2(num(u.rotY, `${at}.rotY`));
    if (u.x !== undefined || u.z !== undefined || u.y !== undefined) {
      const [ox, oy, oz] = e.pos;
      const x = u.x !== undefined ? num(u.x, `${at}.x`) : ox, z = u.z !== undefined ? num(u.z, `${at}.z`) : oz;
      checkInside(world, x, z, `${at} position`);
      // без y — та же высота над землёй, что была (на платформе остаётся на платформе)
      const y = u.y !== undefined ? num(u.y, `${at}.y`) : world.terrain.heightAt(x, z) + (oy - world.terrain.heightAt(ox, oz));
      n.pos = [r2(x), r2(y), r2(z)];
    }
    return normalizeObject(n);
  }
  if (type === 'note') {
    if (u.text !== undefined) n.text = String(u.text);
    if (u.attachedTo !== undefined) {
      if (u.attachedTo && !findEntity(world, String(u.attachedTo))) throw new OpError(`${at}.attachedTo: no entity "${u.attachedTo}".`);
      n.attachedTo = u.attachedTo || null;
    }
    if (u.x !== undefined || u.z !== undefined) {
      const x = u.x !== undefined ? num(u.x, `${at}.x`) : e.pos[0], z = u.z !== undefined ? num(u.z, `${at}.z`) : e.pos[2];
      checkInside(world, x, z, `${at} position`);
      n.pos = [r2(x), ground(world, x, z), r2(z)];
    }
    return normalizeNote(n);
  }
  if (type === 'wall') {
    if (u.type !== undefined && !WALL_BY_ID[u.type]) throw new OpError(`${at}: unknown wall type "${u.type}".`);
    if (u.type !== undefined) n.type = u.type;
    if (u.points !== undefined) n.points = points(world, u.points, `${at}.points`, 2);
    if (u.closed !== undefined) n.closed = !!u.closed;
    if (u.height !== undefined) n.height = num(u.height, `${at}.height`);
    if (u.thickness !== undefined) n.thickness = num(u.thickness, `${at}.thickness`);
    return normalizeWall(n);
  }
  if (type === 'zone') {
    if (u.kind !== undefined && !ZONE_BY_ID[u.kind]) throw new OpError(`${at}: unknown zone kind "${u.kind}".`);
    if (u.kind !== undefined) n.kind = u.kind;
    if (u.polygon !== undefined) n.polygon = points(world, u.polygon, `${at}.polygon`, 3);
    return normalizeZone(n);
  }
  if (type === 'path') {
    if (u.kind !== undefined && !PATH_BY_ID[u.kind]) throw new OpError(`${at}: unknown path kind "${u.kind}".`);
    if (u.kind !== undefined) n.kind = u.kind;
    Object.assign(n, ditchFields(u, n.kind));
    if (u.surface !== undefined) {
      if (n.kind !== 'road') throw new OpError(`${at}: "surface" is only for roads.`);
      if (!SURFACE_BY_ID[u.surface]) throw new OpError(`${at}: unknown road surface "${u.surface}".`);
      n.surface = u.surface;
    }
    if (u.points !== undefined) {
      const old = n.points;
      n.points = points(world, u.points, `${at}.points`, 2);
      if (u.widths === undefined) keepWidths(n, old); // у новых точек — ширина реки в этом месте
    }
    if (u.closed !== undefined) n.closed = !!u.closed;
    for (const f of ['widths', 'joins']) if (u[f] != null && n.kind !== 'river') throw new OpError(`${at}: "${f}" is only for rivers.`);
    if (u.widths !== undefined) {
      if (u.widths === null) delete n.widths; else n.widths = widthList(u.widths, n.points.length, `${at}.widths`);
    }
    if (u.width !== undefined) {
      const w = num(u.width, `${at}.width`);
      // у реки разной ширины — вся река в той же пропорции (если widths не заданы этой же правкой)
      if (n.kind === 'river' && n.widths && u.widths === undefined) scaleWidths(n, w); else { n.width = w; if (u.widths === null) delete n.widths; }
    }
    if (u.joins !== undefined) {
      if (u.joins === null || u.joins === '') delete n.joins; else n.joins = mainRiver(world, n, u.joins, `${at}.joins`);
    }
    if (['points', 'closed', 'width', 'widths', 'kind', 'joins'].some((f) => u[f] !== undefined)) delete n.carved; // врезка была под старой линией
    return normalizePath(n);
  }
  // горизонталь
  if (u.level !== undefined) n.level = Math.min(world.terrain.maxHeight, Math.max(0, r2(num(u.level, `${at}.level`))));
  if (u.transition !== undefined) {
    if (!TRANSITION_BY_ID[u.transition]) throw new OpError(`${at}: unknown transition "${u.transition}".`);
    n.transition = u.transition;
  }
  if (u.width !== undefined) n.width = num(u.width, `${at}.width`);
  if (u.side !== undefined) {
    if (!SIDES.some((s) => s.id === u.side)) throw new OpError(`${at}: "side" must be "out" or "in".`);
    n.side = u.side;
  }
  if (u.points !== undefined) n.points = points(world, u.points, `${at}.points`, 3);
  return normalizeContour(n);
}

/** Операции, которые меняют мир (остальные — только чтение). */
export const WRITE_OPS = new Set(['place_objects', 'draw_wall', 'draw_zone', 'draw_path', 'add_note', 'create_group', 'update_entities',
  'move_entities', 'delete_entities', 'carve_path', 'extend_map', 'shape_terrain', 'paint_terrain', 'scatter', 'clear_scatter']);
export const OP_NAMES = Object.keys(OPS);

// Операции, после которых рельеф может сдвинуться под стоящими на земле объектами.
const TERRAIN_OPS = new Set(['shape_terrain', 'update_entities', 'move_entities', 'delete_entities', 'carve_path', 'draw_path']);

/** Объекты и заметки, которые сейчас стоят на земле (основание на рельефе). */
function grounded(world) {
  const out = [];
  for (const e of [...world.objects, ...world.notes]) if (Math.abs(e.pos[1] - world.terrain.heightAt(e.pos[0], e.pos[2])) < 0.05) out.push(e);
  return out;
}

/**
 * Выполнить операцию над миром. Возвращает { result, changes }. Ошибка проверки — OpError (мир не изменён:
 * все проверки идут до первой правки). syncTerrain() — пересчитать рельеф под изменившимися горизонталями
 * (в редакторе — syncContours, в сервере — applyContours). Что стояло на земле, остаётся на земле: дом
 * на холме поднимается вместе с горизонталью, у врезанной дороги — опускается.
 */
export function runOp(world, name, args = {}, { syncTerrain } = {}) {
  const op = OPS[name];
  if (!op) throw new OpError(`Unknown operation "${name}".`);
  if (args === null || typeof args !== 'object' || Array.isArray(args)) throw new OpError('Arguments must be an object.');
  const changes = newChanges();
  const before = TERRAIN_OPS.has(name) ? grounded(world) : null;
  const beds = WRITE_OPS.has(name) ? carvedBeds(world) : null; // линии врезанных дорог и рек до правки
  const ditches = beds && ditchBeds(world);
  const result = op(world, args, changes);
  // притоки остаются на своих реках: главную сдвинули, удалили или сменили ей вид
  if (WRITE_OPS.has(name)) for (const id of syncJoins(world)) if (!changes.updated.includes(id)) changes.updated.push(id);
  // врезанные дороги и реки, которые правка сдвинула или сделала шире/уже, — врезка под новую линию
  const recarved = beds ? recarveEdited(world.terrain, world, beds) : { rivers: [], roads: [] };
  if (ditches && syncDitches(world.terrain, world, ditches)) changes.terrain = true;
  for (const [key, ids] of [['recarvedRivers', recarved.rivers], ['recarvedRoads', recarved.roads]]) {
    if (!ids.length) continue;
    changes.terrain = true;
    for (const id of ids) if (!changes.updated.includes(id)) changes.updated.push(id);
    if (result && typeof result === 'object') result[key] = ids;
  }
  if (changes.contours) syncTerrain?.();
  if (before && (changes.terrain || (changes.contours && syncTerrain))) {
    const skip = new Set([...changes.updated, ...changes.removed]); // заданное явно не трогаем
    const moved = [];
    for (const e of before) {
      if (skip.has(e.id)) continue;
      const g = ground(world, e.pos[0], e.pos[2]);
      if (Math.abs(g - e.pos[1]) > 0.005) { e.pos[1] = g; moved.push(e.id); }
    }
    if (moved.length) {
      changes.updated.push(...moved);
      if (result && typeof result === 'object') result.followedTerrain = moved;
    }
  }
  return { result, changes };
}

function ditchFields(input, kind) {
  const fields = {};
  for (const key of ['edge', 'depth', 'bottomWidth']) {
    if (input[key] === undefined) continue;
    if (kind !== 'ditch') throw new OpError(`${key} is only for ditches.`);
    const value = input[key];
    if (key === 'edge') {
      if (!DITCH_EDGES.some((t) => t.id === value)) throw new OpError('Unknown ditch edge.');
    } else if (num(value, key) < (key === 'depth' ? 0.01 : 0)) throw new OpError(`Invalid ${key}.`);
    fields[key] = value;
  }
  return fields;
}
