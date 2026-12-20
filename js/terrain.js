import * as THREE from 'three';
import { TERRAIN_LAYERS, normalizeCustomLayers } from './catalog.js';
import { t } from './i18n.js';

// Мировые координаты (как в Unity): x — восток, z — север, y — вверх.
// В Three.js север = -Z, поэтому позиция вершины = (x, h, -z).
//
// Террейн — прямоугольник [x0, x0 + sizeX] × [z0, z0 + sizeZ] с шагом сетки cell (1 м).
// Начало (x0, z0) может быть отрицательным: при расширении на запад/юг координаты уже
// расставленных объектов не меняются — сдвигается только край террейна.
// heights[iz * resX + ix] — высота в метрах, iz = 0 — южный край, ix = 0 — западный.

// Расширение карты у края: готовые шаги и предел одного шага, м. Предела у размера самой карты нет:
// его задаёт память браузера (сетка 1 м, около 70 байт на вершину).
export const EXTEND_STEPS = [128, 256, 512];
export const MAX_EXTEND = 10000;

/** Шаг расширения из поля ввода: целое число метров 1…MAX_EXTEND или null. */
export function parseExtendAmount(v) {
  const s = String(v ?? '').trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n >= 1 && n <= MAX_EXTEND ? n : null;
}

/**
 * Фоновая картинка-подложка (общая для всех террейнов): текстура, прямоугольник [minX, minZ, maxX, maxZ] и прозрачность.
 * alpha = 0 — подложки нет.
 */
export const UNDERLAY = {
  tex: { value: null },
  rect: { value: new THREE.Vector4(0, 0, 1, 1) },
  alpha: { value: 0 },
};

// Цвет вершины: слой × оттенок шума (0.93…1). Оттенков SHADES, цвет — 4 байта в sRGB (как в текстурах),
// шейдер переводит его обратно в линейный: на экране то же, что с дробными числами, а памяти вчетверо меньше.
const SHADES = 64;
const linearToSrgb = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

export function hash2(x, z) {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return s - Math.floor(s);
}
function valueNoise(x, z) {
  const xi = Math.floor(x), zi = Math.floor(z);
  const xf = x - xi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
  const a = hash2(xi, zi), b = hash2(xi + 1, zi), c = hash2(xi, zi + 1), d = hash2(xi + 1, zi + 1);
  return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
}
export function fbm(x, z) {
  return valueNoise(x, z) * 0.6 + valueNoise(x * 2.1 + 17, z * 2.1 + 5) * 0.3 + valueNoise(x * 4.3 + 3, z * 4.3 + 11) * 0.1;
}

// ---------- заплатки для отмены (см. Terrain.patchTo) ----------
const geomOf = (t) => ({ x0: t.x0, z0: t.z0, sizeX: t.sizeX, sizeZ: t.sizeZ, resX: t.resX, resZ: t.resZ });

/** Клетка i рельефа A отличается от клетки j рельефа B (base: null — то же, что NaN везде). */
function cellDiffers(A, i, B, j) {
  if (A.heights[i] !== B.heights[j] || A.splat[i] !== B.splat[j]) return true;
  if (!A.base && !B.base) return false;
  const a = A.base ? A.base[i] : NaN, b = B.base ? B.base[j] : NaN;
  return a !== b && (a === a || b === b);
}

/** Изменённые клетки двух рельефов одного размера: тройки [строка, первая клетка, сколько] или null. */
function diffSpans(A, B) {
  const { resX, resZ } = A, out = [];
  for (let iz = 0; iz < resZ; iz++) {
    let first = -1, last = -1;
    for (let ix = 0, i = iz * resX; ix < resX; ix++, i++) {
      if (cellDiffers(A, i, B, i)) { if (first < 0) first = ix; last = ix; }
    }
    if (first >= 0) out.push(iz, first, last - first + 1);
  }
  return out.length ? Int32Array.from(out) : null;
}

/** Заплатка «тот же размер»: значения s в клетках spans. */
function packSpans(s, spans) {
  let n = 0;
  for (let r = 2; r < spans.length; r += 3) n += spans[r];
  const p = { ...geomOf(s), spans, heights: new Float32Array(n), splat: new Uint8Array(n), base: s.base ? new Float32Array(n) : null, baseNull: !s.base };
  let j = 0;
  for (let r = 0; r < spans.length; r += 3) {
    const a = spans[r] * s.resX + spans[r + 1], e = a + spans[r + 2];
    p.heights.set(s.heights.subarray(a, e), j);
    p.splat.set(s.splat.subarray(a, e), j);
    if (p.base) p.base.set(s.base.subarray(a, e), j);
    j += e - a;
  }
  return p;
}

