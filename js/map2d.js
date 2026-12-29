import { layersOf, PRESET_BY_ID, WALL_BY_ID, ZONE_BY_ID, PATH_BY_ID, SURFACE_BY_ID, pathColor } from './catalog.js';
import { segmentsOf, labelPoint } from './geom.js';
import { sampleBand, traceBand } from './rivers.js';
import { t as tr } from './i18n.js';

// Карта сверху (Canvas 2D, без WebGL): отмывка рельефа, изолинии, зоны, дороги, стены, пути,
// объекты с подписями ID, заметки, сетка с координатами, компас, масштаб.
// Север — вверху. Её удобно показывать vision-моделям и людям.

const hexRgb = (h) => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
// цвета слоёв окраски — у каждого мира свои (свои слои после встроенных)
const layerRgb = (t) => layersOf(t).map((l) => hexRgb(l.color));

export function renderTopdown(world, { maxPx = 2048 } = {}) {
  const t = world.terrain;
  const b = t.bounds;
  const SX = t.sizeX, SZ = t.sizeZ;
  const k = Math.min(8, maxPx / Math.max(SX, SZ)); // пикселей на метр
  const mapW = Math.round(SX * k), mapH = Math.round(SZ * k);
  const mapPx = Math.max(mapW, mapH);
  const M = 48;                         // поля под подписи координат
  const LEG = 300;                      // колонка легенды справа
  const cv = document.createElement('canvas');
  cv.width = mapW + M * 2 + LEG;
  cv.height = Math.max(mapH + M * 2, 760);
  const ctx = cv.getContext('2d');
  const fs = Math.max(11, Math.round(mapPx / 150));
  const X = (x) => M + (x - b.minX) * k;
  const Y = (z) => M + (b.maxZ - z) * k;

  ctx.fillStyle = '#1d2026';
  ctx.fillRect(0, 0, cv.width, cv.height);

  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(shadeTerrain(t), M, M, mapW, mapH);
  const st = t.stats();
  const step = drawContours(ctx, t, X, Y);

  // --- сетка и координаты ---
  const span = Math.max(SX, SZ);
  const minor = span <= 160 ? 10 : span <= 600 ? 20 : 50, majorStep = span <= 160 ? 50 : span <= 600 ? 100 : 250;
  ctx.font = `${fs}px system-ui, sans-serif`;
  const gridLine = (v, vertical) => {
    const isMajor = Math.abs(v % majorStep) < 1e-6;
    ctx.strokeStyle = isMajor ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (vertical) { ctx.moveTo(X(v), Y(b.minZ)); ctx.lineTo(X(v), Y(b.maxZ)); }
    else { ctx.moveTo(X(b.minX), Y(v)); ctx.lineTo(X(b.maxX), Y(v)); }
    ctx.stroke();
    if (!(isMajor || minor * k > fs * 4)) return;
    ctx.fillStyle = '#c9ced8';
    if (vertical) {
      ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillText(`x${v}`, X(v), Y(b.minZ) + 6);
      ctx.textBaseline = 'bottom'; ctx.fillText(`x${v}`, X(v), Y(b.maxZ) - 6);
    } else {
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.fillText(`z${v}`, X(b.minX) - 5, Y(v));
      ctx.textAlign = 'left'; ctx.fillText(`z${v}`, X(b.maxX) + 5, Y(v));
    }
  };
  for (let v = Math.ceil(b.minX / minor) * minor; v <= b.maxX + 1e-6; v += minor) gridLine(v, true);
  for (let v = Math.ceil(b.minZ / minor) * minor; v <= b.maxZ + 1e-6; v += minor) gridLine(v, false);

  ctx.save();
  ctx.beginPath(); ctx.rect(M, M, mapW, mapH); ctx.clip();
  drawEntities(ctx, world, { X, Y, k, fs });
  ctx.restore();

  // --- рамка, компас, масштаб ---
  ctx.strokeStyle = '#c9ced8'; ctx.lineWidth = 1.5;
  ctx.strokeRect(M, M, mapW, mapH);

  const lx = M * 2 + mapW + 8;
  let ly = M;
  ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.fillStyle = '#fff'; ctx.font = `600 ${fs + 6}px system-ui, sans-serif`;
  ctx.fillText(world.name, lx, ly); ly += fs + 14;
  ctx.font = `${fs}px system-ui, sans-serif`; ctx.fillStyle = '#c9ced8';
  ctx.fillText(tr('{sx}×{sz} м, высоты {min}–{max} м', { sx: SX, sz: SZ, min: st.min.toFixed(0), max: st.max.toFixed(0) }), lx, ly); ly += fs + 6;
  ctx.fillText(tr('изолинии через {step} м', { step }), lx, ly); ly += fs + 18;

  // компас
  const ccx = lx + 30, ccy = ly + 30;
  ctx.strokeStyle = '#c9ced8'; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc(ccx, ccy, 26, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = '#ff6b5e';
  ctx.beginPath(); ctx.moveTo(ccx, ccy - 22); ctx.lineTo(ccx - 8, ccy + 6); ctx.lineTo(ccx + 8, ccy + 6); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.font = `600 ${fs}px system-ui, sans-serif`;
  ctx.fillText(tr('С (+Z)'), ccx + 34, ccy - 22);
  ctx.font = `${fs - 1}px system-ui, sans-serif`; ctx.fillStyle = '#c9ced8';
  ctx.fillText(tr('В = +X'), ccx + 34, ccy);
  ly += 72;

  // масштаб
  const sb = [10, 20, 50, 100].find((v) => v * k >= 80) ?? 100;
  ctx.fillStyle = '#fff';
  ctx.fillRect(lx, ly, sb * k, 5);
  ctx.fillText(tr('{n} м', { n: sb }), lx, ly + 9);
  ly += fs + 26;

  // легенда
  const legend = (color, text, kind = 'box') => {
    ctx.fillStyle = color; ctx.strokeStyle = color;
    if (kind === 'line') { ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(lx, ly + fs / 2); ctx.lineTo(lx + 22, ly + fs / 2); ctx.stroke(); }
    else ctx.fillRect(lx, ly + 1, 22, fs - 2);
    ctx.fillStyle = '#dfe3ea'; ctx.fillText(text, lx + 30, ly);
    ly += fs + 6;
  };
  ctx.font = `600 ${fs}px system-ui, sans-serif`; ctx.fillStyle = '#fff';
  ctx.fillText(tr('Поверхность'), lx, ly); ly += fs + 8;
  ctx.font = `${fs - 1}px system-ui, sans-serif`;
  const counts = t.layerCounts();
  for (const l of layersOf(t)) if (counts[l.index]) legend(l.color, `${l.char}  ${l.label} (${l.id})`);
  const section = (title, items) => {
    if (!items.length) return;
    ly += 8;
    ctx.font = `600 ${fs}px system-ui, sans-serif`; ctx.fillStyle = '#fff';
    ctx.fillText(title, lx, ly); ly += fs + 8;
    ctx.font = `${fs - 1}px system-ui, sans-serif`;
    for (const it of items) legend(...it);
  };
  section(tr('Стены'), [...new Set(world.walls.map((w) => w.type))].map((id) => [WALL_BY_ID[id].color, WALL_BY_ID[id].label + ` (${id})`, 'line']));
  section(tr('Зоны'), [...new Set(world.zones.map((z) => z.kind))].map((id) => [ZONE_BY_ID[id].color, ZONE_BY_ID[id].label + ` (${id})`]));
  section(tr('Пути'), [...new Set(world.paths.map((p) => (p.kind === 'road' ? `road:${p.surface}` : p.kind)))].map((key) => {
    const [id, surf] = key.split(':');
    if (surf) return [SURFACE_BY_ID[surf].color, tr('Дорога: {s} ({id})', { s: SURFACE_BY_ID[surf].label.toLowerCase(), id: surf }), 'line'];
    return [PATH_BY_ID[id].color, PATH_BY_ID[id].label + ` (${id})`, 'line'];
  }));
  section(tr('Разброс (scatter.json)'), Object.entries(world.scatter ?? {}).filter(([id, l]) => PRESET_BY_ID[id] && l.length)
    .map(([id, l]) => [PRESET_BY_ID[id].color, `${PRESET_BY_ID[id].label} × ${l.length}`]));
  const presetsUsed = [...new Set(world.objects.map((o) => o.preset))].filter((id) => PRESET_BY_ID[id]);
  section(tr('Объекты'), presetsUsed.slice(0, 18).map((id) => [PRESET_BY_ID[id].color, `${PRESET_BY_ID[id].label} (${id})`]));
  if (world.notes.length) {
    ly += 8;
    ctx.font = `600 ${fs}px system-ui, sans-serif`; ctx.fillStyle = '#fff';
    ctx.fillText(tr('Заметки'), lx, ly); ly += fs + 8;
    ctx.font = `${fs - 1}px system-ui, sans-serif`;
    for (const n of world.notes) {
      if (ly > cv.height - fs * 3) break;
      ly = wrapText(ctx, `${n.id}: ${n.text || '—'}`, lx, ly, LEG - 20, fs + 3, 3) + 4;
    }
  }
  return cv;
}

function wrapText(ctx, text, x, y, maxW, lh, maxLines) {
  ctx.fillStyle = '#dfe3ea';
  const words = text.split(/\s+/);
  let line = '', n = 0;
  for (const w of words) {
    const test = line ? line + ' ' + w : w;
    if (ctx.measureText(test).width > maxW && line) {
      ctx.fillText(line, x, y); y += lh; line = w;
      if (++n >= maxLines - 1) { line += ' …'; break; }
    } else line = test;
  }
  if (line) { ctx.fillText(line, x, y); y += lh; }
  return y;
}

/** Отмывка рельефа: canvas resX × resZ (строка 0 — север), цвет слоя × освещение с северо-запада. */
export function shadeTerrain(t, region = null) {
  const g = region ?? t.readRegion(t.bounds, { step: t.cell }), resX = g.w, resZ = g.h, H = g.heights;
  const small = document.createElement('canvas');
  small.width = resX; small.height = resZ;
  const sctx = small.getContext('2d');
  const LAYER_RGB = layerRgb(t);
  const img = sctx.createImageData(resX, resZ);
  const L = [-0.6, 0.75, 0.6]; // свет с северо-запада, сверху (x восток, y вверх, z север)
  const ll = Math.hypot(...L);
  for (let iz = 0; iz < resZ; iz++) {
    for (let ix = 0; ix < resX; ix++) {
      const i = iz * resX + ix;
      const xw = Math.max(ix - 1, 0), xe = Math.min(ix + 1, resX - 1);
      const zs = Math.max(iz - 1, 0), zn = Math.min(iz + 1, resZ - 1);
      const dx = (H[iz * resX + xe] - H[iz * resX + xw]) / ((xe - xw) * g.cell);
      const dz = (H[zn * resX + ix] - H[zs * resX + ix]) / ((zn - zs) * g.cell);
      const nl = Math.hypot(dx, 1, dz);
      const dot = (-dx * L[0] + L[1] - dz * L[2]) / (nl * ll);
      const shade = 0.55 + 0.6 * Math.max(0, dot);
      const c = LAYER_RGB[g.splat[i]] ?? LAYER_RGB[0];
      const o = ((resZ - 1 - iz) * resX + ix) * 4; // строка 0 изображения = север
      img.data[o] = Math.min(255, c[0] * shade);
      img.data[o + 1] = Math.min(255, c[1] * shade);
      img.data[o + 2] = Math.min(255, c[2] * shade);
      img.data[o + 3] = 255;
    }
  }
  sctx.putImageData(img, 0, 0);
  return small;
}

/** Изолинии (marching squares) в координатах X(x), Y(z). Возвращает шаг изолиний, м. */
export function drawContours(ctx, t, X, Y, { alpha = 1, step: fixed = null } = {}) {
  const b = t.bounds, g = t.readRegion(b, { step: t.cell }), resX = g.w, resZ = g.h, H = g.heights;
  const st = t.stats();
  const range = st.max - st.min;
  const step = fixed ?? (range > 120 ? 20 : range > 50 ? 10 : range > 12 ? 5 : range > 4 ? 2 : 1);
  if (range > 0.5) {
    for (let lv = Math.ceil(st.min / step) * step; lv <= st.max; lv += step) {
      const major = lv % (step * 5) === 0;
      ctx.strokeStyle = major ? `rgba(40,25,10,${0.55 * alpha})` : `rgba(40,25,10,${0.28 * alpha})`;
      ctx.lineWidth = major ? 1.6 : 0.9;
      ctx.beginPath();
      for (let iz = 0; iz < resZ - 1; iz++) {
        for (let ix = 0; ix < resX - 1; ix++) {
          const a = H[iz * resX + ix], bb = H[iz * resX + ix + 1], c = H[(iz + 1) * resX + ix + 1], d = H[(iz + 1) * resX + ix];
          const pts = [];
          const edge = (h1, h2, x1, z1, x2, z2) => {
            if ((h1 < lv) !== (h2 < lv)) { const f = (lv - h1) / (h2 - h1); pts.push([x1 + (x2 - x1) * f, z1 + (z2 - z1) * f]); }
          };
          edge(a, bb, ix, iz, ix + 1, iz);
          edge(bb, c, ix + 1, iz, ix + 1, iz + 1);
          edge(c, d, ix + 1, iz + 1, ix, iz + 1);
          edge(d, a, ix, iz + 1, ix, iz);
          for (let p = 0; p + 1 < pts.length; p += 2) {
            ctx.moveTo(X(b.minX + pts[p][0] * g.cell), Y(b.minZ + pts[p][1] * g.cell));
            ctx.lineTo(X(b.minX + pts[p + 1][0] * g.cell), Y(b.minZ + pts[p + 1][1] * g.cell));
          }
        }
      }
      ctx.stroke();
    }
  }
  return step;
}

const inView = (v, x, z, pad) => !v || (x + pad >= v.x0 && x - pad <= v.x1 && z + pad >= v.z0 && z - pad <= v.z1);

/** Разброс кругами. С view экземпляры в пару пикселей рисуются квадратами той же площади — это заметно быстрее. */
export function drawScatter(ctx, world, { X, Y, k, view = null }) {
  for (const [id, list] of Object.entries(world.scatter ?? {})) {
    const p = PRESET_BY_ID[id];
    if (!p) continue;
    ctx.fillStyle = p.color;
    ctx.strokeStyle = 'rgba(0,0,0,0.45)';
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.85;
    for (const [x, z, , sc] of list) {
      const r = Math.max(1.5, (p.size[0] * sc * k) / 2);
      if (!inView(view, x, z, r / k)) continue;
      if (view && r < 2) { const a = r * 1.77; ctx.fillRect(X(x) - a / 2, Y(z) - a / 2, a, a); continue; }
      ctx.beginPath(); ctx.arc(X(x), Y(z), r, 0, Math.PI * 2); ctx.fill();
      if (r > 3) ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
}

/**
 * Зоны, дороги, стены, пути, разброс, объекты, подписи и заметки в координатах X(x), Y(z); k — пикселей на метр.
 * opts.labels = false — без подписей (в живом 2D-виде их рисует DOM), opts.hidden — Set скрытых id.
 * opts.view = { x0, x1, z0, z1 } — видимая часть карты (живой вид, миникарта): объекты и разброс за ней пропускаются.
 * opts.scatter — рисовать ли разброс; функция — нарисует его сама (живой вид берёт готовый слой).
 */
export function drawEntities(ctx, world, { X, Y, k, fs = 12, labels = true, hidden = null, scatter = true, view = null }) {
  const shown = (e) => !hidden || !hidden.has(e.id);
  const zones = world.zones.filter(shown), walls = world.walls.filter(shown), paths = world.paths.filter(shown);
  const objects = world.objects.filter(shown), notes = world.notes.filter(shown);
  const trace = (pts, close) => {
    ctx.beginPath();
    pts.forEach(([x, z], i) => (i ? ctx.lineTo(X(x), Y(z)) : ctx.moveTo(X(x), Y(z))));
    if (close) ctx.closePath();
  };
  const tag = (text, x, y, { color = '#fff', bg = 'rgba(15,17,21,0.78)', size = fs, bold = false } = {}) => {
    ctx.font = `${bold ? '600 ' : ''}${size}px ui-monospace, monospace`;
    const w = ctx.measureText(text).width;
    ctx.fillStyle = bg;
    ctx.fillRect(x - w / 2 - 3, y - size - 4, w + 6, size + 5);
    ctx.fillStyle = color;
    ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    ctx.fillText(text, x, y - 1);
  };
  const arrowHead = (x1, y1, x2, y2, size, color) => {
    const a = Math.atan2(y2 - y1, x2 - x1);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - size * Math.cos(a - 0.45), y2 - size * Math.sin(a - 0.45));
    ctx.lineTo(x2 - size * Math.cos(a + 0.45), y2 - size * Math.sin(a + 0.45));
    ctx.closePath();
    ctx.fill();
  };

  // --- зоны ---
  for (const zn of zones) {
    if (zn.polygon.length < 3) continue;
    const c = ZONE_BY_ID[zn.kind]?.color ?? '#fff';
    trace(zn.polygon, true);
    ctx.globalAlpha = zn.kind === 'area' ? 0.1 : 0.22;
    ctx.fillStyle = c; ctx.fill();
    ctx.globalAlpha = 0.95;
    ctx.setLineDash([8, 5]); ctx.lineWidth = 2; ctx.strokeStyle = c; ctx.stroke();
    ctx.setLineDash([]); ctx.globalAlpha = 1;
  }

  // --- дороги и реки (полосы) ---
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const p of paths) {
    const kd = PATH_BY_ID[p.kind];
    if (!kd?.width || p.points.length < 2) continue;
    ctx.globalAlpha = p.kind === 'ditch' ? 0.28 : 0.92;
    if (p.widths) {
      // река разной ширины: полоса, а не линия одной толщины
      traceBand(ctx, sampleBand(p.points, p.widths, p.closed, Math.max(0.5, 2 / k)), ([x, z]) => [X(x), Y(z)], k, 2);
      ctx.fillStyle = pathColor(p);
      ctx.fill();
    } else {
      trace(p.points, p.closed);
      ctx.strokeStyle = pathColor(p);
      ctx.lineWidth = Math.max(2, (p.width || kd.width) * k);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  // --- стены ---
  for (const w of walls) {
    if (w.points.length < 2) continue;
    const td = WALL_BY_ID[w.type];
    trace(w.points, w.closed);
    ctx.lineCap = 'butt';
    const minW = { wall: 7, half_wall: 6, fence: 3, cliff: 9, boundary: 3 }[w.type] ?? 5;
    ctx.lineWidth = Math.max(minW, w.thickness * k);
    ctx.strokeStyle = '#15171b';
    ctx.lineWidth += 4; ctx.stroke(); ctx.lineWidth -= 4;
    ctx.strokeStyle = td?.color ?? '#bbb';
    if (w.type === 'half_wall') ctx.setLineDash([6, 4]);
    if (w.type === 'boundary') ctx.setLineDash([2, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // --- пути со стрелками ---
  for (const p of paths) {
    const kd = PATH_BY_ID[p.kind];
    if (!kd || p.points.length < 2) continue;
    const lw = kd.width ? 2 : 3;
    if (!kd.width) {
      trace(p.points, p.closed);
      ctx.strokeStyle = '#111'; ctx.lineWidth = lw + 2; ctx.stroke();
      ctx.strokeStyle = kd.color; ctx.lineWidth = lw; ctx.stroke();
    }
    if (kd.arrows) {
      const segs = segmentsOf(p.points, p.closed);
      segs.forEach(([a, b], i) => {
        const x1 = X(a[0]), y1 = Y(a[1]), x2 = X(b[0]), y2 = Y(b[1]);
        const len = Math.hypot(x2 - x1, y2 - y1);
        if (len < 10) return;
        const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
        const ac = kd.width ? '#cfe6ff' : kd.color;
        if (len > 40 || !(i === segs.length - 1 && !p.closed)) arrowHead(x1, y1, mx + (x2 - x1) / len * 8, my + (y2 - y1) / len * 8, 15, ac);
        if (i === segs.length - 1 && !p.closed) arrowHead(x1, y1, x2, y2, 20, ac);
      });
    }
  }

  // --- разброс: кроны деревьев, кусты, камни ---
  if (typeof scatter === 'function') scatter();
  else if (scatter) drawScatter(ctx, world, { X, Y, k, view });

  // --- объекты ---
  const labelled = [];
  for (const o of objects) {
    if (!inView(view, o.pos[0], o.pos[2], Math.hypot(o.size[0], o.size[2]) + 20 / k)) continue;
    const p = PRESET_BY_ID[o.preset];
    const cx = X(o.pos[0]), cy = Y(o.pos[2]);
    const a = o.rotY * Math.PI / 180;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(a); // экран: y вниз; поворот по часовой = поворот на восток
    const w = Math.max(4, o.size[0] * k), d = Math.max(4, o.size[2] * k);
    ctx.fillStyle = p?.color ?? '#f0f';
    ctx.strokeStyle = '#111'; ctx.lineWidth = 1.5;
    const round = ['cylinder', 'tree', 'pine', 'bush', 'rock', 'tower', 'lamp'].includes(p?.shape);
    const marker = o.kind === 'gameplay';
    if (round) { ctx.beginPath(); ctx.ellipse(0, 0, w / 2, d / 2, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
    else if (marker) {
      const r = Math.max(7, Math.max(w, d) / 2);
      ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#111';
      ctx.beginPath(); ctx.moveTo(0, -r - 6); ctx.lineTo(-5, -r + 2); ctx.lineTo(5, -r + 2); ctx.closePath(); ctx.fill();
    } else {
      ctx.fillRect(-w / 2, -d / 2, w, d); ctx.strokeRect(-w / 2, -d / 2, w, d);
      // лицевая сторона (+Z) — к верху до поворота
      ctx.strokeStyle = '#111'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(-w / 4, -d / 2); ctx.lineTo(w / 4, -d / 2); ctx.stroke();
      if (p?.shape === 'ramp' || p?.shape === 'stairs') {
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(0, d / 2 - 3); ctx.lineTo(0, -d / 2 + 4); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(-4, -d / 2 + 9); ctx.lineTo(0, -d / 2 + 3); ctx.lineTo(4, -d / 2 + 9); ctx.stroke();
      }
    }
    ctx.restore();
    const important = !['vegetation', 'rock'].includes(o.kind) || o.name || o.note;
    if (important) labelled.push({ text: o.id, x: cx, y: cy - Math.max(8, o.size[2] * k / 2) - 2 });
  }

  if (!labels) { drawNotePins(ctx, notes, X, Y); return; }
  // --- подписи: стены, пути, зоны, объекты ---
  for (const zn of zones) {
    if (zn.polygon.length < 3) continue;
    const [x, z] = labelPoint(zn.polygon);
    tag(zn.name ? `${zn.id} · ${zn.name}` : zn.id, X(x), Y(z), { color: ZONE_BY_ID[zn.kind]?.color, bold: true, size: fs + 1 });
  }
  // подпись линии — у середины самого длинного сегмента, сдвинута в сторону от линии
  for (const w of [...walls, ...paths]) {
    if (w.points.length < 2) continue;
    let best = null, bl = -1;
    for (const [a, b] of segmentsOf(w.points, w.closed)) {
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (l > bl) { bl = l; best = [a, b]; }
    }
    const [a, b] = best;
    const sx = X(b[0]) - X(a[0]), sy = Y(b[1]) - Y(a[1]);
    const sl = Math.hypot(sx, sy) || 1;
    let nx = -sy / sl, ny = sx / sl;
    if (ny > 0) { nx = -nx; ny = -ny; } // сдвиг вверх/в сторону
    const off = 10 + ((w.width || 0) * k) / 2;
    tag(w.id, (X(a[0]) + X(b[0])) / 2 + nx * off, (Y(a[1]) + Y(b[1])) / 2 + ny * off, { size: fs - 1 });
  }
  for (const l of labelled) tag(l.text, l.x, l.y);

  // --- заметки ---
  const byId = new Map();
  for (const key of ['objects', 'walls', 'zones', 'paths']) for (const e of world[key]) byId.set(e.id, e);
  for (const n of notes) {
    const x = X(n.pos[0]), y = Y(n.pos[2]);
    ctx.fillStyle = '#ffd84a'; ctx.strokeStyle = '#111'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    tag(n.id, x, y - 8, { color: '#111', bg: '#ffd84a', size: fs - 1, bold: true });
  }
}

function drawNotePins(ctx, notes, X, Y) {
  for (const n of notes) {
    ctx.fillStyle = '#ffd84a'; ctx.strokeStyle = '#111'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(X(n.pos[0]), Y(n.pos[2]), 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
}
