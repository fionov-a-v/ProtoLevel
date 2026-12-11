import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import {
  BRUSHES, PATH_BY_ID, PATH_KINDS, PRESET_BY_ID, ROAD_SURFACES, SURFACE_BY_ID, TERRAIN_LAYERS, WALL_BY_ID,
  WALL_TYPES, ZONE_BY_ID, ZONE_KINDS, pathColor,
} from './catalog.js';
import { MAX_TERRAIN_SIDE, Terrain } from './terrain.js';
import { applyTransform, buildObjectMesh, readTransform } from './objects.js';
import {
  buildNote, buildPath, buildWall, buildZone, disposeVisual, labelOf, paintOverlay, setLineResolution,
} from './annotations.js';
import { centroid, distToPolyline, pointInPolygon, polygonArea, r2, segmentsOf } from './geom.js';
import { History } from './history.js';
import * as io from './io.js';
import { drawEntities, renderTopdown } from './map2d.js';
import { buildBrief } from './brief.js';
import { SCATTER_PRESETS, ScatterView, eraseDab, scatterCount, scatterDab } from './scatter.js';
import { Minimap, View2DRenderer, drawScaleBar, drawViewGrid, terrainBase, webglAvailable } from './view2d.js';
import { Ruler, summaryText } from './ruler.js';
import { LANGS, getLang, setLang, t as tr, translateDom } from './i18n.js';
import { app, state } from './editor/state.js';
import {
  $, AUTOSAVE_KEY, DEG, DRAW_TOOLS, LAYERS, LEGACY_AUTOSAVE_KEY, esc, isClosed, minPts, ptsOf, toast,
} from './editor/common.js';
import { aiText, redo, saveProject, undo } from './editor/files.js';
import { buildLeftPanel, setLayer } from './editor/left-panel.js';
import { createGroup, groupAction, groupOf, hiddenIds, isHidden, isLocked, renderGroups } from './editor/groups.js';
import { applyUnderlay, renderUnderlayPanel, underlayDrawable } from './editor/underlay.js';
import { loadCatalog, registerCatalog, renderPrefabPanel } from './editor/prefabs.js';
import { renderSceneList } from './editor/scene-list.js';
import { refreshInspectorValues, renderInspector } from './editor/inspector.js';

// Язык интерфейса: статичную разметку переводим сразу, остальное переводится при отрисовке (tr()).
// Смена языка — через перезагрузку: проект в автосохранении, так проще и надёжнее, чем перерисовывать всё.
document.documentElement.lang = getLang();
document.title = tr(document.title.trim()); // i18n-ok: заголовок из index.html, ключ есть в словаре
translateDom(document.body);
{
  const sel = $('#lang-select');
  sel.innerHTML = LANGS.map((l) => `<option value="${l.id}">${l.label}</option>`).join('');
  sel.value = getLang();
  sel.addEventListener('change', () => {
    // перезагрузка: сначала дописать автосохранение, иначе последние правки (до 0,7 с) пропадут
    if (saveTimer && !autosaveNow()) { sel.value = getLang(); return; }
    setLang(sel.value);
    location.reload();
  });
}

// ======================= Ошибки на экран =======================
// Чёрный экран без объяснений хуже любой ошибки: показываем её прямо во вьюпорте.
const shownErrors = new Set();
function showError(msg) {
  const text = String(msg).slice(0, 2000);
  if (shownErrors.has(text)) return;
  shownErrors.add(text);
  let box = $('#error-box');
  if (!box) {
    box = document.createElement('div');
    box.id = 'error-box';
    box.innerHTML = `<b>${tr('Ошибка — пришлите этот текст разработчику')}</b><button title="${tr('Скрыть')}">×</button><pre></pre>`;
    box.querySelector('button').onclick = () => box.remove();
    $('#viewport').appendChild(box);
  }
  box.querySelector('pre').textContent += text + '\n\n';
  console.error(msg);
}
window.addEventListener('error', (e) => showError(`${e.message}\n${e.filename}:${e.lineno}:${e.colno}\n${e.error?.stack ?? ''}`));
window.addEventListener('unhandledrejection', (e) => showError(e.reason?.stack ?? e.reason));

