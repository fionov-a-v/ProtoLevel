# Changelog

**English** · [Русский](CHANGELOG.ru.md)

The editor is a web app without version numbers: the [demo](https://fionov-a-v.github.io/ProtoLevel/) always runs the
latest `main`, so editor changes are listed by date. The Unity importer, the Godot importer and the MCP server have
versions. Downloads are on [Releases](https://github.com/fionov-a-v/ProtoLevel/releases), tagged `unity-vX.Y.Z` and
`godot-vX.Y.Z`.

- [Editor](#editor)
- [Unity importer](#unity-importer)
- [Godot importer](#godot-importer)
- [MCP server](#mcp-server)

## Editor

### 2026-12-29

- **Road elevation.** Set an elevation in meters for any point or choose **Follow terrain**. Editing a point's elevation
  raises or lowers the ground under the road. Set the maximum grade in parts per thousand (‰). If two fixed points
  require a steeper grade, the editor shows the required grade and leaves the terrain unchanged.
- **Terrain → Ditch.** Choose depth, top and bottom widths and an edge profile, then draw the centerline.
  Editing or deleting the ditch updates the terrain. The River tool has also moved to Terrain.
- **Contours** replaces Lasso in the Terrain panel. Closing an outline opens a dialog with the elevation at the
  first point. The ground stays unchanged until you apply the settings. Click a contour to edit it again.
- When extending the map with **Continue edge terrain** off, choose the elevation of the new strip.
  It defaults to the map's base height.
- Fast brush strokes now leave a continuous trail. The 2D view redraws only the affected area while painting.
- Where a player route overlaps a road, click the line to select the route or the edge to select the road.

### 2026-12-26

- **Ctrl+S saves to the opened file** in Chrome, Edge and other Chromium browsers on desktop, with no new copies in
  Downloads. The file name is shown next to the world name; a dot means some edits are not in the file yet. The link
  to the file survives a page reload. If another program changed the file, the editor asks before overwriting it.
  **File → Save as…** (Ctrl+Shift+S) picks another file. Firefox and Safari give pages no access to files, so saving
  there is still a download.
- Labels no longer pile up on dense or zoomed-out maps. In the new **Auto** mode a label shows only the name, moves
  around its object to find free space and is hidden if there is none; zones, roads and buildings come first.
  Identical neighbours share one label (“Barrel ×5”), and equal contour heights are not repeated side by side. The
  full `id · name` appears on hover and for the selected item. **Show → Labels** also has All (the old view),
  Selected only and None.
- Large maps draw faster when zoomed out. Distant terrain is drawn with a coarser grid, with no gaps between parts;
  distant scatter uses simpler shapes, and scatter outside the view is skipped. The scatter brush rebuilds only the
  part of the forest it touched. In 2D mode scatter is redrawn only when the zoom or the scatter itself changes. Only
  the picture is simplified: heights, brushes and export work with full data.
- Maps with many objects draw faster at any distance: identical parts of all objects are drawn together. Undo, opening
  a map and finding the object under the cursor are faster too.

### 2026-12-22

- The first visit to the demo opens the Riverside village sample instead of an empty map. The sample is shown once.
- Roads: moving a carved road or changing its width carves it again along the new line and smooths the old cut or
  fill. A road is carved at the terrain step, and finer areas such as a brook or detailed patches keep their own step.
  A brush stroke that changes terrain under a carved road clears its "carved" mark.
- Map extension: **Continue edge terrain** option. Without it, a new strip is flat ground at the map's base height
  with a 32 m blend from the old edge.

### 2026-12-21

- Adaptive terrain grid: 64 m tiles, each a quadtree with 4, 2, 1 or 0.5 m steps. The grid gets finer where the
  terrain changes and coarser again within 2 cm. The **Detail** brush and box pin a 1 or 0.5 m step.
- Project format v2. Version 1 projects still open; `world.json` and `scatter.json` stay at version 1. The heightmap
  step for export is chosen in the World panel (auto, 0.5, 1, 2 or 4 m).
- Rivers: width at each point and tributaries that attach to another river. A carved river is carved again after its
  points move. The bed is a quarter of the width deep, 1–3 m, and never below 0.1 m.
- Map extension without a size limit: 128, 256 or 512 m steps, or any number of metres up to 10 000.
- Undo stores only the changed tiles. The terrain mesh takes 49 bytes per point instead of 65.

### 2026-12-19

- The active spawn marker is hidden during a 3D playtest.

### 2026-12-13

- **Playtest:** walk the level as a player capsule in first or third person, with running, jumping, steps, slopes,
  a ledge probe and a route timer.
- **Contours:** a lasso terrain brush, contours stored as world entities, intermediate contours, isolines (H).
- New interface: tool rail, settings for the current tool only, an Objects panel, File, Export and Show menus,
  Scene and Groups tabs.
- Copy, cut and paste, also between worlds. Extend paths and walls with the ＋ handles at their ends.
- Custom paint layers with a name and colour; they go to `world.json`, the map, `.glb` and the importers.
- Terrain heights dialog: height limit, raise or lower everything, scale the relief.
- **AI** menu: connect the open world to the [MCP server](#mcp-server).

### 2026-12-12

- glTF 2.0 export (`.glb`) of the whole blockout, with ProtoLevel data in node `extras`.

### 2026-12-11: first public version

- Terrain brushes and painting, object presets, walls, zones, paths and roads carved into the terrain, scatter,
  notes, groups, ruler, 2D mode without WebGL.
- Exports for AI and engines: `brief.md`, `world.json`, `topdown.png`, RAW heightmap, ZIP archive.
- Templates: Riverside village, Arena, Mountain pass.
- English and Russian interface, offline mode (PWA), demo on GitHub Pages.
- JSON Schema for `world.json` and `scatter.json`, unit tests and headless browser tests in CI.

## Unity importer

Package `com.protolevel.importer`, folder [unity/com.protolevel.importer](unity/com.protolevel.importer/README.md).

### [0.5.1](https://github.com/fionov-a-v/ProtoLevel/releases/tag/unity-v0.5.1) (2027-01-01)

- **HDRP roads.** Gravel roads, dirt roads and trails no longer turn black or disappear on import or update
  because of the eight-layer limit per tile. The importer identifies new layers before Unity assigns their asset paths.
- The importer drops its unused layers first, then merges similar colors if needed. The report lists each
  substitution by tile. Layers added manually in Unity are preserved.
- To repair an existing world, select **Update existing world** with **Terrain → Update changed areas**.
  Keep the original tile size and reuse the existing export.

### [0.5.0](https://github.com/fionov-a-v/ProtoLevel/releases/tag/unity-v0.5.0) (2026-12-29)

- The importer reads road point elevations from `heights`. On uncarved roads, points without an override
  follow the terrain. Carved roads follow the finished profile in the exported terrain.
- Reimport detects elevation changes even when X and Z stay the same. It updates `ProtoLevelPath` points
  and the optional road mesh.
- Tested in Unity 6000.7.0f1 with a local `.tgz` install, a road update and a ditch import.

### 0.4.1 (2026-12-21)

- Builds in Unity 6.7: the reimport plan cache no longer uses `GetInstanceID()`.
- Rivers with a width at each point and tributaries; the bed is 1–3 m deep, as in the editor.
- Reimport rebuilds a river when only its widths, its mouth or the main river's line changed.

### 0.4.0 (2026-12-13)

- **Non-destructive reimport.** Entities are matched by ID. Positions, names, parents, your own child objects and
  components made in Unity are kept.
- Three modes: Update existing world, Replace, Import as a new copy. **Preview changes** before applying.
- Per-object protection: Update, Keep transform or Don't touch. A conflict resolved in favour of Unity is reported
  once. Undo and Redo pick the matching baseline.
- Terrain is updated only where the sketch changed, so manual sculpting elsewhere survives.
- Worlds imported by 0.3.0 are migrated on the first update.
- Custom paint layers; road surfaces moved to layer indices 1000 and up.

### 0.3.0 (2026-12-12)

- Import window, report, progress, catalog dialogs and error messages in English. Russian README.

### 0.2.0 (2026-12-11)

- First version: Unity Terrain with tiles and layers, objects or prefabs from a catalog, walls, trigger zones, paths,
  notes, groups.

## Godot importer

Addon `addons/protolevel`, folder [godot/addons/protolevel](godot/addons/protolevel/README.md). Godot 4.3+.

### 0.1.0 (2026-12-22)

First release; in development since 2026-12-12.

- Import a `.zip` export, an unpacked folder or a single `world.json` into `res://protolevel/<world>/`.
- Terrain mesh with `HeightMapShape3D` collision, objects as placeholders or your own scenes (Scene Map),
  `MultiMesh` scatter, walls with collision, `Area3D` zones, `Path3D` paths.
- Road and river strips, including rivers with a width at each point and tributaries. Custom paint layers.
- Designer notes, and ProtoLevel data in each node's `protolevel` metadata.
- **Reimport Current World.** It overwrites the generated scene, so instance that scene in your level instead of
  editing it.

## MCP server

[mcp/server.mjs](mcp/server.mjs), Node 22, no dependencies. Runs from the repository; not published separately.

### 0.3.0 (2027-01-01)

- New `extend_map` tool adds land to any side of the map: `north`, `south`, `east`, `west` in meters. Nothing that
  exists moves. The new land continues the heights of the edge or is flat at `height`. In the editor it is
  a single Ctrl+Z step.
- The “outside the map” error points the AI to this tool.

### 0.2.0 (2026-12-29)

- `draw_path` with `kind: "ditch"` cuts a ditch into the terrain. Set `depth`, `width`, `bottomWidth` and `edge`
  to shape the profile. Editing, moving or deleting a ditch updates the ground in both live and project file modes.
- `carve_path` reports an error if fixed road elevations conflict with the grade limit.

### 0.1.0 (2026-12-13)

- MCP over stdio for Claude Desktop, Claude Code and other clients. Edits appear in the open editor tab at once,
  and each one is a single Ctrl+Z step.
- 24 tools shared with the editor: read the world, place objects, walls, zones, carved paths, notes, groups, edit,
  move and delete, contours, painting, scatter.
- `--project` mode edits a project file without the editor.
- Only 127.0.0.1, with Host and Origin checks.
- Since 2026-12-21 (same version): AI edits carve rivers and roads again after they move
  (`result.recarvedRivers`, `result.recarvedRoads`).
