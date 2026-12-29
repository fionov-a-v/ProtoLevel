// Горизонтали в редакторе: показ изолиний рельефа (H), лассо (кисть рельефа «Лассо»), пересчёт рельефа
// при любой правке горизонталей, промежуточные горизонтали между двумя выбранными.
// Логика рельефа — в js/contours.js; горизонтали — сущности мира (world.contours, тип 'contour').

import * as THREE from 'three';
import {
  PROFILES, SIDES, TRANSITIONS, TRANSITION_BY_ID, adjacentPair, applyContours, autoStep, buildForest,
  intermediateContours, isolineSegments, normalizeContour, simplifyClosed,
} from '../contours.js';
import { polygonArea, pointInPolygon, r1, r2 } from '../geom.js';
import { t as tr, tn } from '../i18n.js';
import { app } from './state.js';
import { $, esc, toast } from './common.js';
import { scene } from './scene.js';
import { history, markDirty, nextId, rebuildDraped, rebuildVis } from './world.js';
import { isHidden, applyGroupVisibility } from './groups.js';
import { pickContour, pxToMeters, select, selectMany } from './selection.js';
import { renderSceneList } from './scene-list.js';
import { setTool, updateModeHint } from './tools.js';

export const CONTOUR_COLOR = '#ff9f43';
const KEY = 'protolevel.contours.v1';
export const cview = { on: false, step: 'auto' };
export const lassoOpts = { transition: 'smooth', width: 6, side: 'out', mode: 'free' }; // mode: free — от руки, points — по точкам
try {
  const s = JSON.parse(localStorage.getItem(KEY) ?? '{}');
  cview.on = !!s.on;
  if (s.step === 'auto' || [0.5, 1, 2, 5, 10, 20].includes(s.step)) cview.step = s.step;
  if (TRANSITION_BY_ID[s.lasso?.transition] && s.lasso.transition !== 'neighbor') lassoOpts.transition = s.lasso.transition;
  if (Number.isFinite(s.lasso?.width)) lassoOpts.width = Math.max(0, s.lasso.width);
  if (s.lasso?.side === 'in') lassoOpts.side = 'in';
  if (s.lasso?.mode === 'points') lassoOpts.mode = 'points';
} catch { /* по умолчанию */ }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ ...cview, lasso: lassoOpts })); } catch { /* только на сессию */ } };

// ======================= Пересчёт рельефа =======================
let applied = [];      // горизонтали, по которым сейчас посчитан рельеф
let drapePending = false;

/** Запомнить текущие горизонтали как уже применённые (после undo, загрузки мира, правки высот). */
export function resetContourCache() {
  applied = structuredClone(app.world?.contours ?? []);
  cancelLasso();
}

/** Пересчитать рельеф под изменившимися горизонталями (вызывается из markDirty). live — во время перетаскивания. */
export function syncContours({ live = false } = {}) {
  const w = app.world;
  if (!w) return false;
  w.contours ??= [];
  const changed = applyContours(w.terrain, applied, w.contours); // сетку рельефа обновляет сама
  applied = structuredClone(w.contours);
  if (live) {
    if (changed) { drapePending = true; for (const c of w.contours) rebuildVis(c.id); }
    return !!changed;
  }
  if (changed || drapePending) { drapePending = false; rebuildDraped(); }
  return !!changed;
}

let liveTimer = null;
/** Пересчёт во время перетаскивания горизонтали — не чаще ~10 раз в секунду. */
export function scheduleContourSync() {
  if (liveTimer) return;
  liveTimer = setTimeout(() => { liveTimer = null; syncContours({ live: true }); }, 90);
}

// ======================= Показ горизонталей =======================
const isoGroup = new THREE.Group();
isoGroup.name = 'isolines';
isoGroup.visible = false;
scene.add(isoGroup);
const isoMats = {
  minor: new THREE.LineBasicMaterial({ color: 0x2b1d0e, transparent: true, opacity: 0.42, depthWrite: false }),
  major: new THREE.LineBasicMaterial({ color: 0x1e1306, transparent: true, opacity: 0.85, depthWrite: false }),
};
let iso = { T: null, ver: -1, step: null, time: 0 };

