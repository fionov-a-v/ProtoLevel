import { test, eq, ok, near, deepEq } from './harness.js';
import { carvePath, uncarveUnder } from '../../js/carve.js';
import { sampleWorld } from './fixtures.js';
import { buildBlockoutGlb, parseGlb, ribbonPrimitive, zonePrimitive, terrainPrimitive, GltfWriter } from '../../js/gltf.js';
import { worldFromTemplate } from '../../js/templates.js';
import { scatterCount } from '../../js/scatter.js';
import * as io from '../../js/io.js';

const COMP = { 5126: 4, 5125: 4, 5123: 2 };
const SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

/** Структурная проверка GLB по спецификации glTF 2.0 (то, что ловит glTF Validator в первую очередь). */
function checkGlb(bytes) {
  ok(bytes.byteLength % 4 === 0, 'длина GLB кратна 4');
  const { json, bin } = parseGlb(bytes);
  eq(json.asset.version, '2.0');
  const dv = new DataView(bytes.buffer, bytes.byteOffset);
  ok(dv.getUint32(12, true) % 4 === 0, 'JSON-чанк выровнен');
  if (json.buffers) {
    eq(json.buffers.length, 1);
    ok(bin && bin.byteLength >= json.buffers[0].byteLength, 'BIN-чанк вмещает буфер');
    ok(bin.byteLength % 4 === 0, 'BIN-чанк выровнен');
  }
  for (const v of json.bufferViews ?? []) {
    ok(v.byteOffset % 4 === 0, 'bufferView выровнен по 4');
    ok(v.byteOffset + v.byteLength <= json.buffers[0].byteLength, 'bufferView внутри буфера');
  }
  const read = (ai) => {
    const a = json.accessors[ai], v = json.bufferViews[a.bufferView];
    const n = a.count * SIZE[a.type];
    ok(n * COMP[a.componentType] <= v.byteLength, 'accessor внутри bufferView');
    const off = bin.byteOffset + v.byteOffset;
    const T = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array }[a.componentType];
    return { a, data: new T(bin.buffer.slice(off, off + n * COMP[a.componentType])) };
  };
  for (const m of json.meshes ?? []) {
    for (const p of m.primitives) {
      const { a, data } = read(p.attributes.POSITION);
      ok(a.min && a.max, 'у POSITION есть min/max');
      for (let i = 0; i < data.length; i++) {
        const c = i % 3;
        ok(data[i] >= a.min[c] - 1e-4 && data[i] <= a.max[c] + 1e-4, 'POSITION в пределах min/max');
        ok(Number.isFinite(data[i]), 'координаты конечны');
      }
      if (p.attributes.NORMAL != null) eq(json.accessors[p.attributes.NORMAL].count, a.count, 'NORMAL на каждую вершину');
      if (p.attributes.COLOR_0 != null) eq(json.accessors[p.attributes.COLOR_0].count, a.count, 'COLOR_0 на каждую вершину');
      if (p.indices != null) {
        const idx = read(p.indices).data;
        eq(idx.length % 3, 0, 'индексы — треугольники');
        for (const i of idx) ok(i < a.count, 'индекс в пределах вершин');
      }
      if (p.material != null) ok(json.materials[p.material], 'материал существует');
    }
  }
  const parents = new Map();
  json.nodes.forEach((n, i) => {
    for (const c of n.children ?? []) { ok(!parents.has(c), `узел ${c} с двумя родителями`); parents.set(c, i); }
    if (n.mesh != null) ok(json.meshes[n.mesh], 'меш узла существует');
    if (n.rotation) near(Math.hypot(...n.rotation), 1, 1e-6, 'кватернион единичный');
  });
  for (const r of json.scenes[0].nodes) ok(!parents.has(r), 'корни сцены без родителей');
  return { json, bin, read };
}

const byName = (json, name) => json.nodes.find((n) => n.name === name);
const childrenOf = (json, node) => (node.children ?? []).map((i) => json.nodes[i]);

/** Нормали всех треугольников примитива смотрят вверх (y > 0). */
function facesUp(prim) {
  const P = prim.positions, I = prim.indices;
  for (let t = 0; t < I.length; t += 3) {
    const [a, b, c] = [I[t] * 3, I[t + 1] * 3, I[t + 2] * 3];
    const u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]];
    const v = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    const ny = u[2] * v[0] - u[0] * v[2];
    if (!(ny > 0)) return false;
  }
  return true;
}

test('gltf: кисть опустила один край дороги, обе кромки полосы лежат на грунте', () => {
  const w = io.emptyWorld({ size: 96, baseHeight: 5 });
  const p = io.normalizePath({ id: 'road', kind: 'road', points: [[10, 30], [70, 30]], width: 8, heights: [6, 6] });
  w.paths.push(p);
  carvePath(w.terrain, p, w);
  w.terrain.applyBrush('lower', 40, 34, 3, 1, 1 / 12);
  w.terrain.endStroke();
  uncarveUnder(w, [[40, 34, 3]]);
  const { json, read } = checkGlb(buildBlockoutGlb(w, { terrain: false }).glb);
  const road = byName(json, 'road');
  const { data } = read(json.meshes[road.mesh].primitives[0].attributes.POSITION);
  near(data[30 * 6 + 1], 5.05, 0.001);
  near(data[30 * 6 + 4], 6.05, 0.001);
  eq(road.extras.heights, undefined);
});

