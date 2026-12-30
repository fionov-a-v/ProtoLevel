// Правая панель: свойства выбранного элемента (инспектор).

import {
  KINDS, PATH_BY_ID, PATH_KINDS, PRESET_BY_ID, ROAD_SURFACES, SURFACE_BY_ID, WALL_BY_ID, WALL_TYPES,
  ZONE_BY_ID, ZONE_KINDS, pathColor,
} from '../catalog.js';
import { polygonArea, polylineLength, r1, r2 } from '../geom.js';
import { carvePath, gradeConflict, gradeLimit, maxGrade, previewHeights } from '../carve.js';
import { MIN_RIVER_WIDTH, canJoin, keepWidths, riverById, scaleWidths, setWidthAt, syncJoins, tributariesOf, widthsOf } from '../rivers.js';
import { tn, t as tr } from '../i18n.js';
import { app } from './state.js';
import { allIds, findEnt, history, markDirty, rebuildDraped, rebuildVis, repaintOverlay } from './world.js';
import { deleteSelected, dropToGround, duplicateSelected, focusSelected, renameEntity } from './operations.js';
import { isMulti, select, selectedEnts, updateGizmo, updateHandles } from './selection.js';
import { $, PTS_TYPES, esc, minPts, toast } from './common.js';
import { applyGroupVisibility, createGroup, groupFromSelection, isLocked, renderGroups } from './groups.js';
import { renderSceneList } from './scene-list.js';
import { ditchSettings } from '../io.js';
import { DITCH_EDGES, SIDES, TRANSITIONS, TRANSITION_BY_ID } from '../contours.js';
import { CONTOUR_COLOR, bindIntermediates, contourInfo, intermediatesHtml } from './contours-mode.js';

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
    { row: [['width', (e) => (e.widths ? 'Наибольшая ширина, м' : 'Ширина, м'), 0.5]] }, // i18n-key
    { row: [['depth', 'Глубина, м', 0.1], ['bottomWidth', 'Ширина дна, м', 0.1]], when: (e) => e.kind === 'ditch' }, // i18n-key
    { f: 'edge', t: 'select', l: 'Тип края', options: DITCH_EDGES, when: (e) => e.kind === 'ditch' }, // i18n-key
    { f: 'maxGradePermille', t: 'grade', when: (e) => e.kind === 'road' },
    { f: 'heights', t: 'vheight', when: (e) => e.kind === 'road' },
    { f: 'vwidth', t: 'vwidth', when: (e) => e.kind === 'river' }, // ширина в выбранной точке
    { f: 'joins', t: 'joins', l: 'Впадает в', when: (e) => e.kind === 'river' && !e.closed }, // i18n-key
    { f: 'closed', t: 'bool', l: 'Замкнутый (петля)' }, { t: 'info', get: lenInfo }, // i18n-key
    { f: 'points', t: 'points', l: 'Точки: x, z (по строке, по направлению)' }, F.refs, F.tags, F.note], // i18n-key
  contour: [F.id, F.name, F.group, { row: [['level', 'Уровень, м', 0.5], ['width', 'Ширина перехода, м', 0.5]] }, // i18n-key
    { f: 'transition', t: 'select', l: 'Переход', options: TRANSITIONS }, { f: 'side', t: 'select', l: 'Склон', options: SIDES }, // i18n-key
    { t: 'info', get: (e) => contourInfo(e) }, { f: 'points', t: 'points', l: 'Точки: x, z (по строке)' }, F.note], // i18n-key
  note: [F.id, { f: 'text', t: 'text', l: 'Текст заметки', rows: 6, ph: 'Что здесь должно быть / происходить' }, // i18n-key
    { f: 'attachedTo', t: 'attach', l: 'Относится к' }, F.group, // i18n-key
    { t: 'info', get: (e) => tr('Точка: {p}', { p: e.pos.join(', ') }) }],
};
// Свойства разбиты на разделы: основное видно всегда, остальные сворачиваются (состояние запоминается).
const SEC_KEY = 'protolevel.inspector-sections.v1';
const SEC_DEFAULT = { shape: true, points: false, ai: false };
let secOpen = { ...SEC_DEFAULT };
try { Object.assign(secOpen, JSON.parse(localStorage.getItem(SEC_KEY) ?? '{}')); } catch { /* по умолчанию */ }
function secOf(s) {
  if (s === F.tags || s === F.refs || s === F.note) return 'ai';
  if (s.t === 'points') return 'points';
  if (s.row) return /^(pos|size|rotY)/.test(s.row[0][0]) ? 'shape' : 'main';
  if (s.t === 'bool' || s.get === lenInfo) return 'shape';
  return 'main';
}
function secTitle(sec, type) {
  if (sec === 'shape') return type === 'object' ? tr('Положение и размер') : tr('Форма');
  if (sec === 'points') return tr('Точки текстом');
  return tr('Для ИИ: теги и заметка');
}
const TYPE_LABEL = { object: 'Объект', wall: 'Стена', zone: 'Зона', path: 'Путь', note: 'Заметка', contour: 'Горизонталь' }; // i18n-key

