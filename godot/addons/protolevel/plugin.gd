@tool
extends EditorPlugin
## Project → Tools → ProtoLevel: Import World… — импорт экспорта ProtoLevel в сцену.
## Настройки — Project Settings → ProtoLevel → Import (включите Advanced Settings, если их не видно).

const Importer := preload("importer.gd")

const MENU_IMPORT := "ProtoLevel: Import World…"
const MENU_REIMPORT := "ProtoLevel: Reimport Current World"

## Настройка → [ключ опции импортёра, значение по умолчанию, подсказка].
const SETTINGS := {
	"protolevel/import/output_folder": ["", "res://protolevel", "Where generated scenes go: <folder>/<world>/<world>.tscn"],
	"protolevel/import/scene_map": ["scene_map", "", "ProtoLevelSceneMap resource: your scenes instead of placeholders"],
	"protolevel/import/terrain": ["terrain", true, "Terrain mesh with layer colors"],
	"protolevel/import/terrain_collision": ["terrain_collision", true, "HeightMapShape3D collision for the terrain"],
	"protolevel/import/objects": ["objects", true, "Objects: placeholders or scenes from the Scene Map"],
	"protolevel/import/object_collision": ["object_collision", true, "Simple box/cylinder colliders for objects"],
	"protolevel/import/snap_objects_to_ground": ["snap_to_ground", false, "Put objects on the terrain instead of using pos.y"],
	"protolevel/import/scatter": ["scatter", true, "Forest, bushes and rocks as MultiMesh"],
	"protolevel/import/walls": ["walls", true, "Walls and fences with collision"],
	"protolevel/import/zones": ["zones", true, "Zones: Area3D triggers"],
	"protolevel/import/paths": ["paths", true, "Paths: Path3D"],
	"protolevel/import/road_strips": ["road_strips", true, "Road and river strip meshes"],
	"protolevel/import/notes": ["notes", true, "Designer notes as editor-only Label3D"],
}

var _dialog: EditorFileDialog


func _enter_tree() -> void:
	for key in SETTINGS:
		var def = SETTINGS[key][1]
		if not ProjectSettings.has_setting(key):
			ProjectSettings.set_setting(key, def)
		ProjectSettings.set_initial_value(key, def)
		var info := {"name": key, "type": typeof(def)}
		if key.ends_with("output_folder"):
			info["hint"] = PROPERTY_HINT_DIR
		elif key.ends_with("scene_map"):
			info["hint"] = PROPERTY_HINT_FILE
			info["hint_string"] = "*.tres,*.res"
		ProjectSettings.add_property_info(info)
		ProjectSettings.set_as_basic(key, true)
	add_tool_menu_item(MENU_IMPORT, _choose_file)
	add_tool_menu_item(MENU_REIMPORT, _reimport_current)


func _exit_tree() -> void:
	remove_tool_menu_item(MENU_IMPORT)
	remove_tool_menu_item(MENU_REIMPORT)
	if _dialog:
		_dialog.queue_free()
		_dialog = null


func _choose_file() -> void:
	if _dialog == null:
		_dialog = EditorFileDialog.new()
		_dialog.access = EditorFileDialog.ACCESS_FILESYSTEM
		_dialog.file_mode = EditorFileDialog.FILE_MODE_OPEN_ANY
		_dialog.title = "Import a ProtoLevel world (.zip export, world.json or unpacked folder)"
		_dialog.filters = PackedStringArray(["*.zip ; ProtoLevel export", "*.json ; ProtoLevel world.json"])
		_dialog.file_selected.connect(import_world)
		_dialog.dir_selected.connect(import_world)
		EditorInterface.get_base_control().add_child(_dialog)
	_dialog.popup_file_dialog()


func _reimport_current() -> void:
	var root := EditorInterface.get_edited_scene_root()
	var src := ""
	if root and root.get_script() == preload("protolevel_world.gd"):
		src = str(root.get("source_file"))
	if src == "":
		_alert("Open a scene imported from ProtoLevel (its root is ProtoLevelWorld) to reimport it.")
		return
	if not FileAccess.file_exists(src) and not DirAccess.dir_exists_absolute(src):
		_alert("The source file is gone:\n%s\n\nUse Import World… to pick it again." % src)
		return
	import_world(src)


## Импорт: собрать сцену, сохранить, обновить файловую систему и открыть сцену.
func import_world(path: String) -> void:
	var options := {}
	for key in SETTINGS:
		var opt_key: String = SETTINGS[key][0]
		if opt_key != "" and opt_key != "scene_map":
			options[opt_key] = ProjectSettings.get_setting(key, SETTINGS[key][1])
	var map_path := str(ProjectSettings.get_setting("protolevel/import/scene_map", ""))
	if map_path != "":
		var map = load(map_path) if ResourceLoader.exists(map_path) else null
		if map is ProtoLevelSceneMap:
			options["scene_map"] = map
		else:
			push_warning("ProtoLevel: Scene Map %s is missing or not a ProtoLevelSceneMap; using placeholders" % map_path)

	var t0 := Time.get_ticks_msec()
	var imp := Importer.new()
	if imp.run(path, options) == null:
		_alert("ProtoLevel import failed:\n" + imp.error)
		return
	var out := str(ProjectSettings.get_setting("protolevel/import/output_folder", "res://protolevel"))
	var scene_path := imp.save_to(out)
	imp.free_tree()
	if scene_path == "":
		_alert("ProtoLevel import failed:\n" + imp.error)
		return

	var fs := EditorInterface.get_resource_filesystem()
	fs.update_file(scene_path)
	fs.scan()
	if scene_path in EditorInterface.get_open_scenes():
		EditorInterface.reload_scene_from_path(scene_path)
	else:
		EditorInterface.open_scene_from_path(scene_path)
	var msg := "ProtoLevel: imported \"%s\" → %s in %.1f s" % [imp.pkg.world_name(), scene_path, (Time.get_ticks_msec() - t0) / 1000.0]
	print(msg)
	for line in imp.report:
		print("  " + line)


func _alert(text: String) -> void:
	push_error(text)
	var d := AcceptDialog.new()
	d.title = "ProtoLevel"
	d.dialog_text = text
	d.confirmed.connect(d.queue_free)
	d.canceled.connect(d.queue_free)
	EditorInterface.get_base_control().add_child(d)
	d.popup_centered()
