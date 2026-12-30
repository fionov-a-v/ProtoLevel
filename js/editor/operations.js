// Операции над выбранным: удаление, копирование и буфер обмена, переименование, посадка на рельеф, фокус.

import * as THREE from 'three';
import { PRESET_BY_ID, ensurePrefabPreset } from '../catalog.js';
import { r2 } from '../geom.js';
import { keepWidths } from '../rivers.js';
import * as io from '../io.js';
import { t as tr } from '../i18n.js';
import { app, state } from './state.js';
import { $, PTS_TYPES, LAYERS, minPts, ptsOf, toast } from './common.js';
import { isLocked } from './groups.js';
import { refreshInspectorValues } from './inspector.js';
import { orbit, persp, top } from './scene.js';
import {
  buildVis, entCenter3, findEnt, history, idPrefix, markDirty, nextId, rebuildVis, removeVis, repaintOverlay,
} from './world.js';
import { isMulti, pickMeshEntity, select, selectMany, selectedEnts, updateHandles } from './selection.js';
import { setTool, snapXZ } from './tools.js';
import { updateOrtho } from './view.js';

// ======================= Операции =======================
export function placeObject() {
  const p = PRESET_BY_ID[state.placePreset];
  if (!p || !app.hit) return;
  const { x, z } = snapXZ(app.hit.x, app.hit.z);
  const o = io.normalizeObject({
    id: nextId(idPrefix({ type: 'object', e: { preset: p.id } })), kind: p.kind, preset: p.id,
    pos: [r2(x), r2(app.world.terrain.heightAt(x, z)), r2(z)],
    rotY: state.ghostRot, size: [...p.size],
  });
  history.record();
  app.world.objects.push(o);
  buildVis('object', o);
  select(o.id);
  markDirty();
  toast(tr('Поставлен {id}', { id: o.id }));
}

export function placeNote() {
  if (!app.hit) return;
  const target = pickMeshEntity();
  const tf = findEnt(target);
  history.record();
  const n = io.normalizeNote({
    id: nextId('note'), text: '',
    pos: [r2(app.hit.x), r2(app.hit.y), r2(app.hit.z)],
    attachedTo: tf && tf.type !== 'note' ? tf.e.id : null,
  });
  app.world.notes.push(n);
  buildVis('note', n);
  setTool('select');
  select(n.id);
  markDirty();
  setTimeout(() => $('#inspector-body [data-f="text"]')?.focus(), 0);
}

export function deleteSelected() {
  const f = findEnt(app.selectedId);
  if (!f) return;
  if (!isMulti() && app.activeVertex && app.activeVertex.id === app.selectedId && PTS_TYPES.includes(f.type)) {
    const pts = ptsOf(f.type, f.e);
    if (pts.length <= minPts(f.type)) { toast(tr('Минимум {n} точки — удалите объект целиком кнопкой «Удалить»', { n: minPts(f.type) }), true); return; }
    history.record();
    const old = pts.map((p) => [...p]);
    pts.splice(app.activeVertex.index, 1);
    if (f.e.heights) {
      f.e.heights.splice(app.activeVertex.index, 1);
      if (!f.e.heights.some(Number.isFinite)) { delete f.e.heights; delete f.e.followTerrain; }
    }
    if (f.e.kind === 'road') delete f.e.carved;
    if (f.type === 'path') keepWidths(f.e, old);
    app.activeVertex = null;
    rebuildVis(app.selectedId);
    updateHandles();
    refreshInspectorValues();
    markDirty();
    return;
  }
  const ids = [...app.selection].filter((id) => !isLocked(id));
  if (!ids.length) { toast(tr('Выбранное заблокировано (замок у группы) — разблокируйте, чтобы удалить'), true); return; }
  history.record();
  deleteEntities(ids);
  select(null);
  markDirty();
  toast(ids.length === 1 ? tr('Удалён {id}', { id: ids[0] }) : tr('Удалено элементов: {n}', { n: ids.length }));
}

function deleteEntities(ids) {
  const del = new Set(ids);
  let overlay = false;
  for (const id of ids) {
    const f = findEnt(id);
    if (!f) continue;
    const key = LAYERS[f.type];
    app.world[key] = app.world[key].filter((x) => x !== f.e);
    removeVis(id);
    if (f.type === 'zone' || f.type === 'path') overlay = true;
  }
  for (const n of app.world.notes) if (del.has(n.attachedTo)) { n.attachedTo = null; rebuildVis(n.id); }
  if (overlay) repaintOverlay();
}

/**
 * Скопировать сущности со сдвигом (dx, dz). Ссылки внутри копируемого набора (refs, attachedTo) переводятся на копии.
 * group: undefined — оставить группу как была, null — без группы, строка — id группы. Возвращает новые id.
 */
export function duplicateEntities(ids, { dx = 0, dz = 0, group } = {}) {
  const items = ids.map(findEnt).filter(Boolean).map((f) => ({ type: f.type, e: structuredClone(f.e) }));
  return insertClones(items, { dx, dz, group });
}

