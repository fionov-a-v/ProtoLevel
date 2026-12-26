import * as THREE from 'three';
import { test, ok, eq, near } from './harness.js';
import { ObjectView } from '../../js/object-view.js';
import { PICK_LAYER, applyTransform, buildObjectMesh, shapeParts } from '../../js/objects.js';
import { normalizeObject } from '../../js/io.js';

const obj = (id, preset, x, z, rotY = 0) => normalizeObject({ id, preset, pos: [x, 0, z], rotY });

/** Сцена с объектами и пачками; seen() — сколько чего рисует камера. */
function stage(list) {
  const scene = new THREE.Scene(), root = new THREE.Group(), cam = new THREE.PerspectiveCamera();
  scene.add(root);
  const view = new ObjectView(scene, root), models = list.map((o) => buildObjectMesh(o));
  models.forEach((g) => root.add(g));
  view.update();
  const seen = () => {
    const calls = [];
    scene.traverseVisible((o) => { if (o.isMesh && o.layers.test(cam.layers)) calls.push(o); });
    return calls;
  };
  const batch = (preset) => view.batches.get(shapeParts(preset));
  const at = (preset, i) => new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().fromArray(batch(preset).attr.array, i * 16));
  return { scene, root, view, models, seen, batch, at };
}

test('object-view: одинаковые объекты рисуются одной командой на деталь', () => {
  const { seen, batch, models } = stage(Array.from({ length: 50 }, (_, i) => obj(`o${i}`, i % 2 ? 'house_small' : 'crate', i * 3, i)));
  eq(seen().length, shapeParts('house_small').length + shapeParts('crate').length, 'команд отрисовки');
  ok(seen().every((m) => m.isInstancedMesh), 'сами модели камера не видит');
  eq(batch('crate').meshes[0].count, 25);
  models.forEach((g, i) => { // матрица экземпляра — та же, что у модели
    const a = batch(i % 2 ? 'house_small' : 'crate').attr.array;
    g.matrixWorld.elements.forEach((v, k) => near(a[(i >> 1) * 16 + k], v, 1e-4));
  });
});

test('object-view: сдвиг, скрытие, удаление и добавление видны в следующем кадре', () => {
  const { root, view, models, batch, at, seen } = stage([obj('a', 'crate', 1, 1), obj('b', 'crate', 2, 2), obj('c', 'crate', 3, 3), obj('t', 'tree', 9, 9)]);
  const attr = batch('crate').attr;
  attr.clearUpdateRanges();
  const v = attr.version;
  view.update();
  eq(attr.version, v, 'без изменений в видеопамять ничего не идёт');
  applyTransform(models[1], obj('b', 'crate', 20, 5));
  view.update();
  near(at('crate', 1).x, 20); near(at('crate', 1).z, -5);
  eq(JSON.stringify(attr.updateRanges), '[{"start":16,"count":16}]', 'только изменённый объект');
  models[0].visible = false;
  view.update();
  eq(batch('crate').meshes[0].count, 2);
  near(at('crate', 0).x, 20);
  models[0].visible = true;
  root.remove(models[2]);
  view.update();
  eq(batch('crate').meshes[0].count, 2);
  near(at('crate', 0).x, 1);
  root.remove(models[3]);
  view.update();
  ok(!batch('tree') && seen().length === shapeParts('crate').length, 'пустая пачка убрана');
  for (let i = 0; i < 100; i++) root.add(buildObjectMesh(obj(`n${i}`, 'crate', i, 50)));
  view.update();
  eq(batch('crate').meshes[0].count, 102);
  ok(batch('crate').meshes.every((m) => m.instanceMatrix === batch('crate').attr), 'после роста у всех деталей новый буфер');
  near(at('crate', 101).x, 99); near(at('crate', 1).x, 20);
});

test('object-view: луч выбора попадает в модель, а не в пачку; призрак рисуется сам', () => {
  const { scene, root, models, seen } = stage([obj('a', 'house_small', 10, 10), obj('b', 'crate', 40, 10)]);
  const ray = new THREE.Raycaster(new THREE.Vector3(10, 50, -10), new THREE.Vector3(0, -1, 0));
  eq(ray.intersectObjects([scene], true).length, 0, 'обычный луч моделей не видит');
  ray.layers.enable(PICK_LAYER);
  const hit = ray.intersectObjects([scene], true)[0];
  eq(hit?.object.parent.userData.objId, 'a');
  const n = seen().length, ghost = buildObjectMesh(obj('g', 'house_small', 0, 0), { ghost: true });
  scene.add(ghost);
  eq(seen().length, n + shapeParts('house_small').length);
  ghost.position.x = 7;
  scene.updateMatrixWorld();
  near(ghost.children[0].getWorldPosition(new THREE.Vector3()).x, 7, 1e-6, 'призрак следует за курсором');
  ok(models[0].children[0].geometry === ghost.children[0].geometry && ghost.children[0].geometry.userData.shared, 'геометрия общая и не освобождается с объектом');
  ok(root.children.length === 2);
});
