// Сквозной тест MCP-сервера (mcp/server.mjs): настоящий процесс, MCP по stdio, файл проекта без редактора,
// «вкладка редактора» по WebSocket, раздача редактора и защита от чужих сайтов.
// Запуск: node --import ./tests/node-setup.mjs tests/mcp-e2e.mjs
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deserializeProject, emptyWorld, serializeProject } from '../js/io.js';
import { TOOLS } from '../js/ai/tools.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SERVER = path.join(ROOT, 'mcp/server.mjs');

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✓ ${name}`); } catch (e) { failed++; console.log(`✗ ${name}\n    ${e.stack ?? e}`); }
}
function ok(v, msg = 'expected true') { if (!v) throw new Error(msg); }
function eq(a, b, msg = '') { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(`${msg} expected ${y}, got ${x}`); }

const freePort = () => new Promise((res) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Процесс сервера и MCP-клиент поверх его stdin/stdout. */
function startServer(args) {
  const proc = spawn(process.execPath, [SERVER, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '', errBuf = '', seq = 0;
  const waiting = new Map();
  const stray = [];
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (d) => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      const msg = JSON.parse(line); // всё в stdout — только JSON-RPC
      const w = waiting.get(msg.id);
      if (w) { waiting.delete(msg.id); w(msg); } else stray.push(msg);
    }
  });
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (d) => { errBuf += d; });
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq;
    const t = setTimeout(() => reject(new Error(`timeout: ${method}\n${errBuf}`)), 15000);
    waiting.set(id, (m) => { clearTimeout(t); resolve(m); });
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const call = async (name, args = {}) => {
    const m = await rpc('tools/call', { name, arguments: args });
    if (m.error) throw new Error(`rpc error ${m.error.code}: ${m.error.message}`);
    const t = m.result.content.find((c) => c.type === 'text')?.text;
    let data = t;
    try { data = JSON.parse(t); } catch { /* текст */ }
    return { isError: !!m.result.isError, data, content: m.result.content };
  };
  const ready = new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`server did not start:\n${errBuf}`)), 10000);
    const check = () => { if (/editor link on|is busy/.test(errBuf)) { clearTimeout(t); res(); } else setTimeout(check, 30); };
    check();
  });
  const stop = () => new Promise((res) => { proc.on('exit', res); proc.stdin.end(); setTimeout(() => proc.kill(), 3000).unref(); });
  return { proc, rpc, call, ready, stop, stray, get stderr() { return errBuf; } };
}

/** Простой HTTP-запрос к серверу. */
function http(port, p, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: p, headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('upgrade', (res, sock) => { sock.destroy(); resolve({ status: 101, headers: res.headers }); });
    req.on('error', reject);
    req.end();
  });
}

/** «Вкладка редактора»: WebSocket-клиент Node, на вызовы отвечает handler(op, args). */
function fakeEditor(port, handler, world = 'Fake') {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/mcp`);
    const tab = { ws, calls: [], active: null };
    ws.onerror = () => reject(new Error('ws error'));
    ws.onopen = () => ws.send(JSON.stringify({ type: 'hello', app: 'protolevel', world, lang: 'en' }));
    ws.onmessage = async (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'state') { tab.active = msg.active; resolve(tab); return; }
      if (msg.type !== 'call') return;
      tab.calls.push(msg);
      const r = await handler(msg.op, msg.args, msg);
      if (r !== undefined) ws.send(JSON.stringify({ type: 'result', id: msg.id, ...r }));
    };
  });
}
const closeWs = (ws) => new Promise((r) => { ws.onclose = r; ws.close(); });

// ---------------------------------------------------------------------------
const dir = await mkdtemp(path.join(tmpdir(), 'protolevel-mcp-'));
const project = path.join(dir, 'world.protolevel.json');
const w0 = emptyWorld({ name: 'MCP test', sizeX: 120, sizeZ: 100, baseHeight: 5, maxHeight: 50 });
w0.catalog = { format: 'protolevel/prefab-catalog', items: [{ id: 'gate', name: 'Gate', path: 'Assets/Gate.prefab', guid: 'abc123', kind: 'structure', size: [6, 4, 1] }] };
await writeFile(project, JSON.stringify(serializeProject(w0)));

const port = await freePort();
const S = startServer(['--project', project, '--port', String(port)]);
await S.ready;

