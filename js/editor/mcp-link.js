// Связь редактора с MCP-сервером ProtoLevel (mcp/server.mjs): ИИ-агенты (Claude и другие) читают и меняют
// открытый мир вживую. Сервер присылает вызовы по WebSocket, редактор выполняет их общими операциями
// (js/ai/ops.js) — те же проверки, что и без редактора. Каждая правка ИИ — один шаг Ctrl+Z.
//
// Протокол (JSON-сообщения): редактор → сервер {type: 'hello'}; сервер → редактор {type: 'state', active}
// и {type: 'call', id, op, args}; редактор → сервер {type: 'result', id, ok, result | error, opError}.

import { app } from './state.js';
import { $, esc, toast } from './common.js';
import { getLang, t as tr } from '../i18n.js';
import { OpError, WRITE_OPS, hasChanges, runOp } from '../ai/ops.js';
import { renderTopdown } from '../map2d.js';
import { findEnt, history, markDirty, rebuildAll, rebuildDraped, rebuildVis, removeVis, repaintOverlay, terrainSwapped } from './world.js';
import { selectMany } from './selection.js';
import { isHidden } from './groups.js';
import { renderSceneList } from './scene-list.js';
import { focusSelected } from './operations.js';
import { cview, setContourView, syncContours } from './contours-mode.js';

const KEY = 'protolevel.mcp.v1';
const DEFAULT_URL = 'ws://127.0.0.1:5183/mcp';
const LOG_MAX = 40;

// подписи операций в журнале и всплывающих сообщениях
const OP_LABEL = {
  place_objects: 'Объекты', draw_wall: 'Стена', draw_zone: 'Зона', draw_path: 'Путь', add_note: 'Заметка', // i18n-key
  create_group: 'Группа', update_entities: 'Правка', move_entities: 'Перемещение', delete_entities: 'Удаление', // i18n-key
  carve_path: 'Врезка в рельеф', extend_map: 'Расширение карты', shape_terrain: 'Рельеф', paint_terrain: 'Окраска рельефа', scatter: 'Разброс', // i18n-key
  clear_scatter: 'Очистка разброса', get_map_image: 'Карта сверху', get_selection: 'Выделение', show_entities: 'Показ', // i18n-key
};
const opLabel = (op) => (OP_LABEL[op] ? tr(OP_LABEL[op]) : op);

// Сервер раздаёт редактор сам и помечает страницу — тогда подключаемся к нему всегда.
const served = document.querySelector('meta[name="protolevel-mcp"]');
const servedUrl = served ? `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${served.content || '/mcp'}` : null;

const cfg = { url: DEFAULT_URL, auto: false };
try { Object.assign(cfg, JSON.parse(localStorage.getItem(KEY) ?? '{}')); } catch { /* по умолчанию */ }
const saveCfg = () => { try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch { /* только на сессию */ } };

let ws = null;
let want = false;      // пользователь хочет быть подключённым (повторяем попытки)
let active = false;    // вызовы сервера идут в эту вкладку (если открыто несколько — в последнюю)
let status = 'off';    // off | connecting | on | retry
let retryMs = 1000;
let retryTimer = null;
let lastError = '';
const log = [];

const url = () => servedUrl ?? cfg.url;

// ======================= Соединение =======================
function connect() {
  want = true;
  clearTimeout(retryTimer);
  if (ws) return;
  setStatus('connecting');
  let sock;
  try { sock = new WebSocket(url()); } catch (e) { lastError = e.message; retry(); return; }
  ws = sock;
  sock.onopen = () => {
    retryMs = 1000;
    lastError = '';
    sock.send(JSON.stringify({ type: 'hello', app: 'protolevel', world: app.world?.name ?? '', lang: getLang(), mode2d: !!app.mode2d }));
    setStatus('on');
  };
  sock.onmessage = (ev) => onMessage(sock, ev.data);
  sock.onclose = (ev) => {
    if (ws !== sock) return;
    ws = null;
    active = false;
    if (ev.code === 1008) lastError = ev.reason || tr('сервер отклонил подключение');
    if (want) retry(); else setStatus('off');
  };
}

function retry() {
  ws = null;
  setStatus('retry');
  clearTimeout(retryTimer);
  retryTimer = setTimeout(connect, retryMs);
  retryMs = Math.min(retryMs * 2, 30000);
}

function disconnect() {
  want = false;
  clearTimeout(retryTimer);
  const s = ws;
  ws = null;
  active = false;
  s?.close();
  setStatus('off');
}

