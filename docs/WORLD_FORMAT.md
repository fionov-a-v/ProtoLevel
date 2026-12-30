# ProtoLevel format

**English** · [Русский](WORLD_FORMAT.ru.md)

ProtoLevel saves two kinds of files.

| File | For | Contents |
|---|---|---|
| `<name>.protolevel.json` | the editor | the full project: terrain (binary, base64), objects and other layers |
| `<name>_export.zip` | AI (Claude/ChatGPT) and the Unity importer | `brief.md`, `world.json`, `topdown.png`, `terrain_height.raw`, `terrain_splat.raw`, `scatter.json`, `README.md` |

What's inside the export package:

- **brief.md**: a plain-language description of the world: terrain by 3×3 sectors, zones and what's in them,
  objects and where they face, walls, paths (from → to), notes. Generated from the data, no AI involved.
  Start your conversation with an AI from this file.
- **world.json**: the exact data (no binary blobs, ~10–30 KB), small enough to paste into a chat whole.
- **topdown.png**: a top-down map for vision models and people: hillshade, contour lines, a grid labeled
  `x…`/`z…` in meters, id labels, a legend, a compass and a scale bar. North is up.
- **terrain_height.raw**: the exact heightmap.
- **scatter.json**: forest, bushes and rocks placed with the Scatter brush (only if there are any). Described below.
- **terrain_splat.raw**: the surface layer map: 8 bits per point, same size and order as the heightmap; the value
  is the layer `index` from `terrain.layers`.

The **Copy for AI** button puts brief.md + world.json on the clipboard as one text.

brief.md, the export README and the explanatory texts in world.json (`conventions`, `note` fields of summaries,
dictionary descriptions) are written in the editor's interface language. Keys, ids and enum values do not depend on it.

Files saved before the project was renamed are marked `worldsketch/…` instead of `protolevel/…`. The editor and the
Unity importer open them too.

**Schema.** The machine-readable description is [schemas/world.schema.json](../schemas/world.schema.json) and
[schemas/scatter.schema.json](../schemas/scatter.schema.json) (JSON Schema 2020-12). Use it to validate a `world.json`
written by an AI; CI validates every editor export against it. Only `format`, `version`, `name` and `terrain`
(`bounds`, `size`, `heightRange`) are required; the `objects`, `walls`, `zones`, `paths`, `notes` layers may be omitted.

**Version.** `version` is the format version (currently 1). A file without `version` is treated as version 1. A file
with a newer version than the editor knows is not opened: the editor asks to be updated. Older versions are migrated
to the current one on open (`migrate` in `js/io.js`).

## Coordinate system (same as Unity)

- Units are **meters**.
- **+X = east, +Y = up, +Z = north.** On a new map the origin (0,0,0) is the south-west corner of the terrain at height 0.
- The map can be **extended** in any direction. Objects that are already placed keep their coordinates, so after
  extending west or south the terrain corner moves into negative coordinates. Where the terrain lies is always given
  by `terrain.bounds`.
- `pos` is the center of the object's **bottom face** (the object "stands" on this point).
- `rotY` is the rotation around Y in degrees, equal to `transform.eulerAngles.y` in Unity. 0 faces north (+Z), 90 faces east.
- `size` is the bounding size `[X, Y, Z]` in meters in local axes (before rotation).
- The object's **front side** (house entrance, spawn and NPC facing, ramp and stairs ascent) is local **+Z**.

## world.json

