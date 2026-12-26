import * as THREE from 'three';
import { test, ok, eq, near } from './harness.js';
import { Terrain } from '../../js/terrain.js';
import { COARSE_STEPS, coarseErrors, coarseIndex, pickStep, pxPerMeter } from '../../js/lod.js';
import { ScatterView, scatterShapes } from '../../js/scatter-view.js';
import { SCATTER_PRESETS } from '../../js/scatter.js';
import { emptyWorld } from '../../js/io.js';

const STEPS = [4, 2, 1, 0.5];
const S = 128; // сторона куска, м
const VIEW_H = 700;

/** Задать высоты функцией h(x, z). */
function shape(t, h) {
  const g = t.readRegion(t.bounds);
  for (let iz = 0; iz < g.h; iz++) for (let ix = 0; ix < g.w; ix++) g.heights[iz * g.w + ix] = h(g.x0 + ix * g.cell, g.z0 + iz * g.cell);
  t.writeRegion(g);
}

/** Холмы 300×260 м (карта кончается посреди куска) и пятно мелкой сетки: в кусках листья разных уровней. */
function hills() {
  const t = new Terrain({ sizeX: 300, sizeZ: 260, x0: -20, z0: 10, maxHeight: 80, baseHeight: 20 });
  shape(t, (x, z) => (x < 60 ? 20 : 20 + 6 * Math.sin(x / 9) * Math.cos(z / 11)));
  t.applyBrush('detail', 130, 130, 24, 1, 0.1, { detail: 0.5 });
  t.endStroke();
  return t;
}
const boxOf = (ch) => ({ minX: ch.kx * S, minZ: ch.kz * S, maxX: ch.kx * S + S, maxZ: ch.kz * S + S });
const camAt = (x, y, z, look = [100, 20, -100]) => {
  const c = new THREE.PerspectiveCamera(55, 1.5, 0.3, 6000);
  c.position.set(x, y, z);
  c.lookAt(...look);
  c.updateMatrixWorld();
  return c;
};

/** Треугольники индекса: площадь сверху (со знаком) и отрезки на границе куска. */
function survey(ch, index) {
  const P = ch.pos, b = boxOf(ch), at = (v) => [P[v * 3], -P[v * 3 + 2]];
  let area = 0, flipped = 0;
  const border = new Set();
  const edge = (p, q) => {
    if (p[0] === q[0] && p[1] === q[1]) return; // стянуто на край карты
    const on = (i, v) => p[i] === v && q[i] === v;
    if (on(0, b.minX) || on(0, b.maxX) || on(1, b.minZ) || on(1, b.maxZ)) border.add([p.join(), q.join()].sort().join(' '));
  };
  for (let i = 0; i < index.length; i += 3) {
    const [p, q, r] = [at(index[i]), at(index[i + 1]), at(index[i + 2])];
    const a = ((q[0] - p[0]) * (r[1] - p[1]) - (r[0] - p[0]) * (q[1] - p[1])) / 2;
    area += a;
    if (a < -1e-9) flipped++;
    if (a > 1e-9) { edge(p, q); edge(q, r); edge(r, p); }
  }
  return { area, flipped, border };
}

test('lod: огрублённый кусок покрывает ту же площадь, а его граница — та же, что у полного', () => {
  const t = hills();
  const levels = new Set();
  let checked = 0;
  for (const ch of t._chunks) {
    if (!ch.leaves.length) continue;
    ch.leaves.forEach((lf) => levels.add(lf.L));
    const full = survey(ch, ch.geom.index.array.subarray(0, ch.geom.drawRange.count));
    for (const D of COARSE_STEPS) {
      const idx = coarseIndex(ch.leaves, STEPS, D, boxOf(ch)).array, c = survey(ch, idx);
      eq(c.flipped, 0, `шаг ${D}: перевёрнутые треугольники`);
      near(c.area, full.area, 1e-3, `шаг ${D}: площадь куска`);
      eq([...c.border].sort().join('|'), [...full.border].sort().join('|'), `шаг ${D}: отрезки границы`);
      ok(idx.length <= ch.geom.drawRange.count, `шаг ${D}: треугольников не больше, чем в полном`);
      checked++;
    }
  }
  ok(checked >= 16 && levels.size >= 3, `проверены разные куски и уровни: ${checked}, ${levels.size}`);
  t.dispose();
});

