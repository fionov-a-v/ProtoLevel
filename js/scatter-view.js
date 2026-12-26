import * as THREE from 'three';
import { PRESET_BY_ID } from './catalog.js';
import { shapeParts } from './objects.js';
import { pxPerMeter } from './lod.js';

// Разброс в 3D: экземпляры рисуются пачками (InstancedMesh) по участкам карты. Участок за кадром не рисуется,
// а дальний рисуется простыми формами. Правка кистью перестраивает только те участки, где что-то изменилось.

export const CELL = 256;        // сторона участка, м
const LOW_PX = [24, 7];         // самый крупный экземпляр участка меньше стольких пикселей — форма проще / совсем простая
const SLACK = 1.1;              // запас, чтобы форма не мигала на границе расстояний
const DEG = Math.PI / 180;

const mats = new Map();
function mat(color) {
  if (!mats.has(color)) mats.set(color, new THREE.MeshLambertMaterial({ color, flatShading: true }));
  return mats.get(color);
}
const lowMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });

/** Слить части [[геометрия, цвет], ...] в одну с цветом в вершинах: один вызов отрисовки вместо нескольких. */
function merged(parts) {
  const pos = [], nrm = [], col = [], c = new THREE.Color();
  for (const [geo, color] of parts) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    g.computeVertexNormals();
    c.set(color);
    pos.push(...g.attributes.position.array);
    nrm.push(...g.attributes.normal.array);
    for (let i = 0; i < g.attributes.position.count; i++) col.push(c.r, c.g, c.b);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return out;
}

// Простые формы — в том же единичном объёме, что и полные (js/objects.js). Чуть крупнее вписанных:
// у многогранника с малым числом граней силуэт меньше, и лес вдали выглядел бы реже.
const ball = (r, mid) => (mid ? new THREE.IcosahedronGeometry(r * 1.06, 0) : new THREE.OctahedronGeometry(r * 1.2, 0));
const trunk = (r0, r1, h) => new THREE.CylinderGeometry(r0, r1, h, 4, 1, true).translate(0, h / 2, 0);
const LOW = {
  tree: (c, mid) => [...(mid ? [[trunk(.05, .08, .4), '#6b4a2d']] : []), [ball(.5, mid).scale(1, .7, 1).translate(0, .64, 0), c]],
  pine: (c, mid) => [...(mid ? [[trunk(.05, .07, .2), '#5e4128']] : []), [new THREE.ConeGeometry(mid ? .52 : .56, .87, mid ? 6 : 4, 1, true).translate(0, .57, 0), c]],
  bush: (c, mid) => [[ball(.5, mid).translate(0, .5, 0), c]],
  rock: (c, mid) => [[ball(mid ? .5 : .52, mid).translate(0, .45, 0), c]],
};

const shapeCache = new Map();
/** Формы пресета по уровням: полная, простая, совсем простая — каждая как [[геометрия, материал], ...]. */
export function scatterShapes(id) {
  let s = shapeCache.get(id);
  if (!s) {
    const p = PRESET_BY_ID[id], low = LOW[p?.shape];
    const full = shapeParts(id).map(([geo, color]) => [geo, mat(color)]);
    s = [full, ...[true, false].map((mid) => (low ? [[merged(low(p.color, mid)), lowMat]] : full))];
    shapeCache.set(id, s);
  }
  return s;
}

const sameItems = (a, b) => a.length === b.length && a.every((it, i) => it === b[i]);

export class ScatterView {
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.name = 'scatter';
    scene.add(this.group);
    this.cells = new Map(); // presetId → Map(участок → { items, attr, meshes, box, sphere, size, level })
  }

  /** Перестроить экземпляры: все (рельеф мог измениться) или только изменившиеся участки перечисленных пресетов. */
  rebuild(world, ids = null) {
    const sc = world.scatter ?? {};
    for (const id of ids ?? new Set([...Object.keys(sc), ...this.cells.keys()])) this._rebuildPreset(world, id, sc[id] ?? [], !ids);
  }

  _rebuildPreset(world, id, items, force) {
    const by = new Map();
    for (const it of items) {
      const key = `${Math.floor(it[0] / CELL)},${Math.floor(it[1] / CELL)}`, list = by.get(key);
      if (list) list.push(it); else by.set(key, [it]);
    }
    const cells = this.cells.get(id) ?? new Map();
    for (const [key, node] of cells) if (!by.has(key)) { this._drop(node); cells.delete(key); }
    for (const [key, list] of by) {
      let node = cells.get(key);
      if (node && !force && sameItems(node.items, list)) continue;
      if (!node) cells.set(key, node = { items: [], attr: null, meshes: [], box: new THREE.Box3(), sphere: new THREE.Sphere(), size: 0, level: -1 });
      this._fill(world, id, node, list);
    }
    if (cells.size) this.cells.set(id, cells); else this.cells.delete(id);
  }

  _fill(world, id, node, items) {
    const n = items.length, size = PRESET_BY_ID[id].size, T = world.terrain;
    if (!node.attr || node.attr.count < n) {
      for (const m of node.meshes) m.dispose(); // освободить прежний буфер матриц
      node.attr = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(16, Math.ceil(n * 1.5)) * 16), 16);
      for (const m of node.meshes) m.instanceMatrix = node.attr;
    }
    const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), pos = new THREE.Vector3(), scl = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    let big = 0;
    node.box.makeEmpty();
    items.forEach(([x, z, r, s], i) => {
      pos.set(x, T.heightAt(x, z), -z);
      q.setFromAxisAngle(up, -r * DEG);
      scl.set(size[0] * s, size[1] * s, size[2] * s);
      mtx.compose(pos, q, scl).toArray(node.attr.array, i * 16);
      node.box.expandByPoint(pos);
      if (s > big) big = s;
    });
    node.size = Math.max(...size) * big;
    node.box.expandByScalar(node.size); // формы чуть выходят за единичный объём, а поворот — за размер по осям
    node.box.getBoundingSphere(node.sphere);
    node.items = items;
    node.attr.needsUpdate = true;
    if (node.level < 0) this._setLevel(id, node, 0);
    for (const m of node.meshes) m.count = n;
  }

  _setLevel(id, node, level) {
    node.level = level;
    const parts = scatterShapes(id)[level];
    parts.forEach(([geo, material], i) => {
      let m = node.meshes[i];
      if (!m) {
        m = new THREE.InstancedMesh(geo, material, 0);
        m.instanceMatrix = node.attr;
        m.count = node.items.length;
        m.boundingSphere = node.sphere;
        m.matrixAutoUpdate = false;
        m.raycast = () => {}; // экземпляры разброса не выделяются кликом
        node.meshes.push(m);
        this.group.add(m);
      }
      m.geometry = geo;
      m.material = material;
    });
    node.meshes.forEach((m, i) => { m.visible = i < parts.length; });
  }

  /** Перед кадром: выбрать форму каждого участка по тому, сколько пикселей займёт его самый крупный экземпляр. */
  update(camera, height) {
    if (!this.cells.size || !(height > 0)) return;
    const scale = pxPerMeter(camera, height);
    for (const [id, cells] of this.cells) {
      for (const node of cells.values()) {
        const px = node.size * scale(node.box);
        const level = LOW_PX.filter((lim, i) => px < lim * (node.level > i ? SLACK : 1)).length;
        if (level !== node.level) this._setLevel(id, node, level);
      }
    }
  }

  _drop(node) { for (const m of node.meshes) { this.group.remove(m); m.dispose(); } }

  clear() {
    for (const cells of this.cells.values()) for (const node of cells.values()) this._drop(node);
    this.cells.clear();
  }
}
