// Каталог префабов Unity: загрузка списка префабов проекта и их превью.

import { KINDS, PRESET_BY_ID, clearPrefabPresets, ensurePrefabPreset, registerPrefabPreset } from '../catalog.js';
import * as io from '../io.js';
import { t as tr } from '../i18n.js';
import { app, state } from './state.js';
import { markDirty, rebuildAll } from '../main.js';
import { $, LEGACY_PREVIEWS_KEY, PREVIEWS_KEY, esc, toast } from './common.js';

// ======================= Каталог префабов Unity =======================
// world.catalog = { format, project, generatedAt, root, items: [{ id, name, path, guid, category, kind, size, color, preview }] }
export function registerCatalog() {
  clearPrefabPresets();
  const items = app.world.catalog?.items ?? [];
  if (items.length && !items.some((it) => it.preview)) {
    try {
      const pv = JSON.parse(localStorage.getItem(PREVIEWS_KEY) ?? localStorage.getItem(LEGACY_PREVIEWS_KEY) ?? '{}');
      for (const it of items) if (pv[it.id]) it.preview = pv[it.id];
    } catch { /* превью необязательны */ }
  }
  for (const it of items) registerPrefabPreset(it);
  for (const o of app.world.objects) ensurePrefabPreset(o);
}

export function loadCatalog(json, fileName) {
  if (!io.isFormat(json, 'prefab-catalog') || !Array.isArray(json.items)) {
    throw new Error(tr('это не каталог префабов ProtoLevel (нужен "format": "protolevel/prefab-catalog")'));
  }
  const seen = new Set();
  const items = json.items
    .filter((it) => it && typeof it.id === 'string' && typeof it.path === 'string')
    .map((it) => ({ ...it, id: it.id.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'prefab' }))
    .filter((it) => !seen.has(it.id) && seen.add(it.id));
  app.world.catalog = {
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
  const missing = app.world.objects.filter((o) => PRESET_BY_ID[o.preset]?.missing).length;
  toast(tr('Каталог «{name}»: {n} префабов', { name: json.project || fileName, n: items.length }) + (missing ? tr('; объектов с префабом не из каталога: {n}', { n: missing }) : ''), !!missing, !missing);
}

export function renderPrefabPanel() {
  const items = app.world?.catalog?.items ?? [];
  $('#prefab-count').textContent = items.length ? `· ${items.length}${app.world.catalog.project ? ` · ${app.world.catalog.project}` : ''}` : '';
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
