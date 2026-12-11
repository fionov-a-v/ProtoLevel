// Инструменты: рисование стен/зон/путей, установка объектов, кисти рельефа и разброса, линейка.

import {
  BRUSHES, PATH_BY_ID, PATH_KINDS, PRESET_BY_ID, ROAD_SURFACES, SURFACE_BY_ID, WALL_BY_ID, WALL_TYPES,
  ZONE_BY_ID, ZONE_KINDS,
} from '../catalog.js';
import { buildObjectMesh } from '../objects.js';
import { buildPath, buildWall, buildZone, disposeVisual } from '../annotations.js';
import { r2 } from '../geom.js';
import * as io from '../io.js';
import { SCATTER_PRESETS, eraseDab, scatterCount, scatterDab } from '../scatter.js';
import { summaryText } from '../ruler.js';
import { t as tr } from '../i18n.js';
import { app, state } from './state.js';
import { $, LAYERS, esc, minPts, toast } from './common.js';
import { brushRing, canvas, ruler, scatterView, scene } from './scene.js';
import { buildVis, history, markDirty, nextId, repaintOverlay } from './world.js';
import { pxToMeters, select, updateGizmo, updateHandles } from './selection.js';
import { pointerInside, scatterStroke, updateHover } from './input.js';

// ======================= Рисование стен / зон / путей =======================
export function addDraftPoint() {
  if (!app.hit) return;
  const { x, z } = snapXZ(app.hit.x, app.hit.z);
  const p = [r2(x), r2(z)];
  if (!app.draft) app.draft = { type: state.tool, points: [] };
  const last = app.draft.points[app.draft.points.length - 1];
  if (last && Math.hypot(last[0] - p[0], last[1] - p[1]) < 0.3) return;
  if (app.draft.type === 'zone' && app.draft.points.length >= 3) {
    const f0 = app.draft.points[0];
    if (Math.hypot(f0[0] - p[0], f0[1] - p[1]) < Math.max(0.8, pxToMeters(12))) { finishDraft(); return; }
  }
  app.draft.points.push(p);
  updateDraftPreview();
  updateHandles();
}

export function updateDraftPreview() {
  if (app.draftVis) { disposeVisual(app.draftVis); scene.remove(app.draftVis); app.draftVis = null; }
  if (!app.draft) return;
  const pts = app.draft.points.slice();
  if (app.hit && pointerInside) { const { x, z } = snapXZ(app.hit.x, app.hit.z); pts.push([x, z]); }
  const T = app.world.terrain;
  if (app.draft.type === 'wall') {
    const td = WALL_BY_ID[state.wallType];
    app.draftVis = buildWall({ id: '__draft', type: td.id, points: pts, closed: false, height: td.height, thickness: td.thickness }, T, { ghost: true });
  } else if (app.draft.type === 'zone') {
    app.draftVis = buildZone({ id: '__draft', kind: state.zoneKind, polygon: pts }, T, { ghost: true });
  } else {
    app.draftVis = buildPath({ id: '__draft', kind: state.pathKind, surface: state.roadSurface, points: pts, closed: false }, T, { ghost: true });
  }
  scene.add(app.draftVis);
}

export function finishDraft() {
  if (!app.draft) return;
  const type = app.draft.type;
  if (app.draft.points.length < minPts(type)) { toast(tr('Нужно минимум {n} точки', { n: minPts(type) }), true); return; }
  history.record();
  let e;
  if (type === 'wall') e = io.normalizeWall({ id: nextId(state.wallType), type: state.wallType, points: app.draft.points });
  else if (type === 'zone') e = io.normalizeZone({ id: nextId(`zone_${state.zoneKind}`), kind: state.zoneKind, polygon: app.draft.points });
  else e = io.normalizePath({ id: nextId(state.pathKind), kind: state.pathKind, surface: state.roadSurface, points: app.draft.points });
  app.world[LAYERS[type]].push(e);
  cancelDraft();
  buildVis(type, e);
  repaintOverlay();
  select(e.id);
  markDirty();
  toast(tr('Создан {id}', { id: e.id }), false, true);
}

export function cancelDraft() {
  app.draft = null;
  if (app.draftVis) { disposeVisual(app.draftVis); scene.remove(app.draftVis); app.draftVis = null; }
  if (app.world) updateHandles();
}