await test('mcp: initialize, список инструментов, неизвестные методы', async () => {
  const init = await S.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
  eq(init.result.protocolVersion, '2025-06-18');
  eq(init.result.serverInfo.name, 'protolevel');
  eq(init.result.serverInfo.version, '0.3.0');
  ok(init.result.capabilities.tools);
  ok(/Ctrl\+Z/.test(init.result.instructions));
  const old = await S.rpc('initialize', { protocolVersion: '1999-01-01', capabilities: {} });
  eq(old.result.protocolVersion, '2025-11-25', 'неизвестная версия → последняя поддерживаемая');
  S.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const list = await S.rpc('tools/list', {});
  eq(list.result.tools.map((t) => t.name), TOOLS.map((t) => t.name));
  ok(list.result.tools.every((t) => !('editorOnly' in t) && t.inputSchema.type === 'object' && t.title));
  eq((await S.rpc('nope/nope', {})).error.code, -32601);
  eq((await S.rpc('tools/call', { name: 'nope', arguments: {} })).error.code, -32602);
  eq((await S.rpc('ping', {})).result, {});
  S.proc.stdin.write('{not json\n');
  await sleep(100);
  ok(S.stray.some((m) => m.error?.code === -32700), 'ошибка разбора');
});

await test('mcp: файл проекта — чтение и правки сохраняются в файл', async () => {
  const st = await S.call('get_status');
  eq(st.data.mode, 'file');
  eq(st.data.world.name, 'MCP test');
  eq(st.data.world.size, [120, 100]);
  const cat = await S.call('get_catalog', { lang: 'en' });
  ok(cat.data.presets.some((p) => p.id === 'prefab:gate' && p.prefab === 'Assets/Gate.prefab'), 'префаб из каталога проекта');
  const placed = await S.call('place_objects', { objects: [{ preset: 'house_small', x: 20, z: 30, rotY: 180, name: 'Inn' }, { preset: 'prefab:gate', x: 40, z: 30 }] });
  ok(!placed.isError, JSON.stringify(placed.data));
  eq(placed.data.created.map((c) => c.id), ['house_small_01', 'gate_01']);
  const hill = await S.call('shape_terrain', { polygon: [[70, 40], [100, 40], [100, 70], [70, 70]], level: 15, transition: 'linear', width: 6 });
  eq(hill.data.created, 'contour_01');
  const road = await S.call('draw_path', { points: [[5, 55], [115, 55]], kind: 'road', surface: 'dirt', carve: true });
  eq(road.data.created, 'road_01');
  ok(road.data.carvedCells > 0, 'дорога врезана через холм');
  const bad = await S.call('place_objects', { objects: [{ preset: 'house_small', x: 999, z: 0 }] });
  ok(bad.isError && /outside the map/.test(bad.data), 'ошибка проверки — isError');
  const ext = await S.call('extend_map', { east: 60, south: 40 });
  eq(ext.data.bounds, { minX: 0, minZ: -40, maxX: 180, maxZ: 100 });
  eq((await S.call('get_status')).data.world.size, [180, 140]);
  const far = await S.call('place_objects', { objects: [{ preset: 'tree', x: 170, z: -30 }] });
  ok(!far.isError, 'на новой земле можно строить');
  eq((await S.call('delete_entities', { ids: ['tree_01'] })).data.deleted, ['tree_01']);
  const onlyEditor = await S.call('get_map_image', {});
  ok(onlyEditor.isError && /needs the ProtoLevel editor/.test(onlyEditor.data));

  const saved = deserializeProject(JSON.parse(await readFile(project, 'utf8')));
  eq(saved.objects.map((o) => o.id), ['house_small_01', 'gate_01']);
  eq(saved.objects[1].prefabGuid, 'abc123');
  eq(saved.contours.length, 1);
  eq(saved.terrain.bounds, { minX: 0, minZ: -40, maxX: 180, maxZ: 100 });
  ok(Math.abs(saved.terrain.heightAt(85, 65) - 15) < 0.05, `плато горизонтали в файле: ${saved.terrain.heightAt(85, 65)}`);
  ok(saved.terrain.readRegion(saved.terrain.bounds, { base: true }).base, 'исходный рельеф под горизонталями сохранён');
  ok(saved.paths[0].carved);

  // удаление горизонтали возвращает рельеф
  await S.call('delete_entities', { ids: ['contour_01'] });
  const after = deserializeProject(JSON.parse(await readFile(project, 'utf8')));
  ok(Math.abs(after.terrain.heightAt(85, 65) - 5) < 0.05, 'рельеф восстановлен');
});

await test('mcp: файл изменён снаружи — сервер перечитывает его', async () => {
  const w = deserializeProject(JSON.parse(await readFile(project, 'utf8')));
  w.name = 'Renamed outside';
  w.objects = [];
  await sleep(20);
  await writeFile(project, JSON.stringify(serializeProject(w)));
  const st = await S.call('get_status');
  eq(st.data.world.name, 'Renamed outside');
  eq(st.data.world.counts.objects, 0);
});