/** Шаг изолиний сейчас, м. */
export function contourStep(T = app.world?.terrain) {
  if (cview.step !== 'auto') return cview.step;
  const st = T.stats();
  return autoStep(st.max - st.min);
}

/** Каждый кадр: изолинии рельефа в 3D (перестраиваются, когда меняется рельеф, но не чаще 4 раз в секунду). */
export function updateIsolines() {
  const T = app.world?.terrain;
  isoGroup.visible = cview.on && !app.mode2d && !!T && !app.playtest;
  if (!isoGroup.visible) return;
  const now = performance.now();
  if (iso.T === T && iso.ver === T.version && iso.step === cview.step) return;
  if (iso.T === T && iso.step === cview.step && now - iso.time < 250) return;
  iso = { T, ver: T.version, step: cview.step, time: now };
  const segs = isolineSegments(T, contourStep(T));
  const lift = 0.08 + T.cell * 0.04;
  isoGroup.clear();
  for (const k of ['minor', 'major']) {
    const s = segs[k];
    if (!s.length) continue;
    const pos = new Float32Array(s.length);
    for (let i = 0; i < s.length; i += 3) { pos[i] = s[i]; pos[i + 1] = s[i + 2] + lift; pos[i + 2] = -s[i + 1]; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const line = new THREE.LineSegments(g, isoMats[k]);
    line.frustumCulled = false;
    line.renderOrder = 2;
    isoGroup.add(line);
  }
  for (const old of isoGroup.userData.geoms ?? []) old.dispose();
  isoGroup.userData.geoms = isoGroup.children.map((c) => c.geometry);
}

/** Включить или выключить показ горизонталей (изолинии рельефа и горизонтали-контуры). */
export function setContourView(on) {
  cview.on = !!on;
  save();
  $('#opt-contours').checked = cview.on;
  $('#contour-show').checked = cview.on;
  applyGroupVisibility(); // горизонтали видны и выбираются только в этом режиме
  renderSceneList();
  updateModeHint();
}

export function setContourStep(v) {
  cview.step = v === 'auto' ? 'auto' : +v;
  save();
  $('#contour-step').value = String(cview.step);
}

// ======================= Лассо =======================
let lasso = null;       // { pts, mode, cursor? } — обводка: от руки (пока зажата кнопка) или по точкам (щелчками)
const dialog = $('#dlg-lasso');
let pending = null; // черновик вне мира и истории до явного применения
const lassoLine = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true }));
lassoLine.renderOrder = 20;
lassoLine.frustumCulled = false;
lassoLine.visible = false;
scene.add(lassoLine);

export const lassoActive = () => !!lasso;


/** Точки линии предпросмотра: по точкам — с «резинкой» до курсора и замыканием на первую. */
function lassoPreview() {
  if (pending) return [...pending, pending[0]];
  if (lasso.mode !== 'points') return lasso.pts;
  const pts = lasso.cursor ? [...lasso.pts, lasso.cursor] : [...lasso.pts];
  if (pts.length >= 3) pts.push(lasso.pts[0]);
  return pts;
}

function updateLassoLine() {
  lassoLine.visible = !!(lasso || pending) && !app.mode2d;
  if (!lassoLine.visible) return;
  const T = app.world.terrain;
  const pts = lassoPreview();
  const pos = new Float32Array(pts.length * 3);
  pts.forEach(([x, z], i) => { pos[i * 3] = x; pos[i * 3 + 1] = T.heightAt(x, z) + 0.4; pos[i * 3 + 2] = -z; });
  lassoLine.geometry.dispose();
  lassoLine.geometry = new THREE.BufferGeometry();
  lassoLine.geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
}

/** Курсор над первой точкой обводки по точкам — щелчок замкнёт контур. */
function nearFirst(x, z) {
  return lasso?.mode === 'points' && lasso.pts.length >= 3 && Math.hypot(x - lasso.pts[0][0], z - lasso.pts[0][1]) <= pxToMeters(10);
}

