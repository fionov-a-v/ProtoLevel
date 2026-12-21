import { test, eq, near, ok, deepEq, throws } from './harness.js';
import * as io from '../../js/io.js';
import { SCHEMA_VERSION } from '../../js/catalog.js';
import { Terrain } from '../../js/terrain.js';
import { worldFromTemplate } from '../../js/templates.js';
import { grid, sampleWorld, shapeTerrain } from './fixtures.js';

const roundTrip = (w) => io.deserializeProject(JSON.parse(JSON.stringify(io.serializeProject(w))));

test('io: проект сохраняется и открывается без потерь', () => {
  const w = sampleWorld();
  const back = roundTrip(w);
  eq(back.name, w.name);
  eq(back.terrain.sizeX, 64);
  eq(back.terrain.sizeZ, 48);
  // высоты хранятся в 16 бит: точность maxHeight / 65535
  for (const [x, z] of [[0, 0], [10, 47], [63, 24]]) near(back.terrain.heightAt(x, z), w.terrain.heightAt(x, z), w.terrain.maxHeight / 65535 + 1e-6);
  eq(back.terrain.layerAt(0, 0), 6, 'слой поверхности');
  for (const k of io.LAYER_KEYS) deepEq(back[k], w[k], k);
  deepEq(back.groups, w.groups, 'группы');
  deepEq(back.scatter, w.scatter, 'разброс');
});

test('io: смещённый угол карты сохраняется', () => {
  const w = sampleWorld();
  w.terrain.baseHeight = 7.5;
  w.terrain = w.terrain.extended('south', 16);
  const back = roundTrip(w);
  eq(back.terrain.z0, -16);
  eq(back.terrain.sizeZ, 64);
  eq(back.terrain.baseHeight, 7.5, 'базовая высота — для ровного расширения');
});

/** Проект в формате v1 (рельеф сеткой cell), как его сохраняла прошлая версия редактора. */
function projectV1(w) {
  const { tree, ...terrain } = JSON.parse(JSON.stringify(io.serializeProject(w))).terrain;
  const base = io.encodeBase(w.terrain);
  return {
    ...JSON.parse(JSON.stringify(io.serializeProject(w))), version: 1,
    terrain: {
      ...terrain,
      heights: { encoding: 'u16le-base64', data: io.bytesToBase64(io.heightsToU16LE(w.terrain)) },
      splat: { encoding: 'u8-base64', data: io.bytesToBase64(io.splatToU8(w.terrain)) },
      ...(base ? { base } : {}),
    },
  };
}

test('io: проект v2 хранит деление сетки, шаг 0,5 м и закрепления; v1 открывается', () => {
  const w = worldFromTemplate('village');
  const T = w.terrain;
  T.applyBrush('detail', 100, 60, 6, 0, 0, { detail: 0.5 }); T.endStroke();
  const r = T.readRegion({ minX: 98, minZ: 58, maxX: 102, maxZ: 62 });
  eq(r.cell, 0.5);
  for (let i = 0; i < r.heights.length; i++) r.heights[i] += (i % 3) * 0.1; // детали, видные только на сетке 0,5 м
  T.writeRegion(r);
  const json = JSON.parse(JSON.stringify(io.serializeProject(w)));
  ok(json.terrain.tree?.data && !json.terrain.heights && !json.terrain.splat, 'рельеф — одним блоком дерева');
  const back = io.deserializeProject(json);
  eq(JSON.stringify(back.terrain.leafStats()), JSON.stringify(T.leafStats()), 'то же деление и закрепления');
  const a = T.readRegion(T.bounds, { step: 0.5 }), b = back.terrain.readRegion(T.bounds, { step: 0.5 });
  let e = 0;
  for (let i = 0; i < a.heights.length; i++) e = Math.max(e, Math.abs(a.heights[i] - b.heights[i]));
  ok(e <= T.maxHeight / 65535, `высоты на сетке 0,5 м — с точностью 16 бит: ${e}`);
  ok(a.splat.every((v, i) => v === b.splat[i]), 'слои те же');
  // повторное сохранение того, что открыли, даёт тот же файл
  const again = io.serializeProject(back);
  eq(again.terrain.tree.data, io.serializeProject(io.deserializeProject(JSON.parse(JSON.stringify(again)))).terrain.tree.data);
  // ровная большая карта — почти ничего
  const big = io.emptyWorld({ size: 2048 });
  ok(io.serializeProject(big).terrain.tree.data.length < 20000, 'карта 2048×2048 м без правок — меньше 20 КБ');
  // проект v1 (сетка 1 м и base прямоугольником) открывается: те же высоты, слои и base
  const s = sampleWorld();
  const old = io.deserializeProject(JSON.parse(JSON.stringify(projectV1(s))));
  const g0 = grid(s.terrain), g1 = grid(old.terrain);
  ok(g0.heights.every((v, i) => Math.abs(v - g1.heights[i]) <= s.terrain.maxHeight / 65535 + 1e-6), 'высоты v1');
  ok(g0.splat.every((v, i) => v === g1.splat[i]), 'слои v1');
  eq(old.terrain.layerAt(0, 0), 6);
});

