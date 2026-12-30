// Ввод: мышь (выбор, рамка, перетаскивание, кисти, рисование) и клавиатура.

import * as THREE from 'three';
import { BRUSHES } from '../catalog.js';
import { r2 } from '../geom.js';
import { PICK_LAYER } from '../objects.js';
import { MIN_RIVER_WIDTH, keepWidths, mouthAt, setWidthAt } from '../rivers.js';
import { uncarveUnder } from '../carve.js';
import { t as tr } from '../i18n.js';
import { app, state } from './state.js';
import { $, DEG, LAYERS, ptsOf, toast } from './common.js';
import { redo, undo } from './files.js';
import { saveProject, saveProjectAs } from './project-file.js';
import { isHidden, isLocked } from './groups.js';
import { renderSceneList } from './scene-list.js';
import { refreshInspectorValues, renderInspector } from './inspector.js';
import {
  RING_N, brushRing, canvas, orbit, ringGeo, ruler, setWheelHandler, tc, top, viewport,
} from './scene.js';
import { findEnt, history, markDirty, noteAnchor, rebuildDraped, rebuildVis, repaintOverlay } from './world.js';
import {
  bankNormal, onTransformChange, pickAny, pickHandle, pxToMeters, select, selectMany, selectedEnts, updateHandles,
  updateSelBox,
} from './selection.js';
import {
  copySelected, cutSelected, deleteSelected, dropToGround, duplicateSelected, focusSelected, pasteClipboard,
  placeNote, placeObject, rotateSelected,
} from './operations.js';
import {
  addDraftPoint, cancelDraft, cancelPlacement, finishDraft, openPanel, renderScatterCounts, scatterAt, setBrush,
  setDetailShape, setRadius, setScatterRadius, setTool, snapXZ, updateDraftPreview, updateModeHint, updateRuler,
  updateRulerInfo,
} from './tools.js';
import { setTopView, updateOrtho } from './view.js';
import { cview, lassoActive, lassoDblClick, lassoKey, lassoMove, lassoOpts, lassoUp, scheduleContourSync, setContourView, setLassoMode, startLasso } from './contours-mode.js';

// ======================= Рамка выбора =======================
export const raycaster = new THREE.Raycaster();
raycaster.layers.enable(PICK_LAYER); // модели объектов камера не видит, а выбирать их нужно
export const pointer = new THREE.Vector2();
export let pointerInside = false;
export let stroke = null;
let panDrag = null;
let vdrag = null;
let wdrag = null; // ручка ширины реки на берегу
let bodyDrag = null; // перетаскивание стены/зоны/пути/заметки целиком
export let scatterStroke = null; // мазок кисти разброса
let boxSel = null;        // рамка выбора (Shift+перетаскивание): { x0, y0, x1, y1 } в координатах окна
let zoneSel = null;       // рамка «Детализации»: { a: [x, z], b: [x, z], invert } — углы в метрах мира

/** Рамка «Детализации», которую сейчас тянут: { minX, minZ, maxX, maxZ } в метрах или null. */
export function detailZoneBox() {
  if (!zoneSel) return null;
  const [ax, az] = zoneSel.a, [bx, bz] = zoneSel.b;
  return { minX: Math.min(ax, bx), minZ: Math.min(az, bz), maxX: Math.max(ax, bx), maxZ: Math.max(az, bz) };
}
const detailByBox = () => state.tool === 'terrain' && state.brush === 'detail' && state.detailShape === 'box';

setWheelHandler(onWheel);
tc.addEventListener('dragging-changed', (e) => {
  orbit.enabled = !e.value && !app.topView;
  if (e.value) history.record();
  else { markDirty(); renderSceneList(); }
});
tc.addEventListener('objectChange', onTransformChange);

const boxEl = document.createElement('div');
boxEl.id = 'box-sel';
viewport.appendChild(boxEl);