await test('mcp: раздача редактора — только файлы редактора, метка для автоподключения', async () => {
  const index = await http(port, '/');
  eq(index.status, 200);
  ok(index.body.includes('<meta name="protolevel-mcp" content="/mcp">'));
  eq(index.headers['cache-control'], 'no-store');
  const js = await http(port, '/js/ai/ops.js');
  eq(js.status, 200);
  ok(js.headers['content-type'].startsWith('text/javascript'));
  eq((await http(port, '/vendor/three/build/three.module.min.js')).status, 200);
  for (const p of ['/package.json', '/internal/ROADMAP.md', '/.git/config', '/mcp/server.mjs', '/js/../package.json', '/js/%2e%2e/package.json', '/tests/unit.html']) {
    eq((await http(port, p)).status, 404, p);
  }
  eq((await http(port, '/', { Host: 'evil.example:' + port })).status, 421, 'чужой Host (DNS rebinding)');
});

await test('mcp: WebSocket — чужие сайты не подключаются', async () => {
  const up = (origin) => http(port, '/mcp', {
    Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', ...(origin ? { Origin: origin } : {}),
  });
  eq((await up('https://evil.example')).status, 403);
  eq((await up('http://localhost.evil.example')).status, 403);
  eq((await up('null')).status, 403);
  const good = await up('http://localhost:5180');
  eq(good.status, 101);
  eq(good.headers['sec-websocket-accept'], 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=', 'RFC 6455');
  eq((await up('https://fionov-a-v.github.io')).status, 101);
});

await test('mcp: вкладка редактора — вызовы идут в неё, ошибки и обрыв связи', async () => {
  const tab1 = await fakeEditor(port, (op, args) => {
    if (op === 'world_info') return { ok: true, result: { name: 'Live world', size: [256, 256] } };
    if (op === 'place_objects') return { ok: true, result: { created: [{ id: 'tree_07' }], echo: args } };
    if (op === 'draw_zone') return { ok: false, opError: true, error: 'Unknown zone kind "x".' };
    if (op === 'get_map_image') return { ok: true, result: { image: 'iVBORw0KGgo=', mimeType: 'image/png', width: 512, height: 512, bounds: { minX: 0, minZ: 0, maxX: 256, maxZ: 256 } } };
    if (op === 'find_entities') return undefined; // не отвечает: вкладку закроют
    return { ok: false, error: 'boom' };
  }, 'Live world');
  eq(tab1.active, true);
  const st = await S.call('get_status');
  eq(st.data.mode, 'editor');
  eq(st.data.world.name, 'Live world');
  ok(/not used while the editor is connected/.test(st.data.note));
  const r = await S.call('place_objects', { objects: [{ preset: 'tree', x: 1, z: 2 }] });
  eq(r.data.created[0].id, 'tree_07');
  eq(r.data.echo.objects[0].preset, 'tree', 'аргументы доходят как есть');
  const z = await S.call('draw_zone', { polygon: [[0, 0], [1, 0], [1, 1]], kind: 'x' });
  ok(z.isError && z.data === 'Unknown zone kind "x".');
  const boom = await S.call('carve_path', { id: 'a' });
  ok(boom.isError && /Editor error: boom/.test(boom.data));
  const img = await S.call('get_map_image', { max_px: 512 });
  eq(img.content[0], { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' });
  ok(/North \(\+Z\) is up/.test(img.content[1].text));

  // вторая вкладка становится активной, первая — в резерве; закрыли вторую — снова первая
  const states = [];
  tab1.ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.type === 'state') states.push(m.active); });
  const tab2 = await fakeEditor(port, () => ({ ok: true, result: { name: 'Tab 2' } }), 'Tab 2');
  eq(tab2.active, true);
  eq((await S.call('get_status')).data.world.name, 'Tab 2');
  await closeWs(tab2.ws);
  await sleep(100);
  eq(states, [false, true]);
  eq((await S.call('get_status')).data.world.name, 'Live world');

  // вкладку закрыли, не ответив
  const pending = S.call('find_entities', {});
  await sleep(150);
  tab1.ws.close();
  const lost = await pending;
  ok(lost.isError && /disconnected before answering/.test(lost.data), JSON.stringify(lost.data));
  await sleep(100);
  eq((await S.call('get_status')).data.mode, 'file', 'без вкладки — снова файл проекта');
});

await test('mcp: порт занят — сервер работает по stdio и объясняет, что делать', async () => {
  const S2 = startServer(['--port', String(port)]);
  await S2.ready;
  await S2.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
  const st = await S2.call('get_status');
  eq(st.data.mode, 'none');
  ok(/port \d+ is used by another program/.test(st.data.howToConnect), st.data.howToConnect);
  await S2.stop();
});

await test('mcp: закрытый stdin завершает сервер', async () => {
  const code = await S.stop();
  eq(code, 0);
});

await rm(dir, { recursive: true, force: true });
console.log(`\nпройдено ${passed}, упало ${failed}`);
process.exit(failed ? 1 : 0);
