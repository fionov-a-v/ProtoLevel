// Описания инструментов MCP-сервера ProtoLevel: имя, описание для ИИ, JSON Schema аргументов, подсказки клиенту.
// Список значений (виды зон, путей, стен, покрытия) берётся из словарей каталога — не расходится с редактором.
// Описания — на английском: их читает модель.

import { DITCH_EDGES } from '../contours.js';
import { PATH_KINDS, ROAD_SURFACES, WALL_TYPES, ZONE_KINDS } from '../catalog.js';
import { MAX_EXTEND } from '../terrain.js';

const ids = (list) => list.map((x) => x.id);
const P2 = { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: '[x, z] in meters' };
const pts = (min, what) => ({ type: 'array', items: P2, minItems: min, description: what });
const common = {
  name: { type: 'string', description: 'Human-readable name (optional)' },
  tags: { type: 'array', items: { type: 'string' }, description: 'Free tags, e.g. ["enterable", "shop"]' },
  note: { type: 'string', description: 'Designer note for the engine team / AI' },
  group: { type: 'string', description: 'Existing group id or name (see create_group)' },
  id: { type: 'string', description: 'Optional explicit id ([a-z0-9_], unique). Omit to get one like house_small_03.' },
};
const refs = { type: 'array', items: { type: 'string' }, description: 'Ids of related entities (who patrols, who is inside)' };
const ro = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const add = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const edit = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
const side = (where) => ({ type: 'integer', minimum: 1, maximum: MAX_EXTEND, description: `Meters to add on the ${where}` });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

/** Общие правила — уходят клиенту в instructions при подключении. */
export const INSTRUCTIONS = `ProtoLevel is a level-sketch editor for game levels (blockout: terrain, objects, walls, zones, paths, notes).
These tools read and edit the world that is open in the ProtoLevel editor in the user's browser (or a project file).
Every editing call is applied live and is one undo step for the user (Ctrl+Z).

Coordinates: meters. +X is east, +Z is north, +Y is up. Points are [x, z]. rotY is degrees clockwise seen from above:
0 faces north (+Z), 90 faces east. Buildings have their entrance on their local +Z side.
Ids are unique across the whole world and stable; refer to entities by id.

Good workflow: get_status → get_brief (overview in words) → get_catalog (valid presets and kinds) → plan →
sample_terrain where heights matter → place/draw in batches → get_map_image to check the result visually (editor only).
Objects are placed on the ground unless y is given. Keep things inside the map bounds from get_status;
if the plan does not fit, add land with extend_map first (coordinates of existing things do not change).
Prefer a few calls with many items over many tiny calls. Do not delete or move things the user made unless asked.`;

