// Экспорт блокаута в glTF 2.0 (.glb): Blender, Godot, Unreal и любой движок, который читает glTF.
// Сцена строится из данных мира (не из 3D-вида редактора): рельеф, объекты, разброс, стены, зоны, дороги и реки,
// пути и заметки — узлами с понятными именами. Данные ProtoLevel (id, kind, теги, связи, точки) лежат в extras
// каждого узла: Blender показывает их как Custom Properties, Godot — как metadata.
//
// Координаты: glTF правый, +Y вверх. X = восток, −Z = север (z мира = −z glTF), метры — как в Three-сцене редактора.
import * as THREE from 'three';
import { PRESET_BY_ID, layersOf, WALL_BY_ID, ZONE_BY_ID, pathColor } from './catalog.js';
import { shapeParts } from './objects.js';
import { wallGeometry } from './annotations.js';
import { clipAtMouth, sampleBand, waterLift, widthsOf } from './rivers.js';

const DEG = Math.PI / 180;
const r3 = (v) => Math.round(v * 1000) / 1000; // метры: точность 1 мм

// ---------------------------------------------------------------- запись GLB

const FLOAT = 5126, UINT16 = 5123, UINT32 = 5125;
const ARRAY_BUFFER = 34962, ELEMENT_ARRAY_BUFFER = 34963;

/** Минимальный писатель glTF 2.0: меши, материалы, узлы, сборка в один GLB. */
export class GltfWriter {
  constructor(generator = 'ProtoLevel') {
    this.json = {
      asset: { version: '2.0', generator },
      scene: 0, scenes: [{ nodes: [] }],
      nodes: [], meshes: [], materials: [], accessors: [], bufferViews: [], buffers: [],
    };
    this.chunks = [];
    this.byteLength = 0;
    this.materialIndex = new Map();
  }