/** ЛКМ по земле кистью «Лассо». true — нужен захват указателя (обводка от руки). */
function editContourAt(p, inside) {
  const id = pickContour(p, inside);
  if (!id) return false;
  setTool('select');
  select(id);
  return true;
}

export function startLasso() {
  if (!app.hit) return false;
  const p = [r2(app.hit.x), r2(app.hit.z)];
  if (lasso?.mode === 'points') {
    if (nearFirst(...p)) { finishLasso(); return false; }
    const [lx, lz] = lasso.pts[lasso.pts.length - 1];
    if (Math.hypot(p[0] - lx, p[1] - lz) > pxToMeters(3)) lasso.pts.push(p); // второй щелчок двойного — не точка
    lasso.cursor = p;
    updateLassoLine();
    updateModeHint();
    return false;
  }
  if (lassoOpts.mode === 'points' && editContourAt(p, false)) return false;
  lasso = { pts: [p], mode: lassoOpts.mode, cursor: p };
  updateLassoLine();
  updateModeHint();
  return lasso.mode === 'free';
}

/** Отпускание кнопки: обводка от руки на этом заканчивается. */
export function lassoUp() {
  if (lasso?.mode !== 'free') return;
  if (lasso.pts.length < 3) {
    lasso = null; updateLassoLine(); updateModeHint();
    if (app.hit && editContourAt([app.hit.x, app.hit.z], true)) return;
    toast(tr('Ведите мышью с зажатой кнопкой — или переключите обводку на «По точкам»'), true);
    return;
  }
  finishLasso();
}

/** Двойной щелчок замыкает обводку по точкам. true — обработано. */
export function lassoDblClick() {
  if (lasso?.mode !== 'points') return false;
  if (lasso.pts.length >= 3) finishLasso();
  return true;
}

/** Обводка в процессе — отменить (смена инструмента). */
function dropLassoDraw() {
  if (!lasso) return;
  lasso = null;
  updateLassoLine();
  updateModeHint();
}

/** Сейчас идёт обводка по точкам (для подсказки внизу). */
export const lassoByPoints = () => lasso?.mode === 'points';

export function lassoMove() {
  if (!lasso || !app.hit) return;
  if (lasso.mode === 'points') {
    lasso.cursor = nearFirst(app.hit.x, app.hit.z) ? lasso.pts[0] : [app.hit.x, app.hit.z]; // у первой — «прилипает»
    updateLassoLine();
    return;
  }
  const [lx, lz] = lasso.pts[lasso.pts.length - 1];
  if (Math.hypot(app.hit.x - lx, app.hit.z - lz) >= Math.max(0.2, pxToMeters(4))) {
    lasso.pts.push([app.hit.x, app.hit.z]);
    updateLassoLine();
  }
}

/** Высоты рельефа внутри контура: { min, max, mean }. */
function heightsInside(poly) {
  const T = app.world.terrain;
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const [x, z] of poly) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  const step = Math.max(T.cell, Math.max(x1 - x0, z1 - z0) / 120);
  let min = Infinity, max = -Infinity, sum = 0, n = 0;
  for (let z = z0; z <= z1; z += step) {
    for (let x = x0; x <= x1; x += step) {
      if (!pointInPolygon([x, z], poly)) continue;
      const h = T.heightAt(x, z);
      min = Math.min(min, h); max = Math.max(max, h); sum += h; n++;
    }
  }
  if (!n) { const h = T.heightAt(poly[0][0], poly[0][1]); return { min: h, max: h, mean: h }; }
  return { min, max, mean: sum / n };
}