/** Инструменты. editorOnly — работают только с открытым редактором (нужен экран или выделение). */
export const TOOLS = [
  {
    name: 'get_status',
    description: 'Connection status (editor connected or project file) and a short summary of the world: name, map bounds, size, height range, counts, groups. Call this first.',
    inputSchema: obj({}), annotations: { title: 'Status', ...ro },
  },
  {
    name: 'get_brief',
    description: 'The world described in words (brief.md): terrain, regions, every object, wall, zone, path and note with positions. The best first context.',
    inputSchema: obj({ lang: { type: 'string', enum: ['en', 'ru'], description: 'Language of the text (default: the editor language)' } }),
    annotations: { title: 'World brief', ...ro },
  },
  {
    name: 'get_catalog',
    description: 'Valid values: object presets (id, kind, default size [w, h, d], description; Unity prefabs as "prefab:<id>"), wall types, zone kinds, path kinds, road surfaces, terrain layers, terrain transitions, scatter presets, groups.',
    inputSchema: obj({ lang: { type: 'string', enum: ['en', 'ru'] } }), annotations: { title: 'Catalog', ...ro },
  },
  {
    name: 'get_world_json',
    description: 'The full world.json (exact data for everything). Can be large; prefer find_entities/get_entities for big worlds.',
    inputSchema: obj({ include_terrain_overview: { type: 'boolean', description: 'Add the coarse height/layer grid (large)' } }),
    annotations: { title: 'world.json', ...ro },
  },
  {
    name: 'find_entities',
    description: 'List entities with filters; returns compact items (id, type, preset/kind, name, x/z or bbox, group, tags). All filters are optional and combined with AND.',
    inputSchema: obj({
      types: { type: 'array', items: { type: 'string', enum: ['object', 'wall', 'zone', 'path', 'note', 'contour'] } },
      kind: { type: 'string', description: 'Object/zone/path kind or wall type' },
      preset: { type: 'string' }, group: { type: 'string', description: 'Group id or name' }, tag: { type: 'string' },
      text: { type: 'string', description: 'Substring of id, name, note or note text' },
      area: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4, description: '[minX, minZ, maxX, maxZ]' },
      near: obj({ x: { type: 'number' }, z: { type: 'number' }, radius: { type: 'number' } }, ['x', 'z', 'radius']),
      limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Default 100' }, offset: { type: 'integer', minimum: 0 },
    }),
    annotations: { title: 'Find entities', ...ro },
  },
  {
    name: 'get_entities',
    description: 'Full records of entities by id, plus computed length (walls, paths), area (zones), max road grade, ground height under objects.',
    inputSchema: obj({ ids: { type: 'array', items: { type: 'string' }, minItems: 1 } }, ['ids']),
    annotations: { title: 'Get entities', ...ro },
  },
  {
    name: 'sample_terrain',
    description: 'Terrain at points: ground height h (m), slope in degrees and surface layer. Use before placing things where height matters.',
    inputSchema: obj({ points: { type: 'array', items: P2, minItems: 1, maxItems: 4000 } }, ['points']),
    annotations: { title: 'Sample terrain', ...ro },
  },
  {
    name: 'get_map_image',
    description: 'Top-down PNG of the map (north up, grid with x/z labels in meters, entity ids, legend). Use it to check layouts visually. Editor only.',
    inputSchema: obj({ max_px: { type: 'integer', minimum: 256, maximum: 2048, description: 'Map size in pixels (default 1024)' } }),
    annotations: { title: 'Map image', ...ro }, editorOnly: true,
  },
  {
    name: 'get_selection',
    description: 'Ids and records of what the user has selected in the editor right now (so "this", "these houses" can be resolved). Editor only.',
    inputSchema: obj({}), annotations: { title: 'Selection', ...ro }, editorOnly: true,
  },
  {
    name: 'show_entities',
    description: 'Select entities in the editor and move the camera to them, to show the user what you mean. Editor only; does not change the world.',
    inputSchema: obj({ ids: { type: 'array', items: { type: 'string' }, minItems: 1 } }, ['ids']),
    annotations: { title: 'Show entities', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, editorOnly: true,
  },
  {
    name: 'place_objects',
    description: 'Place objects (buildings, props, trees, spawns, blockout pieces) from presets. All-or-nothing: if one item is invalid, nothing is placed. y defaults to the ground height.',
    inputSchema: obj({
      objects: {
        type: 'array', minItems: 1, maxItems: 500,
        items: obj({
          preset: { type: 'string', description: 'Preset id from get_catalog' },
          x: { type: 'number' }, z: { type: 'number' }, y: { type: 'number', description: 'Height of the base; default: ground' },
          rotY: { type: 'number', description: 'Degrees clockwise from north' },
          size: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, description: '[width X, height Y, depth Z]; default: preset size' },
          ...common,
        }, ['preset', 'x', 'z']),
      },
    }, ['objects']),
    annotations: { title: 'Place objects', ...add },
  },
  {
    name: 'draw_wall',
    description: 'Draw a wall, fence, low cover, cliff or invisible boundary along points on the ground. The top follows the terrain + height.',
    inputSchema: obj({
      points: pts(2, 'Polyline [[x, z], ...]'),
      type: { type: 'string', enum: ids(WALL_TYPES), description: 'Default "wall"' },
      closed: { type: 'boolean', description: 'Connect the last point to the first' },
      height: { type: 'number' }, thickness: { type: 'number' }, ...common,
    }, ['points']),
    annotations: { title: 'Draw wall', ...add },
  },
  {
    name: 'draw_zone',
    description: 'Draw a zone polygon on the ground: named area, combat, safe, trigger, spawn area, quest, restricted.',
    inputSchema: obj({
      polygon: pts(3, 'Polygon [[x, z], ...] (not closed explicitly)'),
      kind: { type: 'string', enum: ids(ZONE_KINDS), description: 'Default "area"' }, refs, ...common,
    }, ['polygon']),
    annotations: { title: 'Draw zone', ...add },
  },
  {
    name: 'draw_path',
    description: 'Draw a path: player route, patrol, designer arrow, road (with surface and width), ditch (automatically cuts the terrain) or river (flows in point order). A river can be wider or narrower at each point (widths) and can flow into another river (joins: its last point is moved onto that river). Roads and rivers can be carved into the terrain.',
    inputSchema: obj({
      points: pts(2, 'Polyline [[x, z], ...] in the direction of travel / flow'),
      kind: { type: 'string', enum: ids(PATH_KINDS), description: 'Default "route"' },
      surface: { type: 'string', enum: ids(ROAD_SURFACES), description: 'Roads only; default "dirt"' },
      width: { type: 'number', description: 'Strip width in meters (roads/rivers/ditches); default per kind/surface' },
      depth: { type: 'number', exclusiveMinimum: 0, description: 'Ditch depth in meters' },
      bottomWidth: { type: 'number', minimum: 0, description: 'Ditch floor width in meters' },
      edge: { type: 'string', enum: ids(DITCH_EDGES), description: 'Ditch edge profile' },
      widths: { type: 'array', items: { type: 'number', minimum: 0.5 }, description: 'Rivers: width in meters at each point (same count as points); it changes smoothly between points. Use it for a river that spreads out or narrows.' },
      joins: { type: 'string', description: 'Rivers: id of the river this one flows into (a tributary). Its last point is placed on that river.' },
      closed: { type: 'boolean', description: 'A loop (circular patrol)' },
      carve: { type: 'boolean', description: 'Roads/rivers: flatten the road bed / dig the riverbed into the terrain' },
      refs, ...common,
    }, ['points']),
    annotations: { title: 'Draw path', ...add },
  },
  {
    name: 'add_note',
    description: 'Add a sticky note for the team at a point, or attached to an entity (then it sits at that entity).',
    inputSchema: obj({
      text: { type: 'string' }, x: { type: 'number' }, z: { type: 'number' },
      attachedTo: { type: 'string', description: 'Entity id' }, group: common.group, id: common.id,
    }, ['text']),
    annotations: { title: 'Add note', ...add },
  },
  {
    name: 'create_group',
    description: 'Create a named group (e.g. "Village") and optionally put entities in it. Groups become parent objects in Unity/Godot.',
    inputSchema: obj({ name: { type: 'string' }, members: { type: 'array', items: { type: 'string' } } }, ['name']),
    annotations: { title: 'Create group', ...add },
  },
  {
    name: 'update_entities',
    description: 'Change fields of existing entities. Objects: name, preset, x, y, z, rotY, size, tags, note, group (moving without y keeps the height above ground). Walls: name, type, points, closed, height, thickness. Zones: name, kind, polygon, refs. Paths: name, kind, surface, points, closed, width, refs; ditches also depth, bottomWidth and edge; rivers also widths (a width per point, null = one width) and joins (river id it flows into, null = none); width on a river with widths scales the whole river; changing the points or width of a carved river re-digs its bed under the new line: the water keeps its level where the new bed follows the old one, and the old bed is filled in (result.recarvedRivers); changing the points or width of a carved road carves it again along the new line and smooths the old cut back into the ground (result.recarvedRoads). Notes: text, x, z, attachedTo. Contours: level, transition, width, side, points. Everything: tags, note, group (null removes from the group). Ids cannot be changed. All-or-nothing.',
    inputSchema: obj({
      updates: {
        type: 'array', minItems: 1, maxItems: 500,
        items: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: true },
      },
    }, ['updates']),
    annotations: { title: 'Update entities', ...edit },
  },
  {
    name: 'move_entities',
    description: 'Move entities by an offset (dx east, dz north) in meters. Objects keep their height above ground; carved roads are carved again in the new place and the old cut is smoothed back into the ground (result.recarvedRoads); carved rivers are re-dug in the new place and the old bed is filled in (result.recarvedRivers). Tributaries stay on their river: their last point follows it.',
    inputSchema: obj({ ids: { type: 'array', items: { type: 'string' }, minItems: 1 }, dx: { type: 'number' }, dz: { type: 'number' } }, ['ids']),
    annotations: { title: 'Move entities', ...edit },
  },
  {
    name: 'delete_entities',
    description: 'Delete entities by id (references to them in refs/attachedTo are cleared). All-or-nothing. Deleting a contour restores the terrain under it.',
    inputSchema: obj({ ids: { type: 'array', items: { type: 'string' }, minItems: 1 } }, ['ids']),
    annotations: { title: 'Delete entities', ...edit },
  },
  {
    name: 'carve_path',
    description: 'Carve an existing road (flat bed, grade limited by surface, smooth shoulders) or river (water level never rises downstream) into the terrain. A tributary meets the water level of the river it joins; carving a river again re-carves its carved tributaries.',
    inputSchema: obj({ id: { type: 'string' } }, ['id']),
    annotations: { title: 'Carve road/river', ...edit },
  },
  {
    name: 'extend_map',
    description: 'Add land to one or more sides of the map. Nothing that exists moves and coordinates stay the same: east/north raise the maximum x/z, west/south make the minimum x/z smaller (it can become negative). The new land continues the heights of the old edge, or is flat at "height" with a smooth slope from the edge. Its surface is grass. Returns the new bounds. The map cannot be made smaller.',
    inputSchema: obj({
      north: side('north (+Z)'), south: side('south (−Z)'), east: side('east (+X)'), west: side('west (−X)'),
      height: { type: 'number', minimum: 0, description: 'Flat height of the new land in meters. Omit to continue the heights of the edge.' },
    }),
    annotations: { title: 'Extend map', ...add },
  },
  {
    name: 'shape_terrain',
    description: 'Shape the terrain with a contour: the area inside the polygon becomes flat at a level (plateau, hill top, pit, lake bed), with a transition slope around it. Give level (absolute m) or raise_by (relative to the current mean height inside; negative digs). The contour stays editable (update_entities) and deleting it restores the terrain. Nest contours to build stepped hills.',
    inputSchema: obj({
      polygon: pts(3, 'Outline [[x, z], ...]'),
      level: { type: 'number', description: 'Absolute height in meters' },
      raise_by: { type: 'number', description: 'Meters relative to the current mean height inside' },
      transition: { type: 'string', enum: ['smooth', 'linear', 'convex', 'concave', 'cliff'], description: 'Slope profile; default smooth' },
      width: { type: 'number', description: 'Slope width in meters; default 6' },
      side: { type: 'string', enum: ['out', 'in'], description: 'out: the outline is the brow (slope outside); in: the outline is the foot' },
      name: common.name, id: common.id,
    }, ['polygon']),
    annotations: { title: 'Shape terrain', ...add },
  },
  {
    name: 'paint_terrain',
    description: 'Paint the terrain surface layer inside a polygon (grass, forest, dirt, sand, road, rock, water, snow or a custom layer).',
    inputSchema: obj({ polygon: pts(3, 'Area [[x, z], ...]'), layer: { type: ['string', 'integer'], description: 'Layer id or index from get_catalog' } }, ['polygon', 'layer']),
    annotations: { title: 'Paint terrain', ...edit },
  },
  {
    name: 'scatter',
    description: 'Fill a polygon with forest, bushes or rocks (thousands of instances without ids). Skips roads and water by default.',
    inputSchema: obj({
      polygon: pts(3, 'Area [[x, z], ...]'),
      presets: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Scatter presets from get_catalog, mixed randomly' },
      density: { type: 'number', description: 'Instances per 100 m² (default 4; dense forest ≈ 8)' },
      heights: { type: 'object', additionalProperties: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }, description: 'Per preset [min, max] height in meters, e.g. {"tree": [6, 12]}' },
      avoid_roads: { type: 'boolean', description: 'Default true' },
      max_slope: { type: 'number', description: 'Do not plant on slopes steeper than this (degrees); 0 = any' },
      seed: { type: 'integer', description: 'Random seed for a repeatable result' },
    }, ['polygon', 'presets']),
    annotations: { title: 'Scatter', ...add },
  },
  {
    name: 'clear_scatter',
    description: 'Remove scatter instances inside a polygon (optionally only some presets), or everywhere with everywhere: true.',
    inputSchema: obj({
      polygon: pts(3, 'Area [[x, z], ...]'),
      presets: { type: 'array', items: { type: 'string' } },
      everywhere: { type: 'boolean' },
    }),
    annotations: { title: 'Clear scatter', ...edit },
  },
];

export const TOOL_BY_NAME = Object.fromEntries(TOOLS.map((t) => [t.name, t]));
