using System;
using System.Collections.Generic;
using System.IO;
using UnityEditor;
using UnityEngine;

namespace ProtoLevel.Importer
{
    /// <summary>Окно импорта: Tools → ProtoLevel → Import World…</summary>
    public class ProtoLevelImportWindow : EditorWindow
    {
        const string PrefsKey = "ProtoLevel.Importer.Settings";
        const string PathKey = "ProtoLevel.Importer.LastPath";
        const string MapKey = "ProtoLevel.Importer.PrefabMap";

        string sourcePath = "";
        ImportOptions opt = new ImportOptions();
        string info = "";
        string lastReport = "";
        Vector2 scroll;

        [MenuItem("Tools/ProtoLevel/Import World…", false, 0)]
        public static void Open()
        {
            var w = GetWindow<ProtoLevelImportWindow>(true, "ProtoLevel Import");
            w.minSize = new Vector2(420, 520);
            w.Show();
        }

        [MenuItem("Tools/ProtoLevel/Reimport Selected World", false, 1)]
        static void ReimportSelected()
        {
            var world = Selection.activeGameObject != null ? Selection.activeGameObject.GetComponentInParent<ProtoLevelWorld>() : null;
            if (world == null)
            {
                EditorUtility.DisplayDialog("ProtoLevel", "Выделите в иерархии импортированный мир (объект «ProtoLevel · …»).", "OK");
                return;
            }
            var w = CreateInstance<ProtoLevelImportWindow>();
            w.LoadPrefs();
            w.sourcePath = world.sourceFile;
            w.DoImport();
            DestroyImmediate(w);
        }

        [MenuItem("Tools/ProtoLevel/Reimport Selected World", true)]
        static bool ReimportSelectedValid() =>
            Selection.activeGameObject != null && Selection.activeGameObject.GetComponentInParent<ProtoLevelWorld>() != null;

        void OnEnable()
        {
            LoadPrefs();
            RefreshInfo();
        }

        void LoadPrefs()
        {
            var json = EditorPrefs.GetString(PrefsKey, "");
            if (!string.IsNullOrEmpty(json))
            {
                try { JsonUtility.FromJsonOverwrite(json, opt); } catch { opt = new ImportOptions(); }
            }
            sourcePath = EditorPrefs.GetString(PathKey, "");
            var mapPath = EditorPrefs.GetString(MapKey, "");
            opt.prefabMap = string.IsNullOrEmpty(mapPath) ? null : AssetDatabase.LoadAssetAtPath<ProtoLevelPrefabMap>(mapPath);
        }

        void SavePrefs()
        {
            var map = opt.prefabMap;
            opt.prefabMap = null; // ссылку на ассет храним путём
            EditorPrefs.SetString(PrefsKey, JsonUtility.ToJson(opt));
            opt.prefabMap = map;
            EditorPrefs.SetString(PathKey, sourcePath ?? "");
            EditorPrefs.SetString(MapKey, map != null ? AssetDatabase.GetAssetPath(map) : "");
        }

        void RefreshInfo()
        {
            info = "";
            if (string.IsNullOrEmpty(sourcePath)) return;
            try
            {
                var pkg = WorldPackage.Load(sourcePath);
                var hf = HeightField.From(pkg);
                var s = pkg.json.Obj("summary");
                info = $"«{pkg.Name}»: {hf.SizeX}×{hf.SizeZ} м, X {hf.minX}…{hf.MaxX}, Z {hf.minZ}…{hf.MaxZ}\n" +
                       $"Объектов {s.Num("objectCount")}, стен {s.Num("walls")}, зон {s.Num("zones")}, путей {s.Num("paths")}, заметок {s.Num("notes")}\n" +
                       (hf.exact ? "Точный рельеф: terrain_height.raw" : "Нет terrain_height.raw — рельеф по грубой сетке") +
                       (pkg.splatRaw != null ? ", слои: terrain_splat.raw" : "") +
                       (pkg.scatter != null ? $"\nРазброс (scatter.json): {ScatterCount(pkg)} шт." : "");
            }
            catch (Exception e)
            {
                info = "Ошибка: " + e.Message;
            }
        }