  _view(typed, target) {
    const pad = (4 - (this.byteLength % 4)) % 4;
    if (pad) { this.chunks.push(new Uint8Array(pad)); this.byteLength += pad; }
    const bytes = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength);
    this.chunks.push(bytes);
    this.json.bufferViews.push({ buffer: 0, byteOffset: this.byteLength, byteLength: bytes.byteLength, target });
    this.byteLength += bytes.byteLength;
    return this.json.bufferViews.length - 1;
  }

  _accessor(typed, type, componentType, target, withBounds = false) {
    const size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[type];
    const acc = { bufferView: this._view(typed, target), componentType, count: typed.length / size, type };
    if (withBounds) {
      const min = new Array(size).fill(Infinity), max = new Array(size).fill(-Infinity);
      for (let i = 0; i < typed.length; i++) {
        const c = i % size;
        if (typed[i] < min[c]) min[c] = typed[i];
        if (typed[i] > max[c]) max[c] = typed[i];
      }
      acc.min = min.map(Math.fround); acc.max = max.map(Math.fround);
    }
    this.json.accessors.push(acc);
    return this.json.accessors.length - 1;
  }

  /** Материал по цвету (hex, sRGB) с кэшем. opts: { alpha, doubleSided, vertexColors, name }. */
  material(color, { alpha = 1, doubleSided = true, name = null, roughness = 1 } = {}) {
    const key = `${color}|${alpha}|${doubleSided}|${roughness}`;
    if (this.materialIndex.has(key)) return this.materialIndex.get(key);
    const c = new THREE.Color(color); // r, g, b — уже линейные (как требует glTF)
    const m = {
      name: name ?? `color_${new THREE.Color(color).getHexString()}`,
      pbrMetallicRoughness: { baseColorFactor: [r3(c.r), r3(c.g), r3(c.b), alpha], metallicFactor: 0, roughnessFactor: roughness },
      doubleSided,
    };
    if (alpha < 1) m.alphaMode = 'BLEND';
    this.json.materials.push(m);
    const i = this.json.materials.length - 1;
    this.materialIndex.set(key, i);
    return i;
  }

  /**
   * Меш из примитивов: [{ positions: Float32Array, normals?, colors?, indices?, material }].
   * Возвращает индекс меша.
   */
  mesh(name, prims) {
    const primitives = [];
    for (const p of prims) {
      if (!p.positions.length) continue;
      const attributes = { POSITION: this._accessor(p.positions, 'VEC3', FLOAT, ARRAY_BUFFER, true) };
      if (p.normals) attributes.NORMAL = this._accessor(p.normals, 'VEC3', FLOAT, ARRAY_BUFFER);
      if (p.colors) attributes.COLOR_0 = this._accessor(p.colors, 'VEC3', FLOAT, ARRAY_BUFFER);
      const prim = { attributes, mode: 4 };
      if (p.indices) {
        const n = p.positions.length / 3;
        const idx = n <= 65535 && !(p.indices instanceof Uint16Array) ? Uint16Array.from(p.indices) : p.indices;
        prim.indices = this._accessor(idx, 'SCALAR', idx instanceof Uint16Array ? UINT16 : UINT32, ELEMENT_ARRAY_BUFFER);
      }
      if (p.material != null) prim.material = p.material;
      primitives.push(prim);
    }
    if (!primitives.length) return null;
    this.json.meshes.push({ name, primitives });
    return this.json.meshes.length - 1;
  }

  /** Узел; parent — индекс родителя или null (корень сцены). Возвращает индекс. */
  node(def, parent = null) {
    const n = { name: def.name };
    if (def.mesh != null) n.mesh = def.mesh;
    if (def.translation && def.translation.some((v) => v !== 0)) n.translation = def.translation.map(r3);
    if (def.rotation && def.rotation[3] !== 1) n.rotation = def.rotation;
    if (def.scale && def.scale.some((v) => v !== 1)) n.scale = def.scale.map(r3);
    if (def.extras && Object.keys(def.extras).length) n.extras = def.extras;
    this.json.nodes.push(n);
    const i = this.json.nodes.length - 1;
    if (parent == null) this.json.scenes[0].nodes.push(i);
    else (this.json.nodes[parent].children ??= []).push(i);
    return i;
  }

  /** Собрать GLB: заголовок, JSON-чанк, BIN-чанк. */
  toGlb() {
    const json = this.json;
    json.buffers = this.byteLength ? [{ byteLength: this.byteLength }] : [];
    if (!this.byteLength) { delete json.buffers; delete json.bufferViews; delete json.accessors; }
    for (const k of ['meshes', 'materials', 'accessors', 'bufferViews']) if (json[k] && !json[k].length) delete json[k];
    let jsonBytes = new TextEncoder().encode(JSON.stringify(json));
    const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
    const binPad = (4 - (this.byteLength % 4)) % 4;
    const binLen = this.byteLength + binPad;
    const total = 12 + 8 + jsonBytes.length + jsonPad + (binLen ? 8 + binLen : 0);
    const out = new Uint8Array(total);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 0x46546c67, true); // 'glTF'
    dv.setUint32(4, 2, true);
    dv.setUint32(8, total, true);
    dv.setUint32(12, jsonBytes.length + jsonPad, true);
    dv.setUint32(16, 0x4e4f534a, true); // 'JSON'
    out.set(jsonBytes, 20);
    out.fill(0x20, 20 + jsonBytes.length, 20 + jsonBytes.length + jsonPad);
    if (binLen) {
      let o = 20 + jsonBytes.length + jsonPad;
      dv.setUint32(o, binLen, true);
      dv.setUint32(o + 4, 0x004e4942, true); // 'BIN\0'
      o += 8;
      for (const c of this.chunks) { out.set(c, o); o += c.byteLength; }
    }
    return out;
  }
}

/** Разобрать GLB обратно: { json, bin } (для тестов и проверки). */
export function parseGlb(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('not a GLB');
  if (dv.getUint32(8, true) !== bytes.byteLength) throw new Error('GLB length mismatch');
  const jl = dv.getUint32(12, true);
  if (dv.getUint32(16, true) !== 0x4e4f534a) throw new Error('first chunk is not JSON');
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jl)));
  let bin = null;
  if (20 + jl < bytes.byteLength) {
    const bl = dv.getUint32(20 + jl, true);
    if (dv.getUint32(24 + jl, true) !== 0x004e4942) throw new Error('second chunk is not BIN');
    bin = bytes.subarray(28 + jl, 28 + jl + bl);
  }
  return { json, bin };
}

