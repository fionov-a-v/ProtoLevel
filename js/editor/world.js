// Мир: история правок, автосохранение, загрузка мира, сущности и их 3D-вид.

import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { MAX_EXTEND } from '../terrain.js';
import { applyTransform, buildObjectMesh } from '../objects.js';
import { buildContour, buildNote, buildPath, buildWall, buildZone, disposeVisual, paintOverlay } from '../annotations.js';
import { labelOf } from '../labels.js';
import { centroid, r2 } from '../geom.js';
import { carvedBeds, syncJoins } from '../rivers.js';
import { ditchBeds, recarveEdited, syncDitches } from '../carve.js';
import { History } from '../history.js';
import * as io from '../io.js';
import { t as tr } from '../i18n.js';
import { app, state } from './state.js';
import { $, AUTOSAVE_KEY, LAYERS, ptsOf, toast } from './common.js';
import { groupOf, hiddenIds, isHidden, isLocked, renderGroups } from './groups.js';
import { applyUnderlay, renderUnderlayPanel } from './underlay.js';
import { registerCatalog, renderPrefabPanel } from './prefabs.js';
import { renderSceneList } from './scene-list.js';
import { annoRoot, objectsRoot, orbit, persp, ruler, scatterView, scene, top, vis } from './scene.js';
import { select, selectMany, updateHandles, updateSelBox } from './selection.js';
import { refreshInspectorValues, renderInspector } from './inspector.js';
import { cancelDraft, renderScatterCounts, setTool } from './tools.js';
import { updateOrtho } from './view.js';
import { minimap } from './view2d-mode.js';
import { renderLayerPalette } from './layers.js';
import { updateHeightInfo } from './world-settings.js';
import { CONTOUR_COLOR, cview, resetContourCache, syncContours } from './contours-mode.js';
import { invalidateLabels } from './labels.js';
import { fileForAutosave, fileTouched } from './project-file.js';

// ======================= История / автосохранение =======================
// Рельеф в истории — заплатки (Terrain.patchTo): только клетки, которые изменила правка, а не копия всей карты.
// tUndo.base — копия рельефа на момент последнего обращения к истории (одна на всю историю). Правки после неё
// рельеф ищет только в кусках, где обновлялась сетка (см. Terrain.patchTo).
// tUndo.open — последняя запись, чья заплатка ещё не посчитана: record() вызывают ДО правки, поэтому заплатку
// считают при следующем обращении к истории, когда правка закончена.
const tUndo = { base: null, open: null };
// Линии врезанных дорог и рек на момент последнего history.record — до правки ({ snap: запись, beds }). После
// правки (markDirty) те, что потеряли отметку carved (сдвинули точки, сменили ширину), врезаются под новую
// линию в том же шаге отмены.
let bedsBefore = null;

/** Досчитать заплатку открытой записи и подтянуть копию рельефа к текущему. */
function settleTerrainUndo() {
  const T = app.world.terrain;
  T.endStroke(); // мазок, чей конец не дошёл (кнопку отпустили вне окна), — укрупнить до записи
  if (!tUndo.base) { tUndo.base = T.undoCopy(); tUndo.open = null; return; }
  const p = T.patchTo(tUndo.base);
  // открытую запись могли отбросить (history.discard): тогда правка просто остаётся в рельефе
  if (tUndo.open && history.undoStack.at(-1) === tUndo.open) tUndo.open.terrain = p;
  tUndo.open = null;
  tUndo.base = T.refreshCopy(tUndo.base, p);
}

export const history = new History(
  () => {
    settleTerrainUndo();
    const snap = {
      terrain: null, // заплатка: досчитает settleTerrainUndo или restore (для undo/redo)
      settings: app.world.terrain.undoSettings(),
      layers: JSON.stringify({ ...Object.fromEntries(io.LAYER_KEYS.map((k) => [k, app.world[k]])), contours: app.world.contours ?? [], scatter: app.world.scatter ?? {}, groups: app.world.groups ?? [] }),
    };
    tUndo.open = snap;
    bedsBefore = { snap, beds: carvedBeds(app.world), ditches: ditchBeds(app.world) };
    return snap;
  },
  (snap, cur) => {
    bedsBefore = null; // отмена и повтор возвращают и пути, и рельеф — перекапывать нечего
    const T = app.world.terrain, st = snap.settings;
    // потолок и свои слои — до заплатки: от слоёв зависят цвета вершин
    const layersChanged = JSON.stringify(st.customLayers ?? []) !== JSON.stringify(T.customLayers);
    T.maxHeight = st.maxHeight ?? T.maxHeight;
    T.baseHeight = st.baseHeight ?? T.baseHeight;
    if (layersChanged) { T.customLayers = structuredClone(st.customLayers ?? []); T._colorsFromLayers(); }
    const r = snap.terrain ? T.applyPatch(snap.terrain) : null;
    if (cur) cur.terrain = r?.inverse ?? null; // обратная заплатка — для повтора
    if (tUndo.open === cur) tUndo.open = null;
    if (r && r.terrain !== T) swapTerrain(r.terrain); // undo/redo расширения карты — другой размер
    else if (layersChanged) T.refreshAll();
    tUndo.base = app.world.terrain.refreshCopy(tUndo.base, r?.inverse ?? null);
    renderLayerPalette();
    Object.assign(app.world, { contours: [] }, JSON.parse(snap.layers));
    resetContourCache(); // рельеф уже из снимка — пересчитывать нечего
    rebuildAll();
    selectMany([...app.selection].filter((id) => findEnt(id) && !isHidden(id) && !isLocked(id)));
  }
);

