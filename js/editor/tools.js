// Инструменты: рисование стен/зон/путей, установка объектов, кисти рельефа и разброса, линейка.

import {
  BRUSHES, PATH_BY_ID, PATH_KINDS, PRESET_BY_ID, ROAD_SURFACES, SURFACE_BY_ID, WALL_BY_ID, WALL_TYPES,
  ZONE_BY_ID, ZONE_KINDS,
} from '../catalog.js';
import { buildObjectMesh } from '../objects.js';
import { buildPath, buildWall, buildZone, disposeVisual } from '../annotations.js';
import { DITCH_EDGES } from '../contours.js';
import { r2 } from '../geom.js';
import { keepWidths, mouthAt } from '../rivers.js';
import * as io from '../io.js';
import { SCATTER_PRESETS, defaultHeightRange, eraseDab, scatterCount, scatterDab } from '../scatter.js';
import { summaryText } from '../ruler.js';
import { t as tr } from '../i18n.js';
import { app, state } from './state.js';
import { $, LAYERS, esc, minPts, toast } from './common.js';
import { brushRing, canvas, ruler, scatterView, scene } from './scene.js';
import { buildVis, findEnt, history, markDirty, nextId, rebuildVis, repaintOverlay } from './world.js';
import { isHidden, isLocked } from './groups.js';
import { pxToMeters, select, updateGizmo, updateHandles } from './selection.js';
import { pointerInside, scatterStroke, updateHover } from './input.js';
import { cview, setContourView, commitLasso, lassoByPoints, lassoOpts, renderLassoPanel } from './contours-mode.js';

// ======================= Рисование стен / зон / путей =======================
export function addDraftPoint() {
  if (!app.hit) return;
  const { x, z } = snapXZ(app.hit.x, app.hit.z);
  const p = [r2(x), r2(z)];
  if (!app.draft) {
    // клик по концу стены/пути того же вида — продолжить его, а не рисовать новый
    const end = findEndAt(state.tool, app.hit.x, app.hit.z);
    if (end) { startExtend(end.id, end.atStart); return; }
    app.draft = { type: state.tool, points: [] };
  }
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
  const ext = app.draft.extend && findEnt(app.draft.extend.id);
  if (ext) {
    // продление: превью — та же стена/путь (вид, покрытие, ширина), что и продлеваемая
    const e = { ...ext.e, id: '__draft', points: pts, closed: false };
    app.draftVis = ext.type === 'wall' ? buildWall(e, T, { ghost: true }) : buildPath(e, T, { ghost: true });
  } else if (app.draft.type === 'wall') {
    const td = WALL_BY_ID[state.wallType];
    app.draftVis = buildWall({ id: '__draft', type: td.id, points: pts, closed: false, height: td.height, thickness: td.thickness }, T, { ghost: true });
  } else if (app.draft.type === 'zone') {
    app.draftVis = buildZone({ id: '__draft', kind: state.zoneKind, polygon: pts }, T, { ghost: true });
  } else {
    app.draftVis = buildPath({ id: '__draft', kind: state.terrainLine ?? state.pathKind, surface: state.roadSurface, points: pts, closed: false }, T, { ghost: true });
  }
  scene.add(app.draftVis);
}

export function finishDraft() {
  if (!app.draft) return;
  if (app.draft.extend) { finishExtend(); return; }
  const type = app.draft.type;
  if (app.draft.points.length < minPts(type)) { toast(tr('Нужно минимум {n} точки', { n: minPts(type) }), true); return; }
  history.record();
  let e;
  if (type === 'wall') e = io.normalizeWall({ id: nextId(state.wallType), type: state.wallType, points: app.draft.points });
  else if (type === 'zone') e = io.normalizeZone({ id: nextId(`zone_${state.zoneKind}`), kind: state.zoneKind, polygon: app.draft.points });
  else e = io.normalizePath({ id: nextId(state.terrainLine ?? state.pathKind), kind: state.terrainLine ?? state.pathKind, surface: state.roadSurface, ...(state.terrainLine === 'ditch' ? state.ditch : {}), points: app.draft.points });
  if (type === 'path') snapMouth(e);
  app.world[LAYERS[type]].push(e);
  cancelDraft();
  buildVis(type, e);
  repaintOverlay();
  select(e.id);
  markDirty();
  toast(tr('Создан {id}', { id: e.id }) + (e.joins ? tr(' · впадает в {main}', { main: e.joins }) : ''), false, true);
}

