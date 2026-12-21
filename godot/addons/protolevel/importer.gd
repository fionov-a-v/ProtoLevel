@tool
extends RefCounted
## Сборка сцены Godot из экспорта ProtoLevel.
##
## Координаты: эскиз (x — восток, y — вверх, z — север) → Godot (x, y, −z). Север — −Z Godot,
## как в glTF-экспорте редактора. Лицевая сторона объектов — −Z Godot (север при rotY = 0).

const Package := preload("package.gd")
const Shapes := preload("shapes.gd")
const EditorOnly := preload("editor_only.gd")
const WorldScript := preload("protolevel_world.gd")

## Слои поверхности редактора (TERRAIN_LAYERS): индекс → цвет.
const LAYER_COLORS := {
	"grass": "#6f9e4c", "forest": "#4b6e36", "dirt": "#8a6a45", "sand": "#d6c189",
	"road": "#66605a", "rock": "#8e8d89", "water": "#3f79b5", "snow": "#eef2f5",
}
const DEFAULT_LAYERS := ["grass", "forest", "dirt", "sand", "road", "rock", "water", "snow"]
const CATEGORY := {
	"structure": "Blockout", "building": "Buildings", "vegetation": "Vegetation",
	"rock": "Rocks", "prop": "Props", "gameplay": "Gameplay",
}
const WALL_COLORS := {
	"wall": "#b8b0a2", "half_wall": "#d2c7b2", "fence": "#9b7b52", "cliff": "#6f6a63", "boundary": "#ff4fd8",
}
const ZONE_COLORS := {
	"area": "#ffffff", "combat": "#e0483e", "safe": "#3ccf6a", "trigger": "#ffb020",
	"spawn_area": "#b04ae0", "quest": "#4da3ff", "restricted": "#40444c",
}
const SURFACE_COLORS := {"asphalt": "#4b4c52", "gravel": "#9d9282", "dirt": "#86653f", "trail": "#b0956a"}
## Наибольшая сторона сетки меша рельефа (вершин); коллизия — всегда в полном разрешении.
const TERRAIN_MESH_MAX_SIDE := 513

## Настройки импорта (см. plugin.gd: Project Settings → ProtoLevel → Import).
var opt := {
	"terrain": true, "terrain_collision": true, "objects": true, "snap_to_ground": false,
	"object_collision": true, "scatter": true, "walls": true, "zones": true, "paths": true,
	"road_strips": true, "notes": true, "scene_map": null,
}
var error := ""
var report := PackedStringArray()
## Ресурсы, которые стоит сохранить отдельными файлами (большие): имя файла → Resource.
var big_resources := {}

var pkg: Package
var hf: Package.HeightField
var root: Node3D
var _mats := {}
var _preset_meshes := {}
var _presets := {}
var _layer_colors: Array[Color] = []


## Прочитать экспорт и собрать сцену. Возвращает корень (не добавлен в дерево) или null (см. error).
func run(path: String, options: Dictionary = {}) -> Node3D:
	opt.merge(options, true)
	pkg = Package.new()
	error = pkg.load_from(path)
	if error != "":
		return null
	hf = pkg.height_field()
	_read_presets()
	_read_layers()

	var w: Dictionary = pkg.world
	root = WorldScript.new()
	root.name = ("ProtoLevel · " + pkg.world_name()).validate_node_name()
	root.set("world_name", pkg.world_name())
	root.set("source_file", path)
	var b: Dictionary = w.get("terrain", {}).get("bounds", {})
	root.set("bounds_min", Vector2(float(b.get("minX", hf.min_x)), float(b.get("minZ", hf.min_z))))
	root.set("bounds_max", Vector2(float(b.get("maxX", hf.min_x + hf.size_x())), float(b.get("maxZ", hf.min_z + hf.size_z()))))
	var groups := []
	for g in w.get("groups", []):
		groups.append({"id": str(g.get("id", "")), "name": str(g.get("name", ""))})
	root.set_meta("protolevel_groups", groups)

	if opt.terrain:
		_build_terrain()
	if opt.objects:
		_build_objects()
	if opt.scatter:
		_build_scatter()
	if opt.walls:
		_build_walls()
	if opt.zones:
		_build_zones()
	if opt.paths:
		_build_paths()
	if opt.notes:
		_build_notes()
	if not hf.exact:
		report.append("Terrain built from the coarse grid (no terrain_height.raw): low accuracy.")
	for wmsg in pkg.warnings:
		report.append(wmsg)
	return root