function updateBoxEl() {
  if (!boxSel) { boxEl.style.display = 'none'; return; }
  const r = viewport.getBoundingClientRect();
  const x = Math.min(boxSel.x0, boxSel.x1) - r.left, y = Math.min(boxSel.y0, boxSel.y1) - r.top;
  Object.assign(boxEl.style, {
    display: 'block', left: `${x}px`, top: `${y}px`,
    width: `${Math.abs(boxSel.x1 - boxSel.x0)}px`, height: `${Math.abs(boxSel.y1 - boxSel.y0)}px`,
  });
}

/** id сущностей, целиком попавших в рамку (объекты и заметки — по точке, линии и зоны — всеми вершинами). */
function idsInBox(bx) {
  const r = canvas.getBoundingClientRect();
  const x0 = Math.min(bx.x0, bx.x1), x1 = Math.max(bx.x0, bx.x1), y0 = Math.min(bx.y0, bx.y1), y1 = Math.max(bx.y0, bx.y1);
  const T = app.world.terrain;
  const v = new THREE.Vector3();
  app.camera.updateMatrixWorld();
  const inside = (x, y, z) => {
    v.set(x, y, -z).project(app.camera);
    if (v.z < -1 || v.z > 1) return false;
    const sx = r.left + (v.x + 1) / 2 * r.width, sy = r.top + (1 - v.y) / 2 * r.height;
    return sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1;
  };
  const out = [];
  for (const [type, key] of Object.entries(LAYERS)) {
    for (const e of app.world[key]) {
      if (isHidden(e.id) || isLocked(e.id)) continue;
      let ok;
      if (type === 'object') ok = inside(e.pos[0], e.pos[1] + e.size[1] / 2, e.pos[2]);
      else if (type === 'note') { const a = noteAnchor(e); ok = inside(a.x, a.y, -a.z); }
      else { const pts = ptsOf(type, e); ok = pts.length > 0 && pts.every(([x, z]) => inside(x, T.heightAt(x, z), z)); }
      if (ok) out.push(e.id);
    }
  }
  return out;
}

// ======================= Ввод =======================
function updatePointer(e) {
  const r = canvas.getBoundingClientRect();
  pointer.x = ((e.clientX - r.left) / r.width) * 2 - 1;
  pointer.y = -((e.clientY - r.top) / r.height) * 2 + 1;
}

export function updateHover() {
  if (!app.world) return;
  raycaster.setFromCamera(pointer, app.camera);
  app.hit = pointerInside ? app.world.terrain.raycast(raycaster.ray) : null;
  $('#status-pos').textContent = app.hit
    ? `X ${app.hit.x.toFixed(1)}   Z ${app.hit.z.toFixed(1)}   ${tr('высота {h} м', { h: app.hit.y.toFixed(2) })}   ${app.world.terrain.layers[app.world.terrain.layerAt(app.hit.x, app.hit.z)]?.label ?? ''}`
    : '—';

  if (detailByBox()) {
    // рамка «Детализации» — по земле вдоль её сторон (те же точки, что у кольца кисти)
    if (zoneSel && app.hit) zoneSel.b = (({ x, z }) => [x, z])(snapXZ(app.hit.x, app.hit.z));
    const b = detailZoneBox();
    brushRing.visible = !!b;
    if (b) {
      const p = ringGeo.attributes.position.array, T = app.world.terrain;
      const w = b.maxX - b.minX, d = b.maxZ - b.minZ, per = 2 * (w + d) || 1;
      brushRing.material.color.set(zoneSel.invert || state.detail === 'coarse' ? 0xffb35c : 0xffffff);
      for (let i = 0; i < RING_N; i++) {
        let s = (i / RING_N) * per, x, z;
        if (s < w) { x = b.minX + s; z = b.minZ; } else if ((s -= w) < d) { x = b.maxX; z = b.minZ + s; }
        else if ((s -= d) < w) { x = b.maxX - s; z = b.maxZ; } else { s -= w; x = b.minX; z = b.maxZ - s; }
        p[i * 3] = x; p[i * 3 + 1] = T.heightAt(x, z) + 0.15; p[i * 3 + 2] = -z;
      }
      ringGeo.attributes.position.needsUpdate = true;
    }
  } else brushRing.visible = ((state.tool === 'terrain' && state.brush !== 'lasso') || state.tool === 'scatter') && !!app.hit;
  if (brushRing.visible && !detailByBox()) {
    const p = ringGeo.attributes.position.array;
    const rad = state.tool === 'scatter' ? state.scatterRadius : state.radius;
    brushRing.material.color.set(state.tool === 'scatter' ? 0x9be27a : 0xffffff);
    for (let i = 0; i < RING_N; i++) {
      const a = (i / RING_N) * Math.PI * 2;
      const x = app.hit.x + Math.cos(a) * rad, z = app.hit.z + Math.sin(a) * rad;
      p[i * 3] = x; p[i * 3 + 1] = app.world.terrain.heightAt(x, z) + 0.15; p[i * 3 + 2] = -z;
    }
    ringGeo.attributes.position.needsUpdate = true;
  }

  if (app.ghost) {
    app.ghost.visible = !!app.hit;
    if (app.hit) {
      const { x, z } = snapXZ(app.hit.x, app.hit.z);
      app.ghost.position.set(x, app.world.terrain.heightAt(x, z), -z);
      app.ghost.rotation.y = -state.ghostRot * DEG;
    }
  }
}

