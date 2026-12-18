// Режим прогулки (Playtest): пройтись по уровню капсулой игрока от первого или третьего лица (в 2D — вид сверху).
// Физика — в js/playtest.js; здесь камера, управление, панель настроек, HUD и таймер маршрутов.

import * as THREE from 'three';
import { DEFAULT_CHARACTER, PlayWorld, Walker, formatTime, routeLength3D } from '../playtest.js';
import { t as tr } from '../i18n.js';
import { app } from './state.js';
import { $, esc, toast } from './common.js';
import { canvas, orbit, persp, scene, tc, top, vis } from './scene.js';
import { hiddenIds } from './groups.js';
import { select } from './selection.js';
import { setTool, showPanel, updateModeHint } from './tools.js';
import { setTopView, updateOrtho } from './view.js';

const KEY = 'protolevel.playtest.v1';
const FIELDS = ['height', 'walk', 'run', 'jump', 'step', 'maxSlope'];
const LIMITS = { height: [0.5, 5], walk: [0.5, 30], run: [0.5, 50], jump: [0, 10], step: [0, 2], maxSlope: [5, 85] };
const ROUTE_RADIUS = 3; // насколько близко к началу/концу маршрута — «на точке», м

const VIEW_START = '__view'; // старт из центра вида
const settings = { char: { ...DEFAULT_CHARACTER }, view: 1, camDist: 4.5, start: null };
try {
  const s = JSON.parse(localStorage.getItem(KEY) ?? '{}');
  for (const k of FIELDS) if (Number.isFinite(s.char?.[k])) settings.char[k] = s.char[k];
  if (s.view === 3) settings.view = 3;
  if (Number.isFinite(s.camDist)) settings.camDist = s.camDist;
} catch { /* по умолчанию */ }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify({ char: settings.char, view: settings.view, camDist: settings.camDist })); } catch { /* только на сессию */ } };

const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight']);
const keys = new Set();
let jumpPressed = false;
let looking = null; // перетаскивание мышью, если захват указателя недоступен
let hudTimer = 0;
let playerMesh = null;

// ---------- Панель ----------
function startOptions() {
  const spawns = app.world.objects.filter((o) => o.preset === 'spawn_player' || o.preset === 'checkpoint');
  spawns.sort((a, b) => (a.preset === 'spawn_player' ? 0 : 1) - (b.preset === 'spawn_player' ? 0 : 1));
  return [
    ...spawns.map((o) => ({ value: o.id, label: o.name ? `${o.id} · ${o.name}` : o.id })),
    { value: VIEW_START, label: tr('Центр вида') },
  ];
}

function renderStartSelect() {
  const sel = $('#pt-start');
  const opts = startOptions();
  sel.innerHTML = opts.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('');
  sel.value = opts.some((o) => o.value === settings.start) ? settings.start : opts[0].value;
}

function renderFields() {
  for (const el of document.querySelectorAll('[data-pt]')) el.value = settings.char[el.dataset.pt];
  for (const el of document.querySelectorAll('input[name="pt-view"]')) el.checked = +el.value === settings.view;
}

function routes() {
  const hidden = hiddenIds() ?? new Set();
  return app.world.paths.filter((p) => p.kind === 'route' && p.points.length >= 2 && !hidden.has(p.id));
}

function renderRoutes() {
  const list = routes();
  const c = settings.char;
  const done = app.playtest?.results ?? {};
  $('#pt-routes').innerHTML = list.length ? list.map((p) => {
    const len = routeLength3D(app.world.terrain, p.points);
    const res = done[p.id];
    return `<div class="pt-route"><b>${esc(p.id)}</b>${p.name ? ` <span class="muted">${esc(p.name)}</span>` : ''}<br>` +
      `<span class="muted">${tr('{len} м · шагом {walk} · бегом {run}', { len: Math.round(len), walk: formatTime(len / c.walk), run: formatTime(len / c.run) })}</span>` +
      (res != null ? `<br><span class="pt-ok">${tr('Пройден за {t}', { t: formatTime(res) })}</span>` : '') + '</div>';
  }).join('') : `<div class="hint">${tr('Маршрутов нет. Нарисуйте путь вида «Маршрут игрока» — здесь появится время прохождения, а таймер на прогулке включится сам у его начала.')}</div>`;
}

