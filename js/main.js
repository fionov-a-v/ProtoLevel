// Точка входа редактора: перевод интерфейса, запуск (boot) и отладочный window.ws.
// Сам редактор — в js/editor/*: state (общее состояние), scene (Three.js), world, selection, operations,
// tools, input, view, view2d-mode и панели. Модуль errors импортируется первым, чтобы окно ошибок
// ловило и ошибки при загрузке остальных модулей.
import { showError } from './editor/errors.js';
import * as io from './io.js';
import { renderTopdown } from './map2d.js';
import { buildBrief } from './brief.js';
import { LANGS, getLang, setLang, t as tr, translateDom } from './i18n.js';
import { app, state } from './editor/state.js';
import { worldFromTemplate } from './templates.js';
import { $, AUTOSAVE_KEY, LEGACY_AUTOSAVE_KEY, WELCOME_KEY, toast } from './editor/common.js';
import { aiText } from './editor/files.js';
import { buildLeftPanel, setLayer } from './editor/left-panel.js';
import { createGroup, groupAction } from './editor/groups.js';
import { loadCatalog } from './editor/prefabs.js';
import { ruler, scene, top } from './editor/scene.js';
import { autosaveNow, extendMap, frameWorld, markDirty, saveTimer, setWorld } from './editor/world.js';
import { select, selectMany } from './editor/selection.js';
import { setBrush, setRadius, setTool } from './editor/tools.js';
import { applySnapSettings } from './editor/input.js';
import { loop, resize, setTopView } from './editor/view.js';
import { jumpTo } from './editor/view2d-mode.js';
import { initMcpLink, mcpLink } from './editor/mcp-link.js';
import { restoreFile } from './editor/project-file.js';

// Язык интерфейса: статичную разметку переводим сразу, остальное переводится при отрисовке (tr()).
// Смена языка — через перезагрузку: проект в автосохранении, так проще и надёжнее, чем перерисовывать всё.
document.documentElement.lang = getLang();
document.title = tr(document.title.trim()); // i18n-ok: заголовок из index.html, ключ есть в словаре
translateDom(document.body);
{
  const sel = $('#lang-select');
  sel.innerHTML = LANGS.map((l) => `<option value="${l.id}">${l.label}</option>`).join('');
  sel.value = getLang();
  sel.addEventListener('change', () => {
    // перезагрузка: сначала дописать автосохранение, иначе последние правки (до 0,7 с) пропадут
    if (saveTimer && !autosaveNow()) { sel.value = getLang(); return; }
    setLang(sel.value);
    location.reload();
  });
}

// ======================= Старт =======================
/** Редактор открывают впервые: метки ещё нет. Метку ставим при каждом запуске, так что «впервые» бывает один раз.
 *  Если хранилище недоступно, автосохранения тоже нет — тогда пример лучше пустой карты при каждом входе. */
function firstVisit() {
  try {
    const seen = localStorage.getItem(WELCOME_KEY);
    localStorage.setItem(WELCOME_KEY, '1');
    return !seen;
  } catch { return true; }
}

function boot() {
  buildLeftPanel();
  setRadius(state.radius);
  $('#brush-strength').value = state.strength;
  $('#strength-val').textContent = state.strength.toFixed(2);
  applySnapSettings();
  setLayer(state.layer);
  setBrush('raise');

  let w = null, sample = false, file = null;
  const first = firstVisit();
  try {
    const raw = localStorage.getItem(AUTOSAVE_KEY) ?? localStorage.getItem(LEGACY_AUTOSAVE_KEY);
    if (raw) {
      const json = JSON.parse(raw);
      w = io.deserializeProject(json);
      file = json.file;
    }
  } catch (e) { console.warn('autosave load failed', e); }
  // Первый вход: вместо пустой карты — «Деревня у реки», чтобы сразу было что осмотреть и пройти.
  if (!w && first) {
    try {
      w = worldFromTemplate('village');
      sample = true;
    } catch (e) { console.warn('sample world failed', e); }
  }
  try {
    setWorld(w ?? io.emptyWorld());
    // как «Новый мир» по шаблону: пример сразу в автосохранении, при следующем входе откроется он же
    if (sample) { markDirty(); autosaveNow(); } else if (w) restoreFile(file);
  } catch (e) {
    // Не оставляем пустой экран: показываем ошибку и стартуем с чистым миром.
    showError(`${w && !sample ? tr('Не удалось загрузить мир из автосохранения:') : tr('Не удалось загрузить мир:')} ${e.stack ?? e}`);
    if (app.world) { scene.remove(app.world.terrain.mesh); app.world = null; }
    setWorld(io.emptyWorld());
    w = null;
    sample = false;
  }
  setTool('select');
  resize();
  if (app.mode2d) {
    setTopView(true);
    frameWorld();
    $('#btn-view').disabled = true;
    $('#btn-view').title = tr('3D недоступен: {reason}', { reason: app.mode2dReason });
    document.body.classList.add('mode-2d');
    toast(tr('2D-режим: {reason}. Вид сверху, все инструменты работают.', { reason: app.mode2dReason }), false, true);
  } else if (sample) {
    toast(tr('Это пример «{name}»: осмотритесь или нажмите ▶ Прогулка. Свой мир — Файл → Новый мир…', { name: w.name }), false, true, 15000);
  } else if (w) toast(tr('Восстановлен автосейв «{name}»', { name: w.name }));
  initMcpLink();
  loop();
}

boot();

// Для отладки и тестов из консоли
window.ws = {
  extendMap, select, selectMany, groupAction, createGroup, jumpTo, ruler, loadCatalog, get mode2d() { return app.mode2d; },
  get world() { return app.world; }, get selectedId() { return app.selectedId; }, get selection() { return [...app.selection]; }, io,
  get top() { return top; }, setTopView,
  get renderer() { return app.renderer; }, scene, get camera() { return app.camera; },
  buildBrief: () => buildBrief(app.world), renderTopdown: () => renderTopdown(app.world), aiText, mcp: mcpLink,
};
