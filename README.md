# ProtoLevel

**English** · [Русский](README.ru.md)

A lightweight in-browser editor for quickly sketching game worlds: terrain, objects, walls, zones, paths and notes.
The sketch is saved as a meaningful `world.json` that AI assistants (Claude, ChatGPT) and the Unity and Godot importers understand,
and the whole blockout exports to glTF (`.glb`) for Blender, Godot, Unreal and other engines.

[![CI](https://github.com/fionov-a-v/ProtoLevel/actions/workflows/ci.yml/badge.svg)](https://github.com/fionov-a-v/ProtoLevel/actions/workflows/ci.yml)

**Try it without installing:** https://fionov-a-v.github.io/ProtoLevel/. The editor can be installed as an app
(the install icon in the address bar); after the first visit it works offline.

## Demos

### Riverside village · 15 s

[![A riverside village takes shape with a road, houses, a fence and woodland](docs/media/village.webp)](https://fionov-a-v.github.io/ProtoLevel/)

### Contours, river and road · 17 s

Trace a plateau with the Contours tool and raise it to 15 m. Carve a riverbed and grade the slope for a gravel road.

![Editing a contour and carving a river and road into the terrain](docs/media/terrain.webp)

### Combat zone and player route · 13 s

Outline the center of the arena, draw a route around cover and check it from another angle.

![The red combat zone and the green player route across the arena](docs/media/arena.webp)

### Import into Unity · 14 s

See the terrain, paths, buildings and forest appear layer by layer in Unity 6.

![A 14-second tour from ProtoLevel to Unity showing terrain, paths, buildings and forest](docs/media/unity.webp)

### From village sketch to cartoon world in Unity · 25 s

The AI conversation is scripted. The Unity 6 import and update are real. The designer reroutes the road and moves two cottages in ProtoLevel, then asks Pip to update the Unity scene. The custom artwork stays in place.

![A village sketch becomes a cartoon scene in Unity, then the road and two cottages move](docs/media/storybook.webp)

## Run it locally

No build and no internet needed: Three.js is included in the project (`vendor/three`).

```bash
git clone https://github.com/fionov-a-v/ProtoLevel.git
cd ProtoLevel
python3 serve.py
```

Then open http://127.0.0.1:5173

`serve.py` tells the browser not to cache files. With a plain `python3 -m http.server` the browser may mix old and new
modules after an update, and the viewport stays black. If that happens, reload with cache clearing (Ctrl+Shift+R).

If something goes wrong, the error is shown in a red box in the bottom-right corner of the viewport.

## Tests

- **In the browser:** run `python3 serve.py` and open http://127.0.0.1:5173/tests/unit.html.
- **In Node 22+:** `npm test`: the unit tests and an end-to-end test of the MCP server (no dependencies, no `npm install` needed).
- **glTF:** `npm i --no-save gltf-validator@2.0.0-dev.3.10 && node --import ./tests/node-setup.mjs tests/validate_gltf.mjs`:
  the `.glb` export of every template passes the official Khronos glTF Validator.
- **Schemas:** `python3 tests/check_schemas.py` (needs `pip install jsonschema`).
- **In a headless browser:** `python3 tests/browser_smoke.py` (needs `pip install playwright` and
  `python -m playwright install chromium`): unit tests in Chromium, the editor in both languages, world templates.
- **Godot importer:** `node --import ./tests/node-setup.mjs tests/godot/make_exports.mjs /tmp/exports`, then
  `godot --headless --path godot --import` and
  `godot --headless --path godot --script res://tests/import_test.gd -- /tmp/exports` (Godot 4.3+).
- **Translation:** `python3 tests/check_i18n.py`: every Russian string in `js/` is wrapped in `t()` and present in `js/locales/en.js`.

CI runs the same checks on every push and pull request. After editing `index.html`, rebuild the test page without
WebGL: `bash tests/mk_smoke.sh`.

## Features

- **Interface:** a tool strip on the left (Select, Objects, Terrain, Wall, Zone, Path, Scatter, Note, Ruler, World) and
  next to it the settings of the current tool only. The top bar has the File, Export and Show menus. On the right are
  the Scene and Groups tabs and the properties of the selection, split into collapsible sections.
- **World templates:** the New world dialog can start from a ready example: Riverside village (open world),
  Arena (team-versus-team combat), Mountain pass (linear level), or from an empty map.
  The first time you open the editor it shows Riverside village, so there is something to explore and walk through.
- **Terrain:** Raise, Lower, Smooth, Flatten, Noise, Paint and Detail brushes. 8 built-in surface layers plus your own
  (“＋ Custom layer”: name and color, stored in the world, exported to `world.json`, Unity and Godot).
- **The terrain grid adapts to detail:** flat ground is stored as 4 m squares. Where you paint, the grid gets finer by
  itself, down to 2, 1 or 0.5 m (about a third of the brush radius), and coarser again when you release the button if
  the shape allows (2 cm tolerance). The Detail brush (8) pins a 1 or 0.5 m step, and Coarsen (or Shift) unpins it.
  It works with the brush or with a box: switch to **Box** (or press 8 again) and drag a rectangle to set the step in
  all of it. While Detail is selected, the 3D view colors the terrain by grid step. Large flat maps take several times
  less memory and file space.
- **Terrain → Contours (7).** Draw freehand or press 7 again to place individual points. Close the outline by
  clicking its first point, pressing Enter or double-clicking. The dialog starts with the elevation at the first point.
  Set the elevation, slope profile, width and side, then click **Apply** to change the terrain.
  Click a contour to edit it, drag the outline or its points, or delete it to restore the ground underneath.
  H toggles contours and isolines. Shift-click two nested contours to add intermediate ones by count or interval.
  The project stores the contours. Exports include the resulting terrain.
- **Terrain heights:** the “Terrain heights…” dialog in the World panel sets the height ceiling, raises or
  lowers the whole terrain and scales the relief; objects and notes can stay on the ground. Undoable.
- **Objects:** 22 presets (blockout, buildings, vegetation, rocks, props, gameplay), G/R/S gizmo, snapping to the grid and to the ground.
- **Walls (W):** wall, half wall, fence, cliff, invisible boundary; drawn as polylines that follow the terrain.
- **Zones (Z):** area, combat, safe, trigger, spawn zone, quest, restricted; highlighted right on the ground.
- **Path (P).** Draw a player route, patrol, arrow or road. Where a route follows a road, click the route line
  to select it or click near the road edge to select the road. A path or a wall can be
  extended: select it and click the **＋** icon at either end, or start drawing the same kind from its end.
- **Scatter (L):** a brush that plants forests, bushes and rocks by the thousand. Set the density, the height range in meters
  for each kind (say, trees 6–12 m), and keep plants off roads, water and steep slopes. Shift erases.
- **Terrain → Ditch.** Set the depth, top and bottom widths and edge profile. Draw a line and press Enter to dig.
  Moving, reshaping or deleting the ditch updates the ground.
- **Terrain → River.** Place points downstream, press Enter, then select **Carve into terrain** to dig the bed.
  A river's width can change from point to point. Drag the blue points on the banks, or
  type the width of the selected point in the inspector, so the river spreads out into a pool or narrows into a channel.
  If the river is carved, its bed is re-dug right away when you change the width or move points: where the new bed
  follows the old one, the water keeps its level, and the old bed off to the side is filled in.
  Drag a river's end onto another river and it snaps to that river's axis: the river becomes a tributary. A tributary
  follows the main river when you move it.
- **Road elevation.** Roads follow the terrain by default. Select a point on the map or in the inspector and enter
  its elevation in meters. The terrain adjusts to the road. Two adjacent points with fixed elevations define
  a constant grade. Equal elevations give a level stretch. **Follow terrain** clears the override.
  **Max grade, ‰** sets the maximum rise in meters per kilometer. For example, 40‰ means 4%.
  If two fixed points require a steeper grade, the editor identifies them and leaves the terrain unchanged.
- **Carve into terrain** levels the roadbed and blends the shoulders into the surrounding ground.
  An empty grade field uses the surface limit of 80‰ for asphalt, 120‰ for gravel, 150‰ for dirt or 300‰ for trails.
  On a river the button digs a riverbed as wide as the river, where the water never flows uphill. A tributary meets the main river's water level and
  does not fill in its bed. Carving the main river again re-carves its tributaries. The inspector shows the road's
  current grade. When a carved road is moved or its width changes, it is carved again along the new line, and the old
  cut is smoothed back into the ground around it. Brush strokes under a road reshape the surface, even on just one side.
  The project keeps the point elevations. Change a point elevation or choose **Carve into terrain** to apply them again.
  A road crossing a finer grid (near a stream, in a detailed area) keeps that area's detail and doesn't
  make the grid finer along the whole road.
- **Road surfaces:** asphalt, gravel, dirt, trail. Chosen while drawing or in the properties; sets the color and width.
- **Extending the map:** start small (64 m). Move the camera to the edge, and “＋ 128 256 512 [custom] m” appears
  there: click a number, or type your own whole number of meters (up to 10 000) and press Enter. The N/S/W/E buttons
  in the World panel use the same steps. By default the edge terrain continues. Untick **Continue edge terrain** (next to
  the steps, or in the pill at the edge) to set the elevation of the new flat strip. It defaults to the map's base height
  and blends into the old edge over 32 m. Editing the field leaves the map's base height unchanged. Objects keep their coordinates, and the extension can
  be undone. The map size has no fixed limit; very large maps are limited by the browser's memory.
- **Notes (N):** sticky notes in the world; clicking an object attaches the note to it.
- **Shape editing:** drag points with the mouse, a gray midpoint adds a vertex, Del removes one; drag the whole shape;
  points can also be edited as text in the inspector.
- **Object properties:** ID, name, group, tags, a note for the AI.
- **Multi-selection:** Shift+drag draws a selection box, Shift/Ctrl+click adds or removes, Ctrl+A selects everything
  visible. The selection can be dragged, duplicated (Ctrl+D), copied and pasted under the cursor (Ctrl+C/X/V, also into another
  world), deleted, rotated (Q/E) and dropped to the ground (End) at once.
- **Groups:** named parts of the world (“Village”, “North forest”). A group can be hidden, locked (it can't be
  selected or moved in the viewport), renamed (double-click), copied next to itself with all its items, or ungrouped.
  Groups are saved in the project and in `world.json` (the `group` field), appear in `brief.md`, and become parent
  objects in Unity.
- **Unity prefabs in the palette:** in Unity run Tools → ProtoLevel → Export Prefab Catalog and load the file with the
  **Unity catalog…** button. The prefabs appear in the Objects section with previews and their real sizes. An object
  stores the prefab path (`prefab`), and the importer places it directly, no Prefab Map needed.
- **Ruler (M):** clicks add points. Each segment shows its length, bearing, height difference and grade; vertices show
  angles. The status bar shows the total length in a straight line and along the ground.
- **Playtest (▶ Playtest):** walk the level as a player capsule in first or third person (C); in 2D mode, from above.
  WASD to walk, Shift to run, Space to jump, mouse to look, R to restart, Esc to exit. Height, speeds, jump height,
  step height and maximum slope are adjustable. Start from the player spawn or the view centre. Walls, houses, crates,
  tree trunks and rocks block you the same way the Unity and Godot colliders do; bushes and gameplay markers don't.
  Ramps and stairs can be climbed, and water halves your speed. A hint at the bottom tells you whether you can jump onto
  the ledge ahead. Each player route shows its walking and running time, and during the walk a timer starts at the
  route's start and stops at its end.
- **Minimap:** in the bottom-right corner of the viewport; the frame shows what the camera sees; click or drag to move the camera.
- **Underlay:** a PNG/JPG (a plan, a sketch, a screenshot) draped over the terrain and the top view (World panel). Opacity and bounds
  are adjustable (by default it stretches over the whole map). Stored in the project, not exported.
- **2D mode without WebGL:** if the browser provides no WebGL (or the URL has `?2d`), the editor works in a top view on
  Canvas 2D. Selection, dragging, drawing walls, zones and paths, brushes, scatter, the ruler and export all work as usual.
- **Camera:** 3D view and top view (T), a 1 m and 10 m grid, a compass.
- **Labels:** by default (**Show → Labels → Auto**) only names that fit without overlapping; identical neighbours share one
  label with a count, and hovering or selecting an item shows its full `id · name`. Other modes: all, selected only, none.
- **Saving and history:** undo/redo, autosave in the browser. In Chrome and Edge, Ctrl+S saves the project to the file you
  opened (the browser asks for permission once), and **File → Save as…** picks another one; in Firefox and Safari the project
  is downloaded as a file.
- **Export → Archive .zip:** `brief.md` (the world in words), `world.json` (exact data), `topdown.png` (top-down map with
  coordinates and ids), `terrain_height.raw`. The heightmap is a uniform grid; its step (0.5–4 m) is chosen in the
  World panel, by default 1 m, or 0.5 m if the map has that much detail.
- **Export → Model .glb:** the blockout as one glTF 2.0 file; see [glTF / GLB](#gltf--glb-blender-godot-unreal) below.
- **Copy for AI:** brief.md + world.json to the clipboard, ready to paste into a chat.
- **2D map:** view topdown.png right in the editor.
- **Importing `world.json` back:** an AI can change the world, and you open the result in the editor.
- **AI agents live (MCP):** Claude and other agents read and edit the open world directly, and each edit is one Ctrl+Z
  step; see [AI agents](#ai-agents-claude-and-others-edit-the-world-mcp) below.
- **English and Russian interface:** a switcher in the top bar (by default it follows the browser language);
  brief.md, the export README and the explanations in world.json are written in the interface language (keys and ids
  in the data don't depend on it).

The format is described in [docs/WORLD_FORMAT.md](docs/WORLD_FORMAT.md); the machine-readable schema is
[schemas/world.schema.json](schemas/world.schema.json).

## Importing into Unity

Export the village from the first demo as a ZIP and open it via **Tools → ProtoLevel → Import World…**.

**Unity Importer 0.5.1** fixes black or missing HDRP roads on maps with many terrain layers.
For an existing scene, use **Update existing world** with **Terrain → Update changed areas** and the original
tile size. You can reuse the same world export.

The importer reads road point elevations on import and update. The terrain already includes ditch cuts.
Reimport matches entities by ID and preserves Unity edits in unchanged terrain areas.

The importer package is [unity/com.protolevel.importer](unity/com.protolevel.importer/README.md) (Unity 2021.3+,
Built-in/URP/HDRP). To add it: Window → Package Manager → “+” → **Add package from git URL…** →
`https://github.com/fionov-a-v/ProtoLevel.git?path=/unity/com.protolevel.importer#unity-v0.5.1`
(the tag pins a release). You can also install the `.tgz` from the [release](https://github.com/fionov-a-v/ProtoLevel/releases/tag/unity-v0.5.1), or use
Add package from disk → `unity/com.protolevel.importer/package.json` from a clone of the repository.
To import: Tools → ProtoLevel → Import World… → pick `<name>_export.zip` → **Import into the open scene**.

## Importing into Godot 4

The addon is [godot/addons/protolevel](godot/addons/protolevel/README.md) (Godot 4.3+). Download
`protolevel-godot-0.1.0.zip` from the [release](https://github.com/fionov-a-v/ProtoLevel/releases/tag/godot-v0.1.0) and unpack it into your project's root (or copy
the folder from a clone into your project's `addons/`), then turn on **ProtoLevel Importer** in Project Settings → Plugins. To import: Project → Tools →
**ProtoLevel: Import World…** → pick `<name>_export.zip`. The scene is saved to `res://protolevel/<world>/` and opened:
terrain with `HeightMapShape3D` collision, objects (placeholders or your scenes via a Scene Map), `MultiMesh` scatter,
walls with collision, `Area3D` zones, `Path3D` paths, road and river strips, and notes. ProtoLevel data is in each
node's `protolevel` metadata.

## glTF / GLB (Blender, Godot, Unreal)

**Export → Model .glb** in the top bar writes `<name>_blockout.glb`: one glTF 2.0 file that any engine or DCC tool opens
(Godot imports it as a scene, Blender via File → Import → glTF, Unreal via Import).

```
ProtoLevel · <world name>   extras: format, bounds, groups
├─ Terrain                  heightmap mesh, vertex colors from the surface layers
├─ Objects / Buildings, Vegetation, Rocks, Props, Blockout, Gameplay
│  └─ house_small_01 · Smithy   the placeholder shape, sized and rotated as in the sketch
├─ Scatter / tree, bush, …  one node per instance, one shared mesh per preset
├─ Walls                    wall meshes following the terrain
├─ Zones                    translucent polygons slightly above the terrain
├─ Paths                    road and river strips; routes and patrols as empty point nodes
└─ Notes                    empty nodes at the note position
```

- **Axes:** glTF is right-handed, +Y up: +X is east and −Z is north (the sketch's z is −z in glTF). Units are meters.
- **ProtoLevel data** is in each node's `extras`: `id`, `kind`/`type`, `preset`, `tags`, `refs`, `group`, `note`,
  the points of walls, zones and paths, the note text. Blender shows it as Custom Properties. Godot 4.3 does not import `extras` (checked in CI): to get the data in
  Godot, use the [Godot importer](godot/addons/protolevel/README.md), which puts it into node metadata.
- **Terrain:** up to 513 vertices per side; larger maps are thinned out (a 1024 m map exports with a 2 m step).
  For the exact heightmap use `terrain_height.raw` from the .zip export.

## AI agents: Claude and others edit the world (MCP)

ProtoLevel includes an [MCP](https://modelcontextprotocol.io) server **0.3.0**. Claude Desktop, Claude Code and other MCP clients
read and edit the open world directly: they place houses, draw roads, zones and walls, shape hills and pits, and plant
forests. Every edit appears in the editor right away and is one Ctrl+Z step. The server needs only Node.js 22+
(no `npm install`).

1. **Add the server to your AI app.** In **Claude Code**:

   ```bash
   claude mcp add protolevel -- node /path/to/ProtoLevel/mcp/server.mjs
   ```

   In **Claude Desktop**: Settings → Developer → Edit Config, then add to `claude_desktop_config.json`
   (on Windows, write the path as `C:\\path\\to\\ProtoLevel\\mcp\\server.mjs`):

   ```json
   { "mcpServers": { "protolevel": { "command": "node", "args": ["/path/to/ProtoLevel/mcp/server.mjs"] } } }
   ```

   Other clients: stdio transport, command `node`, argument: the path to `mcp/server.mjs`.
2. **Connect the editor:** in the top bar click **AI ▾ → Connect**. This works from the online demo, from `serve.py` and
   from any local address; tick “Connect on startup” to reconnect automatically. When the demo runs over https, the
   browser may ask for permission to access the local network: allow it. Another way is to open http://127.0.0.1:5183/,
   where the server serves the editor itself and the page connects on its own. Keep in mind that the browser keeps a
   separate autosave for every address: to continue an existing world there, move it with File → Save / Open.
3. **Ask**, for example: “Look at my world and add a small village by the road, with a watchtower on the hill”.

The AI gets these tools:

- reading: `get_status`, `get_brief`, `get_catalog`, `get_world_json`, `find_entities`, `get_entities`, `sample_terrain`
  (heights, slopes, surface), and with the editor only, `get_map_image` (topdown.png), `get_selection` (what you
  selected) and `show_entities` (select and frame for you);
- editing: `place_objects`, `draw_wall`, `draw_zone`, `draw_path` (carve roads and rivers or use
  `kind: "ditch"` with `width`, `bottomWidth`, `depth` and `edge` to dig a ditch),
  `add_note`, `create_group`, `update_entities`, `move_entities`, `delete_entities`, `carve_path`, `shape_terrain`
  (a contour: plateau, hill or pit that stays editable), `paint_terrain`, `scatter`, `clear_scatter`,
  `extend_map` (add land to any side of the map).

Every call is checked before it changes anything: an unknown preset or a point outside the map returns a clear error and
leaves the world as it was. Objects standing on the ground stay on it when a contour or a carved road changes the
terrain under them. The editor's **AI ▾** menu lists the recent AI edits; click one to select and show it.

**Without the editor:** `node mcp/server.mjs --project world.protolevel.json` edits a saved project file directly.
Each edit is written to the file at once (atomically); there is no undo and no map image. While an editor tab is
connected, calls go to the editor and the file is left alone.

Options: `--port N` (default 5183), `--no-static` (do not serve the editor), `--allow-origin URL` (accept editor
connections from one more site). The server listens on 127.0.0.1 only, accepts the editor only from local pages and
the official demo, and serves only the editor's files. With several editor tabs open, calls go to the most recently
connected one. If two AI apps start the server at the same time, the second one waits for the port and explains why in
its answers.

## Project layout

```
index.html        markup and importmap
css/app.css       styles
js/catalog.js     dictionaries: presets, layers, brushes, wall/zone/path types (the shared language with AI and Unity)
js/geom.js        2D geometry: lengths, polygons, sectors, directions
js/annotations.js 3D view of walls, zones, paths, notes; zone and road overlay on the terrain
js/filelink.js    writing the project to the opened file (linked to the world by js/editor/project-file.js)
js/labels.js      label layout: priority, free space, grouping (shown by js/editor/labels.js)
js/map2d.js       top-down map (topdown.png), Canvas 2D; shared drawing for the 2D mode
js/view2d.js      2D mode without WebGL: stub renderer, terrain cache, grid, minimap
js/ruler.js       ruler: distances, bearings, grades, angles
js/brief.js       brief.md generator
js/zip.js         minimal ZIP writer
js/gltf.js        glTF 2.0 / GLB writer and the blockout export
js/terrain.js     heightmap, brushes, raycast
js/contours.js    contours: terrain from nested outlines, intermediates, isolines
js/scatter.js     scatter: data, brush
js/scatter-view.js  scatter in 3D: instancing by map cell, simpler shapes at a distance
js/lod.js         level of detail by distance: coarser terrain grid without gaps
js/carve.js       carving roads and rivers into the terrain, grades
js/rivers.js      rivers: width at each point, tributaries, water strip
js/objects.js     blockout models of presets, transforms
js/object-view.js  objects in 3D: identical parts are drawn together
js/io.js          project, world.json, RAW
js/history.js     undo/redo
js/templates.js   world templates for the New world dialog
js/main.js        entry point: interface language, startup, window.ws for debugging
js/editor/        the app itself: state.js (shared state), scene.js (Three.js setup), world.js (history,
                  autosave, entities), selection.js, operations.js, tools.js, input.js, view.js,
                  view2d-mode.js (no-WebGL mode, minimap), files.js (save/export/new world), panels:
                  left-panel.js, groups.js, underlay.js, prefabs.js, scene-list.js, inspector.js,
                  playtest-mode.js (walk mode), contours-mode.js (contours), mcp-link.js (AI agent link)
js/ai/            world operations and tool descriptions for AI agents, shared by the editor and the MCP server
mcp/              MCP server (Node 22, no dependencies): stdio for the AI app, WebSocket to the editor tab
js/i18n.js        interface translation: t(), tn(), browser language, switcher
js/locales/en.js  English dictionary (the key is the Russian phrase from the code)
tests/unit/        unit tests (geom, terrain and carving, io, brief, zip, history, schema, translation, templates, glTF); tests/unit.html runs them in a browser
tests/run-node.mjs   runs the unit tests in Node (npm test)
tests/mcp-e2e.mjs    end-to-end test of the MCP server: project file, editor tab, security (npm test)
tests/check_*.py     schema, offline cache and translation completeness checks for CI
tests/ui-smoke.html  the same editor with a stub renderer, to exercise the 3D code path where there is no WebGL
tests/mk_smoke.sh    rebuilds ui-smoke.html from index.html (run after editing index.html)
unity/com.protolevel.importer/  Unity package: imports the .zip export into a scene
godot/addons/protolevel/  Godot 4 addon: imports the .zip export into a scene; godot/ is a test project for it
tests/godot/         exports for the Godot importer test (godot/tests/import_test.gd, runs in CI)
vendor/three/     three.js r170: only the files the editor needs (MIT license)
schemas/          JSON Schema for world.json and scatter.json
manifest.webmanifest, sw.js, icons/  install as an app and offline use (PWA)
.github/workflows/  CI (the GitHub Pages demo is published straight from the main branch)
```

The source code comments are in Russian.

## Changes

What changed and when: [CHANGELOG.md](CHANGELOG.md). Importer downloads are on
[Releases](https://github.com/fionov-a-v/ProtoLevel/releases).

## License

MIT, see [LICENSE](LICENSE). Three.js in `vendor/three` is distributed under its own MIT license.