export function renderPlaytestPanel() {
  renderStartSelect();
  renderFields();
  renderRoutes();
}

// ---------- Старт и выход ----------
function startPoint() {
  const id = $('#pt-start').value;
  const o = id !== VIEW_START && app.world.objects.find((x) => x.id === id);
  if (o) return { x: o.pos[0], z: o.pos[2], y: o.pos[1], yaw: (o.rotY || 0) * Math.PI / 180 };
  if (app.mode2d || app.topView) return { x: top.cx, z: top.cz, yaw: 0 };
  const d = new THREE.Vector3();
  persp.getWorldDirection(d);
  return { x: orbit.target.x, z: -orbit.target.z, yaw: Math.atan2(d.x, -d.z) };
}

// Сфера старта попадает прямо в камеру. Восстанавливаем только то, что скрыли сами.
function updateStartMarker(p, id) {
  if (p.hiddenMarker) p.hiddenMarker.visible = true;
  const marker = id && id !== VIEW_START && !app.mode2d && vis.get(id);
  p.hiddenMarker = marker?.visible ? marker : null;
  if (p.hiddenMarker) p.hiddenMarker.visible = false;
}

export function startPlaytest() {
  if (app.playtest) return;
  if (app.draft) setTool('select');
  select(null);
  setTool('select', { panel: 'playtest' });
  renderPlaytestPanel();
  const w = app.world;
  const pw = new PlayWorld({ terrain: w.terrain, objects: w.objects, walls: w.walls, scatter: w.scatter, hiddenIds: hiddenIds() ?? new Set() });
  const sp = startPoint();
  const walker = new Walker(pw, settings.char, sp);
  app.playtest = {
    walker, start: sp, t: 0, results: {}, route: null, facing2d: sp.yaw,
    saved: {
      topView: app.topView, near: persp.near, pos: persp.position.clone(), target: orbit.target.clone(),
      top: { ...top },
    },
  };
  updateStartMarker(app.playtest, $('#pt-start').value);
  if (app.topView && !app.mode2d) setTopView(false);
  orbit.enabled = false;
  tc.detach();
  tc.enabled = false; // не перехватывает указатель, пока гуляем
  persp.near = 0.05;
  persp.updateProjectionMatrix();
  if (!app.mode2d) {
    const c = settings.char;
    playerMesh = new THREE.Mesh(
      new THREE.CapsuleGeometry(c.radius, Math.max(0.1, c.height - 2 * c.radius), 4, 12),
      new THREE.MeshStandardMaterial({ color: 0x3ccf6a, roughness: 0.6 }),
    );
    scene.add(playerMesh);
  }
  document.body.classList.add('playtest');
  $('#btn-play').textContent = tr('■ Стоп');
  $('#pt-hud').hidden = false;
  updateModeHint();
  document.activeElement?.blur?.(); // иначе Пробел нажмёт кнопку «Прогулка» ещё раз
}

export function stopPlaytest() {
  const p = app.playtest;
  if (!p) return;
  if (document.pointerLockElement) document.exitPointerLock?.();
  keys.clear();
  looking = null;
  app.playtest = null;
  updateStartMarker(p);
  if (playerMesh) { scene.remove(playerMesh); playerMesh.geometry.dispose(); playerMesh.material.dispose(); playerMesh = null; }
  tc.enabled = true;
  persp.near = p.saved.near;
  persp.updateProjectionMatrix();
  persp.position.copy(p.saved.pos);
  orbit.target.copy(p.saved.target);
  Object.assign(top, p.saved.top);
  if (!app.mode2d) { orbit.enabled = !app.topView; persp.lookAt(orbit.target); }
  if (p.saved.topView && !app.topView) setTopView(true);
  document.body.classList.remove('playtest');
  $('#btn-play').textContent = tr('▶ Прогулка');
  $('#pt-hud').hidden = true;
  $('#pt-cross').hidden = true;
  setTool('select');
  updateModeHint();
}

function restart() {
  const p = app.playtest;
  p.start = startPoint();
  updateStartMarker(p, $('#pt-start').value);
  p.walker.reset(p.start.x, p.start.z, p.start.yaw, p.start.y);
  p.facing2d = p.start.yaw;
  p.t = 0;
  p.route = null;
}

