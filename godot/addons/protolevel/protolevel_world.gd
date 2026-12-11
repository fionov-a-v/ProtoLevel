@tool
class_name ProtoLevelWorld
extends Node3D
## Корень импортированного мира ProtoLevel. Данные каждой сущности — в metadata "protolevel" её узла
## (id, kind, preset, tags, refs, group, note, …).

## Имя мира из ProtoLevel.
@export var world_name := ""
## Файл, из которого импортирован мир (для повторного импорта).
@export_global_file var source_file := ""
## Прямоугольник рельефа в координатах эскиза: x — восток, y — север (в Godot north = −Z).
@export var bounds_min := Vector2.ZERO
@export var bounds_max := Vector2.ZERO


## Узел сущности по id из world.json (или null).
func find_entity(id: String) -> Node:
	return _find(self, id)


## Все объекты пресета (например, "spawn_player"), в порядке world.json.
func of_preset(preset: String) -> Array[Node]:
	var out: Array[Node] = []
	_collect(self, func(n: Node) -> bool: return n.get_meta("protolevel", {}).get("preset", "") == preset, out)
	return out


## Все сущности группы ProtoLevel (по id или названию группы).
func group_members(group: String) -> Array[Node]:
	var gid := group
	for g in get_meta("protolevel_groups", []):
		if g.get("name", "") == group:
			gid = g.get("id", group)
	var out: Array[Node] = []
	_collect(self, func(n: Node) -> bool: return n.get_meta("protolevel", {}).get("group", "") == gid, out)
	return out


## Точка эскиза (x, z мира, высота y) → позиция в Godot.
static func to_godot(x: float, y: float, z: float) -> Vector3:
	return Vector3(x, y, -z)


func _find(node: Node, id: String) -> Node:
	for c in node.get_children():
		if c.get_meta("protolevel", {}).get("id", "") == id:
			return c
		var r := _find(c, id)
		if r:
			return r
	return null


func _collect(node: Node, pred: Callable, out: Array[Node]) -> void:
	for c in node.get_children():
		if c.has_meta("protolevel") and pred.call(c):
			out.append(c)
		_collect(c, pred, out)
