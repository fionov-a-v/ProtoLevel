// Файл проекта: Ctrl+S пишет в тот же файл, который открыли (Chrome, Edge и другие на Chromium).
// В остальных браузерах доступа к файлам нет — проект скачивается, как обычная загрузка.
//
// Привязка «мир → файл» записана в самом автосохранении (fileForAutosave), а доступ к файлу (handle) — в IndexedDB
// под её id. Автосохранение одно на все вкладки: храни мы файл отдельно, после перезагрузки мир одной вкладки
// мог бы записаться в файл другой.

import * as io from '../io.js';
import { writeProject } from '../filelink.js';
import { t as tr } from '../i18n.js';
import { app } from './state.js';
import { $, toast } from './common.js';
import { autosaveNow } from './world.js';

let link = null;  // { id, handle, name, mtime } — файл открытого мира или null
let rev = 0;      // растёт с каждой правкой мира
let savedRev = 0; // какая правка лежит в файле
let busy = false; // запись ещё идёт

const canPick = () => typeof window.showSaveFilePicker === 'function' && typeof window.showOpenFilePicker === 'function';
const isDirty = () => rev !== savedRev;
const TYPES = () => [{ description: tr('Проект ProtoLevel'), accept: { 'application/json': ['.json'] } }];
const projectText = () => JSON.stringify(io.serializeProject(app.world));