// ---------------------------------------------------------------- геометрия Three → примитив

function primFromGeometry(geo, material) {
  if (!geo.attributes.normal) geo.computeVertexNormals();
  const pos = geo.attributes.position, nrm = geo.attributes.normal;
  return {
    positions: Float32Array.from(pos.array.subarray(0, pos.count * 3)),
    normals: Float32Array.from(nrm.array.subarray(0, nrm.count * 3)),
    indices: geo.index ? Uint32Array.from(geo.index.array) : null,
    material,
  };
}

/** Поворот вокруг Y (градусы) как кватернион [x, y, z, w]; без округления — glTF требует единичную длину. */
const quatY = (deg) => {
  const a = (deg * DEG) / 2;
  return Math.abs(Math.sin(a)) < 1e-12 ? [0, 0, 0, 1] : [0, Math.sin(a), 0, Math.cos(a)];
};

// ---------------------------------------------------------------- рельеф

/** Наибольшая сторона сетки рельефа в GLB (вершин). Больше — прореживаем, чтобы файл не раздувался. */
export const TERRAIN_MAX_VERTS_SIDE = 513;

/** Сетка рельефа: прореживание до maxSide вершин по стороне, цвет вершины — слой поверхности. */
export function terrainPrimitive(terrain, maxSide = TERRAIN_MAX_VERTS_SIDE) {
  const { w: resX, h: resZ, cell, x0, z0, heights: H, splat } = terrain.readRegion(terrain.bounds, { step: terrain.cell });
  const step = Math.max(1, Math.ceil((Math.max(resX, resZ) - 1) / (maxSide - 1)));
  const axis = (res) => {
    const a = [];
    for (let i = 0; i < res - 1; i += step) a.push(i);
    a.push(res - 1);
    return a;
  };
  const xs = axis(resX), zs = axis(resZ);
  const nx = xs.length, nz = zs.length;
  const layerColors = layersOf(terrain).map((l) => new THREE.Color(l.color));
  const positions = new Float32Array(nx * nz * 3), normals = new Float32Array(nx * nz * 3), colors = new Float32Array(nx * nz * 3);
  const h = (ix, iz) => H[iz * resX + ix];
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const ix = xs[i], iz = zs[j], k = (j * nx + i) * 3;
      positions[k] = x0 + ix * cell; positions[k + 1] = h(ix, iz); positions[k + 2] = -(z0 + iz * cell);
      const xw = xs[Math.max(0, i - 1)], xe = xs[Math.min(nx - 1, i + 1)];
      const zsn = zs[Math.max(0, j - 1)], znn = zs[Math.min(nz - 1, j + 1)];
      const dx = (h(xe, iz) - h(xw, iz)) / (Math.max(1, xe - xw) * cell);
      const dz = (h(ix, znn) - h(ix, zsn)) / (Math.max(1, znn - zsn) * cell);
      const len = Math.hypot(dx, 1, dz);
      normals[k] = -dx / len; normals[k + 1] = 1 / len; normals[k + 2] = dz / len;
      const c = layerColors[splat[iz * resX + ix]] ?? layerColors[0];
      colors[k] = c.r; colors[k + 1] = c.g; colors[k + 2] = c.b;
    }
  }
  const indices = new Uint32Array((nx - 1) * (nz - 1) * 6);
  let q = 0;
  for (let j = 0; j < nz - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      // обход против часовой при взгляде сверху (glTF: лицевые грани — CCW)
      const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
      indices[q++] = a; indices[q++] = b; indices[q++] = d;
      indices[q++] = a; indices[q++] = d; indices[q++] = c;
    }
  }
  return { positions, normals, colors, indices, step: step * cell, verts: [nx, nz] };
}

// ---------------------------------------------------------------- дороги и реки