## Сохранить собранную сцену: <out_dir>/<slug>/<slug>.tscn, большие ресурсы (меш и коллизия рельефа) —
## рядом отдельными .res. Возвращает путь сцены или "" (см. error). Повторный импорт перезаписывает файлы.
func save_to(out_dir: String) -> String:
	if root == null:
		error = "Nothing to save: run() failed or was not called"
		return ""
	var dir := out_dir.path_join(slug())
	if DirAccess.make_dir_recursive_absolute(dir) != OK and not DirAccess.dir_exists_absolute(dir):
		error = "Cannot create folder %s" % dir
		return ""
	for file in big_resources:
		var res: Resource = big_resources[file]
		var path := dir.path_join(file)
		if ResourceSaver.save(res, path) != OK:
			error = "Cannot save %s" % path
			return ""
		res.take_over_path(path)
	_own(root, root)
	var scene := PackedScene.new()
	var err := scene.pack(root)
	if err != OK:
		error = "Cannot pack the scene (error %d)" % err
		return ""
	var scene_path := dir.path_join(slug() + ".tscn")
	err = ResourceSaver.save(scene, scene_path)
	if err != OK:
		error = "Cannot save %s (error %d)" % [scene_path, err]
		return ""
	return scene_path


## owner = корень для всех узлов; у вложенных сцен (из Scene Map) — только у их корня.
func _own(node: Node, owner: Node) -> void:
	for c in node.get_children():
		c.owner = owner
		if c.scene_file_path == "":
			_own(c, owner)


## Освободить собранное дерево (после сохранения).
func free_tree() -> void:
	if root:
		root.free()
		root = null


## Имя папки и сцены для мира.
func slug() -> String:
	var s := pkg.world_name().strip_edges().replace(" ", "_").validate_filename()
	return s if s != "" else "world"


# ======================================================================= общее

static func gv(x: float, y: float, z: float) -> Vector3:
	return Vector3(x, y, -z)


func _child(parent: Node, node: Node, name: String) -> Node:
	node.name = name.validate_node_name()
	parent.add_child(node, true)
	return node


func _folder(name: String, parent: Node = null) -> Node3D:
	var n := Node3D.new()
	_child(parent if parent else root, n, name)
	return n


func _mat(color: Color, alpha := 1.0, unshaded := false, two_sided := false) -> StandardMaterial3D:
	var key := "%s|%s|%s|%s" % [color.to_html(), alpha, unshaded, two_sided]
	if _mats.has(key):
		return _mats[key]
	var m := StandardMaterial3D.new()
	m.albedo_color = Color(color.r, color.g, color.b, alpha)
	m.roughness = 1.0
	if alpha < 1.0:
		m.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	if unshaded:
		m.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	if two_sided:
		m.cull_mode = BaseMaterial3D.CULL_DISABLED
	_mats[key] = m
	return m


func _hex(table: Dictionary, key: String, fallback: String) -> Color:
	return Color.html(str(table.get(key, fallback)))


## Метаданные сущности: всё, что ProtoLevel знает о ней. Плюс группы узлов для поиска из кода.
func _tag(node: Node, e: Dictionary, extra: Dictionary = {}) -> void:
	var m := {}
	for k in ["id", "name", "kind", "type", "preset", "group", "note", "tags", "refs", "prefab"]:
		var v = e.get(k)
		if v != null and str(v) != "" and not (v is Array and v.is_empty()):
			m[k] = v
	m.merge(extra, true)
	node.set_meta("protolevel", m)
	node.add_to_group("protolevel", true)
	var kind := str(m.get("kind", m.get("type", "")))
	if kind != "":
		node.add_to_group("protolevel_" + kind, true)
	if m.has("group"):
		node.add_to_group("protolevel_group_" + str(m.group), true)


func _entity_name(e: Dictionary) -> String:
	var id := str(e.get("id", "entity"))
	var nm := str(e.get("name", ""))
	return id + (" · " + nm if nm != "" else "")


func _pts(arr) -> Array:
	var out := []
	for p in arr:
		out.append(Vector2(float(p[0]), float(p[1])))
	return out


