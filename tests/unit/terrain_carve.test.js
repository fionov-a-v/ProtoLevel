import { test, eq, deepEq, near, ok } from './harness.js';
import { DETAIL_TOL, MAX_EXTEND, Terrain, brushStep, parseExtendAmount } from '../../js/terrain.js';
import { ditchBeds, syncDitches, previewHeights, carvePath, maxGrade, gradeLimit, MAX_GRADE, recarveEdited, riverDepth, uncarveUnder } from '../../js/carve.js';
import { buildWorldJson, deserializeProject, emptyWorld, normalizePath, serializeProject } from '../../js/io.js';
import { roadProfile } from '../../js/geom.js';
import { carvedBeds, keepWidths } from '../../js/rivers.js';
import { baseAt, grid, setPoint, shapeTerrain } from './fixtures.js';

function slope(grade, { sizeX = 80, sizeZ = 20, base = 5 } = {}) {
  const t = new Terrain({ sizeX, sizeZ, cell: 1, maxHeight: 60, baseHeight: base });
  shapeTerrain(t, (x, z, ix) => base + ix * grade);
  return t;
}
const flat = (o = {}) => new Terrain({ sizeX: 256, sizeZ: 256, cell: 1, maxHeight: 60, baseHeight: 5, ...o });

/** Рельеф и деление сетки одинаковы: точки сетки 1 м (высота, слой, base) и число листьев каждого уровня. */
function sameTerrain(a, b) {
  if (a.x0 !== b.x0 || a.z0 !== b.z0 || a.sizeX !== b.sizeX || a.sizeZ !== b.sizeZ) return false;
  const ga = grid(a), gb = grid(b);
  return ga.heights.every((h, i) => h === gb.heights[i]) && ga.splat.every((v, i) => v === gb.splat[i])
    && !ga.base === !gb.base && (!ga.base || ga.base.every((v, i) => Object.is(v, gb.base[i])))
    && JSON.stringify(a.leafStats()) === JSON.stringify(b.leafStats());
}

/**
 * Дерево квадратов цело: соседи по краю отличаются не больше чем на уровень (2:1), край карты — на сетке
 * пересекающих его квадратов, точки края листа совпадают с поверхностью соседа (щелей нет).
 */
function checkTree(t, label) {
  const SIZE = [64, 32, 16, 8], STEP = [4, 2, 1, 0.5];
  t._eachLeaf((lf) => {
    const S = SIZE[lf.L], st = STEP[lf.L];
    for (let k = 0; k <= 16; k++) {
      for (const [x, z, nx, nz] of [[lf.ox, lf.oz + k * st, -1e-3, 0], [lf.ox + S, lf.oz + k * st, 1e-3, 0], [lf.ox + k * st, lf.oz, 0, -1e-3], [lf.ox + k * st, lf.oz + S, 0, 1e-3]]) {
        const nb = t._leafAt(x + nx, z + nz);
        if (!nb) continue;
        // в углу пробная точка попадает к соседу по диагонали — правило 2:1 только для соседей по краю
        if (k > 0 && k < 16) ok(Math.abs(nb.L - lf.L) <= 1, `${label}: соседи ${lf.L} и ${nb.L} уровня у (${x}, ${z})`);
        if (!t.contains(x, z)) continue;
        // высота точки края в соседе — билинейно по его сетке
        const ns = STEP[nb.L], fx = (x - nb.ox) / ns, fz = (z - nb.oz) / ns;
        const ix = Math.min(Math.floor(fx), 15), iz = Math.min(Math.floor(fz), 15), tx = fx - ix, tz = fz - iz, i = iz * 17 + ix;
        const H = nb.h, v = (H[i] * (1 - tx) + H[i + 1] * tx) * (1 - tz) + (H[i + 17] * (1 - tx) + H[i + 18] * tx) * tz;
        const own = lf.h[(Math.round((z - lf.oz) / st)) * 17 + Math.round((x - lf.ox) / st)];
        near(own, v, 1e-4, `${label}: стык у (${x}, ${z})`);
      }
    }
    if (lf.L < 3) ok(!t._misaligned(lf.L, lf.ox, lf.oz), `${label}: край карты не на сетке квадрата (${lf.ox}, ${lf.oz})`);
  });
}

/**
 * Сетка для отрисовки совпадает с рельефом: блок вершин на каждый лист в карте, вершина — точка сетки листа
 * (за краем карты — на краю), высота — heightAt; у общих вершин соседних листьев одинаковы нормаль и цвет.
 */
function checkMesh(t, label) {
  const seen = new Map();
  let blocks = 0;
  for (const ch of t._chunks) {
    const a = ch.geom.attributes, P = a.position.array, N = a.normal.array, C = a.color.array;
    eq(P.length / 3, ch.leaves.length * 289, `${label}: вершин в куске`);
    if (ch.leaves.length) eq(ch.geom.drawRange.count, ch.leaves.length * 16 * 16 * 6, `${label}: треугольники куска`);
    const s = ch.geom.boundingSphere;
    for (let v = 0; v < P.length / 3; v++) {
      const x = P[v * 3], y = P[v * 3 + 1], z = -P[v * 3 + 2];
      ok(t.contains(x, z), `${label}: вершина за краем карты`);
      near(y, t.heightAt(x, z), 1e-4, `${label}: высота вершины (${x}, ${z})`);
      ok(Math.hypot(x - s.center.x, y - s.center.y, -z - s.center.z) <= s.radius + 1e-3, `${label}: вершина вне сферы куска`);
      const key = `${N[v * 4]},${N[v * 4 + 1]},${N[v * 4 + 2]}|${C[v * 4]},${C[v * 4 + 1]},${C[v * 4 + 2]}`, pk = `${x},${z}`;
      if (seen.has(pk)) eq(key, seen.get(pk), `${label}: общая вершина (${x}, ${z})`);
      else seen.set(pk, key);
    }
    blocks += ch.leaves.length;
  }
  eq(blocks, t.leafStats().leaves.reduce((p, q) => p + q, 0), `${label}: блок на каждый лист`);
}

