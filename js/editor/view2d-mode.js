// 2D-режим без WebGL (вид сверху на Canvas 2D) и миникарта.

import * as THREE from 'three';
import { PRESET_BY_ID, WALL_BY_ID, ZONE_BY_ID, pathColor } from '../catalog.js';
import { drawEntities, drawScatter } from '../map2d.js';
import { Minimap, drawScaleBar, drawViewGrid, terrainBase } from '../view2d.js';
import { app, state } from './state.js';
import { $, DEG, isClosed, ptsOf } from './common.js';
import { hiddenIds } from './groups.js';
import { underlayDrawable } from './underlay.js';
import { brushRing, canvas, handlesGroup, orbit, persp, ruler, top, viewport } from './scene.js';
import { selectedEnts } from './selection.js';
import { findEnt } from './world.js';
import { snapXZ } from './tools.js';
import { detailZoneBox, pointerInside, stroke } from './input.js';
import { updateOrtho } from './view.js';
import { drawPlaytest2D } from './playtest-mode.js';
import { contourStep2D, drawContours2D } from './contours-mode.js';

// ======================= 2D-режим (без WebGL) =======================
const view2dCtx = app.mode2d ? canvas.getContext('2d') : null;

/** Мировая точка → пиксели canvas (CSS) для текущего вида сверху. */
function view2dTransform() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const kv = h / (2 * top.scale);
  return { w, h, kv, X: (x) => w / 2 + (x - top.cx) * kv, Y: (z) => h / 2 - (z - top.cz) * kv };
}

// Разброс всей карты — готовым слоем: при сдвиге вида он только копируется. Слой рисуется заново, когда меняется
// масштаб или сам разброс (мазок добавляет экземпляры в список, ластик и отмена заменяют список).
const LAYER_MAX = 6e6;      // пикселей в слое; ближе, где слой был бы больше, видна малая часть карты — рисуем её напрямую
const LAYER_MIN = 300;      // при меньшем числе экземпляров слой не нужен
const LAYER_ZOOM_MS = 120;  // во время зума слой растягивается и перерисовывается не чаще
const layer = { canvas: null, world: null, lists: [], s: 0, at: 0 };

/** Слой разброса под масштаб kv (CSS-пикселей на метр) или null, если выгоднее рисовать напрямую. */
function scatterLayer(kv, dpr, now) {
  const s = kv * dpr; // пикселей слоя на метр
  const world = app.world, T = world.terrain, b = T.bounds;
  const w = Math.ceil(T.sizeX * s), h = Math.ceil(T.sizeZ * s), lists = Object.values(world.scatter ?? {});
  if (w * h > LAYER_MAX || lists.reduce((n, l) => n + l.length, 0) < LAYER_MIN) { layer.world = null; return null; }
  const key = [b.minX, b.maxZ, T.sizeX, T.sizeZ, ...lists.flatMap((l) => [l, l.length])];
  const same = layer.world === world && key.length === layer.lists.length && key.every((v, i) => v === layer.lists[i]);
  if (same && (layer.s === s || now - layer.at < LAYER_ZOOM_MS)) return layer.canvas;
  const cv = layer.canvas ??= document.createElement('canvas');
  cv.width = w; cv.height = h; // заодно очищает
  const c = cv.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawScatter(c, world, {
    X: (x) => (x - b.minX) * kv, Y: (z) => (b.maxZ - z) * kv, k: kv, view: { x0: b.minX, x1: b.maxX, z0: b.minZ, z1: b.maxZ },
  });
  Object.assign(layer, { world, lists: key, s, at: now });
  return cv;
}