/** Конец реки на другой реке — устье: точка прилипает к оси той реки, река становится её притоком. */
function snapMouth(e) {
  if (e.kind !== 'river' || e.closed) return;
  const end = e.points[e.points.length - 1];
  const m = mouthAt(app.world, e, end[0], end[1], pxToMeters(8));
  if (m) { e.points[e.points.length - 1] = [m.x, m.z]; e.joins = m.target.id; } else delete e.joins;
}

// ======================= Продление стен и путей =======================
/** Открытая стена/путь, чей конец под курсором: того же вида, что выбран для рисования. { id, atStart } или null. */
function findEndAt(tool, x, z) {
  if (tool !== 'wall' && tool !== 'path') return null;
  const tol = Math.max(0.8, pxToMeters(12));
  let best = null, bd = tol;
  for (const e of app.world[LAYERS[tool]]) {
    if (e.closed || e.points.length < 2 || isLocked(e.id) || isHidden(e.id)) continue;
    if (tool === 'wall' ? e.type !== state.wallType : e.kind !== (state.terrainLine ?? state.pathKind)) continue;
    for (const atStart of [true, false]) {
      const p = atStart ? e.points[0] : e.points[e.points.length - 1];
      const d = Math.hypot(p[0] - x, p[1] - z);
      if (d < bd) { bd = d; best = { id: e.id, atStart }; }
    }
  }
  return best;
}

/** Начать продление стены или пути id: новые точки добавляются к концу (atStart — к началу). */
export function startExtend(id, atStart = false) {
  const f = findEnt(id);
  if (!f || (f.type !== 'wall' && f.type !== 'path')) return;
  if (f.e.closed) { toast(tr('Замкнутую линию продлить нельзя — снимите «Замкнуть»'), true); return; }
  if (isLocked(id)) { toast(tr('Группа заблокирована — разблокируйте, чтобы менять'), true); return; }
  const terrainLine = f.type === 'path' && TERRAIN_LINES.includes(f.e.kind) ? f.e.kind : null;
  if (state.tool !== f.type || state.terrainLine !== terrainLine) setTool(f.type, { terrainLine });
  cancelDraft();
  const pts = f.e.points.map((p) => [...p]);
  if (atStart) pts.reverse();
  app.draft = { type: f.type, points: pts, extend: { id, atStart, base: pts.length } };
  updateDraftPreview();
  updateHandles();
  updateModeHint();
  toast(tr('Продление {id}: клики — новые точки, Enter — готово, Esc — отмена', { id }));
}

function finishExtend() {
  const { id, atStart, base } = app.draft.extend;
  const f = findEnt(id);
  const added = app.draft.points.length - base;
  if (!f || added <= 0) { cancelDraft(); setTool('select'); if (f) select(id); return; }
  history.record();
  const pts = app.draft.points.map((p) => [...p]);
  if (atStart) pts.reverse();
  const old = f.e.points;
  f.e.points = pts;
  if (f.type === 'path') {
    keepWidths(f.e, old); // у новых точек — ширина прежнего конца
    if (!atStart) snapMouth(f.e);
  }
  delete f.e.carved; // врезка была под старой линией
  cancelDraft();
  rebuildVis(id);
  repaintOverlay();
  setTool('select');
  select(id);
  markDirty();
  toast(tr('{id} продлён: точек добавлено {n}', { id, n: added }), false, true);
}

