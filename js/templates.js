import { fbm } from './terrain.js';
import { TERRAIN_LAYERS } from './catalog.js';
import { carvePath } from './carve.js';
import { bandDist, syncJoins } from './rivers.js';
import { scatterDab } from './scatter.js';
import { distToPolyline, pointInPolygon } from './geom.js';
import * as io from './io.js';
import { t, localize } from './i18n.js';

// Шаблоны миров для диалога «Новый мир»: готовый пример, с которого удобно начать и на котором видно,
// что умеет редактор и как ИИ читает мир. Строятся кодом (детерминированно, без файлов): рельеф,
// врезанные дороги и реки, объекты, зоны, пути, группы, разброс, заметки.
// Названия и заметки — на языке интерфейса в момент создания (это данные мира, дальше не переводятся).

const LAYER = Object.fromEntries(TERRAIN_LAYERS.map((l) => [l.id, l.index]));
const r1 = (v) => Math.round(v * 10) / 10;
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smoothstep = (a, b, v) => { const x = clamp01((v - a) / (b - a)); return x * x * (3 - 2 * x); };

/** Детерминированный генератор случайных чисел (mulberry32): шаблон каждый раз одинаковый. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** Заполнить высоты функцией h(x, z). */
function shape(T, h) {
  const g = T.readRegion(T.bounds);
  for (let iz = 0; iz < g.h; iz++) {
    for (let ix = 0; ix < g.w; ix++) {
      g.heights[iz * g.w + ix] = Math.min(T.maxHeight, Math.max(0, h(g.x0 + ix * g.cell, g.z0 + iz * g.cell)));
    }
  }
  T.writeRegion(g);
}

/** Раскрасить слои функцией layer(x, z, h, slope°) → id слоя. */
function paint(T, layer) {
  const g = T.readRegion(T.bounds), d = g.cell;
  for (let iz = 0; iz < g.h; iz++) {
    for (let ix = 0; ix < g.w; ix++) {
      const x = g.x0 + ix * d, z = g.z0 + iz * d;
      const gx = (T.heightAt(x + d, z) - T.heightAt(x - d, z)) / (2 * d);
      const gz = (T.heightAt(x, z + d) - T.heightAt(x, z - d)) / (2 * d);
      const slope = Math.atan(Math.hypot(gx, gz)) * 180 / Math.PI;
      g.splat[iz * g.w + ix] = LAYER[layer(x, z, g.heights[iz * g.w + ix], slope)] ?? 0;
    }
  }
  T.writeRegion(g);
}

/** Ровная площадка радиуса r на высоте h с плавным переходом шириной fade. */
function pad(T, cx, cz, r, h, fade = 6) {
  const g = T.readRegion({ minX: cx - r - fade, minZ: cz - r - fade, maxX: cx + r + fade, maxZ: cz + r + fade });
  if (!g) return;
  for (let iz = 0; iz < g.h; iz++) {
    for (let ix = 0; ix < g.w; ix++) {
      const x = g.x0 + ix * g.cell, z = g.z0 + iz * g.cell;
      const d = Math.hypot(x - cx, z - cz);
      if (d >= r + fade) continue;
      const k = 1 - smoothstep(r, r + fade, d);
      const i = iz * g.w + ix;
      g.heights[i] += (h - g.heights[i]) * k;
    }
  }
  T.writeRegion(g);
}

/** Сборщик мира: id по порядку, объекты ставятся на рельеф. */
function builder(world) {
  const counters = {};
  const nextId = (base) => {
    counters[base] = (counters[base] ?? 0) + 1;
    return `${base}_${String(counters[base]).padStart(2, '0')}`;
  };
  const T = () => world.terrain;
  return {
    object(preset, x, z, rotY = 0, extra = {}) {
      const o = io.normalizeObject({ id: extra.id ?? nextId(preset), preset, pos: [r1(x), r1(T().heightAt(x, z)), r1(z)], rotY, ...extra });
      world.objects.push(o);
      return o;
    },
    wall(type, points, extra = {}) {
      const w = io.normalizeWall({ id: extra.id ?? nextId(type), type, points, ...extra });
      world.walls.push(w);
      return w;
    },
    zone(kind, polygon, extra = {}) {
      const zn = io.normalizeZone({ id: extra.id ?? nextId(`zone_${kind}`), kind, polygon, ...extra });
      world.zones.push(zn);
      return zn;
    },
    path(kind, points, extra = {}) {
      const p = io.normalizePath({ id: extra.id ?? nextId(kind), kind, points, ...extra });
      world.paths.push(p);
      return p;
    },
    note(x, z, text, extra = {}) {
      const n = io.normalizeNote({ id: extra.id ?? nextId('note'), text, pos: [r1(x), r1(T().heightAt(x, z)), r1(z)], ...extra });
      world.notes.push(n);
      return n;
    },
    group(id, name) {
      world.groups.push({ id, name, hidden: false, locked: false });
      return id;
    },
  };
}

