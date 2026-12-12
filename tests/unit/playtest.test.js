// Прогулка по уровню: физика капсулы, столкновения, щуп уступов, время маршрута.
import { test, eq, near, ok } from './harness.js';
import { Terrain } from '../../js/terrain.js';
import { PlayWorld, Walker, DEFAULT_CHARACTER, objectSolid, routeLength3D, formatTime } from '../../js/playtest.js';

const BASE = 5;
function flat(size = 64) { return new Terrain({ sizeX: size, sizeZ: size, cell: 1, maxHeight: 60, baseHeight: BASE }); }
function slopeNorth(grade, size = 64) {
  const t = flat(size);
  for (let iz = 0; iz < t.resZ; iz++) for (let ix = 0; ix < t.resX; ix++) t.heights[iz * t.resX + ix] = BASE + iz * grade;
  return t;
}
const obj = (preset, x, z, size, rotY = 0) => ({ id: `${preset}_t`, preset, pos: [x, BASE, z], size, rotY });
const wall = (type, height, thickness, z = 20) => ({ id: `${type}_t`, type, height, thickness, closed: false, points: [[0, z], [64, z]] });
const run = (w, sec, input) => { for (let t = 0; t < sec; t += 1 / 60) w.step(1 / 60, input); };
const north = { fwd: 1 };

test('playtest: по ровному идём со скоростью шага, бег быстрее, курс — по часовой от севера', () => {
  const w = new Walker(new PlayWorld({ terrain: flat() }), {}, { x: 32, z: 10 });
  run(w, 1, north);
  near(w.z, 10 + DEFAULT_CHARACTER.walk, 0.1, 'на север за секунду');
  near(w.y, BASE, 1e-6);
  near(w.dist, DEFAULT_CHARACTER.walk, 0.1);
  w.reset(32, 10, Math.PI / 2);
  run(w, 1, { fwd: 1, run: true });
  near(w.x, 32 + DEFAULT_CHARACTER.run, 0.1, 'курс 90° — на восток, бегом');
  near(w.z, 10, 1e-6);
});

test('playtest: стена держит, в полстены можно перепрыгнуть, в стену — нет', () => {
  const r = DEFAULT_CHARACTER.radius;
  const solid = new Walker(new PlayWorld({ terrain: flat(), walls: [wall('wall', 3.5, 0.5)] }), {}, { x: 32, z: 15 });
  run(solid, 2, north);
  ok(solid.z <= 20 - 0.25 - r + 0.01, `стена: игрок на ${solid.z}`);
  near(solid.x, 32, 1e-6, 'в лоб — без сноса вбок');

  const half = new Walker(new PlayWorld({ terrain: flat(), walls: [wall('half_wall', 1.1, 0.4)] }), {}, { x: 32, z: 18.5 });
  half.step(1 / 60, { fwd: 1, jump: true });
  run(half, 1.5, north);
  ok(half.z > 21, `прыжок 1.2 м через полстены 1.1 м: игрок на ${half.z}`);

  const high = new Walker(new PlayWorld({ terrain: flat(), walls: [wall('wall', 3.5, 0.5)] }), {}, { x: 32, z: 18.5 });
  high.step(1 / 60, { fwd: 1, jump: true });
  run(high, 1.5, north);
  ok(high.z < 20, 'стену 3.5 м не перепрыгнуть');
});

test('playtest: вдоль стены скользим, ступенька до 0.4 м — шагаем, ящик 1 м — упор', () => {
  // стена под углом 45°: идём на север — съезжаем вдоль неё на восток
  const diag = { id: 'w', type: 'wall', height: 3.5, thickness: 0.5, points: [[20, 20], [44, 44]] };
  const w = new Walker(new PlayWorld({ terrain: flat(), walls: [diag] }), {}, { x: 30, z: 26 });
  run(w, 1, north);
  ok(w.x > 30.5 && w.z > 29.5, `скольжение: ${w.x.toFixed(2)}, ${w.z.toFixed(2)}`);

  const step = new Walker(new PlayWorld({ terrain: flat(), objects: [obj('platform', 32, 20, [4, 0.3, 4])] }), {}, { x: 32, z: 14 });
  run(step, 1.5, north);
  near(step.y, BASE + 0.3, 1e-6, 'на платформе 0.3 м');

  const crate = new Walker(new PlayWorld({ terrain: flat(), objects: [obj('crate', 32, 20, [1, 1, 1])] }), {}, { x: 32, z: 15 });
  run(crate, 2, north);
  ok(crate.z <= 19.5 - DEFAULT_CHARACTER.radius + 0.01, 'ящик 1 м без прыжка не пройти');
  near(crate.y, BASE, 1e-6);
});

