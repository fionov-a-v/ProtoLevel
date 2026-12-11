@tool
extends RefCounted
## Заглушки (блокаут) пресетов ProtoLevel — те же формы, что в редакторе (js/objects.js).
## Единичный объём: x, z ∈ [-0.5, 0.5], y ∈ [0, 1]. Лицевая сторона — −Z Godot (это +Z, север, в координатах эскиза).
## Узел объекта масштабируется до size.

## Пресеты редактора: на случай, если в world.json нет секции presets. id → [kind, shape, color, size].
const PRESETS := {
	"block": ["structure", "box", "#9aa3ad", Vector3(2, 2, 2)],
	"platform": ["structure", "box", "#8c96a0", Vector3(6, 0.5, 6)],
	"ramp": ["structure", "ramp", "#a7aeb6", Vector3(4, 2, 6)],
	"stairs": ["structure", "stairs", "#a7aeb6", Vector3(2, 3, 4)],
	"pillar": ["structure", "cylinder", "#b3b7bc", Vector3(1, 4, 1)],
	"house_small": ["building", "house", "#c9b38f", Vector3(8, 5, 6)],
	"house_large": ["building", "house", "#bfa178", Vector3(12, 7, 10)],
	"tower": ["building", "tower", "#a89e90", Vector3(5, 15, 5)],
	"tree": ["vegetation", "tree", "#4f8a3a", Vector3(4, 7, 4)],
	"tree_pine": ["vegetation", "pine", "#2f6b3a", Vector3(3, 10, 3)],
	"bush": ["vegetation", "bush", "#5a9645", Vector3(2, 1.4, 2)],
	"rock": ["rock", "rock", "#8a8a86", Vector3(3, 2, 3)],
	"cliff": ["rock", "rock", "#77736d", Vector3(10, 8, 8)],
	"crate": ["prop", "box", "#b08850", Vector3(1, 1, 1)],
	"barrel": ["prop", "cylinder", "#8a5a35", Vector3(0.8, 1.2, 0.8)],
	"light": ["prop", "lamp", "#ffd36b", Vector3(0.4, 3, 0.4)],
	"spawn_player": ["gameplay", "spawn", "#3ccf6a", Vector3(1.2, 2, 1.2)],
	"spawn_enemy": ["gameplay", "spawn", "#e0483e", Vector3(1.2, 2, 1.2)],
	"npc": ["gameplay", "capsule", "#4da3ff", Vector3(0.7, 1.8, 0.7)],
	"loot": ["gameplay", "chest", "#e8b830", Vector3(1, 0.8, 0.6)],
	"objective": ["gameplay", "flag", "#ff7a1a", Vector3(1, 3, 1)],
	"checkpoint": ["gameplay", "flag", "#22c2c2", Vector3(1, 3, 1)],
}