function onMessage(sock, data) {
  let msg;
  try { msg = JSON.parse(data); } catch { return; }
  if (msg.type === 'state') { active = !!msg.active; setStatus('on'); return; }
  if (msg.type !== 'call') return;
  let reply;
  try {
    reply = { type: 'result', id: msg.id, ok: true, result: handleCall(msg.op, msg.args ?? {}) };
  } catch (e) {
    const opError = e instanceof OpError;
    if (!opError) console.error('MCP:', e);
    reply = { type: 'result', id: msg.id, ok: false, opError, error: String(e?.message ?? e) };
    addLog(msg.op, false, reply.error);
  }
  if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify(reply));
}

// ======================= Выполнение вызовов =======================
function handleCall(op, args) {
  if (op === 'get_map_image') return mapImage(args);
  if (op === 'get_selection') return selection();
  if (op === 'show_entities') return show(args);
  if (!WRITE_OPS.has(op)) return runOp(app.world, op, args).result;

  if (app.playtest) throw new OpError('The user is in walk mode (Playtest) right now; editing is paused. Ask them to press Esc to leave it, then retry.');
  history.record();
  const terrain = app.world.terrain;
  let r;
  try {
    r = runOp(app.world, op, args, { syncTerrain: () => syncContours() }); // рельеф сразу, чтобы объекты встали на землю
  } catch (e) {
    if (e instanceof OpError) history.discard(); // проверки идут до первой правки — мир не тронут
    else { // сбой посреди правки — вернуть как было
      if (app.world.terrain !== terrain) terrainSwapped(terrain);
      history.undo(); history.redoStack.pop();
    }
    throw e;
  }
  if (!hasChanges(r.changes)) { history.discard(); return r.result; }
  if (r.changes.resized) { terrainSwapped(terrain); repaintOverlay(); }
  applyChanges(r.changes);
  const ch = r.changes;
  const res = r.result ?? {};
  const n = [ch.created.length && `+${ch.created.length}`, ch.updated.length && `~${ch.updated.length}`, ch.removed.length && `−${ch.removed.length}`,
    ch.resized ? `${res.size[0]}×${res.size[1]}` : res.added && `+${res.added}`, op === 'clear_scatter' && res.removed && `−${res.removed}`, res.layer].filter(Boolean).join(' '); // разброс и окраска — без id
  const ids = [...ch.created, ...ch.updated, ...ch.removed];
  addLog(op, true, `${n} ${ids.slice(0, 4).join(', ')}${ids.length > 4 ? '…' : ''}`.trim(), [...ch.created, ...ch.updated]);
  toast(tr('ИИ: {what}{n} · Ctrl+Z — отменить', { what: opLabel(op), n: n ? ` (${n})` : '' }));
  return r.result;
}

/** Показать в сцене то, что поменял ИИ. */
function applyChanges(ch) {
  const many = ch.created.length + ch.updated.length + ch.removed.length > 150;
  if (ch.scatter || ch.groups || many) rebuildAll();
  else {
    for (const id of ch.removed) removeVis(id);
    const touched = new Set([...ch.created, ...ch.updated]);
    for (const id of touched) rebuildVis(id);
    for (const nt of app.world.notes) if (touched.has(nt.attachedTo) && !touched.has(nt.id)) rebuildVis(nt.id); // заметка едет за объектом
    if (ch.removed.length) repaintOverlay();
    renderSceneList();
  }
  if (ch.terrain) rebuildDraped(); // сетку рельефа операции обновляют сами (Terrain.writeRegion)
  if (ch.created.some((id) => findEnt(id)?.type === 'contour') && !cview.on) setContourView(true); // новую горизонталь видно и можно править
  markDirty({ pathsSynced: true }); // горизонтали → пересчёт рельефа, автосохранение
  const ids = [...new Set([...ch.created, ...ch.updated])].filter((id) => findEnt(id) && !isHidden(id));
  selectMany(ids.length ? ids : [...app.selection].filter((id) => findEnt(id)));
}

function mapImage(a) {
  const maxPx = Math.min(2048, Math.max(256, Math.round(+a.max_px || 1024)));
  const c = renderTopdown(app.world, { maxPx });
  const data = c.toDataURL('image/png');
  addLog('get_map_image', true, `${c.width}×${c.height}`);
  return { image: data.slice(data.indexOf(',') + 1), mimeType: 'image/png', width: c.width, height: c.height, bounds: app.world.terrain.bounds };
}

function selection() {
  const ids = [...app.selection].filter((id) => findEnt(id));
  return ids.length ? { ids, ...runOp(app.world, 'get_entities', { ids }).result } : { ids: [], hint: 'Nothing is selected in the editor.' };
}