test('terrain: размеры, границы, heightAt с интерполяцией и краем', () => {
  const t = slope(0.5, { sizeX: 10, sizeZ: 4 });
  eq(t.resX, 11);
  eq(t.resZ, 5);
  eq(t.bounds.maxX, 10);
  near(t.heightAt(2.5, 1), 5 + 1.25);
  near(t.heightAt(-100, 1), 5, 1e-6, 'за западным краем — значение края');
  near(t.heightAt(100, 1), 10, 1e-6, 'за восточным краем — значение края');
});

test('terrain: неверный размер данных — ошибка', () => {
  let err = null;
  try { new Terrain({ sizeX: 4, sizeZ: 4, heights: new Float32Array(3) }); } catch (e) { err = e; }
  ok(err, 'ожидалась ошибка');
});

test('terrain: ровная карта — крупные квадраты; край не по плитке — мельче только у края', () => {
  const t = flat();
  eq(String(t.leafStats().leaves), '16,0,0,0', '256×256 м — 16 квадратов по 64 м (шаг 4 м)');
  const big = new Terrain({ sizeX: 2048, sizeZ: 2048 });
  eq(big.leafStats().points, 1024 * 289, '2048×2048 м — 1024 квадрата вместо 4,2 млн точек');
  const o = new Terrain({ sizeX: 300, sizeZ: 200, x0: -50, z0: 10, baseHeight: 5 });
  const st = o.leafStats().leaves;
  ok(st[0] > 0 && st[1] + st[2] > 0, `у края, который не на сетке 4 м, квадраты мельче: ${st}`);
  checkTree(o, 'край не по плитке');
  checkMesh(o, 'край не по плитке');
  eq(o.heightAt(-50, 10), 5); eq(o.heightAt(250, 210), 5);
  const z = new Terrain({ sizeX: 1, sizeZ: 1 });
  checkTree(z, '1×1 м'); checkMesh(z, '1×1 м');
  near(z.stats().mean, 5);
});

test('terrain: правка дробит квадраты до шага правки, возврат правки укрупняет обратно', () => {
  const t = flat();
  const r0 = t.readRegion({ minX: 100, minZ: 100, maxX: 120, maxZ: 120 });
  eq(r0.cell, 1, 'шаг области по умолчанию — 1 м');
  const r = t.readRegion({ minX: 100, minZ: 100, maxX: 120, maxZ: 120 });
  for (let i = 0; i < r.heights.length; i++) r.heights[i] += 1;
  eq(t.writeRegion(r), 21 * 21);
  eq(t.heightAt(110, 110), 6); eq(t.heightAt(100, 100), 6); eq(t.heightAt(99, 110), 5);
  eq(t.stepAt(100, 110), 1, 'у края площадки — шаг 1 м');
  eq(t.stepAt(10, 10), 4, 'вдали — как было');
  checkTree(t, 'площадка'); checkMesh(t, 'площадка');
  eq(t.writeRegion(r0), 21 * 21);
  eq(String(t.leafStats().leaves), '16,0,0,0', 'правку вернули — сетка снова крупная');
  eq(t.heightAt(110, 110), 5);
  checkMesh(t, 'возврат');
});

test('terrain: укрупнение в пределах допуска 2 см, слой краски держит мелкую сетку по краю пятна', () => {
  const t = flat();
  // пологий бугор: на сетке 1 м записан точно, крупная сетка передаёт его с ошибкой меньше 2 см
  const r = t.readRegion({ minX: 64, minZ: 64, maxX: 128, maxZ: 128 });
  const bump = (x, z) => 5 + 0.4 * Math.exp(-((x - 96) ** 2 + (z - 96) ** 2) / 800);
  for (let j = 0; j < r.h; j++) for (let i = 0; i < r.w; i++) r.heights[j * r.w + i] = bump(r.x0 + i, r.z0 + j);
  t.writeRegion(r);
  ok(t.stepAt(96, 96) > 1, `пологий бугор укрупнён до шага ${t.stepAt(96, 96)} м`);
  let err = 0;
  for (let z = 64; z <= 128; z++) for (let x = 64; x <= 128; x++) err = Math.max(err, Math.abs(t.heightAt(x, z) - Math.fround(bump(x, z))));
  ok(err <= DETAIL_TOL + 1e-6, `ошибка укрупнения ${err.toFixed(4)} м`);
  // крутой бугор (ошибка больше допуска) остаётся мелким
  const s = t.readRegion({ minX: 180, minZ: 180, maxX: 200, maxZ: 200 });
  for (let j = 0; j < s.h; j++) for (let i = 0; i < s.w; i++) s.heights[j * s.w + i] = 5 + Math.max(0, 3 - Math.hypot(s.x0 + i - 190, s.z0 + j - 190) / 2);
  t.writeRegion(s);
  eq(t.stepAt(190, 190), 1); eq(t.heightAt(190, 190), 8, 'вершина на месте');
  checkTree(t, 'бугры'); checkMesh(t, 'бугры');
  // покраска: внутри пятна крупно, мелко — по краю
  const u = flat({ sizeX: 512, sizeZ: 512 });
  const p = u.readRegion({ minX: 128, minZ: 128, maxX: 384, maxZ: 384 });
  p.splat.fill(3);
  u.writeRegion(p);
  eq(u.stepAt(256, 256), 4, 'внутри пятна — крупно');
  ok(u.stepAt(384, 256) < 4, 'по краю пятна — мелко');
  const g = grid(u);
  let bad = 0;
  for (let j = 0; j < g.h; j++) for (let i = 0; i < g.w; i++) if (g.splat[j * g.w + i] !== (i >= 128 && i <= 384 && j >= 128 && j <= 384 ? 3 : 0)) bad++;
  eq(bad, 0, 'укрупнение не сдвинуло край пятна ни в одной точке сетки 1 м');
  checkTree(u, 'пятно'); checkMesh(u, 'пятно');
});