export function draw2D() {
  const ctx = view2dCtx;
  const dpr = app.renderer.pixelRatio;
  const { w, h, kv, X, Y } = view2dTransform();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#1d2026';
  ctx.fillRect(0, 0, w, h);
  const T = app.world.terrain, b = T.bounds;
  ctx.imageSmoothingEnabled = kv < 6;
  ctx.drawImage(terrainBase(T, { step: contourStep2D(), stroke }).canvas, X(b.minX), Y(b.maxZ), T.sizeX * kv, T.sizeZ * kv);
  const ul = underlayDrawable();
  if (ul) {
    const [x0, z0, x1, z1] = ul.rect;
    ctx.globalAlpha = ul.opacity;
    ctx.drawImage(ul.image, X(x0), Y(z1), (x1 - x0) * kv, (z1 - z0) * kv);
    ctx.globalAlpha = 1;
  }
  const view = {
    x0: Math.max(b.minX, top.cx - w / 2 / kv), x1: Math.min(b.maxX, top.cx + w / 2 / kv),
    z0: Math.max(b.minZ, top.cz - h / 2 / kv), z1: Math.min(b.maxZ, top.cz + h / 2 / kv),
  };
  if ($('#opt-grid').checked) {
    drawViewGrid(ctx, { X, Y, kv, ...view });
  }
  ctx.strokeStyle = 'rgba(201,206,216,0.8)'; ctx.lineWidth = 1.5;
  ctx.strokeRect(X(b.minX), Y(b.maxZ), T.sizeX * kv, T.sizeZ * kv);
  const ready = scatterLayer(kv, dpr, performance.now());
  const snap = (v) => Math.round(v * dpr) / dpr; // слой — ровно по пикселям, иначе он размоется
  const scatter = !ready || (() => ctx.drawImage(ready, snap(X(b.minX)), snap(Y(b.maxZ)), ready.width * kv / layer.s, ready.height * kv / layer.s));
  drawEntities(ctx, app.world, { X, Y, k: kv, labels: false, hidden: hiddenIds(), view, scatter });
  drawContours2D(ctx, X, Y);

  // выделение
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const f of selectedEnts()) {
    ctx.strokeStyle = '#ffd84a'; ctx.lineWidth = 2;
    const e = f.e;
    if (f.type === 'object') {
      ctx.save();
      ctx.translate(X(e.pos[0]), Y(e.pos[2]));
      ctx.rotate(e.rotY * DEG);
      const ow = Math.max(6, e.size[0] * kv) + 6, od = Math.max(6, e.size[2] * kv) + 6;
      ctx.setLineDash([5, 3]);
      ctx.strokeRect(-ow / 2, -od / 2, ow, od);
      ctx.restore();
    } else if (f.type === 'note') {
      ctx.beginPath(); ctx.arc(X(e.pos[0]), Y(e.pos[2]), 9, 0, Math.PI * 2); ctx.stroke();
    } else {
      const pts = ptsOf(f.type, e);
      ctx.beginPath();
      pts.forEach(([x, z], i) => (i ? ctx.lineTo(X(x), Y(z)) : ctx.moveTo(X(x), Y(z))));
      if (isClosed(f.type, e)) ctx.closePath();
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = Math.max(2, ((f.type === 'contour' ? 0 : e.width || e.thickness || 0) * kv) + 4); // у горизонтали width — ширина склона
      ctx.globalAlpha = 0.55;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.setLineDash([]);
  }

  // черновик стены/зоны/пути
  if (app.draft) {
    const pts = app.draft.points.slice();
    if (app.hit && pointerInside) { const { x, z } = snapXZ(app.hit.x, app.hit.z); pts.push([x, z]); }
    // при продлении — цвет продлеваемой стены/пути
    const ext = app.draft.extend ? findEnt(app.draft.extend.id)?.e : null;
    const color = app.draft.type === 'wall' ? WALL_BY_ID[ext?.type ?? state.wallType].color : app.draft.type === 'zone' ? ZONE_BY_ID[state.zoneKind].color
      : pathColor(ext ?? { kind: state.terrainLine ?? state.pathKind, surface: state.roadSurface });
    ctx.beginPath();
    pts.forEach(([x, z], i) => (i ? ctx.lineTo(X(x), Y(z)) : ctx.moveTo(X(x), Y(z))));
    if (app.draft.type === 'zone' && pts.length > 2) ctx.closePath();
    ctx.strokeStyle = color; ctx.lineWidth = 3; ctx.setLineDash([6, 4]); ctx.stroke(); ctx.setLineDash([]);
  }

  // ручки вершин
  for (const m of handlesGroup.children) {
    const r = m.userData.mid || m.userData.bank !== undefined ? 4 : 6;
    ctx.beginPath(); ctx.arc(X(m.position.x), Y(-m.position.z), r, 0, Math.PI * 2);
    ctx.fillStyle = '#' + m.material.color.getHexString();
    ctx.fill();
    ctx.strokeStyle = '#111'; ctx.lineWidth = 1.5; ctx.stroke();
  }

  // кисть, «призрак» расставляемого объекта, линейка
  const zone = detailZoneBox();
  if (zone) {
    // рамка «Детализации»
    ctx.strokeStyle = brushRing.material.color.getStyle(); ctx.lineWidth = 1.5;
    ctx.strokeRect(X(zone.minX), Y(zone.maxZ), (zone.maxX - zone.minX) * kv, (zone.maxZ - zone.minZ) * kv);
  } else if (brushRing.visible && app.hit) {
    const rad = state.tool === 'scatter' ? state.scatterRadius : state.radius;
    ctx.beginPath(); ctx.arc(X(app.hit.x), Y(app.hit.z), rad * kv, 0, Math.PI * 2);
    ctx.strokeStyle = state.tool === 'scatter' ? '#9be27a' : '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
  }
  if (app.ghost?.visible) {
    const p = PRESET_BY_ID[state.placePreset];
    ctx.save();
    ctx.translate(X(app.ghost.position.x), Y(-app.ghost.position.z));
    ctx.rotate(state.ghostRot * DEG);
    const gw = Math.max(5, p.size[0] * kv), gd = Math.max(5, p.size[2] * kv);
    ctx.globalAlpha = 0.5; ctx.fillStyle = p.color; ctx.fillRect(-gw / 2, -gd / 2, gw, gd);
    ctx.globalAlpha = 1; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.strokeRect(-gw / 2, -gd / 2, gw, gd);
    ctx.beginPath(); ctx.moveTo(-gw / 4, -gd / 2); ctx.lineTo(gw / 4, -gd / 2); ctx.lineWidth = 3; ctx.stroke();
    ctx.restore();
  }
  ruler.draw2D(ctx, X, Y);
  drawPlaytest2D(ctx, X, Y, kv);
  drawScaleBar(ctx, kv, h);
}

