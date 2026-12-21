// Реки: ширина в каждой точке, притоки, врезка с устьем, полоса воды, ИИ-операции и сохранение.
import { test, eq as same, deepEq, near, ok, throws } from './harness.js';
import { Terrain } from '../../js/terrain.js';
import { carvePath, recarveEdited, recarveRiver, riverLevelAt } from '../../js/carve.js';
import {
  bandDist, canJoin, clipAtMouth, keepWidths, mouthAt, nearestOnPath, remapWidths, carvedBeds, riverDepth, sampleBand, scaleWidths,
  setWidthAt, syncJoins, tidyWidths, waterLift, widthOn, widthsOf,
} from '../../js/rivers.js';
import { buildWorldJson, deserializeProject, emptyWorld, layersFromWorldJson, normalizePath, serializeProject } from '../../js/io.js';
import { ribbonPrimitive } from '../../js/gltf.js';
import { runOp } from '../../js/ai/ops.js';
import { worldFromTemplate } from '../../js/templates.js';
import { grid, shapeTerrain } from './fixtures.js';

const eq = (a, b, m) => (b !== null && typeof b === 'object' ? deepEq(a, b, m) : same(a, b, m));
const river = (o) => normalizePath({ kind: 'river', ...o });
/** Долина: главная река по x = 100 с севера на юг, рельеф понижается к югу и к оси. */
function valley() {
  const t = new Terrain({ sizeX: 200, sizeZ: 200, cell: 1, maxHeight: 60, baseHeight: 10 });
  shapeTerrain(t, (x, z) => 10 + z * 0.03 + Math.abs(x - 100) * 0.06);
  return t;
}
const mainRiver = () => river({ id: 'river_01', points: [[100, 190], [100, 100], [100, 10]], widths: [8, 20, 8] });
const brook = () => river({ id: 'river_02', points: [[180, 150], [140, 120], [103, 100]], width: 3, joins: 'river_01' });

test('реки: ширина между точками меняется плавно, выборка — как у импортёров', () => {
  const ws = [4, 12];
  eq(widthOn(ws, 0, 0), 4);
  eq(widthOn(ws, 0, 0.5), 8);
  eq(widthOn(ws, 0, 1), 12);
  ok(widthOn(ws, 0, 0.1) < 4 + 8 * 0.1, 'у точки ширина держится (smoothstep)');
  const b = sampleBand([[0, 0], [10.5, 0], [10.5, 3]], [4, 12, 6], false, 1);
  eq(b.pts.length, 11 + 3 + 1, 'отрезок делится на ceil(длина) частей, плюс последняя точка');
  eq(b.w[0], 4);
  eq(b.w[11], 12, 'в точке — её ширина');
  eq(b.w[b.w.length - 1], 6);
  near(b.s[b.s.length - 1], 13.5, 1e-9);
});

test('реки: normalizePath — widths и joins только у реки, width — наибольшая', () => {
  const r = river({ id: 'r', points: [[0, 0], [10, 0], [20, 0]], widths: [3, 0.1, 9], joins: 'main' });
  eq(r.widths, [3, 0.5, 9], 'не уже 0,5 м');
  eq(r.width, 9);
  eq(r.joins, 'main');
  eq(river({ points: [[0, 0], [10, 0]], widths: [5, 5] }).widths, undefined, 'одинаковые — одна width');
  eq(river({ points: [[0, 0], [10, 0]], widths: [5, 5] }).width, 5);
  eq(river({ points: [[0, 0], [10, 0]], widths: [5] }).widths, undefined, 'не по числу точек — не берём');
  eq(river({ points: [[0, 0], [10, 0], [5, 5]], closed: true, joins: 'x' }).joins, undefined, 'у замкнутой нет устья');
  const road = normalizePath({ kind: 'road', points: [[0, 0], [10, 0]], widths: [3, 6], joins: 'x' });
  eq(road.widths, undefined);
  eq(road.joins, undefined);
  eq(tidyWidths([1, 2], 2, 6), { width: 2, widths: [1, 2] });
});