// ======================= Three.js =======================
const viewport = $('#viewport');
// Без WebGL (или с ?2d в адресе) редактор работает в 2D-режиме: вид сверху на Canvas 2D.
// Сцена Three всё равно строится — по ней считаются выбор, перетаскивание и подписи.
app.mode2d = new URLSearchParams(location.search).has('2d');
app.mode2dReason = app.mode2d ? tr('выбран в адресе (?2d)') : '';
if (!app.mode2d) {
  try {
    if (!webglAvailable() && !window.PL_FAKE_WEBGL) throw new Error(tr('браузер не дал WebGL-контекст'));
    app.renderer = new THREE.WebGLRenderer({ antialias: true });
  } catch (e) {
    app.mode2d = true;
    app.mode2dReason = tr('WebGL недоступен: {msg}', { msg: e.message });
    console.warn(app.mode2dReason);
  }
}
if (app.mode2d) app.renderer = new View2DRenderer();
app.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
if (app.renderer.debug) {
  app.renderer.debug.onShaderError = (gl, program, vs, fs) => {
    const log = (sh) => (gl.getShaderInfoLog(sh) || '').trim();
    showError(`${tr('Ошибка шейдера:')}\n${gl.getProgramInfoLog(program) || ''}\nVS: ${log(vs)}\nFS: ${log(fs)}`);
  };
}
viewport.appendChild(app.renderer.domElement);
const canvas = app.renderer.domElement;
export const labelRenderer = new CSS2DRenderer();
labelRenderer.domElement.className = 'label-layer';
viewport.appendChild(labelRenderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color('#a9c4dc');
scene.add(new THREE.HemisphereLight('#e4f0ff', '#4a4636', 1.5));
const sun = new THREE.DirectionalLight('#fff4e0', 1.7);
sun.position.set(-50, 100, 35);
scene.add(sun);

const objectsRoot = new THREE.Group();
const annoRoot = new THREE.Group();
const handlesGroup = new THREE.Group();
scene.add(objectsRoot, annoRoot, handlesGroup);
export const vis = new Map(); // id → Object3D

// Колесо регистрируем раньше OrbitControls, чтобы перехватывать его в виде сверху и для радиуса кисти.
canvas.addEventListener('wheel', onWheel, { passive: false });

const persp = new THREE.PerspectiveCamera(55, 1, 0.3, 6000);
const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 6000);
ortho.up.set(0, 0, -1); // экран «вверх» = север
app.camera = persp;
const top = { cx: 128, cz: 128, scale: 150 };

const orbit = new OrbitControls(persp, canvas);
orbit.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
orbit.enableDamping = true;
orbit.dampingFactor = 0.15;
orbit.maxPolarAngle = Math.PI * 0.495;
orbit.screenSpacePanning = false;
orbit.zoomToCursor = true;
orbit.maxDistance = 2500;

const tc = new TransformControls(persp, canvas);
tc.setSize(0.9);
scene.add(tc.getHelper());
tc.addEventListener('dragging-changed', (e) => {
  orbit.enabled = !e.value && !app.topView;
  if (e.value) history.record();
  else { markDirty(); renderSceneList(); }
});
tc.addEventListener('objectChange', onTransformChange);

const selBox3 = new THREE.Box3();
const selBox = new THREE.Box3Helper(selBox3, 0xffd84a);
selBox.material.depthTest = false;
selBox.renderOrder = 10;
selBox.visible = false;
scene.add(selBox);

// Кольцо кисти
const RING_N = 72;
const ringGeo = new THREE.BufferGeometry();
ringGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(RING_N * 3), 3));
const brushRing = new THREE.LineLoop(ringGeo, new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.9 }));
brushRing.renderOrder = 11;
brushRing.frustumCulled = false;
brushRing.visible = false;
scene.add(brushRing);
export const scatterView = new ScatterView(scene);
const ruler = new Ruler(scene);

// Ручки вершин
const hGeo = new THREE.SphereGeometry(1, 12, 8);
hGeo.userData.shared = true;
const hMat = new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false });
const hMatActive = new THREE.MeshBasicMaterial({ color: 0xffd84a, depthTest: false });
const hMatMid = new THREE.MeshBasicMaterial({ color: 0x9fb4c8, depthTest: false, transparent: true, opacity: 0.75 });
const hMatFirst = new THREE.MeshBasicMaterial({ color: 0x3ccf6a, depthTest: false });

let ghost = null;
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
let pointerInside = false;
let stroke = null;
let panDrag = null;
let vdrag = null;
let bodyDrag = null; // перетаскивание стены/зоны/пути/заметки целиком
let scatterStroke = null; // мазок кисти разброса
let boxSel = null;        // рамка выбора (Shift+перетаскивание): { x0, y0, x1, y1 } в координатах окна

// ======================= История / автосохранение =======================
export const history = new History(
  () => ({
    terrain: app.world.terrain.snapshot(),
    layers: JSON.stringify({ ...Object.fromEntries(io.LAYER_KEYS.map((k) => [k, app.world[k]])), scatter: app.world.scatter ?? {}, groups: app.world.groups ?? [] }),
  }),
  (snap) => {
    const T = app.world.terrain;
    if (T.sameShape(snap.terrain)) {
      T.heights.set(snap.terrain.heights);
      T.splat.set(snap.terrain.splat);
      T.refreshAll();
    } else {
      // undo/redo расширения карты — другой размер террейна
      swapTerrain(new Terrain({ ...snap.terrain, cell: T.cell, maxHeight: T.maxHeight }));
    }
    Object.assign(app.world, JSON.parse(snap.layers));
    rebuildAll();
    selectMany([...app.selection].filter((id) => findEnt(id) && !isHidden(id) && !isLocked(id)));
  }
);

