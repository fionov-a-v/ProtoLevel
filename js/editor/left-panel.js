// Левая панель: инструменты, кисти, слои, пресеты объектов, стены/зоны/пути, разброс.

import { BRUSHES, KINDS, PATH_BY_ID, PRESETS } from '../catalog.js';
import { parseExtendAmount } from '../terrain.js';
import { t as tr } from '../i18n.js';
import { app, state } from './state.js';
import { TERRAIN_LINES, DRAW_DEFS, cancelPlacement, openPanel, renderDrawPanel, renderScatterCounts, renderScatterHeights, renderScatterPanel, setScatterHeight, setBrush, setDetailMode, setDetailShape, setRadius, setScatterRadius, setTool, startPlacement, updateDraftPreview, updateModeHint } from './tools.js';
import { applySnapSettings } from './input.js';
import { extendMap, history, markDirty, rebuildAll } from './world.js';
import { focusSelected } from './operations.js';
import { scatterView } from './scene.js';
import { minimap } from './view2d-mode.js';
import { select } from './selection.js';
import { setTopView } from './view.js';
import { $, esc, toast } from './common.js';
import { copyForAI, dlgNew, exportGlb, exportZip, openProject, redo, showMap, undo } from './files.js';
import { initFileUi, saveProject, saveProjectAs } from './project-file.js';
import { groupAction, groupFromSelection } from './groups.js';
import { applyUnderlay, loadUnderlayFile, renderUnderlayPanel } from './underlay.js';
import { loadCatalog, registerCatalog, renderPrefabPanel } from './prefabs.js';
import { renderSceneList } from './scene-list.js';
import { initMenus, initTabs } from './menus.js';
import { initContoursUi } from './contours-mode.js';
import { initLabelsUi } from './labels.js';