test('реки: ширина в точке, вся река в пропорции, ширины следуют за точками', () => {
  const r = river({ id: 'r', points: [[0, 0], [10, 0], [20, 0]], width: 6 });
  setWidthAt(r, 1, 12);
  eq(r.widths, [6, 12, 6]);
  eq(r.width, 12);
  scaleWidths(r, 6);
  eq(r.widths, [3, 6, 3], 'наибольшая 6, остальные в той же пропорции');
  setWidthAt(r, 1, 3);
  eq(r.widths, undefined, 'снова одна ширина');
  eq(r.width, 3);
  // вставка точки посередине — ширина реки в этом месте; удаление — остальные сохраняют свою
  const q = river({ id: 'q', points: [[0, 0], [10, 0], [20, 0]], widths: [4, 12, 4] });
  const old = q.points.map((p) => [...p]);
  q.points.splice(1, 0, [5, 0]);
  keepWidths(q, old);
  eq(q.widths, [4, 8, 12, 4]);
  const old2 = q.points.map((p) => [...p]);
  q.points.splice(1, 1);
  keepWidths(q, old2);
  eq(q.widths, [4, 12, 4]);
  eq(remapWidths([[0, 0], [10, 0]], [2, 6], false, [[0, 0], [10, 0], [15, 0]]), [2, 6, 6], 'продление — ширина конца');
});

test('реки: притоки — устье на оси главной реки, следует за ней, петли и обрывы снимаются', () => {
  const m = mainRiver(), b = brook();
  const w = { paths: [m, b] };
  eq(syncJoins(w), ['river_02']);
  eq(b.points[2], [100, 100], 'конец — на оси главной реки');
  m.points = m.points.map(([x, z]) => [x - 10, z]); // главную реку сдвинули на запад
  b.carved = true;
  eq(syncJoins(w), ['river_02']);
  eq(b.points[2], [90, 100], 'устье следует за рекой');
  eq(b.carved, undefined, 'врезка притока под старым концом снята');
  eq(syncJoins(w), [], 'на месте — ничего не меняется');
  // петля: главная не может впадать в свой приток
  ok(!canJoin(w, m, b), 'петля');
  m.joins = 'river_02';
  syncJoins(w);
  eq(m.joins, undefined, 'связь, замыкающая петлю, снимается');
  eq(b.joins, 'river_01');
  // главную реку удалили — приток сам по себе
  w.paths = [b];
  syncJoins(w);
  eq(b.joins, undefined);
  // конец в полосе реки находит её; за полосой — нет
  const m2 = mainRiver();
  const b2 = river({ id: 'river_03', points: [[150, 60], [108, 60]], width: 2 });
  const w2 = { paths: [m2, b2] };
  eq(mouthAt(w2, b2, 104, 60)?.target.id, 'river_01');
  eq(mouthAt(w2, b2, 104, 60)?.x, 100);
  eq(mouthAt(w2, b2, 120, 60), null);
  near(bandDist(m2, 108, 100), -2, 1e-9, 'у плёса шириной 20 м — внутри полосы');
});

test('реки: русло шире там, где река шире; повторная врезка ничего не меняет', () => {
  const t = valley();
  const m = mainRiver();
  const r = carvePath(t, m);
  ok(r.changed > 1000);
  eq(m.carved, true, 'carvePath сам отмечает врезку');
  const L = riverLevelAt(t, m, 100, 100);
  near(t.heightAt(100, 100), L - riverDepth(20), 0.05, 'у плёса русло глубже');
  ok(t.heightAt(108, 100) < L - 1, 'в 8 м от оси плёса — ещё вода');
  ok(t.heightAt(108, 180) > L, 'в 8 м от оси узкого места — уже берег');
  const before = grid(t).heights.slice();
  eq(carvePath(t, m).changed, 0, 'русло уже вырыто');
  ok(grid(t).heights.every((h, i) => h === before[i]));
});

