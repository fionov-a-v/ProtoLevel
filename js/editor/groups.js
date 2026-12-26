// Группы элементов: создание, выделение, скрытие и блокировка.

import { t as tr } from '../i18n.js';
import { app, state } from './state.js';
import { boundsOf, duplicateEntities } from './operations.js';
import { findEnt, history, markDirty, repaintOverlay } from './world.js';
import { invalidateLabels } from './labels.js';
import { minimap } from './view2d-mode.js';
import { selectMany, selectedEnts, updateGizmo, updateHandles } from './selection.js';
import { setTool } from './tools.js';
import { vis } from './scene.js';
import { $, LAYERS, esc, toast } from './common.js';
import { renderSceneList } from './scene-list.js';
import { renderInspector } from './inspector.js';
import { cview } from './contours-mode.js';

// ======================= Группы =======================
// world.groups = [{ id, name, hidden, locked }], у сущности — поле group (id группы).
const groupById = (gid) => (gid ? app.world.groups.find((g) => g.id === gid) ?? null : null);
export function groupOf(e) { return e?.group ? groupById(e.group) : null; }
/** Скрыт ли элемент: его группа скрыта или это горизонталь при выключенном показе горизонталей. */
export function isHidden(id) { const f = findEnt(id); return !!groupOf(f?.e)?.hidden || (f?.type === 'contour' && !cview.on); }
export function isLocked(id) { return !!groupOf(findEnt(id)?.e)?.locked; }
/** Set id скрытых сущностей (или null, если скрытых групп нет). */
export function hiddenIds() {
  return idsInGroups((g) => g.hidden, !cview.on && !!app.world?.contours?.length);
}
/** Set id заблокированных сущностей (или null, если таких групп нет). Для перебора всех: isLocked ищет каждый id заново. */
export function lockedIds() { return idsInGroups((g) => g.locked); }
function idsInGroups(test, allContours = false) {
  const groups = new Set((app.world?.groups ?? []).filter(test).map((g) => g.id));
  if (!groups.size && !allContours) return null;
  const out = new Set();
  for (const key of Object.values(LAYERS)) for (const e of app.world[key]) if (groups.has(e.group) || (allContours && key === 'contours')) out.add(e.id);
  return out;
}
function membersOf(gid) {
  const out = [];
  for (const [type, key] of Object.entries(LAYERS)) for (const e of app.world[key]) if (e.group === gid) out.push({ type, e });
  return out;
}
function nextGroupId() {
  let n = 0;
  for (const g of app.world.groups) { const m = g.id.match(/^group_(\d+)$/); if (m) n = Math.max(n, +m[1]); }
  return `group_${String(n + 1).padStart(2, '0')}`;
}
export function createGroup(name, ids = []) {
  const g = { id: nextGroupId(), name: name.trim() || tr('Группа'), hidden: false, locked: false };
  app.world.groups.push(g);
  for (const id of ids) { const f = findEnt(id); if (f) f.e.group = g.id; }
  return g;
}

/** Применить видимость групп к 3D-сцене, подложке и выбору. */
export function applyGroupVisibility() {
  const hidden = hiddenIds();
  for (const [id, g] of vis) g.visible = !hidden?.has(id);
  invalidateLabels();
  repaintOverlay();
  const keep = [...app.selection].filter((id) => !isHidden(id));
  if (keep.length !== app.selection.size) selectMany(keep);
  minimap.invalidate();
}

export function groupFromSelection() {
  if (!app.selection.size) { toast(tr('Сначала выберите объекты (Shift+рамка или Shift+клик)'), true); return; }
  const name = prompt(tr('Название группы для {n} элементов:', { n: app.selection.size }), tr('Новая группа'));
  if (name == null) return;
  history.record();
  const g = createGroup(name, [...app.selection]);
  renderGroups();
  renderSceneList();
  renderInspector();
  markDirty();
  toast(tr('Группа «{name}»: {n} элементов', { name: g.name, n: app.selection.size }), false, true);
}

export function groupAction(act, gid) {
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
      if (g.locked) selectMany([...app.selection].filter((id) => findEnt(id)?.e.group !== gid));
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
      app.world.groups = app.world.groups.filter((x) => x !== g);
      applyGroupVisibility();
      updateGizmo(); updateHandles();
      break;
    case 'add':
      if (!app.selection.size) { toast(tr('Сначала выберите, что добавить в группу'), true); return; }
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

export function renderGroups() {
  const el = $('#group-list');
  if (!el || !app.world) return;
  const rows = app.world.groups.map((g) => {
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
  const cnt = $('#group-count');
  if (cnt) cnt.textContent = rows.length ? `· ${rows.length}` : '';
}