let saveTimer = null;
export function markDirty() {
  minimap.invalidate();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(autosaveNow, 700);
}
function autosaveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  try {
    const proj = io.serializeProject(app.world);
    if (proj.catalog) proj.catalog = { ...proj.catalog, items: proj.catalog.items.map(({ preview, ...rest }) => rest) };
    localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(proj));
    return true;
  } catch (e) {
    console.warn('autosave failed', e);
    toast(tr('Автосохранение не удалось (мало места в браузере) — сохраните проект в файл'), true);
    return false;
  }
}

// ======================= Мир и сущности =======================
export function setWorld(w) {
  cancelDraft();
  if (app.world) { scene.remove(app.world.terrain.mesh); app.world.terrain.dispose(); }
  app.world = w;
  app.world.groups ??= [];
  app.world.underlay ??= null;
  registerCatalog();
  scene.add(app.world.terrain.mesh);
  app.world.terrain.setGrid($('#opt-grid').checked);
  updateMapSizeInfo();
  $('#world-name').value = app.world.name;
  state.flattenHeight = r2(app.world.terrain.heightAt(...app.world.terrain.center));
  $('#flatten-height').value = state.flattenHeight;
  rebuildAll();
  select(null);
  history.clear();
  frameWorld();
  applyUnderlay();
  renderUnderlayPanel();
  renderPrefabPanel();
  ruler.clear();
  minimap.invalidate();
}

function frameWorld() {
  const T = app.world.terrain;
  const [cx, cz] = T.center;
  const s = Math.max(T.sizeX, T.sizeZ);
  const h = T.heightAt(cx, cz);
  orbit.target.set(cx, h, -cz);
  persp.position.set(cx, h + s * 0.45, -cz + s * 0.62);
  orbit.update();
  top.cx = cx; top.cz = cz; top.scale = s * 0.58;
  updateOrtho();
}

/** Заменить террейн (расширение карты, undo расширения). */
function swapTerrain(t) {
  const old = app.world.terrain;
  scene.remove(old.mesh);
  old.dispose();
  app.world.terrain = t;
  scene.add(t.mesh);
  t.setGrid($('#opt-grid').checked);
  updateOrtho();
  updateMapSizeInfo();
}

function updateMapSizeInfo() {
  const t = app.world.terrain, b = t.bounds;
  $('#map-size-info').textContent = tr('{sx} × {sz} м · X {x0}…{x1}, Z {z0}…{z1}', { sx: t.sizeX, sz: t.sizeZ, x0: b.minX, x1: b.maxX, z0: b.minZ, z1: b.maxZ });
}

const DIR_LABEL = { north: 'север', south: 'юг', east: 'восток', west: 'запад' }; // i18n-key
export function extendMap(dir) {
  const T = app.world.terrain;
  const amount = state.extendStep;
  const along = dir === 'north' || dir === 'south' ? T.sizeZ : T.sizeX;
  if (along + amount > MAX_TERRAIN_SIDE) {
    toast(tr('Сторона карты не может превышать {max} м (сейчас {n} м). Большие миры — с разбивкой на чанки, позже.', { max: MAX_TERRAIN_SIDE, n: along }), true);
    return;
  }
  history.record();
  swapTerrain(T.extended(dir, amount));
  rebuildDraped();
  repaintOverlay();
  markDirty();
  const t = app.world.terrain;
  toast(tr('Карта расширена на {n} м на {dir}: теперь {sx}×{sz} м', { n: amount, dir: tr(DIR_LABEL[dir]), sx: t.sizeX, sz: t.sizeZ }), false, true);
}

export function findEnt(id) {
  if (!id || !app.world) return null;
  for (const [type, key] of Object.entries(LAYERS)) {
    const e = app.world[key].find((x) => x.id === id);
    if (e) return { type, e };
  }
  return null;
}
export function allIds() {
  const s = new Set();
  for (const key of Object.values(LAYERS)) for (const e of app.world[key]) s.add(e.id);
  return s;
}
function nextId(prefix) {
  const re = new RegExp(`^${prefix}_(\\d+)$`);
  let max = 0;
  for (const id of allIds()) { const m = id.match(re); if (m) max = Math.max(max, +m[1]); }
  return `${prefix}_${String(max + 1).padStart(2, '0')}`;
}
function idPrefix({ type, e }) {
  // префаб из каталога: "prefab:barn_a" → id "barn_a_01" (id — только латиница, цифры и _)
  const obj = String(e.preset).replace(/^prefab:/, '').toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'prefab';
  return { object: obj, wall: e.type, zone: `zone_${e.kind}`, path: e.kind, note: 'note' }[type];
}

