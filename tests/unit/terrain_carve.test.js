import { test, eq, near, ok } from './harness.js';
import { MAX_EXTEND, Terrain, parseExtendAmount } from '../../js/terrain.js';
import { carvePath, maxGrade, gradeLimit, MAX_GRADE, riverDepth } from '../../js/carve.js';

function slope(grade, { sizeX = 80, sizeZ = 20, base = 5 } = {}) {
  const t = new Terrain({ sizeX, sizeZ, cell: 1, maxHeight: 60, baseHeight: base });
  for (let iz = 0; iz < t.resZ; iz++) for (let ix = 0; ix < t.resX; ix++) t.heights[iz * t.resX + ix] = base + ix * grade;
  return t;
}

test('terrain: размеры, границы, heightAt с интерполяцией и краем', () => {
  const t = slope(0.5, { sizeX: 10, sizeZ: 4 });
  eq(t.resX, 11);
  eq(t.resZ, 5);
  eq(t.bounds.maxX, 10);
  near(t.heightAt(2.5, 1), 5 + 1.25);
  near(t.heightAt(-100, 1), 5, 1e-9, 'за западным краем — значение края');
  near(t.heightAt(100, 1), 10, 1e-9, 'за восточным краем — значение края');
});

test('terrain: неверный размер данных — ошибка', () => {
  let err = null;
  try { new Terrain({ sizeX: 4, sizeZ: 4, heights: new Float32Array(3) }); } catch (e) { err = e; }
  ok(err, 'ожидалась ошибка');
});

test('terrain: расширение на запад сдвигает угол, а не объекты', () => {
  const t = slope(0.1, { sizeX: 16, sizeZ: 8 });
  const e = t.extended('west', 8);
  eq(e.x0, -8);
  eq(e.sizeX, 24);
  near(e.heightAt(3, 2), t.heightAt(3, 2), 1e-6, 'старые координаты — те же высоты');
  near(e.heightAt(-8, 2), t.heightAt(0, 2), 1e-6, 'новая полоса продолжает край');
  eq(e.layerAt(-8, 2), 0);
});

test('terrain: карта растёт за 1024 м, шаг до 10000 м', () => {
  const t = slope(0, { sizeX: 1024, sizeZ: 2 });
  const e = t.extended('east', 10000);
  eq(e.sizeX, 11024);
  eq(e.resX, 11025);
  eq(e.bounds.maxX, 11024);
  near(e.heightAt(11000, 1), t.heightAt(1024, 1), 1e-6, 'новая полоса продолжает край');
});

test('terrain: шаг расширения из поля ввода', () => {
  eq(MAX_EXTEND, 10000);
  eq(parseExtendAmount('300'), 300);
  eq(parseExtendAmount(' 10000 '), 10000);
  eq(parseExtendAmount('1'), 1);
  for (const bad of ['', '0', '10001', '-5', '12.5', '1e3', 'abc', null, undefined]) eq(parseExtendAmount(bad), null, `«${bad}»`);
});

const sameCells = (a, b) => a.resX === b.resX && a.resZ === b.resZ && a.x0 === b.x0 && a.z0 === b.z0
  && a.heights.every((h, i) => h === b.heights[i]) && a.splat.every((v, i) => v === b.splat[i])
  && !a.base === !b.base
  && (!a.base || a.base.every((v, i) => Object.is(v, b.base[i])));

test('terrain: заплатка отмены хранит только изменённые клетки и меняется местами с рельефом', () => {
  const t = slope(0.1, { sizeX: 200, sizeZ: 200 });
  const before = t.copyState();
  eq(t.patchTo(before), null, 'без правок заплатки нет');
  // «мазок»: пятно 5×5 и одна клетка покраски в стороне
  for (let iz = 50; iz < 55; iz++) for (let ix = 60; ix < 65; ix++) t.heights[iz * t.resX + ix] += 2;
  t.splat[120 * t.resX + 7] = 3;
  const after = t.copyState();
  const p = t.patchTo(before);
  eq(p.heights.length, 5 * 5 + 1, 'в заплатке только изменённые клетки');
  ok(p.heights.length * 1000 < t.resX * t.resZ, 'в тысячу раз меньше копии карты');
  const r = t.applyPatch(p);
  eq(r.terrain, t, 'размер тот же — рельеф тот же');
  ok(sameCells(t, before), 'отмена вернула рельеф');
  t.applyPatch(r.inverse);
  ok(sameCells(t, after), 'обратная заплатка повторила правку');
  const copy = t.refreshCopy(before, r.inverse);
  ok(sameCells(copy, after), 'копия подтянулась к рельефу');
});

test('terrain: заплатка отмены — высоты без горизонталей (base) и их отсутствие', () => {
  const t = slope(0.1, { sizeX: 40, sizeZ: 40 });
  const before = t.copyState();
  eq(before.base, null);
  t.base = new Float32Array(t.resX * t.resZ).fill(NaN);
  t.base[10 * t.resX + 10] = 7;
  const after = t.copyState();
  const r = t.applyPatch(t.patchTo(before));
  eq(t.base, null, 'горизонталей не было — base снова null');
  t.applyPatch(r.inverse);
  ok(sameCells(t, after), 'повтор вернул base');
  eq(t.base[10 * t.resX + 10], 7);
});

test('terrain: отмена расширения карты обрезает её, повтор — достраивает полосу', () => {
  const t = slope(0.1, { sizeX: 64, sizeZ: 32 });
  t.splat[5] = 2;
  const before = t.copyState();
  const e = t.extended('west', 16);
  const after = e.copyState();
  const p = e.patchTo(before);
  eq(p.heights.length, 0, 'для отмены расширения хранить нечего');
  const r = e.applyPatch(p);
  ok(r.terrain !== e, 'новый рельеф прежнего размера');
  ok(sameCells(r.terrain, before), 'отмена вернула карту');
  eq(r.inverse.heights.length, 16 * 33, 'для повтора — только новая полоса');
  const back = r.terrain.applyPatch(r.inverse);
  ok(sameCells(back.terrain, after), 'повтор вернул расширенную карту');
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