func _read_presets() -> void:
	for id in Shapes.PRESETS:
		var p: Array = Shapes.PRESETS[id]
		_presets[id] = {"kind": p[0], "shape": p[1], "color": p[2], "size": p[3]}
	var sources := [pkg.world.get("presets", {})]
	if pkg.scatter.has("presets"):
		sources.append(pkg.scatter.get("presets", {}))
	for src in sources:
		for id in src:
			var p: Dictionary = src[id]
			var ds: Array = p.get("defaultSize", [1, 1, 1])
			var prev: Dictionary = _presets.get(id, {"kind": "prop", "shape": "box", "color": "#ff00ff", "size": Vector3.ONE})
			_presets[id] = {
				"kind": str(p.get("kind", prev.kind)), "shape": str(p.get("shape", prev.shape)),
				"color": str(p.get("color", prev.color)),
				"size": Vector3(float(ds[0]), float(ds[1]), float(ds[2])) if ds.size() == 3 else prev.size,
			}


func _read_layers() -> void:
	var layers: Array = pkg.world.get("terrain", {}).get("layers", [])
	if layers.is_empty():
		for id in DEFAULT_LAYERS:
			layers.append({"id": id})
	for l in layers:
		var c := str(l.get("color", LAYER_COLORS.get(str(l.get("id", "")), "#ff00ff")))
		_layer_colors.append(Color.html(c) if Color.html_is_valid(c) else Color.MAGENTA)


func _preset_mesh(id: String) -> ArrayMesh:
	if _preset_meshes.has(id):
		return _preset_meshes[id]
	var p: Dictionary = _presets.get(id, {"shape": "box", "color": "#ff00ff"})
	var mesh := Shapes.bake(str(p.shape), Color.html(str(p.color)), func(c: Color) -> Material: return _mat(c))
	mesh.resource_name = "preset_" + id
	_preset_meshes[id] = mesh
	return mesh


# ======================================================================= рельеф

func _build_terrain() -> void:
	var node := _folder("Terrain")
	var step := maxi(1, ceili(float(maxi(hf.res_x, hf.res_z) - 1) / float(TERRAIN_MESH_MAX_SIDE - 1)))
	var xs := _axis(hf.res_x, step)
	var zs := _axis(hf.res_z, step)
	var H := hf.h
	var st := SurfaceTool.new()
	st.begin(Mesh.PRIMITIVE_TRIANGLES)
	for iz in zs:
		for ix in xs:
			var li: int = hf.layer(ix, iz)
			st.set_color(_layer_colors[li] if li < _layer_colors.size() else _layer_colors[0])
			st.add_vertex(gv(hf.min_x + ix * hf.cell, H[iz * hf.res_x + ix], hf.min_z + iz * hf.cell))
	var nx := xs.size()
	for j in zs.size() - 1:
		for i in nx - 1:
			# a — юго-запад клетки, b — восток, c — север. Godot: лицевые грани — по часовой, если смотреть сверху
			var a := j * nx + i
			var b := a + 1
			var c := a + nx
			var d := c + 1
			st.add_index(a); st.add_index(d); st.add_index(b)
			st.add_index(a); st.add_index(c); st.add_index(d)
	st.generate_normals()
	var mesh := st.commit()
	mesh.resource_name = "terrain"
	var mat := StandardMaterial3D.new()
	mat.vertex_color_use_as_albedo = true
	mat.vertex_color_is_srgb = true
	mat.roughness = 1.0
	mesh.surface_set_material(0, mat)
	var mi := MeshInstance3D.new()
	mi.mesh = mesh
	_child(node, mi, "TerrainMesh")
	big_resources["terrain_mesh.res"] = mesh
	report.append("Terrain %d×%d m, mesh step %s m, heightmap %d×%d." % [roundi(hf.size_x()), roundi(hf.size_z()), hf.cell * step, hf.res_x, hf.res_z])

	if opt.terrain_collision:
		# HeightMapShape3D: шаг 1, центр в начале координат, строки — вдоль +Z Godot (с севера на юг эскиза).
		# Шаг сетки cell ≠ 1 — равномерным масштабом узла, высоты делятся на cell.
		var shape := HeightMapShape3D.new()
		shape.map_width = hf.res_x
		shape.map_depth = hf.res_z
		var data := PackedFloat32Array()
		data.resize(hf.res_x * hf.res_z)
		for r in hf.res_z:
			var iz := hf.res_z - 1 - r
			for ix in hf.res_x:
				data[r * hf.res_x + ix] = H[iz * hf.res_x + ix] / hf.cell
		shape.map_data = data
		var body := StaticBody3D.new()
		_child(node, body, "TerrainCollision")
		var cs := CollisionShape3D.new()
		cs.shape = shape
		cs.position = gv(hf.min_x + hf.size_x() / 2, 0, hf.min_z + hf.size_z() / 2)
		cs.scale = Vector3.ONE * hf.cell
		_child(body, cs, "HeightMap")
		big_resources["terrain_collision.res"] = shape