function headOf({ type, e }) {
  if (type === 'object') { const p = PRESET_BY_ID[e.preset]; return [p?.color, p?.label ?? e.preset, KINDS[e.kind]?.label ?? e.kind, p?.description]; }
  if (type === 'wall') { const t = WALL_BY_ID[e.type]; return [t.color, t.label, tr('стена'), t.description]; }
  if (type === 'zone') { const t = ZONE_BY_ID[e.kind]; return [t.color, t.label, tr('зона'), t.description]; }
  if (type === 'contour') {
    return [CONTOUR_COLOR, tr('Горизонталь {h} м', { h: e.level }), TRANSITION_BY_ID[e.transition].label.toLowerCase(),
      tr('Внутри контура рельеф на этом уровне, вокруг — переход. Тяни контур или точки — рельеф пересчитается. Две соседние горизонтали (Shift+клик) — промежуточные между ними.')];
  }
  if (type === 'path') {
    const t = PATH_BY_ID[e.kind], sf = e.kind === 'road' ? SURFACE_BY_ID[e.surface] : null;
    return [pathColor(e), sf ? `${t.label}: ${sf.label.toLowerCase()}` : t.label, tr('путь'), sf ? sf.description : t.description];
  }
  return ['#ffd84a', tr('Заметка'), '', tr('Свободный текст для ИИ и команды')];
}

function fieldHtml(s, i, e) {
  if (s.when && !s.when(e)) return '';
  if (s.row) return `<div class="row3">${s.row.map(([f, l, step]) =>
    `<label>${tr(typeof l === 'function' ? l(e) : l)}<input type="number" step="${step}" data-f="${f}" data-t="num"></label>`).join('')}</div>`;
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
    case 'grade': return `<label>${tr('Макс. уклон, ‰')}<input type="number" step="any" min="0" ${attrs}
      title="${tr('Перепад в метрах на 1000 м. Очистите поле для нормы покрытия.')}"></label>`;
    case 'vheight': return `<label>${tr('Точка дороги')}<select data-f="vertex" data-t="vertex"></select></label>
      <label><span data-height-label></span><input type="number" step="0.01" min="0" ${attrs}></label>
      <button data-act="follow-ground">${tr('По рельефу')}</button>`;
    case 'vwidth': return `<label><span data-vlabel></span><input type="number" step="0.5" min="${MIN_RIVER_WIDTH}" ${attrs}></label>`;
    case 'joins': {
      const opts = app.world.paths.filter((p) => p.id === e.joins || canJoin(app.world, e, p)).map((p) => p.id).sort();
      return `<label>${s.l}<select ${attrs}><option value="">${tr('— никуда —')}</option>${opts.map((id) => `<option value="${esc(id)}">${esc(id)}</option>`).join('')}</select></label>`;
    }
    case 'attach': {
      const opts = [...allIds()].filter((id) => id !== app.selectedId && findEnt(id).type !== 'note').sort();
      return `<label>${s.l}<select ${attrs}><option value="">${tr('— ни к чему —')}</option>${opts.map((id) => `<option value="${esc(id)}">${esc(id)}</option>`).join('')}</select></label>`;
    }
    default: return `<label>${s.l}<input ${attrs}${ph} spellcheck="false"></label>`;
  }
}

