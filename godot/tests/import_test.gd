extends SceneTree
## Проверка импортёра ProtoLevel без редактора (CI).
## node --import ./tests/node-setup.mjs tests/godot/make_exports.mjs /tmp/exports
## godot --headless --path godot --import
## godot --headless --path godot --script res://tests/import_test.gd -- /tmp/exports
## Последняя строка при успехе — "ALL OK".

const Importer := preload("res://addons/protolevel/importer.gd")

var dir := ""
var expected := {}
var fails := 0
var sample: Node3D
var sample_imp
var frames := 0


func _initialize() -> void:
	var args := OS.get_cmdline_user_args()
	if args.is_empty():
		_fail("usage: -- <exports folder>")
		quit(2)
		return
	dir = args[0]
	expected = JSON.parse_string(FileAccess.get_file_as_string(dir.path_join("expected.json")))
	for name in expected:
		_check_world(name)
	_check_sources()
	_check_save()
	_check_glb()
	if sample:
		get_root().add_child(sample)  # физика — через пару кадров, в _physics_process


func _physics_process(_delta: float) -> bool:
	frames += 1
	if frames < 3:
		return false
	if sample:
		_check_physics()
	print("\n%s" % ("ALL OK" if fails == 0 else "FAILED: %d check(s)" % fails))
	quit(1 if fails else 0)
	return true


# ----------------------------------------------------------------------------

func _check_world(name: String) -> void:
	var e: Dictionary = expected[name]
	var imp := Importer.new()
	var root := imp.run(dir.path_join(name + "_export.zip"))
	print("\n== %s" % name)
	if root == null:
		_fail("%s: import failed: %s" % [name, imp.error])
		return
	for line in imp.report:
		print("  " + line)
	_eq(name + " exact heightmap", imp.hf.exact, true)
	_eq(name + " resolution", [imp.hf.res_x, imp.hf.res_z], [int(e.resolution[0]), int(e.resolution[1])])

	_eq(name + " objects", _count(root.get_node_or_null("Objects"), func(n: Node) -> bool: return n.has_meta("protolevel")), int(e.objects))
	_eq(name + " walls", _kids(root, "Walls"), int(e.walls))
	_eq(name + " zones", _kids(root, "Zones"), int(e.zones))
	_eq(name + " Area3D triggers", _count(root.get_node_or_null("Zones"), func(n: Node) -> bool: return n is Area3D), int(e.triggers))
	_eq(name + " paths", _count(root.get_node_or_null("Paths"), func(n: Node) -> bool: return n is Path3D), int(e.paths))
	_eq(name + " strips", _count(root.get_node_or_null("Paths"), func(n: Node) -> bool: return n.name == "Strip"), int(e.strips))
	_eq(name + " notes", _kids(root, "Notes"), int(e.notes))
	var inst := 0
	var sc := root.get_node_or_null("Scatter")
	if sc:
		for mmi in sc.get_children():
			inst += (mmi as MultiMeshInstance3D).multimesh.instance_count
	_eq(name + " scatter instances", inst, int(e.scatter))

	# высоты: та же билинейная интерполяция, что в редакторе, с точностью квантования 16 бит
	var tol := float(e.heightStep) + 1e-4
	for p in e.probes:
		_near("%s height at (%s, %s)" % [name, p[0], p[1]], imp.hf.height_at(p[0], p[1]), float(p[2]), tol)

	# объекты: Godot = (x, y, −z), rotation.y = −rotY
	for o in e.sampleObjects:
		var n: Node3D = root.call("find_entity", o.id)
		if n == null:
			_fail("%s: object %s not found" % [name, o.id])
			continue
		var want := Vector3(float(o.pos[0]), float(o.pos[1]), -float(o.pos[2]))
		_near(name + " pos " + o.id, n.position.distance_to(want), 0.0, 1e-3)
		var dr := wrapf(n.rotation.y + deg_to_rad(float(o.rotY)), -PI, PI)
		_near(name + " rotY " + o.id, dr, 0.0, 1e-4)
		var meta: Dictionary = n.get_meta("protolevel", {})
		_eq(name + " meta id " + o.id, meta.get("id"), o.id)

	_check_terrain(name, root, imp)
	_check_meshes(name, root)
	_check_river_strips(name, root, e.get("riverStrips", {}))

	if name == "sample":
		sample = root
		sample_imp = imp
	else:
		root.free()