export function cancelDraft() {
  app.draft = null;
  if (app.draftVis) { disposeVisual(app.draftVis); scene.remove(app.draftVis); app.draftVis = null; }
  if (app.world) updateHandles();
}

// ======================= Инструменты =======================
/**
 * Какую панель слева показать: у каждого инструмента своя; «Объекты» и «Мир» — панели при инструменте «Выбор».
 * Подсвечивается кнопка панели в полосе слева.
 */
export function showPanel(panel) {
  state.panel = panel;
  for (const s of document.querySelectorAll('[data-panel-for]')) s.hidden = !s.dataset.panelFor.split(' ').includes(panel);
  for (const b of document.querySelectorAll('.rail-btn')) b.classList.toggle('active', (b.dataset.tool ?? b.dataset.panel) === panel);
  $('#left-scroll').scrollTop = 0;
}

/** Панель «Объекты» или «Мир» из полосы слева (инструмент — «Выбор»). */
export function openPanel(panel) {
  if (state.tool === 'place' && panel === 'objects') return;
  setTool('select', { panel });
}

export function setTool(tool, { panel, terrainLine = null } = {}) {
  if (tool !== 'terrain') commitLasso();
  if (app.draft && (tool !== app.draft.type || terrainLine !== state.terrainLine)) {
    if (app.draft.points.length >= minPts(app.draft.type)) finishDraft(); else cancelDraft();
  }
  if (tool !== 'place') cancelPlacement(false);
  if (tool !== 'ruler' && state.tool === 'ruler') { ruler.clear(); updateRulerInfo(null); }
  state.tool = tool;
  state.terrainLine = terrainLine;
  showPanel(terrainLine ? 'terrain' : panel ?? (tool === 'place' ? 'objects' : tool));
  $('#brush-options').hidden = !!terrainLine;
  $('#terrain-line-options').hidden = !terrainLine;
  for (const b of document.querySelectorAll('[data-terrain-line]')) b.classList.toggle('active', b.dataset.terrainLine === terrainLine);
  for (const b of document.querySelectorAll('[data-brush]')) b.classList.toggle('active', !terrainLine && b.dataset.brush === state.brush);
  canvas.style.cursor = ['wall', 'zone', 'path', 'note', 'place', 'ruler'].includes(tool) ||
    (tool === 'terrain' && (state.brush === 'lasso' || (state.brush === 'detail' && state.detailShape === 'box'))) ? 'crosshair' : '';
  brushRing.visible = false;
  renderDrawPanel();
  updateGizmo();
  updateHandles();
  updateModeHint();
}

export function setBrush(id) {
  if (id !== 'lasso') commitLasso();
  state.brush = id;
  document.querySelectorAll('[data-brush]').forEach((b) => b.classList.toggle('active', b.dataset.brush === id));
  $('#flatten-opts').style.display = id === 'flatten' ? '' : 'none';
  $('#paint-opts').style.display = id === 'paint' ? '' : 'none';
  $('#lasso-opts').style.display = id === 'lasso' ? '' : 'none';
  $('#detail-opts').style.display = id === 'detail' ? '' : 'none';
  $('#terrain-panel').classList.toggle('lasso', id === 'lasso');
  if (state.tool === 'terrain') canvas.style.cursor = id === 'lasso' || (id === 'detail' && state.detailShape === 'box') ? 'crosshair' : '';
  if (id === 'lasso') { if (!cview.on) setContourView(true); renderLassoPanel(); }
  if (state.tool !== 'terrain') setTool('terrain');
  updateModeHint();
}

/** Кисть «Детализация»: 1 | 0.5 — закреплять шаг сетки, 'coarse' — огрублять. */
export function setDetailMode(mode) {
  state.detail = mode === 'coarse' || mode === 0.5 ? mode : 1;
  document.querySelectorAll('#detail-mode [data-detail]').forEach((b) => b.classList.toggle('active', b.dataset.detail === String(state.detail)));
  updateModeHint();
}

