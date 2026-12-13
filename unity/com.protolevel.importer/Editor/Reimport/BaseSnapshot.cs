using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEngine;
using ProtoLevel.Planner;
using Object = UnityEngine.Object;
using Row = System.Collections.Generic.Dictionary<string, object>;

namespace ProtoLevel.Importer
{
    public partial class ProtoLevelImporter
    {
        // База эскиза по сущностям: что эскиз говорил на прошлом обновлении (п. 5.4 ТЗ, «base»)
        const string BasesFile = "entities.json";
        Dictionary<string, BaseEntity> sketchBases;
        string basesJson;

        [Serializable]
        class BaseRow
        {
            public string id, shape, visual, data;
            public float x, y, z, qx, qy, qz, qw;
        }

        [Serializable]
        class BaseFile
        {
            public List<BaseRow> items = new List<BaseRow>();
        }

        internal static string FolderFor(ProtoLevelWorld target, ImportOptions options)
        {
            if (!string.IsNullOrEmpty(target.assetFolder)) return target.assetFolder;
            foreach (var t in target.GetComponentsInChildren<Terrain>(true))
            {
                string path = AssetDatabase.GetAssetPath(t.terrainData);
                int at = path.LastIndexOf("/Terrain/TerrainData_", StringComparison.Ordinal);
                if (at > 0) return path.Substring(0, at);
            }
            return options.outputFolder.TrimEnd('/') + "/" + Slug(target.worldName);
        }

        static void ValidateFolder(string path)
        {
            if (!path.StartsWith("Assets/", StringComparison.Ordinal) ||
                path.Split('/').Any(s => s == "" || s == "." || s == ".." || s.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0))
                throw new InvalidDataException("Unsafe asset folder: " + path);
            for (var dir = new DirectoryInfo(path); dir != null && dir.Exists; dir = dir.Parent)
                if ((dir.Attributes & FileAttributes.ReparsePoint) != 0)
                    throw new InvalidDataException("Linked asset folder: " + dir.FullName);
        }

        /// <summary>Настройки прошлого импорта этого мира (Prefab Map — по GUID, затем по пути); null, если их нет.</summary>
        internal static ImportOptions LastOptions(ProtoLevelWorld w)
        {
            if (!w || string.IsNullOrEmpty(w.lastOptionsJson)) return null;
            var o = JsonUtility.FromJson<ImportOptions>(w.lastOptionsJson);
            if (o == null) return null;
            string map = string.IsNullOrEmpty(o.mapGuid) ? "" : AssetDatabase.GUIDToAssetPath(o.mapGuid);
            if (string.IsNullOrEmpty(map)) map = o.mapPath;
            if (!string.IsNullOrEmpty(map)) o.prefabMap = AssetDatabase.LoadAssetAtPath<ProtoLevelPrefabMap>(map);
            return o;
        }

        public static ReimportPlan Plan(string path, ProtoLevelWorld targetWorld, ImportOptions options)
        {
            var imp = new ProtoLevelImporter(WorldPackage.Load(path), options);
            imp.Prepare(targetWorld);
            return imp.plan;
        }

        /// <summary>
        /// Первый импорт или замена, как в 0.3.0: мир с тем же названием на открытых сценах заменяется
        /// (вместе с папкой ассетов) только после подтверждения. При отмене возвращается null.
        /// </summary>
        public static GameObject Import(string path, ImportOptions options, out List<string> report)
            => Execute(path, null, options, false, out report, byName: true);

        static bool ConfirmReplace(string root, string folder)
        {
            // В пакетном режиме подтверждение недоступно. Нельзя считать его согласием.
            if (Application.isBatchMode)
                throw new InvalidOperationException($"Cannot replace “{root}” in batch mode without confirmation. " +
                    "Use ProtoLevelImporter.Update for an existing world or ProtoLevelImporter.ImportCopy for a new copy.");
            return EditorUtility.DisplayDialog("Replace world",
                $"This deletes “{root}” and {folder}. Changes made in Unity will be lost.", "Replace", "Cancel");
        }

        /// <summary>Независимая копия мира: новый корень и новая папка ассетов (с суффиксом _2, _3…).</summary>
        public static GameObject ImportCopy(string path, ImportOptions options, out List<string> report)
            => Execute(path, null, options, false, out report);

        public static GameObject Update(string path, ProtoLevelWorld targetWorld, ImportOptions options, out List<string> report)
        {
            if (!targetWorld) throw new ArgumentNullException(nameof(targetWorld));
            return Execute(path, targetWorld, options, false, out report);
        }

