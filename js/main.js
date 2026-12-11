import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import {
  PRESETS, PRESET_BY_ID, KINDS, TERRAIN_LAYERS, BRUSHES,
  WALL_TYPES, ZONE_KINDS, PATH_KINDS, WALL_BY_ID, ZONE_BY_ID, PATH_BY_ID,
  ROAD_SURFACES, SURFACE_BY_ID, pathColor, registerPrefabPreset, clearPrefabPresets, ensurePrefabPreset,
} from './catalog.js';
import { Terrain, MAX_TERRAIN_SIDE, UNDERLAY } from './terrain.js';
import { buildObjectMesh, applyTransform, readTransform } from './objects.js';
import { buildWall, buildZone, buildPath, buildNote, paintOverlay, disposeVisual, setLineResolution, labelOf } from './annotations.js';
import { r2, r1, centroid, segmentsOf, distToPolyline, pointInPolygon, polygonArea, polylineLength } from './geom.js';
import { History } from './history.js';
import * as io from './io.js';
import { renderTopdown } from './map2d.js';
import { buildBrief } from './brief.js';
import { makeZip } from './zip.js';
import { carvePath, maxGrade, gradeLimit } from './carve.js';
import { SCATTER_PRESETS, ScatterView, scatterDab, eraseDab, scatterCount } from './scatter.js';
import { View2DRenderer, webglAvailable, terrainBase, drawViewGrid, drawScaleBar, Minimap } from './view2d.js';
import { drawEntities } from './map2d.js';
import { Ruler, summaryText } from './ruler.js';
import { TEMPLATES, worldFromTemplate } from './templates.js';
import { t as tr, tn, getLang, setLang, LANGS, translateDom } from './i18n.js';

const $ = (s, r = document) => r.querySelector(s);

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
const DEG = Math.PI / 180;
const AUTOSAVE_KEY = 'protolevel.autosave.v1';
const PREVIEWS_KEY = 'protolevel.catalog-previews.v1'; // превью каталога префабов — отдельно, автосейв без них
// Ключи до переименования проекта (WorldSketch): читаем, если новых ещё нет.
const LEGACY_AUTOSAVE_KEY = 'worldsketch.autosave.v1';
const LEGACY_PREVIEWS_KEY = 'worldsketch.catalog-previews.v1';
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Сущности мира: тип → коллекция в world.
const LAYERS = { object: 'objects', wall: 'walls', zone: 'zones', path: 'paths', note: 'notes' };
const DRAW_TOOLS = ['wall', 'zone', 'path'];
const ptsOf = (type, e) => (type === 'zone' ? e.polygon : e.points);
const isClosed = (type, e) => type === 'zone' || !!e.closed;
const minPts = (type) => (type === 'zone' ? 3 : 2);

const state = {
  tool: 'select',          // select | terrain | place | wall | zone | path | note | scatter | ruler
  brush: 'raise',
  radius: 8,
  strength: 0.35,
  layer: 4,
  placePreset: null,
  ghostRot: 0,
  flattenFixed: false,
  flattenHeight: 5,
  snap: true,
  ground: true,
  wallType: 'wall',
  zoneKind: 'combat',
  pathKind: 'route',
  roadSurface: 'dirt',
  scatterPresets: ['tree'],
  scatterRadius: 15,
  scatterDensity: 1,
  scatterVar: 0.25,
  scatterAvoid: true,
  scatterSlope: true,
  extendStep: 128,
  minimap: true,
};

let world = null;
let selectedId = null;       // «главный» выбранный (его показывает инспектор)
let selection = new Set();   // все выбранные id (рамка, Shift/Ctrl+клик)
let activeVertex = null;   // { id, index } — выбранная вершина полилинии
let draft = null;          // { type, points } — рисуемая стена/зона/путь
let draftVis = null;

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
let renderer;
let mode2d = new URLSearchParams(location.search).has('2d');
let mode2dReason = mode2d ? tr('выбран в адресе (?2d)') : '';
if (!mode2d) {
  try {
    if (!webglAvailable() && !window.PL_FAKE_WEBGL) throw new Error(tr('браузер не дал WebGL-контекст'));
    renderer = new THREE.WebGLRenderer({ antialias: true });
  } catch (e) {
    mode2d = true;
    mode2dReason = tr('WebGL недоступен: {msg}', { msg: e.message });
    console.warn(mode2dReason);
  }
}
if (mode2d) renderer = new View2DRenderer();
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
if (renderer.debug) {
  renderer.debug.onShaderError = (gl, program, vs, fs) => {
    const log = (sh) => (gl.getShaderInfoLog(sh) || '').trim();
    showError(`${tr('Ошибка шейдера:')}\n${gl.getProgramInfoLog(program) || ''}\nVS: ${log(vs)}\nFS: ${log(fs)}`);
  };
}
viewport.appendChild(renderer.domElement);
const canvas = renderer.domElement;
const labelRenderer = new CSS2DRenderer();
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
const vis = new Map(); // id → Object3D

// Колесо регистрируем раньше OrbitControls, чтобы перехватывать его в виде сверху и для радиуса кисти.
canvas.addEventListener('wheel', onWheel, { passive: false });

const persp = new THREE.PerspectiveCamera(55, 1, 0.3, 6000);
const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 6000);
ortho.up.set(0, 0, -1); // экран «вверх» = север
let camera = persp;
let topView = false;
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
  orbit.enabled = !e.value && !topView;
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
const scatterView = new ScatterView(scene);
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
let hit = null;
let stroke = null;
let panDrag = null;
let vdrag = null;
let bodyDrag = null; // перетаскивание стены/зоны/пути/заметки целиком
let scatterStroke = null; // мазок кисти разброса
let boxSel = null;        // рамка выбора (Shift+перетаскивание): { x0, y0, x1, y1 } в координатах окна

// ======================= История / автосохранение =======================
const history = new History(
  () => ({
    terrain: world.terrain.snapshot(),
    layers: JSON.stringify({ ...Object.fromEntries(io.LAYER_KEYS.map((k) => [k, world[k]])), scatter: world.scatter ?? {}, groups: world.groups ?? [] }),
  }),
  (snap) => {
    const T = world.terrain;
    if (T.sameShape(snap.terrain)) {
      T.heights.set(snap.terrain.heights);
      T.splat.set(snap.terrain.splat);
      T.refreshAll();
    } else {
      // undo/redo расширения карты — другой размер террейна
      swapTerrain(new Terrain({ ...snap.terrain, cell: T.cell, maxHeight: T.maxHeight }));
    }
    Object.assign(world, JSON.parse(snap.layers));
    rebuildAll();
    selectMany([...selection].filter((id) => findEnt(id) && !isHidden(id) && !isLocked(id)));
  }
);

