# Формат ProtoLevel

[English](WORLD_FORMAT.md) · **Русский**

ProtoLevel сохраняет два вида файлов.

| Файл | Для кого | Содержимое |
|---|---|---|
| `<имя>.protolevel.json` | редактор | полный проект: рельеф (бинарно, base64), объекты и прочие слои |
| `<имя>_export.zip` | ИИ (Claude/ChatGPT) и импортёр Unity | `brief.md`, `world.json`, `topdown.png`, `terrain_height.raw`, `terrain_splat.raw`, `scatter.json`, `README.md` |

Что внутри пакета экспорта:

- **brief.md** — описание мира словами: рельеф по секторам 3×3, зоны и что в них, объекты с направлениями,
  стены, пути (откуда → куда), заметки. Генерируется из данных, без ИИ. С него стоит начинать разговор с ИИ.
- **world.json** — точные данные (без бинарных вставок, ~10–30 КБ): можно целиком вставить в чат.
- **topdown.png** — карта сверху для vision-моделей и людей: отмывка рельефа, изолинии, сетка с подписями
  `x…`/`z…` в метрах, подписи id, легенда, компас и масштаб. Север — вверху.
- **terrain_height.raw** — точная карта высот.
- **scatter.json** — лес, кусты и камни, расставленные кистью «Разброс» (только если они есть). Формат описан ниже.
- **terrain_splat.raw** — карта слоёв поверхности: 8 бит на точку, тот же размер и порядок, что у карты высот; значение — `index` слоя из `terrain.layers`.

Кнопка «Копировать для ИИ» кладёт в буфер brief.md + world.json одним текстом.

brief.md, README экспорта и пояснения в world.json (`conventions`, поля `note` в сводках, описания словарей) пишутся
на языке интерфейса редактора. Ключи, id и значения перечислений от языка не зависят.

Файлы, сохранённые до переименования проекта, помечены `worldsketch/…` вместо `protolevel/…`. Редактор и импортёр Unity их тоже открывают.

**Схема.** Машиночитаемое описание — [schemas/world.schema.json](../schemas/world.schema.json) и
[schemas/scatter.schema.json](../schemas/scatter.schema.json) (JSON Schema 2020-12). Ею удобно проверять `world.json`,
который написал ИИ, а CI проверяет ею каждый экспорт редактора. Обязательны только `format`, `version`, `name`
и `terrain` (`bounds`, `size`, `heightRange`); слои `objects`, `walls`, `zones`, `paths`, `notes` можно опустить.

**Версия.** `version` — версия формата (сейчас 1). Файл без `version` считается версией 1. Файл более новой версии,
чем знает редактор, не открывается: редактор попросит обновиться. Старые версии при открытии переводятся в текущую
(`migrate` в `js/io.js`).

## Система координат (как в Unity)

- Единицы — **метры**.
- **+X = восток, +Y = вверх, +Z = север.** У новой карты начало (0,0,0) — юго-западный угол террейна на высоте 0.
- Карту можно **расширять** в любую сторону. Координаты уже стоящих объектов при этом не меняются, поэтому после
  расширения на запад или юг угол террейна уходит в отрицательные координаты. Где лежит террейн, всегда видно
  по `terrain.bounds`.
- `pos` — центр **нижней грани** объекта (объект «стоит» на этой точке).
- `rotY` — поворот вокруг Y в градусах, равен `transform.eulerAngles.y` в Unity. 0 — лицом на север (+Z), 90 — на восток.
- `size` — габарит `[X, Y, Z]` в метрах в локальных осях (до поворота).
- **Лицевая сторона** объекта (вход в дом, взгляд спавна и NPC, подъём рампы и лестницы) — локальная **+Z**.

## world.json