/**
 * Полоса по ломаной (шаг 1 м), как в импортёрах Unity и Godot. width — одна ширина или ширина в каждой точке,
 * lift — подъём над рельефом (число или функция ширины). levelAcross — ровная поперёк (гладь реки в русле).
 * main — река, в которую впадает эта: полоса обрезается у её берега.
 */
export function ribbonPrimitive(points, closed, width, lift, terrain, levelAcross, material, main = null) {
  let band = sampleBand(points, Array.isArray(width) ? width : points.map(() => width), closed, 1);
  if (main) band = clipAtMouth(band, main);
  const line = band.pts;
  const liftAt = typeof lift === 'function' ? lift : () => lift;
  const pos = [];
  for (let i = 0; i < line.length; i++) {
    const half = band.w[i] / 2, up = liftAt(band.w[i]);
    let prev = line[Math.max(0, i - 1)], next = line[Math.min(line.length - 1, i + 1)];
    if (closed && i === 0) prev = line[line.length - 2];
    if (closed && i === line.length - 1) next = line[1];
    let dx = next[0] - prev[0], dz = next[1] - prev[1];
    const l = Math.hypot(dx, dz);
    if (l > 1e-6) { dx /= l; dz /= l; } else { dx = 0; dz = 1; }
    const nx = -dz, nz = dx;
    const [x, z] = line[i];
    const lx = x + nx * half, lz = z + nz * half, rx = x - nx * half, rz = z - nz * half;
    const yc = terrain.heightAt(x, z) + up;
    pos.push(lx, levelAcross ? yc : terrain.heightAt(lx, lz) + up, -lz, rx, levelAcross ? yc : terrain.heightAt(rx, rz) + up, -rz);
  }
  const n = pos.length / 3;
  const indices = [];
  for (let i = 0; i < n / 2 - 1; i++) {
    const L0 = i * 2, R0 = L0 + 1, L1 = L0 + 2, R1 = L0 + 3;
    // нормаль вверх: при взгляде сверху обход L0 → R0 → R1 против часовой
    indices.push(L0, R0, R1, L0, R1, L1);
  }
  const normals = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) normals[i * 3 + 1] = 1;
  const positions = Float32Array.from(pos);
  // ориентацию треугольников выравниваем по факту: нормаль грани должна смотреть вверх
  const idx = Uint32Array.from(indices);
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]];
    const ux = positions[b * 3] - positions[a * 3], uz = positions[b * 3 + 2] - positions[a * 3 + 2];
    const vx = positions[c * 3] - positions[a * 3], vz = positions[c * 3 + 2] - positions[a * 3 + 2];
    if (uz * vx - ux * vz < 0) { idx[t + 1] = c; idx[t + 2] = b; } // y-компонента векторного произведения
  }
  return { positions, normals, indices: idx, material };
}

// ---------------------------------------------------------------- зоны

/** Плоский многоугольник зоны, приподнятый над рельефом на lift в каждой вершине. */
export function zonePrimitive(polygon, terrain, lift, material) {
  const contour = polygon.map(([x, z]) => new THREE.Vector2(x, z));
  const tris = THREE.ShapeUtils.triangulateShape(contour, []);
  const positions = new Float32Array(polygon.length * 3);
  polygon.forEach(([x, z], i) => { positions.set([x, terrain.heightAt(x, z) + lift, -z], i * 3); });
  const normals = new Float32Array(polygon.length * 3);
  for (let i = 0; i < polygon.length; i++) normals[i * 3 + 1] = 1;
  const indices = new Uint32Array(tris.length * 3);
  tris.forEach(([a, b, c], t) => {
    // лицевая сторона вверх: y векторного произведения в координатах glTF (z = −z мира) = ux·vz − uz·vx мира
    const ux = polygon[b][0] - polygon[a][0], uz = polygon[b][1] - polygon[a][1];
    const vx = polygon[c][0] - polygon[a][0], vz = polygon[c][1] - polygon[a][1];
    const ccwWorld = ux * vz - uz * vx > 0;
    indices.set(ccwWorld ? [a, b, c] : [a, c, b], t * 3);
  });
  return { positions, normals, indices, material };
}