canvas.addEventListener('pointerenter', () => { pointerInside = true; });
canvas.addEventListener('pointerleave', () => { pointerInside = false; if (!stroke) { updateHover(); if (app.draft) updateDraftPreview(); } });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

canvas.addEventListener('pointermove', (e) => {
  pointerInside = true;
  updatePointer(e);
  if (app.playtest) return;
  if (panDrag) {
    const mpp = (2 * top.scale) / canvas.clientHeight;
    top.cx -= (e.clientX - panDrag.x) * mpp;
    top.cz += (e.clientY - panDrag.y) * mpp;
    panDrag.x = e.clientX; panDrag.y = e.clientY;
    updateOrtho();
  }
  if (stroke) { stroke.invert = e.shiftKey; return; } // одна трассировка за кадр
  if (zoneSel) zoneSel.invert = e.shiftKey;
  if (boxSel) { boxSel.x1 = e.clientX; boxSel.y1 = e.clientY; updateBoxEl(); return; }
  updateHover();
  if (lassoActive()) { lassoMove(); return; }
  if (state.tool === 'ruler' && !ruler.done && ruler.active) {
    ruler.cursor = app.hit ? (({ x, z }) => [r2(x), r2(z)])(snapXZ(app.hit.x, app.hit.z)) : null;
    updateRuler();
  }
  if (scatterStroke && app.hit) {
    scatterStroke.erase = e.shiftKey;
    const [lx, lz] = scatterStroke.last;
    if (Math.hypot(app.hit.x - lx, app.hit.z - lz) >= state.scatterRadius * 0.4) {
      scatterStroke.last = [app.hit.x, app.hit.z];
      scatterAt(app.hit.x, app.hit.z);
    }
  }
  if (wdrag && app.hit) {
    const f = findEnt(app.selectedId);
    if (f) {
      // ширина — вдвое больше расстояния от курсора до оси поперёк реки
      const p = f.e.points[wdrag.index], [nx, nz] = bankNormal(f.e, wdrag.index);
      const w = 2 * Math.abs((app.hit.x - p[0]) * nx + (app.hit.z - p[1]) * nz);
      setWidthAt(f.e, wdrag.index, Math.max(MIN_RIVER_WIDTH, state.snap ? Math.round(w * 2) / 2 : r2(w)));
      delete f.e.carved; // русло было под прежней шириной
      rebuildVis(app.selectedId);
      updateHandles();
      refreshInspectorValues();
    }
  }
  if (vdrag && app.hit) {
    if (!vdrag.moved && Math.hypot(e.clientX - vdrag.x, e.clientY - vdrag.y) < 3) return;
    if (!vdrag.moved) history.record();
    vdrag.moved = true;
    const f = findEnt(app.selectedId);
    if (f) {
      let { x, z } = snapXZ(app.hit.x, app.hit.z);
      if (f.type === 'path' && f.e.kind === 'river' && !f.e.closed && vdrag.index === f.e.points.length - 1) {
        // конец реки на другой реке — устье: прилипает к её оси, река становится притоком
        const m = mouthAt(app.world, f.e, app.hit.x, app.hit.z, pxToMeters(8));
        if (m) { ({ x, z } = m); f.e.joins = m.target.id; } else delete f.e.joins;
      }
      ptsOf(f.type, f.e)[vdrag.index] = [r2(x), r2(z)];
      delete f.e.carved; // путь сдвинут — старая врезка уже не под ним
      rebuildVis(app.selectedId);
      if (f.type === 'contour') scheduleContourSync(); // рельеф следует за контуром
      updateHandles();
      refreshInspectorValues();
    }
  }
  if (bodyDrag && app.hit) {
    let dx = app.hit.x - bodyDrag.start[0], dz = app.hit.z - bodyDrag.start[1];
    if (state.snap) { dx = Math.round(dx); dz = Math.round(dz); }
    if (dx !== bodyDrag.dx || dz !== bodyDrag.dz) {
      bodyDrag.dx = dx; bodyDrag.dz = dz; bodyDrag.moved = true;
      const T = app.world.terrain;
      for (const it of bodyDrag.items) {
        const f = findEnt(it.id);
        if (!f) continue;
        const o = it.orig;
        if (f.type === 'note') f.e.pos = [r2(o[0] + dx), r2(T.heightAt(o[0] + dx, o[2] + dz)), r2(o[2] + dz)];
        else if (f.type === 'object') {
          const x = o[0] + dx, z = o[2] + dz;
          f.e.pos = [r2(x), r2(state.ground ? T.heightAt(x, z) : o[1]), r2(z)];
        } else {
          const pts = ptsOf(f.type, f.e);
          o.forEach((p, i) => { pts[i] = [r2(p[0] + dx), r2(p[1] + dz)]; });
          delete f.e.carved;
        }
        rebuildVis(it.id);
        if (f.type === 'contour') scheduleContourSync();
      }
      updateSelBox();
      updateHandles();
      refreshInspectorValues();
    }
  }
  if (app.draft) updateDraftPreview();
});

