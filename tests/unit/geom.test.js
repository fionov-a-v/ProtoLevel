import { test, eq, near, deepEq, ok } from './harness.js';
import * as g from '../../js/geom.js';

test('geom: длина ломаной, открытой и замкнутой', () => {
  const sq = [[0, 0], [10, 0], [10, 10], [0, 10]];
  eq(g.polylineLength(sq), 30);
  eq(g.polylineLength(sq, true), 40);
  eq(g.polylineLength([[0, 0]]), 0);
});

test('geom: segmentsOf замыкает только 3+ точек', () => {
  eq(g.segmentsOf([[0, 0], [1, 0]], true).length, 1);
  eq(g.segmentsOf([[0, 0], [1, 0], [1, 1]], true).length, 3);
});

test('geom: sampleAlong — шаг и концы', () => {
  const s = g.sampleAlong([[0, 0], [10, 0]], false, 2);
  eq(s.length, 6);
  deepEq(s[0], [0, 0]);
  deepEq(s[s.length - 1], [10, 0]);
  const loop = g.sampleAlong([[0, 0], [4, 0], [4, 4]], true, 1);
  deepEq(loop[loop.length - 1], [0, 0], 'петля возвращается в начало');
});

test('geom: расстояние до отрезка и ломаной', () => {
  eq(g.distToSegment([5, 3], [0, 0], [10, 0]), 3);
  eq(g.distToSegment([-4, 3], [0, 0], [10, 0]), 5, 'за концом — до ближайшей точки');
  eq(g.distToSegment([3, 4], [0, 0], [0, 0]), 5, 'вырожденный отрезок');
  eq(g.distToPolyline([3, 4], [[0, 0]], false), 5, 'одна точка');
  eq(g.distToPolyline([12, 5], [[0, 0], [10, 0], [10, 10]], false), 2);
});

test('geom: точка в полигоне, площадь, центроид', () => {
  const sq = [[0, 0], [10, 0], [10, 10], [0, 10]];
  ok(g.pointInPolygon([5, 5], sq));
  ok(!g.pointInPolygon([15, 5], sq));
  eq(g.polygonArea(sq), 100);
  eq(g.polygonArea([...sq].reverse()), 100, 'площадь не зависит от обхода');
  deepEq(g.centroid(sq), [5, 5]);
  deepEq(g.centroid([]), [0, 0]);
});

test('geom: labelPoint у вогнутого полигона уходит из выреза', () => {
  // буква «П»: центроид вершин (5, 4.5) попадает в вырез
  const u = [[0, 0], [3, 0], [3, 8], [7, 8], [7, 0], [10, 0], [10, 10], [0, 10]];
  ok(!g.pointInPolygon(g.centroid(u), u), 'центроид вне полигона');
  deepEq(g.labelPoint(u), [3, 4], 'ближайшая к центроиду середина ребра');
  const sq = [[0, 0], [10, 0], [10, 10], [0, 10]];
  deepEq(g.labelPoint(sq), [5, 5], 'выпуклый — центроид');
});

test('geom: направления и секторы', () => {
  eq(g.dirName(0), 'север');
  eq(g.dirName(90), 'восток');
  eq(g.dirName(-90), 'запад');
  eq(g.dirName(405), 'северо-восток');
  eq(g.vecDirName(0, -1), 'юг');
  const b = { minX: 0, minZ: 0, maxX: 90, maxZ: 90 };
  eq(g.sectorName(45, 45, b), 'центр');
  eq(g.sectorName(1, 89, b), 'северо-запад');
  eq(g.sectorName(200, -50, b), 'юго-восток', 'за краем — крайний сектор');
});

test('geom: округление', () => {
  near(g.r2(1.23456), 1.23);
  near(g.r1(1.25), 1.3);
});