// ---------- Кадр ----------
export function updatePlaytest(dt) {
  const p = app.playtest;
  if (!p) return;
  const w = p.walker;
  const k = (...codes) => codes.some((c) => keys.has(c));
  const fwd = (k('KeyW', 'ArrowUp') ? 1 : 0) - (k('KeyS', 'ArrowDown') ? 1 : 0);
  const right = (k('KeyD', 'ArrowRight') ? 1 : 0) - (k('KeyA', 'ArrowLeft') ? 1 : 0);
  const run = k('ShiftLeft', 'ShiftRight');
  if (app.mode2d) {
    // вид сверху: W — на север, D — на восток; игрок смотрит туда, куда идёт
    if (fwd || right) p.facing2d = Math.atan2(right, fwd);
    w.yaw = p.facing2d;
    w.step(dt, { fwd: fwd || right ? Math.min(1, Math.hypot(fwd, right)) : 0, run, jump: jumpPressed });
  } else {
    w.step(dt, { fwd, right, run, jump: jumpPressed });
  }
  jumpPressed = false;
  p.t += dt;
  updateRouteTimer(p);
  placeCamera(w);
  hudTimer -= dt;
  if (hudTimer <= 0) { hudTimer = 0.1; renderHud(p); }
}

function placeCamera(w) {
  const c = w.c;
  if (app.mode2d) { top.cx = w.x; top.cz = w.z; updateOrtho(); return; }
  const cp = Math.cos(w.pitch);
  const dir = new THREE.Vector3(Math.sin(w.yaw) * cp, Math.sin(w.pitch), -Math.cos(w.yaw) * cp);
  if (settings.view === 1) {
    const eye = new THREE.Vector3(w.x, w.y + c.height * 0.93, -w.z);
    persp.position.copy(eye);
    persp.lookAt(eye.clone().add(dir));
  } else {
    const target = new THREE.Vector3(w.x, w.y + c.height * 0.85, -w.z);
    const cam = target.clone().addScaledVector(dir, -settings.camDist);
    const g = app.world.terrain.heightAt(cam.x, -cam.z) + 0.3;
    if (cam.y < g) cam.y = g;
    persp.position.copy(cam);
    persp.lookAt(target);
  }
  if (playerMesh) {
    playerMesh.visible = settings.view === 3;
    playerMesh.position.set(w.x, w.y + c.height / 2, -w.z);
  }
  $('#pt-cross').hidden = settings.view !== 1;
}

function updateRouteTimer(p) {
  const w = p.walker;
  const near = (pt) => Math.hypot(w.x - pt[0], w.z - pt[1]) < ROUTE_RADIUS;
  if (p.route) {
    const r = app.world.paths.find((x) => x.id === p.route.id);
    if (!r) { p.route = null; return; }
    if (near(r.points[r.points.length - 1]) && p.route.left) {
      const time = p.t - p.route.t0;
      p.results[r.id] = time;
      p.route = null;
      toast(tr('{id} пройден за {t}', { id: r.id, t: formatTime(time) }), false, true);
      renderRoutes();
      return;
    }
    if (near(r.points[0])) { p.route.t0 = p.t; p.route.left = false; } else p.route.left = true;
    return;
  }
  for (const r of routes()) if (near(r.points[0])) { p.route = { id: r.id, t0: p.t, left: false }; break; }
}

function renderHud(p) {
  const w = p.walker;
  const lines = [tr('{speed} м/с · пройдено {dist} м · {time}', { speed: w.speed.toFixed(1), dist: Math.round(w.dist), time: formatTime(p.t) }) +
    (w.inWater ? tr(' · в воде (скорость ×0.5)') : '') + (!w.onGround ? tr(' · в воздухе') : '')];
  const l = w.probeLedge();
  if (l) {
    lines.push(`<span class="${l.reachable ? 'pt-ok' : 'pt-bad'}">` + (l.reachable
      ? tr('Впереди уступ {h} м — допрыгнешь', { h: l.height.toFixed(1) })
      : tr('Впереди уступ {h} м — не допрыгнешь (прыжок {j} м)', { h: l.height.toFixed(1), j: w.c.jump })) + '</span>');
  }
  if (p.route) {
    lines.push(p.route.left ? tr('{id}: идёт {t}', { id: p.route.id, t: formatTime(p.t - p.route.t0) }) : tr('{id}: старт — отойдите от начала маршрута', { id: p.route.id }));
  }
  $('#pt-hud').innerHTML = lines.join('<br>');
}

