@tool
extends RefCounted
## Экспорт ProtoLevel: world.json + terrain_height.raw + terrain_splat.raw + scatter.json.
## Источник — .zip из кнопки «Export .zip» редактора, распакованная папка или сам world.json (остальные файлы ищутся рядом).

const WANTED := ["world.json", "terrain_height.raw", "terrain_splat.raw", "scatter.json"]

var source := ""
var world: Dictionary = {}
var height_raw := PackedByteArray()
var splat_raw := PackedByteArray()
var scatter: Dictionary = {}
var warnings := PackedStringArray()


## Прочитать экспорт. Возвращает текст ошибки или "" при успехе.
func load_from(path: String) -> String:
	source = path
	var files := {}
	if path.get_extension().to_lower() == "zip":
		var zip := ZIPReader.new()
		if zip.open(path) != OK:
			return "Cannot open %s" % path
		for f in zip.get_files():
			var name := String(f).get_file()
			if name in WANTED and not files.has(name):
				files[name] = zip.read_file(f)
		zip.close()
	elif DirAccess.dir_exists_absolute(path):
		for name in WANTED:
			var p := path.path_join(name)
			if FileAccess.file_exists(p):
				files[name] = FileAccess.get_file_as_bytes(p)
	elif FileAccess.file_exists(path):
		files["world.json"] = FileAccess.get_file_as_bytes(path)
		for name in WANTED:
			var p := path.get_base_dir().path_join(name)
			if name != "world.json" and FileAccess.file_exists(p):
				files[name] = FileAccess.get_file_as_bytes(p)
	else:
		return "File not found: %s" % path

	if not files.has("world.json"):
		return "The export has no world.json"
	var json := JSON.new()
	if json.parse((files["world.json"] as PackedByteArray).get_string_from_utf8()) != OK:
		return "world.json, line %d: %s" % [json.get_error_line(), json.get_error_message()]
	if typeof(json.data) != TYPE_DICTIONARY or json.data.get("format", "") != "protolevel/world":
		return "Not a ProtoLevel world.json (no \"format\": \"protolevel/world\")"
	world = json.data
	height_raw = files.get("terrain_height.raw", PackedByteArray())
	splat_raw = files.get("terrain_splat.raw", PackedByteArray())
	if files.has("scatter.json"):
		var sj := JSON.new()
		if sj.parse((files["scatter.json"] as PackedByteArray).get_string_from_utf8()) == OK and typeof(sj.data) == TYPE_DICTIONARY:
			scatter = sj.data
		else:
			warnings.append("Could not read scatter.json, scatter skipped")
	return ""


## Имя мира.
func world_name() -> String:
	return str(world.get("name", "World"))


## Карта высот: точная из terrain_height.raw, иначе грубая сетка overview из world.json.
func height_field() -> HeightField:
	var t: Dictionary = world.get("terrain", {})
	var hf := HeightField.new()
	var b: Dictionary = t.get("bounds", {})
	hf.min_x = float(b.get("minX", 0))
	hf.min_z = float(b.get("minZ", 0))
	var res: Array = t.get("resolution", [])
	var hr: Array = t.get("heightRange", [0, 60])
	var top := float(hr[1]) if hr.size() > 1 else 60.0
	if res.size() == 2 and height_raw.size() == int(res[0]) * int(res[1]) * 2:
		hf.res_x = int(res[0])
		hf.res_z = int(res[1])
		hf.cell = float(t.get("cell", 1))
		var n := hf.res_x * hf.res_z
		# локальный массив: запись по индексу в hf.h копировала бы весь массив (packed-массивы — значения)
		var h := PackedFloat32Array()
		h.resize(n)
		var k := top / 65535.0
		for i in n:
			h[i] = height_raw.decode_u16(i * 2) * k
		hf.h = h
		hf.exact = true
		if splat_raw.size() == n:
			hf.splat = splat_raw
		return hf

	if height_raw.size() > 0:
		warnings.append("terrain_height.raw does not match the resolution in world.json; using the coarse overview grid")
	elif res.size() == 2:
		warnings.append("terrain_height.raw not found; terrain built from the coarse overview grid in world.json")
	var ov: Dictionary = t.get("overview", {})
	var xs: Array = ov.get("xs", [])
	var rows: Array = ov.get("heights", [])
	if xs.size() < 2 or rows.size() < 2:
		warnings.append("Neither terrain_height.raw nor overview: the terrain is flat")
		var size: Array = t.get("size", [256, 256])
		hf.cell = maxf(1.0, maxf(float(size[0]), float(size[1])) / 64.0)
		hf.res_x = int(ceil(float(size[0]) / hf.cell)) + 1
		hf.res_z = int(ceil(float(size[1]) / hf.cell)) + 1
		var flat := PackedFloat32Array()
		flat.resize(hf.res_x * hf.res_z)
		flat.fill(0.0)
		hf.h = flat
		return hf
	# строки overview идут с севера на юг; у нас — с юга
	hf.cell = float(ov.get("step", 8))
	hf.min_x = float(xs[0])
	hf.min_z = float(rows[rows.size() - 1].get("z", hf.min_z))
	hf.res_x = xs.size()
	hf.res_z = rows.size()
	var hs := PackedFloat32Array()
	hs.resize(hf.res_x * hf.res_z)
	for j in hf.res_z:
		var row: Array = rows[hf.res_z - 1 - j].get("h", [])
		for i in hf.res_x:
			hs[j * hf.res_x + i] = float(row[i]) if i < row.size() else 0.0
	hf.h = hs
	# слои: символы layerMap → индекс слоя
	var chars := {}
	var layers: Array = t.get("layers", [])
	for li in layers.size():
		chars[str(layers[li].get("char", ""))] = li
	var lm: Array = ov.get("layerMap", [])
	if lm.size() == hf.res_z:
		var sp := PackedByteArray()
		sp.resize(hf.res_x * hf.res_z)
		for j in hf.res_z:
			var line := str(lm[hf.res_z - 1 - j].get("map", ""))
			for i in hf.res_x:
				sp[j * hf.res_x + i] = chars.get(line[i], 0) if i < line.length() else 0
		hf.splat = sp
	return hf


## Регулярная сетка высот в координатах эскиза: первая строка — юг (z = min_z), в строке x растёт на восток.
class HeightField:
	var min_x := 0.0
	var min_z := 0.0
	var cell := 1.0
	var res_x := 2
	var res_z := 2
	var h := PackedFloat32Array()
	var splat := PackedByteArray()
	var exact := false

	func size_x() -> float:
		return (res_x - 1) * cell

	func size_z() -> float:
		return (res_z - 1) * cell

	## Высота в точке эскиза (x, z), билинейно; за краем — высота края.
	func height_at(x: float, z: float) -> float:
		var fx := clampf((x - min_x) / cell, 0.0, res_x - 1.0)
		var fz := clampf((z - min_z) / cell, 0.0, res_z - 1.0)
		var ix := mini(int(fx), res_x - 2)
		var iz := mini(int(fz), res_z - 2)
		var tx := fx - ix
		var tz := fz - iz
		var i := iz * res_x + ix
		return lerpf(lerpf(h[i], h[i + 1], tx), lerpf(h[i + res_x], h[i + res_x + 1], tx), tz)

	## Слой поверхности в узле сетки (0, если слоёв нет).
	func layer(ix: int, iz: int) -> int:
		return splat[iz * res_x + ix] if splat.size() == res_x * res_z else 0
