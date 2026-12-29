// Вид: камера в 3D и сверху, компас, кнопки расширения карты у краёв, цикл отрисовки.

import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { EXTEND_STEPS, MAX_EXTEND, parseExtendAmount } from '../terrain.js';
import { setLineResolution } from '../annotations.js';
import { t as tr } from '../i18n.js';
import { app, state } from './state.js';
import { $, DEG, toast } from './common.js';
import { showError } from './errors.js';
import {
  canvas, handlesGroup, labelRenderer, objectView, orbit, ortho, persp, scatterView, scene, tc, top, viewport, vis,
} from './scene.js';
import { DIR_LABEL, extendMap, findEnt, noteAnchor } from './world.js';
import { bindFlatInput, setExtendKeep, syncFlatInput } from './world-settings.js';
import { startExtend, updateModeHint } from './tools.js';
import { isMulti } from './selection.js';
import { isHidden, isLocked } from './groups.js';
import { stroke, updateHover, paintStroke } from './input.js';
import { draw2D, updateMinimap } from './view2d-mode.js';
import { updatePlaytest } from './playtest-mode.js';
import { updateIsolines } from './contours-mode.js';
import { updateLabels } from './labels.js';

// ======================= Вид =======================
export function setTopView(on) {
  if (on === app.topView) return;
  if (!on && app.mode2d) { toast(tr('3D-вид недоступен: {reason}. Работает 2D-режим (вид сверху).', { reason: app.mode2dReason }), true); return; }
  app.topView = on;
  if (on) {
    top.cx = orbit.target.x; top.cz = -orbit.target.z;
    top.scale = Math.max(10, persp.position.distanceTo(orbit.target) * 0.55);
    app.camera = ortho;
    orbit.enabled = false;
    updateOrtho();
  } else {
    const t = new THREE.Vector3(top.cx, app.world.terrain.heightAt(top.cx, top.cz), -top.cz);
    persp.position.add(t.clone().sub(orbit.target));
    orbit.target.copy(t);
    app.camera = persp;
    orbit.enabled = true;
  }
  tc.camera = app.camera;
  $('#btn-view').textContent = on ? tr('Вид: сверху') : tr('Вид: 3D');
  updateModeHint();
  updateHover();
}

export function updateOrtho() {
  const aspect = Math.max(0.1, canvas.clientWidth / Math.max(1, canvas.clientHeight));
  ortho.left = -top.scale * aspect; ortho.right = top.scale * aspect;
  ortho.top = top.scale; ortho.bottom = -top.scale;
  ortho.position.set(top.cx, (app.world?.terrain.maxHeight ?? 100) + 500, -top.cz);
  ortho.lookAt(top.cx, 0, -top.cz);
  ortho.updateProjectionMatrix();
}

export function resize() {
  const w = viewport.clientWidth, h = viewport.clientHeight;
  if (!w || !h) return;
  app.renderer.setSize(w, h);
  labelRenderer.setSize(w, h);
  setLineResolution(w, h);
  persp.aspect = w / h;
  persp.updateProjectionMatrix();
  updateOrtho();
}
new ResizeObserver(resize).observe(viewport);

const needle = $('#compass .needle');
const tmpV = new THREE.Vector3();
function updateCompass() {
  let deg = 0;
  if (!app.topView) {
    persp.getWorldDirection(tmpV);
    deg = Math.atan2(-tmpV.x, -tmpV.z) / DEG;
  }
  needle.style.transform = `rotate(${deg}deg)`;
}