test('реки: приток выходит к воде главной реки и не засыпает её русло — в любом порядке врезки', () => {
  for (const order of ['main', 'brook']) {
    const t = valley();
    const m = mainRiver(), b = brook();
    const w = { paths: [m, b] };
    syncJoins(w);
    for (const p of order === 'main' ? [m, b] : [b, m]) carvePath(t, p, w);
    eq(b.carved, true, `${order}: приток врезан`);
    const L = riverLevelAt(t, m, 100, 100);
    near(t.heightAt(100, 100), L - riverDepth(20), 0.05, `${order}: дно главной реки у устья не засыпано`);
    // у берега главной реки (край плёса x = 110) дно притока — уровень воды минус глубина ручья
    const s = sampleBand(b.points, widthsOf(b), false, 0.5);
    let atBank = null;
    s.pts.forEach(([x, z]) => { const e = bandDist(m, x, z); if (e > 1 && e < 2 && !atBank) atBank = [x, z]; });
    ok(atBank, 'точка оси притока у берега');
    near(t.heightAt(...atBank), L - riverDepth(3), 0.25, `${order}: приток у устья на уровне воды главной реки`);
    // уровень воды притока не растёт по течению
    const lv = s.pts.map(([x, z]) => t.heightAt(x, z) + riverDepth(3)).filter((_, i) => bandDist(m, ...s.pts[i]) > 2);
    for (let i = 1; i < lv.length; i++) ok(lv[i] <= lv[i - 1] + 0.06, `${order}: вода притока не идёт в гору у ${i}`);
    // повторная врезка главной реки заново врезает приток и почти ничего не меняет
    const before = grid(t).heights.slice();
    carvePath(t, m, w);
    const after = grid(t).heights;
    ok(after.every((h, i) => Math.abs(h - before[i]) < 0.05), `${order}: повторная врезка не ломает устье`);
    const again = grid(t).heights.slice();
    eq(carvePath(t, m, w).changed, 0, `${order}: третья врезка — без изменений`);
    ok(grid(t).heights.every((h, i) => h === again[i]));
  }
});

test('реки: повторная врезка диагональной реки не поднимает воду, уровень не зависит от ширины', () => {
  const levels = [];
  for (const width of [3, 8]) {
    const t = new Terrain({ sizeX: 200, sizeZ: 200, cell: 1, maxHeight: 60, baseHeight: 10 });
    shapeTerrain(t, (x, z) => 10 + (x + z) * 0.02);
    const r = river({ id: 'r', points: [[190, 183.3], [101.7, 97.1], [12.2, 8.4]], width });
    carvePath(t, r);
    const L = riverLevelAt(t, r, 150.3, 143.1);
    for (let k = 0; k < 3; k++) eq(carvePath(t, r).changed, 0, `ширина ${width}, проход ${k}`);
    near(riverLevelAt(t, r, 150.3, 143.1), L, 1e-4, 'уровень на месте');
    levels.push(L);
  }
  near(levels[0], levels[1], 0.01, 'вода на одной высоте при разной ширине');
});

test('реки: ширину врезанной реки сменили — русло под новую ширину на прежнем уровне воды', () => {
  const t = new Terrain({ sizeX: 200, sizeZ: 200, cell: 1, maxHeight: 60, baseHeight: 10 });
  shapeTerrain(t, (x, z) => 20 + (x + z) * 0.02);
  const r = river({ id: 'r', points: [[180, 170.3], [100.4, 99.1], [40.7, 30.2], [10.1, 5.6]], width: 8 });
  carvePath(t, r);
  const at = [[100.4, 99.1], [40.7, 30.2], [140.2, 134.7]];
  const before = at.map(([x, z]) => riverLevelAt(t, r, x, z));
  const old = widthsOf(r);
  setWidthAt(r, 1, 16); // плёс
  setWidthAt(r, 2, 3);  // протока
  delete r.carved;
  recarveRiver(t, r, { points: r.points.map((q) => [...q]), widths: old, closed: false });
  eq(r.carved, true);
  const after = at.map(([x, z]) => riverLevelAt(t, r, x, z));
  for (let i = 0; i < at.length; i++) near(after[i], before[i], 0.02, `уровень воды у точки ${i} не сдвинулся`);
  near(t.heightAt(100.4, 99.1), before[0] - riverDepth(16), 0.1, 'у плёса русло глубже, но не вдвое');
  near(t.heightAt(40.7, 30.2), before[1] - riverDepth(3), 0.1, 'у протоки русло мельче');
  // за новым берегом протоки старое русло засыпано до бровки
  const [nx, nz] = [Math.SQRT1_2, -Math.SQRT1_2];
  near(t.heightAt(40.7 + nx * 3, 30.2 + nz * 3), before[1], 0.1, 'старое русло засыпано');
  // дальше — повторная врезка ничего не меняет
  eq(carvePath(t, r).changed, 0);
});