canvas.addEventListener('pointerdown', (e) => {
  updatePointer(e);
  if (app.playtest) return;
  if (e.button === 1 || e.button === 2) {
    if (app.topView) { panDrag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); }
    return;
  }
  if (e.button !== 0) return;
  if (tc.dragging || tc.axis) return;
  updateHover();

  switch (state.tool) {
    case 'place': placeObject(); return;
    case 'note': placeNote(); return;
    case 'wall': case 'zone': case 'path': addDraftPoint(); return;
    case 'ruler': {
      if (!app.hit) return;
      const { x, z } = snapXZ(app.hit.x, app.hit.z);
      ruler.click([r2(x), r2(z)]);
      ruler.cursor = null;
      updateRuler();
      return;
    }
    case 'scatter': {
      if (!app.hit) return;
      history.record();
      scatterStroke = { last: [app.hit.x, app.hit.z], erase: e.shiftKey, changed: false };
      scatterAt(app.hit.x, app.hit.z);
      canvas.setPointerCapture(e.pointerId);
      return;
    }
    case 'terrain': {
      if (!app.hit) return;
      if (state.brush === 'lasso') { if (startLasso()) canvas.setPointerCapture(e.pointerId); return; } // от руки — с захватом, по точкам — щелчками
      if (e.altKey && state.brush === 'flatten') {
        state.flattenHeight = r2(app.hit.y);
        state.flattenFixed = true;
        $('#flatten-height').value = state.flattenHeight;
        $('#flatten-fixed').checked = true;
        toast(tr('Высота выравнивания: {h} м', { h: state.flattenHeight }));
        return;
      }
      if (detailByBox()) {
        const { x, z } = snapXZ(app.hit.x, app.hit.z);
        zoneSel = { a: [x, z], b: [x, z], invert: e.shiftKey };
        canvas.setPointerCapture(e.pointerId);
        updateHover();
        return;
      }
      history.record();
      // dabs — где мазок менял высоты: врезанные дороги там уже не ровные (uncarveUnder)
      stroke = { target: state.flattenFixed ? state.flattenHeight : app.hit.y, invert: e.shiftKey, dabs: [], last: app.hit, started: false };
      canvas.setPointerCapture(e.pointerId);
      return;
    }
  }

  // select
  if (e.shiftKey || e.ctrlKey || e.metaKey) {
    // Shift+перетаскивание — рамка; короткий Shift/Ctrl+клик — добавить/убрать из выбора
    boxSel = { x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY, add: true };
    canvas.setPointerCapture(e.pointerId);
    return;
  }
  const h = pickHandle();
  if (h && app.hit) {
    const f = findEnt(app.selectedId);
    const pts = ptsOf(f.type, f.e);
    if (h.mid || h.bank !== undefined) history.record();
    if (h.bank !== undefined) {
      app.activeVertex = { id: app.selectedId, index: h.bank };
      wdrag = { index: h.bank };
      canvas.setPointerCapture(e.pointerId);
      updateHandles();
      refreshInspectorValues();
      return;
    }
    let index = h.index;
    if (h.mid) {
      const { x, z } = snapXZ(app.hit.x, app.hit.z);
      const old = pts.map((p) => [...p]);
      pts.splice(h.insert, 0, [r2(x), r2(z)]);
      if (f.e.heights) f.e.heights.splice(h.insert, 0, null);
      if (f.type === 'path') keepWidths(f.e, old); // у новой точки — ширина реки в этом месте
      delete f.e.carved;
      index = h.insert;
      rebuildVis(app.selectedId);
    }
    app.activeVertex = { id: app.selectedId, index };
    vdrag = { index, joins: f.e.joins, moved: !!h.mid, x: e.clientX, y: e.clientY };
    canvas.setPointerCapture(e.pointerId);
    updateHandles();
    refreshInspectorValues();
    return;
  }
  const id = pickAny();
  if (id && app.selection.has(id) && app.hit) {
    // тянем выбранное: всё выделение целиком (кроме заблокированного и прикреплённых заметок — они следуют за объектом)
    const items = selectedEnts()
      .filter((f) => !isLocked(f.e.id) && !(f.type === 'note' && findEnt(f.e.attachedTo)))
      .map((f) => ({ id: f.e.id, orig: structuredClone(f.type === 'note' || f.type === 'object' ? f.e.pos : ptsOf(f.type, f.e)) }));
    if (items.length) {
      history.record();
      bodyDrag = { start: [app.hit.x, app.hit.z], items, dx: 0, dz: 0, moved: false };
      canvas.setPointerCapture(e.pointerId);
      return;
    }
  }
  select(id);
});