// ======================= Кнопки расширения у краёв карты =======================
// У края: «＋ 128 256 512 [введите] м → ☑ рельеф края». Число — продлить на столько метров, в поле — своё число
// и Enter; галочка — продолжать ли рельеф края (общая с панелью «Мир»).
// Создаются при первом показе: DIR_LABEL — из world.js, который сам импортирует этот модуль.
const EDGE_ARROW = { north: '↑', south: '↓', east: '→', west: '←' };
const EDGE_OUT = { north: [0, 1], south: [0, -1], east: [1, 0], west: [-1, 0] }; // наружу от края, мировые (x, z)
const edgeBtns = {};
const _edgeP = new THREE.Vector3(), _edgeQ = new THREE.Vector3();
function makeEdgeButtons(dir) {
  const el = document.createElement('div');
  el.className = 'edge-ext';
  el.dataset.dir = dir;
  const where = tr(DIR_LABEL[dir]);
  const span = (cls, text) => Object.assign(document.createElement('span'), { className: cls, textContent: text });
  el.append(span('edge-plus', '＋'));
  for (const n of EXTEND_STEPS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = n;
    b.dataset.step = n;
    b.title = tr('Продлить карту на {n} м на {dir} (объекты не сдвинутся)', { n, dir: where });
    b.addEventListener('click', () => extendMap(dir, n));
    el.append(b);
  }
  const inp = document.createElement('input');
  Object.assign(inp, { type: 'number', min: 1, max: MAX_EXTEND, step: 1, placeholder: tr('введите') });
  inp.title = tr('Своё число метров (1–{max}) на {dir}: введите и нажмите Enter', { max: MAX_EXTEND, dir: where });
  inp.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (extendMap(dir, parseExtendAmount(inp.value))) { inp.value = ''; inp.blur(); }
  });
  el.append(inp, span('edge-unit', `${tr('м')} ${EDGE_ARROW[dir]}`));
  // та же галочка, что в панели «Мир»
  const keep = Object.assign(document.createElement('label'), { className: 'extend-keep edge-keep', title: tr('Продолжить рельеф края; снять — новая полоса ровная, на базовой высоте карты (панель «Мир»)') });
  const cb = Object.assign(document.createElement('input'), { type: 'checkbox', checked: state.extendKeep });
  cb.addEventListener('change', () => setExtendKeep(cb.checked));
  keep.append(cb, tr('рельеф края'));
  const flat = document.createElement('label');
  flat.className = 'edge-flat';
  const height = Object.assign(document.createElement('input'), { type: 'number', min: 0, step: 0.1 });
  bindFlatInput(height);
  flat.append(tr('Высота, м'), ' ', height);
  flat.hidden = state.extendKeep;
  cb.addEventListener('change', () => { if (!cb.checked) { height.focus(); height.select(); } });
  el.append(keep, flat);
  el.addEventListener('pointerdown', (e) => e.stopPropagation());
  el.addEventListener('click', (e) => e.stopPropagation());
  const o = new CSS2DObject(el);
  o.visible = false;
  scene.add(o);
  return o;
}

/**
 * Плашка стоит снаружи своего края (на экране), чтобы плашки соседних краёв не налезали друг на друга,
 * но не вылезает за окно вида и не заходит под строку подсказки сверху (minY — её нижний край, px).
 */
function placeOutside(o, dir, minY) {
  const W = canvas.clientWidth, H = canvas.clientHeight;
  const [ox, oz] = EDGE_OUT[dir];
  _edgeP.copy(o.position).project(app.camera);
  _edgeQ.set(o.position.x + ox * 10, o.position.y, o.position.z - oz * 10).project(app.camera);
  const dx = (_edgeQ.x - _edgeP.x) * W, dy = (_edgeP.y - _edgeQ.y) * H; // y экрана — вниз
  const m = Math.max(Math.abs(dx), Math.abs(dy));
  let cx = m < 1e-6 ? 0.5 : 0.5 - 0.5 * dx / m, cy = m < 1e-6 ? 0.5 : 0.5 - 0.5 * dy / m;
  const w = o.element.offsetWidth, h = o.element.offsetHeight; // 0, пока плашка ни разу не показана
  if (w && h) {
    const px = (_edgeP.x + 1) / 2 * W, py = (1 - _edgeP.y) / 2 * H; // точка у края на экране; плашка — [px − cx·w, px + (1 − cx)·w]
    cx = Math.min(px / w, Math.max((px + w - W) / w, cx));
    cy = Math.min((py - minY) / h, Math.max((py + h - H) / h, cy));
  }
  o.center.set(cx, cy);
}

/** Показать кнопки расширения у того края, к которому подошла камера. */
function updateEdgeButtons() {
  const T = app.world.terrain, b = T.bounds;
  // reachX/reachZ — насколько далеко от точки фокуса край ещё считается «рядом» (в кадре)
  let fx, fz, reachX, reachZ;
  if (app.topView) {
    const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
    fx = top.cx; fz = top.cz; reachZ = top.scale * 0.95; reachX = top.scale * aspect * 0.95;
  } else {
    fx = orbit.target.x; fz = -orbit.target.z;
    reachX = reachZ = Math.max(20, app.camera.position.distanceTo(orbit.target) * 0.8);
  }
  const cx = Math.min(b.maxX - 4, Math.max(b.minX + 4, fx));
  const cz = Math.min(b.maxZ - 4, Math.max(b.minZ + 4, fz));
  const hint = $('#mode-hint').getBoundingClientRect();
  const hintBottom = hint.height ? hint.bottom - canvas.getBoundingClientRect().top + 4 : 0;
  const pos = {
    north: [cx, b.maxZ, (b.maxZ - fz) / reachZ],
    south: [cx, b.minZ, (fz - b.minZ) / reachZ],
    east: [b.maxX, cz, (b.maxX - fx) / reachX],
    west: [b.minX, cz, (fx - b.minX) / reachX],
  };
  for (const [dir, [x, z, d]] of Object.entries(pos)) {
    const o = edgeBtns[dir] ??= makeEdgeButtons(dir);
    // пока в поле у края вводят число, кнопки не прячутся, даже если камера чуть сдвинулась
    const typing = o.element.contains(document.activeElement);
    o.visible = !stroke && !app.draft && !app.playtest && (d < 1 || typing);
    if (!o.visible) continue;
    // скрытая плашка не в документе: галочку, сменённую в другом месте, она берёт при показе
    const keep = o.element.querySelector('.edge-keep input');
    if (keep.checked !== state.extendKeep) keep.checked = state.extendKeep;
    const flat = o.element.querySelector('.edge-flat');
    if (flat.hidden !== state.extendKeep) flat.hidden = state.extendKeep;
    if (!flat.hidden) syncFlatInput(flat.firstElementChild);
    o.position.set(x, T.heightAt(x, z) + 2, -z);
    placeOutside(o, dir, hintBottom);
  }
}