## Реки разной ширины и притоки: полоса воды по X и Z — как в редакторе (ширина по точкам, обрезка у берега главной реки).
func _check_river_strips(name: String, root: Node3D, rs: Dictionary) -> void:
	for id in rs:
		var node: Node = root.call("find_entity", id)
		if node == null or node.get_node_or_null("Strip") == null:
			_fail("%s: no strip for river %s" % [name, id])
			continue
		var strip: MeshInstance3D = node.get_node_or_null("Strip")
		var box := strip.mesh.get_aabb()
		var want: Array = rs[id]
		_near("%s strip %s min x" % [name, id], box.position.x, float(want[0]), 0.02)
		_near("%s strip %s min z" % [name, id], box.position.z, float(want[1]), 0.02)
		_near("%s strip %s max x" % [name, id], box.end.x, float(want[2]), 0.02)
		_near("%s strip %s max z" % [name, id], box.end.z, float(want[3]), 0.02)


## Коллизия рельефа: значения HeightMapShape3D в углах и узлах совпадают с картой высот.
func _check_terrain(name: String, root: Node3D, imp) -> void:
	var cs: CollisionShape3D = root.get_node_or_null("Terrain/TerrainCollision/HeightMap")
	if cs == null:
		_fail(name + ": no terrain collision")
		return
	var hm := cs.shape as HeightMapShape3D
	var hf = imp.hf
	_eq(name + " heightmap size", [hm.map_width, hm.map_depth], [hf.res_x, hf.res_z])
	for node in [[0, 0], [hf.res_x - 1, 0], [0, hf.res_z - 1], [3, 5], [hf.res_x - 4, hf.res_z - 2]]:
		var ix: int = node[0]
		var iz: int = node[1]
		# точка эскиза → локальные координаты формы (шаг 1, центр в нуле, строки вдоль +Z Godot)
		var world := Vector3(hf.min_x + ix * hf.cell, 0, -(hf.min_z + iz * hf.cell))
		var local := (world - cs.position) / cs.scale.x
		var col := roundi(local.x + (hm.map_width - 1) / 2.0)
		var row := roundi(local.z + (hm.map_depth - 1) / 2.0)
		var h := hm.map_data[row * hm.map_width + col] * cs.scale.x
		_near("%s collision height at node (%d, %d)" % [name, ix, iz], h, hf.h[iz * hf.res_x + ix], 1e-3)


## Нормали: рельеф и полосы дорог смотрят вверх, у стен горизонтальные грани — только верх,
## у заглушек грани смотрят наружу. Нормали строит SurfaceTool.generate_normals по обходу граней,
## так что тест заодно проверяет, что обход — лицевой в соглашении Godot.
func _check_meshes(name: String, root: Node3D) -> void:
	var terrain: MeshInstance3D = root.get_node_or_null("Terrain/TerrainMesh")
	if terrain:
		_eq(name + " terrain normals up", _bad_normals(terrain.mesh, func(n: Vector3, _c: Vector3) -> bool: return n.y > 0.0), 0)
	for strip in root.find_children("Strip", "MeshInstance3D", true, false):
		_eq(name + " strip normals up " + str(strip.get_parent().name), _bad_normals((strip as MeshInstance3D).mesh, func(n: Vector3, _c: Vector3) -> bool: return n.y > 0.0), 0)
	var walls := root.get_node_or_null("Walls")
	if walls:
		for wall in walls.get_children():
			var mi := wall.get_node_or_null("Mesh") as MeshInstance3D
			if mi:
				_eq(name + " wall top faces up " + str(wall.name), _bad_normals(mi.mesh, func(n: Vector3, _c: Vector3) -> bool: return absf(n.y) < 0.9 or n.y > 0.0), 0)
	# заглушки: каждая часть выпуклая — нормаль грани смотрит от центра части
	var objs := root.get_node_or_null("Objects")
	if objs:
		var seen := {}
		for mi in objs.find_children("Blockout", "MeshInstance3D", true, false):
			var mesh: Mesh = (mi as MeshInstance3D).mesh
			if seen.has(mesh):
				continue
			seen[mesh] = true
			for s in mesh.get_surface_count():
				var arrays := mesh.surface_get_arrays(s)
				var center := Vector3.ZERO
				for v in arrays[Mesh.ARRAY_VERTEX]:
					center += v
				center /= (arrays[Mesh.ARRAY_VERTEX] as PackedVector3Array).size()
				_eq("%s %s part %d faces outward" % [name, mesh.resource_name, s],
					_bad_surface(arrays, func(n: Vector3, c: Vector3) -> bool: return n.dot(c - center) > -1e-4), 0)


