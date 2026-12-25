// Раскладка подписей: без наложений, важные первыми, одинаковые вместе, без мигания.
import { test, eq, ok, deepEq } from './harness.js';
import { LABEL_H, labelInfo, labelOf, layoutLabels, remember, settle } from '../../js/labels.js';

const W = 800, H = 600;
const measure = (text) => text.length * 7 + 10;
const run = (items, o = {}) => layoutLabels(items, { width: W, height: H, measure, ...o });
/** Точка на экране с подписью text; остальное — как у обычного объекта. */
const at = (id, x, y, o = {}) => ({ id, type: 'object', text: id, name: null, key: null, prio: 20, x, y, yb: y + 10, r: 5, dist: 0, pinned: false, ...o });
const ids = (placed) => placed.map((p) => p.id).sort().join();
const overlap = (a, b) => a.left < b.left + b.w && b.left < a.left + a.w && a.top < b.top + LABEL_H && b.top < a.top + LABEL_H;
/** Псевдослучайные числа с повторяемым результатом. */
const rng = (s) => () => (s = (s * 16807) % 2147483647) / 2147483647;

test('labels: полная и короткая подпись, важность', () => {
  eq(labelOf({ id: 'house_01', name: 'Дом', note: 'x' }), 'house_01 · Дом ✎');
  const house = labelInfo('object', { id: 'house_01', name: 'Дом', kind: 'building' });
  eq(house.short, 'Дом');
  eq(house.full, 'house_01 · Дом');
  const crate = labelInfo('object', { id: 'crate_12', name: '', kind: 'prop' });
  eq(crate.short, 'crate_12', 'без имени — id');
  eq(crate.key, 'crate', 'без имени одинаковые узнаются по id');
  const contour = labelInfo('contour', { id: 'contour_1', level: 47.3 });
  eq(contour.short, '47.3 м');
  const zone = labelInfo('zone', { id: 'z', kind: 'area' }), road = labelInfo('path', { id: 'p', kind: 'road' });
  const spawn = labelInfo('object', { id: 's', kind: 'gameplay' });
  const order = [zone, road, house, spawn, crate, contour].map((i) => i.prio);
  deepEq(order, [...order].sort((a, b) => b - a), 'зоны → дороги → здания → спавны → мелочь → горизонтали');
});

test('labels: в тесноте подписи не перекрываются, важные остаются', () => {
  const rnd = rng(7);
  const items = Array.from({ length: 300 }, (_, i) => at(`объект_${i}`, rnd() * W, rnd() * H, { prio: [60, 45, 20, 10][i % 4] }));
  const placed = run(items);
  ok(placed.length > 20 && placed.length < 300, `показано ${placed.length} из 300`);
  for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) ok(!overlap(placed[i], placed[j]), `${placed[i].id} и ${placed[j].id} перекрываются`);
  for (const p of placed) ok(p.left >= 0 && p.left + p.w <= W && p.top >= 0 && p.top + LABEL_H <= H, `${p.id} вышла за край`);
  const share = (prio) => placed.filter((p) => items.find((i) => i.id === p.id).prio === prio).length;
  ok(share(60) > share(10) * 2, `важных ${share(60)}, мелких ${share(10)}`);
});

test('labels: занято сверху — подпись снизу, а не поверх', () => {
  const [a, b] = run([at('важная', 400, 300, { prio: 60 }), at('вторая', 405, 304)]);
  eq(a.id, 'важная');
  eq(a.slot, 0);
  ok(b && b.slot !== 0 && !overlap(a, b), 'вторая подпись должна найти другое место');
});

test('labels: важность решает, кто остаётся на единственном месте', () => {
  // свободна одна полоса — над точкой
  const placed = run([at('мелочь', 400, 307, { prio: 10 }), at('здание', 400, 307, { prio: 45 })], { obstacles: [[0, 0, W, 275], [0, 312, W, 290]] });
  eq(ids(placed), 'здание');
});

test('labels: зону не закрывает плашка поверх её центра', () => {
  const zone = at('Деревня', 400, 300, { type: 'zone', prio: 60, yb: 300 });
  eq(run([zone])[0].top, 300 - LABEL_H / 2, 'свободно — по центру');
  const bar = [200, 283, 400, 34];
  const [p] = run([zone], { obstacles: [bar] });
  ok(p && (p.top + LABEL_H <= bar[1] || p.top >= bar[1] + bar[3]), 'подпись должна обойти плашку');
});

test('labels: выбранное видно всегда, даже поверх других', () => {
  const placed = run([at('house_01 · Дом', 400, 300, { pinned: true, prio: 1010 })], { obstacles: [[0, 0, W, H]] });
  eq(ids(placed), 'house_01 · Дом');
});