test('реки: вершину врезанной реки сдвинули — русло под новой линией без двойной глубины, старое засыпано', () => {
  const ground = (x, z) => 20 + z * 0.03 + Math.sin(x / 17) * 1.5;
  for (const shift of [2, 15]) {
    const t = new Terrain({ sizeX: 200, sizeZ: 200, cell: 1, maxHeight: 60, baseHeight: 10 });
    shapeTerrain(t, ground);
    const r = river({ id: 'r', points: [[100.3, 190.2], [99.7, 140.1], [101.2, 100.4], [100.1, 60.3], [99.6, 10.2]], width: 8 });
    const w = { paths: [r] };
    carvePath(t, r);
    const L = riverLevelAt(t, r, 101.2, 100.4);
    const far = [[100.1, 180], [99.8, 20]].map(([x, z]) => t.heightAt(x, z));
    const beds = carvedBeds(w);
    delete r.carved; // отметку сняли, а линия та же (сменили перепады высот) — не перекапывать
    eq(recarveEdited(t, w, beds), { rivers: [], roads: [] });
    r.points[2] = [101.2 + shift, 100.4]; // так делает любая правка линии
    eq(recarveEdited(t, w, beds), { rivers: ['r'], roads: [] }, `сдвиг ${shift}: перекопана`);
    eq(r.carved, true);
    const L1 = riverLevelAt(t, r, 101.2 + shift, 100.4);
    if (shift === 2) near(L1, L, 0.02, 'новое русло по старому — вода на прежнем уровне');
    else ok(L1 > L && L1 < ground(101.2 + shift, 100.4), 'в стороне — уровень по земле');
    near(t.heightAt(101.2 + shift, 100.4), L1 - riverDepth(8), 0.05, `сдвиг ${shift}: дно на глубину русла, не вдвое`);
    if (shift === 15) near(t.heightAt(101.2, 100.4), L, 0.05, 'старое русло засыпано до прежней воды');
    eq([[100.1, 180], [99.8, 20]].map(([x, z]) => t.heightAt(x, z)), far, 'дальние участки не тронуты');
    eq(carvePath(t, r).changed, 0, 'повторная врезка — без изменений');
  }
});

test('реки: ИИ сдвигает врезанную реку с притоком — обе перекопаны, устье на новой оси', () => {
  const w = emptyWorld({ name: 'R', sizeX: 200, sizeZ: 200, baseHeight: 10, maxHeight: 40 });
  shapeTerrain(w.terrain, (x, z) => 20 + z * 0.03 + Math.abs(x - 100) * 0.04);
  runOp(w, 'draw_path', { kind: 'river', id: 'river_01', points: [[100, 190], [100, 100], [100, 10]], width: 10 });
  runOp(w, 'draw_path', { kind: 'river', id: 'river_02', points: [[180, 150], [140, 120], [100, 104]], width: 3, joins: 'river_01' });
  runOp(w, 'carve_path', { id: 'river_02' });
  runOp(w, 'carve_path', { id: 'river_01' });
  const L = riverLevelAt(w.terrain, w.paths[0], 100, 60);
  const { result, changes } = runOp(w, 'move_entities', { ids: ['river_01'], dx: -20 });
  eq(result.recarvedRivers, ['river_01', 'river_02'], 'главная раньше притока');
  eq(changes.terrain, true);
  ok(w.paths.every((p) => p.carved), 'обе врезаны');
  eq(w.paths[1].points[2], [80, 104], 'устье на новой оси');
  near(w.terrain.heightAt(100, 60), L, 0.1, 'старое русло засыпано до прежней воды');
  ok(w.terrain.heightAt(80, 60) < riverLevelAt(w.terrain, w.paths[0], 80, 60) - riverDepth(10) + 0.05, 'новое русло вырыто');
  eq(runOp(w, 'carve_path', { id: 'river_01' }).result.carvedCells, 0, 'всё на месте');
});

