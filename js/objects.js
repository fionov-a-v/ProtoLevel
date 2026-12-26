import * as THREE from 'three';
import { PRESET_BY_ID } from './catalog.js';

// Каждая форма строится в единичном объёме: x,z ∈ [-0.5, 0.5], y ∈ [0, 1],
// затем группа масштабируется до size. Локальная «вперёд» (+Z Unity) = -Z Three.

/** Слой моделей объектов: камера его не видит (рисуют пачки, js/object-view.js), а луч выбора — видит. */
export const PICK_LAYER = 1;

const matCache = new Map();
export function objectMaterial(color, ghost = false) {
  const key = color + (ghost ? ':g' : '');
  let m = matCache.get(key);
  if (!m) {
    m = new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide, flatShading: true });
    if (ghost) { m.transparent = true; m.opacity = 0.45; m.depthWrite = false; }
    matCache.set(key, m);
  }
  return m;
}
const shade = (c, k) => '#' + new THREE.Color(c).multiplyScalar(k).getHexString();

const box = (w, h, d, x = 0, y = 0, z = 0) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);

function trisGeo(tris) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(tris.flat(), 3));
  g.computeVertexNormals();
  return g;
}

function rampGeo() {
  const A = [-.5, 0, .5], B = [.5, 0, .5], C = [.5, 0, -.5], D = [-.5, 0, -.5], E = [-.5, 1, -.5], F = [.5, 1, -.5];
  return trisGeo([A, D, C, A, C, B, D, E, F, D, F, C, A, B, F, A, F, E, A, E, D, B, C, F]);
}
function roofGeo(y0) {
  const o = 0.54;
  const a = [-o, y0, o], b = [o, y0, o], c = [o, y0, -o], d = [-o, y0, -o], e = [-o, 1, 0], f = [o, 1, 0];
  return trisGeo([a, b, f, a, f, e, d, e, f, d, f, c, a, e, d, b, c, f]);
}
function rockGeo() {
  const g = new THREE.DodecahedronGeometry(0.5, 1);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const s = Math.sin(x * 91.7 + y * 47.3 + z * 13.1) * 43758.5453;
    const k = 0.82 + 0.3 * (s - Math.floor(s));
    p.setXYZ(i, x * k, y * k, z * k);
  }
  g.computeVertexNormals();
  return g.translate(0, 0.45, 0);
}

const SHAPES = {
  box: (c) => [[box(1, 1, 1, 0, .5, 0), c]],
  cylinder: (c) => [[new THREE.CylinderGeometry(.5, .5, 1, 20).translate(0, .5, 0), c]],
  bush: (c) => [[new THREE.IcosahedronGeometry(.5, 1).translate(0, .5, 0), c]],
  ramp: (c) => [[rampGeo(), c]],
  stairs: (c) => {
    const n = 6, parts = [];
    for (let i = 0; i < n; i++) {
      const h = (i + 1) / n, d = 1 / n;
      parts.push([box(1, h, d, 0, h / 2, 0.5 - d * (i + 0.5)), i % 2 ? c : shade(c, 0.9)]);
    }
    return parts;
  },
  house: (c) => [
    [box(1, .62, 1, 0, .31, 0), c],
    [roofGeo(.62), shade('#a0493a', 1)],
    [box(.18, .34, .04, 0, .17, -.5), '#3b2a1e'],
  ],
  tower: (c) => [
    [new THREE.CylinderGeometry(.45, .5, .82, 16).translate(0, .41, 0), c],
    [new THREE.CylinderGeometry(.55, .55, .06, 16).translate(0, .85, 0), shade(c, 0.8)],
    [new THREE.ConeGeometry(.58, .12, 16).translate(0, .94, 0), '#8f3d31'],
    [box(.16, .1, .04, 0, .05, -.48), '#3b2a1e'],
  ],
  tree: (c) => [
    [new THREE.CylinderGeometry(.05, .08, .4, 8).translate(0, .2, 0), '#6b4a2d'],
    [new THREE.IcosahedronGeometry(.5, 1).scale(1, .7, 1).translate(0, .64, 0), c],
  ],
  pine: (c) => [
    [new THREE.CylinderGeometry(.05, .07, .2, 8).translate(0, .1, 0), '#5e4128'],
    [new THREE.ConeGeometry(.5, .85, 10).translate(0, .575, 0), c],
  ],
  rock: (c) => [[rockGeo(), c]],
  lamp: (c) => [
    [new THREE.CylinderGeometry(.12, .12, .85, 8).translate(0, .425, 0), '#3a3a3a'],
    [new THREE.SphereGeometry(.4, 12, 8).scale(1, .1 / .4 * 1, 1).translate(0, .92, 0), c],
  ],
  spawn: (c) => [
    [new THREE.CylinderGeometry(.5, .5, .03, 24).translate(0, .015, 0), c],
    [new THREE.ConeGeometry(.25, .5, 3).rotateX(-Math.PI / 2).scale(1, .25, 1).translate(0, .05, -.2), shade(c, 0.6)],
    [new THREE.CylinderGeometry(.04, .04, .8, 6).translate(0, .45, 0), c],
    [new THREE.SphereGeometry(.15, 10, 8).translate(0, .9, 0), c],
  ],
  capsule: (c) => [
    [new THREE.CapsuleGeometry(.5, 1, 4, 12).scale(1, .5, 1).translate(0, .5, 0), c],
    [box(.4, .08, .3, 0, .8, -.45), '#1c2733'],
  ],
  chest: (c) => [
    [box(1, .62, 1, 0, .31, 0), shade(c, 0.7)],
    [box(1.04, .3, 1.04, 0, .74, 0), c],
    [box(.14, .2, .06, 0, .62, -.52), '#3a2c10'],
  ],
  flag: (c) => [
    [box(.5, .04, .5, 0, .02, 0), '#555'],
    [new THREE.CylinderGeometry(.04, .04, 1, 6).translate(0, .5, 0), '#ddd'],
    [box(.5, .28, .03, .27, .84, 0), c],
  ],
};