// ======================= Миникарта =======================
export const minimap = new Minimap(viewport, { onJump: jumpTo });

/** Перенести камеру так, чтобы точка (x, z) оказалась в центре. */
export function jumpTo(x, z) {
  if (app.topView) { top.cx = x; top.cz = z; updateOrtho(); return; }
  const t = new THREE.Vector3(x, app.world.terrain.heightAt(x, z), -z);
  persp.position.add(t.clone().sub(orbit.target));
  orbit.target.copy(t);
}

const _ray = new THREE.Raycaster();
/** Область карты, которую видит камера: многоугольник [[x, z], ...]. */
function viewFootprint() {
  if (app.topView) {
    const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
    const hx = top.scale * aspect, hz = top.scale;
    return [[top.cx - hx, top.cz - hz], [top.cx + hx, top.cz - hz], [top.cx + hx, top.cz + hz], [top.cx - hx, top.cz + hz]];
  }
  const y0 = orbit.target.y;
  const far = persp.position.distanceTo(orbit.target) * 6;
  const out = [];
  for (const [nx, ny] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    _ray.setFromCamera(new THREE.Vector2(nx, ny), persp);
    const { origin: o, direction: d } = _ray.ray;
    let t = d.y < -1e-4 ? (y0 - o.y) / d.y : Infinity;
    if (!(t > 0) || t > far) {
      const hl = Math.hypot(d.x, d.z) || 1;
      out.push([o.x + (d.x / hl) * far, -(o.z + (d.z / hl) * far)]);
    } else out.push([o.x + d.x * t, -(o.z + d.z * t)]);
  }
  return out;
}

export function updateMinimap() {
  if (!state.minimap) return;
  const center = app.topView ? [top.cx, top.cz] : [orbit.target.x, -orbit.target.z];
  minimap.draw(app.world, viewFootprint(), center, hiddenIds(), underlayDrawable());
}