        internal static bool ChooseMigration(ProtoLevelWorld target, ImportOptions options)
        {
            if (string.IsNullOrEmpty(target.importerVersion) && !options.migrationSketchWins.HasValue)
            {
                int choice = EditorUtility.DisplayDialogComplex("ProtoLevel migration",
                    "This world was imported by ProtoLevel Importer 0.3.0, which did not record what you changed in Unity.\n" +
                    "Sketch wins resets positions and names. Keep Unity preserves differences.\n" +
                    "Terrain will be rebuilt once. Choose Terrain: Keep in the window to avoid it.",
                    "Sketch wins", "Cancel", "Keep Unity");
                if (choice == 1) return false;
                options.migrationSketchWins = choice == 0;
            }
            return true;
        }

        internal static GameObject Execute(string path, ProtoLevelWorld target, ImportOptions options, bool replace,
            out List<string> report, bool byName = false, Func<string, string, bool> confirmReplace = null)
        {
            report = new List<string>();
            var imp = new ProtoLevelImporter(WorldPackage.Load(path), options);
            if (byName)
            {
                var same = Resources.FindObjectsOfTypeAll<ProtoLevelWorld>().Where(w => !EditorUtility.IsPersistent(w) &&
                    w.gameObject.scene.isLoaded && w.worldName == imp.pkg.Name).ToList();
                if (same.Count > 1)
                    throw new InvalidOperationException($"Several worlds “{imp.pkg.Name}” are open. Pick one and use Update or Replace.");
                if (same.Count == 1)
                {
                    target = same[0];
                    replace = true;
                }
            }
            if (target && (!target.gameObject.scene.isLoaded || EditorUtility.IsPersistent(target)))
                throw new InvalidOperationException("Select a scene world.");
            string replaced = null;
            if (replace)
            {
                if (!target) throw new InvalidOperationException("Select the world to replace.");
                imp.assetDir = FolderFor(target, options);
                ValidateFolder(imp.assetDir);
                if (Resources.FindObjectsOfTypeAll<ProtoLevelWorld>().Any(w => w != target && w.gameObject.scene.isLoaded &&
                    FolderFor(w, options) == imp.assetDir)) throw new InvalidOperationException("Shared asset folder. Import a new copy instead.");
                var confirm = confirmReplace ?? ConfirmReplace;
                if (!confirm(target.name, imp.assetDir)) return null;
                replaced = target.name;
            }
            else if (!target)
            {
                string pathBase = imp.assetDir;
                for (int n = 2; Directory.Exists(imp.assetDir); n++) imp.assetDir = pathBase + "_" + n;
            }
            else if (!ChooseMigration(target, options)) return null;
            imp.Prepare(replace ? null : target);
            report = imp.report;
            var plan = imp.plan;
            report.Add(plan.Changes == 0 ? "World is up to date" : plan.Summary);
            report.AddRange(plan.Lines);
            foreach (var a in plan.actions.Where(a => a.conflicts.Count > 0)) Debug.Log(a.ToString(), imp.links[a.scene]);
            if (plan.Changes == 0)
            {
                // Конфликт, оставленный за Unity, — тоже решение: запоминаем базу эскиза, чтобы он не всплывал снова.
                // Сцену и ассеты не трогаем.
                if (imp.BasesChanged()) imp.SaveBases();
                return target.gameObject;
            }
            Undo.IncrementCurrentGroup();
            int group = Undo.GetCurrentGroup();
            Undo.SetCurrentGroupName(imp.UndoName);
            string backup = null;
            try
            {
                Progress("Preparing", 0);
                imp.ArchiveBaseline();
                if (replace)
                {
                    // Старую папку не удаляем сразу, а отодвигаем: при ошибке её можно вернуть вместе с Undo сцены
                    if (AssetDatabase.IsValidFolder(imp.assetDir))
                    {
                        string aside = imp.assetDir + "_replaced_" + Guid.NewGuid().ToString("N").Substring(0, 8);
                        string error = AssetDatabase.MoveAsset(imp.assetDir, aside);
                        if (!string.IsNullOrEmpty(error)) throw new IOException("Unable to replace " + imp.assetDir + ": " + error);
                        backup = aside;
                        MoveLeftovers(imp.assetDir, backup);
                    }
                    Undo.DestroyObjectImmediate(target.gameObject);
                }
                imp.nextRevision = Guid.NewGuid().ToString("N");
                AssetDatabase.StartAssetEditing();
                try { imp.Apply(); }
                finally { AssetDatabase.StopAssetEditing(); }
                AssetDatabase.SaveAssets();
                Undo.FlushUndoRecordObjects();
                imp.SaveSnapshot();
                if (backup != null)
                {
                    string old = backup;
                    backup = null;
                    DeleteFolder(old, imp.report);
                    imp.report.Add($"Previous import of “{replaced}” replaced.");
                }
                Undo.CollapseUndoOperations(group);
                UnityEditor.SceneManagement.EditorSceneManager.MarkSceneDirty(imp.world.gameObject.scene);
                if (!imp.updating) Selection.activeGameObject = imp.world.gameObject;
                return imp.world.gameObject;
            }
            catch
            {
                Undo.RevertAllDownToGroup(group);
                if (backup != null) RestoreFolder(imp.assetDir, backup);
                throw;
            }
            finally { EditorUtility.ClearProgressBar(); }
        }