test('terrain: кисть дробит по своему шагу, отпущенная кнопка укрупняет; шаг — треть радиуса', () => {
  eq(brushStep(1), 0.5); eq(brushStep(3), 1); eq(brushStep(8), 2); eq(brushStep(12), 4); eq(brushStep(60), 4);
  const t = flat();
  for (let k = 0; k < 10; k++) t.applyBrush('raise', 128, 128, 3, 1, 0.05, {}); // на стыке четырёх плиток
  eq(t.stepAt(128, 128), 1, 'кисть радиуса 3 м — шаг 1 м');
  ok(t.heightAt(128, 128) > 10, 'подняла');
  checkTree(t, 'мазок'); checkMesh(t, 'мазок');
  const fine = t.leafStats().points;
  t.endStroke();
  ok(t.leafStats().points <= fine, 'после мазка сетка не мельче');
  for (let k = 0; k < 10; k++) t.applyBrush('raise', 40, 200, 12, 1, 0.05, {});
  eq(t.stepAt(40, 200), 4, 'широкая кисть не дробит ровную землю (шаг 4 м)');
  t.applyBrush('paint', 200, 40, 5, 1, 1, { layer: 3 });
  t.applyBrush('smooth', 0, 0, 6, 1, 1, {}); // у края карты
  t.endStroke();
  eq(t.layerAt(200, 40), 3);
  checkTree(t, 'после кистей'); checkMesh(t, 'после кистей');
});

test('terrain: кисть «Детализация» закрепляет шаг, «Огрубить» снимает закрепление; отмена хранит деление', () => {
  const t = flat();
  const s = t.undoCopy();
  t.applyBrush('detail', 40, 40, 5, 0, 0, { detail: 0.5 });
  eq(t.stepAt(40, 40), 0.5);
  t.endStroke();
  eq(t.stepAt(40, 40), 0.5, 'закреплённый шаг не укрупняется');
  ok(t.leafStats().pinned > 0);
  checkTree(t, 'детализация'); checkMesh(t, 'детализация');
  // запись поверх закреплённого участка — в его шаге
  const r = t.readRegion({ minX: 38, minZ: 38, maxX: 42, maxZ: 42 });
  eq(r.cell, 0.5, 'область над мелким участком — в его шаге');
  r.heights[0] = 7; t.writeRegion(r);
  eq(t.stepAt(40, 40), 0.5);
  const p = t.patchTo(s);
  ok(p && p.tiles.size <= 3, `в заплатке плитка правки и соседи, раздробленные по правилу 2:1: ${p?.tiles.size}`);
  t.applyBrush('detail', 40, 40, 40, 0, 0, { detail: 1, invert: true }); // Shift — огрубить
  t.applyBrush('detail', 40, 40, 40, 0, 0, { detail: 'coarse' });
  eq(t.leafStats().pinned, 0, 'закрепления сняты');
  eq(t.stepAt(40, 40), 4, 'огрублено');
  checkTree(t, 'огрубить'); checkMesh(t, 'огрубить');
  const s2 = t.undoCopy();
  t.applyPatch(p);
  ok(sameTerrain(t, flat()), 'отмена вернула ровную карту');
  eq(t.leafStats().pinned, 0);
  t.refreshCopy(s2, null);
});

test('terrain: «Детализация» рамкой — шаг во всём прямоугольнике, огрубляется только внутри', () => {
  const t = flat();
  const s = t.undoCopy();
  const box = { minX: 20, minZ: 30, maxX: 61, maxZ: 47 };
  ok(t.detailZone(box, { detail: 0.5 }), 'деление изменилось');
  t.endStroke();
  for (const [x, z] of [[20.2, 30.2], [60.8, 46.8], [40, 40]]) eq(t.stepAt(x, z), 0.5, `в рамке у (${x}, ${z})`);
  eq(t.stepAt(130, 40), 4, 'за рамкой — прежняя сетка (у края — переход 1 и 2 м по правилу 2:1)');
  eq(t.stepAt(40, 150), 4);
  eq(t.detailZone(box, { detail: 0.5 }), false, 'второй раз менять нечего');
  ok(t.detailZone(box, { detail: 1 }) === false, 'шаг 1 м там уже есть (мельче)');
  checkTree(t, 'рамка'); checkMesh(t, 'рамка');
  // огрубить правую часть: закрепления сняты там, где рамка задевает, огрублено только целиком внутри
  ok(t.detailZone({ minX: 40, minZ: 0, maxX: 120, maxZ: 120 }, { detail: 'coarse' }));
  t.endStroke();
  eq(t.stepAt(25, 35), 0.5, 'левая часть рамки осталась');
  eq(t.stepAt(50, 40), 1, 'огрублено до перехода к оставшейся части (правило 2:1)');
  eq(t.stepAt(100, 40), 2);
  ok(t.detailZone({ minX: 0, minZ: 0, maxX: 120, maxZ: 120 }, { detail: 1, invert: true }), 'Shift — огрубить');
  t.endStroke();
  eq(t.leafStats().pinned, 0);
  eq(t.stepAt(25, 35), 4);
  checkTree(t, 'огрубить рамкой'); checkMesh(t, 'огрубить рамкой');
  ok(sameTerrain(t, flat()), 'ровная карта та же');
  t.refreshCopy(s, null);
});

