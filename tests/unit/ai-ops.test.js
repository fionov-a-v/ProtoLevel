// Операции MCP-сервера над миром (js/ai/ops.js): создание, правка, удаление, рельеф, разброс, проверки.
import { test, eq as same, deepEq, near, ok, throws } from './harness.js';
import { emptyWorld } from '../../js/io.js';
import { applyContours } from '../../js/contours.js';
import { OpError, OP_NAMES, WRITE_OPS, findEntity, hasChanges, runOp } from '../../js/ai/ops.js';
import { TOOLS } from '../../js/ai/tools.js';
import { shapeTerrain } from './fixtures.js';

// массивы и объекты сравниваем по содержимому
const eq = (a, b, m) => (b !== null && typeof b === 'object' ? deepEq(a, b, m) : same(a, b, m));
const world = () => emptyWorld({ name: 'AI', sizeX: 100, sizeZ: 80, baseHeight: 5, maxHeight: 40 });
const run = (w, op, args) => runOp(w, op, args);
const fails = (w, op, args, re) => throws(() => run(w, op, args), re);

test('ai-ops: каждый инструмент — операция мира или инструмент редактора/сервера', () => {
  const special = new Set(['get_status', 'get_map_image', 'get_selection', 'show_entities']);
  for (const t of TOOLS) ok(special.has(t.name) || OP_NAMES.includes(t.name), `нет операции для ${t.name}`);
  for (const op of WRITE_OPS) ok(OP_NAMES.includes(op), op);
  for (const t of TOOLS) {
    eq(t.inputSchema.type, 'object', t.name);
    ok(t.description.length > 20, t.name);
    eq(!!t.annotations.readOnlyHint, !WRITE_OPS.has(t.name), `readOnlyHint у ${t.name}`);
  }
});

test('ai-ops: place_objects — на земле, id по пресету, всё или ничего', () => {
  const w = world();
  const { result, changes } = run(w, 'place_objects', { objects: [
    { preset: 'house_small', x: 10, z: 20, rotY: 90, name: 'Кузница', tags: ['shop'] },
    { preset: 'house_small', x: 30, z: 20 },
    { preset: 'tree', x: 50, z: 50, y: 12 },
  ] });
  eq(result.created.map((c) => c.id), ['house_small_01', 'house_small_02', 'tree_01']);
  eq(w.objects[0].pos, [10, 5, 20]);
  eq(w.objects[0].rotY, 90);
  eq(w.objects[0].size, [8, 5, 6]);
  eq(w.objects[2].pos[1], 12);
  eq(changes.created.length, 3);
  // ошибка в одном — не ставится ничего
  fails(w, 'place_objects', { objects: [{ preset: 'house_small', x: 1, z: 1 }, { preset: 'nope', x: 1, z: 1 }] }, /unknown preset "nope"/);
  fails(w, 'place_objects', { objects: [{ preset: 'tree', x: 500, z: 1 }] }, /outside the map/);
  fails(w, 'place_objects', { objects: [{ preset: 'tree', x: 1, z: 1, id: 'Bad Id' }] }, /Invalid id/);
  fails(w, 'place_objects', { objects: [{ preset: 'tree', x: 1, z: 1, id: 'a' }, { preset: 'tree', x: 2, z: 2, id: 'a' }] }, /already used/);
  eq(w.objects.length, 3);
  let err = null;
  try { run(w, 'place_objects', { objects: [{ preset: 'tree', x: 1, z: 1, group: 'Village' }] }); } catch (e) { err = e; }
  ok(err instanceof OpError && /Unknown group/.test(err.message), 'ошибка проверки — OpError');
});

test('ai-ops: стены, зоны, пути, заметки, группы', () => {
  const w = world();
  run(w, 'place_objects', { objects: [{ preset: 'npc', x: 20, z: 20 }] });
  eq(run(w, 'draw_wall', { points: [[10, 10], [30, 10], [30, 30]], type: 'fence' }).result.created, 'fence_01');
  eq(w.walls[0].height, 1.4);
  const z = run(w, 'draw_zone', { polygon: [[0, 0], [40, 0], [40, 40], [0, 40]], kind: 'combat', refs: ['npc_01', 'ghost'] }).result;
  eq(z.created, 'zone_combat_01');
  eq(z.area, 1600);
  ok(/ghost/.test(z.warning));
  const r = run(w, 'draw_path', { points: [[5, 60], [95, 60]], kind: 'road', surface: 'gravel' }).result;
  eq(r.created, 'road_01');
  eq(r.width, 5);
  fails(w, 'draw_path', { points: [[5, 60], [95, 60]], kind: 'route', surface: 'gravel' }, /only for kind "road"/);
  eq(run(w, 'add_note', { text: 'Тут засада', attachedTo: 'npc_01' }).result.created, 'note_01');
  eq(w.notes[0].pos, [20, 5, 20]);
  const g = run(w, 'create_group', { name: 'Village', members: ['npc_01', 'fence_01'] });
  eq(g.result.created, 'group_01');
  ok(g.changes.groups);
  eq(w.objects[0].group, 'group_01');
  run(w, 'place_objects', { objects: [{ preset: 'tree', x: 1, z: 1, group: 'village' }] }); // группа по названию
  eq(w.objects[1].group, 'group_01');
  fails(w, 'create_group', { name: 'village' }, /already exists/);
});

