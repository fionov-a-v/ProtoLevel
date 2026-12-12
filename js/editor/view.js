// Вид: камера в 3D и сверху, компас, кнопки расширения карты у краёв, цикл отрисовки.

import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { MAX_TERRAIN_SIDE } from '../terrain.js';
import { setLineResolution } from '../annotations.js';
import { t as tr } from '../i18n.js';
import { app, state } from './state.js';
import { $, DEG, toast } from './common.js';
import { showError } from './errors.js';
import {
  canvas, handlesGroup, labelRenderer, orbit, ortho, persp, scene, tc, top, viewport, vis,
} from './scene.js';
import { DIR_LABEL, extendMap, findEnt, noteAnchor } from './world.js';
import { startExtend, updateModeHint } from './tools.js';
import { isMulti } from './selection.js';
import { isHidden, isLocked } from './groups.js';
import { stroke, updateHover } from './input.js';
import { draw2D, updateMinimap } from './view2d-mode.js';
import { updatePlaytest } from './playtest-mode.js';
import { updateIsolines } from './contours-mode.js';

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
const EDGE_ARROW = { north: '↑', south: '↓', east: '→', west: '←' };
const edgeBtns = {};
for (const dir of ['north', 'south', 'east', 'west']) {
  const el = document.createElement('button');
  el.className = 'edge-btn';
  el.dataset.dir = dir;
  el.addEventListener('pointerdown', (e) => e.stopPropagation());
  el.addEventListener('click', (e) => { e.stopPropagation(); extendMap(dir); });
  const o = new CSS2DObject(el);
  o.center.set(0.5, 0.5);
  o.visible = false;
  scene.add(o);
  edgeBtns[dir] = o;
}

/** Показать кнопку «+N м» у того края, к которому подошла камера. */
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
  const pos = {
    north: [cx, b.maxZ, (b.maxZ - fz) / reachZ, T.sizeZ],
    south: [cx, b.minZ, (fz - b.minZ) / reachZ, T.sizeZ],
    east: [b.maxX, cz, (b.maxX - fx) / reachX, T.sizeX],
    west: [b.minX, cz, (fx - b.minX) / reachX, T.sizeX],
  };
  for (const [dir, [x, z, d, side]] of Object.entries(pos)) {
    const o = edgeBtns[dir];
    const can = side + state.extendStep <= MAX_TERRAIN_SIDE;
    o.visible = !stroke && !app.draft && !app.playtest && can && d < 1;
    if (!o.visible) continue;
    o.position.set(x, T.heightAt(x, z) + 2, -z);
    const label = `＋${tr('{n} м', { n: state.extendStep })} ${EDGE_ARROW[dir]}`;
    if (o.element.textContent !== label) {
      o.element.textContent = label;
      o.element.title = tr('Продлить карту на {n} м на {dir} (рельеф края продолжится, объекты не сдвинутся)', { n: state.extendStep, dir: tr(DIR_LABEL[dir]) });
    }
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
  if (stroke) {
    updateHover();
    if (app.hit) {
      app.world.terrain.applyBrush(state.brush, app.hit.x, app.hit.z, state.radius, state.strength, dt, {
        invert: stroke.invert, target: stroke.target, layer: state.layer,
      });
    }
  }
  if (app.playtest) updatePlaytest(dt);
  else if (!app.topView) orbit.update();
  updateIsolines();
  // заметки, привязанные к объектам, следуют за ними
  for (const n of app.world.notes) {
    if (!n.attachedTo) continue;
    const g = vis.get(n.id);
    if (g) g.position.copy(noteAnchor(n));
  }
  // ручки — постоянного экранного размера
  for (const h of handlesGroup.children) {
    const s = app.topView ? top.scale * 0.012 : app.camera.position.distanceTo(h.position) * 0.011;
    h.scale.setScalar(Math.max(0.12, s) * (h.userData.mid ? 0.7 : 1));
  }
  updateCompass();
  updateEdgeButtons();
  updateExtendButtons();
  if (app.mode2d) draw2D(); else app.renderer.render(scene, app.camera);
  labelRenderer.render(scene, app.camera);
  updateMinimap();
}