test('terrain: «Огрубить» после «Детализации» на разноцветной земле возвращает прежнюю сетку', () => {
  const t = flat();
  const r = t.readRegion({ minX: 96, minZ: 96, maxX: 160, maxZ: 160 });
  for (let j = 0; j < r.h; j++) for (let i = 0; i < r.w; i++) r.splat[j * r.w + i] = (r.x0 + i) < 121 ? 2 : (r.z0 + j) % 6 < 3 ? 4 : 0;
  t.writeRegion(r);
  const g0 = grid(t), st0 = JSON.stringify(t.leafStats());
  t.applyBrush('detail', 120, 120, 6, 0, 0, { detail: 0.5 }); t.endStroke();
  eq(t.stepAt(120, 120), 0.5);
  t.applyBrush('detail', 120, 120, 6, 0, 0, { detail: 'coarse' }); t.endStroke();
  eq(JSON.stringify(t.leafStats()), st0, 'деление как до детализации');
  const g = grid(t);
  ok(g.splat.every((v, i) => v === g0.splat[i]) && g.heights.every((v, i) => v === g0.heights[i]), 'точки сетки 1 м те же');
  checkTree(t, 'огрубить'); checkMesh(t, 'огрубить');
});

test('terrain: шаг расширения из поля ввода', () => {
  eq(MAX_EXTEND, 10000);
  eq(parseExtendAmount('300'), 300);
  eq(parseExtendAmount(' 10000 '), 10000);
  eq(parseExtendAmount('1'), 1);
  for (const bad of ['', '0', '10001', '-5', '12.5', '1e3', 'abc', null, undefined]) eq(parseExtendAmount(bad), null, `«${bad}»`);
});

test('terrain: расширение на запад сдвигает угол, а не объекты', () => {
  const t = slope(0.1, { sizeX: 16, sizeZ: 8 });
  const e = t.extended('west', 8);
  eq(e.x0, -8);
  eq(e.sizeX, 24);
  near(e.heightAt(3, 2), t.heightAt(3, 2), 1e-6, 'старые координаты — те же высоты');
  near(e.heightAt(-8, 2), t.heightAt(0, 2), 1e-6, 'новая полоса продолжает край');
  eq(e.layerAt(-8, 2), 0);
  checkTree(e, 'запад'); checkMesh(e, 'запад');
});

test('terrain: карта растёт за 1024 м, шаг до 10000 м; мелкий край продолжается без обрыва', () => {
  const t = slope(0, { sizeX: 1024, sizeZ: 2 });
  const e = t.extended('east', 10000);
  eq(e.sizeX, 11024);
  eq(e.resX, 11025);
  eq(e.bounds.maxX, 11024);
  near(e.heightAt(11000, 1), t.heightAt(1024, 1), 1e-6, 'новая полоса продолжает край');
  // у восточного края — крутой бугор на сетке 1 м: полоса повторяет профиль края
  const m = flat({ sizeX: 100, sizeZ: 100 });
  const r = m.readRegion({ minX: 90, minZ: 40, maxX: 100, maxZ: 60 });
  for (let j = 0; j < r.h; j++) for (let i = 0; i < r.w; i++) r.heights[j * r.w + i] = 5 + Math.max(0, 4 - Math.abs(r.z0 + j - 50));
  m.writeRegion(r);
  const x = m.extended('east', 37);
  for (let z = 40; z <= 60; z++) near(x.heightAt(130, z), m.heightAt(100, z), DETAIL_TOL + 1e-6, `профиль края у z=${z}`);
  near(x.heightAt(95, 50), m.heightAt(95, 50), DETAIL_TOL + 1e-6, 'старая часть — на месте');
  checkTree(x, 'восток'); checkMesh(x, 'восток');
});

test('terrain: расширение ровной землёй — от края плавный переход на 32 м, дальше базовая высота', () => {
  const t = slope(0.1, { sizeX: 64, sizeZ: 16, base: 20 }); // у восточного края 26,4 м
  eq(t.baseHeight, 20);
  const e = t.extended('east', 100, { flat: 8 });
  eq(e.baseHeight, 20, 'базовая высота карты та же');
  near(e.heightAt(64, 8), t.heightAt(64, 8), 1e-6, 'край на месте');
  const edge = t.heightAt(64, 8), ramp = (x) => { const s = (x - 64) / 32; return edge + (8 - edge) * s * s * (3 - 2 * s); };
  for (const x of [68, 80, 88]) near(e.heightAt(x, 8), ramp(x), 0.05, `переход у x=${x}`);
  for (const x of [96, 120, 164]) near(e.heightAt(x, 8), 8, DETAIL_TOL + 1e-6, `ровно у x=${x}`);
  near(e.heightAt(30, 8), t.heightAt(30, 8), 1e-6, 'старая часть не тронута');
  // короткая полоса — переход на всю её ширину
  const s = t.extended('north', 8, { flat: 8 });
  near(s.heightAt(32, 24), 8, DETAIL_TOL + 1e-6, 'у нового края — уже базовая высота');
  checkTree(e, 'ровно на восток'); checkMesh(e, 'ровно на восток');
});