func _bad_normals(mesh: Mesh, ok: Callable) -> int:
	var bad := 0
	for s in mesh.get_surface_count():
		bad += _bad_surface(mesh.surface_get_arrays(s), ok)
	return bad


## Число треугольников, у которых лицевая нормаль (по обходу Godot: по часовой — лицом к зрителю) не проходит ok.
func _bad_surface(arrays: Array, ok: Callable) -> int:
	var v: PackedVector3Array = arrays[Mesh.ARRAY_VERTEX]
	var idx: PackedInt32Array = arrays[Mesh.ARRAY_INDEX] if arrays[Mesh.ARRAY_INDEX] != null else PackedInt32Array()
	var n := idx.size() if idx.size() > 0 else v.size()
	var bad := 0
	for t in range(0, n, 3):
		var a := v[idx[t] if idx.size() else t]
		var b := v[idx[t + 1] if idx.size() else t + 1]
		var c := v[idx[t + 2] if idx.size() else t + 2]
		var face := (c - a).cross(b - a)
		if face.length_squared() < 1e-12:
			continue
		if not ok.call(face.normalized(), (a + b + c) / 3.0):
			bad += 1
	return bad


## Другие источники: распакованная папка и одиночный world.json (рельеф — по грубой сетке).
func _check_sources() -> void:
	print("\n== sources")
	var a := Importer.new()
	var ra := a.run(dir.path_join("sample_dir"))
	_eq("folder import", ra != null and a.hf.exact, true)
	if ra:
		_eq("folder import scatter", ra.get_node_or_null("Scatter") != null, true)
		ra.free()
	var b := Importer.new()
	var rb := b.run(dir.path_join("sample_json/world.json"))
	_eq("world.json import", rb != null, true)
	if rb:
		_eq("world.json import uses overview", b.hf.exact, false)
		_eq("world.json import objects", _count(rb.get_node_or_null("Objects"), func(n: Node) -> bool: return n.has_meta("protolevel")), int(expected.sample.objects))
		rb.free()
	var c := Importer.new()
	_eq("missing file is an error", c.run(dir.path_join("nope.zip")) == null and c.error != "", true)


## Сохранение: сцена и внешние ресурсы рельефа, сцена загружается обратно.
func _check_save() -> void:
	print("\n== save")
	var imp := Importer.new()
	if imp.run(dir.path_join("village_export.zip")) == null:
		_fail("save: import failed")
		return
	var path := imp.save_to("res://.test_out")
	imp.free_tree()
	_eq("scene saved", path != "", true)
	if path == "":
		_fail(imp.error)
		return
	_eq("terrain mesh saved apart", FileAccess.file_exists(path.get_base_dir().path_join("terrain_mesh.res")), true)
	var scene := load(path) as PackedScene
	_eq("scene loads", scene != null, true)
	if scene:
		var root := scene.instantiate()
		_eq("loaded root", root.get_script() == preload("res://addons/protolevel/protolevel_world.gd"), true)
		_eq("loaded objects", _count(root.get_node_or_null("Objects"), func(n: Node) -> bool: return n.has_meta("protolevel")), int(expected.village.objects))
		var tm: MeshInstance3D = root.get_node_or_null("Terrain/TerrainMesh")
		_eq("loaded terrain mesh is external", tm != null and tm.mesh.resource_path.ends_with("terrain_mesh.res"), true)
		root.free()
	print("  %s" % path)


## Экспорт .glb грузится GLTFDocument. Попадают ли extras в metadata, зависит от версии Godot:
## это только сообщается (в CI — аннотацией), а не проверяется.
func _check_glb() -> void:
	print("\n== glb")
	var doc := GLTFDocument.new()
	var state := GLTFState.new()
	var err := doc.append_from_file(dir.path_join("village_blockout.glb"), state)
	_eq("glb loads", err, OK)
	if err != OK:
		return
	var scene := doc.generate_scene(state)
	_eq("glb scene", scene != null, true)
	if scene == null:
		return
	var first: String = expected.village.sampleObjects[0].id
	var found := scene.find_children(first + "*", "", true, false)
	_eq("glb has object " + first, found.size() > 0, true)
	var with_extras := _count(scene, func(n: Node) -> bool: return n.has_meta("extras"))
	var msg := "Godot %s: %d nodes, %d with glTF extras as metadata" % [Engine.get_version_info().string, _count(scene, func(_n: Node) -> bool: return true), with_extras]
	print("  " + msg)
	if OS.get_environment("GITHUB_ACTIONS") != "":
		print("::notice title=Godot glTF extras::" + msg)
	scene.free()