func _axis(res: int, step: int) -> Array:
	var a := []
	var i := 0
	while i < res - 1:
		a.append(i)
		i += step
	a.append(res - 1)
	return a


# ======================================================================= объекты

func _build_objects() -> void:
	var objs: Array = pkg.world.get("objects", [])
	if objs.is_empty():
		return
	var parent := _folder("Objects")
	var cats := {}
	var scene_map = opt.scene_map
	var placed := 0
	var from_scenes := 0
	for e in objs:
		var preset_id := str(e.get("preset", "block"))
		var p: Dictionary = _presets.get(preset_id, {"kind": "prop", "shape": "box", "color": "#ff00ff", "size": Vector3.ONE})
		var kind := str(e.get("kind", p.kind))
		var cat: String = CATEGORY.get(kind, "Props")
		if not cats.has(cat):
			cats[cat] = _folder(cat, parent)
		var pos: Array = e.get("pos", [0, 0, 0])
		var sz: Array = e.get("size", [p.size.x, p.size.y, p.size.z])
		var size := Vector3(float(sz[0]), float(sz[1]), float(sz[2]))
		var node := Node3D.new()
		_child(cats[cat], node, _entity_name(e))
		var y := float(pos[1])
		if opt.snap_to_ground:
			y = hf.height_at(float(pos[0]), float(pos[2]))
		node.position = gv(float(pos[0]), y, float(pos[2]))
		node.rotation.y = deg_to_rad(-float(e.get("rotY", 0)))
		_tag(node, e, {"kind": kind, "size": [size.x, size.y, size.z]})

		var scene: PackedScene = null
		if scene_map != null and scene_map.scenes.has(preset_id):
			scene = scene_map.scenes[preset_id]
		if scene:
			var inst := scene.instantiate()
			_child(node, inst, "Scene")
			if inst is Node3D:
				_fit(inst, size, scene_map.fit)
			from_scenes += 1
		else:
			var mi := MeshInstance3D.new()
			mi.mesh = _preset_mesh(preset_id)
			mi.scale = size
			_child(node, mi, "Blockout")
			if kind == "gameplay":
				mi.set_script(EditorOnly)  # маркер остаётся узлом с metadata, а его вид в игре не нужен
		if opt.object_collision and (scene == null or scene_map.keep_blockout_collider):
			_object_collider(node, kind, str(p.shape), size)
		if str(p.shape) == "lamp":
			var light := OmniLight3D.new()
			light.position = Vector3(0, size.y * 0.92, 0)
			light.omni_range = 12.0
			light.light_color = Color.html(str(p.color))
			_child(node, light, "Light")
		placed += 1
	report.append("Objects: %d%s." % [placed, " (scenes: %d)" % from_scenes if from_scenes else ""])


## Простой коллайдер по габариту: здания, блоки, пропсы, камни — бокс; деревья — ствол; кусты и маркеры — без.
func _object_collider(node: Node3D, kind: String, shape: String, size: Vector3) -> void:
	if kind == "gameplay" or shape == "bush" or shape == "spawn" or shape == "flag":
		return
	var body := StaticBody3D.new()
	_child(node, body, "Collision")
	var cs := CollisionShape3D.new()
	if shape == "tree" or shape == "pine" or shape == "lamp":
		var cyl := CylinderShape3D.new()
		cyl.radius = maxf(0.05, minf(size.x, size.z) * (0.12 if shape == "lamp" else 0.08))
		cyl.height = size.y
		cs.shape = cyl
	elif shape == "cylinder" or shape == "tower":
		var cyl := CylinderShape3D.new()
		cyl.radius = minf(size.x, size.z) / 2
		cyl.height = size.y
		cs.shape = cyl
	else:
		var box := BoxShape3D.new()
		box.size = size
		cs.shape = box
	cs.position = Vector3(0, size.y / 2, 0)
	_child(body, cs, "Shape")