function noteAnchor(n) {
  const t = findEnt(n.attachedTo);
  if (t?.type === 'object') return new THREE.Vector3(t.e.pos[0], t.e.pos[1] + t.e.size[1], -t.e.pos[2]);
  return new THREE.Vector3(n.pos[0], n.pos[1], -n.pos[2]);
}

function buildVis(type, e) {
  const T = app.world.terrain;
  let g;
  if (type === 'object') {
    g = buildObjectMesh(e);
    const el = document.createElement('div');
    el.className = 'obj-label';
    el.textContent = labelOf(e);
    const label = new CSS2DObject(el);
    label.center.set(0.5, 1);
    label.position.set(0, 1.05, 0);
    g.add(label);
    g.userData.label = label;
    objectsRoot.add(g);
  } else {
    if (type === 'wall') g = buildWall(e, T);
    else if (type === 'zone') g = buildZone(e, T);
    else if (type === 'path') g = buildPath(e, T);
    else {
      g = buildNote(e, noteAnchor(e));
      const card = g.children.find((c) => c.isCSS2DObject);
      card.element.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        ev.stopPropagation();
        if (state.tool !== 'select') setTool('select');
        select(e.id);
      });
    }
    annoRoot.add(g);
  }
  g.userData.entId = e.id;
  g.userData.type = type;
  g.visible = !groupOf(e)?.hidden;
  vis.set(e.id, g);
  markLabels(g, app.selection.has(e.id));
  return g;
}

function removeVis(id) {
  const g = vis.get(id);
  if (!g) return;
  disposeVisual(g);
  g.parent?.remove(g);
  vis.delete(id);
}

export function rebuildVis(id) {
  const f = findEnt(id);
  if (!f) { removeVis(id); return; }
  const g = vis.get(id);
  if (f.type === 'object' && g) {
    applyTransform(g, f.e);
    g.userData.label.element.textContent = labelOf(f.e);
  } else {
    removeVis(id);
    buildVis(f.type, f.e);
  }
  if (f.type === 'zone' || f.type === 'path') repaintOverlay();
  if (app.selection.has(id)) updateSelBox();
}

export function rebuildAll() {
  app.world.scatter ??= {};
  scatterView.clear();
  scatterView.rebuild(app.world);
  renderScatterCounts();
  for (const id of [...vis.keys()]) removeVis(id);
  for (const [type, key] of Object.entries(LAYERS)) for (const e of app.world[key]) buildVis(type, e);
  repaintOverlay();
  renderSceneList();
  renderGroups();
  minimap.invalidate();
}

/** После изменения рельефа: стены, зоны и пути заново «ложатся» на землю. */
export function rebuildDraped() {
  for (const key of ['walls', 'zones', 'paths']) for (const e of app.world[key]) { removeVis(e.id); buildVis(key === 'walls' ? 'wall' : key === 'zones' ? 'zone' : 'path', e); }
  scatterView.rebuild(app.world); // деревья заново встают на рельеф
  updateHandles();
  if (app.selection.size) updateSelBox();
}

export function repaintOverlay() { paintOverlay(app.world.terrain, app.world, app.selection, hiddenIds()); }

function markLabels(g, on) {
  g.traverse((o) => { if (o.isCSS2DObject) o.element.classList.toggle('selected', on); });
}

function entCenter3({ type, e }) {
  if (type === 'object') return new THREE.Vector3(e.pos[0], e.pos[1] + e.size[1] / 2, -e.pos[2]);
  if (type === 'note') return noteAnchor(e);
  const [x, z] = centroid(ptsOf(type, e));
  return new THREE.Vector3(x, app.world.terrain.heightAt(x, z), -z);
}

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

