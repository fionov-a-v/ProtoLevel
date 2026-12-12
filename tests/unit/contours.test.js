// Горизонтали: лассо-площадки, переходы, вложенность, промежуточные, изолинии рельефа.
import { test, eq, near, ok } from './harness.js';
import { Terrain } from '../../js/terrain.js';
import { pointInPolygon } from '../../js/geom.js';
import { deserializeProject, emptyWorld, serializeProject } from '../../js/io.js';
import {
  adjacentPair, applyContours, buildForest, falloff, intermediateContours, isolineSegments, normalizeContour,
  profilePosition, simplifyClosed,
} from '../../js/contours.js';

const BASE = 5;
const flat = (size = 64) => new Terrain({ sizeX: size, sizeZ: size, cell: 1, maxHeight: 60, baseHeight: BASE });
const square = (x0, z0, x1, z1) => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const C = (id, level, pts, o = {}) => normalizeContour({ id, level, points: pts, ...o });
const h = (T, x, z) => T.heights[Math.round(z - T.z0) * T.resX + Math.round(x - T.x0)];
const b = (T, x, z) => T.base[Math.round(z - T.z0) * T.resX + Math.round(x - T.x0)];

test('contours: профили перехода и нормализация', () => {
  eq(falloff('linear', 0.25), 0.25);
  eq(falloff('smooth', 0.5), 0.5);
  eq(falloff('convex', 0.5), 0.25);
  eq(falloff('concave', 0.5), 0.75);
  eq(falloff('cliff', 0.01), 1);
  eq(falloff('smooth', 0), 0);
  eq(falloff('smooth', 2), 1);
  const c = normalizeContour({ id: 'c', level: '12.5', transition: 'nope', points: [[0, 0], [1, 'x'], [2, 0], [2, 2]] });
  eq(c.level, 12.5);
  eq(c.transition, 'smooth');
  eq(c.side, 'out');
  eq(c.width, 6);
  eq(c.points.length, 3, 'точка с нечислом отброшена');
  near(profilePosition('even', 0.3), 0.3);
  near(profilePosition('middle', 0.5), 0.5, 1e-6);
  ok(profilePosition('outer', 0.5) < 0.5 && profilePosition('inner', 0.5) > 0.5, 'гуще у внешней — ближе к ней');
});

test('contours: лассо-площадка — уровень внутри, плавный переход снаружи, дальше рельеф не тронут', () => {
  const T = flat();
  const c = C('c1', 10, square(20, 20, 40, 40), { transition: 'smooth', width: 6 });
  const box = applyContours(T, [], [c]);
  ok(box, 'рельеф изменён');
  eq(h(T, 30, 30), 10);
  eq(h(T, 20, 30), 10, 'на контуре — уровень');
  near(h(T, 30, 43), 7.5, 1e-5, 'середина полосы перехода (плавный)');
  eq(h(T, 30, 47), BASE, 'за полосой — как было');
  eq(b(T, 30, 30), BASE, 'исходная высота запомнена');
  ok(Number.isNaN(b(T, 30, 50)), 'вне влияния — без базы');
  eq(applyContours(T, [c], [structuredClone(c)]), null, 'ничего не изменилось — не пересчитываем');
});

test('contours: сдвиг и удаление горизонтали возвращают исходный рельеф; правка кистью рядом не теряется', () => {
  const T = flat();
  const c = C('c1', 10, square(20, 20, 40, 40), { transition: 'linear', width: 4 });
  applyContours(T, [], [c]);
  T.heights[5 * T.resX + 5] = 9; // «мазок кистью» вдали от горизонтали
  const moved = { ...c, points: c.points.map(([x, z]) => [x + 10, z]) };
  applyContours(T, [c], [moved]);
  eq(h(T, 22, 30), BASE, 'старое место — снова исходная высота');
  ok(Number.isNaN(b(T, 22, 30)));
  eq(h(T, 45, 30), 10, 'новое место поднято');
  near(h(T, 30, 42), 7.5, 1e-5, 'линейный переход: середина полосы');
  applyContours(T, [moved], []);
  let maxDiff = 0;
  for (let iz = 10; iz < 60; iz++) for (let ix = 10; ix < 60; ix++) maxDiff = Math.max(maxDiff, Math.abs(T.heights[iz * T.resX + ix] - BASE));
  eq(maxDiff, 0, 'после удаления рельеф как до горизонтали');
  eq(h(T, 5, 5), 9, 'мазок кистью на месте');
});

test('contours: склон внутри, обрыв, яма', () => {
  const T = flat();
  applyContours(T, [], [C('in', 10, square(20, 20, 40, 40), { side: 'in', width: 5, transition: 'linear' })]);
  near(h(T, 20, 30), BASE, 1e-5, 'контур — подошва');
  near(h(T, 22, 30), 7, 1e-5, '2 м внутрь из 5 — 2/5 подъёма');
  eq(h(T, 30, 30), 10);
  eq(h(T, 17, 30), BASE, 'снаружи не тронуто');

  const T2 = flat();
  applyContours(T2, [], [C('cl', 12, square(20, 20, 40, 40), { transition: 'cliff' })]);
  eq(h(T2, 40, 30), 12);
  eq(h(T2, 41, 30), BASE, 'обрыв — сразу за контуром');

  const T3 = flat();
  applyContours(T3, [], [C('pit', 1, square(20, 20, 40, 40), { transition: 'linear', width: 4 })]);
  eq(h(T3, 30, 30), 1);
  near(h(T3, 42, 30), 3, 1e-5, 'яма: переход тоже работает');
});