test('lod: ошибка огрубления — наибольшее отклонение высоты', () => {
  const t = new Terrain({ sizeX: 128, sizeZ: 128, maxHeight: 80, baseHeight: 20 });
  shape(t, (x) => 20 + (x % 8 === 4 ? 1 : 0)); // гребни через 8 м: на шаге 8 м пропадают целиком
  const ch = t._chunks[0], errs = coarseErrors(ch.leaves, STEPS, ch.pos);
  near(errs[COARSE_STEPS.indexOf(8)], 1, 1e-5);
  ok(errs.every((e, i) => !i || e >= errs[i - 1] - 1e-6), `крупнее шаг — не меньше ошибка: ${errs}`);
  t.dispose();
});

test('lod: шаг зависит от масштаба, ошибки и окраски, на границе не прыгает', () => {
  const flat = { errs: [0, 0, 0, 0], painted: false, fine: 1 };
  eq(pickStep(10, flat), 0, 'вблизи — целиком');
  eq(pickStep(1, flat), 2);
  eq(pickStep(0.1, flat), 8);
  eq(pickStep(0.7, flat), 4);
  eq(pickStep(0.7, { ...flat, painted: true }), 2, 'с окраской — мельче');
  eq(pickStep(0.7, { ...flat, errs: [0, 0.2, 3, 9] }), 2, 'заметная ошибка высоты не допускается');
  eq(pickStep(0.78, flat, 0), 2);
  eq(pickStep(0.78, flat, 4), 4, 'уже выбранный шаг держится с запасом');
  eq(pickStep(0.1, { ...flat, fine: 8 }), 0, 'крупнее и так некуда');
});

test('lod: пикселей на метр', () => {
  const box = new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
  const c = camAt(0, 0, 101, [0, 0, 0]);
  near(pxPerMeter(c, VIEW_H)(box), VIEW_H / (2 * Math.tan(55 * Math.PI / 360)) / 100, 1e-6);
  const o = new THREE.OrthographicCamera(-150, 150, 100, -100, 1, 1000);
  near(pxPerMeter(o, VIEW_H)(box), 3.5, 1e-9);
});

test('lod: рельеф вдали крупнее, вблизи целиком, после правки ошибка пересчитана', () => {
  const t = hills(), drawn = () => t._chunks.reduce((n, ch) => n + ch.geom.drawRange.count / 3, 0);
  const all = drawn(), far = camAt(100, 2500, 1500), close = camAt(100, 60, -60), big = { budgetMs: Infinity };
  t.updateLod(far, VIEW_H, { budgetMs: -1 });
  eq(drawn(), all, 'без времени на расчёт куски остаются полными');
  t.updateLod(far, VIEW_H, big);
  ok(drawn() < all / 8, `вдали: ${drawn()} из ${all}`);
  const ch = t._chunks.find((c) => c.step && c.leaves.some((lf) => lf.ox <= 100 && lf.ox + 64 > 100 && lf.oz <= 100 && lf.oz + 64 > 100));
  ok(ch.detail, 'ошибка посчитана');
  t.applyBrush('raise', 100, 100, 12, 5, 0.1, {});
  ok(!ch.detail, 'правка сбросила ошибку');
  t.endStroke();
  t.updateLod(far, VIEW_H, big);
  t.updateLod(close, VIEW_H, big);
  const under = t._chunks[t._chunkIdx(1, 1)];
  eq(under.step, 0, 'под камерой — целиком');
  eq(under.geom.drawRange.count, under.leaves.length * 16 * 16 * 6);
  t.dispose();
});

