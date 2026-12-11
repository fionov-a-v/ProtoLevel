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
                EditorUtility.DisplayDialog("ProtoLevel", "Select an imported world in the Hierarchy (the “ProtoLevel · …” object).", "OK");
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
                info = $"“{pkg.Name}”: {hf.SizeX}×{hf.SizeZ} m, X {hf.minX}…{hf.MaxX}, Z {hf.minZ}…{hf.MaxZ}\n" +
                       $"Objects {s.Num("objectCount")}, walls {s.Num("walls")}, zones {s.Num("zones")}, paths {s.Num("paths")}, notes {s.Num("notes")}\n" +
                       (hf.exact ? "Exact terrain: terrain_height.raw" : "No terrain_height.raw: terrain from the coarse grid") +
                       (pkg.splatRaw != null ? ", layers: terrain_splat.raw" : "") +
                       (pkg.scatter != null ? $"\nScatter (scatter.json): {ScatterCount(pkg)} instances" : "");
            }
            catch (Exception e)
            {
                info = "Error: " + e.Message;
            }
        }

        void OnGUI()
        {
            scroll = EditorGUILayout.BeginScrollView(scroll);
            EditorGUILayout.LabelField("ProtoLevel export", EditorStyles.boldLabel);
            EditorGUILayout.HelpBox("Pick the .zip from the editor's “Export .zip” button, an unpacked folder, or a world.json.", MessageType.None);
            using (new EditorGUILayout.HorizontalScope())
            {
                EditorGUI.BeginChangeCheck();
                sourcePath = EditorGUILayout.TextField(sourcePath);
                if (EditorGUI.EndChangeCheck()) RefreshInfo();
                if (GUILayout.Button("File…", GUILayout.Width(60)))
                {
                    var p = EditorUtility.OpenFilePanelWithFilters("ProtoLevel export", DirOf(sourcePath),
                        new[] { "ProtoLevel (zip, json)", "zip,json", "All files", "*" });
                    if (!string.IsNullOrEmpty(p)) { sourcePath = p; RefreshInfo(); }
                }
                if (GUILayout.Button("Folder…", GUILayout.Width(60)))
                {
                    var p = EditorUtility.OpenFolderPanel("Unpacked ProtoLevel export", DirOf(sourcePath), "");
                    if (!string.IsNullOrEmpty(p)) { sourcePath = p; RefreshInfo(); }
                }
            }
            if (!string.IsNullOrEmpty(info))
                EditorGUILayout.HelpBox(info, info.StartsWith("Error") ? MessageType.Error : MessageType.Info);

            EditorGUILayout.Space();
            EditorGUILayout.LabelField("What to import", EditorStyles.boldLabel);
            opt.terrain = EditorGUILayout.ToggleLeft("Terrain (tiles, surface layers)", opt.terrain);
            using (new EditorGUI.DisabledScope(!opt.terrain))
            {
                EditorGUI.indentLevel++;
                opt.paintRoads = EditorGUILayout.ToggleLeft("Paint roads and rivers with terrain layers", opt.paintRoads);
                opt.maxTileSize = EditorGUILayout.IntPopup("Max tile size", opt.maxTileSize,
                    new[] { "128 m", "256 m", "512 m", "1024 m" }, new[] { 128, 256, 512, 1024 });
                EditorGUI.indentLevel--;
            }
            opt.objects = EditorGUILayout.ToggleLeft("Objects", opt.objects);
            using (new EditorGUI.DisabledScope(!opt.objects))
            {
                EditorGUI.indentLevel++;
                opt.prefabMap = (ProtoLevelPrefabMap)EditorGUILayout.ObjectField(
                    new GUIContent("Prefab Map", "Which prefabs replace the placeholders (Create → ProtoLevel → Prefab Map)"),
                    opt.prefabMap, typeof(ProtoLevelPrefabMap), false);
                opt.snapObjectsToTerrain = EditorGUILayout.ToggleLeft("Snap to the terrain height", opt.snapObjectsToTerrain);
                EditorGUI.indentLevel--;
            }
            opt.scatter = EditorGUILayout.ToggleLeft("Scatter: forest, bushes, rocks (as terrain trees)", opt.scatter);
            opt.walls = EditorGUILayout.ToggleLeft("Walls (mesh + collider)", opt.walls);
            opt.zones = EditorGUILayout.ToggleLeft("Zones", opt.zones);
            using (new EditorGUI.DisabledScope(!opt.zones))
            {
                EditorGUI.indentLevel++;
                opt.zoneTriggers = EditorGUILayout.ToggleLeft("Trigger colliders (except “area”)", opt.zoneTriggers);
                EditorGUI.indentLevel--;
            }
            opt.paths = EditorGUILayout.ToggleLeft("Paths (routes, patrols, roads, rivers)", opt.paths);
            using (new EditorGUI.DisabledScope(!opt.paths))
            {
                EditorGUI.indentLevel++;
                opt.riverMeshes = EditorGUILayout.ToggleLeft("Water strip mesh for rivers", opt.riverMeshes);
                opt.roadMeshes = EditorGUILayout.ToggleLeft("Strip mesh for roads (over the terrain)", opt.roadMeshes);
                EditorGUI.indentLevel--;
            }
            opt.notes = EditorGUILayout.ToggleLeft("Notes (editor only)", opt.notes);
            opt.markStatic = EditorGUILayout.ToggleLeft("Mark buildings, rocks and walls as Static", opt.markStatic);

            EditorGUILayout.Space();
            opt.outputFolder = EditorGUILayout.TextField(new GUIContent("Asset folder", "TerrainData, layers, materials and meshes are written here"), opt.outputFolder);
            if (!opt.outputFolder.StartsWith("Assets"))
                EditorGUILayout.HelpBox("The asset folder must start with Assets/", MessageType.Warning);

            EditorGUILayout.Space();
            using (new EditorGUI.DisabledScope(string.IsNullOrEmpty(sourcePath) || !opt.outputFolder.StartsWith("Assets")))
            {
                if (GUILayout.Button("Import into the open scene", GUILayout.Height(32)))
                {
                    EditorApplication.delayCall += DoImport; // не посреди разметки OnGUI
                    GUIUtility.ExitGUI();
                }
            }
            EditorGUILayout.HelpBox("Importing the same world again replaces the previous “ProtoLevel · …” object and its asset folder. " +
                                    "Make your own changes outside that object or in prefabs.", MessageType.None);
            if (!string.IsNullOrEmpty(lastReport)) EditorGUILayout.HelpBox(lastReport, MessageType.Info);

            EditorGUILayout.Space();
            EditorGUILayout.LabelField("Your prefabs in the ProtoLevel editor", EditorStyles.boldLabel);
            EditorGUILayout.HelpBox("Open the prefab catalog (name, path, bounds, preview) in the editor with the “Unity catalog…” button. " +
                                    "Objects placed from it are imported as those prefabs.", MessageType.None);
            if (GUILayout.Button("Export prefab catalog…"))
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
                lastReport = $"Done: {root.name}\n" + string.Join("\n", report);
                Repaint();
                Debug.Log("ProtoLevel: " + lastReport, root);
            }
            catch (Exception e)
            {
                lastReport = "";
                Debug.LogException(e);
                EditorUtility.DisplayDialog("ProtoLevel", "Import failed: " + e.Message, "OK");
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