/** «Детализация» кистью ('brush') или рамкой ('box'). */
export function setDetailShape(shape) {
  state.detailShape = shape === 'box' ? 'box' : 'brush';
  document.querySelectorAll('#detail-shape [data-shape]').forEach((b) => b.classList.toggle('active', b.dataset.shape === state.detailShape));
  if (state.tool === 'terrain' && state.brush === 'detail') canvas.style.cursor = state.detailShape === 'box' ? 'crosshair' : '';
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
  document.querySelectorAll('[data-preset]').forEach((b) => b.classList.toggle('active', b.dataset.preset === presetId));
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
  // после расстановки панель «Объекты» остаётся — можно сразу взять следующий предмет
  if (backToSelect && state.tool === 'place') setTool('select', { panel: 'objects' });
}

export function snapXZ(x, z) {
  if (!state.snap) return { x, z };
  return { x: Math.round(x), z: Math.round(z) };
}

export const TERRAIN_LINES = ['ditch', 'river'];
export const DRAW_DEFS = {
  wall: { title: 'Тип стены', list: WALL_TYPES, key: 'wallType' }, // i18n-key
  zone: { title: 'Тип зоны', list: ZONE_KINDS, key: 'zoneKind' }, // i18n-key
  path: { title: 'Тип пути', list: PATH_KINDS.filter(t => !TERRAIN_LINES.includes(t.id)), key: 'pathKind' }, // i18n-key
};
function terrainLineHint() {
  return state.terrainLine === 'river'
    ? tr('Река: ставьте точки по течению. Enter — завершить. Для создания русла нажмите «Врезать в рельеф» в свойствах.')
    : tr('Канава: ставьте точки вдоль выемки. Enter — вырыть, Esc — отменить.');
}

function renderTerrainLine() {
  const container = $('#terrain-line-options');
  container.replaceChildren();
  if (state.terrainLine === 'ditch') {
    const d = state.ditch;
    container.insertAdjacentHTML('beforeend', `<div class="ditch-options">
      <label>${tr('Ширина, м')}<input data-ditch="width" type="number" min="1" step="0.5" value="${d.width}"></label>
      <label>${tr('Глубина, м')}<input data-ditch="depth" type="number" min="0.01" step="0.01" value="${d.depth}"></label>
      <label>${tr('Ширина дна, м')}<input data-ditch="bottomWidth" type="number" min="0" step="0.5" value="${d.bottomWidth}"></label>
      <label>${tr('Тип края')}<select data-ditch="edge">${DITCH_EDGES.map(t => `<option value="${t.id}">${esc(t.label)}</option>`).join('')}</select></label>
    </div>`);
    const panel = $('.ditch-options');
    panel.querySelector('select').value = d.edge;
    panel.onchange = ({ target }) => {
      const key = target.dataset.ditch;
      const v = key === 'edge' ? target.value : target.valueAsNumber;
      Object.assign(d, io.ditchSettings({ ...d, [key]: Number.isNaN(v) ? d[key] : v }));
      for (const el of panel.querySelectorAll('[data-ditch]')) el.value = d[el.dataset.ditch];
    };
  }
  container.insertAdjacentHTML('beforeend', `<div class="hint">${esc(terrainLineHint())}</div>`);
}