test('terrain: отмена — заплатка из изменённых плиток, меняется местами с рельефом', () => {
  const t = slope(0.1, { sizeX: 640, sizeZ: 640 });
  const before = t.undoCopy();
  eq(t.patchTo(before), null, 'без правок заплатки нет');
  setPoint(t, 100, 100, 30);
  setPoint(t, 600, 20, null, 3);
  const after = t.copyState();
  const p = t.patchTo(before);
  ok(p.tiles.size >= 2 && p.tiles.size <= 6, `в заплатке плитки правок и соседи, раздробленные по правилу 2:1: ${p.tiles.size} из 100`);
  const r = t.applyPatch(p);
  eq(r.terrain, t, 'размер тот же — рельеф тот же');
  const ref = slope(0.1, { sizeX: 640, sizeZ: 640 });
  ok(sameTerrain(t, ref), 'отмена вернула рельеф и деление');
  checkMesh(t, 'отмена');
  t.applyPatch(r.inverse);
  eq(t.heightAt(100, 100), 30, 'обратная заплатка повторила правку');
  eq(t.layerAt(600, 20), 3);
  const copy = t.refreshCopy(before, r.inverse);
  eq(t.patchTo(copy), null, 'копия подтянулась к рельефу');
  ok([...copy.tiles.values()].every((n) => n !== null), 'в копии все плитки');
  eq(t.patchTo(after), null, 'и совпадает с состоянием после правки');
});

test('terrain: отмена — высоты без горизонталей (base) и их отсутствие', () => {
  const t = slope(0.1, { sizeX: 40, sizeZ: 40 });
  const before = t.undoCopy();
  eq(t.readRegion(t.bounds, { base: true }).base, null);
  const r = t.readRegion({ minX: 10, minZ: 10, maxX: 10, maxZ: 10 }, { base: true });
  r.base = Float32Array.of(7);
  eq(t.writeRegion(r), 1);
  eq(baseAt(t, 10, 10), 7);
  const inv = t.applyPatch(t.patchTo(before)).inverse;
  eq(t.readRegion(t.bounds, { base: true }).base, null, 'горизонталей не было — base снова нет');
  t.applyPatch(inv);
  eq(baseAt(t, 10, 10), 7, 'повтор вернул base');
});

test('terrain: отмена расширения карты обрезает её, повтор — достраивает полосу', () => {
  const t = slope(0.1, { sizeX: 64, sizeZ: 32 });
  setPoint(t, 5, 0, null, 2);
  const before = t.copyState();
  const e = t.extended('west', 16);
  const after = e.copyState();
  const p = e.patchTo(before);
  ok(p.tiles.size <= 2, `для отмены — плитки полосы: ${p.tiles.size}`);
  const r = e.applyPatch(p);
  ok(r.terrain !== e, 'новый рельеф прежнего размера');
  ok(sameTerrain(r.terrain, t), 'отмена вернула карту');
  const back = r.terrain.applyPatch(r.inverse);
  eq(back.terrain.patchTo(after), null, 'повтор вернул расширенную карту');
  ok(sameTerrain(back.terrain, e));
});

test('terrain: области сетки — чтение, запись только изменённого, сетка и пометки для отмены', () => {
  const t = new Terrain({ sizeX: 300, sizeZ: 200, x0: -50, z0: 10, cell: 1, maxHeight: 60, baseHeight: 5 });
  eq(t.readRegion({ minX: 400, minZ: 20, maxX: 500, maxZ: 30 }), null, 'вне карты — null');
  const r = t.readRegion({ minX: 9.5, minZ: 20.2, maxX: 12, maxZ: 22 }, { pad: 1 });
  eq(String([r.x0, r.z0, r.w, r.h, r.cell]), '8,19,6,5,1', 'край округляется наружу, плюс запас');
  eq(r.base, undefined, 'base — только по запросу');
  const e = t.readRegion({ minX: -100, minZ: 0, maxX: -49.5, maxZ: 10 });
  eq(String([e.x0, e.z0, e.w, e.h]), '-50,10,2,1', 'обрезка по краю карты, правый край −49,5 → точка −49');
  eq(t.readRegion(t.bounds, { step: 4 }).cell, 4, 'шаг можно задать');
  // запись: две точки, сетка обновлена ровно там
  const s = t.undoCopy();
  r.heights[2 * r.w + 2] = 9; r.splat[0] = 4;
  eq(t.writeRegion(r), 2);
  eq(t.heightAt(10, 21), 9);
  eq(t.layerAt(8, 19), 4);
  const lf = t._leafAt(10, 21), P = lf.ch.geom.attributes.position.array;
  let found = false;
  for (let v = lf.blk * 289; v < (lf.blk + 1) * 289; v++) if (P[v * 3] === 10 && P[v * 3 + 2] === -21) { eq(P[v * 3 + 1], 9, 'вершина сетки поднята'); found = true; }
  ok(found, 'вершина есть');
  ok(t.patchTo(s).tiles.size === 1, 'отмена видит правку');
  eq(t.writeRegion(r), 0, 'повторная запись — ничего не меняет');
  checkTree(t, 'область'); checkMesh(t, 'область');
  // base: null, пока горизонталей нет; NaN в области его не создаёт, число — создаёт
  const b = t.readRegion({ minX: 0, minZ: 50, maxX: 3, maxZ: 52 }, { base: true });
  eq(b.base, null);
  b.base = new Float32Array(b.w * b.h).fill(NaN);
  eq(t.writeRegion(b), 0); eq(t.readRegion(t.bounds, { base: true }).base, null);
  b.base[1] = 3;
  eq(t.writeRegion(b), 1);
  near(baseAt(t, 1, 50), 3, 1e-6);
  let err = null;
  try { t.writeRegion({ x0: 249, z0: 10, cell: 1, w: 5, h: 1, heights: new Float32Array(5) }); } catch (x) { err = x; }
  ok(err instanceof RangeError, 'область за краем — ошибка');
  err = null;
  try { t.writeRegion({ x0: 0, z0: 20, cell: 0.75, w: 2, h: 1, heights: new Float32Array(2) }); } catch (x) { err = x; }
  ok(err instanceof RangeError, 'шаг области не из 4, 2, 1, 0,5 м — ошибка');
});