        void OnGUI()
        {
            scroll = EditorGUILayout.BeginScrollView(scroll);
            EditorGUILayout.LabelField("Экспорт ProtoLevel", EditorStyles.boldLabel);
            EditorGUILayout.HelpBox("Выберите .zip из кнопки «Экспорт .zip» редактора, распакованную папку или world.json.", MessageType.None);
            using (new EditorGUILayout.HorizontalScope())
            {
                EditorGUI.BeginChangeCheck();
                sourcePath = EditorGUILayout.TextField(sourcePath);
                if (EditorGUI.EndChangeCheck()) RefreshInfo();
                if (GUILayout.Button("Файл…", GUILayout.Width(60)))
                {
                    var p = EditorUtility.OpenFilePanelWithFilters("Экспорт ProtoLevel", DirOf(sourcePath),
                        new[] { "ProtoLevel (zip, json)", "zip,json", "Все файлы", "*" });
                    if (!string.IsNullOrEmpty(p)) { sourcePath = p; RefreshInfo(); }
                }
                if (GUILayout.Button("Папка…", GUILayout.Width(60)))
                {
                    var p = EditorUtility.OpenFolderPanel("Распакованный экспорт ProtoLevel", DirOf(sourcePath), "");
                    if (!string.IsNullOrEmpty(p)) { sourcePath = p; RefreshInfo(); }
                }
            }
            if (!string.IsNullOrEmpty(info))
                EditorGUILayout.HelpBox(info, info.StartsWith("Ошибка") ? MessageType.Error : MessageType.Info);

            EditorGUILayout.Space();
            EditorGUILayout.LabelField("Что импортировать", EditorStyles.boldLabel);
            opt.terrain = EditorGUILayout.ToggleLeft("Террейн (тайлы, слои поверхности)", opt.terrain);
            using (new EditorGUI.DisabledScope(!opt.terrain))
            {
                EditorGUI.indentLevel++;
                opt.paintRoads = EditorGUILayout.ToggleLeft("Рисовать дороги и реки слоями террейна", opt.paintRoads);
                opt.maxTileSize = EditorGUILayout.IntPopup("Макс. размер тайла", opt.maxTileSize,
                    new[] { "128 м", "256 м", "512 м", "1024 м" }, new[] { 128, 256, 512, 1024 });
                EditorGUI.indentLevel--;
            }
            opt.objects = EditorGUILayout.ToggleLeft("Объекты", opt.objects);
            using (new EditorGUI.DisabledScope(!opt.objects))
            {
                EditorGUI.indentLevel++;
                opt.prefabMap = (ProtoLevelPrefabMap)EditorGUILayout.ObjectField(
                    new GUIContent("Prefab Map", "Какие префабы ставить вместо заглушек (Create → ProtoLevel → Prefab Map)"),
                    opt.prefabMap, typeof(ProtoLevelPrefabMap), false);
                opt.snapObjectsToTerrain = EditorGUILayout.ToggleLeft("Ставить на землю по высоте террейна", opt.snapObjectsToTerrain);
                EditorGUI.indentLevel--;
            }
            opt.scatter = EditorGUILayout.ToggleLeft("Разброс: лес, кусты, камни (деревьями террейна)", opt.scatter);
            opt.walls = EditorGUILayout.ToggleLeft("Стены (меш + коллайдер)", opt.walls);
            opt.zones = EditorGUILayout.ToggleLeft("Зоны", opt.zones);
            using (new EditorGUI.DisabledScope(!opt.zones))
            {
                EditorGUI.indentLevel++;
                opt.zoneTriggers = EditorGUILayout.ToggleLeft("Триггер-коллайдеры (кроме «area»)", opt.zoneTriggers);
                EditorGUI.indentLevel--;
            }
            opt.paths = EditorGUILayout.ToggleLeft("Пути (маршруты, патрули, дороги, реки)", opt.paths);
            using (new EditorGUI.DisabledScope(!opt.paths))
            {
                EditorGUI.indentLevel++;
                opt.riverMeshes = EditorGUILayout.ToggleLeft("Меш-полоса воды для рек", opt.riverMeshes);
                opt.roadMeshes = EditorGUILayout.ToggleLeft("Меш-полоса для дорог (поверх террейна)", opt.roadMeshes);
                EditorGUI.indentLevel--;
            }
            opt.notes = EditorGUILayout.ToggleLeft("Заметки (только в редакторе)", opt.notes);
            opt.markStatic = EditorGUILayout.ToggleLeft("Помечать постройки, скалы, стены как Static", opt.markStatic);

            EditorGUILayout.Space();
            opt.outputFolder = EditorGUILayout.TextField(new GUIContent("Папка ассетов", "Сюда пишутся TerrainData, слои, материалы, меши"), opt.outputFolder);
            if (!opt.outputFolder.StartsWith("Assets"))
                EditorGUILayout.HelpBox("Папка ассетов должна начинаться с Assets/", MessageType.Warning);

            EditorGUILayout.Space();
            using (new EditorGUI.DisabledScope(string.IsNullOrEmpty(sourcePath) || !opt.outputFolder.StartsWith("Assets")))
            {
                if (GUILayout.Button("Импортировать в открытую сцену", GUILayout.Height(32)))
                {
                    EditorApplication.delayCall += DoImport; // не посреди разметки OnGUI
                    GUIUtility.ExitGUI();
                }
            }
            EditorGUILayout.HelpBox("Повторный импорт того же мира заменяет прежний объект «ProtoLevel · …» и его папку ассетов. " +
                                    "Свои правки делайте вне этого объекта или в префабах.", MessageType.None);
            if (!string.IsNullOrEmpty(lastReport)) EditorGUILayout.HelpBox(lastReport, MessageType.Info);

            EditorGUILayout.Space();
            EditorGUILayout.LabelField("Свои префабы в редакторе ProtoLevel", EditorStyles.boldLabel);
            EditorGUILayout.HelpBox("Каталог префабов (имя, путь, габарит, превью) открывается в редакторе кнопкой «Каталог Unity…». " +
                                    "Расставленные из него объекты импортируются сразу этими префабами.", MessageType.None);
            if (GUILayout.Button("Экспорт каталога префабов…"))
            {
                EditorApplication.delayCall += ProtoLevelCatalogExporter.ExportFromMenu;
                GUIUtility.ExitGUI();
            }
            EditorGUILayout.EndScrollView();
        }

        void DoImport()
        {
            SavePrefs();
            try
            {
                var root = ProtoLevelImporter.Import(sourcePath, opt, out var report);
                lastReport = $"Готово: {root.name}\n" + string.Join("\n", report);
                Repaint();
                Debug.Log("ProtoLevel: " + lastReport, root);
            }
            catch (Exception e)
            {
                lastReport = "";
                Debug.LogException(e);
                EditorUtility.DisplayDialog("ProtoLevel", "Импорт не удался: " + e.Message, "OK");
            }
        }

        static int ScatterCount(WorldPackage pkg)
        {
            int n = 0;
            var items = pkg.scatter?.Obj("items");
            if (items != null) foreach (var v in items.Values) n += (v as List<object>)?.Count ?? 0;
            return n;
        }

        static string DirOf(string path)
        {
            if (string.IsNullOrEmpty(path)) return "";
            return Directory.Exists(path) ? path : Path.GetDirectoryName(path) ?? "";
        }
    }
}