test('реки: в низине дно не упирается в дно карты — вода выше, берега до неё', () => {
  const t = new Terrain({ sizeX: 200, sizeZ: 200, cell: 1, maxHeight: 40, baseHeight: 5 });
  shapeTerrain(t, (x, z) => 0.8 + z * 0.01 + Math.abs(x - 100) * 0.02); // вода по земле была бы 1–3 м
  const r = river({ id: 'r', points: [[100.4, 195.2], [99.6, 100.3], [100.2, 5.1]], widths: [4, 12, 8] });
  carvePath(t, r);
  const b = sampleBand(r.points, widthsOf(r), false, 1);
  b.pts.forEach(([x, z], i) => {
    const bed = t.heightAt(x, z), off = b.w[i] / 2 + 0.5;
    ok(bed > 0.09, `дно выше дна карты у z = ${z.toFixed(0)}`);
    ok(bed + waterLift(b.w[i]) < Math.min(t.heightAt(x - off, z), t.heightAt(x + off, z)), `вода в берегах у z = ${z.toFixed(0)}`);
  });
  near(riverLevelAt(t, r, 99.6, 100.3), riverDepth(12) + 0.1, 0.03, 'у плёса воды ровно на глубину русла');
  const lv = b.pts.map(([x, z]) => riverLevelAt(t, r, x, z));
  for (let i = 1; i < lv.length; i++) ok(lv[i] <= lv[i - 1] + 0.01, `вода не идёт в гору у ${i}`);
  eq(carvePath(t, r).changed, 0, 'повторная врезка — без изменений');
});

test('реки: узкий ручей врезается на сетке 0,5 м', () => {
  const t = valley();
  const c = river({ id: 'c', points: [[20, 180], [40, 120], [60, 60]], width: 1.5 });
  carvePath(t, c);
  ok(t.leafStats().leaves[3] > 0, 'есть листья шага 0,5 м');
  ok(t.heightAt(30, 150) < t.heightAt(32, 150.7) - 0.5, 'русло ручья видно');
});

test('реки: полоса воды — по ширине реки, у притока обрезана у берега главной', () => {
  const m = mainRiver(), b = brook();
  const w = { paths: [m, b] };
  syncJoins(w);
  const band = clipAtMouth(sampleBand(b.points, widthsOf(b), false, 1), m);
  const end = band.pts[band.pts.length - 1];
  near(bandDist(m, ...end), -0.3, 1e-3, 'полоса заходит за берег на 0,3 м');
  ok(band.pts.length < sampleBand(b.points, widthsOf(b), false, 1).pts.length);
  // полоса в glTF: ширина по точкам и обрезка устья
  const t = valley();
  const r = ribbonPrimitive(m.points, false, widthsOf(m), 0.15, t, false, 0);
  const halfAt = (i) => Math.hypot(r.positions[i * 6] - r.positions[i * 6 + 3], r.positions[i * 6 + 2] - r.positions[i * 6 + 5]) / 2;
  near(halfAt(0), 4, 1e-6, 'у истока 8 м');
  near(halfAt(90), 10, 1e-6, 'у плёса 20 м');
  const rb = ribbonPrimitive(b.points, false, widthsOf(b), 0.15, t, false, 0, m);
  eq(rb.positions.length / 6, band.pts.length);
  // гладь врезанной реки — на 0,2 м ниже бровки при любой ширине
  near(waterLift(20), riverDepth(20) - 0.2, 1e-9);
  near(waterLift(2), 0.8, 1e-9);
  // глубина — четверть ширины, от 1 до 3 м
  eq([2, 8, 12, 14, 40].map(riverDepth), [1, 2, 3, 3, 3]);
});