canvas.addEventListener('dblclick', () => {
  if (state.tool === 'terrain' && lassoDblClick()) return;
  if (app.draft) finishDraft();
  if (state.tool === 'ruler' && ruler.active) { ruler.finish(); updateRuler(); }
});

// Соединяем соседние отсчёты даже при редких кадрах; сила задаётся за секунду, а не за отпечаток.
export function paintStroke(dt, finish = false) {
  updateHover();
  const end = app.hit;
  const start = stroke.last ?? end;
  stroke.last = end;
  if (!end) return;
  const { brush, radius, strength, layer, detail } = state;
  const dx = end.x - start.x, dz = end.z - start.z;
  if (finish && stroke.started && !dx && !dz) return;
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / (radius * 0.4)));
  const opts = { invert: stroke.invert, target: stroke.target, layer, detail };
  const first = !stroke.started && (dx || dz) ? 0 : 1;
  stroke.started = true;
  const T = app.world.terrain;
  const tick = dt / (steps + 1 - first);
  T.batchBrush(() => {
    for (let i = first; i <= steps; i++) {
      const x = start.x + dx * i / steps, z = start.z + dz * i / steps;
      const n = T.applyBrush(brush, x, z, radius, strength, tick, opts);
      const last = stroke.dabs.at(-1);
      if (n && brush !== 'paint' && (!last || last[2] !== radius ||
        Math.hypot(last[0] - x, last[1] - z) > radius / 4)) stroke.dabs.push([x, z, radius]);
    }
  });
  if (app.mode2d) {
    const pad = radius + 2 * T.cell;
    stroke.patch = { minX: Math.min(start.x, end.x) - pad, maxX: Math.max(start.x, end.x) + pad,
      minZ: Math.min(start.z, end.z) - pad, maxZ: Math.max(start.z, end.z) + pad };
  }
}

