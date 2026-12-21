// Общие мелочи редактора: DOM-хелперы, всплывающие сообщения, типы сущностей мира.

export const $ = (s, r = document) => r.querySelector(s);
export const DEG = Math.PI / 180;
export const AUTOSAVE_KEY = 'protolevel.autosave.v1';
export const PREVIEWS_KEY = 'protolevel.catalog-previews.v1'; // превью каталога префабов — отдельно, автосейв без них
export const WELCOME_KEY = 'protolevel.welcome.v1'; // редактор уже открывали: пример при первом входе больше не грузим
// Ключи до переименования проекта (WorldSketch): читаем, если новых ещё нет.
export const LEGACY_AUTOSAVE_KEY = 'worldsketch.autosave.v1';
export const LEGACY_PREVIEWS_KEY = 'worldsketch.catalog-previews.v1';
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Сущности мира: тип → коллекция в world.
export const LAYERS = { object: 'objects', wall: 'walls', zone: 'zones', path: 'paths', note: 'notes', contour: 'contours' };
export const DRAW_TOOLS = ['wall', 'zone', 'path'];
/** Сущности из точек (вершины тянутся мышью): линии, зоны и горизонтали. */
export const PTS_TYPES = [...DRAW_TOOLS, 'contour'];
export const ptsOf = (type, e) => (type === 'zone' ? e.polygon : e.points);
export const isClosed = (type, e) => type === 'zone' || type === 'contour' || !!e.closed;
export const minPts = (type) => (type === 'zone' || type === 'contour' ? 3 : 2);

// Сообщение в строке состояния; гаснет само (через ms, по умолчанию 4 с, ошибка — 7 с).
let toastTimer = null;
export function toast(msg, error = false, ok = false, ms = error ? 7000 : 4000) {
  const el = $('#status-msg');
  el.textContent = msg;
  el.className = error ? 'error' : ok ? 'ok' : '';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.textContent = ''; }, ms);
}