        // AssetDatabase.MoveAsset переносит ассеты; скрытые папки вроде Source~ досылаем сами, если они остались
        static void MoveLeftovers(string from, string to)
        {
            if (!Directory.Exists(from)) return;
            Directory.CreateDirectory(to);
            foreach (string dir in Directory.GetDirectories(from)) Directory.Move(dir, Path.Combine(to, Path.GetFileName(dir)));
            foreach (string file in Directory.GetFiles(from)) File.Move(file, Path.Combine(to, Path.GetFileName(file)));
            Directory.Delete(from);
        }

        static void DeleteFolder(string folder, List<string> report)
        {
            try
            {
                AssetDatabase.DeleteAsset(folder);
                if (Directory.Exists(folder)) Directory.Delete(folder, true);
                if (File.Exists(folder + ".meta")) File.Delete(folder + ".meta");
            }
            catch (Exception ex) { report.Add($"Old asset folder {folder} was not deleted: {ex.Message}"); }
        }

        static void RestoreFolder(string folder, string backup)
        {
            try
            {
                if (AssetDatabase.IsValidFolder(folder)) AssetDatabase.DeleteAsset(folder);
                if (Directory.Exists(folder)) Directory.Delete(folder, true);
                string error = AssetDatabase.MoveAsset(backup, folder);
                if (!string.IsNullOrEmpty(error)) throw new IOException(error);
                MoveLeftovers(backup, folder);
            }
            catch (Exception ex) { Debug.LogError($"ProtoLevel: move {backup} back to {folder} manually: {ex.Message}"); }
        }

        // Наблюдатель файлов Unity в Windows может кратковременно удерживать каталог.
        static void MoveSnapshot(string from, string to)
        {
            for (int attempt = 0; ; attempt++)
            {
                try { Directory.Move(from, to); return; }
                catch (IOException) when (attempt < 8) { System.Threading.Thread.Sleep(25 * (attempt + 1)); }
            }
        }

        const string RevisionFile = "revision.txt";
        string snapshot, terrainSnapshot, previousRevision, nextRevision;
        bool historyMissing;

        // Unity очищает Temp при выходе вместе с историей Undo. До этого сохраняем
        // прежнюю базу отдельно, чтобы Undo/Redo не требовали перезаписи ассетов.
        string HistoryPath(string revision)
        {
            string key = Fingerprint(assetDir, revision ?? "").Replace('/', '_').Replace('+', '-');
            return "Temp/ProtoLevelUndo/" + key;
        }

        string SnapshotForScene()
        {
            string current = assetDir + "/Source~";
            terrainSnapshot = current;
            if (!updating || migrating) return current;
            previousRevision = world.snapshotRevision;
            string marker = current + "/" + RevisionFile;
            string revision = File.Exists(marker) ? File.ReadAllText(marker) : "";
            if (revision == (world.snapshotRevision ?? "")) return current;
            string history = HistoryPath(previousRevision);
            string terrain = HistoryPath("terrain:" + world.terrainKey);
            if (File.Exists(history + "/" + BasesFile) && File.Exists(terrain + "/world.json") &&
                File.Exists(terrain + "/terrain-options.json"))
            {
                terrainSnapshot = terrain;
                return history;
            }
            // После перезапуска Temp пуст. У ассетов остаётся база на диске,
            // а у сущностей — поля imported*, восстановленные вместе со сценой.
            historyMissing = true;
            return current;
        }