const partsCache = new Map();
/** Части формы пресета в единичном объёме: [[geometry, color], ...]. Массив и геометрия общие для всех — не менять. */
export function shapeParts(presetId) {
  const preset = PRESET_BY_ID[presetId], color = preset?.color ?? '#ff00ff', shape = SHAPES[preset?.shape] ? preset.shape : 'box';
  const key = `${shape}|${color}`;
  let parts = partsCache.get(key);
  if (!parts) {
    parts = SHAPES[shape](color);
    for (const [geo] of parts) geo.userData.shared = true; // disposeVisual такую не освобождает
    partsCache.set(key, parts);
  }
  return parts;
}

/**
 * Создать Three-группу для объекта мира. obj: {preset, pos, rotY, size}. Полупрозрачный «призрак» под курсором рисуется
 * сам, остальные — пачками. Их матрица обновляется только явно (applyTransform или group.updateMatrix()), не в каждом кадре.
 */
export function buildObjectMesh(obj, { ghost = false } = {}) {
  const parts = shapeParts(obj.preset);
  const group = new THREE.Group();
  group.matrixAutoUpdate = ghost;
  for (const [geo, c] of parts) {
    const m = new THREE.Mesh(geo, objectMaterial(c, ghost));
    m.matrixAutoUpdate = false;
    if (!ghost) m.layers.set(PICK_LAYER);
    group.add(m);
  }
  group.userData.objId = obj.id;
  group.userData.parts = parts;
  applyTransform(group, obj);
  return group;
}

export function applyTransform(group, obj) {
  group.position.set(obj.pos[0], obj.pos[1], -obj.pos[2]);
  group.rotation.set(0, -obj.rotY * Math.PI / 180, 0);
  group.scale.set(obj.size[0], obj.size[1], obj.size[2]);
  group.updateMatrix();
}

/** Прочитать трансформ группы обратно в объект (мировые координаты Unity). */
export function readTransform(group, obj) {
  const r = (v) => Math.round(v * 100) / 100;
  obj.pos = [r(group.position.x), r(group.position.y), r(-group.position.z)];
  let deg = -group.rotation.y * 180 / Math.PI;
  deg = ((deg % 360) + 360) % 360;
  obj.rotY = Math.round(deg * 10) / 10;
  obj.size = [r(Math.max(0.05, group.scale.x)), r(Math.max(0.05, group.scale.y)), r(Math.max(0.05, group.scale.z))];
}
