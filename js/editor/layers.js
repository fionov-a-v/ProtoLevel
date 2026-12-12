// Слои окраски рельефа: палитра кисти «Окраска» и свои слои мира (добавить, переименовать, цвет, удалить).
// Встроенные слои (0…7) общие для всех миров; свои (8…) хранятся в мире: terrain.customLayers.

import { MAX_LAYERS, TERRAIN_LAYERS, hexColor } from '../catalog.js';
import { t as tr } from '../i18n.js';
import { app, state } from './state.js';
import { $, esc, toast } from './common.js';
import { history, markDirty } from './world.js';
import { setBrush } from './tools.js';

// цвета для новых слоёв по кругу — заметные и не похожие на встроенные
const NEW_COLORS = ['#c46bd1', '#e07a3a', '#3fb8a8', '#d6d04a', '#7f8ce0', '#b5525c', '#5fae5a', '#9a7a5a'];
let colorEditing = false; // цвет меняется ползунком: в историю — один раз за правку

export function renderLayerPalette() {
  const T = app.world?.terrain;
  if (!T) return;
  const layers = T.layers;
  if (state.layer >= layers.length) state.layer = 0;
  $('#layers').innerHTML = layers.map((l) =>
    `<button class="layer-btn${l.index === state.layer ? ' active' : ''}${l.index >= TERRAIN_LAYERS.length ? ' custom' : ''}" data-layer="${l.index}" ` +
    `title="${esc(l.id)}${l.index >= TERRAIN_LAYERS.length ? esc(tr(' · свой слой мира')) : ''}"><i style="background:${l.color}"></i>${esc(l.label)}</button>`).join('') +
    (layers.length < MAX_LAYERS
      ? `<button class="layer-btn layer-add" data-layer-add title="${esc(tr('Добавить свой слой окраски (хранится в мире, уходит в экспорт и импортёры)'))}"><i>＋</i>${tr('Свой слой')}</button>`
      : '');
  renderLayerEditor();
}

/** Поля своего слоя (имя, цвет, удалить) — под палитрой, если выбран свой слой. */
function renderLayerEditor() {
  const el = $('#layer-edit');
  const l = app.world?.terrain.layers[state.layer];
  if (!l || l.index < TERRAIN_LAYERS.length) { el.innerHTML = ''; el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = `
    <input id="layer-label" value="${esc(l.label)}" title="${esc(tr('Название слоя'))}">
    <input id="layer-color" type="color" value="${l.color}" title="${esc(tr('Цвет слоя'))}">
    <button id="layer-del" class="danger" title="${esc(tr('Удалить слой: его клетки станут травой'))}">×</button>
    <div class="hint">${esc(tr('id в экспорте: {id}', { id: l.id }))}</div>`;
}

export function setLayer(i) {
  state.layer = i;
  document.querySelectorAll('[data-layer]').forEach((b) => b.classList.toggle('active', +b.dataset.layer === i));
  renderLayerEditor();
  if (state.brush !== 'paint') setBrush('paint');
}

function updateCustom(index, patch) {
  const T = app.world.terrain;
  const list = structuredClone(T.customLayers);
  const k = index - TERRAIN_LAYERS.length;
  if (!list[k]) return;
  Object.assign(list[k], patch);
  // id следует за названием, пока его не задали явно: normalizeCustomLayers сделает из названия
  if (patch.label !== undefined) list[k].id = undefined;
  T.setCustomLayers(list);
  markDirty();
}

function addLayer() {
  const T = app.world.terrain;
  if (T.layers.length >= MAX_LAYERS) return;
  history.record();
  const n = T.customLayers.length;
  T.setCustomLayers([...T.customLayers, { label: tr('Свой слой {n}', { n: n + 1 }), color: NEW_COLORS[n % NEW_COLORS.length] }]);
  state.layer = T.layers.length - 1;
  renderLayerPalette();
  setLayer(state.layer);
  markDirty();
  setTimeout(() => { $('#layer-label')?.select(); }, 0);
}

function deleteLayer(index) {
  const T = app.world.terrain;
  const l = T.layers[index];
  if (!l || index < TERRAIN_LAYERS.length) return;
  let used = 0;
  for (const v of T.splat) if (v === index) used++;
  if (used && !confirm(tr('Слой «{name}» покрывает {n} точек рельефа — они станут травой. Удалить слой?', { name: l.label, n: used }))) return;
  history.record();
  // индексы после удалённого сдвигаются на один
  const remap = T.layers.map((x) => (x.index < index ? x.index : x.index === index ? 0 : x.index - 1));
  T.setCustomLayers(T.customLayers.filter((x) => x.index !== index), remap);
  state.layer = 0;
  renderLayerPalette();
  markDirty();
  toast(tr('Слой «{name}» удалён', { name: l.label }));
}

$('#layers').addEventListener('click', (e) => {
  if (e.target.closest('[data-layer-add]')) { addLayer(); return; }
  const b = e.target.closest('[data-layer]');
  if (b) setLayer(+b.dataset.layer);
});
$('#layer-edit').addEventListener('change', (e) => {
  if (e.target.id === 'layer-label') {
    const label = e.target.value.trim();
    if (!label) { renderLayerEditor(); return; }
    history.record();
    updateCustom(state.layer, { label });
    renderLayerPalette();
  } else if (e.target.id === 'layer-color') {
    colorEditing = false;
    renderLayerPalette();
  }
});
$('#layer-edit').addEventListener('input', (e) => {
  if (e.target.id !== 'layer-color') return;
  const color = hexColor(e.target.value);
  if (!color) return;
  if (!colorEditing) { history.record(); colorEditing = true; }
  updateCustom(state.layer, { color });
  const sw = document.querySelector(`[data-layer="${state.layer}"] i`);
  if (sw) sw.style.background = color;
});
$('#layer-edit').addEventListener('click', (e) => { if (e.target.id === 'layer-del') deleteLayer(state.layer); });