test('реки: ИИ-операции — widths, joins, перенос устья и проверки', () => {
  const w = emptyWorld({ name: 'R', sizeX: 200, sizeZ: 200, baseHeight: 10, maxHeight: 40 });
  runOp(w, 'draw_path', { kind: 'river', id: 'river_01', points: [[100, 190], [100, 100], [100, 10]], widths: [8, 20, 8] });
  const { result } = runOp(w, 'draw_path', { kind: 'river', points: [[180, 150], [140, 120], [110, 103]], width: 3, joins: 'river_01' });
  eq(result.joins, 'river_01');
  eq(result.mouth, [100, 103], 'устье — на оси главной реки');
  throws(() => runOp(w, 'draw_path', { kind: 'road', points: [[0, 0], [10, 10]], widths: [3, 4] }), /only for kind "river"/);
  throws(() => runOp(w, 'draw_path', { kind: 'river', points: [[0, 0], [10, 10]], widths: [3] }), /2 numbers/);
  throws(() => runOp(w, 'draw_path', { kind: 'river', points: [[0, 0], [10, 10]], joins: 'nope' }), /no river "nope"/);
  throws(() => runOp(w, 'update_entities', { updates: [{ id: 'river_01', joins: result.created }] }), /cannot flow into/);
  // главную реку сдвинули — устье следует; ширину всей реки — в пропорции
  const { changes } = runOp(w, 'move_entities', { ids: ['river_01'], dx: -10 });
  ok(changes.updated.includes(result.created), 'приток в списке изменённых');
  eq(w.paths[1].points[2], [90, 103]);
  runOp(w, 'update_entities', { updates: [{ id: 'river_01', width: 10 }] });
  eq(w.paths[0].widths, [4, 10, 4]);
  eq(w.paths[0].carved, undefined, 'не врезанная — ширина без перекопки');
  runOp(w, 'update_entities', { updates: [{ id: 'river_01', points: [[90, 190], [90, 140], [90, 100], [90, 10]] }] });
  eq(w.paths[0].widths.length, 4, 'ширины перенесены на новые точки');
  // врезка главной реки заново врезает врезанный приток
  runOp(w, 'carve_path', { id: result.created });
  const c = runOp(w, 'carve_path', { id: 'river_01' }).result;
  eq(c.recarvedTributaries, [result.created]);
  // у врезанной реки сменили ширину — русло перекопано на прежнем уровне, река врезана
  const lv = riverLevelAt(w.terrain, w.paths[0], 90, 60);
  const u = runOp(w, 'update_entities', { updates: [{ id: 'river_01', widths: [4, 14, 10, 4] }] });
  eq(u.result.recarvedRivers, ['river_01']);
  eq(u.changes.terrain, true);
  eq(w.paths[0].carved, true);
  near(riverLevelAt(w.terrain, w.paths[0], 90, 60), lv, 0.02);
  // удалили главную — приток ни во что не впадает
  runOp(w, 'delete_entities', { ids: ['river_01'] });
  eq(w.paths[0].joins, undefined);
});

test('реки: widths и joins переживают сохранение проекта и world.json', () => {
  const w = worldFromTemplate('village');
  const rv = w.paths.find((p) => p.id === 'river_01'), br = w.paths.find((p) => p.id === 'river_02');
  ok(rv.widths && br.joins === 'river_01', 'в шаблоне есть плёс и приток');
  const back = deserializeProject(JSON.parse(JSON.stringify(serializeProject(w))));
  eq(back.paths.find((p) => p.id === 'river_01').widths, rv.widths);
  eq(back.paths.find((p) => p.id === 'river_02').joins, 'river_01');
  const layers = layersFromWorldJson(JSON.parse(JSON.stringify(buildWorldJson(w))));
  eq(layers.paths.find((p) => p.id === 'river_02').points, br.points);
  eq(layers.paths.find((p) => p.id === 'river_02').widths, br.widths);
  // устье ручья — на оси реки, ручей врезан
  near(nearestOnPath(rv, ...br.points[br.points.length - 1]).d, 0, 1e-9);
  eq(br.carved, true);
});

