// Настройки мира: высоты рельефа (потолок высоты, сдвиг всего рельефа, масштаб перепадов), шаг карты высот в экспорте,
// рельеф новой полосы при расширении карты.

import { r2 } from '../geom.js';
import { getLang, t as tr } from '../i18n.js';
import { exportResolution, exportStep, exportSteps } from '../io.js';
import { app, state } from './state.js';
import { $, toast } from './common.js';
import { history, markDirty, rebuildAll } from './world.js';
import { resetContourCache } from './contours-mode.js';

const dlg = $('#dlg-heights');
const form = dlg.querySelector('form');
const r1 = (v) => Math.round(v * 10) / 10;

/** Строка о высотах под размером карты. */
export function updateHeightInfo() {
  const t = app.world?.terrain;
  if (!t) return;
  const st = t.stats();
  $('#map-height-info').textContent = tr('Высоты {min}…{max} м из {top} м', { min: r1(st.min), max: r1(st.max), top: t.maxHeight });
  syncExtensionFields();
  updateExportStep();
}

// Высота полосы — настройка инструмента, не меняет базовую высоту проекта.
export function syncFlatInput(input) {
  const t = app.world.terrain;
  if (+input.max !== t.maxHeight) input.max = t.maxHeight;
  const value = Math.min(t.maxHeight, state.extendHeight ?? t.baseHeight);
  if (input !== document.activeElement && input.valueAsNumber !== value) input.value = value;
}

function syncExtensionFields() {
  for (const input of document.querySelectorAll('#extend-flat, .edge-flat input')) syncFlatInput(input);
}

export function setExtendKeep(on) {
  state.extendKeep = on;
  for (const el of document.querySelectorAll('.extend-keep input')) el.checked = on;
  for (const el of document.querySelectorAll('#extend-flat-opts, .edge-flat')) el.hidden = on;
  syncExtensionFields();
}