test('terrain: высоты и слои целиком — stats, mapHeights, layerCounts', () => {
  const t = slope(0.5, { sizeX: 10, sizeZ: 4 });
  const st = t.stats();
  eq(st.min, 5); eq(st.max, 10);
  eq(String(st.minAt), '0,0', 'первая самая низкая — юго-западный угол');
  eq(String(st.maxAt), '10,0', 'первая самая высокая — на востоке, южная строка');
  let n = 0;
  t.forEachHeight(() => n++);
  eq(n, 11 * 5);
  const r = t.readRegion({ minX: 2, minZ: 1, maxX: 2, maxZ: 1 }, { base: true });
  r.base = Float32Array.of(7); t.writeRegion(r);
  t.mapHeights((h) => h * 2);
  eq(t.heightAt(10, 0), 20);
  near(baseAt(t, 2, 1), 14, 1e-6, 'высоты под горизонталями — той же функцией');
  checkMesh(t, 'mapHeights');
  const g = t.readRegion(t.bounds, { step: 1 });
  g.splat.fill(2, 0, 7);
  t.writeRegion(g);
  const c = t.layerCounts();
  eq(c.length, t.layers.length);
  eq(c[2], 7); eq(c[0], 11 * 5 - 7);
});

test('carve: лимиты уклона по покрытию', () => {
  eq(gradeLimit({ kind: 'road', surface: 'asphalt' }), MAX_GRADE.asphalt);
  eq(gradeLimit({ kind: 'road' }), MAX_GRADE.dirt, 'без покрытия — грунтовка');
  eq(gradeLimit({ kind: 'river' }), 1);
  eq(riverDepth(2), 1);
  eq(riverDepth(12), 3);
});

test('carve: maxGrade на ровном склоне ≈ уклону', () => {
  const t = slope(0.2);
  near(maxGrade(t, [[5, 10], [75, 10]], false), 0.2, 0.01);
  eq(maxGrade(t, [[5, 10]], false), 0, 'одна точка — нет уклона');
});

test('carve: асфальт на крутом склоне выполаживается до 8 %', () => {
  const t = slope(0.2);
  const r = carvePath(t, { kind: 'road', surface: 'asphalt', points: [[5, 10], [75, 10]], width: 6 });
  ok(r.changed > 0, 'рельеф изменён');
  ok(r.grade <= MAX_GRADE.asphalt + 0.01, `уклон после врезки ${r.grade}`);
});

test('carve: русло реки не поднимается по течению и углубляет рельеф', () => {
  const t = slope(-0.05); // склон вниз на восток
  const before = t.heightAt(40, 10);
  carvePath(t, { kind: 'river', points: [[5, 10], [75, 10]], width: 8 });
  ok(t.heightAt(40, 10) < before - 1, 'середина русла ниже исходного рельефа');
  let prev = Infinity;
  for (let x = 6; x <= 74; x += 4) {
    const h = t.heightAt(x, 10);
    ok(h <= prev + 0.05, `дно поднялось у x=${x}: ${h} > ${prev}`);
    prev = h;
  }
});

test('carve: дорога через участок мелкой сетки — мелкая сетка только там, её детали на откосах целы', () => {
  const t = flat({ sizeX: 256, sizeZ: 128 });
  shapeTerrain(t, (x) => 5 + 3 * Math.sin(x / 15)); // уклон до 20 % — полотно выполаживается по всей длине
  t.detailZone({ minX: 100, minZ: 40, maxX: 132, maxZ: 88 }, { detail: 0.5 });
  // мелкая рябь в зоне: через точку 0,5 м — на 0,3 м выше
  const z0 = t.readRegion({ minX: 100, minZ: 40, maxX: 132, maxZ: 88 }, { step: 0.5 });
  for (let iz = 0; iz < z0.h; iz++) for (let ix = 0; ix < z0.w; ix++) if ((ix + iz) % 2) z0.heights[iz * z0.w + ix] += 0.3;
  t.writeRegion(z0);
  const ripple = (x, z) => t.heightAt(x + 0.5, z) - (t.heightAt(x, z) + t.heightAt(x + 1, z)) / 2;
  const far = ripple(116, 80);
  ok(far > 0.25, `рябь задана: ${far}`);
  const edge = ripple(116, 68.5); // откос у внешнего края (полоса 4 м, откос 3 м)
  const road = { kind: 'road', surface: 'dirt', width: 4, points: [[10, 64], [246, 64]] };
  ok(carvePath(t, road).changed > 100, 'полотно выровнено');
  deepEq([30, 60, 200, 240].map((x) => t.stepAt(x, 64)), [1, 1, 1, 1], 'вдоль дороги вне зоны — шаг рельефа, не 0,5 м');
  eq(t.stepAt(116, 64), 0.5, 'в зоне — её шаг');
  near(ripple(116, 80), far, 1e-6, 'за откосом рябь не тронута');
  ok(Math.abs(ripple(116, 68.5)) > 0.7 * Math.abs(edge), `на откосе рябь почти цела: ${ripple(116, 68.5)} из ${edge}`);
  near(ripple(116, 64), 0, 0.005, 'на полотне ряби нет');
  checkTree(t, 'дорога через зону');
});