test('реки: повторная врезка реки шаблона не мельчит сетку вдоль неё и не сдвигает воду', () => {
  const w = worldFromTemplate('village');
  const T = w.terrain, rv = w.paths.find((p) => p.id === 'river_01');
  const leaves = T.leafStats().leaves.join();
  const L = riverLevelAt(T, rv, 80, 60, w);
  ok(T.heightAt(82, 180) > 0.09, 'дно плёса не упирается в 0 м');
  const before = grid(T).heights.slice();
  carvePath(T, rv, w);
  eq(T.leafStats().leaves.join(), leaves, 'мелкая сетка ручья у устья не расползлась вдоль реки');
  ok(grid(T).heights.every((h, i) => Math.abs(h - before[i]) < 0.01), 'рельеф почти не изменился');
  near(riverLevelAt(T, rv, 80, 60, w), L, 1e-3);
  eq(carvePath(T, rv, w).changed, 0);
  // плёс у изгиба расширили втрое — вода везде на прежнем уровне, и в самом плёсе тоже
  const at = [[70, 220], [82, 180], [72, 140], [88, 100], [80, 60], [96, 24]];
  const lv = at.map(([x, z]) => riverLevelAt(T, rv, x, z, w));
  const old = widthsOf(rv);
  setWidthAt(rv, 4, 21.5);
  recarveRiver(T, rv, { points: rv.points.map((q) => [...q]), widths: old, closed: false }, w);
  at.forEach(([x, z], i) => near(riverLevelAt(T, rv, x, z, w), lv[i], 0.01, `уровень у (${x}, ${z})`));
  // новую вершину оттянули на 10 м вбок, на старый откос: ниже по течению вода не опускается
  const beds = carvedBeds(w);
  rv.points.splice(4, 0, [70, 120]);
  rv.widths.splice(4, 0, 9);
  delete rv.carved;
  eq(recarveEdited(T, w, beds).rivers, ['river_01']);
  near(riverLevelAt(T, rv, 70, 120, w), lv[3], 0.01, 'у новой вершины');
  at.slice(3).forEach(([x, z], i) => near(riverLevelAt(T, rv, x, z, w), lv[3 + i], 0.01, `уровень у (${x}, ${z}) после сдвига`));
  near(T.heightAt(80, 120), lv[3], 0.02, 'старое русло засыпано до воды');
  eq(carvePath(T, rv, w).changed, 0);
});

test('реки: яма, вырытая кистью в русле, при перекопке не опускает воду ниже по течению', () => {
  const t = new Terrain({ sizeX: 200, sizeZ: 200, cell: 1, maxHeight: 60, baseHeight: 10 });
  shapeTerrain(t, (x, z) => 20 + z * 0.03 + Math.abs(x - 100) * 0.04);
  const r = river({ id: 'r', points: [[100.3, 190.2], [99.7, 100.1], [100.2, 10.4]], width: 8 });
  carvePath(t, r);
  const at = [[100, 150], [100, 100], [100, 80], [100, 40]], lv = at.map(([x, z]) => riverLevelAt(t, r, x, z));
  const bed = t.heightAt(100, 120), L = riverLevelAt(t, r, 100, 120);
  for (let i = 0; i < 4; i++) t.applyBrush('lower', 100, 120, 4, 1, 0.05);
  t.endStroke();
  ok(t.heightAt(100, 120) < bed - 1.5, 'яма в русле');
  carvePath(t, r); // повторная врезка: русло то же
  at.forEach(([x, z], i) => near(riverLevelAt(t, r, x, z), lv[i], 0.01, `уровень у (${x}, ${z}) — выше и ниже ямы прежний`));
  near(riverLevelAt(t, r, 100, 120), L, 0.15, 'у ямы — почти прежний');
  near(t.heightAt(100, 120), bed, 0.25, 'яма засыпана до дна русла');
});
