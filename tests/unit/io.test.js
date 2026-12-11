import { test, eq, near, ok, deepEq, throws } from './harness.js';
import * as io from '../../js/io.js';
import { SCHEMA_VERSION } from '../../js/catalog.js';
import { sampleWorld } from './fixtures.js';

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
  w.terrain = w.terrain.extended('south', 16);
  const back = roundTrip(w);
  eq(back.terrain.z0, -16);
  eq(back.terrain.sizeZ, 64);
});

test('io: формат и версия проекта, старое имя формата принимается', () => {
  const p = io.serializeProject(sampleWorld());
  eq(p.format, 'protolevel/project');
  eq(p.version, SCHEMA_VERSION);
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
  near(dv.getUint16(0, true) / 65535 * t.maxHeight, t.heights[0], t.maxHeight / 65535);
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
