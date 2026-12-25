// Раскладка подписей на экране: какие показать, чтобы они не перекрывались, и куда поставить.
// Чистые функции без DOM и Three (их проверяет tests/unit/labels.test.js); показ — в js/editor/labels.js.

import { t } from './i18n.js';

export const LABEL_H = 18; // высота подписи, px (см. .label-layer.smart .obj-label в css/app.css)
const GAP = 4;             // просвет между подписями
const GAP_MINOR = 9;       // вокруг второстепенных — шире, чтобы карта не превращалась в сплошной текст
const MAJOR = 35;          // с этой важности подпись не второстепенная
const KEEP = 3;            // надбавка тем, кто уже показан: меньше ступени важности, поэтому важное всё равно первое
const SAME_LEVEL = 140;    // ближе этого расстояния (px) одинаковая отметка горизонтали не повторяется
const GROUP_DX = 60;       // одинаковые подписи ближе этого (или своей ширины) собираются в одну «… ×N»
const GROUP_DY = 40;
const STAY = 1.25;         // уже собранные расходятся чуть позже, чем собираются: на границе подпись не мигает
const SHOW_MS = 200;       // см. settle
const REST_MS = 400;

// Важность: зоны → дороги и здания → триггеры, спавны, маршруты → стены → мелочь → горизонтали.
const OBJECT_PRIO = { building: 45, gameplay: 40, structure: 20, prop: 15, rock: 12, vegetation: 10 };
const PATH_PRIO = { road: 50, river: 50 };

/** Полная подпись: «id · имя», ✎ — есть заметка дизайнера. */
export const labelOf = (e) => e.id + (e.name ? ` · ${e.name}` : '') + (e.note ? ' ✎' : '');

/** Что писать у сущности: full — «id · имя», short — имя (или id), key — по чему собирать одинаковые, prio — важность. */
export function labelInfo(type, e) {
  if (type === 'contour') {
    const level = `${e.level} ${t('м')}`;
    return { type, full: `${e.id} · ${level}`, short: level, key: null, prio: 5 };
  }
  const prio = type === 'zone' ? (e.kind === 'trigger' ? 40 : 60)
    : type === 'path' ? PATH_PRIO[e.kind] ?? 35
      : type === 'wall' ? 25
        : (OBJECT_PRIO[e.kind] ?? 15) - (e.name ? 0 : 2); // даже группа безымянных не важнее одного названного
  // без имени одинаковые узнаём по id: crate_01, crate_02 → «crate ×2»
  const key = type === 'object' || type === 'wall' ? e.name || String(e.id).replace(/_\d+$/, '') : null;
  return { type, full: labelOf(e), short: (e.name || e.id) + (e.note ? ' ✎' : ''), key, prio };
}

/**
 * Места подписи шириной w у точки it: { x, y — верх, yb — низ, r — полуширина на экране }, по порядку предпочтения.
 * Возвращает левый верхний угол. Зона подписывается по центру или рядом с ним, остальное — сверху, снизу, справа, слева.
 */
export function labelSlots(it, w) {
  const { x, y, yb = y, r = 0 } = it;
  if (it.type === 'zone') return [0, -1, 1, -2, 2].map((k) => [x - w / 2, y - LABEL_H / 2 + k * (LABEL_H + GAP)]);
  const mid = (y + yb) / 2 - LABEL_H / 2;
  return [[x - w / 2, y - LABEL_H - GAP], [x - w / 2, yb + GAP], [x + r + 8, mid], [x - r - 8 - w, mid]];
}

/** Сдвинуть подпись по горизонтали, чтобы она не выходила за край вида. */
export const clampX = (left, w, width) => Math.max(2, Math.min(left, width - w - 2));

/** Собрать рядом стоящие одинаковые подписи (одинаковый key): [{ ...первый, text, members, x, y, yb }]. */
export function groupSame(items, measure, prev = new Map()) {
  const byKey = new Map();
  const out = [];
  for (const it of items) {
    if (it.key == null || it.pinned) { out.push({ ...it, members: [it] }); continue; }
    let list = byKey.get(it.key);
    if (!list) byKey.set(it.key, list = []);
    // сравниваем с первым в группе, а не по цепочке: иначе ряд камней вдоль дороги слился бы в одну подпись
    const rep = prev.get(it.id)?.rep;
    let g = list.find((c) => {
      const k = rep && rep === prev.get(c.seed.id)?.rep ? STAY : 1;
      return Math.abs(c.seed.x - it.x) < Math.max(GROUP_DX, c.w + 6) * k && Math.abs(c.seed.y - it.y) < GROUP_DY * k;
    });
    if (!g) { g = { seed: it, w: measure(it.text, it.type), members: [] }; list.push(g); out.push(g); }
    g.members.push(it);
  }
  return out.map((g) => {
    if (!g.seed) return g;
    const m = g.members, n = m.length;
    if (n === 1) return { ...g.seed, members: m };
    // подпись группы остаётся на том же элементе, пока он в группе: иначе она гасла бы и загоралась заново
    const id = m.find((i) => prev.get(i.id)?.rep === i.id)?.id ?? g.seed.id;
    return {
      ...g.seed, id, members: m, text: `${g.seed.name} ×${n}`, prio: g.seed.prio + 1,
      x: m.reduce((s, i) => s + i.x, 0) / n, y: Math.min(...m.map((i) => i.y)), yb: Math.max(...m.map((i) => i.yb ?? i.y)),
      r: Math.max(...m.map((i) => i.r ?? 0)), dist: Math.min(...m.map((i) => i.dist ?? 0)),
    };
  });
}

