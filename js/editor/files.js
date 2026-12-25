// Отмена/повтор, открытие проекта, экспорт (zip, карта, буфер обмена), диалог «Новый мир». Сохранение — в project-file.js.

import { PRESET_BY_ID, ensurePrefabPreset, registerPrefabPreset } from '../catalog.js';
import * as io from '../io.js';
import { renderTopdown } from '../map2d.js';
import { buildBrief } from '../brief.js';
import { makeZip } from '../zip.js';
import { buildBlockoutGlb } from '../gltf.js';
import { scatterCount } from '../scatter.js';
import { TEMPLATES, worldFromTemplate } from '../templates.js';
import { t as tr } from '../i18n.js';
import { app } from './state.js';
import { history, markDirty, rebuildAll, setWorld } from './world.js';
import { select } from './selection.js';
import { $, esc, toast } from './common.js';
import { bindFile, pickFile, unbindFile } from './project-file.js';

// ======================= Undo / файлы / экспорт =======================
export function undo() { if (history.undo()) { markDirty(); toast(tr('Отменено')); } }
export function redo() { if (history.redo()) { markDirty(); toast(tr('Повторено')); } }

/** JSON с отступами, но короткие массивы чисел — в одну строку. */
function prettyJson(obj) {
  return JSON.stringify(obj, null, 2).replace(/\[\n\s*([^\[\]{}]*?)\n\s*\]/g, (m, inner) => '[' + inner.split(/,\n\s*/).join(', ') + ']');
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

## Импорт в Godot 4

Скопируйте аддон godot/addons/protolevel из репозитория редактора в addons/ своего проекта и включите его
(Project Settings → Plugins), затем Project → Tools → ProtoLevel: Import World… и выберите этот .zip.
Будет создана сцена: рельеф с коллизией, объекты, разброс, стены, зоны Area3D, пути Path3D и заметки.

## Как использовать с ИИ (Claude / ChatGPT)

Приложите brief.md, world.json и topdown.png и напишите, например:
«Это эскиз уровня из ProtoLevel. Построй его в Unity: создай Terrain по terrain_height.raw,
расставь объекты по world.json (pos — центр основания, rotY — поворот по Y), стены — по точкам,
зоны — триггер-коллайдерами. Сохраняй id как имена объектов.»

Чтобы ИИ изменил мир, попросите вернуть изменённый world.json и откройте его в ProtoLevel кнопкой «Открыть».
`);

export async function exportZip() {
  try {
    const wj = io.buildWorldJson(app.world);
    const raw = io.terrainRaw(app.world);
    const png = await new Promise((res) => renderTopdown(app.world).toBlob(res, 'image/png'));
    const files = [
      { name: 'brief.md', data: buildBrief(app.world) },
      { name: 'world.json', data: prettyJson(wj) },
      { name: 'topdown.png', data: new Uint8Array(await png.arrayBuffer()) },
      { name: 'terrain_height.raw', data: raw.height },
      { name: 'terrain_splat.raw', data: raw.splat },
      ...(scatterCount(app.world.scatter) ? [{ name: 'scatter.json', data: JSON.stringify(io.buildScatterJson(app.world)) }] : []),
      { name: 'README.md', data: exportReadme() },
    ];
    io.download(`${io.fileSlug(app.world.name)}_export.zip`, makeZip(files));
    toast(tr('Экспорт: brief.md, world.json, topdown.png, terrain_height.raw, terrain_splat.raw'), false, true);
  } catch (err) {
    console.error(err);
    toast(tr('Экспорт не удался: {msg}', { msg: err.message }), true);
  }
}

export function exportGlb() {
  try {
    const { glb, stats } = buildBlockoutGlb(app.world);
    io.download(`${io.fileSlug(app.world.name)}_blockout.glb`, glb, 'model/gltf-binary');
    const mb = (glb.byteLength / 1048576).toFixed(1);
    toast(tr('Экспорт .glb: {mb} МБ, объектов {objects}, разброса {scatter}, стен {walls}, зон {zones}, путей {paths}', { mb, ...stats }), false, true);
  } catch (err) {
    console.error(err);
    toast(tr('Экспорт не удался: {msg}', { msg: err.message }), true);
  }
}

export function aiText() {
  return buildBrief(app.world) + '\n\n---\n\n## world.json\n\n```json\n' + prettyJson(io.buildWorldJson(app.world)) + '\n```\n';
}
export async function copyForAI() {
  try {
    await navigator.clipboard.writeText(aiText());
    toast(tr('brief.md + world.json скопированы — вставьте в чат с ИИ (карту topdown.png приложите из экспорта)'), false, true);
  } catch (err) {
    toast(tr('Не удалось скопировать: {msg}', { msg: err.message }), true);
  }
}

const dlgMap = $('#dlg-map');
export function showMap() {
  const cv = renderTopdown(app.world);
  const img = $('#map-img');
  img.src = cv.toDataURL('image/png');
  img.style.width = `${Math.round(cv.width / 2)}px`;
  dlgMap.showModal();
}
$('#map-download').addEventListener('click', (e) => {
  e.preventDefault();
  renderTopdown(app.world).toBlob((b) => io.download('topdown.png', b));
});

/** Файл → Открыть…: проект заменяет мир (и Ctrl+S пишет в этот же файл), world.json — только его объекты. */
export async function openProject() {
  const picked = await pickFile();
  if (!picked) return;
  const { file: f, handle } = picked;
  try {
    const json = JSON.parse(await f.text());
    if (io.isFormat(json, 'project')) {
      const w = io.deserializeProject(json); // испорченный файл — ошибка здесь, прежний мир и его файл остаются
      unbindFile();
      setWorld(w);
      markDirty();
      if (handle) bindFile(handle, f.lastModified);
      toast(tr('Открыт проект «{name}»', { name: app.world.name }), false, true);
    } else if (io.isFormat(json, 'world')) {
      const layers = io.layersFromWorldJson(json);
      const total = io.LAYER_KEYS.reduce((s, k) => s + layers[k].length, 0);
      if (!confirm(tr('Заменить объекты, стены, зоны, пути и заметки на {n} элементов из {file}? Рельеф останется текущим.', { n: total, file: f.name }))) return;
      history.record();
      Object.assign(app.world, layers);
      for (const [pid, p] of Object.entries(json.presets ?? {})) {
        if (pid.startsWith('prefab:') && !PRESET_BY_ID[pid] && p?.prefab) {
          registerPrefabPreset({ id: pid.slice(7), name: p.label, path: p.prefab, guid: p.prefabGuid, kind: p.kind, size: p.defaultSize, color: p.color });
        }
      }
      for (const o of app.world.objects) ensurePrefabPreset(o);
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
}

export const dlgNew = $('#dlg-new');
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
  const w = worldFromTemplate(tpl, {
    name: String(fd.get('name') || '').trim() || tr('Новый мир'),
    size: +fd.get('size') || 256,
    baseHeight: Math.min(maxHeight, Math.max(0, +fd.get('base') || 0)),
    maxHeight,
  });
  unbindFile(); // новый мир не должен записаться поверх открытого файла
  setWorld(w);
  markDirty();
  toast(tpl === 'empty' ? tr('Создан новый мир') : tr('Создан мир по шаблону «{name}»', { name: TEMPLATES.find((x) => x.id === tpl).label }), false, true);
});