let saveTimer = null;
function markDirty() {
  minimap.invalidate();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(autosaveNow, 700);
}
function autosaveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  try {
    const proj = io.serializeProject(world);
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
function setWorld(w) {
  cancelDraft();
  if (world) { scene.remove(world.terrain.mesh); world.terrain.dispose(); }
  world = w;
  world.groups ??= [];
  world.underlay ??= null;
  registerCatalog();
  scene.add(world.terrain.mesh);
  world.terrain.setGrid($('#opt-grid').checked);
  updateMapSizeInfo();
  $('#world-name').value = world.name;
  state.flattenHeight = r2(world.terrain.heightAt(...world.terrain.center));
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
  const T = world.terrain;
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
  const old = world.terrain;
  scene.remove(old.mesh);
  old.dispose();
  world.terrain = t;
  scene.add(t.mesh);
  t.setGrid($('#opt-grid').checked);
  updateOrtho();
  updateMapSizeInfo();
}

function updateMapSizeInfo() {
  const t = world.terrain, b = t.bounds;
  $('#map-size-info').textContent = tr('{sx} × {sz} м · X {x0}…{x1}, Z {z0}…{z1}', { sx: t.sizeX, sz: t.sizeZ, x0: b.minX, x1: b.maxX, z0: b.minZ, z1: b.maxZ });
}

const DIR_LABEL = { north: 'север', south: 'юг', east: 'восток', west: 'запад' }; // i18n-key
function extendMap(dir) {
  const T = world.terrain;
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
  const t = world.terrain;
  toast(tr('Карта расширена на {n} м на {dir}: теперь {sx}×{sz} м', { n: amount, dir: tr(DIR_LABEL[dir]), sx: t.sizeX, sz: t.sizeZ }), false, true);
}

function findEnt(id) {
  if (!id || !world) return null;
  for (const [type, key] of Object.entries(LAYERS)) {
    const e = world[key].find((x) => x.id === id);
    if (e) return { type, e };
  }
  return null;
}
function allIds() {
  const s = new Set();
  for (const key of Object.values(LAYERS)) for (const e of world[key]) s.add(e.id);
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
  const T = world.terrain;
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
  markLabels(g, selection.has(e.id));
  return g;
}

function removeVis(id) {
  const g = vis.get(id);
  if (!g) return;
  disposeVisual(g);
  g.parent?.remove(g);
  vis.delete(id);
}

function rebuildVis(id) {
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
  if (selection.has(id)) updateSelBox();
}

function rebuildAll() {
  world.scatter ??= {};
  scatterView.clear();
  scatterView.rebuild(world);
  renderScatterCounts();
  for (const id of [...vis.keys()]) removeVis(id);
  for (const [type, key] of Object.entries(LAYERS)) for (const e of world[key]) buildVis(type, e);
  repaintOverlay();
  renderSceneList();
  renderGroups();
  minimap.invalidate();
}

/** После изменения рельефа: стены, зоны и пути заново «ложатся» на землю. */
function rebuildDraped() {
  for (const key of ['walls', 'zones', 'paths']) for (const e of world[key]) { removeVis(e.id); buildVis(key === 'walls' ? 'wall' : key === 'zones' ? 'zone' : 'path', e); }
  scatterView.rebuild(world); // деревья заново встают на рельеф
  updateHandles();
  if (selection.size) updateSelBox();
}

function repaintOverlay() { paintOverlay(world.terrain, world, selection, hiddenIds()); }

function markLabels(g, on) {
  g.traverse((o) => { if (o.isCSS2DObject) o.element.classList.toggle('selected', on); });
}

function entCenter3({ type, e }) {
  if (type === 'object') return new THREE.Vector3(e.pos[0], e.pos[1] + e.size[1] / 2, -e.pos[2]);
  if (type === 'note') return noteAnchor(e);
  const [x, z] = centroid(ptsOf(type, e));
  return new THREE.Vector3(x, world.terrain.heightAt(x, z), -z);
}

// ======================= Выбор =======================
/** Выбрать один id (или снять выбор). opts.toggle — добавить/убрать из выбора (Shift/Ctrl+клик). */
function select(id, opts = {}) {
  // незаконченную правку в инспекторе сохраняем в ПРЕЖНИЙ объект, пока он ещё выбран
  const active = document.activeElement;
  if (active && $('#inspector-body').contains(active)) active.blur();
  const prev = new Set(selection);
  const ok = !!findEnt(id);
  if (opts.toggle && ok) {
    if (selection.has(id)) selection.delete(id); else selection.add(id);
    selectedId = selection.has(id) ? id : [...selection].pop() ?? null;
  } else {
    selection = ok ? new Set([id]) : new Set();
    selectedId = ok ? id : null;
  }
  applySelection(prev);
}

/** Выбрать несколько id; add — добавить к текущему выбору. */
function selectMany(ids, add = false) {
  const active = document.activeElement;
  if (active && $('#inspector-body').contains(active)) active.blur();
  const prev = new Set(selection);
  if (!add) selection = new Set();
  for (const id of ids) if (findEnt(id)) selection.add(id);
  selectedId = selection.has(selectedId) ? selectedId : [...selection].pop() ?? null;
  applySelection(prev);
}

function applySelection(prev) {
  activeVertex = null;
  for (const id of prev) if (!selection.has(id) && vis.get(id)) markLabels(vis.get(id), false);
  for (const id of selection) if (vis.get(id)) markLabels(vis.get(id), true);
  updateSelBox();
  updateGizmo();
  updateHandles();
  const zoneTouched = (ids) => [...ids].some((id) => findEnt(id)?.type === 'zone');
  if (zoneTouched(prev) || zoneTouched(selection)) repaintOverlay();
  renderSceneList();
  renderInspector();
}

const isMulti = () => selection.size > 1;
const selectedEnts = () => [...selection].map(findEnt).filter(Boolean);

function updateSelBox() {
  selBox3.makeEmpty();
  const ents = selectedEnts();
  const T = world.terrain;
  for (const f of ents) {
    const g = vis.get(f.e.id);
    if (f.type === 'object' || f.type === 'wall') { if (g) selBox3.expandByObject(g); }
    else if (isMulti() && f.type !== 'note') {
      for (const [x, z] of ptsOf(f.type, f.e)) selBox3.expandByPoint(new THREE.Vector3(x, T.heightAt(x, z) + 0.5, -z));
    } else if (isMulti()) selBox3.expandByPoint(noteAnchor(f.e));
  }
  selBox.visible = !selBox3.isEmpty() && !mode2d;
}

// Гизмо — только у одного выбранного объекта (в 3D). Остальное двигается перетаскиванием (см. bodyDrag).
function updateGizmo() {
  const f = findEnt(selectedId);
  if (!mode2d && !isMulti() && f?.type === 'object' && state.tool === 'select' && !isLocked(f.e.id)) tc.attach(vis.get(selectedId)); else tc.detach();
}

function onTransformChange() {
  const f = findEnt(selectedId);
  if (f?.type !== 'object') return;
  const g = vis.get(selectedId);
  if (state.ground && tc.getMode() === 'translate') g.position.y = world.terrain.heightAt(g.position.x, -g.position.z);
  readTransform(g, f.e);
  updateSelBox();
  refreshInspectorValues();
}

function updateHandles() {
  handlesGroup.clear();
  const T = world?.terrain;
  if (!T) return;
  const add = (p, mat, data) => {
    const m = new THREE.Mesh(hGeo, mat);
    m.position.set(p[0], T.heightAt(p[0], p[1]) + 0.4, -p[1]);
    m.renderOrder = 12;
    Object.assign(m.userData, data);
    handlesGroup.add(m);
  };
  if (draft) {
    draft.points.forEach((p, i) => add(p, i === 0 && draft.type === 'zone' ? hMatFirst : hMat, { draft: true }));
    return;
  }
  const f = findEnt(selectedId);
  if (!f || isMulti() || state.tool !== 'select' || !DRAW_TOOLS.includes(f.type) || isLocked(f.e.id)) return;
  const pts = ptsOf(f.type, f.e);
  pts.forEach((p, i) => add(p, activeVertex?.index === i ? hMatActive : hMat, { index: i }));
  segmentsOf(pts, isClosed(f.type, f.e)).forEach(([a, b], i) => add([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], hMatMid, { insert: i + 1, mid: true }));
}

function pickHandle() {
  if (!handlesGroup.children.length || draft) return null;
  handlesGroup.updateMatrixWorld(true);
  raycaster.setFromCamera(pointer, camera);
  const h = raycaster.intersectObjects(handlesGroup.children, false)[0];
  return h ? h.object.userData : null;
}

/** Объект/стена/булавка заметки под курсором (если не закрыты рельефом). */
function pickMeshEntity() {
  objectsRoot.updateMatrixWorld(true);
  annoRoot.updateMatrixWorld(true);
  raycaster.setFromCamera(pointer, camera);
  raycaster.camera = camera;
  const targets = [];
  for (const g of vis.values()) if (['object', 'wall', 'note'].includes(g.userData.type) && g.visible && !isLocked(g.userData.entId)) targets.push(g);
  const hits = raycaster.intersectObjects(targets, true);
  const tDist = hit ? raycaster.ray.origin.distanceTo(new THREE.Vector3(hit.x, hit.y, -hit.z)) : Infinity;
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
  if (topView) return (px * 2 * top.scale) / h;
  const d = hit ? persp.position.distanceTo(new THREE.Vector3(hit.x, hit.y, -hit.z)) : 50;
  return (px * 2 * d * Math.tan((persp.fov * DEG) / 2)) / h;
}

function pickAny() {
  const m = pickMeshEntity();
  if (m) return m;
  if (!hit) return null;
  const p = [hit.x, hit.z];
  let best = null, bd = pxToMeters(10);
  const ok = (e) => !isHidden(e.id) && !isLocked(e.id);
  for (const e of world.paths.filter(ok)) { const d = distToPolyline(p, e.points, e.closed) - (e.width || 0) / 2; if (d < bd) { bd = d; best = e.id; } }
  for (const e of world.walls.filter(ok)) { const d = distToPolyline(p, e.points, e.closed) - e.thickness / 2; if (d < bd) { bd = d; best = e.id; } }
  if (best) return best;
  let za = Infinity;
  for (const e of world.zones.filter(ok)) {
    if (e.polygon.length >= 3 && pointInPolygon(p, e.polygon)) { const a = polygonArea(e.polygon); if (a < za) { za = a; best = e.id; } }
  }
  return best;
}

// ======================= Операции =======================
function placeObject() {
  const p = PRESET_BY_ID[state.placePreset];
  if (!p || !hit) return;
  const { x, z } = snapXZ(hit.x, hit.z);
  const o = io.normalizeObject({
    id: nextId(idPrefix({ type: 'object', e: { preset: p.id } })), kind: p.kind, preset: p.id,
    pos: [r2(x), r2(world.terrain.heightAt(x, z)), r2(z)],
    rotY: state.ghostRot, size: [...p.size],
  });
  history.record();
  world.objects.push(o);
  buildVis('object', o);
  select(o.id);
  markDirty();
  toast(tr('Поставлен {id}', { id: o.id }));
}

function placeNote() {
  if (!hit) return;
  const target = pickMeshEntity();
  const tf = findEnt(target);
  history.record();
  const n = io.normalizeNote({
    id: nextId('note'), text: '',
    pos: [r2(hit.x), r2(hit.y), r2(hit.z)],
    attachedTo: tf && tf.type !== 'note' ? tf.e.id : null,
  });
  world.notes.push(n);
  buildVis('note', n);
  setTool('select');
  select(n.id);
  markDirty();
  setTimeout(() => $('#inspector-body [data-f="text"]')?.focus(), 0);
}

function deleteSelected() {
  const f = findEnt(selectedId);
  if (!f) return;
  if (!isMulti() && activeVertex && activeVertex.id === selectedId && DRAW_TOOLS.includes(f.type)) {
    const pts = ptsOf(f.type, f.e);
    if (pts.length <= minPts(f.type)) { toast(tr('Минимум {n} точки — удалите объект целиком кнопкой «Удалить»', { n: minPts(f.type) }), true); return; }
    history.record();
    pts.splice(activeVertex.index, 1);
    activeVertex = null;
    rebuildVis(selectedId);
    updateHandles();
    refreshInspectorValues();
    markDirty();
    return;
  }
  const ids = [...selection].filter((id) => !isLocked(id));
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
    world[key] = world[key].filter((x) => x !== f.e);
    removeVis(id);
    if (f.type === 'zone' || f.type === 'path') overlay = true;
  }
  for (const n of world.notes) if (del.has(n.attachedTo)) { n.attachedTo = null; rebuildVis(n.id); }
  if (overlay) repaintOverlay();
}

/**
 * Скопировать сущности со сдвигом (dx, dz). Ссылки внутри копируемого набора (refs, attachedTo) переводятся на копии.
 * group: undefined — оставить группу как была, null — без группы, строка — id группы. Возвращает новые id.
 */