export let saveTimer = null;
export function markDirty({ pathsSynced = false } = {}) {
  syncRivers();
  if (pathsSynced) bedsBefore = null;
  else recarvePaths();
  syncContours(); // горизонтали поменялись — рельеф под ними пересчитывается
  minimap.invalidate();
  fileTouched();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(autosaveNow, 700);
}
/** Притоки снова на своих реках: главную реку сдвинули, удалили или сменили ей вид. */
export function syncRivers() {
  const ids = syncJoins(app.world);
  for (const id of ids) rebuildVis(id);
  if (ids.length) { updateHandles(); refreshInspectorValues(); }
  return ids;
}
/** Врезанные дороги и реки, у которых правка сняла отметку carved, — врезка под новую линию (в том же шаге отмены). */
function recarvePaths() {
  const b = bedsBefore;
  bedsBefore = null;
  // запись могли отбросить (history.discard — правки не было): её линии уже не «до правки»
  if (!b || history.undoStack.at(-1) !== b.snap) return;
  const { rivers, roads } = recarveEdited(app.world.terrain, app.world, b.beds);
  const ditches = syncDitches(app.world.terrain, app.world, b.ditches);
  if (!ditches && !rivers.length && !roads.length) return;
  rebuildDraped();
  repaintOverlay();
  if (!rivers.length && !roads.length) return;
  if ([...rivers, ...roads].includes(app.selectedId)) renderInspector();
  const msg = [
    rivers.length ? tr('Русло перекопано под изменённую реку: {ids}.', { ids: rivers.join(', ') }) : '',
    roads.length ? tr('Дорога врезана по новой линии, прежняя выемка сглажена: {ids}.', { ids: roads.join(', ') }) : '',
  ].filter(Boolean).join(' ');
  toast(`${msg} ${tr('Ctrl+Z — отменить.')}`, false, true);
}
export function autosaveNow() {
  clearTimeout(saveTimer);
  saveTimer = null;
  updateHeightInfo();
  try {
    const proj = io.serializeProject(app.world);
    if (proj.catalog) proj.catalog = { ...proj.catalog, items: proj.catalog.items.map(({ preview, ...rest }) => rest) };
    const file = fileForAutosave();
    if (file) proj.file = file; // из какого файла мир: после перезагрузки Ctrl+S пишет туда же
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
  state.extendHeight = null;
  cancelDraft();
  if (app.world) { scene.remove(app.world.terrain.mesh); app.world.terrain.dispose(); }
  app.world = w;
  app.world.groups ??= [];
  app.world.underlay ??= null;
  app.world.contours ??= [];
  resetContourCache();
  registerCatalog();
  scene.add(app.world.terrain.mesh);
  app.world.terrain.setGrid($('#opt-grid').checked);
  fitCameraRange();
  updateMapSizeInfo();
  updateHeightInfo();
  renderLayerPalette();
  $('#world-name').value = app.world.name;
  state.flattenHeight = r2(app.world.terrain.heightAt(...app.world.terrain.center));
  $('#flatten-height').value = state.flattenHeight;
  rebuildAll();
  select(null);
  history.clear();
  tUndo.base = null; // копия для заплаток появится при первой записи
  tUndo.open = null;
  frameWorld();
  applyUnderlay();
  renderUnderlayPanel();
  renderPrefabPanel();
  ruler.clear();
  minimap.invalidate();
}

export function frameWorld() {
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
  app.world.terrain = t;
  terrainSwapped(old);
}
/** В мире уже другой террейн вместо old (так расширяет карту ИИ): показать его и освободить прежний. */
export function terrainSwapped(old) {
  const t = app.world.terrain;
  scene.remove(old.mesh);
  old.dispose();
  scene.add(t.mesh);
  t.setGrid($('#opt-grid').checked);
  fitCameraRange();
  updateOrtho();
  updateMapSizeInfo();
}

/** Дальность 3D-камеры по размеру карты: большая карта должна целиком помещаться в кадр. */
function fitCameraRange() {
  const side = Math.max(app.world.terrain.sizeX, app.world.terrain.sizeZ);
  orbit.maxDistance = Math.max(2500, side * 1.5);
  persp.far = Math.max(6000, side * 3);
  persp.updateProjectionMatrix();
}

function updateMapSizeInfo() {
  const t = app.world.terrain, b = t.bounds;
  $('#map-size-info').textContent = tr('{sx} × {sz} м · X {x0}…{x1}, Z {z0}…{z1}', { sx: t.sizeX, sz: t.sizeZ, x0: b.minX, x1: b.maxX, z0: b.minZ, z1: b.maxZ });
}

export const DIR_LABEL = { north: 'север', south: 'юг', east: 'восток', west: 'запад' }; // i18n-key
/**
 * Продлить карту на amount метров (целое, 1…MAX_EXTEND) в сторону dir. Размер самой карты не ограничен;
 * если браузеру не хватит памяти на новый рельеф, карта остаётся прежней. Возвращает true, если карта расширена.
 */
export function extendMap(dir, amount = state.extendStep) {
  if (!Number.isInteger(amount) || amount < 1 || amount > MAX_EXTEND) {
    toast(tr('Введите целое число метров от 1 до {max}', { max: MAX_EXTEND }), true);
    return false;
  }
  const T = app.world.terrain;
  const ns = dir === 'north' || dir === 'south';
  const flat = state.extendKeep ? null : Math.min(T.maxHeight, state.extendHeight ?? T.baseHeight);
  let next;
  try {
    next = T.extended(dir, amount, { flat });
  } catch (e) {
    console.warn('extendMap failed', e);
    toast(tr('Не хватило памяти браузера на карту {sx}×{sz} м. Карта не изменилась.', { sx: T.sizeX + (ns ? 0 : amount), sz: T.sizeZ + (ns ? amount : 0) }), true);
    return false;
  }
  history.record();
  swapTerrain(next);
  rebuildDraped();
  repaintOverlay();
  markDirty();
  const t = app.world.terrain;
  const msg = { n: amount, dir: tr(DIR_LABEL[dir]), sx: t.sizeX, sz: t.sizeZ, h: flat };
  toast(flat === null ? tr('Карта расширена на {n} м на {dir}: теперь {sx}×{sz} м', msg)
    : tr('Карта расширена на {n} м на {dir}: теперь {sx}×{sz} м. Новая полоса — ровная земля на {h} м', msg), false, true);
  return true;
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
export function nextId(prefix) {
  const re = new RegExp(`^${prefix}_(\\d+)$`);
  let max = 0;
  for (const id of allIds()) { const m = id.match(re); if (m) max = Math.max(max, +m[1]); }
  return `${prefix}_${String(max + 1).padStart(2, '0')}`;
}
export function idPrefix({ type, e }) {
  // префаб из каталога: "prefab:barn_a" → id "barn_a_01" (id — только латиница, цифры и _)
  const obj = String(e.preset).replace(/^prefab:/, '').toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'prefab';
  return { object: obj, wall: e.type, zone: `zone_${e.kind}`, path: e.kind, note: 'note', contour: 'contour' }[type];
}

export function noteAnchor(n) {
  const t = findEnt(n.attachedTo);
  if (t?.type === 'object') return new THREE.Vector3(t.e.pos[0], t.e.pos[1] + t.e.size[1], -t.e.pos[2]);
  return new THREE.Vector3(n.pos[0], n.pos[1], -n.pos[2]);
}

export function buildVis(type, e) {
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
    label.updateMatrix();
    label.matrixAutoUpdate = false;
    g.add(label);
    g.userData.label = label;
    objectsRoot.add(g);
  } else {
    if (type === 'wall') g = buildWall(e, T);
    else if (type === 'zone') g = buildZone(e, T);
    else if (type === 'path') g = buildPath(e, T);
    else if (type === 'contour') g = buildContour(e, T, CONTOUR_COLOR, app.world.contours.indexOf(e) * 2.4); // ≈137° — подписи вразброс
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
  g.visible = !groupOf(e)?.hidden && (type !== 'contour' || cview.on);
  vis.set(e.id, g);
  markLabels(g, app.selection.has(e.id));
  return g;
}

export function removeVis(id) {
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
    invalidateLabels();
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
  for (const [type, key] of [['wall', 'walls'], ['zone', 'zones'], ['path', 'paths'], ['contour', 'contours']]) {
    for (const e of app.world[key] ?? []) { removeVis(e.id); buildVis(type, e); }
  }
  scatterView.rebuild(app.world); // деревья заново встают на рельеф
  updateHandles();
  if (app.selection.size) updateSelBox();
}

export function repaintOverlay() { paintOverlay(app.world.terrain, app.world, app.selection, hiddenIds()); }

export function markLabels(g, on) {
  g.traverse((o) => { if (o.isCSS2DObject) o.element.classList.toggle('selected', on); });
  invalidateLabels();
}

export function entCenter3({ type, e }) {
  if (type === 'object') return new THREE.Vector3(e.pos[0], e.pos[1] + e.size[1] / 2, -e.pos[2]);
  if (type === 'note') return noteAnchor(e);
  const [x, z] = centroid(ptsOf(type, e));
  return new THREE.Vector3(x, app.world.terrain.heightAt(x, z), -z);
}
