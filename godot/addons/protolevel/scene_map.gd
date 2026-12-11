@tool
class_name ProtoLevelSceneMap
extends Resource
## Какие сцены ставить вместо заглушек ProtoLevel (аналог Prefab Map в импортёре Unity).
## Создайте ресурс (FileSystem → New Resource → ProtoLevelSceneMap), заполните scenes
## и укажите путь к нему в Project Settings → ProtoLevel → Import → Scene Map.

enum Fit {
	KEEP_SCALE,  ## сцена как есть, её начало координат — в pos объекта
	FIT_HEIGHT,  ## равномерно масштабировать до высоты size[1] из эскиза, низ — на землю
	FIT_BOUNDS,  ## растянуть до габарита size из эскиза, низ — на землю
}

## id пресета ProtoLevel (house_small, tree, rock, spawn_player, …) → PackedScene.
@export var scenes: Dictionary = {}
## Как подгонять сцену под объект эскиза.
@export var fit: Fit = Fit.FIT_HEIGHT
## Оставить простой коллайдер-габарит ProtoLevel вместе со сценой.
@export var keep_blockout_collider := false