function updateSelBox() {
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

function onTransformChange() {
  const f = findEnt(app.selectedId);
  if (f?.type !== 'object') return;
  const g = vis.get(app.selectedId);
  if (state.ground && tc.getMode() === 'translate') g.position.y = app.world.terrain.heightAt(g.position.x, -g.position.z);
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
  if (!f || isMulti() || state.tool !== 'select' || !DRAW_TOOLS.includes(f.type) || isLocked(f.e.id)) return;
  const pts = ptsOf(f.type, f.e);
  pts.forEach((p, i) => add(p, app.activeVertex?.index === i ? hMatActive : hMat, { index: i }));
  segmentsOf(pts, isClosed(f.type, f.e)).forEach(([a, b], i) => add([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], hMatMid, { insert: i + 1, mid: true }));
}

function pickHandle() {
  if (!handlesGroup.children.length || app.draft) return null;
  handlesGroup.updateMatrixWorld(true);
  raycaster.setFromCamera(pointer, app.camera);
  const h = raycaster.intersectObjects(handlesGroup.children, false)[0];
  return h ? h.object.userData : null;
}

/** Объект/стена/булавка заметки под курсором (если не закрыты рельефом). */
function pickMeshEntity() {
  objectsRoot.updateMatrixWorld(true);
  annoRoot.updateMatrixWorld(true);
  raycaster.setFromCamera(pointer, app.camera);
  raycaster.camera = app.camera;
  const targets = [];
  for (const g of vis.values()) if (['object', 'wall', 'note'].includes(g.userData.type) && g.visible && !isLocked(g.userData.entId)) targets.push(g);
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

function pxToMeters(px) {
  const h = Math.max(1, canvas.clientHeight);
  if (app.topView) return (px * 2 * top.scale) / h;
  const d = app.hit ? persp.position.distanceTo(new THREE.Vector3(app.hit.x, app.hit.y, -app.hit.z)) : 50;
  return (px * 2 * d * Math.tan((persp.fov * DEG) / 2)) / h;
}

function pickAny() {
  const m = pickMeshEntity();
  if (m) return m;
  if (!app.hit) return null;
  const p = [app.hit.x, app.hit.z];
  let best = null, bd = pxToMeters(10);
  const ok = (e) => !isHidden(e.id) && !isLocked(e.id);
  for (const e of app.world.paths.filter(ok)) { const d = distToPolyline(p, e.points, e.closed) - (e.width || 0) / 2; if (d < bd) { bd = d; best = e.id; } }
  for (const e of app.world.walls.filter(ok)) { const d = distToPolyline(p, e.points, e.closed) - e.thickness / 2; if (d < bd) { bd = d; best = e.id; } }
  if (best) return best;
  let za = Infinity;
  for (const e of app.world.zones.filter(ok)) {
    if (e.polygon.length >= 3 && pointInPolygon(p, e.polygon)) { const a = polygonArea(e.polygon); if (a < za) { za = a; best = e.id; } }
  }
  return best;
}

// ======================= Операции =======================
function placeObject() {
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

function placeNote() {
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
  if (!isMulti() && app.activeVertex && app.activeVertex.id === app.selectedId && DRAW_TOOLS.includes(f.type)) {
    const pts = ptsOf(f.type, f.e);
    if (pts.length <= minPts(f.type)) { toast(tr('Минимум {n} точки — удалите объект целиком кнопкой «Удалить»', { n: minPts(f.type) }), true); return; }
    history.record();
    pts.splice(app.activeVertex.index, 1);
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
  const map = new Map();
  const made = [];
  for (const id of ids) {
    const f = findEnt(id);
    if (!f) continue;
    const c = structuredClone(f.e);
    c.id = nextId(idPrefix(f));
    if (f.type === 'object' || f.type === 'note') {
      c.pos[0] = r2(c.pos[0] + dx); c.pos[2] = r2(c.pos[2] + dz);
      if (f.type === 'object' && state.ground) c.pos[1] = r2(app.world.terrain.heightAt(c.pos[0], c.pos[2]));
    } else {
      for (const p of ptsOf(f.type, c)) { p[0] = r2(p[0] + dx); p[1] = r2(p[1] + dz); }
      delete c.carved;
    }
    if (group === null) delete c.group; else if (group !== undefined) c.group = group;
    app.world[LAYERS[f.type]].push(c);
    map.set(id, c.id);
    made.push([f.type, c]);
  }
  for (const [type, c] of made) {
    if (c.refs) c.refs = c.refs.map((r) => map.get(r) ?? r);
    // заметка без своего объекта в наборе отцепляется: иначе копия висела бы поверх оригинала
    if (type === 'note' && c.attachedTo) c.attachedTo = map.get(c.attachedTo) ?? null;
  }
  for (const [type, c] of made) buildVis(type, c);
  if (made.some(([t]) => t === 'zone' || t === 'path')) repaintOverlay();
  return made.map(([, c]) => c.id);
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
  buildVis(f.type, f.e);
  app.selectedId = id;
  select(id);
  markDirty();
}

function rotateSelected(deg) {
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
  else if (f && DRAW_TOOLS.includes(f.type)) {
    const pts = ptsOf(f.type, f.e);
    const xs = pts.map((p) => p[0]), zs = pts.map((p) => p[1]);
    span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs));
  }
  const offset = persp.position.clone().sub(orbit.target);
  offset.setLength(Math.max(8, span * 1.6));
  orbit.target.copy(target);
  persp.position.copy(target).add(offset);
}

// ======================= Рисование стен / зон / путей =======================
function addDraftPoint() {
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

function finishDraft() {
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

function cancelDraft() {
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
  ghost = buildObjectMesh({ id: '__ghost', preset: presetId, pos: [0, 0, 0], rotY: state.ghostRot, size: p.size }, { ghost: true });
  ghost.visible = false;
  scene.add(ghost);
  updateModeHint();
  updateHover();
}

export function cancelPlacement(backToSelect = true) {
  if (ghost) { scene.remove(ghost); ghost = null; }
  state.placePreset = null;
  document.querySelectorAll('[data-preset]').forEach((b) => b.classList.remove('active'));
  if (backToSelect && state.tool === 'place') setTool('select');
}

function snapXZ(x, z) {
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
function scatterAt(x, z) {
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
function updateRuler() { updateRulerInfo(ruler.update(app.world.terrain)); }
function updateRulerInfo(m) {
  const el = $('#status-ruler');
  if (el) el.textContent = m ? summaryText(m) : '';
}

// ======================= Рамка выбора =======================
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

function updateHover() {
  if (!app.world) return;
  raycaster.setFromCamera(pointer, app.camera);
  app.hit = pointerInside ? app.world.terrain.raycast(raycaster.ray) : null;
  $('#status-pos').textContent = app.hit
    ? `X ${app.hit.x.toFixed(1)}   Z ${app.hit.z.toFixed(1)}   ${tr('высота {h} м', { h: app.hit.y.toFixed(2) })}   ${TERRAIN_LAYERS[app.world.terrain.layerAt(app.hit.x, app.hit.z)]?.label ?? ''}`
    : '—';

  brushRing.visible = (state.tool === 'terrain' || state.tool === 'scatter') && !!app.hit;
  if (brushRing.visible) {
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

  if (ghost) {
    ghost.visible = !!app.hit;
    if (app.hit) {
      const { x, z } = snapXZ(app.hit.x, app.hit.z);
      ghost.position.set(x, app.world.terrain.heightAt(x, z), -z);
      ghost.rotation.y = -state.ghostRot * DEG;
    }
  }
}

canvas.addEventListener('pointerenter', () => { pointerInside = true; });
canvas.addEventListener('pointerleave', () => { pointerInside = false; if (!stroke) { updateHover(); if (app.draft) updateDraftPreview(); } });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

canvas.addEventListener('pointermove', (e) => {
  pointerInside = true;
  updatePointer(e);
  if (panDrag) {
    const mpp = (2 * top.scale) / canvas.clientHeight;
    top.cx -= (e.clientX - panDrag.x) * mpp;
    top.cz += (e.clientY - panDrag.y) * mpp;
    panDrag.x = e.clientX; panDrag.y = e.clientY;
    updateOrtho();
  }
  if (stroke) stroke.invert = e.shiftKey;
  if (boxSel) { boxSel.x1 = e.clientX; boxSel.y1 = e.clientY; updateBoxEl(); return; }
  updateHover();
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
  if (vdrag && app.hit) {
    const f = findEnt(app.selectedId);
    if (f) {
      const { x, z } = snapXZ(app.hit.x, app.hit.z);
      ptsOf(f.type, f.e)[vdrag.index] = [r2(x), r2(z)];
      delete f.e.carved; // путь сдвинут — старая врезка уже не под ним
      rebuildVis(app.selectedId);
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
      if (e.altKey && state.brush === 'flatten') {
        state.flattenHeight = r2(app.hit.y);
        state.flattenFixed = true;
        $('#flatten-height').value = state.flattenHeight;
        $('#flatten-fixed').checked = true;
        toast(tr('Высота выравнивания: {h} м', { h: state.flattenHeight }));
        return;
      }
      history.record();
      stroke = { target: state.flattenFixed ? state.flattenHeight : app.hit.y, invert: e.shiftKey };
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
    history.record();
    let index = h.index;
    if (h.mid) {
      const { x, z } = snapXZ(app.hit.x, app.hit.z);
      pts.splice(h.insert, 0, [r2(x), r2(z)]);
      index = h.insert;
      rebuildVis(app.selectedId);
    }
    app.activeVertex = { id: app.selectedId, index };
    vdrag = { index };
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
  if (app.draft) finishDraft();
  if (state.tool === 'ruler' && ruler.active) { ruler.finish(); updateRuler(); }
});

window.addEventListener('pointerup', () => {
  if (stroke) { stroke = null; rebuildDraped(); markDirty(); }
  if (scatterStroke) {
    if (!scatterStroke.changed) history.discard();
    scatterStroke = null;
    markDirty();
    renderScatterCounts();
  }
  if (vdrag) { vdrag = null; markDirty(); }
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
  if (e.target.closest?.('input, textarea, select')) {
    if (e.key === 'Escape') e.target.blur();
    return;
  }
  if (document.querySelector('dialog[open]')) return;
  const ctrl = e.ctrlKey || e.metaKey;
  const code = e.code;
  if (ctrl) {
    if (code === 'KeyZ') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if (code === 'KeyY') { e.preventDefault(); redo(); }
    else if (code === 'KeyS') { e.preventDefault(); saveProject(); }
    else if (code === 'KeyD') { e.preventDefault(); duplicateSelected(); }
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
      app.draft.points.pop();
      if (!app.draft.points.length) cancelDraft(); else { updateDraftPreview(); updateHandles(); }
      e.preventDefault(); return;
    }
    if (code === 'Escape') { cancelDraft(); e.preventDefault(); return; }
  }
  const digit = code.match(/^Digit([1-6])$/);
  if (digit) { setBrush(BRUSHES[+digit[1] - 1].id); return; }
  switch (code) {
    case 'KeyV': setTool('select'); break;
    case 'KeyB': setTool('terrain'); break;
    case 'KeyW': setTool('wall'); break;
    case 'KeyZ': setTool('zone'); break;
    case 'KeyP': setTool('path'); break;
    case 'KeyN': setTool('note'); break;
    case 'KeyL': setTool('scatter'); break;
    case 'KeyM': setTool('ruler'); break;
    case 'KeyT': setTopView(!app.topView); break;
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
      if (state.tool === 'place') cancelPlacement();
      else if (state.tool !== 'select') setTool('select');
      else if (app.activeVertex) { app.activeVertex = null; updateHandles(); }
      else select(null);
      break;
    default: return;
  }
  e.preventDefault();
});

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

function updateOrtho() {
  const aspect = Math.max(0.1, canvas.clientWidth / Math.max(1, canvas.clientHeight));
  ortho.left = -top.scale * aspect; ortho.right = top.scale * aspect;
  ortho.top = top.scale; ortho.bottom = -top.scale;
  ortho.position.set(top.cx, (app.world?.terrain.maxHeight ?? 100) + 500, -top.cz);
  ortho.lookAt(top.cx, 0, -top.cz);
  ortho.updateProjectionMatrix();
}

function resize() {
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
    o.visible = !stroke && !app.draft && can && d < 1;
    if (!o.visible) continue;
    o.position.set(x, T.heightAt(x, z) + 2, -z);
    const label = `＋${tr('{n} м', { n: state.extendStep })} ${EDGE_ARROW[dir]}`;
    if (o.element.textContent !== label) {
      o.element.textContent = label;
      o.element.title = tr('Продлить карту на {n} м на {dir} (рельеф края продолжится, объекты не сдвинутся)', { n: state.extendStep, dir: tr(DIR_LABEL[dir]) });
    }
  }
}

// ======================= Цикл =======================
const clock = new THREE.Clock();
function loop() {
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
  if (!app.topView) orbit.update();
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
  if (app.mode2d) draw2D(); else app.renderer.render(scene, app.camera);
  labelRenderer.render(scene, app.camera);
  updateMinimap();
}

// ======================= 2D-режим (без WebGL) =======================
const view2dCtx = app.mode2d ? canvas.getContext('2d') : null;

/** Мировая точка → пиксели canvas (CSS) для текущего вида сверху. */
function view2dTransform() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const kv = h / (2 * top.scale);
  return { w, h, kv, X: (x) => w / 2 + (x - top.cx) * kv, Y: (z) => h / 2 - (z - top.cz) * kv };
}

function draw2D() {
  const ctx = view2dCtx;
  const dpr = app.renderer.pixelRatio;
  const { w, h, kv, X, Y } = view2dTransform();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#1d2026';
  ctx.fillRect(0, 0, w, h);
  const T = app.world.terrain, b = T.bounds;
  ctx.imageSmoothingEnabled = kv < 6;
  ctx.drawImage(terrainBase(T).canvas, X(b.minX), Y(b.maxZ), T.sizeX * kv, T.sizeZ * kv);
  const ul = underlayDrawable();
  if (ul) {
    const [x0, z0, x1, z1] = ul.rect;
    ctx.globalAlpha = ul.opacity;
    ctx.drawImage(ul.image, X(x0), Y(z1), (x1 - x0) * kv, (z1 - z0) * kv);
    ctx.globalAlpha = 1;
  }
  if ($('#opt-grid').checked) {
    drawViewGrid(ctx, {
      X, Y, kv,
      x0: Math.max(b.minX, top.cx - w / 2 / kv), x1: Math.min(b.maxX, top.cx + w / 2 / kv),
      z0: Math.max(b.minZ, top.cz - h / 2 / kv), z1: Math.min(b.maxZ, top.cz + h / 2 / kv),
    });
  }
  ctx.strokeStyle = 'rgba(201,206,216,0.8)'; ctx.lineWidth = 1.5;
  ctx.strokeRect(X(b.minX), Y(b.maxZ), T.sizeX * kv, T.sizeZ * kv);
  drawEntities(ctx, app.world, { X, Y, k: kv, labels: false, hidden: hiddenIds() });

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
      ctx.lineWidth = Math.max(2, ((e.width || e.thickness || 0) * kv) + 4);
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
    const color = app.draft.type === 'wall' ? WALL_BY_ID[state.wallType].color : app.draft.type === 'zone' ? ZONE_BY_ID[state.zoneKind].color
      : pathColor({ kind: state.pathKind, surface: state.roadSurface });
    ctx.beginPath();
    pts.forEach(([x, z], i) => (i ? ctx.lineTo(X(x), Y(z)) : ctx.moveTo(X(x), Y(z))));
    if (app.draft.type === 'zone' && pts.length > 2) ctx.closePath();
    ctx.strokeStyle = color; ctx.lineWidth = 3; ctx.setLineDash([6, 4]); ctx.stroke(); ctx.setLineDash([]);
  }

  // ручки вершин
  for (const m of handlesGroup.children) {
    const r = m.userData.mid ? 4 : 6;
    ctx.beginPath(); ctx.arc(X(m.position.x), Y(-m.position.z), r, 0, Math.PI * 2);
    ctx.fillStyle = '#' + m.material.color.getHexString();
    ctx.fill();
    ctx.strokeStyle = '#111'; ctx.lineWidth = 1.5; ctx.stroke();
  }

  // кисть, «призрак» расставляемого объекта, линейка
  if (brushRing.visible && app.hit) {
    const rad = state.tool === 'scatter' ? state.scatterRadius : state.radius;
    ctx.beginPath(); ctx.arc(X(app.hit.x), Y(app.hit.z), rad * kv, 0, Math.PI * 2);
    ctx.strokeStyle = state.tool === 'scatter' ? '#9be27a' : '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
  }
  if (ghost?.visible) {
    const p = PRESET_BY_ID[state.placePreset];
    ctx.save();
    ctx.translate(X(ghost.position.x), Y(-ghost.position.z));
    ctx.rotate(state.ghostRot * DEG);
    const gw = Math.max(5, p.size[0] * kv), gd = Math.max(5, p.size[2] * kv);
    ctx.globalAlpha = 0.5; ctx.fillStyle = p.color; ctx.fillRect(-gw / 2, -gd / 2, gw, gd);
    ctx.globalAlpha = 1; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.strokeRect(-gw / 2, -gd / 2, gw, gd);
    ctx.beginPath(); ctx.moveTo(-gw / 4, -gd / 2); ctx.lineTo(gw / 4, -gd / 2); ctx.lineWidth = 3; ctx.stroke();
    ctx.restore();
  }
  ruler.draw2D(ctx, X, Y);
  drawScaleBar(ctx, kv, h);
}

// ======================= Миникарта =======================
export const minimap = new Minimap(viewport, { onJump: jumpTo });

/** Перенести камеру так, чтобы точка (x, z) оказалась в центре. */
function jumpTo(x, z) {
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

function updateMinimap() {
  if (!state.minimap) return;
  const center = app.topView ? [top.cx, top.cz] : [orbit.target.x, -orbit.target.z];
  minimap.draw(app.world, viewFootprint(), center, hiddenIds(), underlayDrawable());
}

// ======================= Старт =======================
function boot() {
  buildLeftPanel();
  setRadius(state.radius);
  $('#brush-strength').value = state.strength;
  $('#strength-val').textContent = state.strength.toFixed(2);
  applySnapSettings();
  setLayer(state.layer);
  setBrush('raise');

  let w = null;
  try {
    const raw = localStorage.getItem(AUTOSAVE_KEY) ?? localStorage.getItem(LEGACY_AUTOSAVE_KEY);
    if (raw) w = io.deserializeProject(JSON.parse(raw));
  } catch (e) { console.warn('autosave load failed', e); }
  try {
    setWorld(w ?? io.emptyWorld());
  } catch (e) {
    // Не оставляем пустой экран: показываем ошибку и стартуем с чистым миром.
    showError(`${w ? tr('Не удалось загрузить мир из автосохранения:') : tr('Не удалось загрузить мир:')} ${e.stack ?? e}`);
    if (app.world) { scene.remove(app.world.terrain.mesh); app.world = null; }
    setWorld(io.emptyWorld());
  }
  setTool('select');
  resize();
  if (app.mode2d) {
    setTopView(true);
    frameWorld();
    $('#btn-view').disabled = true;
    $('#btn-view').title = tr('3D недоступен: {reason}', { reason: app.mode2dReason });
    document.body.classList.add('mode-2d');
    toast(tr('2D-режим: {reason}. Вид сверху, все инструменты работают.', { reason: app.mode2dReason }), false, true);
  } else if (w) toast(tr('Восстановлен автосейв «{name}»', { name: w.name }));
  loop();
}

boot();

// Для отладки и тестов из консоли
window.ws = {
  extendMap, select, selectMany, groupAction, createGroup, jumpTo, ruler, loadCatalog, get mode2d() { return app.mode2d; },
  get world() { return app.world; }, get selectedId() { return app.selectedId; }, get selection() { return [...app.selection]; }, io,
  get top() { return top; }, setTopView,
  get renderer() { return app.renderer; }, scene, get camera() { return app.camera; },
  buildBrief: () => buildBrief(app.world), renderTopdown: () => renderTopdown(app.world), aiText,
};