window.addEventListener('pointerup', (e) => {
  if (lassoActive()) lassoUp();
  if (zoneSel) {
    const box = detailZoneBox(), invert = zoneSel.invert;
    zoneSel = null;
    applyDetailZone(box, invert);
    updateHover();
  }
  if (stroke) {
    updatePointer(e);
    paintStroke(1 / 60, true);
    const roads = uncarveUnder(app.world, stroke.dabs);
    stroke = null;
    app.world.terrain.endStroke();
    rebuildDraped();
    markDirty();
    if (roads.length) {
      repaintOverlay(); // отдельное полотно сменилось полосой на грунте
      if (roads.includes(app.selectedId)) renderInspector();
      toast(tr('Кисть изменила рельеф под дорогой {ids} — она больше не врезана. «Врезать в рельеф» выровняет её снова.', { ids: roads.join(', ') }));
    }
  }
  if (scatterStroke) {
    if (!scatterStroke.changed) history.discard();
    scatterStroke = null;
    markDirty();
    renderScatterCounts();
  }
  if (wdrag) { wdrag = null; renderInspector(); markDirty(); } // markDirty перекопает русло врезанной реки
  if (vdrag) {
    const f = findEnt(app.selectedId);
    if (f?.type === 'path' && f.e.joins !== vdrag.joins) {
      toast(f.e.joins ? tr('{id} впадает в {main}', { id: f.e.id, main: f.e.joins }) : tr('{id} больше не впадает в {main}', { id: f.e.id, main: vdrag.joins }));
      renderInspector();
    }
    if (vdrag.moved) markDirty();
    vdrag = null;
  }
  if (bodyDrag) {
    if (!bodyDrag.moved) history.discard(); else { markDirty(); renderSceneList(); }
    bodyDrag = null;
  }
  if (boxSel) {
    const bx = boxSel;
    boxSel = null;
    updateBoxEl();
    if (Math.hypot(bx.x1 - bx.x0, bx.y1 - bx.y0) < 5) {
      const id = pickAny();
      if (id) select(id, { toggle: true });
    } else {
      const ids = idsInBox(bx);
      selectMany(ids, true);
      if (ids.length) toast(tr('В рамке: {n} · выбрано всего {total}', { n: ids.length, total: app.selection.size }));
    }
  }
  panDrag = null;
});

function onWheel(e) {
  if ((state.tool === 'terrain' || state.tool === 'scatter') && (e.ctrlKey || e.altKey)) {
    e.preventDefault(); e.stopImmediatePropagation();
    const k = e.deltaY > 0 ? 0.9 : 1.1;
    if (state.tool === 'scatter') setScatterRadius(state.scatterRadius * k); else setRadius(state.radius * k);
    return;
  }
  if (app.topView) {
    e.preventDefault(); e.stopImmediatePropagation();
    updatePointer(e);
    const aspect = canvas.clientWidth / canvas.clientHeight;
    const before = { x: top.cx + pointer.x * top.scale * aspect, z: top.cz + pointer.y * top.scale };
    top.scale = Math.min(Math.max(app.world.terrain.sizeX, app.world.terrain.sizeZ) * 2, Math.max(4, top.scale * (e.deltaY > 0 ? 1.12 : 1 / 1.12)));
    const after = { x: top.cx + pointer.x * top.scale * aspect, z: top.cz + pointer.y * top.scale };
    top.cx += before.x - after.x;
    top.cz += before.z - after.z;
    updateOrtho();
    updateHover();
  }
}

