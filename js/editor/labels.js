// Подписи сущностей в сцене: режимы «Авто», «Все», «Только выбранное», «Нет».
// В «Авто» и «Только выбранное» место каждой подписи считает js/labels.js, здесь — точки на экране и показ.

import * as THREE from 'three';
import { LABEL_H, labelInfo, layoutLabels, remember, settle } from '../labels.js';
import { app, state } from './state.js';
import { $, DEG, LAYERS } from './common.js';
import { canvas, labelRenderer, persp, scene, tc, top, viewport, vis } from './scene.js';
import { pickAny } from './selection.js';

const KEY = 'protolevel.labels.v1';
const MODES = ['auto', 'all', 'selected', 'none'];
const MOVE_MS = 80;     // при движении камеры раскладка пересчитывается не чаще
const REFRESH_MS = 500; // и время от времени сама — на случай правок, о которых не сообщили
const FADE_MS = 200;     // за это время скрытая подпись гаснет (transition в app.css)
const HOVER_MS = 110;   // курсор задержался на объекте — показываем полную подпись

let mode = 'auto';
let dirty = true;
let lastAt = 0;       // когда раскладывали в последний раз
let lastView = '';    // и при какой камере ('' — ещё ни разу)
let prev = new Map(); // прошлая раскладка: id → { slot, rep }
const memo = { since: new Map(), gone: new Map() }; // кто давно держит место и кто недавно пропал (settle)
let waiting = false;  // кто-то ждёт появления — пересчитать, даже если камера стоит
let hoverId = null;   // чья полная подпись показана из-за курсора

/** Мир, выбор или видимость изменились — разложить подписи заново в ближайшем кадре. */
export function invalidateLabels() { dirty = true; }

const smart = () => mode === 'auto' || mode === 'selected';

function setMode(m) {
  mode = MODES.includes(m) ? m : 'auto';
  const cl = labelRenderer.domElement.classList;
  cl.toggle('smart', smart());
  cl.toggle('only-selected', mode === 'selected');
  cl.toggle('hide-labels', mode === 'none');
  prev = new Map();
  memo.since.clear();
  memo.gone.clear();
  hoverId = null;
  lastView = '';
  if (!smart()) for (const { type, e, label } of entLabels()) resetLabel(label, labelInfo(type, e));
  dirty = true;
}

export function initLabelsUi() {
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch { /* по умолчанию */ }
  setMode(saved);
  const sel = $('#opt-labels');
  sel.value = mode;
  sel.addEventListener('change', () => {
    setMode(sel.value);
    try { localStorage.setItem(KEY, mode); } catch { /* только на сессию */ }
  });
}

// ======================= Наведение =======================
let over = { id: null, at: 0 }; // что под курсором и с какого времени
let probe = false;              // курсор сдвинулся — проверить, что под ним
canvas.addEventListener('pointermove', (e) => { if (e.buttons) over.id = null; probe = !e.buttons; });
canvas.addEventListener('pointerleave', () => { over.id = null; probe = false; });
tc.addEventListener('objectChange', invalidateLabels);

function updateHoverLabel(now) {
  if (app.playtest || state.tool !== 'select' || tc.dragging) { over.id = null; probe = false; }
  if (probe) {
    probe = false;
    const id = pickAny();
    if (id !== over.id) over = { id, at: now };
  }
  const id = over.id && now - over.at >= HOVER_MS ? over.id : null;
  // с объекта на объект — без промежуточного «ничего»: старая подпись держится, пока не подтвердится новая
  if (id === hoverId || (over.id && !id)) return;
  hoverId = id;
  dirty = true;
}

// ======================= Раскладка =======================
const measureCtx = document.createElement('canvas').getContext('2d');
const widths = new Map();
/** Ширина подписи, px: шрифт и поля — как у .label-layer.smart .obj-label. */
function measure(text, type) {
  const bold = type === 'zone', key = (bold ? 'b' : 'n') + text;
  let w = widths.get(key);
  if (w === undefined) {
    if (widths.size > 4000) widths.clear();
    measureCtx.font = `${bold ? '600 ' : ''}12px system-ui, sans-serif`;
    widths.set(key, w = Math.ceil(measureCtx.measureText(text).width) + 10);
  }
  return w;
}

const isLabel = (o) => o.isCSS2DObject && o.element.classList.contains('obj-label');
/** Все сущности с подписью: { type, e, g — её 3D-вид, label — CSS2DObject }. */
function* entLabels() {
  if (!app.world) return;
  for (const [type, key] of Object.entries(LAYERS)) {
    if (type === 'note') continue; // у заметки — карточка, она видна всегда
    for (const e of app.world[key] ?? []) {
      const g = vis.get(e.id);
      const label = g && (g.userData.label ??= g.children.find(isLabel));
      if (label) yield { type, e, g, label };
    }
  }
}

function setText(el, text) { if (el.textContent !== text) el.textContent = text; }