```jsonc
{
  "format": "protolevel/world",
  "version": 1,
  "name": "Деревня у реки",
  "conventions": { ... },            // текстом повторяет правила выше
  "terrain": {
    "bounds": { "minX": -64, "minZ": 0, "maxX": 256, "maxZ": 256 },  // прямоугольник террейна в мировых координатах
    "size": [320, 256],              // метры по X и Z (карта может быть не квадратной)
    "cell": 1,                       // шаг сетки высот, м
    "heightRange": [0, 60],          // высота Terrain в Unity
    "resolution": [321, 257],        // точек высот по X и Z
    "heightmap": { "file": "terrain_height.raw", "format": "...", "unity": "..." },
    "stats": { "minHeight": 2.1, "maxHeight": 31.4, "meanHeight": 6.8 },
    "layers": [ { "char": "G", "id": "grass", "label": "Трава" }, ... ],
    "overview": {
      "step": 8,
      "xs": [-64, -56, ...],
      "heights":  [ { "z": 256, "h": [5, 5.2, ...] }, ... ],   // с севера на юг
      "layerMap": [ { "z": 256, "map": "GGGG==RR" }, ... ]       // символы из layers
    }
  },
  "kinds":   { "building": "Постройки; ...", ... },
  "presets": { "house_small": { "kind": "building", "label": "Дом малый", "defaultSize": [8,5,6], "description": "..." } },
  "summary": { "objectCount": 12, "byKind": { "building": 3, "vegetation": 9 } },
  "objects": [
    {
      "id": "house_small_01",        // уникальный, стабильный, [a-z0-9_]
      "kind": "building",            // structure | building | vegetation | rock | prop | gameplay
      "preset": "house_small",       // ключ из presets
      "name": "Дом кузнеца",         // необязательно
      "pos": [102, 4.5, 88],
      "rotY": 90,
      "size": [8, 5, 6],
      "group": "group_01",           // необязательно: id группы из groups
      "tags": ["enterable", "shop"],
      "note": "Вход с востока, рядом наковальня"
    },
    {
      "id": "barn_a_01", "kind": "building", "preset": "prefab:barn_a",   // префаб из каталога Unity
      "pos": [140, 5, 96], "rotY": 0, "size": [10.2, 6.5, 8],
      "prefab": "Assets/Prefabs/Buildings/Barn_A.prefab", "prefabGuid": "3f2c…",
      "tags": [], "note": ""
    }
  ],
  "groups": [
    { "id": "group_01", "name": "Деревня", "members": ["house_small_01", "npc_01", "village_wall"] }
  ],
  "walls": [
    { "id": "village_wall", "type": "wall", "name": "", "points": [[100, 104], [125, 99], [120, 124]],
      "closed": false, "height": 3.5, "thickness": 0.5, "tags": [], "note": "" }
  ],
  "zones": [
    { "id": "zone_combat_01", "kind": "combat", "name": "Засада", "polygon": [[150, 40], [175, 40], [175, 65]],
      "refs": ["spawn_enemy_01"], "tags": [], "note": "" }
  ],
  "paths": [
    { "id": "patrol_01", "kind": "patrol", "name": "", "points": [[85, 140], [140, 140], [140, 90]],
      "closed": false, "width": 0, "refs": ["npc_01"], "tags": [], "note": "" }
  ],
  "notes": [
    { "id": "note_01", "text": "Кузнец даёт первый квест", "pos": [110, 5, 130], "attachedTo": "house_small_01" }
  ]
}
```

**ID уникальны во всём мире** (объекты, стены, зоны, пути, заметки): на любой элемент можно сослаться по id
в `refs`, `attachedTo` и в разговоре с ИИ. При переименовании в редакторе ссылки обновляются автоматически.

### Стены, зоны, пути, заметки

- **Стена** (`walls`): ломаная `points` `[[x, z], ...]` по земле. Низ стены повторяет рельеф, верх = рельеф + `height`.
  `closed: true` — последняя точка соединена с первой (ограда вокруг участка).
- **Зона** (`zones`): полигон `polygon` `[[x, z], ...]` на земле, по высоте не ограничена. `refs` — связанные id
  (например, спавны внутри зоны боя).
- **Путь** (`paths`): ломаная `points` по земле, **направление = порядок точек**. `width > 0` — полоса
  (дорога, река), `0` — линия. `closed: true` — петля (патруль по кругу). `refs` — кто ходит по пути.
- **Заметка** (`notes`): текст `text` в точке `pos` `[x, y, z]`. `attachedTo` — id элемента, к которому заметка
  относится (или `null`).

### Словари

**Слои поверхности** (`terrain.layers`): `grass` G, `forest` F, `dirt` D, `sand` S, `road` =, `rock` R, `water` ~, `snow` *.

**Пресеты**: см. `js/catalog.js` → `PRESETS`. ID пресетов стабильны: в Unity им сопоставляются префабы.

**Типы стен** (`type`): `wall` стена 3.5 м, `half_wall` полстены-укрытие 1.1 м, `fence` забор 1.4 м,
`cliff` обрыв 6 м, `boundary` невидимая граница.

**Типы зон** (`kind`): `area` именованная область, `combat` бой, `safe` безопасная, `trigger` триггер события,
`spawn_area` спавн-зона, `quest` квест, `restricted` запретная.

**Типы путей** (`kind`): `route` маршрут игрока, `patrol` патруль, `arrow` стрелка-указатель,
`road` дорога, `river` река (6 м, течёт по порядку точек).

**Покрытие дороги** (`surface`, есть только у путей `kind: "road"`). Ширина по умолчанию зависит от покрытия:

| `surface` | Покрытие | Ширина по умолчанию |
|---|---|---|
| `asphalt` | асфальт | 7 м |
| `gravel` | щебёнка | 5 м |
| `dirt` | грунтовка | 4 м |
| `trail` | тропа | 1.5 м |

Если `surface` не указано, дорога считается грунтовкой.

Описания всех типов дублируются в самом world.json (`wallTypes`, `zoneKinds`, `pathKinds`, `roadSurfaces`).

### Разброс (лес, кусты, камни)

Экземпляры разброса не имеют id: их тысячи, и по одному ими никто не управляет.
В `world.json` попадает только сводка `scatter`:

