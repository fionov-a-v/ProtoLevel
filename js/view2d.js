import { shadeTerrain, drawContours, drawEntities } from './map2d.js';
import { t } from './i18n.js';

// 2D без WebGL: «рендерер»-заглушка для Three (сцена считается, но рисуем сами на Canvas 2D),
// кэш отмывки рельефа и миникарта.

/** Подменяет THREE.WebGLRenderer, когда WebGL недоступен: даёт canvas, кадр рисует draw2D() в main.js. */
export class View2DRenderer {
  constructor() {
    this.domElement = document.createElement('canvas');
    this.domElement.className = 'view2d';
    this.pixelRatio = 1;
    this.is2D = true;
  }
  setPixelRatio(r) { this.pixelRatio = r; }
  setSize(w, h) {
    const c = this.domElement;
    c.width = Math.round(w * this.pixelRatio);
    c.height = Math.round(h * this.pixelRatio);
    c.style.width = `${w}px`;
    c.style.height = `${h}px`;
  }
  render() {}
}

/** Можно ли создать WebGL-контекст (без создания рендерера Three). */
export function webglAvailable() {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

const baseCache = new WeakMap(); // terrain → Map(шаг изолиний → { ver, canvas, k, time })

/**
 * Отмывка рельефа с изолиниями на весь террейн (север вверху), k пикселей на метр.
 * Пересчитывается, когда меняется terrain.version, но не чаще раза в minInterval мс (во время мазка кистью).
 */
export function terrainBase(t, { maxPx = 2048, minInterval = 300, step = null, stroke = null } = {}) {
  let byStep = baseCache.get(t);
  if (!byStep) baseCache.set(t, (byStep = new Map()));
  let c = byStep.get(step);
  const now = performance.now();
  // Живая отмывка только под кистью. Всю карту и изолинии обновляем после отпускания.
  if (c && stroke) {
    if (stroke.patch && c.ver !== t.version) {
      const r = t.readRegion(stroke.patch, { step: t.cell });
      if (r) {
        const { canvas, k } = c;
        canvas.getContext('2d').drawImage(shadeTerrain(t, r),
          (r.x0 - t.x0) * k, (t.bounds.maxZ - r.z0 - (r.h - 1) * r.cell) * k,
          (r.w - 1) * r.cell * k, (r.h - 1) * r.cell * k);
        c.time = -Infinity;
      }
    }
    return c;
  }
  if (c && (c.ver === t.version || now - c.time < minInterval)) return c;
  const k = Math.min(4, maxPx / Math.max(t.sizeX, t.sizeZ));
  const cv = c?.canvas ?? document.createElement('canvas');
  cv.width = Math.max(1, Math.round(t.sizeX * k));
  cv.height = Math.max(1, Math.round(t.sizeZ * k));
  const ctx = cv.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(shadeTerrain(t), 0, 0, cv.width, cv.height);
  const b = t.bounds;
  drawContours(ctx, t, (x) => (x - b.minX) * k, (z) => (b.maxZ - z) * k, { alpha: step ? 1 : 0.8, step });
  c = { ver: t.version, canvas: cv, k, time: now };
  byStep.set(step, c);
  return c;
}

/** Сетка с шагом, подобранным под масштаб (kv — пикселей на метр); x0…x1, z0…z1 — видимая часть карты. */
export function drawViewGrid(ctx, { X, Y, kv, x0, x1, z0, z1 }) {
  if (x1 <= x0 || z1 <= z0) return;
  const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
  const minor = steps.find((s) => s * kv >= 12) ?? 1000;
  const major = steps.find((s) => s >= minor * 5 && s * kv >= 70) ?? minor * 5;
  ctx.lineWidth = 1;
  ctx.font = '11px ui-monospace, monospace';
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  for (let v = Math.ceil(x0 / minor) * minor; v <= x1; v += minor) {
    const isMajor = Math.abs(v % major) < 1e-6;
    ctx.strokeStyle = isMajor ? 'rgba(255,255,255,0.32)' : 'rgba(255,255,255,0.1)';
    ctx.beginPath(); ctx.moveTo(X(v) + 0.5, Y(z1)); ctx.lineTo(X(v) + 0.5, Y(z0)); ctx.stroke();
    if (isMajor) { ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillText(`x${v}`, X(v) + 3, Y(z1) + 3); }
  }
  for (let v = Math.ceil(z0 / minor) * minor; v <= z1; v += minor) {
    const isMajor = Math.abs(v % major) < 1e-6;
    ctx.strokeStyle = isMajor ? 'rgba(255,255,255,0.32)' : 'rgba(255,255,255,0.1)';
    ctx.beginPath(); ctx.moveTo(X(x0), Y(v) + 0.5); ctx.lineTo(X(x1), Y(v) + 0.5); ctx.stroke();
    if (isMajor) { ctx.textAlign = 'left'; ctx.textBaseline = 'bottom'; ctx.fillText(`z${v}`, X(x0) + 3, Y(v) - 2); }
  }
}

/** Масштабная линейка в левом нижнем углу. */
export function drawScaleBar(ctx, kv, height) {
  const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
  const m = steps.find((s) => s * kv >= 70) ?? 1000;
  const x = 14, y = height - 18, w = m * kv;
  ctx.fillStyle = 'rgba(15,17,21,0.7)';
  ctx.fillRect(x - 6, y - 18, w + 50, 28);
  ctx.fillStyle = '#fff';
  ctx.fillRect(x, y, w, 4);
  ctx.fillRect(x, y - 4, 2, 8); ctx.fillRect(x + w - 2, y - 4, 2, 8);
  ctx.font = '11px system-ui, sans-serif';
  ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
  ctx.fillText(t('{n} м', { n: m }), x + w + 6, y + 6);
}

/**
 * Миникарта в углу вьюпорта: рельеф и сущности (кэш), поверх — область, которую видит камера.
 * Клик и перетаскивание переносят камеру (onJump(x, z)).
 */
export class Minimap {
  constructor(parent, { onJump, maxSide = 190 }) {
    this.el = document.createElement('canvas');
    this.el.id = 'minimap';
    this.el.title = t('Миникарта: клик или перетаскивание — перенести камеру');
    parent.appendChild(this.el);
    this.maxSide = maxSide;
    this.cache = document.createElement('canvas');
    this.dirty = true;
    this.lastBuild = 0;
    this.terrainVer = -1;
    this.visible = true;
    const jump = (e) => {
      if (!this.map) return;
      const r = this.el.getBoundingClientRect();
      const { b, k } = this.map;
      onJump(b.minX + (e.clientX - r.left) / k, b.maxZ - (e.clientY - r.top) / k);
    };
    this.el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      this.el.setPointerCapture(e.pointerId);
      this.drag = true;
      jump(e);
    });
    this.el.addEventListener('pointermove', (e) => { if (this.drag) jump(e); });
    this.el.addEventListener('pointerup', () => { this.drag = false; });
    this.el.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
    this.el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  setVisible(on) { this.visible = on; this.el.style.display = on ? '' : 'none'; }
  invalidate() { this.dirty = true; }

  /** viewPoly — многоугольник [[x, z], ...] видимой области; center — [x, z] точки фокуса. */
  draw(world, viewPoly, center, hidden, underlay) {
    if (!this.visible || !world) return;
    const t = world.terrain, b = t.bounds;
    // не больше трети вьюпорта: на маленьком экране миникарта не должна закрывать карту
    const par = this.el.parentElement;
    const side = Math.max(90, Math.min(this.maxSide, (par?.clientWidth ?? 600) * 0.3, (par?.clientHeight ?? 600) * 0.3));
    const k = side / Math.max(t.sizeX, t.sizeZ);
    const w = Math.max(40, Math.round(t.sizeX * k)), h = Math.max(40, Math.round(t.sizeZ * k));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (this.el.width !== Math.round(w * dpr) || this.el.height !== Math.round(h * dpr)) {
      this.el.width = Math.round(w * dpr); this.el.height = Math.round(h * dpr);
      this.el.style.width = `${w}px`; this.el.style.height = `${h}px`;
      this.dirty = true;
    }
    this.map = { b, k };
    const now = performance.now();
    if ((this.dirty || this.terrainVer !== t.version) && now - this.lastBuild > 400) {
      this.cache.width = this.el.width; this.cache.height = this.el.height;
      const c = this.cache.getContext('2d');
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      const base = terrainBase(t); // может быть чуть старше t.version (троттлинг во время мазка)
      c.drawImage(base.canvas, 0, 0, w, h);
      if (underlay) {
        const [x0, z0, x1, z1] = underlay.rect;
        c.globalAlpha = underlay.opacity;
        c.drawImage(underlay.image, (x0 - b.minX) * k, (b.maxZ - z1) * k, (x1 - x0) * k, (z1 - z0) * k);
        c.globalAlpha = 1;
      }
      drawEntities(c, world, { X: (x) => (x - b.minX) * k, Y: (z) => (b.maxZ - z) * k, k, labels: false, hidden,
        view: { x0: b.minX, x1: b.maxX, z0: b.minZ, z1: b.maxZ } });
      this.dirty = false;
      this.lastBuild = now;
      this.terrainVer = base.ver;
    }
    const ctx = this.el.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.el.width, this.el.height);
    ctx.drawImage(this.cache, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const X = (x) => (x - b.minX) * k, Y = (z) => (b.maxZ - z) * k;
    if (viewPoly?.length >= 3) {
      ctx.beginPath();
      viewPoly.forEach(([x, z], i) => (i ? ctx.lineTo(X(x), Y(z)) : ctx.moveTo(X(x), Y(z))));
      ctx.closePath();
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    if (center) {
      ctx.fillStyle = '#ffd84a';
      ctx.beginPath(); ctx.arc(X(center[0]), Y(center[1]), 3, 0, Math.PI * 2); ctx.fill();
    }
  }
}