// ======================= Значки «＋» на концах выбранного пути или стены — продлить =======================
const extBtns = [true, false].map((atStart) => {
  const wrap = document.createElement('div');
  wrap.className = 'ext-wrap';
  const el = document.createElement('button');
  el.className = 'ext-btn';
  el.textContent = '＋';
  el.addEventListener('pointerdown', (e) => e.stopPropagation());
  el.addEventListener('click', (e) => { e.stopPropagation(); if (app.selectedId) startExtend(app.selectedId, atStart); });
  wrap.append(el);
  const o = new CSS2DObject(wrap);
  o.center.set(0.5, 0.5);
  o.visible = false;
  scene.add(o);
  return { o, el, atStart, key: '' };
});
const sv = new THREE.Vector3();
function toScreen(x, y, z) {
  sv.set(x, y, -z).project(app.camera);
  return [(sv.x + 1) / 2 * canvas.clientWidth, (1 - sv.y) / 2 * canvas.clientHeight];
}
/** Значок стоит у крайней точки, сдвинутый наружу по направлению линии (на экране), чтобы не мешать ручке вершины. */
function updateExtendButtons() {
  const f = !app.draft && !stroke && !app.playtest && state.tool === 'select' && !isMulti() ? findEnt(app.selectedId) : null;
  const ok = !!f && (f.type === 'path' || f.type === 'wall') && !f.e.closed && f.e.points.length >= 2 && !isLocked(f.e.id) && !isHidden(f.e.id);
  const T = app.world.terrain;
  for (const b of extBtns) {
    b.o.visible = ok;
    if (!ok) continue;
    const pts = f.e.points, n = pts.length;
    const [p, q] = b.atStart ? [pts[0], pts[1]] : [pts[n - 1], pts[n - 2]];
    const yp = T.heightAt(p[0], p[1]) + 0.4, yq = T.heightAt(q[0], q[1]) + 0.4;
    b.o.position.set(p[0], yp, -p[1]);
    const s0 = toScreen(p[0], yp, p[1]), s1 = toScreen(q[0], yq, q[1]);
    let dx = s0[0] - s1[0], dy = s0[1] - s1[1];
    const len = Math.hypot(dx, dy);
    if (len < 1) { dx = 0; dy = -1; } else { dx /= len; dy /= len; }
    const tf = `translate(${(dx * 24).toFixed(1)}px, ${(dy * 24).toFixed(1)}px)`;
    if (b.el.style.transform !== tf) b.el.style.transform = tf;
    const key = `${f.e.id}|${b.atStart}`;
    if (b.key !== key) {
      b.key = key;
      b.el.title = b.atStart ? tr('Продлить {id} от начала: клики — новые точки, Enter — готово, Esc — отмена', { id: f.e.id })
        : tr('Продлить {id} от конца: клики — новые точки, Enter — готово, Esc — отмена', { id: f.e.id });
    }
  }
}

// ======================= Цикл =======================
const clock = new THREE.Clock();
export function loop() {
  requestAnimationFrame(loop);
  try { frame(); } catch (e) { showError(e.stack ?? e); }
}
function frame() {
  const dt = Math.min(clock.getDelta(), 0.05);
  if (stroke) paintStroke(dt);
  app.world.terrain.setDetailView(state.tool === 'terrain' && state.brush === 'detail' && !app.playtest);
  if (app.playtest) updatePlaytest(dt);
  else if (!app.topView) orbit.update();
  if (!stroke) updateIsolines();
  // заметки, привязанные к объектам, следуют за ними
  for (const n of app.world.notes) {
    if (!n.attachedTo) continue;
    const g = vis.get(n.id);
    if (g) g.position.copy(noteAnchor(n));
  }
  // ручки — постоянного экранного размера
  for (const h of handlesGroup.children) {
    const s = app.topView ? top.scale * 0.012 : app.camera.position.distanceTo(h.position) * 0.011;
    h.scale.setScalar(Math.max(0.12, s) * (h.userData.mid || h.userData.bank !== undefined ? 0.7 : 1));
  }
  updateCompass();
  updateEdgeButtons();
  updateExtendButtons();
  if (app.mode2d) draw2D();
  else {
    const { height } = labelRenderer.getSize();
    app.world.terrain.updateLod(app.camera, height);
    scatterView.update(app.camera, height);
    objectView.update();
    app.renderer.render(scene, app.camera);
  }
  updateLabels();
  labelRenderer.render(scene, app.camera);
  if (!stroke) updateMinimap();
}