export function finishLasso() {
  const pts = lasso?.pts, mode = lasso?.mode;
  lasso = null;
  updateLassoLine();
  updateModeHint();
  if (!pts || pts.length < 3) return;
  // точки, поставленные щелчками, — как есть; обводку от руки упрощаем
  const poly = mode === 'points' ? pts.map(([x, z]) => [r2(x), r2(z)]) : simplifyClosed(pts, Math.max(0.2, pxToMeters(2))).map(([x, z]) => [r2(x), r2(z)]);
  if (poly.length < 3 || polygonArea(poly) < 2) { toast(tr('Контур слишком маленький — обведите область побольше'), true); return; }
  pending = poly;
  updateLassoLine();
  const st = heightsInside(poly);
  $('#lasso-id').textContent = nextId('contour');
  $('#lasso-range').textContent = tr('Высоты внутри контура: {min}…{max} м · площадь {a} м²', { min: r1(st.min), max: r1(st.max), a: Math.round(polygonArea(poly)) });
  const field = $('#lasso-level');
  field.value = r2(app.world.terrain.heightAt(...pts[0]));
  field.max = app.world.terrain.maxHeight;
  field.placeholder = tr('Без изменений');
  renderLassoPanel();
  dialog.showModal();
  field.focus();
  field.select();
}

function applyLasso() {
  const field = $('#lasso-level');
  if (!pending || !field.reportValidity()) return;
  const c = normalizeContour({
    id: nextId('contour'), level: field.valueAsNumber, points: pending,
    transition: lassoOpts.transition, width: lassoOpts.width, side: lassoOpts.side,
  });
  cancelLasso();
  history.record();
  app.world.contours.push(c);
  if (!cview.on) setContourView(true);
  rebuildVis(c.id);
  markDirty();
  renderSceneList();
  toast(tr('Горизонталь {id}: {h} м. Контур и уровень правятся инструментом «Выбор» (V).', { id: c.id, h: c.level }), false, true);
}

export function cancelLasso() {
  pending = null;
  if (dialog.open) dialog.close();
  updateLassoLine();
}

export function commitLasso() {
  dropLassoDraw();
  if (pending) cancelLasso();
}

/** Enter/Esc для лассо. true — клавиша обработана. */
export function lassoKey(code) {
  if (lasso && code === 'Escape') { dropLassoDraw(); return true; }
  if (lasso?.mode === 'points') {
    if (code === 'Enter' || code === 'NumpadEnter') { if (lasso.pts.length >= 3) finishLasso(); return true; }
    if (code === 'Backspace') {
      lasso.pts.pop();
      if (!lasso.pts.length) dropLassoDraw(); else updateLassoLine();
      return true;
    }
  }
  return false;
}