```jsonc
{
  "format": "protolevel/world",
  "version": 1,
  "name": "Riverside village",
  "conventions": { ... },            // repeats the rules above as text
  "terrain": {
    "bounds": { "minX": -64, "minZ": 0, "maxX": 256, "maxZ": 256 },  // terrain rectangle in world coordinates
    "size": [320, 256],              // meters along X and Z (the map need not be square)
    "cell": 1,                       // terrain_height.raw step, m: 0.5, 1, 2 or 4
    "heightRange": [0, 60],          // Unity Terrain height
    "resolution": [321, 257],        // height samples along X and Z
    "heightmap": { "file": "terrain_height.raw", "format": "...", "unity": "..." },
    "stats": { "minHeight": 2.1, "maxHeight": 31.4, "meanHeight": 6.8 },
    "layers": [ { "char": "G", "id": "grass", "label": "Grass" }, ... ],
    "overview": {
      "step": 8,
      "xs": [-64, -56, ...],
      "heights":  [ { "z": 256, "h": [5, 5.2, ...] }, ... ],   // north to south
      "layerMap": [ { "z": 256, "map": "GGGG==RR" }, ... ]       // characters from layers
    }
  },
  "kinds":   { "building": "Structures; ...", ... },
  "presets": { "house_small": { "kind": "building", "label": "Small house", "defaultSize": [8,5,6], "description": "..." } },
  "summary": { "objectCount": 12, "byKind": { "building": 3, "vegetation": 9 } },
  "objects": [
    {
      "id": "house_small_01",        // unique, stable, [a-z0-9_]
      "kind": "building",            // structure | building | vegetation | rock | prop | gameplay
      "preset": "house_small",       // key from presets
      "name": "Blacksmith's house",  // optional
      "pos": [102, 4.5, 88],
      "rotY": 90,
      "size": [8, 5, 6],
      "group": "group_01",           // optional: group id from groups
      "tags": ["enterable", "shop"],
      "note": "Entrance from the east, an anvil next to it"
    },
    {
      "id": "barn_a_01", "kind": "building", "preset": "prefab:barn_a",   // a prefab from the Unity catalog
      "pos": [140, 5, 96], "rotY": 0, "size": [10.2, 6.5, 8],
      "prefab": "Assets/Prefabs/Buildings/Barn_A.prefab", "prefabGuid": "3f2c…",
      "tags": [], "note": ""
    }
  ],
  "groups": [
    { "id": "group_01", "name": "Village", "members": ["house_small_01", "npc_01", "village_wall"] }
  ],
  "walls": [
    { "id": "village_wall", "type": "wall", "name": "", "points": [[100, 104], [125, 99], [120, 124]],
      "closed": false, "height": 3.5, "thickness": 0.5, "tags": [], "note": "" }
  ],
  "zones": [
    { "id": "zone_combat_01", "kind": "combat", "name": "Ambush", "polygon": [[150, 40], [175, 40], [175, 65]],
      "refs": ["spawn_enemy_01"], "tags": [], "note": "" }
  ],
  "paths": [
    { "id": "patrol_01", "kind": "patrol", "name": "", "points": [[85, 140], [140, 140], [140, 90]],
      "closed": false, "width": 0, "refs": ["npc_01"], "tags": [], "note": "" }
  ],
  "notes": [
    { "id": "note_01", "text": "The blacksmith gives the first quest", "pos": [110, 5, 130], "attachedTo": "house_small_01" }
  ]
}
```

**Ids are unique across the whole world** (objects, walls, zones, paths, notes): any element can be referenced by id
in `refs`, `attachedTo` and in a conversation with an AI. Renaming an id in the editor updates the references.

### Walls, zones, paths, notes

- **Wall** (`walls`): a polyline `points` `[[x, z], ...]` on the ground. The bottom of the wall follows the terrain,
  the top = terrain + `height`. `closed: true` connects the last point to the first (a fence around a plot).
- **Zone** (`zones`): a polygon `polygon` `[[x, z], ...]` on the ground, unbounded vertically. `refs` are related ids
  (for example, spawns inside a combat zone).
- **Path** (`paths`): a polyline `points` on the ground, **direction = point order**. `width > 0` is a strip
  (road, river), `0` is a line. `closed: true` is a loop (a circular patrol). `refs` are who walks the path.
  Roads can specify `heights`, an array of absolute elevations in meters with one entry per point.
  A `null` entry follows the terrain. Omitting the array makes the entire road follow the terrain.
  Optional `maxGradePermille` limits the grade during carving in parts per thousand (40 means 4%, 0 means flat).
  The default depends on the surface. Carving is skipped if fixed elevations conflict with the limit.
  A river may have `widths` and `joins` (see “River width and tributaries”).
- **Note** (`notes`): text `text` at point `pos` `[x, y, z]`. `attachedTo` is the id of the element the note refers
  to (or `null`).

### Dictionaries

**Surface layers** (`terrain.layers`): `grass` G, `forest` F, `dirt` D, `sand` S, `road` =, `rock` R, `water` ~, `snow` *.
A world may add its own layers after them: `index` 8, 9, … (up to 31) with an `id` made from the name, a `label`, a
`color` and a lowercase `char` (`a`, `b`, …). The list always goes in `index` order with no gaps, so `layers[i].index == i`.
An importer that does not know a layer can use its `color`.