## Физика на мире sample: луч на рельеф, на дом, в забор, точка в зоне боя.
func _check_physics() -> void:
	print("\n== physics (sample)")
	var space := sample.get_world_3d().direct_space_state
	var hf = sample_imp.hf
	for node in [[3, 5], [10, 20], [hf.res_x - 3, hf.res_z - 4]]:
		var x: float = hf.min_x + node[0] * hf.cell
		var z: float = hf.min_z + node[1] * hf.cell
		var hit := _ray(space, Vector3(x, 200, -z), Vector3(x, -200, -z))
		_near("ray on terrain at (%s, %s)" % [x, z], hit.get("position", Vector3.INF).y, hf.h[node[1] * hf.res_x + node[0]], 0.01)
	# дом house_small_01: pos [20, 8, 12], size 8×5×6, rotY 90 — крыша коллайдера на высоте 13
	var roof := _ray(space, Vector3(20, 100, -12), Vector3(20, -100, -12))
	_near("ray on house collider", roof.get("position", Vector3.INF).y, 13.0, 0.01)
	# rotY 90 — фасад на восток: ширина (size x = 8 м) идёт с севера на юг, глубина (6 м) — с запада на восток.
	# В 3.5 м к северу от центра ещё дом, в 3.5 м к востоку — уже рельеф
	_near("house collider rotated (north)", _ray(space, Vector3(20, 100, -15.5), Vector3(20, -100, -15.5)).get("position", Vector3.INF).y, 13.0, 0.01)
	_eq("house collider rotated (east)", _ray(space, Vector3(23.5, 100, -12), Vector3(23.5, -100, -12)).get("position", Vector3.INF).y < 12.0, true)
	# забор wall_01 по x от 10 до 30 вдоль z = 10, высота 1.4, толщина 0.12: горизонтальный луч с юга
	# (при x = 12, мимо дома) упирается в z ≈ 10 − 0.06
	var y: float = hf.height_at(12, 10) + 0.7
	var fence := _ray(space, Vector3(12, y, -5), Vector3(12, y, -15))
	_near("ray into fence", -fence.get("position", Vector3.INF).z, 10.0 - 0.06, 0.02)
	# зона zone_01 (бой): точка внутри — Area3D, снаружи — нет
	_eq("point in combat zone", _in_area(space, Vector3(50, hf.height_at(50, 37) + 1, -37)), "zone_01")
	_eq("point outside zone", _in_area(space, Vector3(30, hf.height_at(30, 37) + 1, -37)), "")


func _ray(space: PhysicsDirectSpaceState3D, from: Vector3, to: Vector3) -> Dictionary:
	var q := PhysicsRayQueryParameters3D.create(from, to)
	return space.intersect_ray(q)


func _in_area(space: PhysicsDirectSpaceState3D, p: Vector3) -> String:
	var q := PhysicsPointQueryParameters3D.new()
	q.position = p
	q.collide_with_areas = true
	q.collide_with_bodies = false
	for hit in space.intersect_point(q):
		var area: Node = hit.collider
		return str(area.get_meta("protolevel", {}).get("id", "?"))
	return ""


# ----------------------------------------------------------------------------

func _kids(root: Node, path: String) -> int:
	var n := root.get_node_or_null(path)
	return n.get_child_count() if n else 0


func _count(node: Node, pred: Callable) -> int:
	if node == null:
		return 0
	var c := 0
	for ch in node.get_children():
		if pred.call(ch):
			c += 1
		c += _count(ch, pred)
	return c


func _eq(what: String, got, want) -> void:
	if typeof(got) == typeof(want) and got == want or str(got) == str(want):
		print("  ok   %s" % what)
	else:
		_fail("%s: got %s, want %s" % [what, got, want])


func _near(what: String, got: float, want: float, tol: float) -> void:
	if absf(got - want) <= tol:
		print("  ok   %s" % what)
	else:
		_fail("%s: got %.4f, want %.4f (±%s)" % [what, got, want, tol])


func _fail(msg: String) -> void:
	fails += 1
	printerr("  FAIL " + msg)