/** Панель лассо (часть панели «Рельеф»). */
export function renderLassoPanel() {
  document.querySelectorAll('#lasso-mode [data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === lassoOpts.mode));
  $('#lasso-hint').textContent = lassoOpts.mode === 'points'
    ? tr('Щёлкайте по точкам контура; замкнуть — щелчок по первой точке, Enter или двойной щелчок. Затем задайте уровень и переход.')
    : tr('Обведите область или щёлкните по готовой горизонтали, чтобы изменить её.');
  $('#lasso-transition').value = lassoOpts.transition;
  $('#lasso-width').value = lassoOpts.width;
  $('#lasso-side').value = lassoOpts.side;
  $('#lasso-width').disabled = $('#lasso-side').disabled = lassoOpts.transition === 'cliff';
}

/** Обводка от руки или по точкам. Начатая обводка сбрасывается. */
export function setLassoMode(mode) {
  lassoOpts.mode = mode === 'points' ? 'points' : 'free';
  save();
  dropLassoDraw();
  renderLassoPanel();
  updateModeHint();
}

function lassoParam(field, value) {
  lassoOpts[field] = value;
  save();
  renderLassoPanel();
}

// ======================= Промежуточные горизонтали =======================
/** Блок инспектора для двух выбранных горизонталей. */
export function intermediatesHtml(ents) {
  if (ents.length !== 2 || ents.some((f) => f.type !== 'contour')) return '';
  const pair = adjacentPair(app.world.contours, ents[0].e.id, ents[1].e.id);
  if (!pair) {
    return `<div class="sub-title kind-title">${tr('Промежуточные горизонтали')}</div>` +
      `<div class="hint">${tr('Нужны две соседние горизонтали: одна внутри другой, без других между ними.')}</div>`;
  }
  const dh = Math.abs(pair.inner.level - pair.outer.level);
  return `<div class="sub-title kind-title">${tr('Промежуточные горизонтали')}</div>
    <div class="hint">${esc(tr('Между {a} ({ha} м) и {b} ({hb} м): форма плавно переходит от внешней к внутренней.', { a: pair.outer.id, ha: pair.outer.level, b: pair.inner.id, hb: pair.inner.level }))}</div>
    <div class="pt-grid">
      <label>${tr('Сколько')}<input type="number" id="mid-count" min="1" max="50" step="1" value="${Math.max(1, Math.min(9, Math.round(dh) - 1))}"></label>
      <label>${tr('Шаг, м')}<input type="number" id="mid-step" min="0.1" step="0.5"></label>
    </div>
    <label>${tr('Распределение')}<select id="mid-profile">${PROFILES.map((p) => `<option value="${p.id}" title="${esc(p.description)}">${esc(p.label)}</option>`).join('')}</select></label>
    <div class="hint" id="mid-profile-hint"></div>
    <div class="btns"><button id="mid-make" class="accent">${tr('Создать')}</button></div>`;
}

/** Обработчики блока промежуточных горизонталей (после renderMultiInspector). */
export function bindIntermediates(ents) {
  const count = $('#mid-count');
  if (!count) return;
  const pair = adjacentPair(app.world.contours, ents[0].e.id, ents[1].e.id);
  const dh = Math.abs(pair.inner.level - pair.outer.level);
  const stepEl = $('#mid-step'), prof = $('#mid-profile');
  const syncStep = () => { stepEl.value = r2(dh / (Math.max(1, +count.value || 1) + 1)); };
  const showHint = () => { $('#mid-profile-hint').textContent = PROFILES.find((p) => p.id === prof.value)?.description ?? ''; };
  syncStep(); showHint();
  count.addEventListener('input', syncStep);
  stepEl.addEventListener('change', () => {
    const s = parseFloat(stepEl.value);
    if (s > 0) count.value = Math.max(1, Math.min(50, Math.round(dh / s) - 1));
    syncStep();
  });
  prof.addEventListener('change', showHint);
  $('#mid-make').addEventListener('click', () => createIntermediates(pair, Math.max(1, Math.min(50, Math.round(+count.value || 1))), prof.value));
}

function createIntermediates(pair, count, profile) {
  if (Math.abs(pair.outer.level - pair.inner.level) < 0.01) { toast(tr('У горизонталей одинаковый уровень — промежуточным неоткуда взяться'), true); return; }
  const mids = intermediateContours(pair.outer, pair.inner, count, profile);
  if (!mids.length) { toast(tr('Не удалось построить промежуточные горизонтали'), true); return; }
  history.record();
  const list = app.world.contours;
  const made = [];
  for (const m of mids) {
    const c = normalizeContour({ id: nextId('contour'), level: r2(m.level), points: m.points, transition: 'neighbor', ...(pair.outer.group ? { group: pair.outer.group } : {}) });
    list.splice(list.indexOf(pair.outer) + 1 + made.length, 0, c);
    made.push(c);
  }
  pair.inner.transition = 'neighbor'; // склон от внутренней до ближайшей промежуточной
  for (const c of [...made, pair.inner]) rebuildVis(c.id);
  syncContours();
  selectMany(made.map((c) => c.id));
  renderSceneList();
  markDirty();
  toast(tr('Создано: {n} · шаг {s} м. Их контуры можно двигать — склон пересчитается.', {
    n: tn(made.length, 'промежуточная горизонталь', 'промежуточные горизонтали', 'промежуточных горизонталей'),
    s: r2(Math.abs(pair.inner.level - pair.outer.level) / (count + 1)),
  }), false, true);
}

/** Сводка о горизонтали для инспектора: вложенность и площадь. */
export function contourInfo(e) {
  const n = buildForest(app.world.contours).byId.get(e.id);
  const parts = [tr('площадь {a} м²', { a: Math.round(polygonArea(e.points)) })];
  if (n?.parent) parts.push(tr('внутри {id} ({h} м)', { id: n.parent.c.id, h: n.parent.c.level }));
  if (n?.children.length) parts.push(tr('внутри неё: {ids}', { ids: n.children.map((k) => k.c.id).join(', ') }));
  if (e.transition === 'neighbor' && !n?.parent) parts.push(tr('внешней горизонтали нет — переход как «Плавный»'));
  return parts.join(' · ');
}

// ======================= 2D-вид =======================
/** Горизонтали и обводка лассо на 2D-виде. */
export function drawContours2D(ctx, X, Y) {
  const w = app.world;
  if (cview.on) {
    ctx.save();
    ctx.lineJoin = 'round';
    for (const c of w.contours) {
      if (c.points.length < 3 || isHidden(c.id)) continue;
      ctx.beginPath();
      c.points.forEach(([x, z], i) => (i ? ctx.lineTo(X(x), Y(z)) : ctx.moveTo(X(x), Y(z))));
      ctx.closePath();
      ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.lineWidth = 4.5; ctx.stroke();
      ctx.strokeStyle = CONTOUR_COLOR; ctx.lineWidth = 2.5; ctx.stroke(); // подпись уровня — DOM-меткой (как в 3D)
    }
    ctx.restore();
  }
  if (lasso || pending) {
    ctx.save();
    ctx.beginPath();
    lassoPreview().forEach(([x, z], i) => (i ? ctx.lineTo(X(x), Y(z)) : ctx.moveTo(X(x), Y(z))));
    ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 4; ctx.stroke();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.setLineDash([5, 4]); ctx.stroke(); ctx.setLineDash([]);
    if (lasso?.mode === 'points') {
      lasso.pts.forEach(([x, z], i) => {
        const big = i === 0 && lasso.pts.length >= 3;
        const hot = big && lasso.cursor === lasso.pts[0];
        ctx.beginPath(); ctx.arc(X(x), Y(z), hot ? 7 : big ? 5.5 : 3.5, 0, Math.PI * 2);
        ctx.fillStyle = hot ? CONTOUR_COLOR : '#fff'; ctx.fill();
        ctx.lineWidth = 1.5; ctx.strokeStyle = '#000'; ctx.stroke();
      });
    }
    ctx.restore();
  }
}

/** Шаг изолиний для 2D-отмывки: свой, если режим горизонталей включён и шаг задан. */
export const contourStep2D = () => (cview.on && cview.step !== 'auto' ? cview.step : null);

// ======================= Панель =======================
export function initContoursUi() {
  $('#lasso-transition').innerHTML = TRANSITIONS.filter((t) => t.id !== 'neighbor')
    .map((t) => `<option value="${t.id}" title="${esc(t.description)}">${esc(t.label)}</option>`).join('');
  $('#lasso-side').innerHTML = SIDES.map((s) => `<option value="${s.id}" title="${esc(s.description)}">${esc(s.label)}</option>`).join('');
  $('#lasso-transition').addEventListener('change', (e) => lassoParam('transition', e.target.value));
  $('#lasso-side').addEventListener('change', (e) => lassoParam('side', e.target.value));
  $('#lasso-width').addEventListener('change', (e) => {
    const v = parseFloat(e.target.value);
    lassoParam('width', Number.isFinite(v) ? Math.min(200, Math.max(0, r2(v))) : lassoOpts.width);
  });
  dialog.addEventListener('cancel', cancelLasso);
  dialog.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
      e.preventDefault();
      e.target.blur();
      applyLasso();
    }
  });
  document.querySelectorAll('#lasso-mode [data-mode]').forEach((b) => b.addEventListener('click', () => setLassoMode(b.dataset.mode)));
  $('#lasso-apply').addEventListener('click', applyLasso);
  $('#lasso-cancel').addEventListener('click', cancelLasso);
  for (const id of ['#opt-contours', '#contour-show']) $(id).addEventListener('change', (e) => setContourView(e.target.checked));
  $('#contour-step').addEventListener('change', (e) => setContourStep(e.target.value));
  $('#opt-contours').checked = $('#contour-show').checked = cview.on;
  $('#contour-step').value = String(cview.step);
  renderLassoPanel();
}