## Подогнать сцену из Scene Map под габарит объекта эскиза (низ габарита — на точку объекта).
func _fit(inst: Node3D, size: Vector3, mode: int) -> void:
	if mode == 0:
		return
	var aabb := _aabb(inst, Transform3D.IDENTITY)
	if aabb.size.y < 1e-4:
		return
	var s := Vector3.ONE
	if mode == 1:
		s = Vector3.ONE * (size.y / aabb.size.y)
	else:
		s = Vector3(size.x / maxf(aabb.size.x, 1e-4), size.y / aabb.size.y, size.z / maxf(aabb.size.z, 1e-4))
	for k in 3:
		if absf(s[k] - 1.0) < 0.02:
			s[k] = 1.0
	inst.scale = s
	var bottom := Vector3(aabb.position.x + aabb.size.x / 2, aabb.position.y, aabb.position.z + aabb.size.z / 2)
	inst.position = -bottom * s


func _aabb(node: Node, xf: Transform3D) -> AABB:
	var out := AABB()
	var has := false
	var here := xf * (node as Node3D).transform if node is Node3D else xf
	if node is VisualInstance3D:
		out = here * (node as VisualInstance3D).get_aabb()
		has = true
	for c in node.get_children():
		var a := _aabb(c, here)
		if a.size != Vector3.ZERO:
			out = a if not has else out.merge(a)
			has = true
	return out


# ======================================================================= разброс

func _build_scatter() -> void:
	var items: Dictionary = pkg.scatter.get("items", {})
	if items.is_empty():
		return
	var parent := _folder("Scatter")
	var total := 0
	for id in items:
		var list: Array = items[id]
		if list.is_empty():
			continue
		var p: Dictionary = _presets.get(id, {"size": Vector3.ONE})
		var mm := MultiMesh.new()
		mm.transform_format = MultiMesh.TRANSFORM_3D
		mm.mesh = _preset_mesh(id)
		mm.instance_count = list.size()
		for i in list.size():
			var it: Array = list[i]
			var x := float(it[0])
			var z := float(it[1])
			var r := float(it[2]) if it.size() > 2 else 0.0
			var s := float(it[3]) if it.size() > 3 else 1.0
			var basis := Basis(Vector3.UP, deg_to_rad(-r)) * Basis.from_scale(p.size * s)
			mm.set_instance_transform(i, Transform3D(basis, gv(x, hf.height_at(x, z), z)))
		var mmi := MultiMeshInstance3D.new()
		mmi.multimesh = mm
		_child(parent, mmi, str(id))
		mmi.set_meta("protolevel", {"preset": id, "count": list.size()})
		total += list.size()
	report.append("Scatter: %d instances (MultiMesh, no collision)." % total)


# ======================================================================= стены

func _build_walls() -> void:
	var walls: Array = pkg.world.get("walls", [])
	if walls.is_empty():
		return
	var parent := _folder("Walls")
	var n := 0
	for e in walls:
		var pts := _pts(e.get("points", []))
		if pts.size() < 2:
			continue
		var type := str(e.get("type", "wall"))
		var mesh := _wall_mesh(pts, bool(e.get("closed", false)), float(e.get("height", 3)), float(e.get("thickness", 0.5)))
		var node := StaticBody3D.new()
		_child(parent, node, _entity_name(e))
		_tag(node, e, {"points": e.get("points", [])})
		if type != "boundary":  # граница мира — только коллайдер, как в импортёре Unity
			mesh.surface_set_material(0, _mat(_hex(WALL_COLORS, type, "#b8b0a2"), 1.0, false, true))
			var mi := MeshInstance3D.new()
			mi.mesh = mesh
			_child(node, mi, "Mesh")
		var shape := mesh.create_trimesh_shape()
		shape.backface_collision = true
		var cs := CollisionShape3D.new()
		cs.shape = shape
		_child(node, cs, "Shape")
		n += 1
	report.append("Walls: %d." % n)


