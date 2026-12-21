# ProtoLevel Importer для Godot 4

[English](README.md) · **Русский**

Аддон импортирует эскиз мира из [ProtoLevel](https://github.com/fionov-a-v/ProtoLevel) в сцену Godot. Получаются
рельеф с коллизией, объекты (заглушки или ваши сцены), разброс, стены с коллизией, зоны-триггеры `Area3D`, пути
`Path3D`, полосы дорог и рек, заметки.

Нужен **Godot 4.3+**. CI импортирует все шаблоны редактора в Godot 4.3 без окна. Проверяются число узлов,
координаты и нормали граней, лучи в рельеф, стены и коллайдеры объектов, попадание точки в зону и загрузка
сохранённой сцены.

## Установка

1. Скачайте `protolevel-godot-0.1.0.zip` из [релиза](https://github.com/fionov-a-v/ProtoLevel/releases/tag/godot-v0.1.0) и распакуйте в корень своего проекта:
   получится `addons/protolevel`. Из клона репозитория вместо этого скопируйте `godot/addons/protolevel` в папку
   `addons/` проекта. Чтобы обновиться, замените папку `addons/protolevel` целиком на папку из нового релиза. Все
   версии — в [релизах](https://github.com/fionov-a-v/ProtoLevel/releases).
2. Включите **ProtoLevel Importer** в Project → Project Settings → Plugins.

## Импорт

1. В ProtoLevel выберите **Экспорт → Архив .zip**.
2. В Godot выберите Project → Tools → **ProtoLevel: Import World…** и укажите `<имя>_export.zip`. Подойдёт и
   распакованная папка экспорта или один `world.json`. Без `terrain_height.raw` рельеф строится по грубой сетке
   8 м из `world.json`.
3. Сцена сохраняется в `res://protolevel/<мир>/<мир>.tscn` и открывается. Меш и коллизия рельефа лежат рядом
   отдельными `.res`, поэтому `.tscn` остаётся небольшим.

**Повторный импорт** после правок эскиза: откройте сгенерированную сцену и выберите Project → Tools →
**ProtoLevel: Reimport Current World**. Путь к исходному файлу хранится в поле `source_file` корня.

Повторный импорт перезаписывает сгенерированную сцену, поэтому саму её не правьте. Вставьте её экземпляром в сцену
своего уровня (перетащите `.tscn`), а геймплей, свет и окружение держите там. Тогда повторный импорт обновит
блокаут, а ваш уровень останется как был.

## Что создаётся

```
ProtoLevel · <мир>          ProtoLevelWorld (Node3D): world_name, source_file, bounds_min/max
├─ Terrain
│  ├─ TerrainMesh           ArrayMesh, цвета вершин по слоям поверхности (до 513 вершин на сторону)
│  └─ TerrainCollision      StaticBody3D + HeightMapShape3D в полном разрешении карты высот
├─ Objects / Buildings, Vegetation, Rocks, Props, Blockout, Gameplay
│  └─ house_small_01 · Кузница   Node3D в pos, повёрнут на rotY
│     ├─ Blockout           заглушка, масштаб — size (или Scene: ваша сцена из Scene Map)
│     ├─ Collision          StaticBody3D: бокс, у деревьев, башен и фонарей — цилиндр
│     └─ Light              OmniLight3D у фонарей
├─ Scatter / tree, bush, …  по MultiMeshInstance3D на пресет (без коллизии)
├─ Walls / <id>             StaticBody3D, меш по рельефу, коллизия trimesh; граница (boundary) — только коллизия
├─ Zones / <id>             Area3D-триггер (многоугольник от рельефа −2 м до +30 м);
│                           зоны вида area — просто именованные Node3D
├─ Paths / <id>             Path3D (Curve3D в 0.3 м над рельефом, по порядку точек); у дорог и рек — меш Strip
└─ Notes / <id>             Marker3D + Label3D
```

Заметки, цветные контуры зон и вид геймплейных маркеров (спавны, NPC, лут, флаги) видны **только в редакторе**:
в запущенной игре они удаляют себя. Сами узлы маркеров с метаданными остаются.

**Координаты:** 1 единица = 1 метр. +X — восток, +Y — вверх, **−Z — север**: точка эскиза `(x, y, z)` становится
`Vector3(x, y, -z)`. Так же устроен экспорт `.glb` из редактора. Объект с `rotY = 0` смотрит на север (−Z),
`rotation.y = -deg_to_rad(rotY)`.

## Данные в коде

У каждого узла сущности есть метаданные `protolevel`: словарь с `id`, `name`, `kind` или `type`, `preset`, `tags`,
`refs`, `group`, `note`, `size`, у стен, зон и путей ещё `points`/`polygon`. Узлы также состоят в группах:
`protolevel`, `protolevel_<kind>` (например `protolevel_gameplay`, `protolevel_combat`) и
`protolevel_group_<id группы>`.

```gdscript
@onready var world: ProtoLevelWorld = $"ProtoLevel · Riverside village"

func _ready() -> void:
    var spawn := world.of_preset("spawn_player")[0] as Node3D
    $Player.global_transform = spawn.global_transform

    for zone in get_tree().get_nodes_in_group("protolevel_combat"):
        zone.body_entered.connect(_on_combat_zone_entered.bind(zone.get_meta("protolevel").id))

    var patrol := world.find_entity("patrol_01") as Path3D   # по id из world.json
    var village := world.group_members("Village")             # по названию или id группы
```

## Свои сцены вместо заглушек

1. Создайте ресурс **ProtoLevelSceneMap** (FileSystem → правый клик → New Resource…).
2. Заполните `scenes`: id пресета ProtoLevel (`house_small`, `tree`, `rock`, `spawn_player`, … или `prefab:<id>`
   для объектов каталога) → `PackedScene`.
3. Выберите `fit`. **Keep Scale** — сцена как есть, в точке объекта. **Fit Height** — равномерный масштаб до
   высоты из эскиза. **Fit Bounds** — растянуть до габарита из эскиза. В режимах подгонки низ габарита сцены
   ставится на точку объекта.
4. Укажите путь к ресурсу в Project Settings → ProtoLevel → Import → **Scene Map** и импортируйте заново.

## Настройки

Project Settings → **ProtoLevel → Import**. Если раздела не видно, включите Advanced Settings.

| Настройка | По умолчанию | |
|---|---|---|
| Output Folder | `res://protolevel` | куда сохранять сцены |
| Scene Map | — | свои сцены вместо заглушек |
| Terrain / Terrain Collision | вкл / вкл | меш рельефа, `HeightMapShape3D` |
| Objects / Object Collision | вкл / вкл | заглушки или сцены, простые коллайдеры |
| Snap Objects To Ground | выкл | ставить объекты на рельеф вместо `pos.y` |
| Scatter | вкл | `MultiMesh`, без коллизии |
| Walls, Zones, Paths, Road Strips, Notes | вкл | |

## Ограничения

- Рельеф — обычный меш с цветами вершин, а не плагин рельефа (Terrain3D, HTerrain). Для них берите
  `terrain_height.raw` из экспорта: 16 бит little-endian, первая строка — южный край
  (см. [WORLD_FORMAT.md](https://github.com/fionov-a-v/ProtoLevel/blob/main/docs/WORLD_FORMAT.md#terrain_heightraw)).
- У разброса нет коллизии. Деревья, которым она нужна, добавьте в Scene Map, либо выключите разброс и используйте
  свои инструменты растительности.
- Дороги и реки, врезанные в рельеф в ProtoLevel, уже учтены в карте высот.
- У реки, чья ширина меняется от точки к точке, полоса той же ширины. Полоса притока заканчивается у берега главной
  реки. В метаданных `protolevel` пути есть `widths` (ширина в каждой точке) и `joins` (id главной реки).

## Лицензия

MIT, см. [LICENSE](LICENSE).