// ======================= Доступ к файлу между запусками =======================
/** Одна операция с хранилищем доступов к файлам в IndexedDB. */
function store(mode, op) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('protolevel', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('files');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction('files', mode), req = op(tx.objectStore('files'));
      tx.oncomplete = () => { db.close(); resolve(req.result); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}
const keep = (mode, op) => store(mode, op).catch((e) => { console.warn('file handle store', e); return undefined; });

// ======================= Привязка =======================
/** Мир теперь живёт в этом файле; mtime — время изменения файла, когда его прочитали или записали. */
export function bindFile(handle, mtime) {
  unbindFile();
  link = { id: crypto.randomUUID(), handle, name: handle.name, mtime };
  savedRev = rev;
  keep('readwrite', (s) => s.put(handle, link.id));
  showFile();
}

/** Мир больше не связан с файлом (новый мир, открыт другой). */
export function unbindFile() {
  const id = link?.id;
  link = null;
  if (id) keep('readwrite', (s) => s.delete(id));
  showFile();
}

/** Что записать о файле в автосохранение. mtime — отсюда же: если автосохранение отстало от файла, запись спросит. */
export const fileForAutosave = () => link && { id: link.id, name: link.name, mtime: link.mtime, dirty: isDirty() };

/** После перезагрузки: вернуть привязку миру, восстановленному из автосохранения с записью file. */
export async function restoreFile(file) {
  if (!file?.id || !canPick()) return;
  const at = rev;
  const handle = await keep('readonly', (s) => s.get(file.id));
  if (!handle || link) return;
  link = { id: file.id, handle, name: handle.name, mtime: file.mtime };
  savedRev = file.dirty ? -1 : at;
  showFile();
}

/** Мир изменили (зовёт markDirty). */
export function fileTouched() { rev++; showFile(); }

function showFile() {
  const el = $('#file-name');
  el.hidden = !link;
  if (!link) return;
  const dirty = isDirty();
  if (el.textContent !== link.name) el.textContent = link.name;
  el.classList.toggle('dirty', dirty);
  el.title = dirty ? tr('{file}: есть правки, которых нет в файле. Ctrl+S — записать', { file: link.name })
    : tr('{file}: все правки в файле. Ctrl+S пишет сюда', { file: link.name });
}

// ======================= Сохранение =======================
/** Один запуск за раз: второе Ctrl+S, пока браузер спрашивает или пишет, ничего не делает. */
async function exclusive(fn) {
  if (busy) return;
  busy = true;
  try { await fn(); } catch (err) {
    console.error(err);
    toast(tr('Не удалось сохранить: {msg}', { msg: err.message }), true);
  } finally { busy = false; }
}

function downloadProject() {
  io.download(`${io.fileSlug(app.world.name)}.protolevel.json`, projectText());
  toast(tr('Проект сохранён в файл'), false, true);
}

/** Сохранить: в открытый файл; если его нет — спросить, куда; без доступа к файлам — скачать. */
export function saveProject() {
  if (!canPick()) { downloadProject(); return Promise.resolve(); }
  return exclusive(async () => { if (link) await saveToLink(); else await saveToPicked(); });
}

/** Сохранить как…: выбрать файл, дальше Ctrl+S пишет в него. */
export function saveProjectAs() {
  if (!canPick()) { downloadProject(); return Promise.resolve(); }
  return exclusive(saveToPicked);
}

async function saveToLink() {
  const l = link, at = rev;
  const r = await writeProject(l.handle, projectText(), {
    mtime: l.mtime,
    confirmOverwrite: () => confirm(tr('Файл {file} на диске изменился с тех пор, как его открыли или сохранили здесь. Перезаписать его?', { file: l.name })),
  });
  if (r.status === 'saved') saved(l, r.mtime, at);
  else if (r.status === 'denied') toast(tr('Нет разрешения писать в {file}. Нажмите Ctrl+S ещё раз или выберите Файл → Сохранить как…', { file: l.name }), true);
  else if (r.status === 'cancelled') toast(tr('Не сохранено: в {file} другая версия. Файл → Сохранить как… запишет вашу рядом', { file: l.name }), true);
  else {
    // файл удалили или переместили: молча создавать его заново не стоит
    toast(tr('Файл {file} не найден: его переместили или удалили. Выберите, куда сохранить', { file: l.name }), true);
    await saveToPicked();
  }
}

async function saveToPicked() {
  let handle;
  try {
    handle = await window.showSaveFilePicker({
      id: 'protolevel', types: TYPES(), suggestedName: link?.name ?? `${io.fileSlug(app.world.name)}.protolevel.json`,
    });
  } catch (e) {
    if (e.name === 'AbortError') return; // передумали
    // диалог недоступен (страница во фрейме, запрет политикой) — хотя бы скачать
    console.warn('showSaveFilePicker', e);
    downloadProject();
    return;
  }
  const at = rev;
  const r = await writeProject(handle, projectText());
  if (r.status !== 'saved') throw new Error(tr('браузер не дал записать файл'));
  bindFile(handle, r.mtime);
  saved(link, r.mtime, at);
}

function saved(l, mtime, at) {
  l.mtime = mtime;
  if (l !== link) return; // пока писали, открыли другой мир
  savedRev = at; // правки, сделанные во время записи, остаются несохранёнными
  showFile();
  autosaveNow(); // время файла и «всё сохранено» — сразу и в автосохранение
  toast(tr('Сохранено в {file}', { file: l.name }), false, true);
}

// ======================= Открытие =======================
/** Выбрать файл: → { file, handle } (handle — null, если браузер не даёт доступа к файлам) или null — передумали. */
export async function pickFile() {
  if (canPick()) {
    try {
      const [handle] = await window.showOpenFilePicker({ id: 'protolevel', types: TYPES() });
      return { file: await handle.getFile(), handle };
    } catch (e) {
      if (e.name === 'AbortError') return null;
      console.warn('showOpenFilePicker', e);
    }
  }
  return new Promise((resolve) => {
    const inp = $('#file-open');
    inp.value = '';
    inp.onchange = () => resolve(inp.files[0] ? { file: inp.files[0], handle: null } : null);
    inp.oncancel = () => resolve(null);
    inp.click();
  });
}

export function initFileUi() {
  $('[data-cmd="save-as"]').hidden = !canPick(); // без доступа к файлам это то же скачивание
  showFile();
}