function show(a) {
  const ids = (Array.isArray(a.ids) ? a.ids : []).map(String);
  const found = ids.filter((id) => findEnt(id));
  const missing = ids.filter((id) => !findEnt(id));
  const hidden = found.filter((id) => isHidden(id));
  const vis = found.filter((id) => !isHidden(id));
  if (!vis.length) throw new OpError(found.length ? `Entities are hidden (hidden group or contour view off): ${hidden.join(', ')}.` : `No such entities: ${missing.join(', ')}.`);
  selectMany(vis);
  focusSelected();
  addLog('show_entities', true, vis.join(', '), vis);
  return { shown: vis, ...(missing.length ? { missing } : {}), ...(hidden.length ? { hidden } : {}) };
}

// ======================= Панель =======================
function addLog(op, ok, text, ids = []) {
  log.unshift({ time: new Date(), op, ok, text: String(text ?? ''), ids: ids.slice(0, 200) });
  log.length = Math.min(log.length, LOG_MAX);
  renderLog();
  pulse();
}

function renderLog() {
  const el = $('#mcp-log');
  if (!el) return;
  el.innerHTML = log.length ? log.map((e, i) => `<button class="mcp-entry${e.ok ? '' : ' err'}" data-i="${i}" data-keep${e.ids.length ? '' : ' disabled'}
      title="${esc(e.text)}"><time>${e.time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time>
      <b>${esc(opLabel(e.op))}</b> <span>${esc(e.text.length > 60 ? e.text.slice(0, 57) + '…' : e.text)}</span></button>`).join('')
    : `<div class="mcp-empty">${esc(tr('Здесь появятся правки ИИ'))}</div>`;
}

let pulseTimer = null;
function pulse() {
  const b = $('#mcp-btn');
  b?.classList.add('busy');
  clearTimeout(pulseTimer);
  pulseTimer = setTimeout(() => b?.classList.remove('busy'), 600);
}

function setStatus(s) {
  status = s;
  const btn = $('#mcp-btn');
  if (!btn) return;
  const live = s === 'on' && active;
  btn.dataset.state = s === 'on' ? (active ? 'on' : 'standby') : s;
  btn.title = live ? tr('ИИ подключён (MCP): агент читает и меняет этот мир. Каждая правка — шаг Ctrl+Z') : tr('Связь с ИИ-агентами (MCP): Claude и другие читают и меняют мир вживую');
  const text = {
    off: tr('Не подключено'),
    connecting: tr('Подключение к {url}…', { url: url() }),
    on: active ? tr('Подключено. ИИ может читать и менять этот мир; каждая правка — шаг Ctrl+Z.')
      : tr('Подключено, но вызовы идут в другую вкладку редактора (последнюю подключённую).'),
    retry: tr('Сервер не отвечает ({url}) — повтор через {s} с. Запущен ли MCP-сервер?', { url: url(), s: Math.round(retryMs / 1000) }),
  }[s];
  $('#mcp-state').textContent = lastError && s !== 'on' ? `${text} ${lastError}` : text;
  $('#mcp-connect').textContent = want ? tr('Отключить') : tr('Подключить');
  $('#mcp-url').disabled = !!servedUrl || want;
}

export function initMcpLink() {
  const params = new URLSearchParams(location.search);
  if (params.has('mcp')) {
    const v = params.get('mcp');
    if (/^wss?:\/\//.test(v)) cfg.url = v;
    else if (/^\d{2,5}$/.test(v)) cfg.url = `ws://127.0.0.1:${v}/mcp`;
    cfg.auto = true;
    saveCfg();
  }
  $('#mcp-url').value = url();
  $('#mcp-auto').checked = !!servedUrl || cfg.auto;
  $('#mcp-auto').disabled = !!servedUrl;
  $('#mcp-url').addEventListener('change', () => {
    const v = $('#mcp-url').value.trim();
    if (!/^wss?:\/\/[^\s]+$/.test(v)) { toast(tr('Адрес должен начинаться с ws:// — например {url}', { url: DEFAULT_URL }), true); $('#mcp-url').value = cfg.url; return; }
    cfg.url = v;
    saveCfg();
  });
  $('#mcp-auto').addEventListener('change', () => { cfg.auto = $('#mcp-auto').checked; saveCfg(); });
  $('#mcp-connect').addEventListener('click', () => (want ? disconnect() : connect()));
  $('#mcp-log').addEventListener('click', (e) => {
    const b = e.target.closest('.mcp-entry');
    const ids = b ? log[+b.dataset.i]?.ids.filter((id) => findEnt(id) && !isHidden(id)) : null;
    if (ids?.length) { selectMany(ids); focusSelected(); }
  });
  renderLog();
  setStatus('off');
  if (servedUrl || cfg.auto) connect();
}

/** Для тестов и консоли. */
export const mcpLink = { connect, disconnect, get status() { return status; }, get active() { return active; }, get log() { return log; } };