export function renderDrawPanel() {
  if (state.terrainLine) return renderTerrainLine();
  const def = DRAW_DEFS[state.tool];
  if (!def && state.tool !== 'note' && state.tool !== 'ruler') return;
  if (state.tool === 'ruler') {
    $('#draw-title').textContent = tr('Линейка');
    $('#draw-options').innerHTML = '';
    $('#draw-hint').textContent = tr('Клики — точки ломаной; на каждом отрезке — длина, азимут и перепад высот, в углах — углы поворота. Двойной клик или Enter — закончить, Esc — сбросить.');
    return;
  }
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
  if (app.playtest) {
    t = app.mode2d
      ? tr('Прогулка (вид сверху): WASD — идти (W — север), Shift — бег, Пробел — прыжок, колесо — зум, R — на старт, Esc — выход')
      : tr('Прогулка: WASD — идти, Shift — бег, Пробел — прыжок, мышь — обзор (клик — захватить), C — вид, R — на старт, Esc — выход');
  } else if (app.draft?.extend) t = tr('Продление {id}: ЛКМ — новые точки, Enter/двойной клик — готово, Backspace — убрать точку, Esc — отмена', { id: app.draft.extend.id });
  else if (tool === 'terrain' && lassoByPoints()) t = tr('Горизонтали по точкам: ЛКМ — точка, щелчок по первой / Enter / двойной щелчок — замкнуть, Backspace — убрать точку, Esc — отмена');
  else if (tool === 'terrain' && state.brush === 'lasso' && lassoOpts.mode === 'points') t = tr('Горизонтали по точкам: щёлкайте по контуру области (зажимать не нужно); 7 — обводка от руки, H — горизонтали');
  else if (tool === 'terrain' && state.brush === 'lasso') t = tr('Горизонтали: обведите область и задайте высоту в окне. Щелчок по горизонтали — правка, 7 — по точкам, H — горизонтали');
  else if (tool === 'terrain' && state.brush === 'detail') {
    const step = state.detail === 'coarse' ? tr('4 м (огрубить)') : state.detail === 0.5 ? tr('0,5 м') : tr('1 м');
    t = state.detailShape === 'box'
      ? tr('Детализация рамкой: протяните рамку — в ней шаг {step}, Shift — огрубить, Esc — отмена, 8 — кистью', { step })
      : tr('Детализация: ЛКМ — закрепить шаг {step} под кистью, Shift — огрубить, [ ] — радиус, 8 — рамкой', { step });
  }
  else if (tool === 'terrain') t = tr('Кисть «{name}»: ЛКМ — рисовать, Shift — инверсия, [ ] — радиус', { name: BRUSHES.find((b) => b.id === state.brush).label });
  else if (tool === 'place') t = tr('Расстановка «{name}»: ЛКМ — поставить, Q/E — поворот ({rot}°), Esc — закончить', { name: PRESET_BY_ID[state.placePreset]?.label, rot: state.ghostRot });
  else if (tool === 'wall') t = tr('Стена «{name}»: ЛКМ — точки, двойной клик/Enter — готово, Esc — отмена', { name: WALL_BY_ID[state.wallType].label });
  else if (tool === 'zone') t = tr('Зона «{name}»: ЛКМ — вершины, клик по первой/Enter — замкнуть, Esc — отмена', { name: ZONE_BY_ID[state.zoneKind].label });
  else if (state.terrainLine) t = terrainLineHint();
  else if (tool === 'path') t = tr('Путь «{name}»: ЛКМ — точки по направлению движения, Enter — готово', { name: PATH_BY_ID[state.pathKind].label + (state.pathKind === 'road' ? ', ' + SURFACE_BY_ID[state.roadSurface].label.toLowerCase() : '') });
  else if (tool === 'note') t = tr('Заметка: клик по земле или по объекту');
  else if (tool === 'ruler') t = tr('Линейка: клик — точка, двойной клик/Enter — закончить, Backspace — убрать точку, Esc — сбросить');
  else if (tool === 'scatter') t = state.scatterPresets.length
    ? tr('Разброс ({list}): ЛКМ — сажать, Shift — стирать, [ ] — радиус', { list: state.scatterPresets.map((id) => PRESET_BY_ID[id].label.toLowerCase()).join(', ') })
    : tr('Разброс: выберите слева, что сажать (деревья, кусты, камни)');
  else t = tr('Выбор: ЛКМ — выбрать, выбранное тяни мышью; Shift+рамка или Shift/Ctrl+клик — несколько; серая точка — новая вершина');
  if (!app.playtest) t += app.topView ? tr(' · Вид сверху: ПКМ/СКМ — сдвиг, колесо — зум') : tr(' · ПКМ — вращать, СКМ — сдвиг, колесо — зум');
  if (app.mode2d) t = tr('2D-режим · ') + t;
  $('#mode-hint').textContent = t;
  $('#mode-hint').title = t; // подсказка в одну строку, целиком — при наведении
}