function duplicateEntities(ids, { dx = 0, dz = 0, group } = {}) {
  const map = new Map();
  const made = [];
  for (const id of ids) {
    const f = findEnt(id);
    if (!f) continue;
    const c = structuredClone(f.e);
    c.id = nextId(idPrefix(f));
    if (f.type === 'object' || f.type === 'note') {
      c.pos[0] = r2(c.pos[0] + dx); c.pos[2] = r2(c.pos[2] + dz);
      if (f.type === 'object' && state.ground) c.pos[1] = r2(world.terrain.heightAt(c.pos[0], c.pos[2]));
    } else {
      for (const p of ptsOf(f.type, c)) { p[0] = r2(p[0] + dx); p[1] = r2(p[1] + dz); }
      delete c.carved;
    }
    if (group === null) delete c.group; else if (group !== undefined) c.group = group;
    world[LAYERS[f.type]].push(c);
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
function boundsOf(ids) {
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

function duplicateSelected() {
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
  const b = boundsOf([...selection]);
  const ids = duplicateEntities([...selection], { dx: Math.ceil(Math.min(60, b.maxX - b.minX)) + 5 });
  selectMany(ids);
  markDirty();
  toast(tr('Скопировано элементов: {n} (сдвиг на восток)', { n: ids.length }), false, true);
}

function renameEntity(f, raw, input) {
  const id = raw.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  if (!id) { toast(tr('ID: только латиница, цифры и _'), true); input.value = f.e.id; return; }
  if (id === f.e.id) { input.value = id; return; }
  if (findEnt(id)) { toast(tr('ID «{id}» уже занят', { id }), true); input.value = f.e.id; return; }
  history.record();
  const old = f.e.id;
  removeVis(old);
  f.e.id = id;
  // обновить ссылки на старый id
  for (const n of world.notes) if (n.attachedTo === old) n.attachedTo = id;
  for (const key of ['zones', 'paths']) for (const e of world[key]) e.refs = e.refs.map((r) => (r === old ? id : r));
  buildVis(f.type, f.e);
  selectedId = id;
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

function dropToGround() {
  const list = selectedEnts().filter((f) => (f.type === 'object' || f.type === 'note') && !isLocked(f.e.id));
  if (!list.length) return;
  history.record();
  for (const f of list) {
    f.e.pos[1] = r2(world.terrain.heightAt(f.e.pos[0], f.e.pos[2]));
    rebuildVis(f.e.id);
  }
  refreshInspectorValues();
  markDirty();
}

function focusSelected() {
  const f = findEnt(selectedId);
  let target = f ? entCenter3(f) : hit ? new THREE.Vector3(hit.x, hit.y, -hit.z) : null;
  if (!target) return;
  let span = 10;
  const mb = isMulti() ? boundsOf([...selection]) : null;
  if (mb) {
    const cx = (mb.minX + mb.maxX) / 2, cz = (mb.minZ + mb.maxZ) / 2;
    target = new THREE.Vector3(cx, world.terrain.heightAt(cx, cz), -cz);
    span = Math.max(10, mb.maxX - mb.minX, mb.maxZ - mb.minZ);
  }
  if (topView) {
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
  if (!hit) return;
  const { x, z } = snapXZ(hit.x, hit.z);
  const p = [r2(x), r2(z)];
  if (!draft) draft = { type: state.tool, points: [] };
  const last = draft.points[draft.points.length - 1];
  if (last && Math.hypot(last[0] - p[0], last[1] - p[1]) < 0.3) return;
  if (draft.type === 'zone' && draft.points.length >= 3) {
    const f0 = draft.points[0];
    if (Math.hypot(f0[0] - p[0], f0[1] - p[1]) < Math.max(0.8, pxToMeters(12))) { finishDraft(); return; }
  }
  draft.points.push(p);
  updateDraftPreview();
  updateHandles();
}

function updateDraftPreview() {
  if (draftVis) { disposeVisual(draftVis); scene.remove(draftVis); draftVis = null; }
  if (!draft) return;
  const pts = draft.points.slice();
  if (hit && pointerInside) { const { x, z } = snapXZ(hit.x, hit.z); pts.push([x, z]); }
  const T = world.terrain;
  if (draft.type === 'wall') {
    const td = WALL_BY_ID[state.wallType];
    draftVis = buildWall({ id: '__draft', type: td.id, points: pts, closed: false, height: td.height, thickness: td.thickness }, T, { ghost: true });
  } else if (draft.type === 'zone') {
    draftVis = buildZone({ id: '__draft', kind: state.zoneKind, polygon: pts }, T, { ghost: true });
  } else {
    draftVis = buildPath({ id: '__draft', kind: state.pathKind, surface: state.roadSurface, points: pts, closed: false }, T, { ghost: true });
  }
  scene.add(draftVis);
}

function finishDraft() {
  if (!draft) return;
  const type = draft.type;
  if (draft.points.length < minPts(type)) { toast(tr('Нужно минимум {n} точки', { n: minPts(type) }), true); return; }
  history.record();
  let e;
  if (type === 'wall') e = io.normalizeWall({ id: nextId(state.wallType), type: state.wallType, points: draft.points });
  else if (type === 'zone') e = io.normalizeZone({ id: nextId(`zone_${state.zoneKind}`), kind: state.zoneKind, polygon: draft.points });
  else e = io.normalizePath({ id: nextId(state.pathKind), kind: state.pathKind, surface: state.roadSurface, points: draft.points });
  world[LAYERS[type]].push(e);
  cancelDraft();
  buildVis(type, e);
  repaintOverlay();
  select(e.id);
  markDirty();
  toast(tr('Создан {id}', { id: e.id }), false, true);
}

function cancelDraft() {
  draft = null;
  if (draftVis) { disposeVisual(draftVis); scene.remove(draftVis); draftVis = null; }
  if (world) updateHandles();
}

// ======================= Инструменты =======================
function setTool(tool) {
  if (draft && tool !== draft.type) {
    if (draft.points.length >= minPts(draft.type)) finishDraft(); else cancelDraft();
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

function setBrush(id) {
  state.brush = id;
  document.querySelectorAll('[data-brush]').forEach((b) => b.classList.toggle('active', b.dataset.brush === id));
  $('#flatten-opts').style.display = id === 'flatten' ? '' : 'none';
  $('#paint-opts').style.display = id === 'paint' ? '' : 'none';
  if (state.tool !== 'terrain') setTool('terrain');
  updateModeHint();
}

function setRadius(r) {
  state.radius = Math.min(60, Math.max(1, Math.round(r * 2) / 2));
  $('#brush-radius').value = state.radius;
  $('#radius-val').textContent = state.radius;
  if (state.tool === 'terrain') updateHover();
}

function startPlacement(presetId) {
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

function cancelPlacement(backToSelect = true) {
  if (ghost) { scene.remove(ghost); ghost = null; }
  state.placePreset = null;
  document.querySelectorAll('[data-preset]').forEach((b) => b.classList.remove('active'));
  if (backToSelect && state.tool === 'place') setTool('select');
}

function snapXZ(x, z) {
  if (!state.snap) return { x, z };
  return { x: Math.round(x), z: Math.round(z) };
}

const DRAW_DEFS = {
  wall: { title: 'Тип стены', list: WALL_TYPES, key: 'wallType' }, // i18n-key
  zone: { title: 'Тип зоны', list: ZONE_KINDS, key: 'zoneKind' }, // i18n-key
  path: { title: 'Тип пути', list: PATH_KINDS, key: 'pathKind' }, // i18n-key
};
function renderDrawPanel() {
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

function updateModeHint() {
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
  t += topView ? tr(' · Вид сверху: ПКМ/СКМ — сдвиг, колесо — зум') : tr(' · ПКМ — вращать, СКМ — сдвиг, колесо — зум');
  if (mode2d) t = tr('2D-режим · ') + t;
  $('#mode-hint').textContent = t;
}

// ======================= Разброс =======================
function scatterAt(x, z) {
  const touched = scatterStroke?.erase
    ? eraseDab(world, x, z, state.scatterRadius, state.scatterPresets)
    : scatterDab(world, x, z, {
      presets: state.scatterPresets, radius: state.scatterRadius, density: state.scatterDensity,
      sizeVar: state.scatterVar, avoidRoads: state.scatterAvoid, maxSlope: state.scatterSlope ? 35 : 0,
    });
  if (touched.size) {
    scatterView.rebuild(world, touched);
    if (scatterStroke) scatterStroke.changed = true;
  }
}

function setScatterRadius(r) {
  state.scatterRadius = Math.min(80, Math.max(2, Math.round(r)));
  $('#scatter-radius').value = state.scatterRadius;
  $('#scatter-radius-val').textContent = state.scatterRadius;
  if (state.tool === 'scatter') updateHover();
}

function renderScatterPanel() {
  $('#scatter-presets').innerHTML = SCATTER_PRESETS.map((p) =>
    `<button class="preset-btn${state.scatterPresets.includes(p.id) ? ' active' : ''}" data-scatter="${p.id}" title="${esc(p.description)}">` +
    `<span class="swatch" style="background:${p.color}"></span>${p.label}</button>`).join('');
  renderScatterCounts();
}

function renderScatterCounts() {
  const el = $('#scatter-counts');
  if (!el || !world) return;
  const sc = world.scatter ?? {};
  const rows = Object.entries(sc).filter(([, l]) => l.length).map(([id, l]) =>
    `<div class="scatter-row"><span class="swatch" style="background:${PRESET_BY_ID[id]?.color}"></span>${esc(PRESET_BY_ID[id]?.label ?? id)}` +
    `<b>${l.length}</b><button data-scatter-clear="${id}" title="${tr('Удалить все')}">×</button></div>`);
  el.innerHTML = rows.length ? rows.join('') + `<div class="muted">${tr('Всего: {n}', { n: scatterCount(sc) })}</div>` : `<div class="muted">${tr('Пока ничего не посажено')}</div>`;
}

// ======================= Линейка =======================
function updateRuler() { updateRulerInfo(ruler.update(world.terrain)); }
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
  const T = world.terrain;
  const v = new THREE.Vector3();
  camera.updateMatrixWorld();
  const inside = (x, y, z) => {
    v.set(x, y, -z).project(camera);
    if (v.z < -1 || v.z > 1) return false;
    const sx = r.left + (v.x + 1) / 2 * r.width, sy = r.top + (1 - v.y) / 2 * r.height;
    return sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1;
  };
  const out = [];
  for (const [type, key] of Object.entries(LAYERS)) {
    for (const e of world[key]) {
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
  if (!world) return;
  raycaster.setFromCamera(pointer, camera);
  hit = pointerInside ? world.terrain.raycast(raycaster.ray) : null;
  $('#status-pos').textContent = hit
    ? `X ${hit.x.toFixed(1)}   Z ${hit.z.toFixed(1)}   ${tr('высота {h} м', { h: hit.y.toFixed(2) })}   ${TERRAIN_LAYERS[world.terrain.layerAt(hit.x, hit.z)]?.label ?? ''}`
    : '—';

  brushRing.visible = (state.tool === 'terrain' || state.tool === 'scatter') && !!hit;
  if (brushRing.visible) {
    const p = ringGeo.attributes.position.array;
    const rad = state.tool === 'scatter' ? state.scatterRadius : state.radius;
    brushRing.material.color.set(state.tool === 'scatter' ? 0x9be27a : 0xffffff);
    for (let i = 0; i < RING_N; i++) {
      const a = (i / RING_N) * Math.PI * 2;
      const x = hit.x + Math.cos(a) * rad, z = hit.z + Math.sin(a) * rad;
      p[i * 3] = x; p[i * 3 + 1] = world.terrain.heightAt(x, z) + 0.15; p[i * 3 + 2] = -z;
    }
    ringGeo.attributes.position.needsUpdate = true;
  }

  if (ghost) {
    ghost.visible = !!hit;
    if (hit) {
      const { x, z } = snapXZ(hit.x, hit.z);
      ghost.position.set(x, world.terrain.heightAt(x, z), -z);
      ghost.rotation.y = -state.ghostRot * DEG;
    }
  }
}

canvas.addEventListener('pointerenter', () => { pointerInside = true; });
canvas.addEventListener('pointerleave', () => { pointerInside = false; if (!stroke) { updateHover(); if (draft) updateDraftPreview(); } });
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
    ruler.cursor = hit ? (({ x, z }) => [r2(x), r2(z)])(snapXZ(hit.x, hit.z)) : null;
    updateRuler();
  }
  if (scatterStroke && hit) {
    scatterStroke.erase = e.shiftKey;
    const [lx, lz] = scatterStroke.last;
    if (Math.hypot(hit.x - lx, hit.z - lz) >= state.scatterRadius * 0.4) {
      scatterStroke.last = [hit.x, hit.z];
      scatterAt(hit.x, hit.z);
    }
  }
  if (vdrag && hit) {
    const f = findEnt(selectedId);
    if (f) {
      const { x, z } = snapXZ(hit.x, hit.z);
      ptsOf(f.type, f.e)[vdrag.index] = [r2(x), r2(z)];
      delete f.e.carved; // путь сдвинут — старая врезка уже не под ним
      rebuildVis(selectedId);
      updateHandles();
      refreshInspectorValues();
    }
  }
  if (bodyDrag && hit) {
    let dx = hit.x - bodyDrag.start[0], dz = hit.z - bodyDrag.start[1];
    if (state.snap) { dx = Math.round(dx); dz = Math.round(dz); }
    if (dx !== bodyDrag.dx || dz !== bodyDrag.dz) {
      bodyDrag.dx = dx; bodyDrag.dz = dz; bodyDrag.moved = true;
      const T = world.terrain;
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
  if (draft) updateDraftPreview();
});

canvas.addEventListener('pointerdown', (e) => {
  updatePointer(e);
  if (e.button === 1 || e.button === 2) {
    if (topView) { panDrag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); }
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
      if (!hit) return;
      const { x, z } = snapXZ(hit.x, hit.z);
      ruler.click([r2(x), r2(z)]);
      ruler.cursor = null;
      updateRuler();
      return;
    }
    case 'scatter': {
      if (!hit) return;
      history.record();
      scatterStroke = { last: [hit.x, hit.z], erase: e.shiftKey, changed: false };
      scatterAt(hit.x, hit.z);
      canvas.setPointerCapture(e.pointerId);
      return;
    }
    case 'terrain': {
      if (!hit) return;
      if (e.altKey && state.brush === 'flatten') {
        state.flattenHeight = r2(hit.y);
        state.flattenFixed = true;
        $('#flatten-height').value = state.flattenHeight;
        $('#flatten-fixed').checked = true;
        toast(tr('Высота выравнивания: {h} м', { h: state.flattenHeight }));
        return;
      }
      history.record();
      stroke = { target: state.flattenFixed ? state.flattenHeight : hit.y, invert: e.shiftKey };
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
  if (h && hit) {
    const f = findEnt(selectedId);
    const pts = ptsOf(f.type, f.e);
    history.record();
    let index = h.index;
    if (h.mid) {
      const { x, z } = snapXZ(hit.x, hit.z);
      pts.splice(h.insert, 0, [r2(x), r2(z)]);
      index = h.insert;
      rebuildVis(selectedId);
    }
    activeVertex = { id: selectedId, index };
    vdrag = { index };
    canvas.setPointerCapture(e.pointerId);
    updateHandles();
    refreshInspectorValues();
    return;
  }
  const id = pickAny();
  if (id && selection.has(id) && hit) {
    // тянем выбранное: всё выделение целиком (кроме заблокированного и прикреплённых заметок — они следуют за объектом)
    const items = selectedEnts()
      .filter((f) => !isLocked(f.e.id) && !(f.type === 'note' && findEnt(f.e.attachedTo)))
      .map((f) => ({ id: f.e.id, orig: structuredClone(f.type === 'note' || f.type === 'object' ? f.e.pos : ptsOf(f.type, f.e)) }));
    if (items.length) {
      history.record();
      bodyDrag = { start: [hit.x, hit.z], items, dx: 0, dz: 0, moved: false };
      canvas.setPointerCapture(e.pointerId);
      return;
    }
  }
  select(id);
});

canvas.addEventListener('dblclick', () => {
  if (draft) finishDraft();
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
      if (ids.length) toast(tr('В рамке: {n} · выбрано всего {total}', { n: ids.length, total: selection.size }));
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
  if (topView) {
    e.preventDefault(); e.stopImmediatePropagation();
    updatePointer(e);
    const aspect = canvas.clientWidth / canvas.clientHeight;
    const before = { x: top.cx + pointer.x * top.scale * aspect, z: top.cz + pointer.y * top.scale };
    top.scale = Math.min(Math.max(world.terrain.sizeX, world.terrain.sizeZ) * 2, Math.max(4, top.scale * (e.deltaY > 0 ? 1.12 : 1 / 1.12)));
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
      selectMany(Object.values(LAYERS).flatMap((k) => world[k].map((x) => x.id)).filter((id) => !isHidden(id) && !isLocked(id)));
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
  if (draft) {
    if (code === 'Enter' || code === 'NumpadEnter') { finishDraft(); e.preventDefault(); return; }
    if (code === 'Backspace') {
      draft.points.pop();
      if (!draft.points.length) cancelDraft(); else { updateDraftPreview(); updateHandles(); }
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
    case 'KeyT': setTopView(!topView); break;
    case 'BracketLeft':
      if (state.tool === 'scatter') setScatterRadius(state.scatterRadius - (state.scatterRadius > 10 ? 2 : 1));
      else setRadius(state.radius - (state.radius > 10 ? 2 : 1));
      break;
    case 'BracketRight':
      if (state.tool === 'scatter') setScatterRadius(state.scatterRadius + (state.scatterRadius >= 10 ? 2 : 1));
      else setRadius(state.radius + (state.radius >= 10 ? 2 : 1));
      break;
    case 'KeyG': if (selectedId) setGizmoMode('translate'); break;
    case 'KeyR': if (selectedId) setGizmoMode('rotate'); break;
    case 'KeyS': if (selectedId) setGizmoMode('scale'); break;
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
      else if (activeVertex) { activeVertex = null; updateHandles(); }
      else select(null);
      break;
    default: return;
  }
  e.preventDefault();
});

function setGizmoMode(mode) {
  if (state.tool !== 'select') setTool('select');
  if (findEnt(selectedId)?.type !== 'object') return;
  tc.setMode(mode);
  tc.showX = mode !== 'rotate';
  tc.showZ = mode !== 'rotate';
  tc.setSpace(mode === 'translate' ? 'world' : 'local');
}

function applySnapSettings() {
  tc.setTranslationSnap(state.snap ? 1 : null);
  tc.setRotationSnap(state.snap ? 15 * DEG : null);
  tc.setScaleSnap(state.snap ? 0.25 : null);
}

// ======================= Вид =======================
function setTopView(on) {
  if (on === topView) return;
  if (!on && mode2d) { toast(tr('3D-вид недоступен: {reason}. Работает 2D-режим (вид сверху).', { reason: mode2dReason }), true); return; }
  topView = on;
  if (on) {
    top.cx = orbit.target.x; top.cz = -orbit.target.z;
    top.scale = Math.max(10, persp.position.distanceTo(orbit.target) * 0.55);
    camera = ortho;
    orbit.enabled = false;
    updateOrtho();
  } else {
    const t = new THREE.Vector3(top.cx, world.terrain.heightAt(top.cx, top.cz), -top.cz);
    persp.position.add(t.clone().sub(orbit.target));
    orbit.target.copy(t);
    camera = persp;
    orbit.enabled = true;
  }
  tc.camera = camera;
  $('#btn-view').textContent = on ? tr('Вид: сверху') : tr('Вид: 3D');
  updateModeHint();
  updateHover();
}

function updateOrtho() {
  const aspect = Math.max(0.1, canvas.clientWidth / Math.max(1, canvas.clientHeight));
  ortho.left = -top.scale * aspect; ortho.right = top.scale * aspect;
  ortho.top = top.scale; ortho.bottom = -top.scale;
  ortho.position.set(top.cx, (world?.terrain.maxHeight ?? 100) + 500, -top.cz);
  ortho.lookAt(top.cx, 0, -top.cz);
  ortho.updateProjectionMatrix();
}

function resize() {
  const w = viewport.clientWidth, h = viewport.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h);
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
  if (!topView) {
    persp.getWorldDirection(tmpV);
    deg = Math.atan2(-tmpV.x, -tmpV.z) / DEG;
  }
  needle.style.transform = `rotate(${deg}deg)`;
}

// ======================= Undo / файлы / экспорт =======================
function undo() { if (history.undo()) { markDirty(); toast(tr('Отменено')); } }
function redo() { if (history.redo()) { markDirty(); toast(tr('Повторено')); } }

/** JSON с отступами, но короткие массивы чисел — в одну строку. */
function prettyJson(obj) {
  return JSON.stringify(obj, null, 2).replace(/\[\n\s*([^\[\]{}]*?)\n\s*\]/g, (m, inner) => '[' + inner.split(/,\n\s*/).join(', ') + ']');
}

function saveProject() {
  io.download(`${io.fileSlug(world.name)}.protolevel.json`, JSON.stringify(io.serializeProject(world)));
  toast(tr('Проект сохранён в файл'), false, true);
}

// README.md в zip-экспорте — на языке интерфейса.
const exportReadme = () => tr(`# Пакет ProtoLevel

- brief.md — описание мира словами (начните с него).
- world.json — точные данные: объекты, стены, зоны, пути, заметки, грубая сетка рельефа.
- topdown.png — карта сверху: север вверху, сетка с координатами x/z в метрах, подписи id.
- terrain_height.raw — точная карта высот (16 bit) для Unity Terrain.
- terrain_splat.raw — карта слоёв поверхности (8 bit) для Unity Terrain.
- scatter.json — лес, кусты и камни, расставленные кистью «Разброс» (если есть): [x, z, поворот, масштаб].
- Группы («Деревня» и т. п.) — в world.json: groups и поле group у элементов. Объекты из каталога Unity — поле prefab (путь ассета).

## Импорт в Unity одной кнопкой

Подключите пакет ProtoLevel Importer (папка unity/com.protolevel.importer в репозитории редактора:
Window → Package Manager → + → Add package from disk → package.json), затем
Tools → ProtoLevel → Import World… и выберите этот .zip. Будут созданы террейн (с тайлами, слоями и дорогами),
объекты-заглушки (или ваши префабы через Prefab Map), стены с коллайдерами, зоны-триггеры, пути с точками и заметки.

## Как использовать с ИИ (Claude / ChatGPT)

Приложите brief.md, world.json и topdown.png и напишите, например:
«Это эскиз уровня из ProtoLevel. Построй его в Unity: создай Terrain по terrain_height.raw,
расставь объекты по world.json (pos — центр основания, rotY — поворот по Y), стены — по точкам,
зоны — триггер-коллайдерами. Сохраняй id как имена объектов.»

Чтобы ИИ изменил мир, попросите вернуть изменённый world.json и откройте его в ProtoLevel кнопкой «Открыть».
`);

async function exportZip() {
  try {
    const wj = io.buildWorldJson(world);
    const png = await new Promise((res) => renderTopdown(world).toBlob(res, 'image/png'));
    const files = [
      { name: 'brief.md', data: buildBrief(world) },
      { name: 'world.json', data: prettyJson(wj) },
      { name: 'topdown.png', data: new Uint8Array(await png.arrayBuffer()) },
      { name: 'terrain_height.raw', data: io.heightsToU16LE(world.terrain) },
      { name: 'terrain_splat.raw', data: world.terrain.splat.slice() },
      ...(scatterCount(world.scatter) ? [{ name: 'scatter.json', data: JSON.stringify(io.buildScatterJson(world)) }] : []),
      { name: 'README.md', data: exportReadme() },
    ];
    io.download(`${io.fileSlug(world.name)}_export.zip`, makeZip(files));
    toast(tr('Экспорт: brief.md, world.json, topdown.png, terrain_height.raw, terrain_splat.raw'), false, true);
  } catch (err) {
    console.error(err);
    toast(tr('Экспорт не удался: {msg}', { msg: err.message }), true);
  }
}

function aiText() {
  return buildBrief(world) + '\n\n---\n\n## world.json\n\n```json\n' + prettyJson(io.buildWorldJson(world)) + '\n```\n';
}
async function copyForAI() {
  try {
    await navigator.clipboard.writeText(aiText());
    toast(tr('brief.md + world.json скопированы — вставьте в чат с ИИ (карту topdown.png приложите из экспорта)'), false, true);
  } catch (err) {
    toast(tr('Не удалось скопировать: {msg}', { msg: err.message }), true);
  }
}

const dlgMap = $('#dlg-map');
function showMap() {
  const cv = renderTopdown(world);
  const img = $('#map-img');
  img.src = cv.toDataURL('image/png');
  img.style.width = `${Math.round(cv.width / 2)}px`;
  dlgMap.showModal();
}
$('#map-download').addEventListener('click', (e) => {
  e.preventDefault();
  renderTopdown(world).toBlob((b) => io.download('topdown.png', b));
});

$('#file-open').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const json = JSON.parse(await f.text());
    if (io.isFormat(json, 'project')) {
      setWorld(io.deserializeProject(json));
      markDirty();
      toast(tr('Открыт проект «{name}»', { name: world.name }), false, true);
    } else if (io.isFormat(json, 'world')) {
      const layers = io.layersFromWorldJson(json);
      const total = io.LAYER_KEYS.reduce((s, k) => s + layers[k].length, 0);
      if (!confirm(tr('Заменить объекты, стены, зоны, пути и заметки на {n} элементов из {file}? Рельеф останется текущим.', { n: total, file: f.name }))) return;
      history.record();
      Object.assign(world, layers);
      for (const [pid, p] of Object.entries(json.presets ?? {})) {
        if (pid.startsWith('prefab:') && !PRESET_BY_ID[pid] && p?.prefab) {
          registerPrefabPreset({ id: pid.slice(7), name: p.label, path: p.prefab, guid: p.prefabGuid, kind: p.kind, size: p.defaultSize, color: p.color });
        }
      }
      for (const o of world.objects) ensurePrefabPreset(o);
      rebuildAll();
      select(null);
      markDirty();
      toast(tr('Импортировано элементов: {n}', { n: total }), false, true);
    } else {
      throw new Error(tr('неизвестный формат файла'));
    }
  } catch (err) {
    console.error(err);
    toast(tr('Не удалось открыть: {msg}', { msg: err.message }), true);
  }
});

const dlgNew = $('#dlg-new');
{
  // Шаблоны: пустой мир с настройками размера или готовый пример (размер задан шаблоном).
  const sel = $('#new-template'), nameInput = dlgNew.querySelector('[name=name]');
  sel.innerHTML = TEMPLATES.map((x) => `<option value="${x.id}">${esc(x.label)}</option>`).join('');
  const defaults = new Set([tr('Новый мир'), ...TEMPLATES.map((x) => x.label)]);
  nameInput.value = tr('Новый мир');
  const sync = () => {
    const tpl = TEMPLATES.find((x) => x.id === sel.value);
    $('#new-template-desc').textContent = tpl.description;
    $('#new-empty-opts').disabled = tpl.id !== 'empty';
    $('#new-empty-opts').hidden = tpl.id !== 'empty';
    // имя по умолчанию следует за шаблоном, введённое вручную — не трогаем
    if (defaults.has(nameInput.value.trim())) nameInput.value = tpl.id === 'empty' ? tr('Новый мир') : tpl.label;
  };
  sel.addEventListener('change', sync);
  sync();
}
dlgNew.addEventListener('close', () => {
  if (dlgNew.returnValue !== 'ok') return;
  const fd = new FormData(dlgNew.querySelector('form'));
  const tpl = String(fd.get('template') || 'empty');
  const maxHeight = Math.max(5, +fd.get('max') || 60);
  setWorld(worldFromTemplate(tpl, {
    name: String(fd.get('name') || '').trim() || tr('Новый мир'),
    size: +fd.get('size') || 256,
    baseHeight: Math.min(maxHeight, Math.max(0, +fd.get('base') || 0)),
    maxHeight,
  }));
  markDirty();
  toast(tpl === 'empty' ? tr('Создан новый мир') : tr('Создан мир по шаблону «{name}»', { name: TEMPLATES.find((x) => x.id === tpl).label }), false, true);
});

// ======================= Левая панель =======================
function buildLeftPanel() {
  $('#brushes').innerHTML = BRUSHES.map((b, i) =>
    `<button class="brush" data-brush="${b.id}" title="${esc(b.hint)}">${b.icon} ${b.label}<kbd>${i + 1}</kbd></button>`).join('');
  $('#brushes').addEventListener('click', (e) => { const b = e.target.closest('[data-brush]'); if (b) setBrush(b.dataset.brush); });

  $('#layers').innerHTML = TERRAIN_LAYERS.map((l) =>
    `<button class="layer-btn" data-layer="${l.index}" title="${l.id}"><i style="background:${l.color}"></i>${l.label}</button>`).join('');
  $('#layers').addEventListener('click', (e) => { const b = e.target.closest('[data-layer]'); if (b) setLayer(+b.dataset.layer); });

  const byKind = {};
  for (const p of PRESETS) (byKind[p.kind] ??= []).push(p);
  $('#palette').innerHTML = Object.entries(byKind).map(([k, list]) =>
    `<div class="kind-title">${KINDS[k]?.label ?? k}</div><div class="presets">` +
    list.map((p) => `<button class="preset-btn" data-preset="${p.id}" title="${esc(p.description)}"><span class="swatch" style="background:${p.color}"></span>${p.label}</button>`).join('') +
    '</div>').join('');
  $('#palette').addEventListener('click', (e) => {
    const b = e.target.closest('[data-preset]');
    if (!b) return;
    if (state.placePreset === b.dataset.preset) cancelPlacement(); else startPlacement(b.dataset.preset);
  });

  $('#draw-options').addEventListener('click', (e) => {
    const sb = e.target.closest('[data-surface]');
    if (sb) { state.roadSurface = sb.dataset.surface; renderDrawPanel(); updateModeHint(); updateDraftPreview(); return; }
    const b = e.target.closest('[data-draw]');
    const def = DRAW_DEFS[state.tool];
    if (!b || !def) return;
    state[def.key] = b.dataset.draw;
    renderDrawPanel();
    updateModeHint();
    updateDraftPreview();
  });

  document.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));

  $('#brush-radius').addEventListener('input', (e) => setRadius(+e.target.value));
  $('#brush-strength').addEventListener('input', (e) => { state.strength = +e.target.value; $('#strength-val').textContent = state.strength.toFixed(2); });
  $('#flatten-fixed').addEventListener('change', (e) => { state.flattenFixed = e.target.checked; });
  $('#flatten-height').addEventListener('change', (e) => { state.flattenHeight = +e.target.value || 0; });
  $('#opt-snap').addEventListener('change', (e) => { state.snap = e.target.checked; applySnapSettings(); });
  $('#opt-ground').addEventListener('change', (e) => { state.ground = e.target.checked; });
  $('#opt-grid').addEventListener('change', (e) => world.terrain.setGrid(e.target.checked));
  $('#opt-extend-step').addEventListener('change', (e) => { state.extendStep = +e.target.value; });
  renderScatterPanel();
  setScatterRadius(state.scatterRadius);
  $('#scatter-presets').addEventListener('click', (e) => {
    const b = e.target.closest('[data-scatter]');
    if (!b) return;
    const id = b.dataset.scatter;
    state.scatterPresets = state.scatterPresets.includes(id) ? state.scatterPresets.filter((x) => x !== id) : [...state.scatterPresets, id];
    renderScatterPanel();
    if (state.tool !== 'scatter') setTool('scatter'); else updateModeHint();
  });
  $('#scatter-counts').addEventListener('click', (e) => {
    const b = e.target.closest('[data-scatter-clear]');
    if (!b) return;
    history.record();
    delete world.scatter[b.dataset.scatterClear];
    scatterView.rebuild(world, [b.dataset.scatterClear]);
    renderScatterCounts();
    markDirty();
  });
  $('#scatter-radius').addEventListener('input', (e) => setScatterRadius(+e.target.value));
  $('#scatter-density').addEventListener('input', (e) => { state.scatterDensity = +e.target.value; $('#scatter-density-val').textContent = state.scatterDensity; });
  $('#scatter-var').addEventListener('input', (e) => { state.scatterVar = +e.target.value / 100; $('#scatter-var-val').textContent = e.target.value; });
  $('#scatter-avoid').addEventListener('change', (e) => { state.scatterAvoid = e.target.checked; });
  $('#scatter-slope').addEventListener('change', (e) => { state.scatterSlope = e.target.checked; });
  for (const b of document.querySelectorAll('[data-extend]')) b.addEventListener('click', () => extendMap(b.dataset.extend));
  $('#opt-labels').addEventListener('change', (e) => labelRenderer.domElement.classList.toggle('hide-labels', !e.target.checked));
  $('#world-name').addEventListener('change', (e) => { world.name = e.target.value.trim() || tr('Мир'); markDirty(); });

  document.querySelectorAll('[data-cmd]').forEach((b) => b.addEventListener('click', () => {
    switch (b.dataset.cmd) {
      case 'new': dlgNew.showModal(); break;
      case 'open': $('#file-open').click(); break;
      case 'save': saveProject(); break;
      case 'export-zip': exportZip(); break;
      case 'copy-ai': copyForAI(); break;
      case 'map': showMap(); break;
      case 'undo': undo(); break;
      case 'redo': redo(); break;
      case 'view': setTopView(!topView); break;
      case 'help': $('#dlg-help').showModal(); break;
    }
  }));

  $('#scene-filter').addEventListener('input', renderSceneList);
  $('#catalog-load').addEventListener('click', () => $('#catalog-file').click());
  $('#catalog-file').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { loadCatalog(JSON.parse(await f.text()), f.name); } catch (err) { toast(tr('Каталог не загружен: {msg}', { msg: err.message }), true); }
  });
  $('#catalog-clear').addEventListener('click', () => {
    if (!confirm(tr('Убрать каталог префабов? Объекты-префабы останутся (серыми коробками с путём префаба).'))) return;
    world.catalog = null;
    registerCatalog();
    rebuildAll();
    renderPrefabPanel();
    markDirty();
  });
  $('#prefab-filter').addEventListener('input', renderPrefabPanel);
  $('#prefab-grid').addEventListener('click', (e) => {
    const b = e.target.closest('[data-preset]');
    if (!b || !b.dataset.preset) return;
    if (state.placePreset === b.dataset.preset) cancelPlacement(); else startPlacement(b.dataset.preset);
  });
  $('#group-new').addEventListener('click', groupFromSelection);
  $('#group-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-gact]');
    const row = e.target.closest('[data-gid]');
    if (b && row) groupAction(b.dataset.gact, row.dataset.gid);
  });
  $('#group-list').addEventListener('dblclick', (e) => {
    const n = e.target.closest('.gname');
    const row = e.target.closest('[data-gid]');
    if (n && row) groupAction('rename', row.dataset.gid);
  });
  $('#underlay-load').addEventListener('click', () => $('#underlay-file').click());
  $('#underlay-file').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) loadUnderlayFile(f); });
  $('#underlay-visible').addEventListener('change', (e) => { world.underlay.visible = e.target.checked; applyUnderlay(); markDirty(); });
  $('#underlay-opacity').addEventListener('input', (e) => {
    world.underlay.opacity = +e.target.value;
    $('#underlay-opacity-val').textContent = Math.round(world.underlay.opacity * 100);
    applyUnderlay(); markDirty();
  });
  $('#underlay-fit').addEventListener('click', () => {
    const b = world.terrain.bounds;
    world.underlay.rect = [b.minX, b.minZ, b.maxX, b.maxZ];
    applyUnderlay(); renderUnderlayPanel(); markDirty();
  });
  $('#underlay-remove').addEventListener('click', () => {
    if (!confirm(tr('Убрать подложку из проекта?'))) return;
    world.underlay = null;
    applyUnderlay(); renderUnderlayPanel(); markDirty();
  });
  document.querySelectorAll('[data-urect]').forEach((el) => el.addEventListener('change', () => {
    const v = parseFloat(el.value);
    const r = [...world.underlay.rect];
    if (Number.isFinite(v)) r[+el.dataset.urect] = v;
    if (r[2] - r[0] < 1 || r[3] - r[1] < 1) { toast(tr('Правый край должен быть восточнее левого, верхний — севернее нижнего'), true); renderUnderlayPanel(); return; }
    world.underlay.rect = r;
    applyUnderlay(); markDirty();
  }));
  $('#opt-minimap').addEventListener('change', (e) => { state.minimap = e.target.checked; minimap.setVisible(e.target.checked); });
  $('#scene-list').addEventListener('click', (e) => {
    const it = e.target.closest('[data-id]');
    if (!it) return;
    if (state.tool !== 'select') setTool('select');
    select(it.dataset.id, { toggle: e.shiftKey || e.ctrlKey || e.metaKey });
  });
  $('#scene-list').addEventListener('dblclick', (e) => { const it = e.target.closest('[data-id]'); if (it) { select(it.dataset.id); focusSelected(); } });
}