function forest(n = 400) {
  const w = emptyWorld({ size: 1024 }), ids = SCATTER_PRESETS.map((p) => p.id);
  for (let i = 0; i < n; i++) (w.scatter[ids[i % ids.length]] ??= []).push([(i * 37.3) % 1020 + 2, (i * 91.7) % 1020 + 2, i % 360, 1]);
  const scene = new THREE.Scene(), v = new ScatterView(scene);
  v.rebuild(w);
  const nodes = () => [...v.cells.values()].flatMap((m) => [...m.values()]);
  return { w, v, id: ids[0], nodes, count: () => nodes().reduce((k, c) => k + c.meshes[0].count, 0) };
}

test('scatter-view: экземпляры разложены по участкам и стоят на рельефе', () => {
  const { w, v, nodes, count } = forest();
  eq(count(), 400);
  ok(nodes().length > SCATTER_PRESETS.length, 'участков несколько');
  const m = new THREE.Matrix4(), p = new THREE.Vector3();
  for (const c of nodes()) {
    c.items.forEach(([x, z], i) => {
      p.setFromMatrixPosition(m.fromArray(c.attr.array, i * 16));
      near(p.x, x, 1e-3); near(p.z, -z, 1e-3); near(p.y, w.terrain.heightAt(x, z), 1e-3);
      ok(c.sphere.containsPoint(p) && c.box.containsPoint(p), 'экземпляр внутри границ участка');
    });
    for (const mesh of c.meshes) ok(mesh.frustumCulled && mesh.boundingSphere === c.sphere, 'участок отсекается по своей сфере');
  }
  v.clear();
  eq(v.group.children.length, 0);
});

test('scatter-view: мазок перестраивает только свой участок, правка рельефа — все', () => {
  const { w, v, id, nodes, count } = forest();
  const cells = v.cells.get(id), before = new Map([...cells].map(([k, c]) => [k, c.items]));
  w.scatter[id].push([5, 5, 0, 1]);
  v.rebuild(w, [id]);
  eq([...cells].filter(([k, c]) => c.items !== before.get(k)).map(([k]) => k).join(), '0,0');
  eq(count(), 401);
  w.terrain.mapHeights(() => 33);
  v.rebuild(w);
  ok(nodes().every((c) => Math.abs(c.attr.array[13] - 33) < 1e-3), 'все экземпляры на новой высоте');
  w.scatter[id] = w.scatter[id].filter(([x]) => x > 512); // ластик заменяет список
  v.rebuild(w, new Set([id]));
  ok([...cells.keys()].every((k) => Number(k.split(',')[0]) >= 2), 'опустевшие участки убраны');
  delete w.scatter[id];
  v.rebuild(w, [id]);
  ok(!v.cells.has(id));
  v.clear();
});

test('scatter-view: вдали форма проще, вблизи — полная', () => {
  const { v, nodes } = forest();
  const tris = () => nodes().reduce((n, c) => n + c.meshes.filter((m) => m.visible)
    .reduce((k, m) => k + (m.geometry.index?.count ?? m.geometry.attributes.position.count) / 3 * m.count, 0), 0);
  const full = tris();
  v.update(camAt(512, 3000, 1500, [512, 0, -512]), VIEW_H);
  ok(nodes().every((c) => c.level === 2) && tris() < full / 8, `вдали: ${tris()} из ${full}`);
  v.update(camAt(20, 20, -20, [60, 0, -60]), VIEW_H);
  ok(v.cells.values().next().value.get('0,0').level === 0 && nodes().some((c) => c.level > 0), 'полная форма — только рядом');
  for (const p of SCATTER_PRESETS) {
    const [a, b, c] = scatterShapes(p.id).map((parts) => {
      const box = new THREE.Box3();
      for (const [geo] of parts) { geo.computeBoundingBox(); box.union(geo.boundingBox); }
      return box.getSize(new THREE.Vector3());
    });
    for (const s of [b, c]) for (const k of ['x', 'y', 'z']) ok(s[k] > a[k] * 0.6 && s[k] < a[k] * 1.35, `${p.id}: размер простой формы по ${k}: ${s[k]} и ${a[k]}`);
  }
  v.clear();
});