        void LoadBases()
        {
            if (historyMissing) return;
            string file = snapshot + "/" + BasesFile;
            if (!File.Exists(file)) return;
            try
            {
                var data = JsonUtility.FromJson<BaseFile>(File.ReadAllText(file));
                sketchBases = new Dictionary<string, BaseEntity>();
                foreach (var r in data?.items ?? new List<BaseRow>())
                    if (!string.IsNullOrEmpty(r.id))
                        sketchBases[r.id] = new BaseEntity
                        {
                            shape = r.shape,
                            visual = r.visual,
                            data = r.data,
                            pose = new ProtoLevel.Planner.Pose { x = r.x, y = r.y, z = r.z, qx = r.qx, qy = r.qy, qz = r.qz, qw = r.qw }
                        };
            }
            catch (Exception ex)
            {
                // без базы планировщик сравнивает с imported*, как раньше
                sketchBases = null;
                Debug.LogWarning("ProtoLevel: " + file + " is unreadable, using imported state as base: " + ex.Message);
            }
        }

        static string BasesJson(Dictionary<string, BaseEntity> bases, IEnumerable<SourceEntity> order)
        {
            var file = new BaseFile();
            foreach (var s in order)
                if (bases.TryGetValue(s.id, out var b))
                    file.items.Add(new BaseRow
                    {
                        id = s.id, shape = b.shape, visual = b.visual, data = b.data,
                        x = b.pose.x, y = b.pose.y, z = b.pose.z, qx = b.pose.qx, qy = b.pose.qy, qz = b.pose.qz, qw = b.pose.qw
                    });
            return JsonUtility.ToJson(file);
        }

        bool BasesChanged()
        {
            string dir = snapshot, file = dir + "/" + BasesFile;
            return !historyMissing && Directory.Exists(dir) && (!File.Exists(file) || File.ReadAllText(file) != basesJson);
        }

        // Только база сущностей, без снимка эскиза и террейна: обновление без изменений сцены
        void SaveBases()
        {
            string file = snapshot + "/" + BasesFile, tmp = file + ".tmp";
            File.WriteAllText(tmp, basesJson);
            if (File.Exists(file)) File.Replace(tmp, file, null);
            else File.Move(tmp, file);
        }

        // Ревизии с одинаковым рельефом используют одну копию карт высот и слоёв.
        void ArchiveBaseline()
        {
            if (!updating || migrating || historyMissing || previous == null ||
                snapshot != assetDir + "/Source~" || !File.Exists(snapshot + "/" + BasesFile)) return;
            string terrain = HistoryPath("terrain:" + world.terrainKey);
            if (!File.Exists(terrain + "/terrain-options.json"))
            {
                Directory.CreateDirectory(terrain);
                foreach (var kv in previous.pkg.files)
                    if (kv.Key != "scatter.json") File.WriteAllBytes(Path.Combine(terrain, kv.Key), kv.Value);
                File.Copy(snapshot + "/terrain-options.json", terrain + "/terrain-options.json", true);
            }
            string history = HistoryPath(previousRevision);
            Directory.CreateDirectory(history);
            File.Copy(snapshot + "/" + BasesFile, history + "/" + BasesFile, true);
        }

        void SaveSnapshot()
        {
            string dest = assetDir + "/Source~", tmp = dest + "tmp" + Guid.NewGuid().ToString("N") + "~", backup = tmp + ".old~";
            Directory.CreateDirectory(tmp);
            try
            {
                File.WriteAllText(tmp + "/" + RevisionFile, nextRevision);
                foreach (var kv in pkg.files) File.WriteAllBytes(Path.Combine(tmp, kv.Key), kv.Value);
                File.WriteAllText(Path.Combine(tmp, BasesFile), basesJson);
                // При Keep нужна именно последняя применённая версия террейна.
                if (!terrainChanged && previous != null)
                {
                    Directory.CreateDirectory(tmp + "/Terrain");
                    foreach (var kv in previous.pkg.files) File.WriteAllBytes(tmp + "/Terrain/" + kv.Key, kv.Value);
                }
                File.WriteAllText(tmp + "/terrain-options.json", JsonUtility.ToJson(new ImportOptions
                {
                    paintRoads = terrainChanged ? opt.paintRoads : previous?.opt.paintRoads ?? false,
                    maxTileSize = terrainChanged ? opt.maxTileSize : previous?.opt.maxTileSize ?? 0
                }));
                if (Directory.Exists(dest)) MoveSnapshot(dest, backup);
                try { MoveSnapshot(tmp, dest); }
                catch
                {
                    if (Directory.Exists(backup)) MoveSnapshot(backup, dest);
                    throw;
                }
            }
            finally
            {
                foreach (string dir in new[] { tmp, backup })
                    if (Directory.Exists(dir) && Directory.Exists(dest))
                        try { Directory.Delete(dir, true); } catch (IOException ex) { Debug.LogWarning(ex.Message); }
            }
        }
    }
}