/**
 * Выбрать подписи, которые помещаются без наложений.
 * items: [{ id, type, text, name, key, prio, x, y, yb, r, dist, pinned }] — точки на экране, px; name — имя для «… ×N»;
 *   pinned — показать обязательно (выбранное).
 * measure(text, type) — ширина подписи, px. obstacles: [[left, top, w, h]] — карточки заметок и прочее, что нельзя закрывать.
 * prev: Map id → { slot, rep } прошлой раскладки (remember) — показанное держит своё место.
 * → [{ id, text, slot, left, top, w, pinned, members: [id] }], важные первыми.
 */
export function layoutLabels(items, { width, height, measure, obstacles = [], prev = new Map() }) {
  const rows = new Map(); // полоса экрана → занятые прямоугольники, чтобы не сверять каждую подпись со всеми
  const span = (top, h) => [Math.floor(top / 32), Math.floor((top + h) / 32)];
  const take = (rect) => {
    const [a, b] = span(rect[1], rect[3]);
    for (let i = a; i <= b; i++) { const r = rows.get(i); if (r) r.push(rect); else rows.set(i, [rect]); }
  };
  const free = (left, top, w, gap) => {
    const [a, b] = span(top - gap, LABEL_H + gap * 2);
    for (let i = a; i <= b; i++) {
      for (const q of rows.get(i) ?? []) {
        if (left < q[0] + q[2] + gap && q[0] < left + w + gap && top < q[1] + q[3] + gap && q[1] < top + LABEL_H + gap) return false;
      }
    }
    return true;
  };
  for (const o of obstacles) take(o);

  const inView = items.filter((i) => i.x >= 0 && i.x <= width && (i.yb ?? i.y) >= 0 && i.y <= height);
  const list = groupSame(inView, measure, prev);
  list.forEach((i, n) => {
    i.was = i.members.map((m) => prev.get(m.id)).find(Boolean); // первый в группе мог смениться
    i.rank = (i.pinned ? 1e6 : 0) + i.prio + (i.was ? KEEP : 0);
    i.n = n;
  });
  list.sort((a, b) => b.rank - a.rank || Math.round((a.dist ?? 0) / 5) - Math.round((b.dist ?? 0) / 5) || a.n - b.n);

  const out = [];
  const levels = []; // показанные отметки горизонталей
  for (const it of list) {
    if (it.type === 'contour' && !it.pinned && levels.some((l) => l.text === it.text && Math.hypot(l.x - it.x, l.y - it.y) < SAME_LEVEL)) continue;
    const w = measure(it.text, it.type);
    const gap = it.prio >= MAJOR ? GAP : GAP_MINOR;
    const slots = labelSlots(it, w).map(([left, top], slot) => ({ slot, left: clampX(left, w, width), top }));
    if (it.was) slots.sort((a, b) => (b.slot === it.was.slot) - (a.slot === it.was.slot) || a.slot - b.slot);
    const s = slots.find((c) => c.top >= 2 && c.top + LABEL_H <= height - 2 && free(c.left, c.top, w, gap))
      ?? (it.pinned ? { ...slots[0], top: Math.max(2, Math.min(slots[0].top, height - LABEL_H - 2)) } : null);
    if (!s) continue;
    take([s.left, s.top, w, LABEL_H]);
    if (it.type === 'contour') levels.push(it);
    out.push({ id: it.id, text: it.text, slot: s.slot, left: s.left, top: s.top, w, pinned: !!it.pinned, members: it.members.map((m) => m.id) });
  }
  return out;
}

/** Запомнить раскладку для следующего вызова layoutLabels (prev); rep — чья подпись представляет группу. */
export function remember(placed) {
  const m = new Map();
  for (const p of placed) for (const id of p.members) m.set(id, { slot: p.slot, rep: p.id });
  return m;
}

/**
 * Сгладить смену подписей, чтобы при зуме и сдвиге они не вспыхивали: новая появляется, если удержала место
 * SHOW_MS (камера стоит — сразу), а пропавшая возвращается не раньше REST_MS. Выбранное и наведённое — без задержек.
 * memo: { since, gone } — Map id → мс (меняются здесь); still — камера не двигалась с прошлой раскладки.
 * → { shown — что показать, waiting — кто-то ждёт своей очереди, раскладку стоит повторить }.
 */
export function settle(placed, prev, memo, now, still) {
  const { since, gone } = memo;
  const next = new Set(placed.map((p) => p.id));
  for (const [id, p] of prev) if (p.rep === id && !next.has(id)) gone.set(id, now);
  for (const [id, at] of gone) if (now - at >= REST_MS) gone.delete(id);
  for (const id of since.keys()) if (!next.has(id)) since.delete(id);
  const shown = placed.filter((p) => {
    if (!since.has(p.id)) since.set(p.id, now);
    const rep = prev.get(p.id)?.rep;
    // уже показана или заменяет подпись своей группы, у которой ушёл представитель
    if (p.pinned || rep === p.id || (rep && !next.has(rep))) return true;
    return !gone.has(p.id) && (still || now - since.get(p.id) >= SHOW_MS);
  });
  return { shown, waiting: shown.length < placed.length };
}
