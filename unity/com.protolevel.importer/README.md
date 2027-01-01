# ProtoLevel Importer for Unity 0.5.1

**English** · [Русский](README.ru.md)

Imports a ProtoLevel export (`<name>_export.zip`) into the open scene with one button.
Works in Unity 2021.3 and later with the Built-in pipeline, URP and HDRP.

## Installation

Window → Package Manager → "+" → **Add package from git URL…** →
`https://github.com/fionov-a-v/ProtoLevel.git?path=/unity/com.protolevel.importer#unity-v0.5.1`

The `#unity-v0.5.1` tag pins a release; without it you get the latest code from `main`. To update, change the tag in
`Packages/manifest.json`. All versions and what changed in each: [Releases](https://github.com/fionov-a-v/ProtoLevel/releases).

From a file: download `com.protolevel.importer-0.5.1.tgz` from the [release](https://github.com/fionov-a-v/ProtoLevel/releases/tag/unity-v0.5.1), put it inside
your project (for example in `Packages/`), then "+" → **Add package from tarball…**. Unity keeps the path to the file,
so leave it there.

Or from a clone of the repository: "+" → **Add package from disk…** → pick `package.json` in this folder.

You can also just copy the `com.protolevel.importer` folder into your project's `Packages/`.

The first time the package is added, Unity creates `.meta` files in this folder. Keep them if you install the package
from git: a read-only package does not work without them.

## Importing

1. In the ProtoLevel editor, choose **Export → Archive .zip**.
2. In Unity, open **Tools → ProtoLevel → Import World…**.
3. Pick the `.zip`, an unpacked folder or a `world.json`. The window shows the world size and the number of objects.
4. For the first import, choose **Import as a new copy**.

## Reimport

In **Tools → ProtoLevel → Import World…**, check **Target world**. The importer prefers the selected world,
then matches by source file and finally by world name. Pick the root manually for ambiguous matches or renamed worlds.

- **Update existing world** matches entities by ID. Uncheck sections to leave them untouched. **Preview changes…**
  lists changes, conflicts and removals. Choose **Apply** or **Update world** to proceed.
  **Tools → ProtoLevel → Reimport Selected World** uses the selected world's source file and import settings
  (sections, Prefab Map) together with the update policies saved in the window.
- **Import as a new copy** creates an independent root and asset folder with a suffix such as `_2` or `_3`.
- **Replace** deletes the selected root and its asset folder after confirmation. Back up your work first.

If both editors moved an object, **Keep Unity** preserves the Unity pose and **Use sketch** applies the exported pose.
The decision is remembered: the conflict is reported again only after the sketch changes that element once more.
For moved walls, zones and paths the choice includes geometry. The importer preserves manual names, parents, root scale,
added children and components, zone events and tag filters. Attach your own content directly to the entity root.
Sketch data including tags, references and note text comes from the export. Visual changes replace generated children
and colliders. Edits inside them may be lost. Existing materials and terrain layer textures are reused.

Choose **On reimport → Keep transform** to freeze pose and parent or **Don't touch** to protect a subtree.
The entity inspector shows the import date; **Compare with source** checks the element against the export.
The **GameObject → ProtoLevel** menu also supports multiple selections. **Detach** removes the link.
The next import creates a new object if its ID still exists in the sketch. For removed IDs, choose **Delete**, **Disable**
or **Keep**. Delete disables objects with user components or children.

**Terrain → Update changed areas** preserves sculpting and paint where the sketch stayed unchanged.
**Rebuild**, layout or height range changes and missing baseline data trigger a full rebuild.
When migrating from 0.3.0 choose **Keep Unity** for poses and names and separately **Terrain → Keep** for terrain edits.
**Scatter → Update** replaces imported scatter as a whole because instances have no IDs. **Keep** skips it.
Keep `Source~` with the world. Undo restores the scene. The importer keeps earlier snapshots in
`Temp/ProtoLevelUndo` during the editor session so reimport after Undo or Redo uses the matching baseline.
Revisions share unchanged terrain maps. If the matching history is missing after a restart, the importer
uses the scene for entities and the saved `Source~` baseline for terrain. Undo does not restore asset files or mesh edits.

In editor scripts, `Import` requires confirmation before replacing an existing world. Cancellation returns
`null`. In batch mode a matching world name raises `InvalidOperationException` before the scene or assets change.
Use `Update` for an existing world or
`ImportCopy` for an independent copy.

Meshes that are no longer used are deleted by the next update, so Ctrl+Z right after an update restores removed walls
intact. Meshes referenced by your prefabs or other scenes are never changed or deleted.
Heightmap changes above resolution 2049 cannot be undone.

### Editor checklist

Run in Unity 2021.3 LTS and Unity 6 with Built-in and URP.

1. Import the riverside village. Move a house, add a Point Light, bind a zone event and replace the grass texture.
2. In the sketch move that house and another house, remove a fence, add a tree, raise a hill and export to the same file.
3. Compare **Preview changes…** with the **Reimport Selected World** report. Check the first house conflict, second
   house pose, light, zone event, grass texture, fence, tree and hill.
4. Save the scene and repeat. Expect **World is up to date** and a clean scene. Check Ctrl+Z after a separate update.
5. Import a copy. Cancel and then confirm **Replace** on the test copy. Verify that the original stays intact.

## What you get in the scene

```
ProtoLevel · <world name>    ProtoLevelWorld: name, source file, bounds, Find(id)
├─ Terrain                   Unity Terrain tiles, connected to each other
├─ Objects
│  ├─ Buildings / Vegetation / Rocks / Props / Blockout / Gameplay
│  │  └─ house_small_01 · Smithy   ProtoLevelEntity + a "Blockout" placeholder or your prefab
├─ Groups
│  └─ Village                ProtoLevelGroup: everything that was in the "Village" group in the editor
├─ Scatter                   scatter as regular objects (only when the terrain is not imported)
├─ Walls                     mesh + MeshCollider (boundary walls get only the collider)
├─ Zones                     ProtoLevelZone: polygon, Contains(), onEnter/onExit events
├─ Paths                     ProtoLevelPath: points, Evaluate(distance), a water strip for rivers
└─ Notes                     ProtoLevelNote: text in the Scene view, not included in builds
```

Assets (TerrainData, layers, materials, meshes) are created in `Assets/ProtoLevel/<world name>/`.

### Terrain

- Heights come from `terrain_height.raw`, surface layers from `terrain_splat.raw`.
- Without these files (for example, when an AI wrote the `world.json`), the terrain is built from the coarse `overview` grid.
- A map of any size and shape is cut into tiles with sides up to **Max tile size** (512 m by default).
  Edge tiles are shorter, so the terrain matches the sketch map exactly: 1024×896 m → 2×2 tiles.
  Tiles are placed at the sketch's world coordinates, even when the map corner is negative.
- ProtoLevel layers become TerrainLayers with a plain color texture. Replace the textures in
  `Assets/ProtoLevel/<world>/Terrain/*.terrainlayer` with your own: existing layers survive updates.
- Road points with explicit elevations keep their height on import and update. On an uncarved road,
  `null` entries in `heights` follow the terrain. Enable **Strip mesh for roads (over the terrain)** to see a raised road above the ground.
  On carved roads the importer follows the exported terrain along the whole road, including between control points.
- Ditches are already cut into the exported terrain. A `ProtoLevelPath` with kind `ditch` marks the centerline.
- **HDRP road fix in 0.5.1.** If gravel roads, dirt roads or trails look black or disappear, install 0.5.1.
  Select **Update existing world** and **Terrain → Update changed areas**, keep **Paint roads and rivers with terrain layers**
  enabled and select the same export. Keep the original **Max tile size** to preserve manual sculpting.
- HDRP draws up to eight terrain layers per tile. The importer removes its unused layers first. If necessary,
  it combines its closest colors and lists each substitution and tile in the import report. For example, a dirt
  road can use the local dirt texture. The importer preserves layers added in Unity. If these alone leave too few
  slots, inspect the tile's layers. Reducing **Max tile size** can keep more surfaces separate, but changing it
  rebuilds the terrain and replaces manual edits.
- Roads are painted on the terrain with a separate layer per surface: `road_asphalt`, `road_gravel`,
  `road_dirt`, `road_trail`. Rivers are painted with the `water` layer and also get a water strip mesh.
  If a river was carved into the terrain in the editor, the water surface is flat and sits inside the riverbed.
  A river whose width changes from point to point gets a strip of that width (`ProtoLevelPath.widths`). A tributary's
  strip stops at the main river's bank (`ProtoLevelPath.joins` names the main river).

### Scatter: forest, bushes, rocks

- Instances from `scatter.json` are placed as **terrain trees** (Terrain Trees). Thousands of trees render quickly this way,
  and trees and rocks get colliders.
- Without a Prefab Map, a placeholder prefab is created for each preset in `Assets/ProtoLevel/<world>/Prefabs/`.
- A Prefab Map row for a preset (`tree`, `tree_pine`, `bush`, `rock`, `cliff`) replaces the placeholder with your models.
  Several variants in a row alternate. For terrain trees the prefab needs a MeshRenderer or LODGroup on its root.
  Without one, the instances are placed as regular objects under `Scatter`.
- The row's `fit` sets how the prefab is fitted to the preset bounds: `FitHeight` by height, `FitBounds` by width too.
- When the terrain is not imported, scatter is placed as regular objects as well.

### Objects

- `pos` is the base center, `rotY` is `eulerAngles.y`, the front faces +Z (as in Unity).
- By default you get a placeholder of the same shape as in the editor, with colliders.
- Gameplay markers (spawns, NPCs, objectives, checkpoints) are tagged `EditorOnly` and do not end up in builds.
  Your scripts take their place in the game: find the markers with `ProtoLevelWorld.OfPreset("spawn_enemy")`.
- Street lamps get a Point Light.

### Your own prefabs right in the editor: the catalog

1. **Tools → ProtoLevel → Export Prefab Catalog…** (or the button at the bottom of the import window). Pick the folder
   with prefabs inside `Assets` and where to save `protolevel_catalog.json`.
2. For each prefab the catalog stores the path, GUID, category (the first folder under the chosen one), renderer bounds
   and a 96×96 preview. Previews take a few seconds while the progress bar runs.
3. In the ProtoLevel editor, click **Unity catalog…** in the Objects section and pick this file. The prefabs appear
   in the palette with previews and their real sizes.
4. Objects placed from the catalog keep the prefab path (`prefab`). The importer places such a prefab by itself,
   without a Prefab Map: bottom of the bounds at the object point, size as in the sketch. If the prefab was moved,
   it is found by GUID. If the prefab is missing from the project, a placeholder is used and the import report lists
   the missing paths.

Asset labels also go into the catalog and help the editor guess the kind: the `tree` label → vegetation.

### Groups

Editor groups ("Village", "Northern forest") become objects under `Groups/<name>` with a `ProtoLevelGroup`
component. They contain all the group's objects, walls, zones, paths and notes. To find a group from code:
`world.Group("Village").Members()`. Groups hidden in the editor are imported as usual.

### Your own prefabs: Prefab Map

1. Assets → Create → **ProtoLevel → Prefab Map**.
2. In the asset's ⋮ menu, choose **Add rows for all ProtoLevel presets**.
3. Drag prefabs into the rows you need. Rows without prefabs are ignored.
4. Set this asset in the import window.

Row settings:

- `prefabs`: several variants. The variant is picked by object id, so it does not change on reimport.
- `tag`: apply the rule only to objects with this tag. For example, `house_small` with the `tavern` tag → a tavern prefab.
- `fit`:
  - `KeepPrefabScale`: the prefab as is;
  - `FitHeight`: scale to the sketch's `size` height;
  - `FitBounds`: stretch to the sketch's bounds.
- `randomYaw`: a random rotation (by id), handy for trees and rocks.
- `keepBlockoutCollider`: add a simple bounds collider if the prefab has none.

### Zones

- Zones other than `area` get a trigger: a set of convex prisms up to 30 m above the terrain and a shared
  kinematic Rigidbody.
- `ProtoLevelZone.onEnter` and `onExit` fire once per object with the `filterTag` tag (`Player` by default).
- `Contains(point)` checks a point without physics.

### Paths

- `ProtoLevelPath.points` stores ground points in the direction of travel.
- `GetPoint(i)`, `Length` and `Evaluate(distance)` are handy for NPC patrols. Who patrols is stored in `ProtoLevelEntity.refs`.

## Example: put the player at the spawn

```csharp
var world = FindAnyObjectByType<ProtoLevel.ProtoLevelWorld>(); // or a reference in the Inspector
var spawn = world.OfPreset("spawn_player")[0].transform;
player.SetPositionAndRotation(spawn.position, spawn.rotation);
```

## Troubleshooting

- **The terrain is pink in URP or HDRP:** check that a Render Pipeline Asset is set in Project Settings → Graphics.
  The importer uses the `Universal Render Pipeline/Terrain/Lit` or `HDRP/TerrainLit` shader.
- **Objects float or are sunk:** turn on **Snap to the terrain height**.
- **world.json parse error:** the message gives the line number. Most often it is an extra comma after a manual or AI edit.