## Стена — лента толщиной thickness по ломаной; низ и верх повторяют рельеф (как js/annotations.js wallGeometry).
func _wall_mesh(pts: Array, closed: bool, height: float, thickness: float) -> ArrayMesh:
	var st := SurfaceTool.new()
	st.begin(Mesh.PRIMITIVE_TRIANGLES)
	st.set_smooth_group(-1)
	var ext := thickness / 2
	var segs := pts.size() if closed and pts.size() > 2 else pts.size() - 1
	for s in segs:
		var a: Vector2 = pts[s]
		var b: Vector2 = pts[(s + 1) % pts.size()]
		var seg_len := a.distance_to(b)
		if seg_len < 1e-3:
			continue
		var dir := (b - a) / seg_len
		var nrm := Vector2(-dir.y, dir.x)
		var start := a - dir * ext
		var L := seg_len + ext * 2
		var k := maxi(1, ceili(L / 1.5))
		var rows := []
		for i in k + 1:
			var p := start + dir * (L * i / k)
			var h := hf.height_at(p.x, p.y)
			var l := p + nrm * ext
			var r := p - nrm * ext
			rows.append({
				"lb": gv(l.x, h - 0.5, l.y), "lt": gv(l.x, h + height, l.y),
				"rb": gv(r.x, h - 0.5, r.y), "rt": gv(r.x, h + height, r.y),
			})
		for i in k:
			var p: Dictionary = rows[i]
			var q: Dictionary = rows[i + 1]
			_quad(st, p.lb, q.lb, q.lt, p.lt)
			_quad(st, p.rb, p.rt, q.rt, q.rb)
			_quad(st, p.lt, q.lt, q.rt, p.rt)
		var s0: Dictionary = rows[0]
		var e0: Dictionary = rows[k]
		_quad(st, s0.lb, s0.lt, s0.rt, s0.rb)
		_quad(st, e0.lb, e0.rb, e0.rt, e0.lt)
	st.generate_normals()
	return st.commit()


## Четырёхугольник a-b-c-d в порядке из js/annotations.js: снаружи стены он обходится по часовой —
## это лицевая сторона в Godot (верх стены, например, смотрит вверх).
func _quad(st: SurfaceTool, a: Vector3, b: Vector3, c: Vector3, d: Vector3) -> void:
	for v in [a, b, c, a, c, d]:
		st.add_vertex(v)


# ======================================================================= зоны

func _build_zones() -> void:
	var zones: Array = pkg.world.get("zones", [])
	if zones.is_empty():
		return
	var parent := _folder("Zones")
	var n := 0
	var triggers := 0
	for e in zones:
		var pts := _pts(e.get("polygon", []))
		if pts.size() < 3:
			continue
		var kind := str(e.get("kind", "area"))
		var node: Node3D
		if kind != "area":
			# триггер: многоугольник, вытянутый по высоте от рельефа −2 м до рельефа +30 м
			var area := Area3D.new()
			var lo := INF
			var hi := -INF
			for p in pts:
				var h := hf.height_at(p.x, p.y)
				lo = minf(lo, h)
				hi = maxf(hi, h)
			var cp := CollisionPolygon3D.new()
			cp.polygon = PackedVector2Array(pts)
			cp.depth = (hi + 30.0) - (lo - 2.0)
			cp.rotation_degrees = Vector3(-90, 0, 0)  # плоскость XY узла → земля; (x, y) полигона = (x, z) эскиза
			cp.position = Vector3(0, ((hi + 30.0) + (lo - 2.0)) / 2, 0)
			_child(area, cp, "Trigger")
			node = area
			triggers += 1
		else:
			node = Node3D.new()
		_child(parent, node, _entity_name(e))
		_tag(node, e, {"polygon": e.get("polygon", [])})
		var vis := _zone_mesh(pts, _hex(ZONE_COLORS, kind, "#ffffff"))
		if vis:
			vis.set_script(EditorOnly)
			_child(node, vis, "Shape")
		n += 1
	report.append("Zones: %d (Area3D triggers: %d; the colored shapes are editor-only)." % [n, triggers])


func _zone_mesh(pts: Array, color: Color) -> MeshInstance3D:
	var poly := PackedVector2Array(pts)
	var idx := Geometry2D.triangulate_polygon(poly)
	if idx.is_empty():
		return null
	var st := SurfaceTool.new()
	st.begin(Mesh.PRIMITIVE_TRIANGLES)
	st.set_normal(Vector3.UP)
	for p in pts:
		st.add_vertex(gv(p.x, hf.height_at(p.x, p.y) + 0.3, p.y))
	for i in idx:
		st.add_index(i)
	var mesh := st.commit()
	mesh.surface_set_material(0, _mat(color, 0.35, true, true))
	var mi := MeshInstance3D.new()
	mi.mesh = mesh
	mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	return mi


# ======================================================================= пути

