// Выбор: одиночный и множественный, гизмо, ручки вершин.

import * as THREE from 'three';
import { readTransform } from '../objects.js';
import { distToPolyline, pointInPolygon, polygonArea, segmentsOf } from '../geom.js';
import { bandDist, widthsOf } from '../rivers.js';
import { app, state } from './state.js';
import { $, DEG, PTS_TYPES, isClosed, ptsOf } from './common.js';
import { hiddenIds, isLocked, lockedIds } from './groups.js';
import { renderSceneList } from './scene-list.js';
import { refreshInspectorValues, renderInspector } from './inspector.js';
import {
  annoRoot, canvas, hGeo, hMat, hMatActive, hMatBank, hMatFirst, hMatMid, handlesGroup, objectsRoot, persp, selBox,
  selBox3, tc, top, vis,
} from './scene.js';
import { findEnt, markLabels, noteAnchor, repaintOverlay } from './world.js';
import { pointer, raycaster } from './input.js';

// ======================= Выбор =======================
/** Выбрать один id (или снять выбор). opts.toggle — добавить/убрать из выбора (Shift/Ctrl+клик). */
export function select(id, opts = {}) {
  // незаконченную правку в инспекторе сохраняем в ПРЕЖНИЙ объект, пока он ещё выбран
  const active = document.activeElement;
  if (active && $('#inspector-body').contains(active)) active.blur();
  const prev = new Set(app.selection);
  const ok = !!findEnt(id);
  if (opts.toggle && ok) {
    if (app.selection.has(id)) app.selection.delete(id); else app.selection.add(id);
    app.selectedId = app.selection.has(id) ? id : [...app.selection].pop() ?? null;
  } else {
    app.selection = ok ? new Set([id]) : new Set();
    app.selectedId = ok ? id : null;
  }
  applySelection(prev);
}

/** Выбрать несколько id; add — добавить к текущему выбору. */
export function selectMany(ids, add = false) {
  const active = document.activeElement;
  if (active && $('#inspector-body').contains(active)) active.blur();
  const prev = new Set(app.selection);
  if (!add) app.selection = new Set();
  for (const id of ids) if (findEnt(id)) app.selection.add(id);
  app.selectedId = app.selection.has(app.selectedId) ? app.selectedId : [...app.selection].pop() ?? null;
  applySelection(prev);
}

function applySelection(prev) {
  app.activeVertex = null;
  for (const id of prev) if (!app.selection.has(id) && vis.get(id)) markLabels(vis.get(id), false);
  for (const id of app.selection) if (vis.get(id)) markLabels(vis.get(id), true);
  updateSelBox();
  updateGizmo();
  updateHandles();
  const zoneTouched = (ids) => [...ids].some((id) => findEnt(id)?.type === 'zone');
  if (zoneTouched(prev) || zoneTouched(app.selection)) repaintOverlay();
  renderSceneList();
  renderInspector();
}

export const isMulti = () => app.selection.size > 1;
export const selectedEnts = () => [...app.selection].map(findEnt).filter(Boolean);

export function updateSelBox() {
  selBox3.makeEmpty();
  const ents = selectedEnts();
  const T = app.world.terrain;
  for (const f of ents) {
    const g = vis.get(f.e.id);
    if (f.type === 'object' || f.type === 'wall') { if (g) selBox3.expandByObject(g); }
    else if (isMulti() && f.type !== 'note') {
      for (const [x, z] of ptsOf(f.type, f.e)) selBox3.expandByPoint(new THREE.Vector3(x, T.heightAt(x, z) + 0.5, -z));
    } else if (isMulti()) selBox3.expandByPoint(noteAnchor(f.e));
  }
  selBox.visible = !selBox3.isEmpty() && !app.mode2d;
}

// Гизмо — только у одного выбранного объекта (в 3D). Остальное двигается перетаскиванием (см. bodyDrag).
export function updateGizmo() {
  const f = findEnt(app.selectedId);
  if (!app.mode2d && !isMulti() && f?.type === 'object' && state.tool === 'select' && !isLocked(f.e.id)) tc.attach(vis.get(app.selectedId)); else tc.detach();
}

export function onTransformChange() {
  const f = findEnt(app.selectedId);
  if (f?.type !== 'object') return;
  const g = vis.get(app.selectedId);
  if (state.ground && tc.getMode() === 'translate') g.position.y = app.world.terrain.heightAt(g.position.x, -g.position.z);
  g.updateMatrix();
  readTransform(g, f.e);
  updateSelBox();
  refreshInspectorValues();
}