/** Врезать дорогу/реку в рельеф и пометить её врезанной (world — для притоков: выход к воде главной реки). */
function carve(T, p, world = null) {
  carvePath(T, p, world);
  p.carved = true;
}

/** Покрасить реку: вода в русле, песок по берегам — только около неё, на сетке её русла. */
function paintRiver(T, p, sand = 1.5) {
  const pad = p.width / 2 + sand + 1;
  const xs = p.points.map((q) => q[0]), zs = p.points.map((q) => q[1]);
  const g = T.readRegion({ minX: Math.min(...xs) - pad, minZ: Math.min(...zs) - pad, maxX: Math.max(...xs) + pad, maxZ: Math.max(...zs) + pad });
  for (let iz = 0; iz < g.h; iz++) {
    for (let ix = 0; ix < g.w; ix++) {
      const e = bandDist(p, g.x0 + ix * g.cell, g.z0 + iz * g.cell);
      if (e < 0) g.splat[iz * g.w + ix] = LAYER.water;
      else if (e < sand) g.splat[iz * g.w + ix] = LAYER.sand;
    }
  }
  T.writeRegion(g);
}

/** Разброс по области: мазки кисти по сетке точек внутри полигона. */
function scatterIn(world, polygon, presets, { density, step = 14, sizeVar = 0.25, maxSlope = 35, rnd }) {
  const xs = polygon.map((p) => p[0]), zs = polygon.map((p) => p[1]);
  for (let x = Math.min(...xs); x <= Math.max(...xs); x += step) {
    for (let z = Math.min(...zs); z <= Math.max(...zs); z += step) {
      const jx = x + (rnd() - 0.5) * step * 0.6, jz = z + (rnd() - 0.5) * step * 0.6;
      if (!pointInPolygon([jx, jz], polygon)) continue;
      scatterDab(world, jx, jz, { presets, radius: step * 0.6, density, sizeVar, avoidRoads: true, maxSlope }, rnd);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Деревня у реки: открытый мир, 256 × 256 м. Река с юга на север, деревня на восточном берегу,
// гравийная дорога с юга, тропа на холм с целью, лес с волками на западе.
function village() {
  const rnd = rng(7);
  const world = io.emptyWorld({ name: t('Деревня у реки'), size: 256, baseHeight: 6, maxHeight: 40 });
  const T = world.terrain;
  const b = builder(world);
  const river = [[78, 256], [70, 220], [82, 180], [72, 140], [88, 100], [80, 60], [96, 24], [92, 0]];
  shape(T, (x, z) => {
    const hill = 14 * Math.exp(-((x - 215) ** 2 + (z - 215) ** 2) / (2 * 34 ** 2));
    const west = 5 * smoothstep(60, 0, x);
    const valley = -3 * (1 - smoothstep(0, 40, distToPolyline([x, z], river, false)));
    return 7 + (fbm(x / 45, z / 45) - 0.5) * 6 + hill + west + valley;
  });
  pad(T, 168, 128, 30, 8, 14);

  // выше деревни река разливается в плёс — туда впадает ручей с холма
  const rv = b.path('river', river, { id: 'river_01', name: t('Тихая'), widths: [7, 8, 14, 9, 8, 8, 10, 8] });
  carve(T, rv);
  const road = b.path('road', [[176, 0], [172, 40], [164, 80], [166, 108]], { id: 'road_01', surface: 'gravel', name: t('Южный тракт') });
  carve(T, road);
  const trail = b.path('road', [[182, 144], [196, 170], [206, 196], [214, 214]], { id: 'trail_01', surface: 'trail', name: t('Тропа на холм') });
  carve(T, trail);

  paint(T, (x, z, h, slope) => {
    const dr = bandDist(rv, x, z); // от края воды
    if (dr < 0) return 'water';
    if (dr < 4) return 'sand';
    if (distToPolyline([x, z], road.points, false) < 3) return 'road';
    if (distToPolyline([x, z], trail.points, false) < 1.5) return 'dirt';
    if (Math.hypot(x - 168, z - 128) < 22) return 'dirt';
    if (slope > 28) return 'rock';
    if (x < 55) return 'forest';
    return 'grass';
  });
  // ручей узкий — его русло на сетке 0,5 м; врезается после окраски, чтобы мелкая сетка не легла на всю карту
  const brook = b.path('river', [[192, 206], [166, 198], [130, 188], [82, 180]], { id: 'river_02', name: t('Ручей'), widths: [2, 3, 3.5, 4], joins: 'river_01' });
  syncJoins(world);
  carve(T, brook, world);
  paintRiver(T, brook);

  const vil = b.group('group_village', t('Деревня'));
  const houses = [[150, 140, 90], [150, 118, 90], [186, 140, 270], [186, 116, 270], [160, 106, 0], [176, 150, 180]];
  houses.forEach(([x, z, r]) => b.object('house_small', x, z, r, { group: vil }));
  b.object('house_large', 168, 152, 180, { id: 'tavern', name: t('Таверна «Тихая заводь»'), group: vil, tags: ['quest_hub'],
    note: t('Здесь игрок получает первое задание. Внутри стойка трактирщика и доска объявлений.') });
  b.object('npc', 172, 128, 200, { id: 'npc_smith', name: t('Кузнец'), group: vil, note: t('Даёт квест «Волки в лесу». Стоит у наковальни.') });
  b.object('tower', 192, 100, 225, { id: 'watchtower', name: t('Сторожевая башня'), group: vil });
  [[158, 132], [176, 124], [164, 146]].forEach(([x, z], i) => b.object(i === 1 ? 'barrel' : 'crate', x, z, rnd() * 90, { group: vil }));
  b.object('light', 166, 114, 0, { group: vil });
  b.object('light', 170, 142, 0, { group: vil });
  b.wall('fence', [[140, 96], [140, 160], [198, 160], [198, 96]], { group: vil });

  b.object('spawn_player', 176, 6, 0, { id: 'spawn_player' });
  b.object('objective', 214, 216, 0, { id: 'obj_hill', name: t('Старый алтарь'), note: t('Цель первого квеста: принести сюда волчью шкуру.') });
  for (const [x, z] of [[24, 150], [36, 110], [20, 70]]) b.object('spawn_enemy', x, z, 90, { tags: ['wolf'] });
  b.object('loot', 30, 200, 0, { name: t('Тайник охотника') });

  b.zone('area', [[136, 92], [202, 92], [202, 164], [136, 164]], { id: 'zone_village', name: t('Деревня'), group: vil });
  b.zone('safe', [[140, 96], [198, 96], [198, 160], [140, 160]], { id: 'zone_safe', group: vil, note: t('Враги в деревню не заходят.') });
  b.zone('spawn_area', [[6, 50], [56, 50], [56, 220], [6, 220]], { id: 'zone_wolves', name: t('Волчий лес'), refs: ['spawn_enemy_01', 'spawn_enemy_02', 'spawn_enemy_03'] });
  b.zone('quest', [[196, 198], [234, 198], [234, 234], [196, 234]], { id: 'zone_altar', refs: ['obj_hill'] });
  b.path('route', [[176, 8], [168, 70], [166, 112], [168, 128], [196, 170], [214, 212]], { id: 'route_main', note: t('Основной маршрут игрока: дорога → деревня → холм.') });

  scatterIn(world, [[4, 4], [58, 4], [62, 250], [4, 252]], ['tree', 'tree_pine', 'bush'], { density: 0.9, rnd });
  scatterIn(world, [[200, 4], [252, 4], [252, 180], [210, 190]], ['tree', 'bush', 'rock'], { density: 0.25, rnd });
  scatterIn(world, [[100, 170], [190, 175], [200, 252], [96, 252]], ['tree', 'bush'], { density: 0.2, rnd });

  b.note(92, 128, t('Брод через реку: здесь можно перейти вброд. Мост — позже.'), { attachedTo: 'river_01' });
  b.note(120, 20, t('Подумать: засада разбойников у дороги?'));
  return world;
}

// Арена: 128 × 128 м, ровная площадка для боя команда на команду. Симметричные укрытия,
// центральная платформа с рампами, спавны на юге и севере, граница по периметру.
function arena() {
  const rnd = rng(11);
  const world = io.emptyWorld({ name: t('Арена'), size: 128, baseHeight: 2, maxHeight: 20 });
  const T = world.terrain;
  const b = builder(world);
  shape(T, (x, z) => {
    const edge = Math.min(x, z, 128 - x, 128 - z);
    return 2 + 6 * smoothstep(10, 0, edge) + (fbm(x / 20, z / 20) - 0.5) * 0.3;
  });
  paint(T, (x, z) => {
    const edge = Math.min(x, z, 128 - x, 128 - z);
    if (edge < 8) return 'rock';
    if (Math.abs(x - 64) < 18 && Math.abs(z - 64) < 18) return 'sand';
    if (Math.abs(x - 64) < 4 || Math.abs(z - 64) < 4) return 'dirt';
    return 'grass';
  });

  b.wall('boundary', [[10, 10], [118, 10], [118, 118], [10, 118]], { id: 'boundary', closed: true, height: 6 });
  const mid = b.group('group_center', t('Центр'));
  b.object('platform', 64, 64, 0, { id: 'center_platform', size: [12, 2, 12], group: mid, note: t('Ключевая точка: держать центр — контроль карты.') });
  b.object('ramp', 64, 54, 0, { size: [4, 2, 8], group: mid });
  b.object('ramp', 64, 74, 180, { size: [4, 2, 8], group: mid });
  b.object('pillar', 56, 56, 0, { group: mid });
  b.object('pillar', 72, 72, 0, { group: mid });

  // зеркально для двух команд: (x, z) и (128 − x, 128 − z)
  const sym = (fn) => { fn(false); fn(true); };
  sym((m) => {
    const P = (x, z) => (m ? [128 - x, 128 - z] : [x, z]);
    const rot = (r) => (m ? (r + 180) % 360 : r);
    b.object(m ? 'spawn_enemy' : 'spawn_player', ...P(64, 16), rot(0), { tags: [m ? 'team_b' : 'team_a'] });
    b.object(m ? 'spawn_enemy' : 'spawn_player', ...P(52, 18), rot(0), { tags: [m ? 'team_b' : 'team_a'] });
    b.object(m ? 'spawn_enemy' : 'spawn_player', ...P(76, 18), rot(0), { tags: [m ? 'team_b' : 'team_a'] });
    b.wall('half_wall', [P(46, 34), P(58, 34)]);
    b.wall('half_wall', [P(70, 34), P(82, 34)]);
    b.wall('wall', [P(26, 44), P(26, 60)]);
    b.wall('wall', [P(102, 44), P(102, 60)]);
    for (const [x, z] of [[36, 50], [92, 50], [44, 76], [84, 76]]) b.object('block', ...P(x, z), rot(0), { size: [3, 2, 3] });
    b.object('crate', ...P(30, 30), rnd() * 90);
    b.object('crate', ...P(98, 30), rnd() * 90);
    b.object('loot', ...P(20, 64), 0, { tags: ['ammo'] });
  });
  b.zone('combat', [[30, 30], [98, 30], [98, 98], [30, 98]], { id: 'zone_center', name: t('Центр арены') });
  b.zone('safe', [[40, 10], [88, 10], [88, 24], [40, 24]], { id: 'zone_base_a', name: t('База A') });
  b.zone('safe', [[40, 104], [88, 104], [88, 118], [40, 118]], { id: 'zone_base_b', name: t('База B') });
  b.path('arrow', [[24, 24], [18, 64], [24, 104]], { id: 'flank_west', name: t('Западный фланг') });
  b.path('arrow', [[104, 24], [110, 64], [104, 104]], { id: 'flank_east', name: t('Восточный фланг') });
  b.note(64, 40, t('Линия укрытий у базы: полстены — видно противника, но пули не проходят.'));
  b.note(14, 64, t('Патроны на флангах — повод уйти из центра.'), { attachedTo: 'loot_01' });
  return world;
}

// Горный перевал: линейный уровень 384 × 128 м с запада на восток. Ущелье, тропа вдоль него,
// чекпоинты, засада в середине, триггер катсцены на седловине, цель на восточном выходе.
function pass() {
  const rnd = rng(23);
  const world = io.emptyWorld({ name: t('Горный перевал'), sizeX: 384, sizeZ: 128, baseHeight: 10, maxHeight: 90 });
  const T = world.terrain;
  const b = builder(world);
  const cz = (x) => 64 + 26 * Math.sin(x / 62);
  const center = [];
  for (let x = 0; x <= 384; x += 16) center.push([x, r1(cz(x))]);
  shape(T, (x, z) => {
    const floor = 12 + 22 * Math.sin(Math.PI * clamp01(x / 384)); // седловина в середине
    const d = Math.abs(z - cz(x));
    const walls = 55 * smoothstep(14, 46, d) + (fbm(x / 30, z / 30) - 0.5) * 14 * smoothstep(10, 30, d);
    return floor + walls + (fbm(x / 12, z / 12) - 0.5) * 1.5;
  });
  const trailPts = center.map(([x, z]) => [Math.min(380, Math.max(4, x)), z]);
  const trail = b.path('road', trailPts, { id: 'trail_main', surface: 'trail', name: t('Тропа через перевал') });
  carve(T, trail);
  pad(T, 192, cz(192), 12, T.heightAt(192, cz(192)), 8);
  paint(T, (x, z, h, slope) => {
    if (distToPolyline([x, z], trail.points, false) < 1.6) return 'dirt';
    if (h > 74) return 'snow';
    if (slope > 30) return 'rock';
    if (Math.abs(z - cz(x)) < 22) return 'grass';
    return 'forest';
  });

  b.object('spawn_player', 6, cz(6), 90, { id: 'spawn_player' });
  b.object('checkpoint', 120, cz(120), 90, { id: 'cp_01' });
  b.object('checkpoint', 260, cz(260), 90, { id: 'cp_02' });
  b.object('objective', 376, cz(376), 90, { id: 'obj_exit', name: t('Выход из ущелья'), note: t('Конец уровня: переход на следующую карту.') });

  const camp = b.group('group_camp', t('Лагерь разбойников'));
  const ax = 192, az = cz(192);
  b.object('spawn_enemy', ax - 6, az + 4, 270, { group: camp });
  b.object('spawn_enemy', ax + 6, az - 3, 270, { group: camp });
  b.object('spawn_enemy', ax + 2, az + 8, 250, { group: camp });
  b.object('crate', ax - 2, az - 6, 20, { group: camp });
  b.object('barrel', ax + 1, az - 7, 0, { group: camp });
  b.object('loot', ax + 9, az + 2, 0, { group: camp, name: t('Добыча разбойников') });
  b.object('light', ax, az, 0, { group: camp, note: t('Костёр: свет виден издалека.') });
  b.wall('half_wall', [[ax - 14, az - 6], [ax - 14, az + 6]], { group: camp, note: t('Баррикада из телег.') });
  b.zone('combat', [[ax - 22, az - 16], [ax + 22, az - 16], [ax + 22, az + 16], [ax - 22, az + 16]], { id: 'zone_ambush', name: t('Засада'), group: camp });
  b.path('patrol', [[ax - 30, cz(ax - 30)], [ax, az], [ax + 30, cz(ax + 30)]], { id: 'patrol_camp', refs: ['spawn_enemy_01'] });
  b.zone('trigger', [[150, cz(150) - 14], [160, cz(160) - 14], [160, cz(160) + 14], [150, cz(150) + 14]], {
    id: 'trigger_view', name: t('Вид на лагерь'), note: t('Катсцена: камера показывает лагерь внизу, герой замечает дым.'),
  });
  b.path('route', trailPts, { id: 'route_main' });
  b.object('cliff', 300, cz(300) + 20, 30, { size: [14, 12, 8] });
  b.object('rock', 80, cz(80) - 10, 0);

  scatterIn(world, [[0, 0], [384, 0], [384, 128], [0, 128]], ['tree_pine', 'rock'], { density: 0.35, step: 16, maxSlope: 32, rnd });
  b.note(330, cz(330), t('Узкое место: сюда можно поставить обвал, который отрезает путь назад.'), { attachedTo: 'trail_main' });
  return world;
}

export const TEMPLATES = [
  { id: 'empty', label: 'Пустой мир', description: 'Ровная карта выбранного размера' }, // i18n-key
  { id: 'village', label: 'Деревня у реки', description: '256 × 256 м: река, дорога, деревня, лес, квест на холме', build: village }, // i18n-key
  { id: 'arena', label: 'Арена', description: '128 × 128 м: симметричная карта для боя команда на команду', build: arena }, // i18n-key
  { id: 'pass', label: 'Горный перевал', description: '384 × 128 м: линейный уровень — ущелье, тропа, засада, чекпоинты', build: pass }, // i18n-key
];
localize(TEMPLATES);

/** Построить мир по шаблону; для 'empty' — пустой мир с параметрами opts (как io.emptyWorld). */
export function worldFromTemplate(id, opts = {}) {
  const tpl = TEMPLATES.find((x) => x.id === id);
  if (!tpl?.build) return io.emptyWorld(opts);
  const world = tpl.build();
  if (opts.name) world.name = opts.name;
  world.groups = io.normalizeGroups(world.groups, world);
  return world;
}