test('playtest: по рампе поднимаемся, кусты и спавны проходимы, ствол дерева держит', () => {
  const w = new Walker(new PlayWorld({ terrain: flat(), objects: [obj('ramp', 32, 30, [4, 2, 6])] }), {}, { x: 32, z: 24 });
  run(w, 1.4, north);
  const lz = w.z - 30;
  near(w.y, BASE + 2 * (lz + 3) / 6, 0.12, `высота на рампе (z=${w.z.toFixed(2)})`);

  eq(objectSolid(obj('bush', 0, 0, [2, 1.4, 2])), null, 'куст проходим');
  eq(objectSolid(obj('spawn_player', 0, 0, [1.2, 2, 1.2])), null, 'спавн проходим');
  eq(objectSolid(obj('house_small', 0, 0, [8, 5, 6])).kind, 'box');
  const tree = new Walker(new PlayWorld({ terrain: flat(), scatter: { tree: [[32, 20, 0, 1]], bush: [[32, 12, 0, 1]] } }), {}, { x: 32, z: 10 });
  run(tree, 3, north);
  ok(tree.z > 12.5, 'сквозь куст из разброса прошли');
  ok(tree.z < 20 - 0.28 - DEFAULT_CHARACTER.radius + 0.02, `в ствол уперлись: ${tree.z.toFixed(2)}`);
});

test('playtest: на склон круче максимума не подняться, на пологий — да; с уступа падаем', () => {
  const steep = new Walker(new PlayWorld({ terrain: slopeNorth(1.5) }), {}, { x: 32, z: 20 });
  run(steep, 2, north);
  ok(steep.z < 20.3, `склон 56°: продвинулись до ${steep.z.toFixed(2)}`);
  const gentle = new Walker(new PlayWorld({ terrain: slopeNorth(0.3) }), {}, { x: 32, z: 20 });
  run(gentle, 1, north);
  ok(gentle.z > 24, 'склон 17° проходим');
  near(gentle.y, gentle.pw.ground(gentle.x, gentle.z), 1e-6, 'на склоне стоим на земле');

  const top = new Walker(new PlayWorld({ terrain: flat(), objects: [obj('block', 32, 20, [4, 3, 4])] }), {}, { x: 32, z: 20, y: BASE + 3 });
  near(top.y, BASE + 3, 1e-6, 'старт на крыше блока');
  run(top, 0.55, north); // край блока — через 2 м
  ok(!top.onGround && top.y < BASE + 3, 'сошли с края — падаем');
  run(top, 1.5, {});
  near(top.y, BASE, 1e-6, 'приземлились');
});

test('playtest: щуп уступа — высота и «допрыгнешь или нет»', () => {
  const pw = new PlayWorld({ terrain: flat(), objects: [obj('crate', 32, 12, [1, 1, 1])], walls: [wall('wall', 3.5, 0.5, 40)] });
  const w = new Walker(pw, {}, { x: 32, z: 10 });
  const l = w.probeLedge();
  ok(l, 'ящик впереди');
  near(l.height, 1, 1e-6);
  ok(l.reachable, 'ящик 1 м при прыжке 1.2 м');
  near(l.dist, 11.5 - 10 - DEFAULT_CHARACTER.radius, 0.11);
  w.reset(32, 38);
  const wl = w.probeLedge();
  ok(wl && !wl.reachable, 'стена 3.5 м — не допрыгнуть');
  near(wl.height, 3.5, 1e-6);
  w.reset(20, 20);
  eq(w.probeLedge(), null, 'впереди ровно');
  const g = new Walker(new PlayWorld({ terrain: slopeNorth(0.3) }), {}, { x: 32, z: 20 });
  eq(g.probeLedge(), null, 'пологий склон — не уступ');
  const s = new Walker(new PlayWorld({ terrain: slopeNorth(2) }), {}, { x: 32, z: 2 });
  ok(s.probeLedge()?.reachable === false, 'крутой склон — уступ выше прыжка');
});

test('playtest: длина маршрута по земле и формат времени', () => {
  const t = flat();
  for (let iz = 0; iz < t.resZ; iz++) for (let ix = 0; ix < t.resX; ix++) t.heights[iz * t.resX + ix] = BASE + ix * 0.5;
  near(routeLength3D(t, [[0, 10], [10, 10]]), Math.hypot(10, 5), 1e-6);
  near(routeLength3D(t, [[5, 0], [5, 30]]), 30, 1e-6);
  eq(formatTime(75), '1:15');
  eq(formatTime(5.4), '0:05');
});