test('io: повреждённый рельеф в проекте — понятная ошибка', () => {
  const json = JSON.parse(JSON.stringify(io.serializeProject(sampleWorld())));
  const bytes = io.base64ToBytes(json.terrain.tree.data);
  throws(() => io.deserializeProject({ ...json, terrain: { ...json.terrain, tree: { data: io.bytesToBase64(bytes.subarray(0, bytes.length - 3)) } } }), /повреждён/);
  throws(() => io.deserializeProject({ ...json, terrain: { ...json.terrain, sizeX: 128 } }), /повреждён/, 'плитки не те, что у карты');
  const nv = bytes.slice(); nv[4] = 9;
  throws(() => io.deserializeProject({ ...json, terrain: { ...json.terrain, tree: { data: io.bytesToBase64(nv) } } }), /более новой версией/);
});

test('io: шаг карты высот в экспорте — авто, выбранный, только подходящий карте', () => {
  const w = io.emptyWorld({ sizeX: 256, sizeZ: 192 });
  const t = w.terrain;
  eq(String(io.exportSteps(t)), '0.5,1,2,4');
  eq(io.exportStep(w), 1, 'авто: шаг сетки редактора');
  t.applyBrush('detail', 100, 100, 3, 0, 0, { detail: 0.5 }); t.endStroke();
  eq(io.exportStep(w), 0.5, 'авто: есть детализация 0,5 м — не теряется');
  w.exportStep = 4;
  const j = io.buildWorldJson(w);
  eq(j.terrain.cell, 4); deepEq(j.terrain.resolution, [65, 49]);
  const raw = io.terrainRaw(w);
  eq(raw.step, 4); eq(raw.height.length, 65 * 49 * 2); eq(raw.splat.length, 65 * 49);
  ok(j.terrain.heightmap.format.includes('65') && j.terrain.heightmap.format.includes('4'), 'описание карты высот — с новым размером и шагом');
  const back = io.deserializeProject(JSON.parse(JSON.stringify(io.serializeProject(w))));
  eq(back.exportStep, 4, 'выбранный шаг хранится в проекте');
  // край карты не на сетке 4 м — такой шаг не подходит
  const odd = { terrain: w.terrain.extended('east', 37), exportStep: 4 };
  eq(String(io.exportSteps(odd.terrain)), '0.5,1');
  eq(io.exportStep(odd), 0.5);
  // сетка 2 м точно передаёт рельеф из квадратов не мельче 2 м
  const s = { terrain: new Terrain({ sizeX: 128, sizeZ: 128, maxHeight: 60, baseHeight: 5 }), exportStep: 2 };
  const r = s.terrain.readRegion(s.terrain.bounds, { step: 4 });
  for (let j2 = 0; j2 < r.h; j2++) for (let i = 0; i < r.w; i++) r.heights[j2 * r.w + i] = 5 + ((i * 7 + j2 * 3) % 5);
  s.terrain.writeRegion(r);
  const h = io.heightsToU16LE(s.terrain, 2), dv = new DataView(h.buffer);
  near(dv.getUint16((3 * 65 + 5) * 2, true) / 65535 * 60, s.terrain.heightAt(10, 6), 60 / 65535);
});

test('io: формат и версия проекта, старое имя формата принимается', () => {
  const p = io.serializeProject(sampleWorld());
  eq(p.format, 'protolevel/project');
  eq(p.version, io.PROJECT_VERSION);
  eq(io.PROJECT_VERSION, 2, 'проект v2 — рельеф деревом квадратов');
  eq(io.buildWorldJson(sampleWorld()).version, SCHEMA_VERSION, 'world.json — своя версия, рельеф проекта её не меняет');
  throws(() => io.deserializeProject({ ...p, version: 3 }), /более новой версией/);
  ok(io.isFormat({ format: 'worldsketch/project' }, 'project'));
  ok(!io.isFormat({ format: 'protolevel/world' }, 'project'));
  ok(!io.isFormat(null, 'world'));
  throws(() => io.deserializeProject({ format: 'other' }), /не проект/);
  const legacy = io.deserializeProject({ ...JSON.parse(JSON.stringify(p)), format: 'worldsketch/project' });
  eq(legacy.name, 'Тестовый мир');
});