**Presets**: see `js/catalog.js` → `PRESETS`. Preset ids are stable: Unity maps prefabs to them.

**Wall types** (`type`): `wall` 3.5 m wall, `half_wall` 1.1 m cover, `fence` 1.4 m fence,
`cliff` 6 m cliff, `boundary` invisible boundary.

**Zone kinds** (`kind`): `area` named area, `combat` combat, `safe` safe zone, `trigger` event trigger,
`spawn_area` spawn zone, `quest` quest area, `restricted` restricted area.

**Path kinds** (`kind`): `route` player route, `patrol` patrol, `arrow` designer pointer,
`road` road, `river` river (6 m, flows in point order), `ditch` ditch.

A ditch cuts into the terrain when drawn. Its top width (`width`), floor width (`bottomWidth`) and depth below
local ground (`depth`) default to 4, 1 and 1 meters respectively. The `edge` profile is one of `smooth`, `linear`,
`convex`, `concave` or `cliff`. Exported terrain already includes the cut. Where the floor reaches zero,
`clipped` stores [x, z, actual cut depth] triples for restoring the ground on edits.

**Road surface** (`surface`, only on paths with `kind: "road"`). The default width depends on the surface:

| `surface` | Surface | Default width |
|---|---|---|
| `asphalt` | asphalt | 7 m |
| `gravel` | gravel | 5 m |
| `dirt` | dirt road | 4 m |
| `trail` | trail | 1.5 m |

Without `surface` the road is treated as a dirt road.

Descriptions of all types are repeated in world.json itself (`wallTypes`, `zoneKinds`, `pathKinds`, `roadSurfaces`).

### Scatter (forest, bushes, rocks)

Scatter instances have no ids: there are thousands of them, and nobody manages them one by one.
`world.json` only gets the `scatter` summary:

```jsonc
"scatter": {
  "file": "scatter.json",
  "total": 1840,
  "counts": { "tree": 1200, "tree_pine": 400, "rock": 240 },
  "map": [ { "z": 256, "map": "..TTTt..rr" }, ... ]   // overview grid: T dense forest, t sparse, b bushes, r rocks
}
```

The full list is in `scatter.json`:

```jsonc
{
  "format": "protolevel/scatter",
  "presets": { "tree": { "kind": "vegetation", "shape": "tree", "color": "#4f8a3a", "defaultSize": [4, 7, 4] } },
  "items":   { "tree": [ [x, z, rotY, scale], ... ] }   // y follows the terrain; size = defaultSize × scale
}
```

### Carved roads and rivers

A `road` or `river` path may have `carved: true`. It means the terrain under it has already been leveled with the
**Carve into terrain** button or by editing a road point elevation, and `terrain_height.raw` includes that. Under a road there is a flat roadbed with a
limited grade; under a river, a riverbed `min(3, max(1, width / 4))` m deep, where `width` is the river's width at that
spot. The riverbed never goes below 0.1 m: where the water is too low for the full depth, it stands higher and the banks
are raised to it. When a carved road or river is moved or its width changes, the editor carves it again under the new
line: the old cut of a road is smoothed back into the ground, the old bed of a river is filled in. Reshaping the
terrain under a road with a brush clears the road's flag. The project keeps any explicit elevations with
`followTerrain: true` until the next point elevation edit or carve. During that time `world.json` omits both
`heights` and `followTerrain` so the road follows the surface in `terrain_height.raw`.

The water surface of a carved river sits 0.2 m below the top of the bank: `min(3, max(1, w / 4)) − 0.2` m above the
riverbed, where `w` is the width at that spot. So the water level is the same at any width and never rises downstream. The water
strip of a river that is not carved lies 0.15 m above the ground.

### River width and tributaries

```json
{ "id": "river_02", "kind": "river", "points": [[192, 206], [130, 188], [82, 180]],
  "width": 4, "widths": [2, 3.5, 4], "joins": "river_01", "carved": true }
```

- `widths` is the river width at each point in meters (as many numbers as points, at least 0.5). Between points the
  width changes smoothly: `w = wa + (wb − wa) · t² · (3 − 2t)`, where `t` is the fraction of the segment from point `a`
  to point `b`. For such a river `width` is the largest of `widths`. Without `widths` the width is `width` everywhere.