window.addEventListener('keydown', (e) => {
  const save = (e.ctrlKey || e.metaKey) && e.code === 'KeyS';
  if (e.target.closest?.('input, textarea, select')) {
    if (e.key === 'Escape' || (save && !e.target.closest('dialog'))) e.target.blur(); // правка из поля — в мир, потом сохраняем
    if (!save) return;
  }
  if (save) e.preventDefault(); // иначе браузер предложит сохранить саму страницу
  if (document.querySelector('dialog[open]')) return;
  if (app.playtest) return; // клавиши прогулки — в playtest-mode.js
  const ctrl = e.ctrlKey || e.metaKey;
  const code = e.code;
  if (!ctrl && lassoKey(code)) { e.preventDefault(); return; } // Enter/Esc для горизонтали из лассо
  if (ctrl) {
    if (code === 'KeyZ') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if (code === 'KeyY') { e.preventDefault(); redo(); }
    else if (save) { if (e.shiftKey) saveProjectAs(); else saveProject(); }
    else if (code === 'KeyD') { e.preventDefault(); duplicateSelected(); }
    else if (code === 'KeyC') { if (app.selection.size) { e.preventDefault(); copySelected(); } }
    else if (code === 'KeyX') { if (app.selection.size) { e.preventDefault(); cutSelected(); } }
    else if (code === 'KeyV') { e.preventDefault(); pasteClipboard(); }
    else if (code === 'KeyA') {
      e.preventDefault();
      if (state.tool !== 'select') setTool('select');
      selectMany(Object.values(LAYERS).flatMap((k) => app.world[k].map((x) => x.id)).filter((id) => !isHidden(id) && !isLocked(id)));
    }
    return;
  }
  if (state.tool === 'ruler' && ruler.active) {
    if (code === 'Enter' || code === 'NumpadEnter') { ruler.finish(); updateRuler(); e.preventDefault(); return; }
    if (code === 'Backspace' || code === 'Delete') {
      if (!ruler.done) ruler.points.pop(); else ruler.clear();
      if (!ruler.points.length) ruler.clear();
      updateRuler(); e.preventDefault(); return;
    }
    if (code === 'Escape') { ruler.clear(); updateRulerInfo(null); e.preventDefault(); return; }
  }
  if (app.draft) {
    if (code === 'Enter' || code === 'NumpadEnter') { finishDraft(); e.preventDefault(); return; }
    if (code === 'Backspace') {
      // при продлении убираются только новые точки
      if (app.draft.extend && app.draft.points.length <= app.draft.extend.base) { e.preventDefault(); return; }
      app.draft.points.pop();
      if (!app.draft.points.length) cancelDraft(); else { updateDraftPreview(); updateHandles(); }
      e.preventDefault(); return;
    }
    if (code === 'Escape') {
      // отмена продления — назад к выбору той же линии
      const ext = app.draft.extend;
      cancelDraft();
      if (ext) { setTool('select'); select(ext.id); } else updateModeHint();
      e.preventDefault();
      return;
    }
  }
  const digit = code.match(/^Digit([1-8])$/);
  if (digit) {
    const id = BRUSHES[+digit[1] - 1].id;
    // 7 ещё раз при открытом лассо — переключить обводку: от руки ↔ по точкам
    if (id === 'lasso' && state.tool === 'terrain' && state.brush === 'lasso') setLassoMode(lassoOpts.mode === 'points' ? 'free' : 'points');
    // 8 ещё раз при «Детализации» — кистью ↔ рамкой
    else if (id === 'detail' && state.tool === 'terrain' && state.brush === 'detail' && !zoneSel) setDetailShape(state.detailShape === 'box' ? 'brush' : 'box');
    else setBrush(id);
    return;
  }
  switch (code) {
    case 'KeyV': setTool('select'); break;
    case 'KeyB': setTool('terrain'); break;
    case 'KeyO': openPanel('objects'); break;
    case 'KeyW': setTool('wall'); break;
    case 'KeyZ': setTool('zone'); break;
    case 'KeyP': setTool('path'); break;
    case 'KeyN': setTool('note'); break;
    case 'KeyL': setTool('scatter'); break;
    case 'KeyM': setTool('ruler'); break;
    case 'KeyT': setTopView(!app.topView); break;
    case 'KeyH': setContourView(!cview.on); break;
    case 'BracketLeft':
      if (state.tool === 'scatter') setScatterRadius(state.scatterRadius - (state.scatterRadius > 10 ? 2 : 1));
      else setRadius(state.radius - (state.radius > 10 ? 2 : 1));
      break;
    case 'BracketRight':
      if (state.tool === 'scatter') setScatterRadius(state.scatterRadius + (state.scatterRadius >= 10 ? 2 : 1));
      else setRadius(state.radius + (state.radius >= 10 ? 2 : 1));
      break;
    case 'KeyG': if (app.selectedId) setGizmoMode('translate'); break;
    case 'KeyR': if (app.selectedId) setGizmoMode('rotate'); break;
    case 'KeyS': if (app.selectedId) setGizmoMode('scale'); break;
    case 'KeyQ': case 'KeyE': {
      const d = code === 'KeyQ' ? -15 : 15;
      if (state.tool === 'place') { state.ghostRot = ((state.ghostRot + d) % 360 + 360) % 360; updateHover(); updateModeHint(); }
      else rotateSelected(d);
      break;
    }
    case 'KeyF': focusSelected(); break;
    case 'End': dropToGround(); break;
    case 'Delete': case 'Backspace': deleteSelected(); break;
    case 'Escape':
      if (zoneSel) { zoneSel = null; updateHover(); break; } // рамку «Детализации» — отменить
      if (state.tool === 'place') cancelPlacement();
      else if (state.tool !== 'select') setTool('select');
      else if (app.activeVertex) { app.activeVertex = null; updateHandles(); refreshInspectorValues(); }
      else select(null);
      break;
    default: return;
  }
  e.preventDefault();
});