function setLayer(i) {
  state.layer = i;
  document.querySelectorAll('[data-layer]').forEach((b) => b.classList.toggle('active', +b.dataset.layer === i));
  if (state.brush !== 'paint') setBrush('paint');
}

// ======================= Группы =======================
// world.groups = [{ id, name, hidden, locked }], у сущности — поле group (id группы).
const groupById = (gid) => (gid ? world.groups.find((g) => g.id === gid) ?? null : null);
function groupOf(e) { return e?.group ? groupById(e.group) : null; }
function isHidden(id) { return !!groupOf(findEnt(id)?.e)?.hidden; }
function isLocked(id) { return !!groupOf(findEnt(id)?.e)?.locked; }
/** Set id скрытых сущностей (или null, если скрытых групп нет). */
function hiddenIds() {
  if (!world?.groups?.some((g) => g.hidden)) return null;
  const hid = new Set(world.groups.filter((g) => g.hidden).map((g) => g.id));
  const out = new Set();
  for (const key of Object.values(LAYERS)) for (const e of world[key]) if (hid.has(e.group)) out.add(e.id);
  return out;
}
function membersOf(gid) {
  const out = [];
  for (const [type, key] of Object.entries(LAYERS)) for (const e of world[key]) if (e.group === gid) out.push({ type, e });
  return out;
}
function nextGroupId() {
  let n = 0;
  for (const g of world.groups) { const m = g.id.match(/^group_(\d+)$/); if (m) n = Math.max(n, +m[1]); }
  return `group_${String(n + 1).padStart(2, '0')}`;
}
function createGroup(name, ids = []) {
  const g = { id: nextGroupId(), name: name.trim() || tr('Группа'), hidden: false, locked: false };
  world.groups.push(g);
  for (const id of ids) { const f = findEnt(id); if (f) f.e.group = g.id; }
  return g;
}