## Части формы: [[Mesh, Transform3D, Color], ...] в единичном объёме.
static func parts(shape: String, c: Color) -> Array:
	var L := []
	match shape:
		"box":
			L.append(_p(_box(1, 1, 1), Vector3(0, 0.5, 0), c))
		"cylinder":
			L.append(_p(_cyl(0.5, 0.5, 1, 20), Vector3(0, 0.5, 0), c))
		"bush":
			L.append(_p(_sphere(0.5, 10, 6), Vector3(0, 0.5, 0), c))
		"ramp":
			L.append(_p(_ramp(), Vector3.ZERO, c))
		"stairs":
			var n := 6
			for i in n:
				var h := float(i + 1) / n
				var d := 1.0 / n
				L.append(_p(_box(1, h, d), Vector3(0, h / 2, 0.5 - d * (i + 0.5)), c if i % 2 == 1 else _shade(c, 0.9)))
		"house":
			L.append(_p(_box(1, 0.62, 1), Vector3(0, 0.31, 0), c))
			L.append(_p(_roof(0.62), Vector3.ZERO, Color.html("#a0493a")))
			L.append(_p(_box(0.18, 0.34, 0.04), Vector3(0, 0.17, -0.5), Color.html("#3b2a1e")))
		"tower":
			L.append(_p(_cyl(0.45, 0.5, 0.82, 16), Vector3(0, 0.41, 0), c))
			L.append(_p(_cyl(0.55, 0.55, 0.06, 16), Vector3(0, 0.85, 0), _shade(c, 0.8)))
			L.append(_p(_cyl(0.0, 0.58, 0.12, 16), Vector3(0, 0.94, 0), Color.html("#8f3d31")))
			L.append(_p(_box(0.16, 0.1, 0.04), Vector3(0, 0.05, -0.48), Color.html("#3b2a1e")))
		"tree":
			L.append(_p(_cyl(0.05, 0.08, 0.4, 8), Vector3(0, 0.2, 0), Color.html("#6b4a2d")))
			L.append(_p(_sphere(0.5, 10, 6), Vector3(0, 0.64, 0), c, Vector3(1, 0.7, 1)))
		"pine":
			L.append(_p(_cyl(0.05, 0.07, 0.2, 8), Vector3(0, 0.1, 0), Color.html("#5e4128")))
			L.append(_p(_cyl(0.0, 0.5, 0.85, 10), Vector3(0, 0.575, 0), c))
		"rock":
			L.append(_p(_sphere(0.5, 7, 4), Vector3(0, 0.45, 0), c, Vector3(1, 0.9, 1)))
		"lamp":
			L.append(_p(_cyl(0.12, 0.12, 0.85, 8), Vector3(0, 0.425, 0), Color.html("#3a3a3a")))
			L.append(_p(_sphere(0.4, 12, 6), Vector3(0, 0.92, 0), c, Vector3(1, 0.25, 1)))
		"spawn":
			L.append(_p(_cyl(0.5, 0.5, 0.03, 24), Vector3(0, 0.015, 0), c))
			# плоская стрелка-конус остриём на север (−Z Godot)
			L.append(_p(_cyl(0.0, 0.25, 0.5, 3), Vector3(0, 0.05, -0.2), _shade(c, 0.6), Vector3(1, 1, 0.25), Vector3(-90, 0, 0)))
			L.append(_p(_cyl(0.04, 0.04, 0.8, 6), Vector3(0, 0.45, 0), c))
			L.append(_p(_sphere(0.15, 10, 6), Vector3(0, 0.9, 0), c))
		"capsule":
			var cap := CapsuleMesh.new()
			cap.radius = 0.5
			cap.height = 2.0
			L.append(_p(cap, Vector3(0, 0.5, 0), c, Vector3(1, 0.5, 1)))
			L.append(_p(_box(0.4, 0.08, 0.3), Vector3(0, 0.8, -0.45), Color.html("#1c2733")))
		"chest":
			L.append(_p(_box(1, 0.62, 1), Vector3(0, 0.31, 0), _shade(c, 0.7)))
			L.append(_p(_box(1.04, 0.3, 1.04), Vector3(0, 0.74, 0), c))
			L.append(_p(_box(0.14, 0.2, 0.06), Vector3(0, 0.62, -0.52), Color.html("#3a2c10")))
		"flag":
			L.append(_p(_box(0.5, 0.04, 0.5), Vector3(0, 0.02, 0), Color.html("#555555")))
			L.append(_p(_cyl(0.04, 0.04, 1, 6), Vector3(0, 0.5, 0), Color.html("#dddddd")))
			L.append(_p(_box(0.5, 0.28, 0.03), Vector3(0.27, 0.84, 0), c))
		_:
			L.append(_p(_box(1, 1, 1), Vector3(0, 0.5, 0), c))
	return L