test('contours: вложенные — склон «к соседней» между горизонталями, соседство', () => {
  const T = flat();
  const outer = C('o', 10, square(10, 10, 50, 50), { transition: 'cliff' });
  const inner = C('i', 20, square(25, 25, 35, 35), { transition: 'neighbor' });
  applyContours(T, [], [outer, inner]);
  eq(h(T, 30, 30), 20);
  near(h(T, 17.5 + 0.5, 30), 15 + 10 * (0.5 / 15), 0.05, 'посередине между контурами — середина высот');
  eq(h(T, 10, 30), 10);
  const f = buildForest([outer, inner]);
  eq(f.trees.length, 1);
  eq(f.byId.get('i').parent.c.id, 'o');
  const mid = C('m', 15, square(18, 18, 42, 42));
  ok(adjacentPair([outer, mid, inner], 'o', 'm'), 'внешняя и средняя — соседи');
  eq(adjacentPair([outer, mid, inner], 'o', 'i'), null, 'между ними есть другая');
  eq(adjacentPair([outer, C('x', 3, square(55, 55, 60, 60))], 'o', 'x'), null, 'не вложены');
});

test('contours: промежуточные — уровни равным шагом, контуры между двумя, профиль сдвигает их', () => {
  const outer = C('o', 10, square(0, 0, 60, 60));
  const inner = C('i', 30, square(20, 20, 40, 40));
  const mids = intermediateContours(outer, inner, 3, 'even');
  eq(mids.length, 3);
  near(mids[0].level, 15); near(mids[1].level, 20); near(mids[2].level, 25);
  for (const m of mids) {
    ok(m.points.length >= 4 && m.points.length <= 300, `точек: ${m.points.length}`);
    ok(m.points.every((p) => pointInPolygon(p, outer.points)), 'внутри внешней');
    ok(m.points.every((p) => !pointInPolygon(p, inner.points)), 'снаружи внутренней');
  }
  const xs = mids[1].points.map((p) => p[0]);
  near(Math.min(...xs), 10, 0.6, 'средняя — посередине (запад)');
  near(Math.max(...xs), 50, 0.6, 'средняя — посередине (восток)');
  const f = buildForest([outer, ...mids.map((m, i) => C(`m${i}`, m.level, m.points)), inner]);
  eq(f.byId.get('m1').parent.c.id, 'm0', 'вложены по порядку');
  eq(f.byId.get('i').parent.c.id, 'm2');
  const dense = intermediateContours(outer, inner, 3, 'outer');
  ok(Math.min(...dense[1].points.map((p) => p[0])) < 9, 'гуще у внешней — средняя ближе к ней');
});

test('contours: изолинии рельефа и упрощение лассо', () => {
  const T = flat();
  for (let iz = 0; iz < T.resZ; iz++) for (let ix = 0; ix < T.resX; ix++) T.heights[iz * T.resX + ix] = BASE + iz * 0.5;
  const { minor, major } = isolineSegments(T, 5);
  eq(major.length / 6, 64, 'основная линия 25 м — через все 64 ячейки');
  eq(minor.length / 6, 5 * 64, 'остальные 10, 15, 20, 30, 35 м');
  near(minor[2], 10);
  const circle = [];
  for (let i = 0; i < 200; i++) circle.push([30 + 10 * Math.cos(i / 200 * 2 * Math.PI), 30 + 10 * Math.sin(i / 200 * 2 * Math.PI)]);
  const s = simplifyClosed(circle, 0.2);
  ok(s.length > 8 && s.length < 40, `упрощено до ${s.length}`);
});

test('contours: проект сохраняет горизонтали и исходные высоты под ними', () => {
  const w = emptyWorld({ size: 64 });
  w.contours = [C('contour_01', 10, square(20, 20, 40, 40), { width: 4, transition: 'linear' })];
  applyContours(w.terrain, [], w.contours);
  const json = JSON.parse(JSON.stringify(serializeProject(w)));
  ok(json.terrain.base?.box, 'в проекте — только прямоугольник с исходными высотами');
  const back = deserializeProject(json);
  eq(back.contours.length, 1);
  eq(back.contours[0].transition, 'linear');
  near(h(back.terrain, 30, 30), 10, 0.01);
  near(b(back.terrain, 30, 30), BASE, 0.01);
  ok(Number.isNaN(b(back.terrain, 5, 5)));
  applyContours(back.terrain, back.contours, []);
  near(h(back.terrain, 30, 30), BASE, 0.01, 'после загрузки горизонталь удаляется без следов');
  const plain = serializeProject(emptyWorld({ size: 32 }));
  ok(!('contours' in plain) && !plain.terrain.base, 'без горизонталей — без лишних полей');
});
