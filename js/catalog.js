// Словари ProtoLevel. Это «язык», на котором редактор, ИИ и импортёр Unity
// договариваются о смысле объектов. ID пресетов и слоёв — стабильные, не переименовывать.
// Подписи (label, description, hint) — русские исходники; перевод отдаёт localize() из i18n.js.
import { localize, t } from './i18n.js';

export const SCHEMA_VERSION = 1;

export const TERRAIN_LAYERS = [
  { index: 0, id: 'grass',  label: 'Трава',   color: '#6f9e4c', char: 'G' },
  { index: 1, id: 'forest', label: 'Лес/мох', color: '#4b6e36', char: 'F' },
  { index: 2, id: 'dirt',   label: 'Земля',   color: '#8a6a45', char: 'D' },
  { index: 3, id: 'sand',   label: 'Песок',   color: '#d6c189', char: 'S' },
  { index: 4, id: 'road',   label: 'Дорога',  color: '#66605a', char: '=' },
  { index: 5, id: 'rock',   label: 'Камень',  color: '#8e8d89', char: 'R' },
  { index: 6, id: 'water',  label: 'Вода',    color: '#3f79b5', char: '~' },
  { index: 7, id: 'snow',   label: 'Снег',    color: '#eef2f5', char: '*' },
];

// Свои слои окраски мира — после встроенных, индексы 8…31 (terrain.customLayers).
export const MAX_LAYERS = 32;
export const CUSTOM_LAYER_CHARS = 'abcdefghijklmnopqrstuvwx'; // символы в overview.layerMap; встроенные заняты
// транслитерация для id из русских названий: «Болото» → boloto
const TRANSLIT = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
export const slugId = (s) => String(s ?? '').toLowerCase().replace(/[а-яё]/g, (c) => TRANSLIT[c]).replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
/** Слои окраски мира (встроенные и свои). */
export const layersOf = (terrain) => terrain?.layers ?? TERRAIN_LAYERS;
/** Цвет #rrggbb или null. */
export const hexColor = (c) => (/^#[0-9a-f]{6}$/i.test(String(c ?? '').trim()) ? String(c).trim().toLowerCase() : null);

/**
 * Привести список своих слоёв к виду { index, id, label, color, char }: индексы подряд с 8, id и символы уникальны.
 * Неверные записи отбрасываются.
 */
export function normalizeCustomLayers(list) {
  const out = [];
  const ids = new Set(TERRAIN_LAYERS.map((l) => l.id));
  const chars = new Set(TERRAIN_LAYERS.map((l) => l.char));
  for (const l of Array.isArray(list) ? list : []) {
    if (out.length >= MAX_LAYERS - TERRAIN_LAYERS.length || !l || typeof l !== 'object') continue;
    const label = String(l.label ?? l.id ?? '').trim() || `layer ${out.length + 1}`;
    let id = slugId(l.id ?? label) || 'layer';
    for (let k = 2; ids.has(id); k++) id = `${id.replace(/_\d+$/, '')}_${k}`;
    let char = String(l.char ?? '');
    if (char.length !== 1 || chars.has(char)) char = [...CUSTOM_LAYER_CHARS].find((c) => !chars.has(c));
    ids.add(id); chars.add(char);
    out.push({ index: TERRAIN_LAYERS.length + out.length, id, label, color: hexColor(l.color) ?? '#c080ff', char });
  }
  return out;
}

export const KINDS = {
  structure:  { label: 'Блокаут',        description: 'Геометрия уровня: блоки, платформы, рампы, лестницы' },
  building:   { label: 'Здания',         description: 'Постройки; лицевая сторона (вход) смотрит в локальную +Z' },
  vegetation: { label: 'Растительность', description: 'Деревья, кусты' },
  rock:       { label: 'Скалы',          description: 'Камни и скальные массивы' },
  prop:       { label: 'Пропсы',         description: 'Мелкие предметы окружения' },
  gameplay:   { label: 'Геймплей',       description: 'Спавны, NPC, лут, цели — логические точки' },
};

export const BRUSHES = [
  { id: 'raise',   label: 'Поднять',   icon: '▲', hint: 'Поднимает рельеф (Shift — опускает)' },
  { id: 'lower',   label: 'Опустить',  icon: '▼', hint: 'Опускает рельеф (Shift — поднимает)' },
  { id: 'smooth',  label: 'Сгладить',  icon: '≈', hint: 'Сглаживает неровности' },
  { id: 'flatten', label: 'Выровнять', icon: '▬', hint: 'Выравнивает к высоте начала мазка или к фиксированной' },
  { id: 'noise',   label: 'Шум',       icon: '∿', hint: 'Добавляет естественные неровности' },
  { id: 'paint',   label: 'Покраска',  icon: '◆', hint: 'Красит поверхность выбранным слоем' },
  { id: 'lasso',   label: 'Горизонтали',     icon: '◌', hint: 'Обвести область и задать ей уровень и переход — получится горизонталь' },
  { id: 'detail',  label: 'Детализация', icon: '▦', hint: 'Мельче сетка рельефа там, где нужны детали: 1 м или 0,5 м (Shift — огрубить)' },
];

// shape — как рисовать блокаут в редакторе. size — габарит по умолчанию [X, Y, Z] в метрах.
// description пишется для ИИ: что это и как воспроизвести в Unity.
export const PRESETS = [
  { id: 'block',          kind: 'structure',  label: 'Блок',          shape: 'box',      size: [2, 2, 2],       color: '#9aa3ad', description: 'Универсальный куб блокаута' },
  { id: 'platform',       kind: 'structure',  label: 'Платформа',     shape: 'box',      size: [6, 0.5, 6],     color: '#8c96a0', description: 'Плоская площадка, по которой можно ходить' },
  { id: 'ramp',           kind: 'structure',  label: 'Рампа',         shape: 'ramp',     size: [4, 2, 6],       color: '#a7aeb6', description: 'Наклонная плоскость, поднимается в сторону локальной +Z' },
  { id: 'stairs',         kind: 'structure',  label: 'Лестница',      shape: 'stairs',   size: [2, 3, 4],       color: '#a7aeb6', description: 'Ступени поднимаются в сторону локальной +Z' },
  { id: 'pillar',         kind: 'structure',  label: 'Колонна',       shape: 'cylinder', size: [1, 4, 1],       color: '#b3b7bc', description: 'Круглая колонна/опора' },

  { id: 'house_small',    kind: 'building',   label: 'Дом малый',     shape: 'house',    size: [8, 5, 6],       color: '#c9b38f', description: 'Небольшой дом, вход на стороне +Z' },
  { id: 'house_large',    kind: 'building',   label: 'Дом большой',   shape: 'house',    size: [12, 7, 10],     color: '#bfa178', description: 'Большой дом/таверна, вход на стороне +Z' },
  { id: 'tower',          kind: 'building',   label: 'Башня',         shape: 'tower',    size: [5, 15, 5],      color: '#a89e90', description: 'Сторожевая башня' },

  { id: 'tree',           kind: 'vegetation', label: 'Дерево',        shape: 'tree',     size: [4, 7, 4],       color: '#4f8a3a', description: 'Лиственное дерево' },
  { id: 'tree_pine',      kind: 'vegetation', label: 'Ель',           shape: 'pine',     size: [3, 10, 3],      color: '#2f6b3a', description: 'Хвойное дерево' },
  { id: 'bush',           kind: 'vegetation', label: 'Куст',          shape: 'bush',     size: [2, 1.4, 2],     color: '#5a9645', description: 'Куст, частично закрывает обзор' },

  { id: 'rock',           kind: 'rock',       label: 'Камень',        shape: 'rock',     size: [3, 2, 3],       color: '#8a8a86', description: 'Валун' },
  { id: 'cliff',          kind: 'rock',       label: 'Скала',         shape: 'rock',     size: [10, 8, 8],      color: '#77736d', description: 'Крупный скальный массив, непроходим' },

  { id: 'crate',          kind: 'prop',       label: 'Ящик',          shape: 'box',      size: [1, 1, 1],       color: '#b08850', description: 'Деревянный ящик, низкое укрытие' },
  { id: 'barrel',         kind: 'prop',       label: 'Бочка',         shape: 'cylinder', size: [0.8, 1.2, 0.8], color: '#8a5a35', description: 'Бочка' },
  { id: 'light',          kind: 'prop',       label: 'Фонарь',        shape: 'lamp',     size: [0.4, 3, 0.4],   color: '#ffd36b', description: 'Источник света (фонарь/факел)' },

  { id: 'spawn_player',   kind: 'gameplay',   label: 'Спавн игрока',  shape: 'spawn',    size: [1.2, 2, 1.2],   color: '#3ccf6a', description: 'Точка появления игрока, смотрит в +Z' },
  { id: 'spawn_enemy',    kind: 'gameplay',   label: 'Спавн врага',   shape: 'spawn',    size: [1.2, 2, 1.2],   color: '#e0483e', description: 'Точка появления врага, смотрит в +Z' },
  { id: 'npc',            kind: 'gameplay',   label: 'NPC',           shape: 'capsule',  size: [0.7, 1.8, 0.7], color: '#4da3ff', description: 'Неигровой персонаж, смотрит в +Z' },
  { id: 'loot',           kind: 'gameplay',   label: 'Лут',           shape: 'chest',    size: [1, 0.8, 0.6],   color: '#e8b830', description: 'Сундук/добыча' },
  { id: 'objective',      kind: 'gameplay',   label: 'Цель',          shape: 'flag',     size: [1, 3, 1],       color: '#ff7a1a', description: 'Цель задания / точка интереса' },
  { id: 'checkpoint',     kind: 'gameplay',   label: 'Чекпоинт',      shape: 'flag',     size: [1, 3, 1],       color: '#22c2c2', description: 'Точка сохранения' },
];

export const PRESET_BY_ID = Object.fromEntries(PRESETS.map((p) => [p.id, p]));

// ---------- Префабы Unity из каталога (Tools → ProtoLevel → Export Prefab Catalog) ----------
// Каждый префаб становится пресетом с id "prefab:<id>" (в палитру встроенных пресетов не попадает).

/** Вид (kind) по категории/имени префаба, если каталог его не указал. */
export function guessKind(category = '', name = '') {
  const s = `${category} ${name}`.toLowerCase();
  if (/tree|bush|plant|grass|flower|veget|foliage|дерев|куст|растен|трав/.test(s)) return 'vegetation';
  if (/rock|stone|cliff|boulder|pebble|камен|камн|скал|валун/.test(s)) return 'rock';
  if (/spawn|npc|enemy|pickup|loot|checkpoint|trigger|gameplay|спавн|враг/.test(s)) return 'gameplay';
  if (/house|building|tower|castle|barn|shop|church|hut|tavern|дом|здан|башн|сарай|изба/.test(s)) return 'building';
  if (/wall|floor|block|platform|ramp|stair|modular|blockout|стен|пол|платформ|лестниц/.test(s)) return 'structure';
  return 'prop';
}

const hashColor = (s) => {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0;
  return `hsl(${Math.abs(h) % 360}, 35%, 58%)`;
};

/** Зарегистрировать префаб из каталога как пресет; возвращает пресет. */
export function registerPrefabPreset(item) {
  const id = `prefab:${item.id}`;
  const size = Array.isArray(item.size) && item.size.length === 3 ? item.size.map((v) => Math.max(0.05, +v || 1)) : [1, 1, 1];
  const p = {
    id, kind: KINDS[item.kind] ? item.kind : guessKind(item.category, `${item.name} ${(item.labels ?? []).join(' ')}`),
    label: item.name || item.id, shape: 'box', size,
    color: /^#[0-9a-f]{6}$/i.test(item.color ?? '') ? item.color : hashColor(item.id),
    description: t('Префаб Unity: {path}', { path: item.path }),
    prefab: item.path, guid: item.guid || undefined, category: item.category || 'Prefabs',
    preview: item.preview || null, fromCatalog: true,
  };
  PRESET_BY_ID[id] = p;
  return p;
}

/** Убрать все пресеты каталога (перед загрузкой другого каталога). */
export function clearPrefabPresets() {
  for (const id of Object.keys(PRESET_BY_ID)) if (PRESET_BY_ID[id].fromCatalog) delete PRESET_BY_ID[id];
}

/** Пресет-заглушка для объекта, который ссылается на префаб вне загруженного каталога. */
export function ensurePrefabPreset(obj) {
  if (PRESET_BY_ID[obj.preset] || !String(obj.preset).startsWith('prefab:')) return;
  const name = String(obj.prefab ?? obj.preset).split('/').pop().replace(/\.prefab$/i, '');
  PRESET_BY_ID[obj.preset] = {
    id: obj.preset, kind: obj.kind ?? 'prop', label: name, shape: 'box', size: [...obj.size], color: '#a0a6ae',
    description: t('Префаб Unity: {path} (нет в загруженном каталоге)', { path: obj.prefab ?? '?' }), prefab: obj.prefab, fromCatalog: true, missing: true,
  };
}

// ---------- Этап 2: стены, зоны, пути ----------
// Стены идут по земле: низ повторяет рельеф, верх = рельеф + height.
export const WALL_TYPES = [
  { id: 'wall',      label: 'Стена',      height: 3.5, thickness: 0.5,  color: '#b8b0a2', description: 'Сплошная стена: непроходима, полностью закрывает обзор' },
  { id: 'half_wall', label: 'Полстены',   height: 1.1, thickness: 0.4,  color: '#d2c7b2', description: 'Низкая стена-укрытие: блокирует проход, через неё видно и можно стрелять' },
  { id: 'fence',     label: 'Забор',      height: 1.4, thickness: 0.12, color: '#9b7b52', description: 'Забор/ограда: блокирует проход, почти не закрывает обзор' },
  { id: 'cliff',     label: 'Обрыв',      height: 6,   thickness: 1.5,  color: '#6f6a63', description: 'Скальная стена/обрыв: непроходим, часть ландшафта' },
  { id: 'boundary',  label: 'Граница',    height: 8,   thickness: 0.1,  color: '#ff4fd8', description: 'Невидимая стена — граница игровой зоны, в игре не рендерится' },
];

export const ZONE_KINDS = [
  { id: 'area',        label: 'Область',     color: '#ffffff', description: 'Именованная область мира (деревня, лес, лагерь) — для ориентации' },
  { id: 'combat',      label: 'Бой',         color: '#e0483e', description: 'Зона боевого столкновения' },
  { id: 'safe',        label: 'Безопасная',  color: '#3ccf6a', description: 'Безопасная зона: враги не заходят, бой невозможен' },
  { id: 'trigger',     label: 'Триггер',     color: '#ffb020', description: 'Триггер события/катсцены при входе игрока' },
  { id: 'spawn_area',  label: 'Спавн-зона',  color: '#b04ae0', description: 'Область случайного появления врагов/животных' },
  { id: 'quest',       label: 'Квест',       color: '#4da3ff', description: 'Область задания / точка интереса' },
  { id: 'restricted',  label: 'Запретная',   color: '#40444c', description: 'Игрок не должен сюда попадать (за границей мира, недоступно)' },
];

// Направление пути = порядок точек.
export const PATH_KINDS = [
  { id: 'route',  label: 'Маршрут игрока', color: '#3ccf6a', width: 0, arrows: true,  description: 'Задуманный путь игрока по уровню' },
  { id: 'patrol', label: 'Патруль',        color: '#e0483e', width: 0, arrows: true,  description: 'Маршрут патруля NPC/врагов (refs — кто патрулирует)' },
  { id: 'arrow',  label: 'Стрелка',        color: '#ffd84a', width: 0, arrows: true,  description: 'Указатель для дизайнера: направление, взгляд, связь' },
  { id: 'road',   label: 'Дорога',         color: '#7a6248', width: 4, arrows: false, description: 'Дорога шириной width м; покрытие — surface (asphalt, gravel, dirt, trail)' },
  { id: 'ditch',  label: 'Канава', color: '#93653e', width: 4, arrows: false, description: 'Выемка в рельефе вдоль линии. Глубина, ширина дна и форма краёв настраиваются.' }, // i18n-key
  { id: 'river',  label: 'Река',           color: '#3f79b5', width: 6, arrows: true,  description: 'Река/ручей шириной width м, течёт по порядку точек; ширина может меняться от точки к точке, конец на другой реке — приток' },
];

export const WALL_BY_ID = Object.fromEntries(WALL_TYPES.map((t) => [t.id, t]));
export const ZONE_BY_ID = Object.fromEntries(ZONE_KINDS.map((t) => [t.id, t]));
export const PATH_BY_ID = Object.fromEntries(PATH_KINDS.map((t) => [t.id, t]));

// Покрытие дорог (path.kind = 'road'). width — ширина по умолчанию.
export const ROAD_SURFACES = [
  { id: 'asphalt', label: 'Асфальт',   color: '#4b4c52', width: 7,   description: 'Асфальтированная дорога: ровная, для транспорта' },
  { id: 'gravel',  label: 'Щебёнка',   color: '#9d9282', width: 5,   description: 'Щебёночная/гравийная дорога' },
  { id: 'dirt',    label: 'Грунтовка', color: '#86653f', width: 4,   description: 'Грунтовая дорога с колеёй' },
  { id: 'trail',   label: 'Тропа',     color: '#b0956a', width: 1.5, description: 'Пешеходная тропа' },
];
export const SURFACE_BY_ID = Object.fromEntries(ROAD_SURFACES.map((t) => [t.id, t]));

/** Цвет пути: у дорог — цвет покрытия. */
export function pathColor(p) {
  if (p.kind === 'road') return (SURFACE_BY_ID[p.surface] ?? SURFACE_BY_ID.dirt).color;
  return PATH_BY_ID[p.kind]?.color ?? '#ffffff';
}

// Подписи словарей — на языке интерфейса.
for (const list of [TERRAIN_LAYERS, Object.values(KINDS), BRUSHES, PRESETS, WALL_TYPES, ZONE_KINDS, PATH_KINDS, ROAD_SURFACES]) localize(list);