/** Заплатка «другой размер»: форма s и её клетки вне keep = [ix, iz, w, h] (общая часть, она берётся из рельефа). */
function packOutside(s, keep) {
  const { resX, resZ } = s;
  const [kx, kz, kw, kh] = keep ?? [0, 0, 0, 0];
  const m = resX * resZ - kw * kh;
  const p = { ...geomOf(s), keep, heights: new Float32Array(m), splat: new Uint8Array(m), base: s.base ? new Float32Array(m) : null, baseNull: !s.base };
  let k = 0;
  for (let iz = 0; iz < resZ; iz++) {
    for (let ix = 0; ix < resX; ix++) {
      if (ix >= kx && ix < kx + kw && iz >= kz && iz < kz + kh) continue;
      const i = iz * resX + ix;
      p.heights[k] = s.heights[i]; p.splat[k] = s.splat[i];
      if (p.base) p.base[k] = s.base[i];
      k++;
    }
  }
  return p;
}

export class Terrain {
  /**
   * @param {object} o
   * sizeX, sizeZ — размеры в метрах; x0, z0 — юго-западный угол; cell — шаг сетки.
   * Для старых проектов поддерживается { size, resolution }.
   */
  constructor(o = {}) {
    const cell = o.cell ?? (o.resolution && o.size ? o.size / (o.resolution - 1) : 1);
    this.cell = cell;
    this.sizeX = o.sizeX ?? o.size ?? 256;
    this.sizeZ = o.sizeZ ?? o.size ?? 256;
    this.x0 = o.x0 ?? 0;
    this.z0 = o.z0 ?? 0;
    this.resX = Math.round(this.sizeX / cell) + 1;
    this.resZ = Math.round(this.sizeZ / cell) + 1;
    this.maxHeight = o.maxHeight ?? 60;
    const n = this.resX * this.resZ;
    this.heights = o.heights ?? new Float32Array(n).fill(o.baseHeight ?? 5);
    this.splat = o.splat ?? new Uint8Array(n);
    if (this.heights.length !== n || this.splat.length !== n) throw new Error(t('Размер данных рельефа не совпадает с размером карты'));
    // высоты без влияния горизонталей (NaN — точка не под горизонталями); null — горизонталей не было, см. js/contours.js
    this.base = o.base?.length === n ? o.base : null;
    this.customLayers = normalizeCustomLayers(o.customLayers);
    this._colorsFromLayers();

    this.version = 0; // растёт при каждом изменении высот/слоёв (для кэшей 2D-вида и миникарты)
    this.gridUniform = { value: 1 };
    // Подложка (зоны, дороги, реки): canvas на весь террейн; верх canvas = север.
    const k = Math.min(4, 2048 / Math.max(this.sizeX, this.sizeZ));
    this.overlayCanvas = document.createElement('canvas');
    this.overlayCanvas.width = Math.max(16, Math.round(this.sizeX * k));
    this.overlayCanvas.height = Math.max(16, Math.round(this.sizeZ * k));
    this.overlayTexture = new THREE.CanvasTexture(this.overlayCanvas);
    this.overlayTexture.colorSpace = THREE.SRGBColorSpace;
    this.overlayTexture.anisotropy = 4;
    this.material = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.material.onBeforeCompile = (shader) => {
      shader.uniforms.uGrid = this.gridUniform;
      shader.uniforms.uOverlay = { value: this.overlayTexture };
      shader.uniforms.uOrigin = { value: new THREE.Vector2(this.x0, this.z0) };
      shader.uniforms.uSize = { value: new THREE.Vector2(this.sizeX, this.sizeZ) };
      shader.uniforms.uUnder = UNDERLAY.tex;
      shader.uniforms.uUnderRect = UNDERLAY.rect;
      shader.uniforms.uUnderAlpha = UNDERLAY.alpha;
      shader.vertexShader = 'varying vec3 vWPos;\n'
        + 'vec3 plSrgbToLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c)); }\n'
        + shader.vertexShader.replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\n  vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;'
        ).replace(
          '#include <color_vertex>',
          '#include <color_vertex>\n  vColor.rgb = plSrgbToLinear(vColor.rgb);' // цвет вершины хранится в sRGB, см. SHADES
        );
      shader.fragmentShader = 'varying vec3 vWPos;\nuniform float uGrid;\nuniform sampler2D uOverlay;\nuniform vec2 uOrigin;\nuniform vec2 uSize;\nuniform sampler2D uUnder;\nuniform vec4 uUnderRect;\nuniform float uUnderAlpha;\n' + shader.fragmentShader.replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        if (uUnderAlpha > 0.0) {
          vec2 uvU = (vec2(vWPos.x, -vWPos.z) - uUnderRect.xy) / (uUnderRect.zw - uUnderRect.xy);
          if (uvU.x >= 0.0 && uvU.x <= 1.0 && uvU.y >= 0.0 && uvU.y <= 1.0) {
            vec4 un = texture2D(uUnder, uvU);
            diffuseColor.rgb = mix(diffuseColor.rgb, un.rgb, un.a * uUnderAlpha);
          }
        }
        vec4 ov = texture2D(uOverlay, (vec2(vWPos.x, -vWPos.z) - uOrigin) / uSize);
        diffuseColor.rgb = mix(diffuseColor.rgb, ov.rgb, ov.a);
        if (uGrid > 0.5) {
          vec2 g = vWPos.xz;
          vec2 fw = fwidth(g);
          vec2 d1 = abs(fract(g - 0.5) - 0.5) / fw;
          float l1 = (1.0 - min(min(d1.x, d1.y), 1.0)) * (1.0 - smoothstep(0.15, 0.4, max(fw.x, fw.y)));
          vec2 g10 = g / 10.0;
          vec2 d10 = abs(fract(g10 - 0.5) - 0.5) / fwidth(g10);
          float l10 = (1.0 - min(min(d10.x, d10.y), 1.0)) * (1.0 - smoothstep(1.5, 4.0, max(fw.x, fw.y)));
          diffuseColor.rgb *= 1.0 - l1 * 0.18;
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.08), l10 * 0.4);
        }`
      );
    };
    this.mesh = this._buildMesh();
  }

  /** Все слои окраски: встроенные (0…7) и свои (8…). */
  get layers() { return [...TERRAIN_LAYERS, ...this.customLayers]; }

  _colorsFromLayers() {
    this.layerColors = this.layers.map((l) => new THREE.Color(l.color));
    // colorLut[(слой · SHADES + оттенок) · 3 + канал] — байт sRGB для цвета вершины
    const lut = new Uint8Array(this.layerColors.length * SHADES * 3);
    this.layerColors.forEach((col, li) => {
      for (let k = 0; k < SHADES; k++) {
        const shade = 0.93 + 0.07 * (k + 0.5) / SHADES, o = (li * SHADES + k) * 3;
        lut[o] = Math.round(linearToSrgb(col.r * shade) * 255);
        lut[o + 1] = Math.round(linearToSrgb(col.g * shade) * 255);
        lut[o + 2] = Math.round(linearToSrgb(col.b * shade) * 255);
      }
    });
    this.colorLut = lut;
  }

  /**
   * Заменить свои слои. remap — массив «старый индекс → новый» (после удаления слоя); клетки удалённого слоя
   * и слоёв за концом списка становятся слоем 0.
   */
  setCustomLayers(list, remap = null) {
    this.customLayers = normalizeCustomLayers(list);
    this._colorsFromLayers();
    const n = this.layers.length;
    for (let i = 0; i < this.splat.length; i++) {
      let v = this.splat[i];
      if (remap) v = remap[v] ?? v;
      this.splat[i] = v < n ? v : 0;
    }
    if (this.mesh) this.refreshAll();
  }

  /** Границы в мировых координатах. */
  get bounds() {
    return { minX: this.x0, minZ: this.z0, maxX: this.x0 + this.sizeX, maxZ: this.z0 + this.sizeZ };
  }
  /** Центр карты [x, z]. */
  get center() { return [this.x0 + this.sizeX / 2, this.z0 + this.sizeZ / 2]; }

  _buildMesh() {
    const { resX, resZ, cell, x0, z0 } = this;
    const n = resX * resZ;
    const pos = new Float32Array(n * 3);
    for (let iz = 0; iz < resZ; iz++) {
      for (let ix = 0; ix < resX; ix++) {
        const i = iz * resX + ix;
        pos[i * 3] = x0 + ix * cell;
        pos[i * 3 + 2] = -(z0 + iz * cell);
      }
    }
    const idx = new Uint32Array((resX - 1) * (resZ - 1) * 6);
    let k = 0;
    for (let iz = 0; iz < resZ - 1; iz++) {
      for (let ix = 0; ix < resX - 1; ix++) {
        const a = iz * resX + ix, b = a + 1, c = a + resX, d = c + 1;
        idx[k++] = a; idx[k++] = b; idx[k++] = d;
        idx[k++] = a; idx[k++] = d; idx[k++] = c;
      }
    }
    const geom = new THREE.BufferGeometry();
    geom.setIndex(new THREE.BufferAttribute(idx, 1));
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    // нормаль и цвет — по 4 байта (четвёртый — выравнивание для видеокарты), а не по 12: см. _updateRegion
    geom.setAttribute('normal', new THREE.BufferAttribute(new Int8Array(n * 4), 4, true));
    geom.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(n * 4), 4, true));
    this.geometry = geom;
    const mesh = new THREE.Mesh(geom, this.material);
    mesh.frustumCulled = false;
    mesh.name = 'terrain';
    this.mesh = mesh;
    this.refreshAll();
    return mesh;
  }

  refreshAll() { this._updateRegion(0, 0, this.resX - 1, this.resZ - 1); }

  _updateRegion(ix0, iz0, ix1, iz1) {
    const { resX, resZ, cell, heights: H, splat } = this;
    ix0 = Math.max(0, ix0); iz0 = Math.max(0, iz0);
    ix1 = Math.min(resX - 1, ix1); iz1 = Math.min(resZ - 1, iz1);
    const pAttr = this.geometry.attributes.position;
    const nAttr = this.geometry.attributes.normal;
    const cAttr = this.geometry.attributes.color;
    const P = pAttr.array, N = nAttr.array, C = cAttr.array, L = this.colorLut, nLayers = this.layerColors.length;
    this.version++;
    for (let iz = iz0; iz <= iz1; iz++) {
      const zs = Math.max(iz - 1, 0), zn = Math.min(iz + 1, resZ - 1);
      for (let ix = ix0; ix <= ix1; ix++) {
        const i = iz * resX + ix;
        const xw = Math.max(ix - 1, 0), xe = Math.min(ix + 1, resX - 1);
        P[i * 3 + 1] = H[i];
        const dx = (H[iz * resX + xe] - H[iz * resX + xw]) / ((xe - xw) * cell);
        const dz = (H[zn * resX + ix] - H[zs * resX + ix]) / ((zn - zs) * cell);
        // нормаль в координатах Three: (-dh/dx, 1, +dh/dz_north)
        const k = 127 / Math.hypot(dx, 1, dz);
        N[i * 4] = Math.round(-dx * k); N[i * 4 + 1] = Math.round(k); N[i * 4 + 2] = Math.round(dz * k);
        // шум по мировым индексам, чтобы узор не «переезжал» при расширении карты
        const shade = (hash2(ix + Math.round(this.x0 / cell), iz + Math.round(this.z0 / cell)) * SHADES) | 0;
        const o = ((splat[i] < nLayers ? splat[i] : 0) * SHADES + shade) * 3;
        C[i * 4] = L[o]; C[i * 4 + 1] = L[o + 1]; C[i * 4 + 2] = L[o + 2]; C[i * 4 + 3] = 255;
      }
    }
    for (const a of [pAttr, nAttr, cAttr]) {
      a.clearUpdateRanges();
      a.addUpdateRange(iz0 * resX * a.itemSize, (iz1 - iz0 + 1) * resX * a.itemSize);
      a.needsUpdate = true;
    }
  }

  setGrid(on) { this.gridUniform.value = on ? 1 : 0; }

  contains(x, z) {
    return x >= this.x0 && x <= this.x0 + this.sizeX && z >= this.z0 && z <= this.z0 + this.sizeZ;
  }

  /** Высота (м) в мировой точке x (восток), z (север). Билинейная интерполяция, за краем — значение края. */
  heightAt(x, z) {
    const { resX, resZ, cell, heights: H } = this;
    const fx = Math.min(Math.max((x - this.x0) / cell, 0), resX - 1);
    const fz = Math.min(Math.max((z - this.z0) / cell, 0), resZ - 1);
    const ix = Math.min(Math.floor(fx), resX - 2), iz = Math.min(Math.floor(fz), resZ - 2);
    const tx = fx - ix, tz = fz - iz;
    const i = iz * resX + ix;
    const h00 = H[i], h10 = H[i + 1], h01 = H[i + resX], h11 = H[i + resX + 1];
    return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
  }

  layerAt(x, z) {
    const ix = Math.round(Math.min(Math.max((x - this.x0) / this.cell, 0), this.resX - 1));
    const iz = Math.round(Math.min(Math.max((z - this.z0) / this.cell, 0), this.resZ - 1));
    return this.splat[iz * this.resX + ix];
  }

  /** Пересечение луча Three.js с картой высот. Возвращает {x, y, z} в мировых координатах или null. */
  raycast(ray) {
    const ox = ray.origin.x, oy = ray.origin.y, oz = -ray.origin.z;
    const dx = ray.direction.x, dy = ray.direction.y, dz = -ray.direction.z;
    let t0 = 0, t1 = 1e6;
    const clip = (o, d, min, max) => {
      if (Math.abs(d) < 1e-9) { if (o < min || o > max) t1 = -1; return; }
      let a = (min - o) / d, b = (max - o) / d;
      if (a > b) [a, b] = [b, a];
      t0 = Math.max(t0, a); t1 = Math.min(t1, b);
    };
    const bb = this.bounds;
    clip(ox, dx, bb.minX, bb.maxX);
    clip(oz, dz, bb.minZ, bb.maxZ);
    clip(oy, dy, -1, this.maxHeight + 1);
    if (t1 <= t0) return null;
    const above = (t) => (oy + dy * t) - this.heightAt(ox + dx * t, oz + dz * t);
    if (above(t0) < 0) return null;
    const step = this.cell * 0.5;
    let prev = t0;
    for (let t = t0 + step; ; t += step) {
      const tt = Math.min(t, t1);
      if (above(tt) <= 0) {
        let lo = prev, hi = tt;
        for (let k = 0; k < 14; k++) {
          const mid = (lo + hi) / 2;
          if (above(mid) > 0) lo = mid; else hi = mid;
        }
        const x = ox + dx * hi, z = oz + dz * hi;
        return { x, y: this.heightAt(x, z), z };
      }
      prev = tt;
      if (tt >= t1) return null;
    }
  }

  /** Применить кисть. type: raise|lower|smooth|flatten|noise|paint. cx, cz — мировые координаты. */
  applyBrush(type, cx, cz, radius, strength, dt, opts = {}) {
    const { resX, resZ, cell, heights: H, x0, z0 } = this;
    const ix0 = Math.max(0, Math.floor((cx - radius - x0) / cell)), ix1 = Math.min(resX - 1, Math.ceil((cx + radius - x0) / cell));
    const iz0 = Math.max(0, Math.floor((cz - radius - z0) / cell)), iz1 = Math.min(resZ - 1, Math.ceil((cz + radius - z0) / cell));
    if (ix0 > ix1 || iz0 > iz1) return;
    const r2 = radius * radius;
    const rate = strength * dt;
    const sign = opts.invert ? -1 : 1;
    for (let iz = iz0; iz <= iz1; iz++) {
      for (let ix = ix0; ix <= ix1; ix++) {
        const wx = x0 + ix * cell, wz = z0 + iz * cell;
        const px = wx - cx, pz = wz - cz;
        const d2 = px * px + pz * pz;
        if (d2 > r2) continue;
        const t = Math.sqrt(d2) / radius;
        const w = (1 - t * t) ** 2;
        const i = iz * resX + ix;
        switch (type) {
          case 'raise': H[i] += sign * w * rate * 12; break;
          case 'lower': H[i] -= sign * w * rate * 12; break;
          case 'flatten': H[i] += (opts.target - H[i]) * Math.min(1, w * rate * 10); break;
          case 'noise': H[i] += sign * (fbm(wx / 9, wz / 9) * 2 - 1) * w * rate * 10; break;
          case 'smooth': {
            let sum = 0, cnt = 0;
            for (let kz = -1; kz <= 1; kz++) {
              const zz = iz + kz; if (zz < 0 || zz >= resZ) continue;
              for (let kx = -1; kx <= 1; kx++) {
                const xx = ix + kx; if (xx < 0 || xx >= resX) continue;
                sum += H[zz * resX + xx]; cnt++;
              }
            }
            H[i] += (sum / cnt - H[i]) * Math.min(1, w * rate * 12);
            break;
          }
          case 'paint': if (t < 0.85) this.splat[i] = opts.layer; break;
        }
        if (H[i] < 0) H[i] = 0; else if (H[i] > this.maxHeight) H[i] = this.maxHeight;
      }
    }
    this._updateRegion(ix0 - 1, iz0 - 1, ix1 + 1, iz1 + 1);
  }

  /**
   * Новый террейн, расширенный на amount метров в сторону dir ('north' | 'south' | 'east' | 'west').
   * Новая полоса продолжает высоты края (без обрыва) и покрыта слоем 0 (трава).
   */
  extended(dir, amount) {
    const n = Math.round(amount / this.cell);
    const addX = dir === 'east' || dir === 'west' ? n : 0;
    const addZ = dir === 'north' || dir === 'south' ? n : 0;
    const offX = dir === 'west' ? n : 0, offZ = dir === 'south' ? n : 0;
    const resX = this.resX + addX, resZ = this.resZ + addZ;
    const heights = new Float32Array(resX * resZ);
    const splat = new Uint8Array(resX * resZ);
    const base = this.base ? new Float32Array(resX * resZ).fill(NaN) : null;
    for (let iz = 0; iz < resZ; iz++) {
      const sz = Math.min(Math.max(iz - offZ, 0), this.resZ - 1);
      const insideZ = iz - offZ >= 0 && iz - offZ < this.resZ;
      for (let ix = 0; ix < resX; ix++) {
        const sx = Math.min(Math.max(ix - offX, 0), this.resX - 1);
        const inside = insideZ && ix - offX >= 0 && ix - offX < this.resX;
        const si = sz * this.resX + sx, di = iz * resX + ix;
        heights[di] = this.heights[si];
        splat[di] = inside ? this.splat[si] : 0;
        if (base && inside) base[di] = this.base[si];
      }
    }
    return new Terrain({
      cell: this.cell, maxHeight: this.maxHeight, customLayers: this.customLayers,
      sizeX: this.sizeX + addX * this.cell, sizeZ: this.sizeZ + addZ * this.cell,
      x0: this.x0 - offX * this.cell, z0: this.z0 - offZ * this.cell,
      heights, splat, base,
    });
  }

  // ---------- Отмена: заплатки вместо копий всей карты ----------
  // История редактора (js/editor/world.js) держит одну копию рельефа (copyState) и для каждой записи —
  // заплатку (patchTo): только клетки, которые правка изменила. Заплатка меняется с рельефом местами
  // (applyPatch) и становится обратной — для повтора.

  /** Потолок высоты и свои слои — их отмена хранит целиком (это мало). */
  undoSettings() { return { maxHeight: this.maxHeight, customLayers: structuredClone(this.customLayers) }; }

  /** Копия формы и данных рельефа — опорная точка для patchTo. */
  copyState() {
    return { ...geomOf(this), heights: this.heights.slice(), splat: this.splat.slice(), base: this.base ? this.base.slice() : null };
  }

  /**
   * Заплатка, которая делает рельеф таким, как копия s (copyState); null — рельеф с ней совпадает.
   * Тот же размер — изменённые клетки по строкам. Другой размер (расширение карты и его отмена) —
   * клетки s вне общей части; если общая часть не совпадает, в заплатку идёт вся s.
   */
  patchTo(s) {
    if (s.resX === this.resX && s.resZ === this.resZ && s.x0 === this.x0 && s.z0 === this.z0) {
      const spans = diffSpans(this, s);
      return spans && packSpans(s, spans);
    }
    const dx = Math.round((s.x0 - this.x0) / this.cell), dz = Math.round((s.z0 - this.z0) / this.cell);
    const kx = Math.max(0, -dx), kz = Math.max(0, -dz);
    const kx1 = Math.min(s.resX, this.resX - dx), kz1 = Math.min(s.resZ, this.resZ - dz);
    let keep = kx1 > kx && kz1 > kz ? [kx, kz, kx1 - kx, kz1 - kz] : null;
    for (let iz = kz; keep && iz < kz1; iz++) {
      for (let ix = kx; ix < kx1; ix++) {
        if (cellDiffers(this, (iz + dz) * this.resX + ix + dx, s, iz * s.resX + ix)) { keep = null; break; }
      }
    }
    return packOutside(s, keep);
  }

  /**
   * Наложить заплатку. Возвращает { terrain, inverse }: terrain — этот рельеф или новый (если сменился размер),
   * inverse — заплатка обратно. Сетка обновляется только там, где клетки поменялись.
   */
  applyPatch(p) {
    if (!p.spans) return this._applyOutside(p);
    const { resX, resZ } = this, sp = p.spans;
    const wasNull = !this.base;
    if (wasNull && (p.base || !p.baseNull)) this.base = new Float32Array(resX * resZ).fill(NaN);
    const B = this.base;
    const inv = { ...geomOf(this), spans: sp, heights: new Float32Array(p.heights.length), splat: new Uint8Array(p.splat.length),
      base: wasNull ? null : new Float32Array(p.heights.length), baseNull: wasNull };
    let j = 0, x0 = resX, x1 = 0;
    for (let r = 0; r < sp.length; r += 3) {
      const iz = sp[r], ix = sp[r + 1], len = sp[r + 2];
      if (ix < x0) x0 = ix; if (ix + len > x1) x1 = ix + len;
      for (let i = iz * resX + ix, e = i + len; i < e; i++, j++) {
        inv.heights[j] = this.heights[i]; this.heights[i] = p.heights[j];
        inv.splat[j] = this.splat[i]; this.splat[i] = p.splat[j];
        if (B) { if (inv.base) inv.base[j] = B[i]; B[i] = p.base ? p.base[j] : NaN; }
      }
    }
    if (p.baseNull) this.base = null;
    // нормали соседних клеток зависят от изменённых высот — обновляем с запасом в клетку
    this._updateRegion(x0 - 1, sp[0] - 1, x1, sp[sp.length - 3] + 1);
    return { terrain: this, inverse: inv };
  }

  _applyOutside(p) {
    const { resX: rx, resZ: rz } = p, n = rx * rz;
    const H = new Float32Array(n), S = new Uint8Array(n), B = p.baseNull ? null : new Float32Array(n).fill(NaN);
    const dx = Math.round((p.x0 - this.x0) / this.cell), dz = Math.round((p.z0 - this.z0) / this.cell);
    const [kx, kz, kw, kh] = p.keep ?? [0, 0, 0, 0];
    let k = 0;
    for (let iz = 0; iz < rz; iz++) {
      for (let ix = 0; ix < rx; ix++) {
        const i = iz * rx + ix;
        if (ix >= kx && ix < kx + kw && iz >= kz && iz < kz + kh) {
          const si = (iz + dz) * this.resX + ix + dx;
          H[i] = this.heights[si]; S[i] = this.splat[si];
          if (B && this.base) B[i] = this.base[si];
        } else {
          H[i] = p.heights[k]; S[i] = p.splat[k];
          if (B && p.base) B[i] = p.base[k];
          k++;
        }
      }
    }
    const inverse = packOutside(this, p.keep && [kx + dx, kz + dz, kw, kh]);
    const terrain = new Terrain({
      cell: this.cell, maxHeight: this.maxHeight, customLayers: this.customLayers,
      sizeX: p.sizeX, sizeZ: p.sizeZ, x0: p.x0, z0: p.z0, heights: H, splat: S, base: B,
    });
    return { terrain, inverse };
  }

  /** Подтянуть копию s (copyState) к рельефу там, где его поменяла заплатка p. Возвращает копию (новую, если сменился размер). */
  refreshCopy(s, p) {
    if (!p) return s;
    if (!p.spans) return this.copyState();
    if (!this.base) s.base = null;
    else if (!s.base) s.base = new Float32Array(this.resX * this.resZ).fill(NaN);
    const sp = p.spans;
    for (let r = 0; r < sp.length; r += 3) {
      const a = sp[r] * this.resX + sp[r + 1], e = a + sp[r + 2];
      s.heights.set(this.heights.subarray(a, e), a);
      s.splat.set(this.splat.subarray(a, e), a);
      if (s.base) s.base.set(this.base.subarray(a, e), a);
    }
    return s;
  }

  stats() {
    let min = Infinity, max = -Infinity, sum = 0;
    for (const h of this.heights) { if (h < min) min = h; if (h > max) max = h; sum += h; }
    return { min, max, mean: sum / this.heights.length };
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
    this.overlayTexture.dispose();
  }
}
