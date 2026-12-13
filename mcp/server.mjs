#!/usr/bin/env node
// MCP-сервер ProtoLevel: Claude и другие ИИ-агенты читают и меняют мир уровня напрямую.
//
// Приложение ИИ (Claude Desktop, Claude Code…) запускает сервер и говорит с ним по MCP (JSON-RPC 2.0 через stdin/stdout).
// Сервер передаёт вызовы во вкладку редактора по WebSocket (ws://127.0.0.1:5183/mcp) — правки видны сразу,
// каждая — шаг Ctrl+Z. Без редактора, с --project, работает с файлом проекта напрямую.
// На том же порту сервер раздаёт сам редактор: http://127.0.0.1:5183/ подключается автоматически.
// Зависимостей нет: нужен только Node.js 22+.
//
//   node mcp/server.mjs [--port 5183] [--project world.protolevel.json] [--no-static] [--allow-origin URL]

import { createServer } from 'node:http';
import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import { createReadStream, realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import './node-env.mjs'; // до модулей редактора: 'three' из vendor/, заглушка document
import { WsConnection, handshake } from './ws.mjs';

// stdout — канал MCP: случайный console.log в модулях редактора сломал бы протокол
console.log = console.info = console.debug = console.error;
const log = (...a) => process.stderr.write(`[protolevel-mcp] ${a.join(' ')}\n`);

const ROOT = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
const VERSION = '0.1.0'; // версия MCP-сервера (протокол редактор ↔ сервер описан в js/editor/mcp-link.js)

// ---------- параметры ----------
const HELP = `ProtoLevel MCP server ${VERSION}
Usage: node mcp/server.mjs [options]
  --port N             Port for the editor link and the built-in editor (default 5183, env PROTOLEVEL_MCP_PORT)
  --project FILE       Project file (.protolevel.json) to edit when no editor tab is connected
  --no-static          Do not serve the editor at http://127.0.0.1:PORT/
  --allow-origin URL   Also accept editor connections from this web origin (repeatable; env PROTOLEVEL_MCP_ORIGINS, comma-separated)
  --help, --version`;

function parseArgs(argv) {
  const o = { port: +(process.env.PROTOLEVEL_MCP_PORT || 5183), project: null, static: true, origins: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[++i]; if (v === undefined) throw new Error(`${a} needs a value`); return v; };
    if (a === '--port') o.port = +val();
    else if (a.startsWith('--port=')) o.port = +a.slice(7);
    else if (a === '--project') o.project = val();
    else if (a.startsWith('--project=')) o.project = a.slice(10);
    else if (a === '--no-static') o.static = false;
    else if (a === '--allow-origin') o.origins.push(val());
    else if (a === '--help' || a === '-h') { process.stderr.write(HELP + '\n'); process.exit(0); }
    else if (a === '--version') { process.stderr.write(VERSION + '\n'); process.exit(0); }
    else throw new Error(`unknown option ${a}\n${HELP}`);
  }
  if (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535) throw new Error('--port must be 1…65535');
  o.origins.push(...(process.env.PROTOLEVEL_MCP_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean));
  return o;
}

let opts;
try { opts = parseArgs(process.argv.slice(2)); } catch (e) { log(e.message); process.exit(2); }

// модули редактора — после регистрации загрузчика (node-env.mjs)
const { TOOLS, TOOL_BY_NAME, INSTRUCTIONS } = await import('../js/ai/tools.js');
const { OpError, WRITE_OPS, hasChanges, runOp } = await import('../js/ai/ops.js');
const io = await import('../js/io.js');
const { applyContours } = await import('../js/contours.js');
const { clearPrefabPresets, ensurePrefabPreset, registerPrefabPreset } = await import('../js/catalog.js');

// ======================= Мост к редактору (HTTP + WebSocket) =======================
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const ORIGINS = new Set(['https://fionov-a-v.github.io', ...opts.origins.map((o) => o.replace(/\/+$/, ''))]);
const originOk = (o) => o === undefined || LOCAL_ORIGIN.test(o) || ORIGINS.has(o);

const STATIC = ['index.html', 'manifest.webmanifest', 'sw.js', 'js/', 'css/', 'vendor/', 'icons/'];
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.wasm': 'application/wasm', '.woff2': 'font/woff2',
};

const CALL_TIMEOUT = 60000;

class Bridge {
  constructor(port) {
    this.port = port;
    this.editors = []; // последняя подключённая вкладка — активная
    this.pending = new Map();
    this.seq = 0;
    this.listening = false;
    this.busy = false; // порт занят другой программой
    this.server = createServer((req, res) => this.http(req, res));
    this.server.on('upgrade', (req, sock) => this.upgrade(req, sock));
    this.server.on('error', (e) => {
      if (e.code === 'EADDRINUSE') {
        if (!this.busy) log(`port ${port} is busy (another ProtoLevel MCP server?) — will retry every 5 s; meanwhile the editor link is off`);
        this.busy = true;
        setTimeout(() => this.listen(), 5000).unref();
      } else log('http error:', e.message);
    });
  }

