# ProtoLevel Importer for Godot 4

**English** · [Русский](README.ru.md)

This addon imports a [ProtoLevel](https://github.com/fionov-a-v/ProtoLevel) world sketch into a Godot scene. You get
terrain with collision, objects as placeholders or as your own scenes, scatter, walls with collision, zones as
`Area3D` triggers, paths as `Path3D`, road and river strips, and designer notes.

Requires **Godot 4.3+**. CI imports every editor template with Godot 4.3 in headless mode. It checks node counts,
coordinates, face normals, raycasts against the terrain, walls and object colliders, zone overlap, and that the
saved scene loads back.

## Install

1. Download `protolevel-godot-0.1.0.zip` from the [release](https://github.com/fionov-a-v/ProtoLevel/releases/tag/godot-v0.1.0) and unpack it into the root of
   your project, so that you get `addons/protolevel`. From a clone of the repository, copy `godot/addons/protolevel`
   into your project's `addons/` folder instead. To update, replace the whole `addons/protolevel` folder with the one
   from the new release. All versions: [Releases](https://github.com/fionov-a-v/ProtoLevel/releases).
2. Turn on **ProtoLevel Importer** in Project → Project Settings → Plugins.

## Import

1. In ProtoLevel, choose **Export → Archive .zip**.
2. In Godot, choose Project → Tools → **ProtoLevel: Import World…** and pick `<name>_export.zip`. You can also pick
   an unpacked export folder, or a single `world.json`. Without `terrain_height.raw`, the terrain is built from the
   coarse 8 m grid in `world.json`.
3. The importer saves the scene to `res://protolevel/<world>/<world>.tscn` and opens it. The terrain mesh and
   collision are saved next to it as `.res` files, which keeps the `.tscn` small.

**Reimport** after you change the sketch: open the generated scene and choose Project → Tools →
**ProtoLevel: Reimport Current World**. The importer remembers the source file in the root node's `source_file`.

Reimport overwrites the generated scene, so don't edit that scene itself. Instance it in your own level scene
(drag the `.tscn` into it) and put your gameplay, lighting and environment there. Reimport then updates the blockout
and leaves your level untouched.

## What gets created

```
ProtoLevel · <world>        ProtoLevelWorld (Node3D): world_name, source_file, bounds_min/max
├─ Terrain
│  ├─ TerrainMesh           ArrayMesh, vertex colors from the surface layers (up to 513 vertices per side)
│  └─ TerrainCollision      StaticBody3D + HeightMapShape3D at full heightmap resolution
├─ Objects / Buildings, Vegetation, Rocks, Props, Blockout, Gameplay
│  └─ house_small_01 · Smithy   Node3D at pos, rotated by rotY
│     ├─ Blockout           placeholder mesh scaled to size (or Scene: your scene from the Scene Map)
│     ├─ Collision          StaticBody3D: a box, or a cylinder for trees, towers and lamps
│     └─ Light              OmniLight3D for lamps
├─ Scatter / tree, bush, …  one MultiMeshInstance3D per preset (no collision)
├─ Walls / <id>             StaticBody3D, mesh follows the terrain, trimesh collision; boundary walls: collision only
├─ Zones / <id>             Area3D trigger (the polygon from 2 m below to 30 m above the terrain);
│                           "area" zones are plain Node3D labels
├─ Paths / <id>             Path3D (Curve3D 0.3 m above the terrain, in point order); roads and rivers get a Strip mesh
└─ Notes / <id>             Marker3D + Label3D
```

Notes, the colored zone shapes and the look of gameplay markers (spawns, NPCs, loot, flags) are **editor-only**.
They remove themselves when the game runs; the marker nodes with their metadata stay.

**Coordinates:** 1 unit is 1 meter. +X is east, +Y is up, **−Z is north**: a sketch point `(x, y, z)` becomes
`Vector3(x, y, -z)`. This matches the editor's `.glb` export. An object with `rotY = 0` faces north (−Z), and
`rotation.y = -deg_to_rad(rotY)`.

## Using the data in code

Each entity node has a `protolevel` metadata dictionary with `id`, `name`, `kind` or `type`, `preset`, `tags`,
`refs`, `group`, `note` and `size`, plus `points`/`polygon` for walls, zones and paths. Nodes are also in groups:
`protolevel`, `protolevel_<kind>` (for example `protolevel_gameplay`, `protolevel_combat`) and
`protolevel_group_<group id>`.

```gdscript
@onready var world: ProtoLevelWorld = $"ProtoLevel · Riverside village"

func _ready() -> void:
    var spawn := world.of_preset("spawn_player")[0] as Node3D
    $Player.global_transform = spawn.global_transform

    for zone in get_tree().get_nodes_in_group("protolevel_combat"):
        zone.body_entered.connect(_on_combat_zone_entered.bind(zone.get_meta("protolevel").id))

    var patrol := world.find_entity("patrol_01") as Path3D   # by id from world.json
    var village := world.group_members("Village")             # by group name or id
```

## Your scenes instead of placeholders

1. Create a **ProtoLevelSceneMap** resource (FileSystem → right click → New Resource…).
2. Fill `scenes`: a ProtoLevel preset id (`house_small`, `tree`, `rock`, `spawn_player`, …, or `prefab:<id>` for
   catalog items) mapped to a `PackedScene`.
3. Pick `fit`: **Keep Scale** places the scene as is, at the object's position. **Fit Height** scales it
   uniformly to the sketch height. **Fit Bounds** stretches it to the sketch size. Both fit modes put the bottom
   of the scene's bounds on the ground point.
4. Set the resource path in Project Settings → ProtoLevel → Import → **Scene Map** and reimport.

## Settings

Project Settings → **ProtoLevel → Import**. Turn on Advanced Settings if the section is hidden.

| Setting | Default | |
|---|---|---|
| Output Folder | `res://protolevel` | where the generated scenes go |
| Scene Map | — | your scenes instead of placeholders |
| Terrain / Terrain Collision | on / on | terrain mesh, `HeightMapShape3D` |
| Objects / Object Collision | on / on | placeholders or scenes, simple colliders |
| Snap Objects To Ground | off | put objects on the terrain instead of using `pos.y` |
| Scatter | on | `MultiMesh`, no collision |
| Walls, Zones, Paths, Road Strips, Notes | on | |

## Limits

- The terrain is a plain mesh with vertex colors, not a terrain plugin (Terrain3D, HTerrain). For those, use
  `terrain_height.raw` from the export: 16-bit little-endian, the first row is the south edge
  (see [WORLD_FORMAT.md](https://github.com/fionov-a-v/ProtoLevel/blob/main/docs/WORLD_FORMAT.md#terrain_heightraw)).
- Scatter has no collision. Put trees that need it into the Scene Map, or turn the scatter off and use your own
  foliage tools.
- Roads and rivers carved in ProtoLevel are already part of the heightmap.
- A river whose width changes from point to point gets a strip of that width. A tributary's strip stops at the main
  river's bank. The path's `protolevel` metadata keeps `widths` (width at each point) and `joins` (the main river's id).

## License

MIT, see [LICENSE](LICENSE).