/** Применить видимость групп к 3D-сцене, подложке и выбору. */
function applyGroupVisibility() {
  for (const [id, g] of vis) g.visible = !isHidden(id);
  repaintOverlay();
  const keep = [...selection].filter((id) => !isHidden(id));
  if (keep.length !== selection.size) selectMany(keep);
  minimap.invalidate();
}

function groupFromSelection() {
  if (!selection.size) { toast(tr('Сначала выберите объекты (Shift+рамка или Shift+клик)'), true); return; }
  const name = prompt(tr('Название группы для {n} элементов:', { n: selection.size }), tr('Новая группа'));
  if (name == null) return;
  history.record();
  const g = createGroup(name, [...selection]);
  renderGroups();
  renderSceneList();
  renderInspector();
  markDirty();
  toast(tr('Группа «{name}»: {n} элементов', { name: g.name, n: selection.size }), false, true);
}

function groupAction(act, gid) {
  const g = groupById(gid);
  if (!g) return;
  const members = membersOf(gid);
  switch (act) {
    case 'hide':
      history.record();
      g.hidden = !g.hidden;
      applyGroupVisibility();
      break;
    case 'lock':
      history.record();
      g.locked = !g.locked;
      if (g.locked) selectMany([...selection].filter((id) => findEnt(id)?.e.group !== gid));
      else { updateGizmo(); updateHandles(); }
      break;
    case 'select':
      if (g.hidden || g.locked) { toast(tr('Группа скрыта или заблокирована'), true); return; }
      if (state.tool !== 'select') setTool('select');
      selectMany(members.map((m) => m.e.id));
      return;
    case 'rename': {
      const name = prompt(tr('Новое название группы:'), g.name);
      if (name == null || !name.trim()) return;
      history.record();
      g.name = name.trim();
      break;
    }
    case 'copy': {
      if (!members.length) { toast(tr('В группе нет элементов'), true); return; }
      history.record();
      const ids = members.map((m) => m.e.id);
      const b = boundsOf(ids);
      const ng = createGroup(tr('{name} (копия)', { name: g.name }));
      const made = duplicateEntities(ids, { dx: Math.ceil(b.maxX - b.minX) + 5, group: ng.id });
      if (state.tool !== 'select') setTool('select');
      selectMany(made);
      toast(tr('Скопирована группа «{name}»: {n} элементов, сдвиг на {dx} м на восток', { name: g.name, n: made.length, dx: Math.ceil(b.maxX - b.minX) + 5 }), false, true);
      break;
    }
    case 'ungroup':
      if (!confirm(tr('Расформировать группу «{name}»? Элементы ({n}) останутся на месте.', { name: g.name, n: members.length }))) return;
      history.record();
      for (const m of members) delete m.e.group;
      world.groups = world.groups.filter((x) => x !== g);
      applyGroupVisibility();
      updateGizmo(); updateHandles();
      break;
    case 'add':
      if (!selection.size) { toast(tr('Сначала выберите, что добавить в группу'), true); return; }
      history.record();
      for (const f of selectedEnts()) f.e.group = gid;
      applyGroupVisibility();
      break;
  }
  renderGroups();
  renderSceneList();
  renderInspector();
  markDirty();
}

