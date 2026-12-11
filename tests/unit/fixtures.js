// Общий тестовый мир: склон, все виды сущностей, группа, разброс.
import * as io from '../../js/io.js';

/** Небольшой мир 64×48 м с покатым рельефом и по одной сущности каждого вида. */
export function sampleWorld() {
  const w = io.emptyWorld({ name: 'Тестовый мир', sizeX: 64, sizeZ: 48, baseHeight: 5, maxHeight: 40 });
  const t = w.terrain;
  // склон: высота растёт на север на 0.25 м на метр (25 %)
  for (let iz = 0; iz < t.resZ; iz++) {
    for (let ix = 0; ix < t.resX; ix++) t.heights[iz * t.resX + ix] = 5 + iz * t.cell * 0.25;
  }
  t.splat.fill(0);
  t.splat[0] = 6; // юго-западный угол — вода

  w.objects.push(
    io.normalizeObject({ id: 'house_small_01', preset: 'house_small', name: 'Дом кузнеца', pos: [20, 8, 12], rotY: 90, tags: ['shop'], note: 'Вход с востока', group: 'village' }),
    io.normalizeObject({ id: 'spawn_player_01', preset: 'spawn_player', pos: [5, 5, 5] }),
  );
  w.walls.push(io.normalizeWall({ id: 'wall_01', type: 'fence', points: [[10, 10], [30, 10], [30, 20]], group: 'village' }));
  w.zones.push(io.normalizeZone({ id: 'zone_01', kind: 'combat', polygon: [[40, 30], [60, 30], [60, 45], [40, 45]], refs: ['spawn_player_01'] }));
  w.paths.push(io.normalizePath({ id: 'road_01', kind: 'road', surface: 'gravel', points: [[2, 2], [32, 40]] }));
  w.notes.push(io.normalizeNote({ id: 'note_01', text: 'Кузнец даёт первый квест', pos: [21, 9, 13], attachedTo: 'house_small_01' }));
  w.groups = io.normalizeGroups([{ id: 'village', name: 'Деревня' }], w);
  w.scatter = { tree: [[50, 10, 45, 1.2], [52, 12, 0, 1]], rock: [[55, 5, 10, 0.8]] };
  return w;
}