// ======================= Инструменты =======================
export function setTool(tool) {
  if (app.draft && tool !== app.draft.type) {
    if (app.draft.points.length >= minPts(app.draft.type)) finishDraft(); else cancelDraft();
  }
  if (tool !== 'place') cancelPlacement(false);
  if (tool !== 'ruler' && state.tool === 'ruler') { ruler.clear(); updateRulerInfo(null); }
  state.tool = tool;
  document.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
  $('#terrain-panel').classList.toggle('inactive', tool !== 'terrain');
  $('#scatter-panel').classList.toggle('inactive', tool !== 'scatter');
  canvas.style.cursor = ['wall', 'zone', 'path', 'note', 'place', 'ruler'].includes(tool) ? 'crosshair' : '';
  brushRing.visible = false;
  renderDrawPanel();
  updateGizmo();
  updateHandles();
  updateModeHint();
}

export function setBrush(id) {
  state.brush = id;
  document.querySelectorAll('[data-brush]').forEach((b) => b.classList.toggle('active', b.dataset.brush === id));
  $('#flatten-opts').style.display = id === 'flatten' ? '' : 'none';
  $('#paint-opts').style.display = id === 'paint' ? '' : 'none';
  if (state.tool !== 'terrain') setTool('terrain');
  updateModeHint();
}

export function setRadius(r) {
  state.radius = Math.min(60, Math.max(1, Math.round(r * 2) / 2));
  $('#brush-radius').value = state.radius;
  $('#radius-val').textContent = state.radius;
  if (state.tool === 'terrain') updateHover();
}

export function startPlacement(presetId) {
  setTool('place');
  state.placePreset = presetId;
  document.querySelectorAll('[data-tool]').forEach((b) => b.classList.remove('active'));
  document.querySelectorAll('[data-preset]').forEach((b) => b.classList.toggle('active', b.dataset.preset === presetId));
  $('#terrain-panel').classList.add('inactive');
  const p = PRESET_BY_ID[presetId];
  app.ghost = buildObjectMesh({ id: '__ghost', preset: presetId, pos: [0, 0, 0], rotY: state.ghostRot, size: p.size }, { ghost: true });
  app.ghost.visible = false;
  scene.add(app.ghost);
  updateModeHint();
  updateHover();
}

export function cancelPlacement(backToSelect = true) {
  if (app.ghost) { scene.remove(app.ghost); app.ghost = null; }
  state.placePreset = null;
  document.querySelectorAll('[data-preset]').forEach((b) => b.classList.remove('active'));
  if (backToSelect && state.tool === 'place') setTool('select');
}

export function snapXZ(x, z) {
  if (!state.snap) return { x, z };
  return { x: Math.round(x), z: Math.round(z) };
}

export const DRAW_DEFS = {
  wall: { title: 'Тип стены', list: WALL_TYPES, key: 'wallType' }, // i18n-key
  zone: { title: 'Тип зоны', list: ZONE_KINDS, key: 'zoneKind' }, // i18n-key
  path: { title: 'Тип пути', list: PATH_KINDS, key: 'pathKind' }, // i18n-key
};
export function renderDrawPanel() {
  const panel = $('#draw-panel');
  const def = DRAW_DEFS[state.tool];
  if (!def && state.tool !== 'note') { panel.style.display = 'none'; return; }
  panel.style.display = '';
  if (state.tool === 'note') {
    $('#draw-title').textContent = tr('Заметка');
    $('#draw-options').innerHTML = '';
    $('#draw-hint').textContent = tr('Клик по земле — заметка в точке. Клик по объекту или стене — заметка привяжется к нему.');
    return;
  }
  $('#draw-title').textContent = tr(def.title);
  $('#draw-options').innerHTML = def.list.map((t) =>
    `<button class="preset-btn${state[def.key] === t.id ? ' active' : ''}" data-draw="${t.id}" title="${esc(t.description)}">` +
    `<span class="swatch" style="background:${t.color}"></span>${t.label}</button>`).join('');
  if (state.tool === 'path' && state.pathKind === 'road') {
    $('#draw-options').innerHTML += `<div class="kind-title sub-title">${tr('Покрытие')}</div>` + ROAD_SURFACES.map((t) =>
      `<button class="preset-btn${state.roadSurface === t.id ? ' active' : ''}" data-surface="${t.id}" title="${esc(tr('{description}, {width} м', t))}">` +
      `<span class="swatch" style="background:${t.color}"></span>${t.label}</button>`).join('');
  }
  $('#draw-hint').textContent = tr('ЛКМ — точка. Двойной клик или Enter — завершить, Backspace — убрать точку, Esc — отмена.') +
    (state.tool === 'zone' ? tr(' Клик по первой (зелёной) точке — замкнуть.') : '');
}