function renderGroups() {
  const el = $('#group-list');
  if (!el || !world) return;
  const rows = world.groups.map((g) => {
    const n = membersOf(g.id).length;
    return `<div class="group-row${g.hidden ? ' is-hidden' : ''}" data-gid="${esc(g.id)}">` +
      `<button class="ico${g.hidden ? '' : ' on'}" data-gact="hide" title="${g.hidden ? tr('Показать') : tr('Скрыть')}">${g.hidden ? '◌' : '◉'}</button>` +
      `<button class="ico${g.locked ? ' on' : ''}" data-gact="lock" title="${g.locked ? tr('Разблокировать') : tr('Заблокировать: нельзя выбрать и сдвинуть во вьюпорте')}">${g.locked ? '🔒' : '🔓'}</button>` +
      `<span class="gname" data-gact="select" title="${tr('Клик — выбрать все элементы группы, двойной клик — переименовать')}">${esc(g.name)}</span>` +
      `<span class="muted">${n}</span>` +
      `<button class="ico" data-gact="add" title="${tr('Добавить выбранное в эту группу')}">＋</button>` +
      `<button class="ico" data-gact="copy" title="${tr('Копия группы рядом (со всеми элементами)')}">⧉</button>` +
      `<button class="ico" data-gact="ungroup" title="${tr('Расформировать группу (элементы останутся)')}">×</button></div>`;
  });
  el.innerHTML = rows.join('') || `<div class="hint">${tr('Групп нет. Выберите элементы и нажмите «＋ Из выбранного».')}</div>`;
}

// ======================= Подложка (фоновая картинка) =======================
// world.underlay = { src: dataURL, name, opacity, visible, rect: [minX, minZ, maxX, maxZ] } — только в проекте, не в экспорте.
let underlayImg = null, underlaySrc = null, underlayTex = null;

function applyUnderlay() {
  const u = world.underlay;
  if (!u?.src) {
    UNDERLAY.alpha.value = 0;
    underlayImg = null; underlaySrc = null;
    minimap.invalidate();
    return;
  }
  if (u.src !== underlaySrc) {
    underlaySrc = u.src;
    const img = new Image();
    img.onload = () => {
      if (underlaySrc !== u.src) return;
      underlayImg = img;
      underlayTex?.dispose();
      underlayTex = new THREE.Texture(img);
      underlayTex.colorSpace = THREE.SRGBColorSpace;
      underlayTex.anisotropy = 4;
      underlayTex.needsUpdate = true;
      UNDERLAY.tex.value = underlayTex;
      applyUnderlay();
    };
    img.src = u.src;
    underlayImg = null;
  }
  const [x0, z0, x1, z1] = u.rect;
  UNDERLAY.rect.value.set(x0, z0, x1, z1);
  UNDERLAY.alpha.value = underlayImg && u.visible ? u.opacity : 0;
  minimap.invalidate();
}

/** Подложка для 2D-рисования или null. */
function underlayDrawable() {
  const u = world?.underlay;
  return u?.visible && underlayImg ? { image: underlayImg, rect: u.rect, opacity: u.opacity } : null;
}