  listen() {
    this.server.listen(this.port, '127.0.0.1', () => {
      this.listening = true;
      this.busy = false;
      log(`editor link on ws://127.0.0.1:${this.port}/mcp${opts.static ? ` · editor at http://127.0.0.1:${this.port}/` : ''}`);
    });
  }

  get editor() { return this.editors.at(-1) ?? null; }

  http(req, res) {
    if (!LOCAL_HOST.test(req.headers.host ?? '')) { res.writeHead(421).end('Misdirected request'); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }).end(); return; }
    let rel;
    try { rel = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, ''); } catch { res.writeHead(400).end(); return; }
    if (rel === 'mcp') { res.writeHead(426, { 'Content-Type': 'text/plain' }).end('ProtoLevel MCP: WebSocket endpoint for the editor\n'); return; }
    if (!opts.static) { res.writeHead(404).end('Not found'); return; }
    if (rel === '') rel = 'index.html';
    const file = path.resolve(ROOT, rel);
    const relPosix = path.relative(ROOT, file).split(path.sep).join('/');
    if (relPosix.startsWith('..') || !STATIC.some((p) => (p.endsWith('/') ? relPosix.startsWith(p) : relPosix === p))) {
      res.writeHead(404).end('Not found');
      return;
    }
    stat(file).then((st) => {
      if (!st.isFile()) throw new Error('not a file');
      const real = realpathSync(file);
      if (real !== ROOT && !real.startsWith(ROOT + path.sep)) throw new Error('outside');
      const headers = { 'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
      if (relPosix === 'index.html') {
        // метка для редактора: «тебя раздаёт MCP-сервер — подключайся к нему»
        return readFile(file, 'utf8').then((html) => {
          const body = html.replace(/<head>/i, '<head>\n<meta name="protolevel-mcp" content="/mcp">');
          res.writeHead(200, headers).end(req.method === 'HEAD' ? undefined : body);
        });
      }
      res.writeHead(200, { ...headers, 'Content-Length': st.size });
      if (req.method === 'HEAD') res.end(); else createReadStream(file).pipe(res);
    }).catch(() => { if (!res.headersSent) res.writeHead(404).end('Not found'); });
  }

  upgrade(req, sock) {
    const deny = (code, text) => { sock.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`); };
    let pathname;
    try { pathname = new URL(req.url, 'http://x').pathname; } catch { deny(400, 'Bad Request'); return; }
    if (pathname !== '/mcp') { deny(404, 'Not Found'); return; }
    if (!LOCAL_HOST.test(req.headers.host ?? '')) { deny(421, 'Misdirected Request'); return; }
    const origin = req.headers.origin;
    if (!originOk(origin)) {
      log(`refused editor connection from origin ${origin} (allow it with --allow-origin)`);
      deny(403, 'Forbidden');
      return;
    }
    const key = req.headers['sec-websocket-key'];
    if (String(req.headers.upgrade).toLowerCase() !== 'websocket' || req.headers['sec-websocket-version'] !== '13' || !key) { deny(400, 'Bad Request'); return; }
    handshake(sock, key);
    const conn = new WsConnection(sock);
    conn.origin = origin ?? '(no origin)';
    conn.hello = null;
    conn.on('message', (text) => this.onMessage(conn, text));
    conn.on('close', () => this.drop(conn));
  }

  onMessage(conn, text) {
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    if (msg.type === 'hello') {
      conn.hello = msg;
      this.editors = this.editors.filter((c) => c !== conn).concat(conn);
      log(`editor connected from ${conn.origin} (world "${msg.world ?? ''}")${this.editors.length > 1 ? `, ${this.editors.length} tabs — calls go to this one` : ''}`);
      this.announce();
    } else if (msg.type === 'result') {
      const p = this.pending.get(msg.id);
      if (!p || p.conn !== conn) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(msg.opError ? new OpError(msg.error) : new Error(`Editor error: ${msg.error}`));
    }
  }

  drop(conn) {
    const was = this.editor === conn;
    this.editors = this.editors.filter((c) => c !== conn);
    for (const [id, p] of this.pending) {
      if (p.conn !== conn) continue;
      this.pending.delete(id);
      clearTimeout(p.timer);
      p.reject(new OpError('The editor tab disconnected before answering (closed or reloaded). Check get_status and retry.'));
    }
    if (conn.hello) log(`editor disconnected${this.editors.length ? `, ${this.editors.length} tab(s) left` : ''}`);
    if (was) this.announce();
  }

  announce() {
    const act = this.editor;
    for (const c of this.editors) c.send(JSON.stringify({ type: 'state', active: c === act, server: VERSION }));
  }

  call(op, args) {
    const conn = this.editor;
    if (!conn) return Promise.reject(new OpError(noEditorText()));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new OpError(`The editor did not answer in ${CALL_TIMEOUT / 1000} s (tab in background or busy). The change may still apply — check with get_status/find_entities before retrying.`));
      }, CALL_TIMEOUT);
      this.pending.set(id, { conn, resolve, reject, timer });
      conn.send(JSON.stringify({ type: 'call', id, op, args }));
    });
  }

  close() {
    for (const c of this.editors) c.close(1001, 'server stopped');
    this.server.close();
  }
}

// ======================= Файл проекта (без редактора) =======================
class FileBackend {
  constructor(file) {
    this.file = path.resolve(file);
    this.world = null;
    this.mtime = 0;
    this.applied = [];
  }

  async load() {
    const st = await stat(this.file);
    const json = JSON.parse(await readFile(this.file, 'utf8'));
    const w = io.deserializeProject(json);
    // пресеты префабов Unity из каталога проекта, как в редакторе (registerCatalog)
    clearPrefabPresets();
    for (const it of w.catalog?.items ?? []) registerPrefabPreset(it);
    for (const o of w.objects) ensurePrefabPreset(o);
    w.groups ??= [];
    w.contours ??= [];
    this.world = w;
    this.applied = structuredClone(w.contours); // рельеф в файле уже с горизонталями
    this.mtime = st.mtimeMs;
  }

  async ensure() {
    let st;
    try { st = await stat(this.file); } catch { throw new OpError(`Project file not found: ${this.file}`); }
    if (!this.world || st.mtimeMs !== this.mtime) {
      try { await this.load(); } catch (e) { this.world = null; throw new OpError(`Cannot read the project file ${this.file}: ${e.message}`); }
    }
  }

  async call(name, args) {
    await this.ensure();
    let r;
    try {
      // рельеф под горизонталями пересчитывается сразу — объекты на земле встают на новую высоту
      const syncTerrain = () => { applyContours(this.world.terrain, this.applied, this.world.contours); this.applied = structuredClone(this.world.contours); };
      r = runOp(this.world, name, args, { syncTerrain });
    } catch (e) {
      if (!(e instanceof OpError)) this.world = null; // сбой посреди правки — перечитать файл в следующий раз
      throw e;
    }
    if (WRITE_OPS.has(name) && hasChanges(r.changes)) await this.save();
    return r.result;
  }

  async save() {
    const tmp = `${this.file}.tmp-${process.pid}`;
    await writeFile(tmp, JSON.stringify(io.serializeProject(this.world)));
    await rename(tmp, this.file); // атомарно: файл никогда не бывает записан наполовину
    this.mtime = (await stat(this.file)).mtimeMs;
  }
}

// ======================= Инструменты =======================
const bridge = new Bridge(opts.port);
const fileBackend = opts.project ? new FileBackend(opts.project) : null;

function noEditorText() {
  if (bridge.busy) {
    return `The editor link is off: port ${opts.port} is used by another program (most likely another ProtoLevel MCP server started by another AI app). ` +
      'Close that app or start this server with a different --port (and enter the same address in the editor\'s AI menu).';
  }
  return 'No ProtoLevel editor is connected. Ask the user to open the ProtoLevel editor, click "AI ▾" in the top bar (Russian UI: "ИИ ▾") and press "Connect"' +
    (opts.static ? `, or to open http://127.0.0.1:${opts.port}/ (connects automatically; note that the world saved in the browser is per site address)` : '') +
    '. Then call get_status again.' + (fileBackend ? '' : ' (Alternatively the server can edit a project file directly: start it with --project <file>.)');
}

async function status() {
  const out = { server: { version: VERSION, port: opts.port, editorLink: bridge.listening ? `ws://127.0.0.1:${opts.port}/mcp` : null } };
  if (opts.static && bridge.listening) out.server.editorUrl = `http://127.0.0.1:${opts.port}/`;
  if (bridge.editor) {
    const h = bridge.editor.hello ?? {};
    out.mode = 'editor';
    out.editor = { origin: bridge.editor.origin, tabs: bridge.editors.length, lang: h.lang, view2dOnly: !!h.mode2d };
    out.world = await bridge.call('world_info', {});
    out.note = 'Edits apply live in the editor; each call is one undo step for the user.' + (fileBackend ? ` The project file ${fileBackend.file} is not used while the editor is connected.` : '');
  } else if (fileBackend) {
    out.mode = 'file';
    out.project = fileBackend.file;
    out.world = await fileBackend.call('world_info', {});
    out.note = 'No editor is connected: edits are saved straight into the project file (no undo). get_map_image, get_selection and show_entities need the editor.';
  } else {
    out.mode = 'none';
    out.howToConnect = noEditorText();
  }
  return out;
}

const text = (s) => ({ type: 'text', text: typeof s === 'string' ? s : JSON.stringify(s) });

async function callTool(name, args) {
  if (name === 'get_status') return { content: [text(await status())] };
  const tool = TOOL_BY_NAME[name];
  let result;
  if (bridge.editor) result = await bridge.call(name, args);
  else if (tool.editorOnly) throw new OpError(`${name} needs the ProtoLevel editor. ${noEditorText()}`);
  else if (fileBackend) result = await fileBackend.call(name, args);
  else throw new OpError(noEditorText());

  if (name === 'get_map_image') {
    const { image, mimeType, width, height, bounds } = result;
    return {
      content: [
        { type: 'image', data: image, mimeType },
        text(`Top-down map, ${width}×${height} px. North (+Z) is up, east (+X) is right. World X ${bounds.minX}…${bounds.maxX} m, Z ${bounds.minZ}…${bounds.maxZ} m; grid labels are in meters.`),
      ],
    };
  }
  return { content: [text(result)] };
}

// ======================= MCP (JSON-RPC 2.0 через stdio) =======================
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const toolList = TOOLS.map(({ editorOnly, ...t }) => ({ ...t, title: t.annotations?.title }));

class RpcError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// вызовы инструментов — по одному: правки не перемешиваются
let queue = Promise.resolve();
const serial = (fn) => { const p = queue.then(fn, fn); queue = p.catch(() => {}); return p; };

async function dispatch(method, params) {
  switch (method) {
    case 'initialize': {
      const v = PROTOCOLS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOLS[0];
      const client = params?.clientInfo ? `${params.clientInfo.name ?? '?'} ${params.clientInfo.version ?? ''}`.trim() : 'unknown client';
      log(`MCP session: ${client}, protocol ${v}`);
      return {
        protocolVersion: v,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'protolevel', title: 'ProtoLevel', version: VERSION },
        instructions: INSTRUCTIONS,
      };
    }
    case 'ping': return {};
    case 'tools/list': return { tools: toolList };
    case 'tools/call': {
      const name = params?.name;
      if (!TOOL_BY_NAME[name]) throw new RpcError(-32602, `Unknown tool: ${name}`);
      const args = params.arguments ?? {};
      return serial(async () => {
        const t0 = Date.now();
        try {
          const r = await callTool(name, args);
          log(`${name} ok (${Date.now() - t0} ms, ${bridge.editor ? 'editor' : fileBackend ? 'file' : 'no backend'})`);
          return r;
        } catch (e) {
          if (!(e instanceof OpError)) log(`${name} failed:`, e.stack ?? e);
          else log(`${name}: ${e.message}`);
          return { content: [text(e instanceof OpError ? e.message : `Internal error: ${e.message}`)], isError: true };
        }
      });
    }
    // запросы, которые сервер не поддерживает, — пустые списки вместо ошибки (клиенты спрашивают их по привычке)
    case 'resources/list': return { resources: [] };
    case 'resources/templates/list': return { resourceTemplates: [] };
    case 'prompts/list': return { prompts: [] };
    default: throw new RpcError(-32601, `Method not found: ${method}`);
  }
}

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');