// ---------------------------------------------------------------- сцена

const CATEGORY = { structure: 'Blockout', building: 'Buildings', vegetation: 'Vegetation', rock: 'Rocks', prop: 'Props', gameplay: 'Gameplay' };

const common = (e) => {
  const x = {};
  for (const k of ['id', 'name', 'group', 'note']) if (e[k]) x[k] = e[k];
  if (e.tags?.length) x.tags = e.tags;
  if (e.refs?.length) x.refs = e.refs;
  return x;
};
const nodeName = (e) => (e.name ? `${e.id} · ${e.name}` : e.id);

/**
 * Собрать блокаут мира в GLB.
 * opts: { terrain = true, objects = true, scatter = true, walls = true, zones = true, paths = true, notes = true,
 *         terrainMaxSide = TERRAIN_MAX_VERTS_SIDE }
 * Возвращает { glb: Uint8Array, stats }.
 */
export function buildBlockoutGlb(world, opts = {}) {
  const o = { terrain: true, objects: true, scatter: true, walls: true, zones: true, paths: true, notes: true, ...opts };
  const W = new GltfWriter();
  const T = world.terrain;
  const stats = { objects: 0, scatter: 0, walls: 0, zones: 0, paths: 0, notes: 0, terrainStep: null };
  const b = T.bounds;
  const root = W.node({
    name: `ProtoLevel · ${world.name}`,
    extras: {
      format: 'protolevel/blockout', version: 1, world: world.name,
      bounds: { minX: b.minX, minZ: b.minZ, maxX: b.maxX, maxZ: b.maxZ },
      axes: 'glTF: +X east, +Y up, -Z north (world z = -glTF z), meters',
      groups: (world.groups ?? []).map((g) => ({ id: g.id, name: g.name })),
    },
  });
  W.json.scenes[0].name = world.name;

  if (o.terrain) {
    const tp = terrainPrimitive(T, o.terrainMaxSide);
    stats.terrainStep = tp.step;
    const mat = W.material('#ffffff', { doubleSided: false, name: 'terrain' });
    const mesh = W.mesh('terrain', [{ ...tp, material: mat }]);
    W.node({ name: 'Terrain', mesh, extras: { cell: tp.step, size: [T.sizeX, T.sizeZ], vertices: tp.verts } }, root);
  }

  // объекты: меш на пресет (несколько примитивов — части формы), узел на объект
  const presetMesh = new Map();
  const meshFor = (presetId) => {
    if (presetMesh.has(presetId)) return presetMesh.get(presetId);
    const prims = shapeParts(presetId).map(([geo, color]) => primFromGeometry(geo, W.material(color)));
    const m = W.mesh(`preset_${presetId}`, prims);
    presetMesh.set(presetId, m);
    return m;
  };

  if (o.objects && world.objects.length) {
    const objRoot = W.node({ name: 'Objects' }, root);
    const cats = new Map();
    for (const e of world.objects) {
      const p = PRESET_BY_ID[e.preset];
      const cat = CATEGORY[e.kind ?? p?.kind] ?? 'Props';
      if (!cats.has(cat)) cats.set(cat, W.node({ name: cat }, objRoot));
      const extras = { ...common(e), preset: e.preset, kind: e.kind ?? p?.kind };
      if (e.prefab) extras.prefab = e.prefab;
      W.node({
        name: nodeName(e), mesh: meshFor(e.preset),
        translation: [e.pos[0], e.pos[1], -e.pos[2]], rotation: quatY(-e.rotY), scale: e.size,
        extras,
      }, cats.get(cat));
      stats.objects++;
    }
  }

  if (o.scatter) {
    const sc = world.scatter ?? {};
    const ids = Object.keys(sc).filter((id) => sc[id].length);
    if (ids.length) {
      const scRoot = W.node({ name: 'Scatter' }, root);
      for (const id of ids) {
        const p = PRESET_BY_ID[id];
        if (!p) continue;
        const parent = W.node({ name: id, extras: { preset: id, count: sc[id].length } }, scRoot);
        const mesh = meshFor(id);
        sc[id].forEach(([x, z, r, s], i) => {
          W.node({
            name: `${id}_${String(i + 1).padStart(4, '0')}`, mesh,
            translation: [x, T.heightAt(x, z), -z], rotation: quatY(-r), scale: [p.size[0] * s, p.size[1] * s, p.size[2] * s],
          }, parent);
          stats.scatter++;
        });
      }
    }
  }

  if (o.walls && world.walls.length) {
    const wRoot = W.node({ name: 'Walls' }, root);
    for (const e of world.walls) {
      if (e.points.length < 2) continue;
      const t = WALL_BY_ID[e.type] ?? WALL_BY_ID.wall;
      const geo = wallGeometry(e.points, e.closed, e.height, e.thickness, T);
      const mesh = W.mesh(`wall_${e.id}`, [primFromGeometry(geo, W.material(t.color, e.type === 'boundary' ? { alpha: 0.35 } : {}))]);
      W.node({
        name: nodeName(e), mesh,
        extras: { ...common(e), type: e.type, height: e.height, thickness: e.thickness, closed: !!e.closed, points: e.points },
      }, wRoot);
      stats.walls++;
    }
  }

  if (o.zones && world.zones.length) {
    const zRoot = W.node({ name: 'Zones' }, root);
    for (const e of world.zones) {
      if (e.polygon.length < 3) continue;
      const k = ZONE_BY_ID[e.kind] ?? ZONE_BY_ID.area;
      const mesh = W.mesh(`zone_${e.id}`, [zonePrimitive(e.polygon, T, 0.3, W.material(k.color, { alpha: 0.35 }))]);
      W.node({ name: nodeName(e), mesh, extras: { ...common(e), kind: e.kind, polygon: e.polygon } }, zRoot);
      stats.zones++;
    }
  }

  if (o.paths && world.paths.length) {
    const pRoot = W.node({ name: 'Paths' }, root);
    for (const e of world.paths) {
      if (e.points.length < 2) continue;
      const extras = { ...common(e), kind: e.kind, closed: !!e.closed, points: e.points };
      if (e.kind === 'road') extras.surface = e.surface;
      if (e.width) extras.width = e.width;
      if (e.widths) extras.widths = e.widths;
      if (e.joins) extras.joins = e.joins;
      let mesh = null;
      if ((e.kind === 'road' || e.kind === 'river') && e.width > 0) {
        const river = e.kind === 'river';
        // врезанная река: гладь на WATER_FREEBOARD ниже бровки — одна высота воды при любой ширине
        const lift = river && e.carved ? waterLift : river ? 0.15 : 0.05;
        const mat = river ? W.material('#3f79b5', { alpha: 0.8, name: 'water', roughness: 0.15 }) : W.material(pathColor(e));
        const main = river && e.joins ? world.paths.find((p) => p.id === e.joins && p.kind === 'river') : null;
        mesh = W.mesh(`path_${e.id}`, [ribbonPrimitive(e.points, e.closed, river ? widthsOf(e) : e.width, lift, T, river && !!e.carved, mat, main)]);
      }
      const pn = W.node({ name: nodeName(e), mesh, extras }, pRoot);
      if (!mesh) {
        // маршруты, патрули, стрелки: пустые узлы-точки по порядку — из них легко собрать Path3D или сплайн
        e.points.forEach(([x, z], i) => W.node({ name: `${e.id}_p${i}`, translation: [x, T.heightAt(x, z), -z] }, pn));
      }
      stats.paths++;
    }
  }

  if (o.notes && world.notes.length) {
    const nRoot = W.node({ name: 'Notes' }, root);
    for (const e of world.notes) {
      const extras = { ...common(e), text: e.text };
      if (e.attachedTo) extras.attachedTo = e.attachedTo;
      W.node({ name: e.id, translation: [e.pos[0], e.pos[1], -e.pos[2]], extras }, nRoot);
      stats.notes++;
    }
  }

  return { glb: W.toGlb(), stats };
}