export function bindFlatInput(input) {
  input.addEventListener('change', () => {
    const v = input.valueAsNumber;
    state.extendHeight = Number.isFinite(v) ? Math.min(app.world.terrain.maxHeight, Math.max(0, r2(v))) : null;
    input.value = state.extendHeight ?? app.world.terrain.baseHeight;
    syncExtensionFields();
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
}

$('#world-panel .extend-keep input').addEventListener('change', (e) => setExtendKeep(e.target.checked));
bindFlatInput($('#extend-flat'));

const fmt = (v) => (getLang() === 'ru' ? String(v).replace('.', ',') : String(v));

/** Кнопки шага карты высот (неподходящие карте — недоступны) и строка о размере экспорта. */
function updateExportStep() {
  const w = app.world, t = w.terrain, ok = exportSteps(t), step = exportStep(w), fine = t.finestStep();
  for (const b of document.querySelectorAll('#export-step [data-export-step]')) {
    const v = b.dataset.exportStep;
    b.classList.toggle('active', v === 'auto' ? !w.exportStep : +v === w.exportStep);
    b.disabled = v !== 'auto' && !ok.includes(+v);
    if (b.disabled) b.title = tr('Край карты не на сетке {step} м', { step: fmt(v) }); else if (v !== 'auto') b.removeAttribute('title');
  }
  const [rx, rz] = exportResolution(t, step);
  let s = tr('Шаг {step} м: {rx} × {rz} точек, {mb} МБ', { step: fmt(step), rx, rz, mb: fmt(Math.max(0.1, r1((rx * rz * 3) / 1048576))) });
  if (fine < step) s += tr(' · участки с шагом {fine} м сгладятся', { fine: fmt(fine) });
  $('#export-step-info').textContent = s;
}

$('#export-step').addEventListener('click', (e) => {
  const b = e.target.closest('[data-export-step]');
  if (!b || b.disabled) return;
  const v = b.dataset.exportStep;
  if (v === 'auto') delete app.world.exportStep; else app.world.exportStep = +v;
  updateExportStep();
  markDirty();
});

function readForm() {
  const fd = new FormData(form);
  const num = (k, d) => (Number.isFinite(+fd.get(k)) && String(fd.get(k)).trim() !== '' ? +fd.get(k) : d);
  return {
    maxHeight: Math.min(2000, Math.max(5, num('max', app.world.terrain.maxHeight))),
    offset: num('offset', 0),
    scale: Math.min(10, Math.max(0, num('scale', 1))),
    follow: fd.get('follow') === 'on',
  };
}

/** Новая высота точки: перепады от минимума × scale, затем сдвиг, в пределах [0, maxHeight]. */
const mapHeight = (h, base, o) => Math.min(o.maxHeight, Math.max(0, base + (h - base) * o.scale + o.offset));

function preview() {
  const t = app.world.terrain;
  const o = readForm();
  const st = t.stats();
  let lo = Infinity, hi = -Infinity, cut = 0, floor = 0, all = 0;
  t.forEachHeight((h) => {
    const raw = st.min + (h - st.min) * o.scale + o.offset;
    if (raw > o.maxHeight) cut++;
    if (raw < 0) floor++;
    const v = mapHeight(h, st.min, o);
    lo = Math.min(lo, v); hi = Math.max(hi, v);
    all++;
  });
  const pct = (n) => Math.max(1, Math.round((n / all) * 100));
  let s = tr('Станет: {min}…{max} м', { min: r1(lo), max: r1(hi) });
  if (cut) s += tr(' · {p}% точек упрутся в потолок {top} м', { p: pct(cut), top: o.maxHeight });
  if (floor) s += tr(' · {p}% точек упрутся в 0 м', { p: pct(floor) });
  $('#heights-preview').textContent = s;
}

export function openHeights() {
  const t = app.world.terrain;
  const st = t.stats();
  form.max.value = t.maxHeight;
  form.offset.value = 0;
  form.scale.value = 1;
  $('#heights-stats').textContent = tr('Сейчас: от {min} до {max} м, в среднем {mean} м; потолок {top} м.', { min: r1(st.min), max: r1(st.max), mean: r1(st.mean), top: t.maxHeight });
  preview();
  dlg.showModal();
}

form.addEventListener('input', preview);
dlg.addEventListener('close', () => {
  if (dlg.returnValue !== 'ok') return;
  const t = app.world.terrain;
  const o = readForm();
  if (o.maxHeight === t.maxHeight && o.offset === 0 && o.scale === 1) return;
  const st = t.stats();
  history.record();
  // высоты под объектами и заметками до правки — чтобы сдвинуть их на ту же величину, что и землю
  const before = o.follow ? [...app.world.objects, ...app.world.notes].map((e) => t.heightAt(e.pos[0], e.pos[2])) : null;
  t.maxHeight = o.maxHeight;
  // рельеф, высоты под горизонталями и сами горизонтали — одной функцией (пересчитывать горизонтали не нужно)
  t.mapHeights((h) => mapHeight(h, st.min, o));
  t.baseHeight = Math.round(mapHeight(t.baseHeight, st.min, o) * 10) / 10;
  for (const c of app.world.contours ?? []) c.level = r2(mapHeight(c.level, st.min, o));
  for (const p of app.world.paths) {
    if (p.heights) p.heights = p.heights.map((h) => h == null ? null : r2(mapHeight(h, st.min, o)));
  }
  resetContourCache();
  if (o.follow) {
    [...app.world.objects, ...app.world.notes].forEach((e, i) => {
      e.pos[1] = r2(Math.max(0, e.pos[1] + t.heightAt(e.pos[0], e.pos[2]) - before[i]));
    });
  }
  // при изменении перепадов врезанные дороги уже не выровнены
  if (o.scale !== 1) for (const p of app.world.paths) delete p.carved;
  rebuildAll();
  updateHeightInfo();
  markDirty();
  toast(tr('Высоты рельефа изменены. Ctrl+Z — отменить.'), false, true);
});
$('#world-heights').addEventListener('click', openHeights);