test('carve: сдвинутая врезанная дорога — врезка по новой линии, прежняя выемка снова склон', () => {
  const ground = (x, z) => 10 + 0.2 * z; // склон поперёк дороги, 20 %
  const t = flat({ sizeX: 120, sizeZ: 100 });
  shapeTerrain(t, ground);
  const road = { id: 'r', kind: 'road', surface: 'dirt', width: 6, points: [[10, 40], [110, 40]] };
  const w = { paths: [road] };
  carvePath(t, road, w);
  eq(road.carved, true);
  near(t.heightAt(60, 43), ground(60, 40), 0.02, 'выемка: верхний край полотна на уровне оси');
  const beds = carvedBeds(w);
  deepEq(recarveEdited(t, w, beds), { rivers: [], roads: [] }, 'линия та же — не трогать');
  road.points = [[10, 55], [110, 55]];
  delete road.carved; // так делает сдвиг
  deepEq(recarveEdited(t, w, beds), { rivers: [], roads: ['r'] });
  eq(road.carved, true);
  for (const z of [35, 37, 40, 43, 45]) near(t.heightAt(60, z), ground(60, z), 0.02, `прежняя выемка — снова склон, z=${z}`);
  near(t.heightAt(60, 52.5), ground(60, 55), 0.05, 'новое полотно ровное поперёк');
  near(t.heightAt(60, 57.5), ground(60, 55), 0.05, 'новое полотно ровное поперёк');
  near(t.heightAt(60, 80), ground(60, 80), 1e-4, 'дальше не тронуто');
});

test('carve: кисть по врезанной дороге снимает отметку, у реки её нет причин снимать', () => {
  const road = { id: 'r', kind: 'road', width: 6, points: [[0, 0], [100, 0]], carved: true };
  const river = { id: 'v', kind: 'river', width: 8, points: [[50, -50], [50, 50]], carved: true };
  const w = { paths: [road, river] };
  deepEq(uncarveUnder(w, [[20, 30, 5]]), [], 'кисть в стороне');
  eq(road.carved, true);
  deepEq(uncarveUnder(w, [[20, 30, 5], [20, 7, 5]]), ['r'], 'кисть задела полотно');
  eq(road.carved, undefined);
  eq(river.carved, true, 'река остаётся врезанной');
});

test('дорога: кисть меняет одну сторону, сохранённый профиль возвращается только при новой врезке', () => {
  const w = emptyWorld({ size: 96, baseHeight: 5 });
  const t = w.terrain;
  const p = normalizePath({ id: 'raised', kind: 'road', points: [[10, 30], [70, 30]], width: 8, heights: [6, 6] });
  w.paths.push(p);
  ok(carvePath(t, p, w).changed);
  const beds = carvedBeds(w);
  near(t.heightAt(40, 33), 6);
  ok(t.applyBrush('lower', 40, 33, 2, 1, 1 / 12));
  t.endStroke();
  deepEq(uncarveUnder(w, [[40, 33, 2]]), [p.id]);
  deepEq(recarveEdited(t, w, beds).roads, []);
  near(t.heightAt(40, 33), 5);
  near(t.heightAt(40, 27), 6);
  eq(previewHeights(p), null, 'после кисти полотно должно следовать рельефу');
  eq(p.carved, undefined);
  const project = deserializeProject(JSON.parse(JSON.stringify(serializeProject(w))));
  const road = project.paths[0];
  eq(previewHeights(road), null);
  deepEq(road.heights, [6, 6], 'проект помнит заданные отметки');
  const exported = buildWorldJson(project).paths[0];
  eq(exported.heights, undefined, 'импортёр должен взять профиль из рельефа');
  eq(exported.followTerrain, undefined, 'состояние правки нужно только проекту');
  road.heights[1] = 7;
  ok(carvePath(project.terrain, road, project).changed);
  eq(road.carved, true);
  near(project.terrain.heightAt(40, 33), 6.5, 0.002);
  near(project.terrain.heightAt(40, 27), 6.5, 0.002);
  deepEq(buildWorldJson(project).paths[0].heights, [6, 7]);
});

test('дорога: отдельное полотно сохраняется до касания кистью, соседняя дорога не меняется', () => {
  const r = (id, z) => normalizePath({ id, kind: 'road', points: [[10, z], [70, z]], width: 4, heights: [6, 7] });
  const a = r('a', 30), b = r('b', 60);
  const w = { paths: [a, b] };
  deepEq(previewHeights(a), [6, 7]);
  deepEq(uncarveUnder(w, [[40, 31, 2]]), ['a']);
  eq(previewHeights(a), null);
  deepEq(previewHeights(b), [6, 7]);
  deepEq(uncarveUnder(w, [[40, 31, 2]]), [], 'повторный мазок уже ничего не переключает');
});

test('дорога: высота вершины, нулевая отметка, вставка, удаление и экспорт', () => {
  const t = flat(), road = normalizePath({ id: 'r', kind: 'road', points: [[0, 0], [2, 0], [4, 0], [6, 0]],
    heights: [null, 0, null, null], maxGradePermille: 45 });
  eq(gradeLimit(road), 0.045);
  deepEq(roadProfile(t, road.points, false, road.heights), [5, 2.5, 0, 2.5, null, null, null]);
  const old = road.points;
  road.points = [[-1, 0], ...old];
  keepWidths(road, old);
  deepEq(road.heights, [null, null, 0, null, null]);
  const more = road.points;
  road.points = old.filter((_, i) => i !== 1);
  keepWidths(road, more);
  eq(road.heights, undefined);
});

test('дорога: врезка учитывает промилле и фиксированную высоту', () => {
  const t = flat();
  const road = { kind: 'road', width: 4, points: [[10, 30], [60, 30], [110, 30]],
    maxGradePermille: 40, heights: [null, 10, null] };
  ok(carvePath(t, road).changed);
  near(t.heightAt(60, 30), 10, 0.002);
  eq(previewHeights(road), null);
  for (let x = 11; x <= 110; x++) ok(Math.abs(t.heightAt(x, 30) - t.heightAt(x - 1, 30)) <= 0.041);
  road.maxGradePermille = 0;
  carvePath(t, road);
  near(t.heightAt(10, 30), 10, 0.002);
  near(t.heightAt(110, 30), 10, 0.002);
});