func _build_paths() -> void:
	var paths: Array = pkg.world.get("paths", [])
	if paths.is_empty():
		return
	var parent := _folder("Paths")
	var n := 0
	# оси и ширины рек — чтобы обрезать полосу притока у берега главной реки
	var rivers := {}
	for e in paths:
		if str(e.get("kind", "")) == "river":
			var rp := _pts(e.get("points", []))
			if rp.size() >= 2:
				rivers[str(e.get("id", ""))] = {"pts": rp, "ws": _widths(e, rp.size()), "width": float(e.get("width", 6)), "closed": bool(e.get("closed", false))}
	for e in paths:
		var pts := _pts(e.get("points", []))
		if pts.size() < 2:
			continue
		var kind := str(e.get("kind", "route"))
		var closed := bool(e.get("closed", false))
		var ws: Array = _widths(e, pts.size()) if kind == "river" else []
		var joins := str(e.get("joins", "")) if kind == "river" else ""
		var node := Path3D.new()
		var curve := Curve3D.new()
		for p in pts:
			curve.add_point(gv(p.x, hf.height_at(p.x, p.y) + 0.3, p.y))
		if closed:
			curve.add_point(curve.get_point_position(0))
		node.curve = curve
		_child(parent, node, _entity_name(e))
		var meta := {"points": e.get("points", []), "closed": closed}
		if not ws.is_empty():
			meta["widths"] = ws
		if joins != "":
			meta["joins"] = joins
		_tag(node, e, meta)
		var width := float(e.get("width", 0))
		if opt.road_strips and width > 0 and (kind == "road" or kind == "river"):
			var river := kind == "river"
			var carved := bool(e.get("carved", false))
			var mouth: Dictionary = rivers.get(joins, {}) if joins != "" and joins != str(e.get("id", "")) else {}
			var mesh := _ribbon(pts, ws, width, closed, 0.15 if river else 0.05, river and carved, mouth)
			var mat: StandardMaterial3D
			if river:
				mat = _mat(Color.html("#3f79b5"), 0.8, false, true)
				mat.roughness = 0.1
			else:
				mat = _mat(_hex(SURFACE_COLORS, str(e.get("surface", "dirt")), "#86653f"), 1.0, false, true)
			mesh.surface_set_material(0, mat)
			var mi := MeshInstance3D.new()
			mi.mesh = mesh
			_child(node, mi, "Strip")
		n += 1
	report.append("Paths: %d (Path3D; roads and rivers with strips)." % n)


## Полоса по ломаной с шагом 1 м (как RibbonMesh в импортёре Unity). ws — ширина в каждой точке (пусто — width везде),
## между точками плавный переход. level_across — врезанная река: ровная гладь в русле на 0,2 м ниже бровки при любой
## ширине; иначе полоса на flat_lift над землёй. mouth — река, в которую впадает эта: полоса обрезается у её берега.
func _ribbon(pts: Array, ws: Array, width: float, closed: bool, flat_lift: float, level_across: bool, mouth: Dictionary) -> ArrayMesh:
	var line := []
	var lw := []
	var np := pts.size()
	var segs := np if closed and np > 2 else np - 1
	for s in segs:
		var a: Vector2 = pts[s]
		var c: Vector2 = pts[(s + 1) % np]
		var k := maxi(1, ceili(a.distance_to(c)))
		for i in k:
			line.append(a.lerp(c, float(i) / k))
			lw.append(_width_on(ws, width, s, float(i) / k))
	var last := 0 if closed and np > 2 else np - 1
	line.append(pts[last])
	lw.append(float(ws[last]) if not ws.is_empty() else width)
	if not mouth.is_empty():
		_clip_at_mouth(line, lw, mouth)
	var st := SurfaceTool.new()
	st.begin(Mesh.PRIMITIVE_TRIANGLES)
	var prev_l := Vector3.ZERO
	var prev_r := Vector3.ZERO
	for i in line.size():
		var pv: Vector2 = line[maxi(0, i - 1)]
		var nv: Vector2 = line[mini(line.size() - 1, i + 1)]
		if closed and i == 0:
			pv = line[line.size() - 2]
		if closed and i == line.size() - 1:
			nv = line[1]
		var dir := (nv - pv).normalized() if (nv - pv).length_squared() > 1e-8 else Vector2(0, 1)
		var nrm := Vector2(-dir.y, dir.x)
		var c: Vector2 = line[i]
		var half: float = float(lw[i]) / 2.0
		# глубина русла — четверть ширины, от 1 до 3 м; гладь на 0,2 м ниже бровки
		var lift: float = (minf(3.0, maxf(1.0, float(lw[i]) * 0.25)) - 0.2) if level_across else flat_lift
		var lp := c + nrm * half
		var rp := c - nrm * half
		var yc := hf.height_at(c.x, c.y) + lift
		var L := gv(lp.x, yc if level_across else hf.height_at(lp.x, lp.y) + lift, lp.y)
		var R := gv(rp.x, yc if level_across else hf.height_at(rp.x, rp.y) + lift, rp.y)
		if i > 0:
			_up_tri(st, prev_l, L, R)
			_up_tri(st, prev_l, R, prev_r)
		prev_l = L
		prev_r = R
	st.generate_normals()
	return st.commit()