async function handle(msg) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'Invalid Request' } };
  if (typeof msg.method !== 'string') return null; // ответ клиента — сервер сам ничего не спрашивает
  const isRequest = msg.id !== undefined && msg.id !== null;
  if (!isRequest) return null; // уведомления (initialized, cancelled) — без ответа
  try {
    return { jsonrpc: '2.0', id: msg.id, result: await dispatch(msg.method, msg.params) };
  } catch (e) {
    if (!(e instanceof RpcError)) log(`${msg.method} failed:`, e.stack ?? e);
    return { jsonrpc: '2.0', id: msg.id, error: { code: e.code ?? -32603, message: e.message } };
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
  if (Array.isArray(msg)) { // пакет (протокол 2025-03-26)
    const out = (await Promise.all(msg.map(handle))).filter(Boolean);
    if (out.length) send(out);
    return;
  }
  const r = await handle(msg);
  if (r) send(r);
});

function shutdown() {
  bridge.close();
  setTimeout(() => process.exit(0), 50).unref();
}
rl.on('close', shutdown); // приложение ИИ закрыло stdin — завершаемся
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

bridge.listen();
if (fileBackend) {
  fileBackend.ensure().then(
    () => log(`project file: ${fileBackend.file} ("${fileBackend.world.name}") — used when no editor is connected`),
    (e) => log(e.message),
  );
}
log(`ProtoLevel MCP server ${VERSION} ready (stdio)`);