/** Скрыть подпись: погаснув, она выключается совсем, и CSS2DRenderer не тратит на неё время в каждом кадре. */
function hideLabel(label, now) {
  const el = label.element, d = label.userData;
  if (!label.visible) return;
  if (!el.classList.contains('off')) {
    el.classList.add('off');
    el.classList.remove('hover');
    d.offAt = now;
  }
  if (!el.parentNode || !(now - d.offAt < FADE_MS)) label.visible = false; // ещё ни разу не показанной гаснуть незачем
}

function resetLabel(label, info) {
  label.visible = true;
  setText(label.element, info.type === 'contour' ? info.short : info.full);
  label.element.classList.remove('off', 'hover');
  label.center.set(0.5, 1);
}

const v = new THREE.Vector3();
/** Мировая точка (координаты Three) → [x, y, расстояние] на экране или null, если она вне глубины вида. */
function project(p, w, h) {
  const dist = app.topView ? 0 : persp.position.distanceTo(p);
  v.copy(p).project(app.camera);
  return v.z < -1 || v.z > 1 ? null : [(v.x + 1) / 2 * w, (1 - v.y) / 2 * h, dist];
}

/** Что лежит поверх карты: карточки заметок, плашки у краёв, подсказка, компас, миникарта — подписи их обходят. */
function obstacles() {
  const b = labelRenderer.domElement.getBoundingClientRect();
  return [...viewport.querySelectorAll('.note-card, .edge-ext, .ext-btn, #mode-hint, #compass, #minimap')]
    .map((el) => el.getBoundingClientRect()).filter((r) => r.width)
    .map((r) => [r.left - b.left, r.top - b.top, r.width, r.height]);
}

function layout(w, h, now, still) {
  const items = [], byId = new Map();
  const pxPerM = app.topView ? h / (2 * top.scale) : h / (2 * Math.tan(persp.fov * DEG / 2)); // в 3D — ещё делить на расстояние
  const p = new THREE.Vector3();
  for (const it of entLabels()) {
    byId.set(it.e.id, it);
    if (!it.g.visible) continue;
    const { type, e, g, label } = it;
    const selected = app.selection.has(e.id);
    if (mode === 'selected' && !selected) continue;
    const a = project(p.setFromMatrixPosition(label.matrixWorld), w, h);
    if (!a) continue;
    it.ax = a[0]; it.ay = a[1];
    const info = labelInfo(type, e);
    // полная подпись — у «главного» выбранного и у того, что под курсором; остальное выбранное — просто раньше других
    const pinned = e.id === app.selectedId || (e.id === hoverId && mode === 'auto');
    const at = { x: a[0], y: a[1], yb: a[1], r: 0 };
    if (type === 'object') {
      const px = app.topView ? pxPerM : pxPerM / Math.max(1, a[2]);
      at.r = Math.min(40, Math.max(e.size[0], e.size[2]) / 2 * px);
      if (app.topView) { const d = Math.min(14, at.r); at.y -= d; at.yb += d; } // подпись не закрывает сам объект
      else at.yb = Math.max(a[1], project(p.setFromMatrixPosition(g.matrixWorld), w, h)?.[1] ?? a[1]);
    }
    items.push({
      id: e.id, type, ...at, dist: a[2], pinned, text: pinned ? info.full : info.short, name: info.key,
      key: info.key && selected ? `selected:${info.key}` : info.key, prio: info.prio + (selected ? 1000 : 0),
    });
  }
  const placed = layoutLabels(items, { width: w, height: h, measure, obstacles: obstacles(), prev });
  const settled = settle(placed, prev, memo, now, still);
  waiting = settled.waiting;
  prev = remember(settled.shown);
  const shown = new Set();
  for (const s of settled.shown) {
    shown.add(s.id);
    const { label, ax, ay } = byId.get(s.id);
    // CSS2DRenderer ставит элемент в точку сущности минус center·размер — сдвигаем через center:
    // между пересчётами подпись едет вместе с сущностью
    label.center.set((ax - s.left) / s.w, (ay - s.top) / LABEL_H);
    setText(label.element, s.text);
    label.visible = true;
    label.element.classList.remove('off');
    label.element.classList.toggle('hover', s.id === hoverId);
  }
  for (const [id, it] of byId) if (!shown.has(id)) hideLabel(it.label, now);
}

/** Каждый кадр, перед labelRenderer.render: пересчитать раскладку, если что-то изменилось. */
export function updateLabels() {
  if (!smart() || !app.world) return;
  const { width, height } = labelRenderer.getSize();
  if (!width || !height) return;
  const now = performance.now();
  if (mode === 'auto') updateHoverLabel(now);
  const cam = app.camera;
  cam.updateMatrixWorld();
  const view = [width, height, ...cam.matrixWorld.elements, ...cam.projectionMatrix.elements].join();
  const since = now - lastAt;
  const still = view === lastView || !lastView;
  if (!dirty && (since < MOVE_MS || (still && !waiting && since < REFRESH_MS))) return;
  dirty = false;
  lastAt = now;
  lastView = view;
  scene.updateMatrixWorld();
  layout(width, height, now, still);
}
