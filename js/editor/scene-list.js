// Правая панель: список элементов сцены с фильтром.

import { KINDS, PRESET_BY_ID, WALL_BY_ID, ZONE_BY_ID, pathColor } from '../catalog.js';
import * as io from '../io.js';
import { t as tr } from '../i18n.js';
import { app } from './state.js';
import { $, LAYERS, esc } from './common.js';
import { groupOf } from './groups.js';
import { CONTOUR_COLOR, cview } from './contours-mode.js';

// ======================= Список сцены =======================
function entColor(type, e) {
  if (type === 'object') return PRESET_BY_ID[e.preset]?.color;
  if (type === 'wall') return WALL_BY_ID[e.type]?.color;
  if (type === 'zone') return ZONE_BY_ID[e.kind]?.color;
  if (type === 'path') return pathColor(e);
  if (type === 'contour') return CONTOUR_COLOR;
  return '#ffd84a';
}

export function renderSceneList() {
  if (!app.world) return;
  const q = $('#scene-filter').value.trim().toLowerCase();
  const match = (e) => !q || [e.id, e.name, e.note, e.text, groupOf(e)?.name, ...(e.tags ?? []), ...(e.refs ?? [])].join(' ').toLowerCase().includes(q);
  const groups = [];
  const byKind = {};
  for (const o of app.world.objects) if (match(o)) (byKind[o.kind] ??= []).push(o);
  for (const k of Object.keys(KINDS).concat(Object.keys(byKind).filter((k) => !KINDS[k]))) {
    if (byKind[k]?.length) groups.push([KINDS[k]?.label ?? k, 'object', byKind[k]]);
  }
  for (const [title, type] of [[tr('Стены'), 'wall'], [tr('Зоны'), 'zone'], [tr('Пути'), 'path'], [tr('Заметки'), 'note'], [tr('Горизонтали'), 'contour']]) {
    const list = (app.world[LAYERS[type]] ?? []).filter((e) => match(e) && (type !== 'contour' || cview.on));
    if (list.length) groups.push([title, type, list]);
  }
  let html = '';
  for (const [title, type, list] of groups) {
    html += `<div class="list-kind">${title} (${list.length})</div>`;
    for (const e of list) {
      const desc = e.name || e.note || e.text || (type === 'contour' ? `${e.level} ${tr('м')}` : '');
      const g = groupOf(e);
      html += `<div class="list-item${app.selection.has(e.id) ? ' selected' : ''}${g?.hidden ? ' is-hidden' : ''}" data-id="${esc(e.id)}">` +
        `<span class="swatch" style="background:${entColor(type, e) ?? '#f0f'}"></span>` +
        `<span class="id">${esc(e.id)}</span>${g ? `<span class="gtag">${esc(g.name)}${g.locked ? ' 🔒' : ''}</span>` : ''}<span class="desc">${esc(desc)}</span></div>`;
    }
  }
  $('#scene-list').innerHTML = html || `<div class="hint">${tr('Пусто. Выберите предмет или инструмент слева и кликните по земле.')}</div>`;
  const total = io.LAYER_KEYS.reduce((s, k) => s + app.world[k].length, 0);
  $('#obj-count').textContent = total ? `· ${total}` : '';
  $('#scene-list .selected')?.scrollIntoView({ block: 'nearest' });
}
