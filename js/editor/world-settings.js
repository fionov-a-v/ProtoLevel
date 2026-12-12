// Настройки мира: высоты рельефа (потолок высоты, сдвиг всего рельефа, масштаб перепадов).

import { r2 } from '../geom.js';
import { t as tr } from '../i18n.js';
import { app } from './state.js';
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
}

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
  let lo = Infinity, hi = -Infinity, cut = 0, floor = 0;
  for (const h of t.heights) {
    const raw = st.min + (h - st.min) * o.scale + o.offset;
    if (raw > o.maxHeight) cut++;
    if (raw < 0) floor++;
    const v = mapHeight(h, st.min, o);
    lo = Math.min(lo, v); hi = Math.max(hi, v);
  }
  const pct = (n) => Math.max(1, Math.round((n / t.heights.length) * 100));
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
  for (let i = 0; i < t.heights.length; i++) t.heights[i] = mapHeight(t.heights[i], st.min, o);
  // горизонтали и высоты под ними — так же, как рельеф (пересчитывать не нужно)
  if (t.base) for (let i = 0; i < t.base.length; i++) if (!Number.isNaN(t.base[i])) t.base[i] = mapHeight(t.base[i], st.min, o);
  for (const c of app.world.contours ?? []) c.level = r2(mapHeight(c.level, st.min, o));
  resetContourCache();
  if (o.follow) {
    [...app.world.objects, ...app.world.notes].forEach((e, i) => {
      e.pos[1] = r2(Math.max(0, e.pos[1] + t.heightAt(e.pos[0], e.pos[2]) - before[i]));
    });
  }
  // при изменении перепадов врезанные дороги уже не выровнены
  if (o.scale !== 1) for (const p of app.world.paths) delete p.carved;
  t.refreshAll();
  rebuildAll();
  updateHeightInfo();
  markDirty();
  toast(tr('Высоты рельефа изменены. Ctrl+Z — отменить.'), false, true);
});
$('#world-heights').addEventListener('click', openHeights);