test('io: нормализация заполняет значения по умолчанию', () => {
  const o = io.normalizeObject({ id: ' a ', preset: 'tree' });
  eq(o.id, 'a');
  eq(o.kind, 'vegetation');
  deepEq(o.pos, [0, 0, 0]);
  eq(o.size.length, 3);
  const w = io.normalizeWall({ id: 'w', points: [[0, 0, 0], [1, 5, 2]] });
  eq(w.type, 'wall');
  deepEq(w.points, [[0, 0], [1, 2]], 'точки [x, y, z] → [x, z]');
  const p = io.normalizePath({ id: 'p', kind: 'road', points: [] });
  eq(p.surface, 'dirt', 'дорога без покрытия — грунтовка');
  eq(p.width, 4);
  eq(io.normalizePath({ id: 'r', kind: 'route', carved: true, points: [] }).carved, undefined, 'carved только у дорог и рек');
  eq(io.normalizeZone({ id: 'z', kind: 'nope', points: [[0, 0]] }).kind, 'area');
});

test('io: группы из members и из поля group', () => {
  const layers = { objects: [{ id: 'a' }, { id: 'b', group: 'ghost' }], walls: [], zones: [], paths: [], notes: [] };
  const groups = io.normalizeGroups([{ id: 'g1', name: 'Деревня', members: ['a'] }, { id: 'g1' }], layers);
  eq(layers.objects[0].group, 'g1');
  deepEq(groups.map((g) => g.id), ['g1', 'ghost'], 'дубликат отброшен, недостающая группа создана');
});

test('io: world.json — структура, сводки и обратный импорт', () => {
  const w = sampleWorld();
  const j = JSON.parse(JSON.stringify(io.buildWorldJson(w)));
  eq(j.format, 'protolevel/world');
  deepEq(j.terrain.bounds, { minX: 0, minZ: 0, maxX: 64, maxZ: 48 });
  deepEq(j.terrain.resolution, [65, 49]);
  eq(j.summary.objectCount, 2);
  eq(j.summary.scatterCount, 3);
  eq(j.scatter.counts.tree, 2);
  deepEq(j.groups[0].members.sort(), ['house_small_01', 'wall_01']);
  ok(j.presets.house_small, 'в словарь попали только используемые пресеты');
  ok(!j.presets.tower);
  // строки overview идут с севера на юг
  ok(j.terrain.overview.heights[0].z > j.terrain.overview.heights.at(-1).z);
  const layers = io.layersFromWorldJson(j);
  for (const k of io.LAYER_KEYS) deepEq(layers[k], w[k], k);
});

test('io: world.json с повторным id отклоняется', () => {
  const j = JSON.parse(JSON.stringify(io.buildWorldJson(sampleWorld())));
  j.walls[0].id = 'house_small_01';
  throws(() => io.layersFromWorldJson(j), /повторяющийся id/);
});

test('io: карта высот RAW — 16 бит, little-endian, юг первой строкой', () => {
  const w = sampleWorld();
  const t = w.terrain;
  const raw = io.heightsToU16LE(t);
  eq(raw.length, t.resX * t.resZ * 2);
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  near(dv.getUint16(0, true) / 65535 * t.maxHeight, t.heightAt(t.x0, t.z0), t.maxHeight / 65535);
  const lastRow = (t.resZ - 1) * t.resX * 2;
  ok(dv.getUint16(lastRow, true) > dv.getUint16(0, true), 'северный край выше южного');
});

test('io: base64 туда и обратно', () => {
  const b = new Uint8Array(70000).map((_, i) => (i * 31) & 255);
  deepEq(Array.from(io.base64ToBytes(io.bytesToBase64(b)).slice(0, 64)), Array.from(b.slice(0, 64)));
  eq(io.base64ToBytes(io.bytesToBase64(b)).length, b.length);
});

test('io: scatter.json', () => {
  const s = io.buildScatterJson(sampleWorld());
  eq(s.format, 'protolevel/scatter');
  deepEq(Object.keys(s.presets).sort(), ['rock', 'tree']);
  eq(s.items.tree.length, 2);
});

test('io: имя файла без запрещённых символов', () => {
  eq(io.fileSlug('Деревня: у реки?'), 'Деревня_у_реки_');
  eq(io.fileSlug(''), 'world');
});