function groupOptions(withKeep = false) {
  return (withKeep ? `<option value="__keep">${tr('— не менять —')}</option>` : '') + `<option value="">${tr('— без группы —')}</option>` +
    app.world.groups.map((g) => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join('') +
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
    ${intermediatesHtml(ents)}
    <div class="multi-list">${ents.map((f) => `<span class="chip" data-id="${esc(f.e.id)}">${esc(f.e.id)}</span>`).join('')}</div>`;
  bindIntermediates(ents);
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

export function renderInspector() {
  const body = $('#inspector-body');
  if (isMulti()) { renderMultiInspector(body); return; }
  const f = findEnt(app.selectedId);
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
    <div class="btns insp-btns">${btns}</div>
    ${sectionsHtml(f)}
    ${PTS_TYPES.includes(f.type) ? `<div class="hint">${tr('Тяни линию/зону — двигается целиком; тяни белые точки — вершины; серая точка-середина добавляет вершину; Del удаляет выбранную вершину.')}</div>` : ''}
    ${f.type === 'path' && f.e.kind === 'river' ? `<div class="hint">${tr('Голубые точки на берегах — ширина реки у вершины: тяни их, чтобы река разлилась или сузилась. Конец реки, доведённый до другой реки, прилипает к ней — река становится притоком.')}</div>` : ''}`;
  refreshInspectorValues();
}

const HALF = new Set(['id', 'str', 'group', 'select', 'attach', 'vwidth', 'joins']);
function sectionsHtml({ type, e }) {
  const by = { main: [], shape: [], points: [], ai: [] };
  SPECS[type].forEach((s, i) => {
    const h = fieldHtml(s, i, e);
    if (!h) return;
    const sec = secOf(s);
    // короткие поля основного раздела (ID, название, группа, тип) — по два в ряд
    by[sec].push(sec === 'main' ? `<div class="${HALF.has(s.t) ? 'half' : 'full'}">${h}</div>` : h);
  });
  const filled = !!(e.note || e.tags?.length || e.refs?.length);
  return `<div class="insp-grid">${by.main.join('')}</div>` + ['shape', 'points', 'ai'].filter((k) => by[k].length).map((k) =>
    `<details class="insp-sec" data-sec="${k}"${secOpen[k] ? ' open' : ''}>` +
    `<summary${k === 'ai' && filled ? ' class="filled"' : ''}>${secTitle(k, type)}</summary>${by[k].join('')}</details>`).join('');
}

// открытый/свёрнутый раздел запоминается для всех элементов
$('#inspector-body').addEventListener('toggle', (ev) => {
  const d = ev.target.closest?.('details[data-sec]');
  if (!d) return;
  secOpen[d.dataset.sec] = d.open;
  try { localStorage.setItem(SEC_KEY, JSON.stringify(secOpen)); } catch { /* только на сессию */ }
}, true);

function getVal(e, f) {
  if (f.includes('.')) { const [a, i] = f.split('.'); return e[a][+i]; }
  return e[f];
}

export function refreshInspectorValues() {
  const f = findEnt(app.selectedId);
  if (!f) return;
  const body = $('#inspector-body');
  if (body.dataset.id !== f.e.id) return; // в панели ещё поля другого объекта
  for (const el of body.querySelectorAll('[data-f]')) {
    if (el.dataset.t === 'vertex') {
      const road = f.e;
      if (el.options.length !== road.points.length + 1) {
        el.replaceChildren(new Option(tr('выберите точку'), ''), ...road.points.map((_, i) => new Option(String(i + 1), i)));
      }
      el.value = app.activeVertex?.id === road.id ? app.activeVertex.index : '';
      continue;
    }
    if (el.dataset.t === 'grade') el.placeholder = String(1000 * gradeLimit({ kind: 'road', surface: f.e.surface }));
    if (el.dataset.t === 'vheight') {
      const i = app.activeVertex?.id === f.e.id ? app.activeVertex.index : -1;
      const h = f.e.heights?.[i];
      el.parentElement.querySelector('[data-height-label]').textContent = i < 0 ? tr('Высота дороги, м') : tr('Высота точки {n}, м', { n: i + 1 });
      el.disabled = i < 0;
      el.max = app.world.terrain.maxHeight;
      el.placeholder = i < 0 ? tr('выберите точку') : tr('По рельефу');
      if (document.activeElement !== el) el.value = i < 0 ? '' : h ?? r2(app.world.terrain.heightAt(...f.e.points[i]));
      body.querySelector('[data-act="follow-ground"]').disabled = h == null;
      continue;
    }
    if (el.dataset.t === 'vwidth') { refreshVertexWidth(f.e, el); continue; }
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

/** Поле «ширина в точке»: ширина реки в выбранной вершине; без выбранной вершины — подсказка. */
function refreshVertexWidth(e, el) {
  const i = app.activeVertex?.id === e.id ? app.activeVertex.index : -1;
  const lab = el.parentElement.querySelector('[data-vlabel]');
  lab.textContent = i >= 0 ? tr('Ширина в точке {n}, м', { n: i + 1 }) : tr('Ширина в точке, м');
  el.disabled = i < 0;
  el.placeholder = i < 0 ? tr('выберите точку') : '';
  el.title = tr('Тяни голубые точки на берегах или выбери белую точку и введи ширину');
  if (document.activeElement !== el) el.value = i >= 0 ? widthsOf(e)[i] : '';
}

$('#inspector-body').addEventListener('change', (ev) => {
  const el = ev.target.closest('[data-f]');
  const fe = findEnt(app.selectedId);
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

  if (t === 'vertex') {
    app.activeVertex = el.value === '' ? null : { id: e.id, index: Number(el.value) };
    updateHandles();
    refreshInspectorValues();
    return;
  }
  if (t === 'grade') {
    if (el.validity.badInput || el.valueAsNumber < 0) { el.value = e.maxGradePermille ?? ''; return; }
    history.record();
    const previous = gradeLimit(e);
    if (el.value === '') delete e.maxGradePermille;
    else e.maxGradePermille = el.valueAsNumber;
    if (!e.followTerrain && gradeLimit(e) !== previous) updateRoadGround(e);
    markDirty();
    renderInspector();
    return;
  }
  if (t === 'vheight') {
    const i = app.activeVertex?.id === e.id ? app.activeVertex.index : -1;
    if (i < 0 || el.validity.badInput) return;
    const h = el.value === '' ? null : r2(Math.min(app.world.terrain.maxHeight, Math.max(0, el.valueAsNumber)));
    if ((e.heights?.[i] ?? null) === h) return;
    history.record();
    e.heights ??= e.points.map(() => null);
    e.heights[i] = h;
    if (!e.heights.some(Number.isFinite)) { delete e.heights; delete e.followTerrain; }
    updateRoadGround(e);
    markDirty();
    renderInspector();
    return;
  }
  if (t === 'vwidth') {
    const i = app.activeVertex?.id === e.id ? app.activeVertex.index : -1;
    const w = parseFloat(el.value);
    if (i < 0 || !Number.isFinite(w)) { refreshInspectorValues(); return; }
    history.record();
    setWidthAt(e, i, Math.max(MIN_RIVER_WIDTH, r2(w)));
    delete e.carved; // русло было под прежней шириной (markDirty перекопает его под новую)
    rebuildVis(e.id);
    updateHandles();
    renderInspector();
    markDirty();
    return;
  }
  if (t === 'joins') {
    history.record();
    if (el.value) e.joins = el.value; else delete e.joins;
    syncJoins(app.world); // конец реки — на ось той реки
    rebuildVis(e.id);
    updateHandles();
    renderInspector();
    markDirty();
    toast(e.joins ? tr('{id} впадает в {main}: конец реки перенесён на её ось', { id: e.id, main: e.joins }) : tr('{id} ни во что не впадает', { id: e.id }));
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
      if (f === 'level') num = Math.min(app.world.terrain.maxHeight, Math.max(0, num));
      if (f === 'rotY') num = ((num % 360) + 360) % 360;
      if (type === 'path' && e.kind === 'ditch' && ['depth', 'width', 'bottomWidth'].includes(f)) {
        Object.assign(e, ditchSettings({ ...e, [f]: r2(num) }));
        el.value = e[f];
        break;
      }
      if (f === 'width' && type === 'path') {
        // у реки с разной шириной — вся река в той же пропорции; русло или полотно под прежней шириной
        if (e.kind === 'river') scaleWidths(e, Math.max(MIN_RIVER_WIDTH, r2(num))); else e.width = r2(num);
        delete e.carved;
        break;
      }
      if (f.includes('.')) { const [a, i] = f.split('.'); e[a][+i] = r2(num); } else e[f] = r2(num);
      break;
    }
    case 'bool': e[f] = el.checked; if (f === 'closed' && e.closed) delete e.joins; break;
    case 'list': e[f] = el.value.split(',').map((s) => s.trim()).filter(Boolean); break;
    case 'points': {
      const old = e[f];
      e[f] = pts;
      if (type === 'path') keepWidths(e, old);
      app.activeVertex = null; delete e.carved; break;
    }
    case 'attach': e[f] = el.value || null; break;
    case 'select':
      e[f] = el.value;
      if (type === 'wall') { const d = WALL_BY_ID[el.value]; e.height = d.height; e.thickness = d.thickness; }
      if (type === 'path' && f === 'kind') {
        if (el.value === 'road') { e.surface = SURFACE_BY_ID[e.surface] ? e.surface : 'dirt'; e.width = SURFACE_BY_ID[e.surface].width; }
        else { delete e.maxGradePermille; delete e.heights; delete e.followTerrain; delete e.surface; e.width = PATH_BY_ID[el.value].width; }
        if (el.value === 'ditch') Object.assign(e, ditchSettings(e));
        else { delete e.depth; delete e.bottomWidth; delete e.edge; delete e.clipped; }
        delete e.carved;
        if (el.value !== 'river') { delete e.widths; delete e.joins; }
      }
      if (type === 'path' && f === 'surface') { e.width = SURFACE_BY_ID[el.value].width; delete e.carved; }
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
  ({
    'follow-ground': () => {
      const el = $('#inspector-body [data-t="vheight"]');
      el.value = '';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    },
    ground: dropToGround, focus: focusSelected, dup: duplicateSelected, carve: carveSelected, 'group-new': groupFromSelection,
    del: () => { app.activeVertex = null; deleteSelected(); },
  })[b.dataset.act]?.();
});

// Для уже врезанной дороги markDirty восстановит прежнюю выемку и пересчитает профиль.
function updateRoadGround(e) {
  if (e.carved) delete e.carved;
  else if (e.heights && !gradeConflict(e)) {
    carvePath(app.world.terrain, e, app.world);
    e.carved = true;
    delete e.followTerrain;
    rebuildDraped();
    repaintOverlay();
  }
  if (gradeConflict(e) || !e.carved) { rebuildVis(e.id); updateHandles(); }
}

/** Врезать выбранную дорогу/реку в рельеф. */
function carveSelected() {
  const f = findEnt(app.selectedId);
  if (f?.type !== 'path' || !['road', 'river'].includes(f.e.kind) || f.e.points.length < 2) return;
  if (gradeConflict(f.e)) { toast(gradeInfo(f.e), true); return; }
  history.record();
  const r = carvePath(app.world.terrain, f.e, app.world); // у реки — и её врезанные притоки
  if (!r.changed) { history.discard(); toast(tr('Рельеф под путём уже ровный — менять нечего')); return; }
  rebuildDraped();
  renderInspector();
  markDirty();
  toast(f.e.kind === 'river'
    ? tr('Русло реки врезано ({n} точек рельефа). Ctrl+Z — отменить.', { n: r.changed })
    : tr('Дорога врезана в рельеф ({n} точек), макс. уклон теперь {g}‰. Ctrl+Z — отменить.', { n: r.changed, g: Math.round(r.grade * 1000) }), false, true);
}

/** Уклон дороги по текущему рельефу — для инспектора. */
function gradeInfo(e) {
  if (e.points.length < 2) return '';
  if (e.kind === 'river') {
    const ws = widthsOf(e), trib = tributariesOf(app.world, e.id).map((p) => p.id);
    return [
      e.carved ? tr('Русло врезано в рельеф') : tr('Русло не врезано — кнопка «Врезать в рельеф» ниже'),
      e.widths ? tr('ширина от {min} до {max} м', { min: Math.min(...ws), max: Math.max(...ws) }) : '',
      e.joins && riverById(app.world, e.joins) ? tr('впадает в {main}', { main: e.joins }) : '',
      trib.length ? tr('притоки: {ids}', { ids: trib.join(', ') }) : '',
    ].filter(Boolean).join(' · ');
  }
  const lim = r2(gradeLimit(e) * 1000), conflict = gradeConflict(e);
  if (conflict) return tr('Точки {a}–{b} требуют не менее {need}‰ при лимите {lim}‰. Измените высоты или лимит.', { ...conflict, lim });
  const g = Math.round(maxGrade(app.world.terrain, e.points, e.closed, previewHeights(e)) * 1000);
  return tr('Уклон до {g}‰ · лимит {lim}‰', { g, lim }) + (g > lim ? tr(' · превышен') : '') +
    (e.carved ? tr(' · врезана') : '') +
    (e.followTerrain ? tr(' · По рельефу. Сохранённые высоты применятся при изменении высоты точки или врезке.') : '');
}
