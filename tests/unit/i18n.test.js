import { test, eq, ok } from './harness.js';
import { t, tn, getLang, setLang } from '../../js/i18n.js';
import EN from '../../js/locales/en.js';
import { TERRAIN_LAYERS, PRESET_BY_ID } from '../../js/catalog.js';
import { buildBrief } from '../../js/brief.js';
import * as io from '../../js/io.js';
import { sampleWorld } from './fixtures.js';

const CYR = /[А-Яа-яЁё]/;
/** Выполнить fn на английском и вернуть язык обратно. */
function inEnglish(fn) {
  const prev = getLang();
  setLang('en', { persist: false });
  try { return fn(); } finally { setLang(prev, { persist: false }); }
}
/** Все строки из данных мира (имена, заметки, теги — их пишет пользователь, они не переводятся). */
function userStrings(v, out = new Set(), seen = new WeakSet()) {
  if (typeof v === 'string') out.add(v);
  else if (v && typeof v === 'object' && !ArrayBuffer.isView(v) && !seen.has(v)) {
    seen.add(v); // сцена three.js (рельеф — группа кусков) ссылается сама на себя: родитель ↔ дети
    Object.values(v).forEach((x) => userStrings(x, out, seen));
  }
  return out;
}
const stripUser = (text, world) => [...userStrings(world)].filter((s) => CYR.test(s))
  .sort((a, b) => b.length - a.length).reduce((s, u) => s.split(u).join(''), text);

test('i18n: подстановка и русские формы числа', () => {
  eq(t('Создан {id}', { id: 'house_01' }), 'Создан house_01');
  eq([1, 2, 5, 11, 21, 104].map((n) => tn(n, 'точка', 'точки', 'точек')).join(', '),
    '1 точка, 2 точки, 5 точек, 11 точек, 21 точка, 104 точки');
});

test('i18n: английский — перевод, формы числа, словари каталога', () => {
  inEnglish(() => {
    eq(t('Создан {id}', { id: 'house_01' }), 'Created house_01');
    eq(`${tn(1, 'точка', 'точки', 'точек')}, ${tn(3, 'точка', 'точки', 'точек')}`, '1 point, 3 points');
    eq(TERRAIN_LAYERS[0].label, 'Grass');
    ok(!CYR.test(PRESET_BY_ID.house_small.description), 'описание пресета не переведено');
  });
  eq(TERRAIN_LAYERS[0].label, 'Трава', 'язык вернулся');
});

test('i18n: в словаре каждая фраза сохраняет плейсхолдеры', () => {
  for (const [k, v] of Object.entries(EN)) {
    const ph = (s) => (s.match(/\{\w+\}/g) ?? []).sort().join();
    eq(ph(v), ph(k), `плейсхолдеры в «${k}»`);
    ok(!CYR.test(v), `кириллица в переводе «${k}»`);
  }
});

test('i18n: brief.md и world.json на английском — без русского текста (кроме данных пользователя)', () => {
  const w = sampleWorld();
  inEnglish(() => {
    const md = stripUser(buildBrief(w), w);
    const bad = md.split('\n').filter((l) => CYR.test(l));
    eq(bad.length, 0, `русские строки в brief.md:\n${bad.slice(0, 5).join('\n')}`);
    const wj = stripUser(JSON.stringify(io.buildWorldJson(w)), w);
    ok(!CYR.test(wj), `русский текст в world.json: …${wj.slice(Math.max(0, wj.search(CYR) - 60), wj.search(CYR) + 60)}…`);
  });
});