```jsonc
"scatter": {
  "file": "scatter.json",
  "total": 1840,
  "counts": { "tree": 1200, "tree_pine": 400, "rock": 240 },
  "map": [ { "z": 256, "map": "..TTTt..rr" }, ... ]   // сетка overview: T густой лес, t редкий, b кусты, r камни
}
```

Полный список лежит в `scatter.json`:

```jsonc
{
  "format": "protolevel/scatter",
  "presets": { "tree": { "kind": "vegetation", "shape": "tree", "color": "#4f8a3a", "defaultSize": [4, 7, 4] } },
  "items":   { "tree": [ [x, z, rotY, scale], ... ] }   // y — по рельефу; габарит = defaultSize × scale
}
```

### Врезанные дороги и реки

У пути `road` или `river` может стоять `carved: true`. Это значит, что рельеф под ним уже выровнен кнопкой
«Врезать в рельеф», и `terrain_height.raw` это учитывает. Под дорогой при этом ровное полотно с ограниченным уклоном.
Под рекой — русло глубиной `max(1, width / 4)` м. Если путь потом сдвинуть, флаг снимается.

### Группы

`groups` — именованные части мира: `[{ "id": "group_01", "name": "Деревня", "members": [...] }]`.
У каждой сущности группы (объекта, стены, зоны, пути, заметки) есть поле `group` с id группы; `members` дублирует
состав для удобства чтения. `hiddenInEditor: true` — группа скрыта в редакторе (в Unity она всё равно создаётся).
Импортёр Unity кладёт сущности группы под объект `Groups/<name>` с компонентом `ProtoLevelGroup`.
В файле проекта у группы есть ещё `hidden` и `locked` — это настройки вида в редакторе.
При правке руками достаточно чего-то одного: поля `group` у сущностей или списка `members` в группе.
Группа, на которую ссылается `group`, но которой нет в `groups`, создаётся сама, а её название совпадает с id.

### Префабы Unity (каталог)

Каталог выгружается из Unity (Tools → ProtoLevel → Export Prefab Catalog) в `protolevel_catalog.json`:

```jsonc
{
  "format": "protolevel/prefab-catalog", "version": 1, "project": "MyGame", "root": "Assets/Prefabs",
  "items": [
    { "id": "barn_a", "name": "Barn_A", "path": "Assets/Prefabs/Buildings/Barn_A.prefab", "guid": "3f2c…",
      "category": "Buildings", "labels": [], "size": [10.2, 6.5, 8], "offset": [0, 0, 0.4],
      "color": "#8a4b3a", "preview": "data:image/png;base64,…" }
  ]
}
```

- `size` — габарит по рендерерам в метрах, `offset` — центр нижней грани габарита относительно опорной точки префаба.
- В редакторе префаб — пресет `prefab:<id>`. Вид (`kind`) угадывается по папке, имени и меткам (`labels`): Buildings → building,
  Trees → vegetation, Rocks → rock и т. д.
- Объект из каталога хранит `prefab` (путь ассета) и `prefabGuid`. Импортёр загружает префаб по пути, а если его
  переместили — по GUID. Префаб ставится так, чтобы низ габарита был на `pos`, а габарит равнялся `size`
  (масштаб = `size` / габарит префаба; отличие меньше 2 % считается за 1).
- Каталог сохраняется в файле проекта вместе с превью. В `world.json` попадают только пути: `presets["prefab:…"].prefab`.

### Обратный путь: ИИ → редактор

ИИ может вернуть изменённый `world.json`. Кнопка «Открыть» с этим файлом **заменит объекты, стены, зоны,
пути, заметки и группы**. Рельеф и разброс останутся текущими. Правила для ИИ: сохранять существующие `id`, новые `id` делать уникальными,
`preset` брать только из словаря.

## terrain_height.raw

- 16-bit unsigned, little-endian, `resolution[0] × resolution[1]` значений (по X × по Z).
- Высота в метрах = `значение / 65535 × heightRange[1]`.
- Первая строка — южный край (z = `bounds.minZ`), внутри строки x растёт на восток от `bounds.minX`.

Импорт вручную (только квадратная карта): Unity → Terrain → Settings → Import Raw: Depth 16 bit, Byte Order Windows,
Resolution = `resolution[0]`, Terrain Size = (`size[0]`, `heightRange[1]`, `size[1]`), позиция Terrain =
(`bounds.minX`, 0, `bounds.minZ`). Если рельеф получился
отражённым по Z, включите Flip Vertically. Не квадратную карту один Unity Terrain не примет — импортёр ProtoLevel
([unity/com.protolevel.importer](../unity/com.protolevel.importer/README.md)) сам режет её на тайлы и ставит их на свои места.

## Файл проекта (.protolevel.json)

Полное сохранение редактора: всё из `world.json` плюс точные высоты и слои (base64), разброс, группы с настройками
вида (`hidden`, `locked`), каталог префабов (`catalog`, с превью) и подложка
(`underlay`: `{ src: "data:image/…", name, opacity, visible, rect: [minX, minZ, maxX, maxZ] }`).
Подложка — картинка для удобства рисования, в экспорт для ИИ и Unity она не попадает.