test('ai-ops: update, move, delete — правки и ссылки', () => {
  const w = world();
  run(w, 'place_objects', { objects: [{ preset: 'platform', x: 20, z: 20 }, { preset: 'barrel', x: 20, z: 20, y: 5.5 }] });
  run(w, 'draw_path', { points: [[5, 60], [95, 60]], kind: 'patrol', refs: ['barrel_01'] });
  run(w, 'add_note', { text: 'бочка', attachedTo: 'barrel_01' });
  const obj = w.objects[1];
  run(w, 'update_entities', { updates: [{ id: 'barrel_01', x: 30, name: 'Бочка' }] });
  ok(w.objects[1] === obj, 'тот же объект в памяти');
  eq(obj.pos, [30, 5.5, 20], 'высота над землёй сохраняется');
  eq(obj.name, 'Бочка');
  fails(w, 'update_entities', { updates: [{ id: 'barrel_01', points: [] }] }, /not allowed/);
  fails(w, 'update_entities', { updates: [{ id: 'nope', name: 'x' }] }, /no entity "nope"/);
  run(w, 'update_entities', { updates: [{ id: 'barrel_01', preset: 'crate' }] });
  eq(obj.preset, 'crate');
  eq(obj.size, [1, 1, 1]);
  run(w, 'move_entities', { ids: ['patrol_01', 'platform_01'], dx: 5, dz: -10 });
  eq(w.paths[0].points[0], [10, 50]);
  eq(w.objects[0].pos, [25, 5, 10]);
  fails(w, 'move_entities', { ids: ['patrol_01'], dx: 500 }, /outside the map/);
  eq(w.paths[0].points[0], [10, 50], 'ошибка — ничего не сдвинуто');
  const d = run(w, 'delete_entities', { ids: ['barrel_01'] });
  eq(d.changes.removed, ['barrel_01']);
  eq(w.notes[0].attachedTo, null);
  eq(w.paths[0].refs, []);
  fails(w, 'delete_entities', { ids: ['platform_01', 'nope'] }, /Nothing was deleted/);
  eq(w.objects.length, 1);
});

test('ai-ops: shape_terrain — горизонталь, raise_by, правка и удаление возвращают рельеф', () => {
  const w = world();
  const T = w.terrain;
  const poly = [[30, 30], [60, 30], [60, 50], [30, 50]];
  // пересчёт рельефа под горизонталями — как в сервере
  let applied = [];
  const syncTerrain = () => { applyContours(T, applied, w.contours); applied = structuredClone(w.contours); };
  const go = (op, args) => runOp(w, op, args, { syncTerrain });
  go('place_objects', { objects: [{ preset: 'house_small', x: 45, z: 40 }, { preset: 'crate', x: 40, z: 35, y: 9 }, { preset: 'tree', x: 90, z: 70 }] });
  const { result, changes } = go('shape_terrain', { polygon: poly, raise_by: 10, transition: 'linear', width: 5 });
  eq(result.created, 'contour_01');
  eq(result.level, 15);
  ok(changes.contours);
  near(T.heightAt(45, 40), 15, 1e-3);
  near(T.heightAt(62.5, 40), 10, 0.05);
  eq(result.followedTerrain, ['house_small_01'], 'дом поднялся с холмом, ящик на опоре и дерево вдали — нет');
  eq(w.objects[0].pos[1], 15);
  eq(w.objects[1].pos[1], 9);
  ok(changes.updated.includes('house_small_01'));
  go('update_entities', { updates: [{ id: 'contour_01', level: 20 }] });
  near(T.heightAt(45, 40), 20, 1e-3);
  eq(w.objects[0].pos[1], 20);
  go('delete_entities', { ids: ['contour_01'] });
  near(T.heightAt(45, 40), 5, 1e-3);
  eq(w.objects[0].pos[1], 5);
  fails(w, 'shape_terrain', { polygon: poly }, /exactly one of "level"/);
  fails(w, 'shape_terrain', { polygon: poly, level: 3, transition: 'neighbor' }, /Unknown transition/);
});