export function updateHandles() {
  handlesGroup.clear();
  const T = app.world?.terrain;
  if (!T) return;
  const add = (p, mat, data) => {
    const m = new THREE.Mesh(hGeo, mat);
    m.position.set(p[0], T.heightAt(p[0], p[1]) + 0.4, -p[1]);
    m.renderOrder = 12;
    Object.assign(m.userData, data);
    handlesGroup.add(m);
  };
  if (app.draft) {
    app.draft.points.forEach((p, i) => add(p, i === 0 && app.draft.type === 'zone' ? hMatFirst : hMat, { draft: true }));
    return;
  }
  const f = findEnt(app.selectedId);
  if (!f || isMulti() || state.tool !== 'select' || !PTS_TYPES.includes(f.type) || isLocked(f.e.id)) return;
  const pts = ptsOf(f.type, f.e);
  pts.forEach((p, i) => add(p, app.activeVertex?.index === i ? hMatActive : hMat, { index: i }));
  segmentsOf(pts, isClosed(f.type, f.e)).forEach(([a, b], i) => add([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], hMatMid, { insert: i + 1, mid: true }));
  // река: у каждой вершины две ручки на берегах — тянуть, чтобы сделать реку шире или уже в этом месте
  if (f.type === 'path' && f.e.kind === 'river' && pts.length >= 2) {
    const ws = widthsOf(f.e);
    pts.forEach((p, i) => {
      const [nx, nz] = bankNormal(f.e, i);
      for (const side of [1, -1]) add([p[0] + nx * side * ws[i] / 2, p[1] + nz * side * ws[i] / 2], hMatBank, { bank: i });
    });
  }
}

/** Единичная нормаль к оси пути в вершине i (влево по течению). */
export function bankNormal(e, i) {
  const pts = e.points, n = pts.length, closed = e.closed && n > 2;
  const a = pts[i > 0 ? i - 1 : closed ? n - 1 : 0], b = pts[i < n - 1 ? i + 1 : closed ? 0 : n - 1];
  let dx = b[0] - a[0], dz = b[1] - a[1];
  const l = Math.hypot(dx, dz) || 1;
  dx /= l; dz /= l;
  return [-dz, dx];
}

export function pickHandle() {
  if (!handlesGroup.children.length || app.draft) return null;
  handlesGroup.updateMatrixWorld(true);
  raycaster.setFromCamera(pointer, app.camera);
  const h = raycaster.intersectObjects(handlesGroup.children, false)[0];
  return h ? h.object.userData : null;
}

/** Объект/стена/булавка заметки под курсором (если не закрыты рельефом). */
export function pickMeshEntity() {
  objectsRoot.updateMatrixWorld(); // только сдвинутые: остальные матрицы уже верны
  annoRoot.updateMatrixWorld(true);
  raycaster.setFromCamera(pointer, app.camera);
  raycaster.camera = app.camera;
  const targets = [], locked = lockedIds();
  for (const [id, g] of vis) if (['object', 'wall', 'note'].includes(g.userData.type) && g.visible && !locked?.has(id)) targets.push(g);
  const hits = raycaster.intersectObjects(targets, true);
  const tDist = app.hit ? raycaster.ray.origin.distanceTo(new THREE.Vector3(app.hit.x, app.hit.y, -app.hit.z)) : Infinity;
  for (const h of hits) {
    if (!h.object.isMesh || h.distance > tDist + 0.5) continue;
    let n = h.object;
    while (n && !n.userData.entId) n = n.parent;
    if (n) return n.userData.entId;
  }
  return null;
}

export function pxToMeters(px) {
  const h = Math.max(1, canvas.clientHeight);
  if (app.topView) return (px * 2 * top.scale) / h;
  const d = app.hit ? persp.position.distanceTo(new THREE.Vector3(app.hit.x, app.hit.y, -app.hit.z)) : 50;
  return (px * 2 * d * Math.tan((persp.fov * DEG) / 2)) / h;
}

export function pickAny() {
  const m = pickMeshEntity();
  if (m) return m;
  if (!app.hit) return null;
  const p = [app.hit.x, app.hit.z];
  let best = null, bd = pxToMeters(10);
  const hidden = hiddenIds(), locked = lockedIds();
  const ok = (e) => !hidden?.has(e.id) && !locked?.has(e.id);
  for (const e of app.world.paths.filter(ok)) { const d = e.width > 0 ? bandDist(e, p[0], p[1]) : distToPolyline(p, e.points, e.closed); if (d < bd) { bd = d; best = e.id; } }
  for (const e of app.world.walls.filter(ok)) { const d = distToPolyline(p, e.points, e.closed) - e.thickness / 2; if (d < bd) { bd = d; best = e.id; } }
  for (const e of (app.world.contours ?? []).filter(ok)) { const d = distToPolyline(p, e.points, true); if (d < bd) { bd = d; best = e.id; } }
  if (best) return best;
  let za = Infinity;
  for (const e of app.world.zones.filter(ok)) {
    if (e.polygon.length >= 3 && pointInPolygon(p, e.polygon)) { const a = polygonArea(e.polygon); if (a < za) { za = a; best = e.id; } }
  }
  return best;
}