async function loadUnderlayFile(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error(tr('картинка не читается'))); i.src = url; });
    // уменьшить до 2048 px по большей стороне, чтобы проект и автосохранение не раздувались
    const k = Math.min(1, 2048 / Math.max(img.naturalWidth, img.naturalHeight));
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(img.naturalWidth * k));
    cv.height = Math.max(1, Math.round(img.naturalHeight * k));
    cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
    const png = /png|gif|webp/i.test(file.type);
    const src = cv.toDataURL(png ? 'image/png' : 'image/jpeg', 0.85);
    const b = world.terrain.bounds;
    world.underlay = { src, name: file.name, opacity: world.underlay?.opacity ?? 0.6, visible: true, rect: [b.minX, b.minZ, b.maxX, b.maxZ] };
    applyUnderlay();
    renderUnderlayPanel();
    markDirty();
    toast(tr('Подложка «{name}» ({w}×{h}) растянута по границам карты', { name: file.name, w: cv.width, h: cv.height }), false, true);
  } catch (err) {
    toast(tr('Не удалось загрузить подложку: {msg}', { msg: err.message }), true);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function renderUnderlayPanel() {
  const u = world?.underlay;
  $('#underlay-opts').style.display = u ? '' : 'none';
  $('#underlay-name').textContent = u ? u.name || tr('картинка') : tr('Нет подложки');
  if (!u) return;
  $('#underlay-visible').checked = u.visible;
  $('#underlay-opacity').value = u.opacity;
  $('#underlay-opacity-val').textContent = Math.round(u.opacity * 100);
  document.querySelectorAll('[data-urect]').forEach((el) => { if (document.activeElement !== el) el.value = u.rect[+el.dataset.urect]; });
}

// ======================= Каталог префабов Unity =======================
// world.catalog = { format, project, generatedAt, root, items: [{ id, name, path, guid, category, kind, size, color, preview }] }
function registerCatalog() {
  clearPrefabPresets();
  const items = world.catalog?.items ?? [];
  if (items.length && !items.some((it) => it.preview)) {
    try {
      const pv = JSON.parse(localStorage.getItem(PREVIEWS_KEY) ?? localStorage.getItem(LEGACY_PREVIEWS_KEY) ?? '{}');
      for (const it of items) if (pv[it.id]) it.preview = pv[it.id];
    } catch { /* превью необязательны */ }
  }
  for (const it of items) registerPrefabPreset(it);
  for (const o of world.objects) ensurePrefabPreset(o);
}

function loadCatalog(json, fileName) {
  if (!io.isFormat(json, 'prefab-catalog') || !Array.isArray(json.items)) {
    throw new Error(tr('это не каталог префабов ProtoLevel (нужен "format": "protolevel/prefab-catalog")'));
  }
  const seen = new Set();
  const items = json.items
    .filter((it) => it && typeof it.id === 'string' && typeof it.path === 'string')
    .map((it) => ({ ...it, id: it.id.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'prefab' }))
    .filter((it) => !seen.has(it.id) && seen.add(it.id));
  world.catalog = {
    format: json.format, version: json.version ?? 1, project: json.project ?? '', generatedAt: json.generatedAt ?? '',
    root: json.root ?? '', items,
  };
  try {
    localStorage.setItem(PREVIEWS_KEY, JSON.stringify(Object.fromEntries(items.filter((it) => it.preview).map((it) => [it.id, it.preview]))));
  } catch {
    toast(tr('Превью каталога не поместились в хранилище браузера — после перезагрузки сохраните/откройте проект файлом'), true);
  }
  registerCatalog();
  rebuildAll();
  renderPrefabPanel();
  markDirty();
  const missing = world.objects.filter((o) => PRESET_BY_ID[o.preset]?.missing).length;
  toast(tr('Каталог «{name}»: {n} префабов', { name: json.project || fileName, n: items.length }) + (missing ? tr('; объектов с префабом не из каталога: {n}', { n: missing }) : ''), !!missing, !missing);
}

function renderPrefabPanel() {
  const items = world?.catalog?.items ?? [];
  $('#prefab-count').textContent = items.length ? `· ${items.length}${world.catalog.project ? ` · ${world.catalog.project}` : ''}` : '';
  $('#catalog-clear').style.display = items.length ? '' : 'none';
  $('#prefab-filter').style.display = items.length > 6 ? '' : 'none';
  const q = $('#prefab-filter').value.trim().toLowerCase();
  const list = items.filter((it) => !q || `${it.name} ${it.path} ${it.category}`.toLowerCase().includes(q));
  const byCat = {};
  for (const it of list.slice(0, 400)) (byCat[it.category || 'Prefabs'] ??= []).push(it);
  let html = '';
  for (const [cat, arr] of Object.entries(byCat)) {
    html += `<div class="kind-title">${esc(cat)} (${arr.length})</div><div class="prefab-grid">` + arr.map((it) => {
      const p = PRESET_BY_ID[`prefab:${it.id}`];
      const img = it.preview ? `<img src="${esc(it.preview)}" alt="" loading="lazy">` : `<span class="noprev" style="background:${p?.color}"></span>`;
      return `<button class="prefab-btn${state.placePreset === p?.id ? ' active' : ''}" data-preset="${esc(p?.id ?? '')}" ` +
        `title="${esc(`${it.name}\n${it.path}\n${tr('{size} м · {kind}', { size: (p?.size ?? []).join(' × '), kind: KINDS[p?.kind]?.label ?? p?.kind })}`)}">${img}<span class="nm">${esc(it.name)}</span></button>`;
    }).join('') + '</div>';
  }
  if (list.length > 400) html += `<div class="hint">${tr('Показаны первые 400 из {n} — уточните поиск.', { n: list.length })}</div>`;
  $('#prefab-grid').innerHTML = html || `<div class="hint">${items.length ? tr('Ничего не найдено')
    : tr('Свои модели: в Unity выполните Tools → ProtoLevel → Export Prefab Catalog и загрузите полученный файл. Объекты будут ссылаться на префабы, импортёр поставит их сам.')}</div>`;
}

// ======================= Список сцены =======================
function entColor(type, e) {
  if (type === 'object') return PRESET_BY_ID[e.preset]?.color;
  if (type === 'wall') return WALL_BY_ID[e.type]?.color;
  if (type === 'zone') return ZONE_BY_ID[e.kind]?.color;
  if (type === 'path') return pathColor(e);
  return '#ffd84a';
}

function renderSceneList() {
  if (!world) return;
  const q = $('#scene-filter').value.trim().toLowerCase();
  const match = (e) => !q || [e.id, e.name, e.note, e.text, groupOf(e)?.name, ...(e.tags ?? []), ...(e.refs ?? [])].join(' ').toLowerCase().includes(q);
  const groups = [];
  const byKind = {};
  for (const o of world.objects) if (match(o)) (byKind[o.kind] ??= []).push(o);
  for (const k of Object.keys(KINDS).concat(Object.keys(byKind).filter((k) => !KINDS[k]))) {
    if (byKind[k]?.length) groups.push([KINDS[k]?.label ?? k, 'object', byKind[k]]);
  }
  for (const [title, type] of [[tr('Стены'), 'wall'], [tr('Зоны'), 'zone'], [tr('Пути'), 'path'], [tr('Заметки'), 'note']]) {
    const list = world[LAYERS[type]].filter(match);
    if (list.length) groups.push([title, type, list]);
  }
  let html = '';
  for (const [title, type, list] of groups) {
    html += `<div class="list-kind">${title} (${list.length})</div>`;
    for (const e of list) {
      const desc = e.name || e.note || e.text || '';
      const g = groupOf(e);
      html += `<div class="list-item${selection.has(e.id) ? ' selected' : ''}${g?.hidden ? ' is-hidden' : ''}" data-id="${esc(e.id)}">` +
        `<span class="swatch" style="background:${entColor(type, e) ?? '#f0f'}"></span>` +
        `<span class="id">${esc(e.id)}</span>${g ? `<span class="gtag">${esc(g.name)}${g.locked ? ' 🔒' : ''}</span>` : ''}<span class="desc">${esc(desc)}</span></div>`;
    }
  }
  $('#scene-list').innerHTML = html || `<div class="hint">${tr('Пусто. Выберите предмет или инструмент слева и кликните по земле.')}</div>`;
  const total = io.LAYER_KEYS.reduce((s, k) => s + world[k].length, 0);
  $('#obj-count').textContent = total ? `· ${total}` : '';
  $('#scene-list .selected')?.scrollIntoView({ block: 'nearest' });
}

// ======================= Инспектор =======================
const F = {
  id: { f: 'id', t: 'id', l: 'ID (латиница, цифры, _)' }, // i18n-key
  name: { f: 'name', t: 'str', l: 'Название', ph: 'Например: Дом кузнеца' }, // i18n-key
  tags: { f: 'tags', t: 'list', l: 'Теги (через запятую)', ph: 'cover, quest_main' }, // i18n-key
  refs: { f: 'refs', t: 'list', l: 'Связанные ID (через запятую)', ph: 'npc_01, spawn_enemy_02' }, // i18n-key
  note: { f: 'note', t: 'text', l: 'Заметка для ИИ / дизайнера', ph: 'Что здесь происходит, как это должно выглядеть в игре' }, // i18n-key
  group: { f: 'group', t: 'group', l: 'Группа' }, // i18n-key
};
const lenInfo = (e) => tr('{pts} · длина {len} м', { pts: tn(e.points.length, 'точка', 'точки', 'точек'), len: r1(polylineLength(e.points, e.closed)) });
const SPECS = {
  object: [F.id, F.name, F.group,
    { row: [['pos.0', 'X (восток)', 0.5], ['pos.1', 'Y (высота)', 0.5], ['pos.2', 'Z (север)', 0.5]] }, // i18n-key
    { row: [['size.0', 'Ширина X', 0.25], ['size.1', 'Высота Y', 0.25], ['size.2', 'Глубина Z', 0.25]] }, // i18n-key
    { row: [['rotY', 'Поворот Y°', 15]] }, // i18n-key
    { t: 'info', get: (e) => tr('Префаб Unity: {path}', { path: e.prefab }) + (PRESET_BY_ID[e.preset]?.missing ? tr(' — нет в загруженном каталоге') : ''), when: (e) => !!e.prefab },
    F.tags, F.note],
  wall: [F.id, F.name, F.group, { f: 'type', t: 'select', l: 'Тип', options: WALL_TYPES }, // i18n-key
    { row: [['height', 'Высота, м', 0.1], ['thickness', 'Толщина, м', 0.05]] }, // i18n-key
    { f: 'closed', t: 'bool', l: 'Замкнутый контур' }, { t: 'info', get: lenInfo }, // i18n-key
    { f: 'points', t: 'points', l: 'Точки: x, z (по строке)' }, F.tags, F.note], // i18n-key
  zone: [F.id, F.name, F.group, { f: 'kind', t: 'select', l: 'Тип зоны', options: ZONE_KINDS }, // i18n-key
    { t: 'info', get: (e) => tr('{pts} · площадь {area} м²', { pts: tn(e.polygon.length, 'точка', 'точки', 'точек'), area: Math.round(polygonArea(e.polygon)) }) },
    { f: 'polygon', t: 'points', l: 'Полигон: x, z (по строке)' }, F.refs, F.tags, F.note], // i18n-key
  path: [F.id, F.name, F.group, { f: 'kind', t: 'select', l: 'Тип пути', options: PATH_KINDS }, // i18n-key
    { f: 'surface', t: 'select', l: 'Покрытие дороги', options: ROAD_SURFACES, when: (e) => e.kind === 'road' }, // i18n-key
    { t: 'info', get: gradeInfo, when: (e) => e.kind === 'road' || e.kind === 'river' },
    { row: [['width', 'Ширина, м', 0.5]] }, { f: 'closed', t: 'bool', l: 'Замкнутый (петля)' }, { t: 'info', get: lenInfo }, // i18n-key
    { f: 'points', t: 'points', l: 'Точки: x, z (по строке, по направлению)' }, F.refs, F.tags, F.note], // i18n-key
  note: [F.id, { f: 'text', t: 'text', l: 'Текст заметки', rows: 6, ph: 'Что здесь должно быть / происходить' }, // i18n-key
    { f: 'attachedTo', t: 'attach', l: 'Относится к' }, F.group, // i18n-key
    { t: 'info', get: (e) => tr('Точка: {p}', { p: e.pos.join(', ') }) }],
};
const TYPE_LABEL = { object: 'Объект', wall: 'Стена', zone: 'Зона', path: 'Путь', note: 'Заметка' }; // i18n-key

function headOf({ type, e }) {
  if (type === 'object') { const p = PRESET_BY_ID[e.preset]; return [p?.color, p?.label ?? e.preset, KINDS[e.kind]?.label ?? e.kind, p?.description]; }
  if (type === 'wall') { const t = WALL_BY_ID[e.type]; return [t.color, t.label, tr('стена'), t.description]; }
  if (type === 'zone') { const t = ZONE_BY_ID[e.kind]; return [t.color, t.label, tr('зона'), t.description]; }
  if (type === 'path') {
    const t = PATH_BY_ID[e.kind], sf = e.kind === 'road' ? SURFACE_BY_ID[e.surface] : null;
    return [pathColor(e), sf ? `${t.label}: ${sf.label.toLowerCase()}` : t.label, tr('путь'), sf ? sf.description : t.description];
  }
  return ['#ffd84a', tr('Заметка'), '', tr('Свободный текст для ИИ и команды')];
}

function fieldHtml(s, i, e) {
  if (s.when && !s.when(e)) return '';
  if (s.row) return `<div class="row3">${s.row.map(([f, l, step]) =>
    `<label>${tr(l)}<input type="number" step="${step}" data-f="${f}" data-t="num"></label>`).join('')}</div>`;
  const ph = s.ph ? ` placeholder="${esc(tr(s.ph))}"` : '';
  const attrs = `data-f="${s.f}" data-t="${s.t}"`;
  s = { ...s, l: tr(s.l ?? '') };
  switch (s.t) {
    case 'info': return `<div class="info" data-info="${i}"></div>`;
    case 'text': return `<label>${s.l}<textarea ${attrs} rows="${s.rows ?? 4}"${ph}></textarea></label>`;
    case 'points': return `<label>${s.l}<textarea ${attrs} rows="5" spellcheck="false" class="mono"></textarea></label>`;
    case 'bool': return `<label class="chk-row"><input type="checkbox" ${attrs}> ${s.l}</label>`;
    case 'select': return `<label>${s.l}<select ${attrs}>${s.options.map((o) => `<option value="${o.id}">${esc(o.label)} (${o.id})</option>`).join('')}</select></label>`;
    case 'group': return `<label>${s.l}<select ${attrs}>${groupOptions()}</select></label>`;
    case 'attach': {
      const opts = [...allIds()].filter((id) => id !== selectedId && findEnt(id).type !== 'note').sort();
      return `<label>${s.l}<select ${attrs}><option value="">${tr('— ни к чему —')}</option>${opts.map((id) => `<option value="${esc(id)}">${esc(id)}</option>`).join('')}</select></label>`;
    }
    default: return `<label>${s.l}<input ${attrs}${ph} spellcheck="false"></label>`;
  }
}

function groupOptions(withKeep = false) {
  return (withKeep ? `<option value="__keep">${tr('— не менять —')}</option>` : '') + `<option value="">${tr('— без группы —')}</option>` +
    world.groups.map((g) => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join('') +
    `<option value="__new">${tr('＋ Новая группа…')}</option>`;
}

/** Инспектор для нескольких выбранных: состав и групповые операции. */
function renderMultiInspector(body) {
  const ents = selectedEnts();
  const byType = {};
  for (const f of ents) byType[f.type] = (byType[f.type] ?? 0) + 1;
  const parts = Object.entries(byType).map(([t, n]) => `${tr(TYPE_LABEL[t]).toLowerCase()}: ${n}`).join(', ');
  const locked = ents.filter((f) => isLocked(f.e.id)).length;
  const gids = new Set(ents.map((f) => f.e.group ?? ''));
  body.className = '';
  body.dataset.id = '__multi';
  body.innerHTML = `
    <div class="insp-head"><span class="swatch" style="background:#ffd84a"></span>${tr('Выбрано: {n}', { n: ents.length })}</div>
    <div class="hint insp-desc">${esc(parts)}${locked ? tr(' · заблокировано: {n}', { n: locked }) : ''}</div>
    <label>${tr('Группа')}<select id="multi-group">${groupOptions(gids.size > 1)}</select></label>
    <div class="hint">${tr('Тяни любой выбранный элемент — сдвинется всё выделение. Q/E — поворот объектов, End — на землю.')}</div>
    <div class="btns">
      <button data-act="focus" title="F">${tr('Показать')}</button>
      <button data-act="group-new" title="${tr('Создать группу из выбранного')}">${tr('В новую группу')}</button>
      <button data-act="ground" title="End">${tr('На землю')}</button>
      <button data-act="dup" title="Ctrl+D">${tr('Дублировать')}</button>
      <button data-act="del" class="danger" title="Del">${tr('Удалить')}</button>
    </div>
    <div class="multi-list">${ents.map((f) => `<span class="chip" data-id="${esc(f.e.id)}">${esc(f.e.id)}</span>`).join('')}</div>`;
  const sel = $('#multi-group');
  sel.value = gids.size > 1 ? '__keep' : [...gids][0];
  sel.addEventListener('change', () => {
    let gid = sel.value;
    if (gid === '__keep') return;
    history.record();
    if (gid === '__new') {
      const name = prompt(tr('Название новой группы:'), tr('Новая группа'));
      if (name == null) { history.discard(); renderInspector(); return; }
      gid = createGroup(name).id;
    }
    for (const f of ents) { if (gid) f.e.group = gid; else delete f.e.group; }
    applyGroupVisibility();
    renderGroups(); renderSceneList(); renderInspector();
    markDirty();
  });
}

function renderInspector() {
  const body = $('#inspector-body');
  if (isMulti()) { renderMultiInspector(body); return; }
  const f = findEnt(selectedId);
  if (!f) { body.className = 'empty'; body.textContent = tr('Ничего не выбрано'); delete body.dataset.id; return; }
  const [color, label, sub, desc] = headOf(f);
  const btns = [
    f.type === 'object' || f.type === 'note' ? `<button data-act="ground" title="End">${tr('На землю')}</button>` : '',
    `<button data-act="focus" title="F">${tr('Показать')}</button>`,
    f.type === 'path' && ['road', 'river'].includes(f.e.kind)
      ? `<button data-act="carve" title="${f.e.kind === 'river' ? tr('Вырыть русло: уровень воды не растёт по течению, плавные берега') : tr('Выровнять рельеф под дорогой: ровное полотно, уклон не круче нормы покрытия, плавные откосы')}">${tr('Врезать в рельеф')}</button>` : '',
    f.type !== 'note' ? `<button data-act="dup" title="Ctrl+D">${tr('Дублировать')}</button>` : '',
    `<button data-act="del" class="danger" title="Del">${tr('Удалить')}</button>`,
  ].join('');
  body.className = '';
  body.dataset.id = f.e.id;
  body.innerHTML = `
    <div class="insp-head"><span class="swatch" style="background:${color}"></span>${esc(label)}
      <span class="muted">· ${esc(sub || tr(TYPE_LABEL[f.type]))}</span></div>
    ${desc ? `<div class="hint insp-desc">${esc(desc)}</div>` : ''}
    ${SPECS[f.type].map((s, i) => fieldHtml(s, i, f.e)).join('')}
    ${DRAW_TOOLS.includes(f.type) ? `<div class="hint">${tr('Тяни линию/зону — двигается целиком; тяни белые точки — вершины; серая точка-середина добавляет вершину; Del удаляет выбранную вершину.')}</div>` : ''}
    <div class="btns">${btns}</div>`;
  refreshInspectorValues();
}

function getVal(e, f) {
  if (f.includes('.')) { const [a, i] = f.split('.'); return e[a][+i]; }
  return e[f];
}

function refreshInspectorValues() {
  const f = findEnt(selectedId);
  if (!f) return;
  const body = $('#inspector-body');
  if (body.dataset.id !== f.e.id) return; // в панели ещё поля другого объекта
  for (const el of body.querySelectorAll('[data-f]')) {
    if (document.activeElement === el) continue;
    const v = getVal(f.e, el.dataset.f);
    switch (el.dataset.t) {
      case 'bool': el.checked = !!v; break;
      case 'list': el.value = (v ?? []).join(', '); break;
      case 'points': el.value = (v ?? []).map((p) => `${p[0]}, ${p[1]}`).join('\n'); break;
      case 'group': el.value = v ?? ''; break;
      default: el.value = v ?? '';
    }
  }
  for (const el of body.querySelectorAll('[data-info]')) el.textContent = SPECS[f.type][+el.dataset.info]?.get?.(f.e) ?? '';
}

$('#inspector-body').addEventListener('change', (ev) => {
  const el = ev.target.closest('[data-f]');
  const fe = findEnt(selectedId);
  if (!el || !fe || ev.currentTarget.dataset.id !== fe.e.id) return; // поле от другого объекта
  const { e, type } = fe;
  const f = el.dataset.f, t = el.dataset.t;
  if (t === 'id') { renameEntity(fe, el.value, el); return; }
  if (t === 'group') {
    let gid = el.value;
    history.record();
    if (gid === '__new') {
      const name = prompt(tr('Название новой группы:'), tr('Новая группа'));
      if (name == null) { history.discard(); refreshInspectorValues(); return; }
      gid = createGroup(name).id;
    }
    if (gid) e.group = gid; else delete e.group;
    applyGroupVisibility();
    renderGroups(); renderSceneList(); renderInspector(); updateGizmo(); updateHandles();
    markDirty();
    return;
  }

  let pts = null;
  if (t === 'points') {
    pts = el.value.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => l.split(/[\s,;]+/).map(Number))
      .filter((p) => p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1])).map((p) => [r2(p[0]), r2(p[1])]);
    if (pts.length < minPts(type)) { toast(tr('Нужно минимум {n} точки в формате «x, z»', { n: minPts(type) }), true); refreshInspectorValues(); return; }
  }
  let num = null;
  if (t === 'num') {
    num = parseFloat(el.value);
    if (!Number.isFinite(num)) { refreshInspectorValues(); return; }
  }

  history.record();
  switch (t) {
    case 'num': {
      if (f.startsWith('size.')) num = Math.max(0.05, num);
      if (f === 'height') num = Math.max(0.1, num);
      if (f === 'thickness') num = Math.max(0.02, num);
      if (f === 'width') num = Math.max(0, num);
      if (f === 'rotY') num = ((num % 360) + 360) % 360;
      if (f.includes('.')) { const [a, i] = f.split('.'); e[a][+i] = r2(num); } else e[f] = r2(num);
      break;
    }
    case 'bool': e[f] = el.checked; break;
    case 'list': e[f] = el.value.split(',').map((s) => s.trim()).filter(Boolean); break;
    case 'points': e[f] = pts; activeVertex = null; delete e.carved; break;
    case 'attach': e[f] = el.value || null; break;
    case 'select':
      e[f] = el.value;
      if (type === 'wall') { const d = WALL_BY_ID[el.value]; e.height = d.height; e.thickness = d.thickness; }
      if (type === 'path' && f === 'kind') {
        if (el.value === 'road') { e.surface = SURFACE_BY_ID[e.surface] ? e.surface : 'dirt'; e.width = SURFACE_BY_ID[e.surface].width; }
        else { delete e.surface; e.width = PATH_BY_ID[el.value].width; }
      }
      if (type === 'path' && f === 'surface') e.width = SURFACE_BY_ID[el.value].width;
      break;
    default: e[f] = el.value;
  }
  rebuildVis(e.id);
  updateHandles();
  updateGizmo();
  if (t === 'select' || t === 'bool' || t === 'attach') renderInspector(); else refreshInspectorValues();
  renderSceneList();
  markDirty();
});

