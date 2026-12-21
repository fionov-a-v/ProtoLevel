// Общий тестовый мир: склон, все виды сущностей, группа, разброс. И помощники для рельефа в тестах.
import * as io from '../../js/io.js';

/**
 * Задать рельеф по точкам сетки cell (resX × resZ, как в сохранении): height(x, z, ix, iz) → высота,
 * layer(x, z, ix, iz) → слой (без функции — не менять). Запись — через writeRegion, с укрупнением.
 */
export function shapeTerrain(t, height, layer) {
  const r = t.readRegion(t.bounds, { step: t.cell });
  for (let iz = 0; iz < r.h; iz++) {
    for (let ix = 0; ix < r.w; ix++) {
      const i = iz * r.w + ix, x = r.x0 + ix * r.cell, z = r.z0 + iz * r.cell;
      if (height) r.heights[i] = height(x, z, ix, iz);
      if (layer) r.splat[i] = layer(x, z, ix, iz);
    }
  }
  t.writeRegion(r);
}
/** Записать одну точку сетки cell: высоту h и (если задан) слой layer. */
export function setPoint(t, x, z, h, layer) {
  const r = t.readRegion({ minX: x, minZ: z, maxX: x, maxZ: z }, { step: t.cell });
  if (h != null) r.heights[0] = h;
  if (layer != null) r.splat[0] = layer;
  t.writeRegion(r);
}
/** Высота без горизонталей в точке (NaN — точки нет под горизонталями). */
export function baseAt(t, x, z) {
  return t.readRegion({ minX: x, minZ: z, maxX: x, maxZ: z }, { step: t.cell, base: true }).base?.[0] ?? NaN;
}
/** Точки сетки cell всей карты: { w, h, heights, splat, base } — как прежние массивы рельефа. */
export function grid(t) { return t.readRegion(t.bounds, { step: t.cell, base: true }); }

/** Небольшой мир 64×48 м с покатым рельефом и по одной сущности каждого вида. */
export function sampleWorld() {
  const w = io.emptyWorld({ name: 'Тестовый мир', sizeX: 64, sizeZ: 48, baseHeight: 5, maxHeight: 40 });
  const t = w.terrain;
  // склон: высота растёт на север на 0.25 м на метр (25 %); юго-западный угол — вода
  shapeTerrain(t, (x, z, ix, iz) => 5 + iz * t.cell * 0.25, (x, z, ix, iz) => (ix === 0 && iz === 0 ? 6 : 0));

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