test('ai-ops: paint_terrain, carve_path, sample_terrain', () => {
  const w = world();
  const p = run(w, 'paint_terrain', { polygon: [[10, 10], [20, 10], [20, 20], [10, 20]], layer: 'sand' });
  eq(p.result.cellsPainted, 100); // узлы строго внутри квадрата 10…20
  ok(p.changes.terrain);
  eq(run(w, 'paint_terrain', { polygon: [[10, 10], [20, 10], [20, 20], [10, 20]], layer: 3 }).result.cellsPainted, 0);
  fails(w, 'paint_terrain', { polygon: [[10, 10], [20, 10], [20, 20]], layer: 'lava' }, /Unknown terrain layer/);
  const s = run(w, 'sample_terrain', { points: [[15, 15], [90, 70], [999, 0]] }).result.samples;
  eq(s[0], { x: 15, z: 15, h: 5, slopeDeg: 0, layer: 'sand' });
  eq(s[1].layer, 'grass');
  ok(s[2].outside);
  // холм и дорога через него: врезка меняет рельеф
  shapeTerrain(w.terrain, (x, z, ix) => 5 + 8 * Math.exp(-((ix - 50) ** 2) / 200));
  run(w, 'draw_path', { points: [[5, 40], [95, 40]], kind: 'road', surface: 'asphalt' });
  run(w, 'place_objects', { objects: [{ preset: 'crate', x: 50, z: 40 }] });
  const y0 = w.objects[0].pos[1];
  const c = run(w, 'carve_path', { id: 'road_01' });
  ok(c.result.carvedCells > 0);
  eq(c.result.followedTerrain, ['crate_01'], 'ящик на дороге опустился вместе с полотном');
  ok(w.objects[0].pos[1] < y0 - 1);
  near(w.objects[0].pos[1], w.terrain.heightAt(50, 40), 0.01);
  ok(c.result.maxGrade <= 0.09);
  ok(w.paths[0].carved);
  fails(w, 'carve_path', { id: 'nope' }, /No path/);
  // врезанную дорогу сдвинули: врезана по новой линии, бугор на старом месте снова на месте, ящик — на нём
  const top = 5 + 8;
  const m = run(w, 'move_entities', { ids: ['road_01'], dz: 20 });
  deepEq(m.result.recarvedRoads, ['road_01']);
  ok(m.changes.terrain);
  ok(w.paths[0].carved, 'снова врезана');
  near(w.terrain.heightAt(50, 40), top, 0.3, 'выемка в бугре засыпана');
  ok(w.terrain.heightAt(50, 60) < top - 1, 'новая выемка');
  near(w.objects[0].pos[1], w.terrain.heightAt(50, 40), 0.01, 'ящик поднялся с землёй');
});

test('ai-ops: scatter — только внутри многоугольника, повторяемо; clear_scatter', () => {
  const w = world();
  const poly = [[10, 10], [50, 10], [50, 40], [10, 40]];
  const r = run(w, 'scatter', { polygon: poly, presets: ['tree', 'tree_pine'], density: 5, heights: { tree: [6, 10] }, seed: 7 }).result;
  ok(r.added > 30, `посажено ${r.added}`);
  for (const list of Object.values(w.scatter)) for (const [x, z] of list) ok(x >= 10 && x <= 50 && z >= 10 && z <= 40, `${x}, ${z}`);
  const w2 = world();
  eq(run(w2, 'scatter', { polygon: poly, presets: ['tree', 'tree_pine'], density: 5, heights: { tree: [6, 10] }, seed: 7 }).result.added, r.added);
  fails(w, 'scatter', { polygon: poly, presets: ['house_small'] }, /Not scatter presets/);
  fails(w, 'clear_scatter', {}, /everywhere/);
  const c = run(w, 'clear_scatter', { polygon: [[10, 10], [30, 10], [30, 40], [10, 40]], presets: ['tree'] });
  ok(c.result.removed > 0);
  const left = run(w, 'clear_scatter', { everywhere: true }).result.removed;
  eq(c.result.removed + left, r.added);
  eq(Object.keys(w.scatter).length, 0);
});

