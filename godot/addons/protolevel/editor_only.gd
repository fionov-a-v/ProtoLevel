@tool
extends Node
## Узел нужен только в редакторе Godot: в запущенной игре удаляет себя.
## Импортёр вешает его на заметки, видимые многоугольники зон и вид геймплейных маркеров.

func _ready() -> void:
	if not Engine.is_editor_hint():
		queue_free()