$('#inspector-body').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip[data-id]');
  if (chip) { select(chip.dataset.id); return; }
  const b = e.target.closest('[data-act]');
  if (!b) return;
  ({ ground: dropToGround, focus: focusSelected, dup: duplicateSelected, carve: carveSelected, 'group-new': groupFromSelection, del: () => { activeVertex = null; deleteSelected(); } })[b.dataset.act]?.();
});

/** Врезать выбранную дорогу/реку в рельеф. */
function carveSelected() {
  const f = findEnt(selectedId);
  if (f?.type !== 'path' || !['road', 'river'].includes(f.e.kind) || f.e.points.length < 2) return;
  history.record();
  const r = carvePath(world.terrain, f.e);
  if (!r.changed) { history.discard(); toast(tr('Рельеф под путём уже ровный — менять нечего')); return; }
  f.e.carved = true;
  world.terrain.refreshAll();
  rebuildDraped();
  renderInspector();
  markDirty();
  toast(f.e.kind === 'river'
    ? tr('Русло реки врезано ({n} точек рельефа). Ctrl+Z — отменить.', { n: r.changed })
    : tr('Дорога врезана в рельеф ({n} точек), макс. уклон теперь {g}%. Ctrl+Z — отменить.', { n: r.changed, g: Math.round(r.grade * 100) }), false, true);
}

/** Уклон дороги по текущему рельефу — для инспектора. */
function gradeInfo(e) {
  if (e.points.length < 2) return '';
  if (e.kind === 'river') return e.carved ? tr('Русло врезано в рельеф') : tr('Русло не врезано — кнопка «Врезать в рельеф» ниже');
  const g = maxGrade(world.terrain, e.points, e.closed), lim = gradeLimit(e);
  const pct = Math.round(g * 100), limPct = Math.round(lim * 100);
  return tr('Макс. уклон по рельефу {g}%', { g: pct }) + (g > lim + 0.005 ? tr(' — круче нормы {lim}% для этого покрытия', { lim: limPct }) : tr(' (норма до {lim}%)', { lim: limPct })) +
    (e.carved ? tr(' · врезана') : '');
}

let toastTimer = null;
function toast(msg, error = false, ok = false) {
  const el = $('#status-msg');
  el.textContent = msg;
  el.className = error ? 'error' : ok ? 'ok' : '';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.textContent = ''; }, error ? 7000 : 4000);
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
  const T = world.terrain, b = T.bounds;
  // reachX/reachZ — насколько далеко от точки фокуса край ещё считается «рядом» (в кадре)
  let fx, fz, reachX, reachZ;
  if (topView) {
    const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
    fx = top.cx; fz = top.cz; reachZ = top.scale * 0.95; reachX = top.scale * aspect * 0.95;
  } else {
    fx = orbit.target.x; fz = -orbit.target.z;
    reachX = reachZ = Math.max(20, camera.position.distanceTo(orbit.target) * 0.8);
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
    o.visible = !stroke && !draft && can && d < 1;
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
    if (hit) {
      world.terrain.applyBrush(state.brush, hit.x, hit.z, state.radius, state.strength, dt, {
        invert: stroke.invert, target: stroke.target, layer: state.layer,
      });
    }
  }
  if (!topView) orbit.update();
  // заметки, привязанные к объектам, следуют за ними
  for (const n of world.notes) {
    if (!n.attachedTo) continue;
    const g = vis.get(n.id);
    if (g) g.position.copy(noteAnchor(n));
  }
  // ручки — постоянного экранного размера
  for (const h of handlesGroup.children) {
    const s = topView ? top.scale * 0.012 : camera.position.distanceTo(h.position) * 0.011;
    h.scale.setScalar(Math.max(0.12, s) * (h.userData.mid ? 0.7 : 1));
  }
  updateCompass();
  updateEdgeButtons();
  if (mode2d) draw2D(); else renderer.render(scene, camera);
  labelRenderer.render(scene, camera);
  updateMinimap();
}

// ======================= 2D-режим (без WebGL) =======================
const view2dCtx = mode2d ? canvas.getContext('2d') : null;

/** Мировая точка → пиксели canvas (CSS) для текущего вида сверху. */
function view2dTransform() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const kv = h / (2 * top.scale);
  return { w, h, kv, X: (x) => w / 2 + (x - top.cx) * kv, Y: (z) => h / 2 - (z - top.cz) * kv };
}

function draw2D() {
  const ctx = view2dCtx;
  const dpr = renderer.pixelRatio;
  const { w, h, kv, X, Y } = view2dTransform();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#1d2026';
  ctx.fillRect(0, 0, w, h);
  const T = world.terrain, b = T.bounds;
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
  drawEntities(ctx, world, { X, Y, k: kv, labels: false, hidden: hiddenIds() });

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
  if (draft) {
    const pts = draft.points.slice();
    if (hit && pointerInside) { const { x, z } = snapXZ(hit.x, hit.z); pts.push([x, z]); }
    const color = draft.type === 'wall' ? WALL_BY_ID[state.wallType].color : draft.type === 'zone' ? ZONE_BY_ID[state.zoneKind].color
      : pathColor({ kind: state.pathKind, surface: state.roadSurface });
    ctx.beginPath();
    pts.forEach(([x, z], i) => (i ? ctx.lineTo(X(x), Y(z)) : ctx.moveTo(X(x), Y(z))));
    if (draft.type === 'zone' && pts.length > 2) ctx.closePath();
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
  if (brushRing.visible && hit) {
    const rad = state.tool === 'scatter' ? state.scatterRadius : state.radius;
    ctx.beginPath(); ctx.arc(X(hit.x), Y(hit.z), rad * kv, 0, Math.PI * 2);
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
const minimap = new Minimap(viewport, { onJump: jumpTo });

/** Перенести камеру так, чтобы точка (x, z) оказалась в центре. */
function jumpTo(x, z) {
  if (topView) { top.cx = x; top.cz = z; updateOrtho(); return; }
  const t = new THREE.Vector3(x, world.terrain.heightAt(x, z), -z);
  persp.position.add(t.clone().sub(orbit.target));
  orbit.target.copy(t);
}

const _ray = new THREE.Raycaster();
/** Область карты, которую видит камера: многоугольник [[x, z], ...]. */
function viewFootprint() {
  if (topView) {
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
  const center = topView ? [top.cx, top.cz] : [orbit.target.x, -orbit.target.z];
  minimap.draw(world, viewFootprint(), center, hiddenIds(), underlayDrawable());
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
    if (world) { scene.remove(world.terrain.mesh); world = null; }
    setWorld(io.emptyWorld());
  }
  setTool('select');
  resize();
  if (mode2d) {
    setTopView(true);
    frameWorld();
    $('#btn-view').disabled = true;
    $('#btn-view').title = tr('3D недоступен: {reason}', { reason: mode2dReason });
    document.body.classList.add('mode-2d');
    toast(tr('2D-режим: {reason}. Вид сверху, все инструменты работают.', { reason: mode2dReason }), false, true);
  } else if (w) toast(tr('Восстановлен автосейв «{name}»', { name: w.name }));
  loop();
}

boot();

// Для отладки и тестов из консоли
window.ws = {
  extendMap, select, selectMany, groupAction, createGroup, jumpTo, ruler, loadCatalog, get mode2d() { return mode2d; },
  get world() { return world; }, get selectedId() { return selectedId; }, get selection() { return [...selection]; }, io,
  get top() { return top; }, setTopView,
  renderer, scene, get camera() { return camera; },
  buildBrief: () => buildBrief(world), renderTopdown: () => renderTopdown(world), aiText,
};