test('labels: одинаковые рядом — одной подписью, при приближении — порознь', () => {
  const stones = (step) => Array.from({ length: 9 }, (_, i) => at(`rock_${i}`, 300 + (i % 3) * step, 250 + Math.floor(i / 3) * step, { text: 'Плитняк', name: 'Плитняк', key: 'Плитняк' }));
  const near = run(stones(12));
  eq(near.length, 1);
  eq(near[0].text, 'Плитняк ×9');
  eq(near[0].members.length, 9);
  const far = run(stones(110));
  eq(far.length, 9);
  ok(far.every((p) => p.text === 'Плитняк'));
  // выбранный камень подписан сам, остальные — без него
  const one = stones(12);
  one[4] = { ...one[4], pinned: true, text: 'rock_4 · Плитняк' };
  deepEq(run(one).map((p) => p.text).sort(), ['rock_4 · Плитняк', 'Плитняк ×8']);
});

test('labels: одинаковая отметка горизонтали рядом не повторяется', () => {
  const c = (id, x, text) => at(id, x, 200, { type: 'contour', text, prio: 5 });
  eq(ids(run([c('a', 100, '47.3 м'), c('b', 200, '47.3 м'), c('c', 420, '47.3 м'), c('d', 260, '50 м')])), 'a,c,d');
});

test('labels: показанная подпись держит место и не уступает равной', () => {
  const a = at('первая', 400, 300), b = at('вторая', 402, 301);
  const one = { obstacles: [[0, 322, W, 300], [0, 0, 360, H], [440, 0, W, H]] }; // место только сверху
  const first = run([a, b], one);
  eq(ids(first), 'первая');
  eq(ids(run([b, a], one)), 'вторая', 'без памяти решает порядок');
  eq(ids(run([b, a], { ...one, prev: remember(first) })), 'первая', 'с памятью остаётся показанная');
  // важная всё равно вытесняет
  eq(ids(run([{ ...b, prio: 45 }, a], { ...one, prev: remember(first) })), 'вторая');
  // стояла снизу — снизу и остаётся, хотя верх освободился
  const low = run([a], { obstacles: [[0, 0, W, 299]] });
  eq(low[0].slot, 1);
  eq(run([a], { prev: remember(low) })[0].slot, 1);
});

test('labels: группа не мигает на границе расстояния', () => {
  const pair = (d) => [0, d].map((x, i) => at(`k_${i}`, 300 + x, 300, { text: 'К', name: 'К', key: 'К' }));
  const together = run(pair(55));
  eq(together.length, 1);
  eq(run(pair(65)).length, 2, 'сами собой на 65 px не собираются');
  eq(run(pair(65), { prev: remember(together) }).length, 1, 'уже собранные держатся');
  eq(run(pair(90), { prev: remember(together) }).length, 2);
});

test('labels: подпись группы остаётся на своём элементе', () => {
  const k = (id, x) => at(id, x, 300, { text: 'К', name: 'К', key: 'К' });
  const first = run([k('b', 300), k('c', 310)]);
  eq(first[0].id, 'b');
  // в кадр вошёл ещё один, раньше по списку — подпись всё равно на «b»
  const next = run([k('a', 290), k('b', 300), k('c', 310)], { prev: remember(first) });
  eq(next.length, 1);
  eq(next[0].id, 'b');
  eq(next[0].text, 'К ×3');
});

test('labels: при движении камеры подписи не вспыхивают', () => {
  const p = (id, pinned = false) => ({ id, slot: 0, pinned, members: [id] });
  const memo = { since: new Map(), gone: new Map() };
  let prev = new Map();
  const step = (placed, now, still = false) => { const r = settle(placed, prev, memo, now, still); prev = remember(r.shown); return `${ids(r.shown)}${r.waiting ? ' …' : ''}`; };
  eq(step([p('a')], 0, true), 'a', 'камера стоит — сразу');
  eq(step([p('a'), p('b')], 100), 'a …', 'новая ждёт');
  eq(step([p('a'), p('b'), p('c', true)], 200), 'a,c …', 'выбранное — без задержки');
  eq(step([p('a'), p('b')], 310), 'a,b', 'удержала место — показана');
  eq(step([p('a')], 400), 'a', 'пропала');
  eq(step([p('a'), p('b')], 500, true), 'a …', 'сразу не возвращается');
  eq(step([p('a'), p('b')], 810, true), 'a,b');
  // представитель группы ушёл с экрана — подпись подхватывает другой без паузы
  const group = (rep, members) => ({ id: rep, slot: 0, pinned: false, members });
  prev = remember([group('k1', ['k1', 'k2', 'k3'])]);
  eq(step([group('k2', ['k2', 'k3'])], 900), 'k2');
});