/**
 * Добавить в мир копии сущностей items [{ type, e }] (e уже скопированы), сдвинув на (dx, dz).
 * Новые id; refs и attachedTo внутри набора — на копии; группа, которой нет в мире, снимается.
 */
function insertClones(items, { dx = 0, dz = 0, group } = {}) {
  const map = new Map();
  const made = [];
  for (const { type, e: c } of items) {
    const old = c.id;
    c.id = nextId(idPrefix({ type, e: c }));
    if (type === 'object' || type === 'note') {
      c.pos[0] = r2(c.pos[0] + dx); c.pos[2] = r2(c.pos[2] + dz);
      if (type === 'object' && state.ground) c.pos[1] = r2(app.world.terrain.heightAt(c.pos[0], c.pos[2]));
      if (type === 'note') c.pos[1] = r2(app.world.terrain.heightAt(c.pos[0], c.pos[2]));
    } else {
      for (const p of ptsOf(type, c)) { p[0] = r2(p[0] + dx); p[1] = r2(p[1] + dz); }
      delete c.carved;
    }
    if (group === null) delete c.group;
    else if (group !== undefined) c.group = group;
    else if (c.group && !app.world.groups.some((g) => g.id === c.group)) delete c.group;
    if (type === 'object') ensurePrefabPreset(c);
    app.world[LAYERS[type]].push(c);
    map.set(old, c.id);
    made.push([type, c]);
  }
  for (const [type, c] of made) {
    if (c.refs) c.refs = c.refs.map((r) => map.get(r) ?? r);
    // приток копируется вместе с рекой — впадает в копию; без неё — отдельная река (копия сдвинута)
    if (c.joins) { if (map.has(c.joins)) c.joins = map.get(c.joins); else delete c.joins; }
    // заметка без своего объекта в наборе отцепляется: иначе копия висела бы поверх оригинала
    if (type === 'note' && c.attachedTo) c.attachedTo = map.get(c.attachedTo) ?? null;
  }
  for (const [type, c] of made) buildVis(type, c);
  if (made.some(([t]) => t === 'zone' || t === 'path')) repaintOverlay();
  return made.map(([, c]) => c.id);
}

// ======================= Буфер обмена (Ctrl+C / Ctrl+X / Ctrl+V) =======================
// Копия живёт в памяти и в localStorage: вставлять можно в другой мир и в другой вкладке.
const CLIPBOARD_KEY = 'protolevel.clipboard.v1';
let clipboard = null; // { items: [{ type, e }], cx, cz }

function readClipboard() {
  if (clipboard) return clipboard;
  try {
    const c = JSON.parse(localStorage.getItem(CLIPBOARD_KEY) ?? 'null');
    if (c?.format === 'protolevel/clipboard' && Array.isArray(c.items)) clipboard = c;
  } catch { /* битая запись — как пустой буфер */ }
  return clipboard;
}

/** Скопировать выбранное в буфер. Возвращает число скопированных элементов. */
export function copySelected({ quiet = false } = {}) {
  const ents = selectedEnts();
  if (!ents.length) return 0;
  const b = boundsOf(ents.map((f) => f.e.id));
  clipboard = {
    format: 'protolevel/clipboard',
    items: ents.map((f) => ({ type: f.type, e: structuredClone(f.e) })),
    cx: (b.minX + b.maxX) / 2, cz: (b.minZ + b.maxZ) / 2,
  };
  try { localStorage.setItem(CLIPBOARD_KEY, JSON.stringify(clipboard)); } catch { /* только в памяти */ }
  if (!quiet) toast(tr('Скопировано: {n} · Ctrl+V — вставить под курсором', { n: ents.length }), false, true);
  return ents.length;
}

export function cutSelected() {
  const ids = [...app.selection].filter((id) => !isLocked(id));
  if (!ids.length) return;
  selectMany(ids);
  const n = copySelected({ quiet: true });
  if (!n) return;
  history.record();
  deleteEntities(ids);
  select(null);
  markDirty();
  toast(tr('Вырезано: {n} · Ctrl+V — вставить под курсором', { n }), false, true);
}

/** Вставить буфер: центр копии — под курсором (или рядом с оригиналом, если курсор не над картой). */
export function pasteClipboard() {
  const c = readClipboard();
  if (!c?.items.length) { toast(tr('Буфер пуст: выберите элементы и нажмите Ctrl+C'), true); return; }
  let tx, tz;
  if (app.hit) ({ x: tx, z: tz } = snapXZ(app.hit.x, app.hit.z));
  else { tx = c.cx + 5; tz = c.cz; }
  const items = [];
  for (const { type, e } of c.items) {
    const norm = io.NORMALIZE_ALL[LAYERS[type]];
    if (norm) items.push({ type, e: norm(structuredClone(e)) });
  }
  if (!items.length) return;
  history.record();
  const ids = insertClones(items, { dx: r2(tx - c.cx), dz: r2(tz - c.cz) });
  if (state.tool !== 'select') setTool('select');
  selectMany(ids);
  markDirty();
  toast(tr('Вставлено: {n}', { n: ids.length }), false, true);
}