test('ai-ops: чтение — find, get, catalog, brief, world_info не меняют мир', () => {
  const w = world();
  run(w, 'place_objects', { objects: [{ preset: 'house_small', x: 10, z: 10, tags: ['shop'] }, { preset: 'tree', x: 80, z: 70 }] });
  run(w, 'draw_wall', { points: [[10, 30], [40, 30]] });
  const f = run(w, 'find_entities', { types: ['object'], area: [0, 0, 50, 50] });
  eq(f.result.total, 1);
  eq(f.result.items[0], { id: 'house_small_01', type: 'object', preset: 'house_small', kind: 'building', x: 10, z: 10, tags: ['shop'] });
  ok(!hasChanges(f.changes));
  eq(run(w, 'find_entities', { tag: 'shop' }).result.total, 1);
  eq(run(w, 'find_entities', { near: { x: 80, z: 70, radius: 3 } }).result.items[0].id, 'tree_01');
  eq(run(w, 'find_entities', { types: ['wall'] }).result.items[0].bbox, [10, 30, 40, 30]);
  const g = run(w, 'get_entities', { ids: ['wall_01', 'zzz'] }).result;
  eq(g.items[0].length, 30);
  eq(g.missing, ['zzz']);
  const cat = run(w, 'get_catalog', { lang: 'en' }).result;
  ok(cat.presets.some((p) => p.id === 'tree' && p.scatter && p.label === 'Tree'));
  ok(cat.zoneKinds.some((z) => z.id === 'combat'));
  ok(/house_small_01/.test(run(w, 'get_brief', { lang: 'en' }).result));
  const info = run(w, 'world_info').result;
  eq(info.counts.objects, 2);
  eq(info.size, [100, 80]);
  const wj = run(w, 'get_world_json', {}).result;
  eq(wj.objects.length, 2);
  ok(!wj.terrain.overview);
  fails(w, 'nope', {}, /Unknown operation/);
  ok(findEntity(w, 'wall_01'));
});

test('ai-ops: канава меняет грунт один раз и засыпается при удалении', () => {
  const w = world();
  const r = run(w, 'draw_path', { id: 'ditch_test', kind: 'ditch', points: [[10, 20], [60, 20]],
    width: 6, depth: 2, bottomWidth: 2, edge: 'linear' });
  ok(r.changes.terrain);
  near(w.terrain.heightAt(30, 20), 3);
  near(w.terrain.heightAt(30, 22), 4);
  run(w, 'update_entities', { updates: [{ id: 'ditch_test', depth: 3 }] });
  near(w.terrain.heightAt(30, 20), 2);
  run(w, 'delete_entities', { ids: ['ditch_test'] });
  near(w.terrain.heightAt(30, 20), 5);
});

test('ai-ops: extend_map — земля с нужных сторон, всё прежнее на месте', () => {
  const w = world();
  shapeTerrain(w.terrain, (x, z) => 5 + x / 20 + z / 40);
  run(w, 'place_objects', { objects: [{ preset: 'house_small', x: 90, z: 20 }] });
  const pos = [...w.objects[0].pos], old = w.terrain, was = [[10, 10], [50, 40], [99, 79]].map(([x, z]) => old.heightAt(x, z));
  fails(w, 'draw_path', { points: [[90, 20], [150, 20]] }, /outside the map.*extend_map/);
  const { result, changes } = run(w, 'extend_map', { east: 100, south: 50 });
  eq(result.bounds, { minX: 0, minZ: -50, maxX: 200, maxZ: 80 });
  eq(result.size, [200, 130]);
  eq(result.added, { south: 50, east: 100 });
  ok(changes.resized && changes.terrain && hasChanges(changes) && w.terrain !== old);
  eq(w.objects[0].pos, pos, 'объекты не сдвинулись');
  [[10, 10], [50, 40], [99, 79]].forEach(([x, z], i) => near(w.terrain.heightAt(x, z), was[i], 0.01));
  near(w.terrain.heightAt(180, 40), w.terrain.heightAt(100, 40), 0.05, 'высота края продолжается');
  eq(run(w, 'draw_path', { points: [[90, 20], [190, -40]], kind: 'road', surface: 'gravel' }).result.created, 'road_01');
});

test('ai-ops: extend_map — ровная земля на заданной высоте и проверки', () => {
  const w = world();
  run(w, 'extend_map', { west: 120, height: 12 });
  near(w.terrain.heightAt(-110, 40), 12, 0.05);
  near(w.terrain.heightAt(1, 40), 5, 0.05, 'старая земля прежняя');
  const T = w.terrain;
  fails(w, 'extend_map', {}, /at least one side/);
  fails(w, 'extend_map', { north: 0 }, /whole number of meters/);
  fails(w, 'extend_map', { north: 10.5 }, /whole number of meters/);
  fails(w, 'extend_map', { north: 64, east: 20000 }, /"east" must be/);
  fails(w, 'extend_map', { north: 64, height: 41 }, /"height" must be within 0…40/);
  fails(w, 'extend_map', { north: 'много' }, /north/);
  ok(w.terrain === T, 'после ошибки карта прежняя');
});