## Один ArrayMesh из всех частей формы (поверхность на часть). get_material(color) → Material.
static func bake(shape: String, color: Color, get_material: Callable) -> ArrayMesh:
	var mesh := ArrayMesh.new()
	for part in parts(shape, color):
		var src: Mesh = part[0]
		var xf: Transform3D = part[1]
		var arrays := src.surface_get_arrays(0)
		var verts: PackedVector3Array = arrays[Mesh.ARRAY_VERTEX]
		var normals: PackedVector3Array = arrays[Mesh.ARRAY_NORMAL]
		var nb := xf.basis.inverse().transposed()
		for i in verts.size():
			verts[i] = xf * verts[i]
		for i in normals.size():
			normals[i] = (nb * normals[i]).normalized()
		arrays[Mesh.ARRAY_VERTEX] = verts
		arrays[Mesh.ARRAY_NORMAL] = normals
		arrays[Mesh.ARRAY_TANGENT] = null
		mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)
		mesh.surface_set_material(mesh.get_surface_count() - 1, get_material.call(part[2]))
	return mesh


static func _p(mesh: Mesh, pos: Vector3, color: Color, scale := Vector3.ONE, euler_deg := Vector3.ZERO) -> Array:
	var basis := Basis.from_euler(euler_deg * (PI / 180.0)) * Basis.from_scale(scale)
	return [mesh, Transform3D(basis, pos), color]


static func _shade(c: Color, k: float) -> Color:
	return Color(c.r * k, c.g * k, c.b * k, c.a)


static func _box(x: float, y: float, z: float) -> BoxMesh:
	var m := BoxMesh.new()
	m.size = Vector3(x, y, z)
	return m


static func _cyl(top: float, bottom: float, h: float, seg: int) -> CylinderMesh:
	var m := CylinderMesh.new()
	m.top_radius = top
	m.bottom_radius = bottom
	m.height = h
	m.radial_segments = seg
	m.rings = 1
	return m


static func _sphere(r: float, seg: int, rings: int) -> SphereMesh:
	var m := SphereMesh.new()
	m.radius = r
	m.height = r * 2
	m.radial_segments = seg
	m.rings = rings
	return m


## Выпуклая фигура из треугольников. Каждый треугольник разворачивается лицом наружу от центра фигуры
## (Godot считает лицевыми грани с обходом по часовой). Нормали — плоские.
static func _tris(points: Array) -> ArrayMesh:
	var center := Vector3.ZERO
	for p in points:
		center += p
	center /= points.size()
	var st := SurfaceTool.new()
	st.begin(Mesh.PRIMITIVE_TRIANGLES)
	st.set_smooth_group(-1)
	for t in range(0, points.size(), 3):
		var a: Vector3 = points[t]
		var b: Vector3 = points[t + 1]
		var c: Vector3 = points[t + 2]
		var outward := (b - a).cross(c - a).dot((a + b + c) / 3.0 - center) > 0.0
		st.add_vertex(a)
		st.add_vertex(c if outward else b)
		st.add_vertex(b if outward else c)
	st.generate_normals()
	return st.commit()


static func _ramp() -> ArrayMesh:
	var A := Vector3(-0.5, 0, 0.5)
	var B := Vector3(0.5, 0, 0.5)
	var C := Vector3(0.5, 0, -0.5)
	var D := Vector3(-0.5, 0, -0.5)
	var E := Vector3(-0.5, 1, -0.5)
	var F := Vector3(0.5, 1, -0.5)
	return _tris([A, D, C, A, C, B, D, E, F, D, F, C, A, B, F, A, F, E, A, E, D, B, C, F])


static func _roof(y0: float) -> ArrayMesh:
	var o := 0.54
	var a := Vector3(-o, y0, o)
	var b := Vector3(o, y0, o)
	var c := Vector3(o, y0, -o)
	var d := Vector3(-o, y0, -o)
	var e := Vector3(-o, 1, 0)
	var f := Vector3(o, 1, 0)
	return _tris([a, b, f, a, f, e, d, e, f, d, f, c, a, e, d, b, c, f])
