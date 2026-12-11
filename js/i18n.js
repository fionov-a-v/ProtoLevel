// Перевод интерфейса. Исходный язык кода — русский: ключ перевода — сама русская фраза (как в gettext),
// поэтому код читается без словаря, а словарь есть только для английского (js/locales/en.js).
//
//   t('Создан {id}', { id })                 → «Создан house_01» / «Created house_01»
//   tn(3, 'точка', 'точки', 'точек')          → «3 точки» / «3 points» (в en.js: "точка|точки|точек": "point|points")
//   translateDom(document.body)               → перевод статичной разметки index.html (текст, title, placeholder)
//
// Полноту словаря проверяет tests/check_i18n.py (и CI): каждая русская строка в js/ должна быть в en.js.

import EN from './locales/en.js';

const DICTS = { en: EN };
export const LANGS = [
  { id: 'en', label: 'English' },
  { id: 'ru', label: 'Русский' },
];
const STORAGE_KEY = 'protolevel.lang';

function detect() {
  try {
    const saved = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'ru') return saved;
  } catch { /* localStorage может быть недоступен */ }
  const nav = globalThis.navigator?.languages?.[0] ?? globalThis.navigator?.language ?? '';
  // русский интерфейс — для языков, где русский обычно понимают; остальным — английский
  return /^(ru|be|uk|kk|ky|uz|tg|hy|az)\b/i.test(nav) ? 'ru' : 'en';
}

let lang = detect();

/** Текущий язык: 'ru' | 'en'. */
export const getLang = () => lang;

/** Сменить язык. persist — запомнить выбор (в браузере); интерфейс нужно перерисовать (проще — перезагрузить). */
export function setLang(id, { persist = true } = {}) {
  if (id !== 'ru' && id !== 'en') throw new Error(`Нет языка ${id}`);
  lang = id;
  if (persist) try { globalThis.localStorage?.setItem(STORAGE_KEY, id); } catch { /* не страшно */ }
  if (globalThis.document?.documentElement) document.documentElement.lang = id;
}

const fill = (s, params) => (params ? s.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m)) : s);

/** Перевести фразу. Нет перевода — остаётся русский текст (видно сразу, и проверка CI его найдёт). */
export function t(key, params) {
  const s = lang === 'ru' ? key : DICTS[lang]?.[key] ?? key;
  return fill(s, params);
}

const ruForm = (n, one, few, many) => {
  const a = Math.abs(n), m10 = a % 10, m100 = a % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};

/** Число со словом в нужной форме: tn(5, 'точка', 'точки', 'точек') → «5 точек» / «5 points». */
export function tn(n, one, few, many) {
  if (lang === 'ru') return `${n} ${ruForm(n, one, few, many)}`;
  const forms = (DICTS[lang]?.[`${one}|${few}|${many}`] ?? `${one}|${many}`).split('|');
  return `${n} ${Math.abs(n) === 1 ? forms[0] : forms[1] ?? forms[0]}`;
}

/** Только слово без числа (для подписей вида «объекты: 3»). */
export function tw(n, one, few, many) {
  return tn(n, one, few, many).replace(/^\S+\s/, '');
}

const ATTRS = ['title', 'placeholder', 'aria-label'];

/** Перевести статичную разметку: текстовые узлы и атрибуты, для которых есть перевод. */
export function translateDom(root) {
  if (lang === 'ru' || !root) return;
  const dict = DICTS[lang];
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const s = n.nodeValue.trim();
    if (s && dict[s]) n.nodeValue = n.nodeValue.replace(s, dict[s]);
  }
  for (const el of root.querySelectorAll(ATTRS.map((a) => `[${a}]`).join(','))) {
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (v && dict[v.trim()]) el.setAttribute(a, dict[v.trim()]);
    }
  }
}

/** Сделать поля label/description/hint объектов словаря переводимыми (геттеры над русским исходником). */
export function localize(list, fields = ['label', 'description', 'hint']) {
  for (const item of list) {
    for (const f of fields) {
      if (typeof item[f] !== 'string') continue;
      const src = item[f];
      Object.defineProperty(item, f, { get: () => t(src), set: (v) => Object.defineProperty(item, f, { value: v, writable: true, enumerable: true, configurable: true }), enumerable: true, configurable: true });
    }
  }
  return list;
}
