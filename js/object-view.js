import * as THREE from 'three';
import { objectMaterial } from './objects.js';

// Объекты в 3D: одинаковые детали всех объектов рисуются одной командой (InstancedMesh), а не каждая своей.
// Сами модели (buildObjectMesh) остаются в сцене: по ним считаются выбор мышью, рамка, гизмо и подписи,
// но лежат на слое PICK_LAYER, который камера не видит.

export class ObjectView {
  /** root — группа, в которой лежат модели объектов. */
  constructor(scene, root) {
    this.root = root;
    this.group = new THREE.Group();
    this.group.name = 'object-batches';
    scene.add(this.group);
    this.batches = new Map(); // части формы (общий массив из shapeParts) → { attr, meshes, n, lo, hi }
  }

  /**
   * Перед кадром: сверить матрицы пачек с моделями. Сверяются все объекты — это дешевле одной команды отрисовки
   * на объект, и не нужно сообщать о каждом перемещении, скрытии и удалении. В видеопамять идёт только изменённое.
   */
  update() {
    this.root.updateMatrixWorld();
    for (const b of this.batches.values()) { b.n = 0; b.lo = Infinity; b.hi = -1; }
    for (const g of this.root.children) {
      const parts = g.userData.parts;
      if (!parts || !g.visible) continue;
      const b = this.batches.get(parts) ?? this._add(parts), i = b.n++;
      if (b.n > b.attr.count) this._grow(b);
      const a = b.attr.array, e = g.matrixWorld.elements;
      let same = true;
      for (let k = 0, o = i * 16; k < 16; k++, o++) if (a[o] !== Math.fround(e[k])) { a[o] = e[k]; same = false; }
      if (!same) { if (i < b.lo) b.lo = i; b.hi = i; }
    }
    for (const [parts, b] of this.batches) {
      if (!b.n) { this._drop(b); this.batches.delete(parts); continue; }
      if (b.hi >= 0) { b.attr.addUpdateRange(b.lo * 16, (b.hi - b.lo + 1) * 16); b.attr.needsUpdate = true; }
      for (const m of b.meshes) m.count = b.n;
    }
  }

  _add(parts) {
    const attr = new THREE.InstancedBufferAttribute(new Float32Array(16 * 16), 16);
    const meshes = parts.map(([geo, color]) => {
      const m = new THREE.InstancedMesh(geo, objectMaterial(color), 0);
      m.instanceMatrix = attr;
      m.frustumCulled = false; // объектов одного вида мало, и они разбросаны по всей карте
      m.matrixAutoUpdate = false;
      m.raycast = () => {};    // мышь выбирает модели, а не пачки
      this.group.add(m);
      return m;
    });
    const b = { attr, meshes, n: 0, lo: Infinity, hi: -1 };
    this.batches.set(parts, b);
    return b;
  }

  _grow(b) {
    const next = new Float32Array(b.attr.array.length * 2);
    next.set(b.attr.array);
    for (const m of b.meshes) m.dispose(); // освободить прежний буфер матриц
    b.attr = new THREE.InstancedBufferAttribute(next, 16);
    for (const m of b.meshes) m.instanceMatrix = b.attr;
  }

  _drop(b) { for (const m of b.meshes) { this.group.remove(m); m.dispose(); } }
}
