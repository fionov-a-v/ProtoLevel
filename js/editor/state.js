// Общее состояние редактора: настройки инструментов (state) и изменяемые данные сессии (app).
// Модули редактора (js/main.js, js/editor/*) читают и меняют их здесь, а не через свои переменные.

/** Настройки инструментов и панелей (что выбрано слева). */
export const state = {
  tool: 'select',          // select | terrain | place | wall | zone | path | note | scatter | ruler
  brush: 'raise',
  radius: 8,
  strength: 0.35,
  layer: 4,
  placePreset: null,
  ghostRot: 0,
  detail: 1,               // кисть «Детализация»: 1 | 0.5 (шаг сетки, м) | 'coarse' (огрубить)
  detailShape: 'brush',    // «Детализация» кистью ('brush') или рамкой ('box')
  flattenFixed: false,
  flattenHeight: 5,
  snap: true,
  ground: true,
  wallType: 'wall',
  zoneKind: 'combat',
  pathKind: 'route',
  terrainLine: null, // ditch | river — рисуются ломаной из панели рельефа
  roadSurface: 'dirt',
  ditch: { width: 4, depth: 1, bottomWidth: 1, edge: 'smooth' },
  scatterPresets: ['tree'],
  scatterRadius: 15,
  scatterDensity: 1,
  scatterHeights: {},       // { [presetId]: [мин, макс] } — высота экземпляров разброса, м
  scatterAvoid: true,
  scatterSlope: true,
  extendStep: 128,          // шаг расширения для кнопок С/Ю/З/В панели «Мир», м
  extendHeight: null, // null — базовая высота текущей карты
  extendKeep: true,         // новая полоса продолжает рельеф края (иначе — ровная, на базовой высоте карты)
  minimap: true,
  panel: 'select',          // панель слева: инструмент, 'objects' или 'world'
};

/** Изменяемое состояние сессии. */
export const app = {
  world: null,          // текущий мир (см. io.emptyWorld)
  selectedId: null,     // «главный» выбранный (его показывает инспектор)
  selection: new Set(), // все выбранные id (рамка, Shift/Ctrl+клик)
  activeVertex: null,   // { id, index } — выбранная вершина полилинии
  draft: null,          // { type, points } — рисуемая стена/зона/путь
  draftVis: null,       // её 3D-вид
  hit: null,            // точка рельефа под курсором { x, y, z } или null
  ghost: null,          // полупрозрачный объект под курсором при установке пресета
  renderer: null,       // WebGLRenderer или View2DRenderer (2D-режим)
  mode2d: false,        // 2D-режим без WebGL
  mode2dReason: '',     // почему 2D-режим (для подсказок)
  camera: null,         // активная камера (перспективная или сверху)
  topView: false,       // вид сверху
};