// ---------- Управление ----------
window.addEventListener('keydown', (e) => {
  if (!app.playtest || e.target.closest?.('input, textarea, select')) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  switch (e.code) {
    case 'Escape':
      if (!document.pointerLockElement) stopPlaytest();
      break;
    case 'Space': if (!e.repeat) jumpPressed = true; break;
    case 'KeyC':
      if (app.mode2d) break;
      settings.view = settings.view === 1 ? 3 : 1;
      save(); renderFields();
      break;
    case 'KeyR': restart(); break;
    default:
      if (!MOVE_KEYS.has(e.code)) return; // F5, F12 и прочее — браузеру
      keys.add(e.code);
  }
  e.preventDefault();
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());

canvas.addEventListener('pointerdown', (e) => {
  if (!app.playtest || app.mode2d || e.button !== 0) return;
  try {
    const r = canvas.requestPointerLock?.();
    r?.catch?.(() => {});
  } catch { /* без захвата — обзор перетаскиванием */ }
  looking = { x: e.clientX, y: e.clientY };
});
window.addEventListener('pointerup', () => { looking = null; });
window.addEventListener('pointermove', (e) => {
  const p = app.playtest;
  if (!p || app.mode2d) return;
  let dx, dy;
  if (document.pointerLockElement === canvas) { dx = e.movementX; dy = e.movementY; }
  else if (looking) { dx = e.clientX - looking.x; dy = e.clientY - looking.y; looking = { x: e.clientX, y: e.clientY }; }
  else return;
  const w = p.walker;
  w.yaw += dx * 0.0025;
  w.pitch = Math.max(-1.4, Math.min(1.4, w.pitch - dy * 0.0025));
});
canvas.addEventListener('wheel', (e) => {
  if (!app.playtest || app.mode2d || settings.view !== 3) return;
  e.preventDefault();
  settings.camDist = Math.min(15, Math.max(1.5, settings.camDist * (e.deltaY > 0 ? 1.12 : 1 / 1.12)));
  save();
}, { passive: false });

// ---------- Панель: обработчики ----------
$('#btn-play').addEventListener('click', () => (app.playtest ? stopPlaytest() : startPlaytest()));
$('#pt-stop').addEventListener('click', stopPlaytest);
$('#pt-restart').addEventListener('click', () => { if (app.playtest) restart(); });
$('#pt-start').addEventListener('change', (e) => { settings.start = e.target.value; if (app.playtest) restart(); });
for (const el of document.querySelectorAll('input[name="pt-view"]')) {
  el.addEventListener('change', () => { if (el.checked) { settings.view = +el.value; save(); } });
}
for (const el of document.querySelectorAll('[data-pt]')) {
  el.addEventListener('change', () => {
    const k = el.dataset.pt, [lo, hi] = LIMITS[k];
    const v = parseFloat(el.value);
    if (Number.isFinite(v)) settings.char[k] = Math.min(hi, Math.max(lo, v));
    el.value = settings.char[k];
    if (app.playtest) Object.assign(app.playtest.walker.c, settings.char);
    save();
    renderRoutes();
  });
}

/** Игрок на 2D-виде: круг по размеру капсулы и направление взгляда. */
export function drawPlaytest2D(ctx, X, Y, kv) {
  const p = app.playtest;
  if (!p) return;
  const w = p.walker;
  const r = Math.max(5, w.c.radius * kv);
  const x = X(w.x), y = Y(w.z);
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = '#3ccf6a'; ctx.fill();
  ctx.strokeStyle = '#0d2a16'; ctx.lineWidth = 2; ctx.stroke();
  ctx.beginPath(); ctx.moveTo(x, y);
  ctx.lineTo(x + Math.sin(w.yaw) * r * 2.2, y - Math.cos(w.yaw) * r * 2.2);
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5; ctx.stroke();
}