## Ширина реки в каждой точке (widths) или пустой массив — одна ширина на всю реку.
func _widths(e: Dictionary, count: int) -> Array:
	var l = e.get("widths", [])
	if not (l is Array) or count == 0 or l.size() != count:
		return []
	var r := []
	for v in l:
		r.append(maxf(0.5, float(v)))
	return r


## Ширина на отрезке seg в доле t: от точки к точке плавно (smoothstep), как в редакторе.
static func _width_on(ws: Array, width: float, seg: int, t: float) -> float:
	if ws.is_empty():
		return width
	var a: float = ws[seg]
	var b: float = ws[(seg + 1) % ws.size()]
	return a + (b - a) * smoothstep(0.0, 1.0, t)


## Расстояние от p до края полосы реки m (внутри полосы — отрицательное).
static func _band_dist(p: Vector2, m: Dictionary) -> float:
	var pts: Array = m["pts"]
	var n := pts.size()
	var segs := n if bool(m["closed"]) and n > 2 else n - 1
	var best := INF
	var bw: float = m["width"]
	for i in segs:
		var a: Vector2 = pts[i]
		var ab: Vector2 = pts[(i + 1) % n] - a
		var l2 := ab.length_squared()
		var t := clampf((p - a).dot(ab) / l2, 0.0, 1.0) if l2 > 1e-8 else 0.0
		var d := p.distance_to(a + ab * t)
		if d < best:
			best = d
			bw = _width_on(m["ws"], m["width"], i, t)
	return best - bw / 2.0


## Конец притока внутри полосы главной реки убирается: последней становится точка на её берегу
## (с заходом overlap внутрь), как clipAtMouth в редакторе.
static func _clip_at_mouth(line: Array, lw: Array, m: Dictionary, overlap := 0.3) -> void:
	var n := line.size()
	var k := n - 1
	while k > 0 and _band_dist(line[k], m) < -overlap:
		k -= 1
	if k == n - 1 or (k == 0 and _band_dist(line[0], m) < -overlap):
		return
	var a: Vector2 = line[k]
	var c: Vector2 = line[k + 1]
	var wa: float = lw[k]
	var wc: float = lw[k + 1]
	var lo := 0.0
	var hi := 1.0
	for i in 20:
		var mid := (lo + hi) / 2.0
		if _band_dist(a.lerp(c, mid), m) < -overlap:
			hi = mid
		else:
			lo = mid
	line.resize(k + 1)
	lw.resize(k + 1)
	if lo > 1e-3:
		line.append(a.lerp(c, lo))
		lw.append(wa + (wc - wa) * lo)


## Треугольник лицом вверх: в Godot лицевые грани — по часовой, если смотреть со стороны нормали.
func _up_tri(st: SurfaceTool, a: Vector3, b: Vector3, c: Vector3) -> void:
	if (b - a).cross(c - a).y > 0.0:
		var t := b
		b = c
		c = t
	st.add_vertex(a)
	st.add_vertex(b)
	st.add_vertex(c)


# ======================================================================= заметки

func _build_notes() -> void:
	var notes: Array = pkg.world.get("notes", [])
	if notes.is_empty():
		return
	var parent := _folder("Notes")
	parent.set_script(EditorOnly)  # заметки — для команды, в игре их нет
	for e in notes:
		var pos: Array = e.get("pos", [0, 0, 0])
		var m := Marker3D.new()
		_child(parent, m, str(e.get("id", "note")))
		m.position = gv(float(pos[0]), float(pos[1]), float(pos[2]))
		var extra := {"text": str(e.get("text", ""))}
		if e.get("attachedTo") != null:
			extra["attachedTo"] = e.get("attachedTo")
		_tag(m, e, extra)
		var label := Label3D.new()
		label.text = str(e.get("text", ""))
		label.billboard = BaseMaterial3D.BILLBOARD_ENABLED
		label.no_depth_test = true
		label.pixel_size = 0.01
		label.font_size = 48
		label.outline_size = 12
		label.width = 600.0
		label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
		label.position = Vector3(0, 1.5, 0)
		_child(m, label, "Text")
	report.append("Notes: %d (editor-only)." % notes.size())