test('дорога: между соседними заданными отметками полотно прямое, даже на неровном грунте', () => {
  const t = flat();
  shapeTerrain(t, (x) => 12 + 6 * Math.sin(x / 8));
  const road = normalizePath({ id: 'road', kind: 'road', width: 6, maxGradePermille: 150,
    points: [[10, 30], [40, 30], [100, 30], [160, 30], [210, 30]], heights: [null, 12, 12, 15, null] });
  const w = { paths: [road] };
  ok(carvePath(t, road, w).changed);
  for (let x = 40; x <= 160; x++) {
    for (const z of [28, 30, 32]) near(t.heightAt(x, z), 12 + Math.max(0, x - 100) * 0.05, 0.002);
  }
  // Меняем одну общую вершину. Пересчитываются оба соседних отрезка.
  const beds = carvedBeds(w);
  road.heights[2] = 18;
  delete road.carved;
  deepEq(recarveEdited(t, w, beds).roads, ['road']);
  for (let x = 40; x <= 160; x++) {
    near(t.heightAt(x, 30), x <= 100 ? 12 + (x - 40) * 0.1 : 18 - (x - 100) * 0.05, 0.002);
  }
});

test('дорога: прямая на замыкающем отрезке петли, нулевая высота и свободные точки', () => {
  const t = flat();
  const road = normalizePath({ kind: 'road', width: 6, closed: true,
    points: [[30, 30], [110, 30], [110, 110], [30, 110]], heights: [0, null, null, 4] });
  ok(carvePath(t, road).changed);
  for (let z = 30; z <= 110; z++) near(t.heightAt(30, z), (z - 30) * 0.05, 0.002);
  near(t.heightAt(110, 70), 5, 0.002);
  near(t.heightAt(80, 30), 5, 0.002);
});

test('дорога: на крупной сетке откосы не искажают заданную высоту узкой диагональной дороги', () => {
  const t = flat({ cell: 4 });
  const road = { kind: 'road', width: 1.5, points: [[20, 10], [85, 83]], heights: [30, 30] };
  ok(carvePath(t, road).changed);
  for (let k = 0; k <= 100; k++) near(t.heightAt(20 + 65 * k / 100, 10 + 73 * k / 100), 30, 0.002);
  near(t.heightAt(60, 10), 5);
});

test('дорога: невозможный уклон между заданными отметками не меняет рельеф', () => {
  const t = flat(), v = t.version;
  const road = { kind: 'road', width: 4, points: [[10, 30], [60, 30], [110, 30]],
    maxGradePermille: 40, heights: [5, null, 10] };
  deepEq(carvePath(t, road).conflict, { a: 1, b: 3, need: 50 });
  eq(t.version, v);
  eq(road.carved, undefined);
});

test('кисть: серия отпечатков обновляет сетку один раз, не меняя результат', () => {
  const a = flat(), b = flat(), version = a.version;
  const draw = (t) => { for (let i = 0; i < 10; i++) t.applyBrush('raise', 50 + i, 20, 4, 1, 0.02); };
  a.batchBrush(() => draw(a));
  eq(a.version, version + 1);
  draw(b);
  a.endStroke(); b.endStroke();
  for (let i = 0; i < 10; i++) near(a.heightAt(50 + i, 20), b.heightAt(50 + i, 20));
});

test('расширение: выбор уровня полосы не меняет ноль карты', () => {
  const t = flat({ baseHeight: 5 });
  const a = t.extended('west', 64, { flat: 31 });
  const b = a.extended('south', 64, { flat: a.baseHeight });
  near(a.heightAt(-62, 40), 31);
  near(b.heightAt(100, -60), 5);
  eq(b.baseHeight, 5);
});

test('канава: ширина дна, разные откосы, смена глубины и перенос без накопления', () => {
  const t = flat(), p = normalizePath({ id: 'd', kind: 'ditch', width: 10, bottomWidth: 2,
    edge: 'linear', depth: 4, points: [[10, 30], [90, 30]] });
  const w = { paths: [p] };
  syncDitches(t, w, new Map());
  near(t.heightAt(50, 30), 1);
  near(t.heightAt(50, 31), 1);
  near(t.heightAt(50, 32), 2);
  near(t.heightAt(50, 35), 5);
  const a = ditchBeds(w);
  p.depth = 2; p.edge = 'cliff';
  syncDitches(t, w, a);
  near(t.heightAt(50, 30), 3);
  near(t.heightAt(50, 34), 3);
  const b = ditchBeds(w);
  p.points[0][1] = p.points[1][1] = 50;
  syncDitches(t, w, b);
  near(t.heightAt(50, 30), 5);
  near(t.heightAt(50, 50), 3);
  const v = t.version;
  syncDitches(t, w, ditchBeds(w));
  eq(t.version, v);
});

test('канава: пересечение, ограничение дном карты, загрузка и удаление', () => {
  const t = flat(), p = normalizePath({ kind: 'ditch', depth: 8, points: [[10, 10], [50, 50], [10, 50], [50, 10]] });
  const w = { paths: [p] };
  syncDitches(t, w, new Map());
  near(t.heightAt(30, 30), 0);
  const saved = normalizePath(JSON.parse(JSON.stringify(p)));
  syncDitches(t, { paths: [] }, ditchBeds({ paths: [saved] }));
  near(t.heightAt(30, 30), 5);
});
