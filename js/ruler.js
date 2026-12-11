import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { t as tr, tn } from './i18n.js';

// Линейка (инструмент M): ломаная по земле. На каждом отрезке — длина, азимут, перепад высот и уклон;
// в вершинах — угол между отрезками. Ничего не сохраняет в мир.

const SHORT_DIRS = ['С', 'СВ', 'В', 'ЮВ', 'Ю', 'ЮЗ', 'З', 'СЗ']; // i18n-key
const DEG = 180 / Math.PI;
const r1 = (v) => Math.round(v * 10) / 10;

/** Азимут от севера по часовой, градусы 0…360. */
export function azimuth(dx, dz) { return ((Math.atan2(dx, dz) * DEG) % 360 + 360) % 360; }

/** Длина по поверхности рельефа (выборка через ~1 м). */
function surfaceLength(terrain, a, b) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const n = Math.max(1, Math.ceil(len / Math.max(0.5, terrain.cell)));
  let s = 0, ph = terrain.heightAt(a[0], a[1]);
  for (let i = 1; i <= n; i++) {
    const x = a[0] + (b[0] - a[0]) * i / n, z = a[1] + (b[1] - a[1]) * i / n;
    const h = terrain.heightAt(x, z);
    s += Math.hypot(len / n, h - ph);
    ph = h;
  }
  return s;
}

/** Измерения ломаной pts [[x, z], ...]. */
export function measure(terrain, pts) {
  const segs = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    const dh = terrain.heightAt(b[0], b[1]) - terrain.heightAt(a[0], a[1]);
    const az = azimuth(dx, dz);
    segs.push({ a, b, len, surf: surfaceLength(terrain, a, b), dh, grade: len > 0.01 ? dh / len : 0, az, dir: tr(SHORT_DIRS[Math.round(az / 45) % 8]) });
  }
  const angles = [];
  for (let i = 1; i + 1 < pts.length; i++) {
    const p = pts[i], u = [pts[i - 1][0] - p[0], pts[i - 1][1] - p[1]], v = [pts[i + 1][0] - p[0], pts[i + 1][1] - p[1]];
    const lu = Math.hypot(...u), lv = Math.hypot(...v);
    if (lu < 0.01 || lv < 0.01) { angles.push(null); continue; }
    const c = Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / (lu * lv)));
    angles.push(Math.acos(c) * DEG);
  }
  return {
    segs, angles,
    total: segs.reduce((s, g) => s + g.len, 0),
    totalSurf: segs.reduce((s, g) => s + g.surf, 0),
  };
}

export function segText(g) {
  let s = tr('{len} м · {dir} {az}°', { len: r1(g.len), dir: g.dir, az: Math.round(g.az) });
  if (Math.abs(g.dh) >= 0.1) s += tr(' · Δh {dh} м ({grade}%)', { dh: (g.dh > 0 ? '+' : '') + r1(g.dh), grade: Math.round(g.grade * 100) });
  return s;
}

export function summaryText(m) {
  if (!m.segs.length) return '';
  const parts = [tr('Линейка: {len} м', { len: r1(m.total) })];
  if (m.totalSurf - m.total > 0.05) parts.push(tr('по земле {len} м', { len: r1(m.totalSurf) }));
  if (m.segs.length === 1) {
    const g = m.segs[0];
    parts.push(tr('азимут {az}° ({dir})', { az: Math.round(g.az), dir: g.dir }));
    if (Math.abs(g.dh) >= 0.05) parts.push(tr('перепад {dh} м, уклон {grade}% ({deg}°)', { dh: (g.dh > 0 ? '+' : '') + r1(g.dh), grade: Math.round(g.grade * 100), deg: r1(Math.atan(Math.abs(g.grade)) * DEG) }));
  } else {
    parts.push(tn(m.segs.length, 'отрезок', 'отрезка', 'отрезков'));
    const a = m.angles.filter((x) => x != null).map((x) => `${Math.round(x)}°`);
    if (a.length) parts.push(tr('углы {list}', { list: a.join(', ') }));
  }
  return parts.join(' · ');
}

export class Ruler {
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.name = 'ruler';
    this.group.renderOrder = 13;
    scene.add(this.group);
    this.points = [];
    this.cursor = null;     // [x, z] — точка под курсором, пока линейка не закончена
    this.done = true;
    this.lineGeo = new THREE.BufferGeometry();
    this.line = new THREE.Line(this.lineGeo, new THREE.LineBasicMaterial({ color: 0xffeb3b, depthTest: false, transparent: true }));
    this.line.renderOrder = 13;
    this.line.frustumCulled = false;
    this.group.add(this.line);
    this.labels = [];
    this.last = null;
  }

  get active() { return this.points.length > 0; }

  clear() {
    this.points = [];
    this.cursor = null;
    this.done = true;
    this.update(null);
  }

  /** Клик: новая линейка (если прежняя закончена) или следующая точка. */
  click(p) {
    if (this.done) { this.points = []; this.done = false; }
    const l = this.points[this.points.length - 1];
    if (l && Math.hypot(l[0] - p[0], l[1] - p[1]) < 0.05) return;
    this.points.push(p);
  }

  finish() {
    this.done = true;
    this.cursor = null;
  }

  /** Точки с учётом курсора. */
  livePoints() {
    return !this.done && this.cursor ? [...this.points, this.cursor] : this.points;
  }

  /** Перестроить линию и подписи; возвращает измерения (или null). */
  update(terrain) {
    for (const l of this.labels) { l.element.remove(); this.group.remove(l); }
    this.labels = [];
    const pts = terrain ? this.livePoints() : [];
    if (pts.length < 1) { this.line.visible = false; this.last = null; return null; }
    const pos = [];
    for (const [x, z] of pts) pos.push(x, terrain.heightAt(x, z) + 0.4, -z);
    this.lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    this.lineGeo.computeBoundingSphere();
    this.line.visible = pts.length >= 2;
    const m = measure(terrain, pts);
    const label = (text, x, z, cls) => {
      const el = document.createElement('div');
      el.className = `ruler-label ${cls}`;
      el.textContent = text;
      const o = new CSS2DObject(el);
      o.position.set(x, terrain.heightAt(x, z) + 0.6, -z);
      this.group.add(o);
      this.labels.push(o);
    };
    for (const g of m.segs) if (g.len > 0.05) label(segText(g), (g.a[0] + g.b[0]) / 2, (g.a[1] + g.b[1]) / 2, 'seg');
    m.angles.forEach((a, i) => { if (a != null) label(`∠ ${Math.round(a)}°`, pts[i + 1][0], pts[i + 1][1], 'ang'); });
    for (const [x, z] of pts) label('', x, z, 'dot');
    this.last = m;
    return m;
  }

  /** Нарисовать в 2D-виде (подписи — DOM, их рисует CSS2D). */
  draw2D(ctx, X, Y) {
    const pts = this.livePoints();
    if (pts.length < 2) return;
    ctx.save();
    ctx.strokeStyle = '#111'; ctx.lineWidth = 4;
    ctx.beginPath();
    pts.forEach(([x, z], i) => (i ? ctx.lineTo(X(x), Y(z)) : ctx.moveTo(X(x), Y(z))));
    ctx.stroke();
    ctx.strokeStyle = '#ffeb3b'; ctx.lineWidth = 2;
    ctx.setLineDash([8, 4]);
    ctx.stroke();
    ctx.restore();
  }
}