// ======================= Разброс =======================
export function scatterAt(x, z) {
  const touched = scatterStroke?.erase
    ? eraseDab(app.world, x, z, state.scatterRadius, state.scatterPresets)
    : scatterDab(app.world, x, z, {
      presets: state.scatterPresets, radius: state.scatterRadius, density: state.scatterDensity,
      heights: Object.fromEntries(state.scatterPresets.map((id) => [id, scatterHeightRange(id)])),
      avoidRoads: state.scatterAvoid, maxSlope: state.scatterSlope ? 35 : 0,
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

// диапазоны высот разброса запоминаются в браузере
const SCATTER_HEIGHTS_KEY = 'protolevel.scatter-heights.v1';
try { Object.assign(state.scatterHeights, JSON.parse(localStorage.getItem(SCATTER_HEIGHTS_KEY) ?? '{}')); } catch { /* по умолчанию */ }

/** Высота экземпляров пресета [мин, макс] в метрах: заданная пользователем или высота пресета ±25 %. */
export function scatterHeightRange(id) {
  const r = state.scatterHeights[id];
  return Array.isArray(r) && r.length === 2 && r.every((v) => Number.isFinite(v) && v > 0) ? r : defaultHeightRange(id);
}

export function setScatterHeight(id, which, value) {
  const r = [...scatterHeightRange(id)];
  r[which] = Math.min(200, Math.max(0.1, Math.round(value * 10) / 10));
  if (r[0] > r[1]) r[1 - which] = r[which]; // мин не больше макс
  state.scatterHeights[id] = r;
  try { localStorage.setItem(SCATTER_HEIGHTS_KEY, JSON.stringify(state.scatterHeights)); } catch { /* только на сессию */ }
  renderScatterHeights();
}

export function renderScatterPanel() {
  $('#scatter-presets').innerHTML = SCATTER_PRESETS.map((p) =>
    `<button class="preset-btn${state.scatterPresets.includes(p.id) ? ' active' : ''}" data-scatter="${p.id}" title="${esc(p.description)}">` +
    `<span class="swatch" style="background:${p.color}"></span>${p.label}</button>`).join('');
  renderScatterHeights();
  renderScatterCounts();
}

/** Высота от/до для каждого выбранного вида разброса. */
export function renderScatterHeights() {
  const el = $('#scatter-heights');
  if (!state.scatterPresets.length) { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="kind-title sub-title">${tr('Высота, м')}</div>` + state.scatterPresets.map((id) => {
    const p = PRESET_BY_ID[id];
    const [lo, hi] = scatterHeightRange(id);
    return `<div class="sh-row" title="${esc(tr('Каждый новый экземпляр получает случайную высоту в этих пределах (у пресета {h} м)', { h: p.size[1] }))}">` +
      `<span class="swatch" style="background:${p.color}"></span><span class="sh-name">${esc(p.label)}</span>` +
      `<input type="number" data-sh="${id}" data-which="0" value="${lo}" min="0.1" step="0.1" aria-label="${esc(tr('от'))}">` +
      `<span>–</span><input type="number" data-sh="${id}" data-which="1" value="${hi}" min="0.1" step="0.1" aria-label="${esc(tr('до'))}"></div>`;
  }).join('') + `<button class="mini" id="scatter-heights-reset" title="${esc(tr('Вернуть высоты пресетов ±25 %'))}">${tr('Сбросить')}</button>`;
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