- `joins` is the id of the river this one flows into (a tributary). The tributary's last point lies on that river's
  axis. Importers cut the tributary's water strip at the main river's bank, so the two water surfaces do not overlap.
  When carved, a tributary meets the main river's water level. Tributaries never form a loop, and a closed river has no
  `joins`.

### Groups

`groups` are named parts of the world: `[{ "id": "group_01", "name": "Village", "members": [...] }]`.
Every entity of a group (object, wall, zone, path, note) has a `group` field with the group id; `members` repeats
the list for readability. `hiddenInEditor: true` means the group is hidden in the editor (Unity still creates it).
The Unity importer puts the group's entities under a `Groups/<name>` object with a `ProtoLevelGroup` component.
In the project file a group also has `hidden` and `locked`: these are editor view settings.
When editing by hand, either of the two is enough: the `group` field on entities or the `members` list of the group.
A group referenced by `group` but missing from `groups` is created automatically, with its id as the name.

### Unity prefabs (catalog)

The catalog is exported from Unity (Tools → ProtoLevel → Export Prefab Catalog) to `protolevel_catalog.json`:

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

- `size` is the renderer bounds in meters; `offset` is the center of the bottom face of the bounds relative to the
  prefab pivot.
- In the editor a prefab is the preset `prefab:<id>`. The kind (`kind`) is guessed from the folder, the name and the
  labels (`labels`): Buildings → building, Trees → vegetation, Rocks → rock and so on.
- An object from the catalog stores `prefab` (asset path) and `prefabGuid`. The importer loads the prefab by path,
  or by GUID if it was moved. The prefab is placed so that the bottom of its bounds is at `pos` and its bounds equal
  `size` (scale = `size` / prefab bounds; a difference under 2 % counts as 1).
- The catalog is saved in the project file together with the previews. `world.json` only gets the paths:
  `presets["prefab:…"].prefab`.

### The way back: AI → editor

An AI can return an edited `world.json`. Opening that file with the **Open** button **replaces objects, walls, zones,
paths, notes and groups**. The terrain and the scatter stay as they are. Rules for the AI: keep existing `id`s, make new
`id`s unique, take `preset` values only from the dictionary.

## terrain_height.raw

- 16-bit unsigned, little-endian, `resolution[0] × resolution[1]` values (along X × along Z).
- Height in meters = `value / 65535 × heightRange[1]`.
- The first row is the south edge (z = `bounds.minZ`); within a row x grows eastward from `bounds.minX`.

Manual import (square maps only): Unity → Terrain → Settings → Import Raw: Depth 16 bit, Byte Order Windows,
Resolution = `resolution[0]`, Terrain Size = (`size[0]`, `heightRange[1]`, `size[1]`), Terrain position =
(`bounds.minX`, 0, `bounds.minZ`). If the terrain comes out mirrored along Z, enable Flip Vertically. A single Unity
Terrain does not accept a non-square map: the ProtoLevel importer
([unity/com.protolevel.importer](../unity/com.protolevel.importer/README.md)) cuts it into tiles and places them.

## Project file (.protolevel.json)

The editor's full save: everything from `world.json` plus exact heights and layers (base64), the scatter, groups with
view settings (`hidden`, `locked`), the prefab catalog (`catalog`, with previews) and the underlay
(`underlay`: `{ src: "data:image/…", name, opacity, visible, rect: [minX, minZ, maxX, maxZ] }`).
The underlay is an image to draw over; it is not included in the export for AI and Unity.

Terrain (`terrain`): `origin` is the south-west corner, then `sizeX`, `sizeZ`, `cell` (the editor grid step, 1 m),
`maxHeight`, custom layers `customLayers` and `tree`, which is `{ encoding: "quadtree-base64", data }`. The map is split
into 64×64 m tiles, and a tile into 64, 32, 16 and 8 m squares with a 17×17 point grid (4, 2, 1 and 0.5 m step).
The `tree` block stores how the tiles are split, the heights (16 bit, as in `terrain_height.raw`), the layers,
the original heights under contours and the step pinned with the Detail brush; the block layout is described
in `js/terrain.js` (`encodeTree`). `exportStep` is the heightmap step for the export if one is chosen in the World
panel (otherwise auto).

Version 1 projects stored the terrain as a `cell` grid: `heights` (16 bit), `splat` (8 bit) and `base` (heights under
contours, only the rectangle where there are any). They still open; saving writes version 2.