test('gltf: GLB по спецификации, иерархия и extras с данными мира', () => {
  const w = sampleWorld();
  const { glb, stats } = buildBlockoutGlb(w);
  const { json } = checkGlb(glb);
  const root = json.nodes[json.scenes[0].nodes[0]];
  eq(root.name, 'ProtoLevel · Тестовый мир');
  eq(root.extras.format, 'protolevel/blockout');
  deepEq(childrenOf(json, root).map((n) => n.name), ['Terrain', 'Objects', 'Scatter', 'Walls', 'Zones', 'Paths', 'Notes']);
  deepEq(stats, { objects: 2, scatter: 3, walls: 1, zones: 1, paths: 1, notes: 1, terrainStep: 1 });

  const house = byName(json, 'house_small_01 · Дом кузнеца');
  ok(house, 'узел дома с id и названием');
  deepEq(house.translation, [20, 8, -12], 'z мира → −z glTF');
  near(house.rotation[1], -Math.SQRT1_2, 1e-6, 'rotY 90° → −90° вокруг Y');
  deepEq(house.extras.tags, ['shop']);
  eq(house.extras.group, 'village');
  eq(house.extras.preset, 'house_small');
  eq(json.meshes[house.mesh].primitives.length, 3, 'части формы дома — отдельные примитивы');
  eq(childrenOf(json, byName(json, 'Objects')).map((n) => n.name).sort().join(), 'Buildings,Gameplay');

  const road = byName(json, 'road_01');
  eq(road.extras.surface, 'gravel');
  ok(road.mesh != null, 'у дороги есть полоса');
  eq(byName(json, 'zone_01').extras.refs[0], 'spawn_player_01');
  eq(byName(json, 'note_01').extras.attachedTo, 'house_small_01');
  eq(byName(json, 'tree').children.length, 2, 'экземпляры разброса');
  eq(json.nodes[byName(json, 'tree').children[0]].mesh, json.nodes[byName(json, 'tree').children[1]].mesh, 'меш пресета общий');
  deepEq(root.extras.groups, [{ id: 'village', name: 'Деревня' }]);
});

test('gltf: рельеф — край карты на месте, цвет слоя, прореживание больших карт', () => {
  const w = sampleWorld();
  const tp = terrainPrimitive(w.terrain);
  deepEq(tp.verts, [w.terrain.resX, w.terrain.resZ], 'маленькая карта — без прореживания');
  ok(facesUp(tp), 'грани рельефа смотрят вверх');
  near(tp.positions[1], w.terrain.heightAt(w.terrain.x0, w.terrain.z0), 1e-6, 'высота угла');
  ok(tp.colors[2] > tp.colors[0], 'вода в углу синяя');

  const big = io.emptyWorld({ sizeX: 1024, sizeZ: 640 });
  const bp = terrainPrimitive(big.terrain);
  ok(bp.verts[0] <= 513 && bp.verts[1] <= 513, `прорежено: ${bp.verts}`);
  eq(bp.step, 2);
  let maxX = -Infinity, minZ = Infinity;
  for (let i = 0; i < bp.positions.length; i += 3) { maxX = Math.max(maxX, bp.positions[i]); minZ = Math.min(minZ, bp.positions[i + 2]); }
  eq(maxX, 1024, 'восточный край');
  eq(minZ, -640, 'северный край');
});

test('gltf: полосы дорог и рек и зоны смотрят вверх', () => {
  const w = sampleWorld();
  const T = w.terrain;
  for (const [pts, closed] of [[[[2, 2], [32, 40], [60, 10]], false], [[[60, 10], [32, 40], [2, 2]], false], [[[10, 10], [50, 10], [50, 40], [10, 40]], true]]) {
    const r = ribbonPrimitive(pts, closed, 4, 0.05, T, false, 0);
    ok(facesUp(r), `полоса ${JSON.stringify(pts)}`);
    for (let i = 0; i < r.positions.length; i += 3) {
      ok(r.positions[i + 1] >= T.heightAt(r.positions[i], -r.positions[i + 2]) + 0.04, 'полоса над рельефом');
    }
  }
  const sq = [[40, 30], [60, 30], [60, 45], [40, 45]];
  ok(facesUp(zonePrimitive(sq, T, 0.3, 0)), 'зона против часовой');
  ok(facesUp(zonePrimitive([...sq].reverse(), T, 0.3, 0)), 'зона по часовой');
  const concave = [[0, 0], [20, 0], [20, 20], [10, 8], [0, 20]];
  const zp = zonePrimitive(concave, T, 0.3, 0);
  eq(zp.indices.length, 9, 'вогнутый пятиугольник — 3 треугольника');
  ok(facesUp(zp), 'вогнутая зона');
});

test('gltf: шаблон «Деревня у реки» — весь разброс и все сущности, опции отключают части', () => {
  const w = worldFromTemplate('village');
  const { glb, stats } = buildBlockoutGlb(w);
  checkGlb(glb);
  eq(stats.objects, w.objects.length);
  eq(stats.scatter, scatterCount(w.scatter));
  eq(stats.paths, w.paths.filter((p) => p.points.length >= 2).length);
  const only = parseGlb(buildBlockoutGlb(w, { terrain: false, scatter: false, walls: false, zones: false, paths: false, notes: false }).glb).json;
  deepEq(only.nodes[only.scenes[0].nodes[0]].children.map((i) => only.nodes[i].name), ['Objects']);
});

test('gltf: пустой писатель — корректный GLB без буфера', () => {
  const W = new GltfWriter();
  W.node({ name: 'root' });
  const { json, bin } = parseGlb(W.toGlb());
  eq(bin, null);
  eq(json.nodes[0].name, 'root');
  ok(!json.buffers, 'нет пустого буфера');
});