/** Габарит набора сущностей на плоскости: { minX, minZ, maxX, maxZ } или null. */
export function boundsOf(ids) {
  let b = null;
  const add = (x, z) => {
    if (!b) b = { minX: x, minZ: z, maxX: x, maxZ: z };
    else { b.minX = Math.min(b.minX, x); b.minZ = Math.min(b.minZ, z); b.maxX = Math.max(b.maxX, x); b.maxZ = Math.max(b.maxZ, z); }
  };
  for (const id of ids) {
    const f = findEnt(id);
    if (!f) continue;
    if (f.type === 'object') { const r = Math.max(f.e.size[0], f.e.size[2]) / 2; add(f.e.pos[0] - r, f.e.pos[2] - r); add(f.e.pos[0] + r, f.e.pos[2] + r); }
    else if (f.type === 'note') add(f.e.pos[0], f.e.pos[2]);
    else for (const [x, z] of ptsOf(f.type, f.e)) add(x, z);
  }
  return b;
}

export function duplicateSelected() {
  const ents = selectedEnts();
  if (!ents.length) return;
  if (!isMulti()) {
    const f = ents[0];
    if (f.type === 'note') return;
    history.record();
    const dx = f.type === 'object' ? Math.max(2, f.e.size[0] + 1) : 5;
    const [id] = duplicateEntities([f.e.id], { dx });
    select(id);
    markDirty();
    return;
  }
  history.record();
  const b = boundsOf([...app.selection]);
  const ids = duplicateEntities([...app.selection], { dx: Math.ceil(Math.min(60, b.maxX - b.minX)) + 5 });
  selectMany(ids);
  markDirty();
  toast(tr('Скопировано элементов: {n} (сдвиг на восток)', { n: ids.length }), false, true);
}

export function renameEntity(f, raw, input) {
  const id = raw.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  if (!id) { toast(tr('ID: только латиница, цифры и _'), true); input.value = f.e.id; return; }
  if (id === f.e.id) { input.value = id; return; }
  if (findEnt(id)) { toast(tr('ID «{id}» уже занят', { id }), true); input.value = f.e.id; return; }
  history.record();
  const old = f.e.id;
  removeVis(old);
  f.e.id = id;
  // обновить ссылки на старый id
  for (const n of app.world.notes) if (n.attachedTo === old) n.attachedTo = id;
  for (const key of ['zones', 'paths']) for (const e of app.world[key]) e.refs = e.refs.map((r) => (r === old ? id : r));
  for (const p of app.world.paths) if (p.joins === old) p.joins = id;
  buildVis(f.type, f.e);
  app.selectedId = id;
  select(id);
  markDirty();
}

export function rotateSelected(deg) {
  const objs = selectedEnts().filter((f) => f.type === 'object' && !isLocked(f.e.id));
  if (!objs.length) return;
  history.record();
  for (const f of objs) {
    f.e.rotY = ((f.e.rotY + deg) % 360 + 360) % 360;
    rebuildVis(f.e.id);
  }
  refreshInspectorValues();
  markDirty();
}

export function dropToGround() {
  const list = selectedEnts().filter((f) => (f.type === 'object' || f.type === 'note') && !isLocked(f.e.id));
  if (!list.length) return;
  history.record();
  for (const f of list) {
    f.e.pos[1] = r2(app.world.terrain.heightAt(f.e.pos[0], f.e.pos[2]));
    rebuildVis(f.e.id);
  }
  refreshInspectorValues();
  markDirty();
}

export function focusSelected() {
  const f = findEnt(app.selectedId);
  let target = f ? entCenter3(f) : app.hit ? new THREE.Vector3(app.hit.x, app.hit.y, -app.hit.z) : null;
  if (!target) return;
  let span = 10;
  const mb = isMulti() ? boundsOf([...app.selection]) : null;
  if (mb) {
    const cx = (mb.minX + mb.maxX) / 2, cz = (mb.minZ + mb.maxZ) / 2;
    target = new THREE.Vector3(cx, app.world.terrain.heightAt(cx, cz), -cz);
    span = Math.max(10, mb.maxX - mb.minX, mb.maxZ - mb.minZ);
  }
  if (app.topView) {
    top.cx = target.x; top.cz = -target.z;
    if (mb) top.scale = Math.max(10, span * 0.7);
    updateOrtho();
    return;
  }
  if (mb) { /* span уже посчитан */ }
  else if (f?.type === 'object') span = Math.max(...f.e.size);
  else if (f && PTS_TYPES.includes(f.type)) {
    const pts = ptsOf(f.type, f.e);
    const xs = pts.map((p) => p[0]), zs = pts.map((p) => p[1]);
    span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs));
  }
  const offset = persp.position.clone().sub(orbit.target);
  offset.setLength(Math.max(8, span * 1.6));
  orbit.target.copy(target);
  persp.position.copy(target).add(offset);
}