/** Шаг сетки в рамке «Детализации» (как кисть: 1 или 0,5 м, огрубить — Shift или «Огрубить»), одним шагом отмены. */
function applyDetailZone(box, invert) {
  const T = app.world.terrain;
  const w = r2(box.maxX - box.minX), d = r2(box.maxZ - box.minZ);
  if (w < 0.5 || d < 0.5) { toast(tr('Рамка не протянута: зажмите кнопку и ведите мышь')); return; }
  const coarse = (state.detail === 'coarse') !== invert;
  const step = state.detail === 0.5 ? 0.5 : 1;
  const points = coarse ? 0 : (w / step) * (d / step);
  if (points > 1e6 && !confirm(tr('В рамке {w} × {d} м с шагом {step} м будет около {n} млн точек сетки рельефа: редактор займёт больше памяти и станет медленнее. Продолжить?', { w, d, step: String(step).replace('.', ','), n: (points / 1e6).toFixed(1).replace('.', ',') }))) return;
  history.record();
  const changed = T.detailZone(box, { detail: state.detail, invert });
  T.endStroke();
  if (!changed) { history.discard(); toast(tr('В рамке сетка уже такая')); return; }
  rebuildDraped();
  markDirty();
  toast(coarse
    ? tr('Сетка в рамке {w} × {d} м огрублена. Ctrl+Z — отменить.', { w, d })
    : tr('В рамке {w} × {d} м закреплён шаг {step} м. Ctrl+Z — отменить.', { w, d, step: String(step).replace('.', ',') }), false, true);
}

function setGizmoMode(mode) {
  if (state.tool !== 'select') setTool('select');
  if (findEnt(app.selectedId)?.type !== 'object') return;
  tc.setMode(mode);
  tc.showX = mode !== 'rotate';
  tc.showZ = mode !== 'rotate';
  tc.setSpace(mode === 'translate' ? 'world' : 'local');
}

export function applySnapSettings() {
  tc.setTranslationSnap(state.snap ? 1 : null);
  tc.setRotationSnap(state.snap ? 15 * DEG : null);
  tc.setScaleSnap(state.snap ? 0.25 : null);
}