// ======================= Левая панель =======================
export function buildLeftPanel() {
  $('#brushes').innerHTML = BRUSHES.map((b, i) =>
    `<button class="brush" data-brush="${b.id}" title="${esc(b.hint)}">${b.icon} ${b.label}<kbd>${i + 1}</kbd></button>`).join('');
  for (const id of TERRAIN_LINES) {
    const t = PATH_BY_ID[id];
    $('#brushes').insertAdjacentHTML('beforeend', `<button class="brush" data-terrain-line="${id}" title="${esc(t.description)}">${id === 'river' ? '≋' : '∪'} ${t.label}</button>`);
  }
  $('#brushes').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b?.dataset.brush) setBrush(b.dataset.brush);
    else if (b?.dataset.terrainLine) setTool('path', { terrainLine: b.dataset.terrainLine });
  });

  const byKind = {};
  for (const p of PRESETS) (byKind[p.kind] ??= []).push(p);
  $('#palette').innerHTML = Object.entries(byKind).map(([k, list]) =>
    `<div class="kind-group"><div class="kind-title">${KINDS[k]?.label ?? k}</div><div class="presets">` +
    list.map((p) => `<button class="preset-btn" data-preset="${p.id}" title="${esc(p.description)}"><span class="swatch" style="background:${p.color}"></span>${p.label}</button>`).join('') +
    '</div></div>').join('');
  $('#preset-filter').addEventListener('input', filterPalette);
  $('#palette').addEventListener('click', (e) => {
    const b = e.target.closest('[data-preset]');
    if (!b) return;
    if (state.placePreset === b.dataset.preset) cancelPlacement(); else startPlacement(b.dataset.preset);
  });

  $('#draw-options').addEventListener('click', (e) => {
    const sb = e.target.closest('[data-surface]');
    if (sb) { state.roadSurface = sb.dataset.surface; renderDrawPanel(); updateModeHint(); updateDraftPreview(); return; }
    const b = e.target.closest('[data-draw]');
    const def = DRAW_DEFS[state.tool];
    if (!b || !def) return;
    state[def.key] = b.dataset.draw;
    renderDrawPanel();
    updateModeHint();
    updateDraftPreview();
  });

  document.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
  document.querySelectorAll('.rail-btn[data-panel]').forEach((b) => b.addEventListener('click', () => openPanel(b.dataset.panel)));
  initMenus();
  initContoursUi();
  initTabs();

  $('#brush-radius').addEventListener('input', (e) => setRadius(+e.target.value));
  $('#brush-strength').addEventListener('input', (e) => { state.strength = +e.target.value; $('#strength-val').textContent = state.strength.toFixed(2); });
  $('#flatten-fixed').addEventListener('change', (e) => { state.flattenFixed = e.target.checked; });
  $('#detail-mode').addEventListener('click', (e) => {
    const b = e.target.closest('[data-detail]');
    if (b) setDetailMode(b.dataset.detail === 'coarse' ? 'coarse' : +b.dataset.detail);
  });
  setDetailMode(state.detail);
  $('#detail-shape').addEventListener('click', (e) => {
    const b = e.target.closest('[data-shape]');
    if (b) setDetailShape(b.dataset.shape);
  });
  setDetailShape(state.detailShape);
  $('#flatten-height').addEventListener('change', (e) => { state.flattenHeight = +e.target.value || 0; });
  $('#opt-snap').addEventListener('change', (e) => { state.snap = e.target.checked; applySnapSettings(); });
  $('#opt-ground').addEventListener('change', (e) => { state.ground = e.target.checked; });
  $('#opt-grid').addEventListener('change', (e) => app.world.terrain.setGrid(e.target.checked));
  // Шаг для кнопок С/Ю/З/В: одна из кнопок 128/256/512 или своё число в поле (оно важнее, пока не пустое)
  const stepBtns = [...document.querySelectorAll('#extend-steps [data-step]')];
  const stepInput = $('#extend-custom');
  const markStep = () => { for (const b of stepBtns) b.classList.toggle('active', !stepInput.value && +b.dataset.step === state.extendStep); };
  for (const b of stepBtns) b.addEventListener('click', () => { state.extendStep = +b.dataset.step; stepInput.value = ''; markStep(); });
  stepInput.addEventListener('input', markStep);
  const panelStep = () => (stepInput.value.trim() ? parseExtendAmount(stepInput.value) : state.extendStep);
  renderScatterPanel();
  setScatterRadius(state.scatterRadius);
  $('#scatter-presets').addEventListener('click', (e) => {
    const b = e.target.closest('[data-scatter]');
    if (!b) return;
    const id = b.dataset.scatter;
    state.scatterPresets = state.scatterPresets.includes(id) ? state.scatterPresets.filter((x) => x !== id) : [...state.scatterPresets, id];
    renderScatterPanel();
    if (state.tool !== 'scatter') setTool('scatter'); else updateModeHint();
  });
  $('#scatter-counts').addEventListener('click', (e) => {
    const b = e.target.closest('[data-scatter-clear]');
    if (!b) return;
    history.record();
    delete app.world.scatter[b.dataset.scatterClear];
    scatterView.rebuild(app.world, [b.dataset.scatterClear]);
    renderScatterCounts();
    markDirty();
  });
  $('#scatter-radius').addEventListener('input', (e) => setScatterRadius(+e.target.value));
  $('#scatter-density').addEventListener('input', (e) => { state.scatterDensity = +e.target.value; $('#scatter-density-val').textContent = state.scatterDensity; });
  $('#scatter-heights').addEventListener('change', (e) => {
    const inp = e.target.closest('[data-sh]');
    if (inp && Number.isFinite(+inp.value) && inp.value !== '') setScatterHeight(inp.dataset.sh, +inp.dataset.which, +inp.value);
  });
  $('#scatter-heights').addEventListener('click', (e) => {
    if (e.target.id !== 'scatter-heights-reset') return;
    for (const id of state.scatterPresets) delete state.scatterHeights[id];
    try { localStorage.setItem('protolevel.scatter-heights.v1', JSON.stringify(state.scatterHeights)); } catch { /* только на сессию */ }
    renderScatterHeights();
  });
  $('#scatter-avoid').addEventListener('change', (e) => { state.scatterAvoid = e.target.checked; });
  $('#scatter-slope').addEventListener('change', (e) => { state.scatterSlope = e.target.checked; });
  for (const b of document.querySelectorAll('[data-extend]')) b.addEventListener('click', () => extendMap(b.dataset.extend, panelStep()));
  initLabelsUi();
  initFileUi();
  $('#world-name').addEventListener('change', (e) => { app.world.name = e.target.value.trim() || tr('Мир'); markDirty(); });

  document.querySelectorAll('[data-cmd]').forEach((b) => b.addEventListener('click', () => {
    switch (b.dataset.cmd) {
      case 'new': dlgNew.showModal(); break;
      case 'open': openProject(); break;
      case 'save': saveProject(); break;
      case 'save-as': saveProjectAs(); break;
      case 'export-zip': exportZip(); break;
      case 'export-glb': exportGlb(); break;
      case 'copy-ai': copyForAI(); break;
      case 'map': showMap(); break;
      case 'undo': undo(); break;
      case 'redo': redo(); break;
      case 'view': setTopView(!app.topView); break;
      case 'help': $('#dlg-help').showModal(); break;
    }
  }));

  $('#scene-filter').addEventListener('input', renderSceneList);
  $('#catalog-load').addEventListener('click', () => $('#catalog-file').click());
  $('#catalog-file').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { loadCatalog(JSON.parse(await f.text()), f.name); } catch (err) { toast(tr('Каталог не загружен: {msg}', { msg: err.message }), true); }
  });
  $('#catalog-clear').addEventListener('click', () => {
    if (!confirm(tr('Убрать каталог префабов? Объекты-префабы останутся (серыми коробками с путём префаба).'))) return;
    app.world.catalog = null;
    registerCatalog();
    rebuildAll();
    renderPrefabPanel();
    markDirty();
  });
  $('#prefab-filter').addEventListener('input', renderPrefabPanel);
  $('#prefab-grid').addEventListener('click', (e) => {
    const b = e.target.closest('[data-preset]');
    if (!b || !b.dataset.preset) return;
    if (state.placePreset === b.dataset.preset) cancelPlacement(); else startPlacement(b.dataset.preset);
  });
  $('#group-new').addEventListener('click', groupFromSelection);
  $('#group-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-gact]');
    const row = e.target.closest('[data-gid]');
    if (b && row) groupAction(b.dataset.gact, row.dataset.gid);
  });
  $('#group-list').addEventListener('dblclick', (e) => {
    const n = e.target.closest('.gname');
    const row = e.target.closest('[data-gid]');
    if (n && row) groupAction('rename', row.dataset.gid);
  });
  $('#underlay-load').addEventListener('click', () => $('#underlay-file').click());
  $('#underlay-file').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) loadUnderlayFile(f); });
  $('#underlay-visible').addEventListener('change', (e) => { app.world.underlay.visible = e.target.checked; applyUnderlay(); markDirty(); });
  $('#underlay-opacity').addEventListener('input', (e) => {
    app.world.underlay.opacity = +e.target.value;
    $('#underlay-opacity-val').textContent = Math.round(app.world.underlay.opacity * 100);
    applyUnderlay(); markDirty();
  });
  $('#underlay-fit').addEventListener('click', () => {
    const b = app.world.terrain.bounds;
    app.world.underlay.rect = [b.minX, b.minZ, b.maxX, b.maxZ];
    applyUnderlay(); renderUnderlayPanel(); markDirty();
  });
  $('#underlay-remove').addEventListener('click', () => {
    if (!confirm(tr('Убрать подложку из проекта?'))) return;
    app.world.underlay = null;
    applyUnderlay(); renderUnderlayPanel(); markDirty();
  });
  document.querySelectorAll('[data-urect]').forEach((el) => el.addEventListener('change', () => {
    const v = parseFloat(el.value);
    const r = [...app.world.underlay.rect];
    if (Number.isFinite(v)) r[+el.dataset.urect] = v;
    if (r[2] - r[0] < 1 || r[3] - r[1] < 1) { toast(tr('Правый край должен быть восточнее левого, верхний — севернее нижнего'), true); renderUnderlayPanel(); return; }
    app.world.underlay.rect = r;
    applyUnderlay(); markDirty();
  }));
  $('#opt-minimap').addEventListener('change', (e) => { state.minimap = e.target.checked; minimap.setVisible(e.target.checked); });
  $('#scene-list').addEventListener('click', (e) => {
    const it = e.target.closest('[data-id]');
    if (!it) return;
    if (state.tool !== 'select') setTool('select');
    select(it.dataset.id, { toggle: e.shiftKey || e.ctrlKey || e.metaKey });
  });
  $('#scene-list').addEventListener('dblclick', (e) => { const it = e.target.closest('[data-id]'); if (it) { select(it.dataset.id); focusSelected(); } });
}

/** Поиск по встроенным объектам: название, id, описание, категория. */
function filterPalette() {
  const q = $('#preset-filter').value.trim().toLowerCase();
  for (const grp of $('#palette').querySelectorAll('.kind-group')) {
    let any = false;
    for (const b of grp.querySelectorAll('[data-preset]')) {
      const p = PRESETS.find((x) => x.id === b.dataset.preset);
      const hit = !q || [p.label, p.id, p.description, KINDS[p.kind]?.label].some((s) => s?.toLowerCase().includes(q));
      b.hidden = !hit;
      any ||= hit;
    }
    grp.hidden = !any;
  }
}

// палитра слоёв окраски — в layers.js (свои слои мира)
export { setLayer } from './layers.js';