export function updateModeHint() {
  let t;
  const tool = state.tool;
  if (tool === 'terrain') t = tr('Кисть «{name}»: ЛКМ — рисовать, Shift — инверсия, [ ] — радиус', { name: BRUSHES.find((b) => b.id === state.brush).label });
  else if (tool === 'place') t = tr('Расстановка «{name}»: ЛКМ — поставить, Q/E — поворот ({rot}°), Esc — закончить', { name: PRESET_BY_ID[state.placePreset]?.label, rot: state.ghostRot });
  else if (tool === 'wall') t = tr('Стена «{name}»: ЛКМ — точки, двойной клик/Enter — готово, Esc — отмена', { name: WALL_BY_ID[state.wallType].label });
  else if (tool === 'zone') t = tr('Зона «{name}»: ЛКМ — вершины, клик по первой/Enter — замкнуть, Esc — отмена', { name: ZONE_BY_ID[state.zoneKind].label });
  else if (tool === 'path') t = tr('Путь «{name}»: ЛКМ — точки по направлению движения, Enter — готово', { name: PATH_BY_ID[state.pathKind].label + (state.pathKind === 'road' ? ', ' + SURFACE_BY_ID[state.roadSurface].label.toLowerCase() : '') });
  else if (tool === 'note') t = tr('Заметка: клик по земле или по объекту');
  else if (tool === 'ruler') t = tr('Линейка: клик — точка, двойной клик/Enter — закончить, Backspace — убрать точку, Esc — сбросить');
  else if (tool === 'scatter') t = state.scatterPresets.length
    ? tr('Разброс ({list}): ЛКМ — сажать, Shift — стирать, [ ] — радиус', { list: state.scatterPresets.map((id) => PRESET_BY_ID[id].label.toLowerCase()).join(', ') })
    : tr('Разброс: выберите слева, что сажать (деревья, кусты, камни)');
  else t = tr('Выбор: ЛКМ — выбрать, выбранное тяни мышью; Shift+рамка или Shift/Ctrl+клик — несколько; серая точка — новая вершина');
  t += app.topView ? tr(' · Вид сверху: ПКМ/СКМ — сдвиг, колесо — зум') : tr(' · ПКМ — вращать, СКМ — сдвиг, колесо — зум');
  if (app.mode2d) t = tr('2D-режим · ') + t;
  $('#mode-hint').textContent = t;
}

// ======================= Разброс =======================
export function scatterAt(x, z) {
  const touched = scatterStroke?.erase
    ? eraseDab(app.world, x, z, state.scatterRadius, state.scatterPresets)
    : scatterDab(app.world, x, z, {
      presets: state.scatterPresets, radius: state.scatterRadius, density: state.scatterDensity,
      sizeVar: state.scatterVar, avoidRoads: state.scatterAvoid, maxSlope: state.scatterSlope ? 35 : 0,
    });
  if (touched.size) {
    scatterView.rebuild(app.world, touched);
    if (scatterStroke) scatterStroke.changed = true;
  }
}

export function setScatterRadius(r) {
  state.scatterRadius = Math.min(80, Math.max(2, Math.round(r)));
  $('#scatter-radius').value = state.scatterRadius;
  $('#scatter-radius-val').textContent = state.scatterRadius;
  if (state.tool === 'scatter') updateHover();
}

export function renderScatterPanel() {
  $('#scatter-presets').innerHTML = SCATTER_PRESETS.map((p) =>
    `<button class="preset-btn${state.scatterPresets.includes(p.id) ? ' active' : ''}" data-scatter="${p.id}" title="${esc(p.description)}">` +
    `<span class="swatch" style="background:${p.color}"></span>${p.label}</button>`).join('');
  renderScatterCounts();
}

export function renderScatterCounts() {
  const el = $('#scatter-counts');
  if (!el || !app.world) return;
  const sc = app.world.scatter ?? {};
  const rows = Object.entries(sc).filter(([, l]) => l.length).map(([id, l]) =>
    `<div class="scatter-row"><span class="swatch" style="background:${PRESET_BY_ID[id]?.color}"></span>${esc(PRESET_BY_ID[id]?.label ?? id)}` +
    `<b>${l.length}</b><button data-scatter-clear="${id}" title="${tr('Удалить все')}">×</button></div>`);
  el.innerHTML = rows.length ? rows.join('') + `<div class="muted">${tr('Всего: {n}', { n: scatterCount(sc) })}</div>` : `<div class="muted">${tr('Пока ничего не посажено')}</div>`;
}

// ======================= Линейка =======================
export function updateRuler() { updateRulerInfo(ruler.update(app.world.terrain)); }
export function updateRulerInfo(m) {
  const el = $('#status-ruler');
  if (el) el.textContent = m ? summaryText(m) : '';
}
