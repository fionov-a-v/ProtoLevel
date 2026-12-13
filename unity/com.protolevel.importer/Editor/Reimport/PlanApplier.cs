using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using UnityEditor;
using UnityEngine;
using ProtoLevel.Planner;
using Object = UnityEngine.Object;
using Row = System.Collections.Generic.Dictionary<string, object>;

namespace ProtoLevel.Importer
{
    public partial class ProtoLevelImporter
    {
        string UndoName => "ProtoLevel Update " + pkg.Name;
        bool creating;
        int previousChildren;
        static T Data<T>(GameObject go) where T : Component
        {
            var c = go.GetComponent<T>();
            if (!c) return Undo.AddComponent<T>(go);
            Undo.RegisterCompleteObjectUndo(c, "ProtoLevel data");
            return c;
        }

        T Generated<T>(GameObject go) where T : Component
        {
            var c = Undo.AddComponent<T>(go);
            if (!c) throw new InvalidOperationException("Cannot add " + typeof(T).Name + " to " + go.name);
            go.GetComponent<ProtoLevelEntity>().generated.Add(c);
            return c;
        }

        Transform Group(Transform parent, string name, string key = null)
        {
            key ??= name.ToLowerInvariant();
            if (!dirs.TryGetValue(key, out var t))
            {
                t = new GameObject(name).transform;
                t.SetParent(parent, false);
                var marker = t.gameObject.AddComponent<ProtoLevelFolder>();
                marker.key = key;
                marker.importedName = name;
                dirs.Add(key, t);
                Undo.RegisterCreatedObjectUndo(t.gameObject, UndoName);
            }
            else
            {
                var f = t.GetComponent<ProtoLevelFolder>();
                if (f.importedName != name && f.importedName == t.name)
                {
                    Undo.RecordObjects(new Object[] { f, t.gameObject }, UndoName);
                    t.name = f.importedName = name;
                }
            }
            return t;
        }

        Transform Expected(SourceEntity s, string kind)
        {
            if (s.parent.StartsWith("group:")) return GroupRoot(s.parent.Substring(6));
            if (s.type == "Object") return Group(Group(rootT, "Objects"), KindTitle(kind), s.parent);
            return Group(rootT, s.type + "s");
        }

        void MigrateFolders()
        {
            void Mark(Transform t, string key)
            {
                if (dirs.ContainsKey(key)) return;
                var m = Undo.AddComponent<ProtoLevelFolder>(t.gameObject);
                m.key = key;
                m.importedName = t.name;
                dirs[key] = t;
            }
            foreach (var t in Children(rootT))
            {
                if (!new[] { "Objects", "Walls", "Zones", "Paths", "Notes", "Terrain", "Scatter", "Groups" }.Contains(t.name)) continue;
                Mark(t, t.name.ToLowerInvariant());
                foreach (var c in Children(t))
                {
                    if (t.name == "Groups" && c.TryGetComponent<ProtoLevelGroup>(out var g)) Mark(c, "group:" + g.id);
                    if (t.name == "Objects")
                    {
                        var e = Children(c).Select(x => x.GetComponent<ProtoLevelEntity>()).FirstOrDefault(x => x);
                        if (e && KindTitle(e.kind) == c.name) Mark(c, "objects/" + e.kind);
                    }
                    if (t.name == "Scatter")
                    {
                        Mark(c, "scatter/" + c.name);
                        foreach (var h in Children(c))
                            if (h.name == c.name && h.childCount == 1 && PrefabUtility.IsPartOfPrefabInstance(h.GetChild(0)) &&
                                !h.GetComponent<ProtoLevelGenerated>()) Undo.AddComponent<ProtoLevelGenerated>(h.gameObject);
                    }
                }
            }
        }

        void Migrate(ProtoLevelEntity e, Row d)
        {
            e.importedName = e.name;
            e.importedParent = e.transform.parent;
            // п. 8.2 ТЗ: при Keep Unity база — текущая поза; при Sketch wins её перезапишет применённая поза
            e.importedPosition = e.transform.position;
            e.importedRotation = e.transform.rotation;
            foreach (var t in Children(e.transform))
                if (t.name == "Blockout" || t.name == "Model" || t.name == "Light" ||
                    (t.name.StartsWith("Trigger_") && int.TryParse(t.name.Substring(8), out _)))
                {
                    if (!t.GetComponent<ProtoLevelGenerated>()) Undo.AddComponent<ProtoLevelGenerated>(t.gameObject);
                    e.generated.Add(t.gameObject);
                }
            presets.TryGetValue(e.preset ?? "", out var pi);
            var size = d.Vec3("size", pi?.size ?? Vector3.one);
            var center = Vector3.up * size.y / 2;
            foreach (var c in e.GetComponents<Component>())
            {
                bool own = (e.type == ProtoLevelEntityType.Wall && c is MeshCollider) ||
                    ((e.type == ProtoLevelEntityType.Wall || e.type == ProtoLevelEntityType.Path) && (c is MeshFilter || c is MeshRenderer)) ||
                    (e.type == ProtoLevelEntityType.Zone && c is Rigidbody);
                if (e.type == ProtoLevelEntityType.Object && e.transform.Find("Model"))
                {
                    bool round = new[] { "tree", "pine", "lamp" }.Contains(pi?.shape);
                    if (round && c is CapsuleCollider cap && cap.center == center && Mathf.Approximately(cap.height, size.y)
                        && Mathf.Approximately(cap.radius, Mathf.Max(0.15f, Mathf.Min(size.x, size.z) * 0.07f))) own = true;
                    if (!round && c is BoxCollider box && box.center == center && box.size == size) own = true;
                }
                if (own) e.generated.Add(c);
            }
        }

        static int Depth(Transform t)
        {
            int depth = 0;
            for (; t; t = t.parent) depth++;
            return depth;
        }

        bool KeepLine(ProtoLevelEntity e) => steps[e.id].keepLine;

        bool Begin(Row d, string kind, out GameObject go, out ProtoLevelEntity e, out bool visual)
        {
            go = null;
            e = null;
            visual = false;
            string id = d.Str("id");
            if (!steps.TryGetValue(id, out var a) || !a.Writes) return false;
            var s = source[id];
            creating = a.kind == Operation.Create;
            bool Has(Change flag) => creating || (a.changes & flag) != 0;
            if (creating)
            {
                go = new GameObject(s.name);
                go.transform.SetParent(Expected(s, kind), false);
                e = go.AddComponent<ProtoLevelEntity>();
                e.id = id;
                e.type = (ProtoLevelEntityType)Enum.Parse(typeof(ProtoLevelEntityType), s.type);
                Undo.RegisterCreatedObjectUndo(go, UndoName);
            }
            else
            {
                e = links[a.scene];
                go = e.gameObject;
                Undo.RegisterCompleteObjectUndo(new Object[] { go, e, go.transform }, UndoName);
                if (!e.owner) Migrate(e, d);
                if (e.disabledByImporter) go.SetActive(true);
                if (Has(Change.Parent))
                {
                    var scale = go.transform.localScale;
                    Undo.SetTransformParent(go.transform, Expected(s, kind), UndoName);
                    go.transform.localScale = scale;
                }
            }
            byId[id] = e;
            e.owner = world;
            e.disabledByImporter = false;
            if (Has(Change.Name)) go.name = e.importedName = s.name;
            if (Has(Change.Parent)) e.importedParent = go.transform.parent;
            if (Has(Change.Pose | Change.Shape))
            {
                go.transform.SetPositionAndRotation(Position(s.pose), Rotation(s.pose));
                // база «двигали ли в Unity» — поза, которую выставил импортёр; не двигал (Keep transform,
                // конфликт за Unity) — база прежняя
                e.importedPosition = Position(s.pose);
                e.importedRotation = Rotation(s.pose);
            }
            if (!KeepLine(e)) e.importedShape = s.shape;
            e.importedData = s.data;
            e.kind = kind;
            e.displayName = d.Str("name");
            e.tags = d.Strings("tags");
            e.refs = d.Strings("refs");
            e.note = d.Str("note");
            e.group = d.Str("group");
            if (e.type != ProtoLevelEntityType.Object) e.preset = "";
            visual = Has(Change.Visual);
            if (visual)
            {
                var owned = e.generated;
                foreach (var child in Children(go.transform).Where(t => t.GetComponent<ProtoLevelGenerated>() ||
                    owned.Contains(t.gameObject)).ToArray())
                {
                    if (!migrating || child.name != "Blockout")
                        foreach (var user in NestedUser(child).ToArray()) Undo.SetTransformParent(user, go.transform, UndoName);
                    Undo.DestroyObjectImmediate(child.gameObject);
                }
                foreach (var component in e.generated.OfType<Component>().Reverse())
                    if (component && component.gameObject == go && !(component is Transform)) Undo.DestroyObjectImmediate(component);
                e.generated.Clear();
                previousChildren = go.transform.childCount;
                e.visualKey = s.visual;
            }
            return true;
        }

        void Finish(ProtoLevelEntity e, bool mark)
        {
            int index = 0;
            if (mark && creating) e.gameObject.isStatic = true;
            foreach (var t in Children(e.transform).Skip(previousChildren).ToArray())
            {
                foreach (var part in t.GetComponentsInChildren<Transform>(true))
                    if (!PrefabUtility.IsPartOfPrefabInstance(part)) part.gameObject.AddComponent<ProtoLevelGenerated>();
                if (mark) SetStaticRecursive(t.gameObject);
                t.SetSiblingIndex(index++);
                e.generated.Add(t.gameObject);
                Undo.RegisterCreatedObjectUndo(t.gameObject, UndoName);
            }
        }

        void Apply()
        {
            if (!updating)
            {
                rootT = new GameObject("ProtoLevel · " + pkg.Name).transform;
                world = rootT.gameObject.AddComponent<ProtoLevelWorld>();
                Undo.RegisterCreatedObjectUndo(world.gameObject, UndoName);
            }
            Undo.RegisterCompleteObjectUndo(world, UndoName);
            if (migrating) MigrateFolders();
            if (!hf.exact && terrainChanged) report.Add("Terrain built from the coarse overview grid.");
            foreach (var key in dirs.Keys.Where(k => k.StartsWith("group:")).ToList())
                if (groupDefs.ContainsKey(key.Substring(6))) GroupRoot(key.Substring(6));
            EnsureFolder(assetDir);
            litShader = FindLitShader();
            LoadMeshes();
            ApplyTerrain();
            Progress("Objects", 0.5f);
            if (opt.objects) BuildObjects(rootT);
            Progress("Walls, zones and paths", 0.75f);
            if (opt.walls) BuildWalls(rootT);
            if (opt.zones) BuildZones(rootT);
            if (opt.paths) BuildPaths(rootT);
            if (opt.notes) BuildNotes(rootT);
            foreach (var a in steps.Values.Where(a => a.type == "Note" && a.Writes))
            {
                var note = byId[a.id].GetComponent<ProtoLevelNote>();
                byId.TryGetValue(note.attachedTo ?? "", out note.target);
            }
            foreach (var a in plan.actions.Where(a => a.kind == Operation.Remove || a.kind == Operation.Disable))
            {
                var e = links[a.scene];
                if (!e) continue;
                if (a.kind == Operation.Remove) Undo.DestroyObjectImmediate(e.gameObject);
                else
                {
                    Undo.RecordObjects(new Object[] { e, e.gameObject }, UndoName);
                    e.gameObject.SetActive(false);
                    e.disabledByImporter = true;
                    if (steps.ContainsKey(a.id)) e.retired = true;
                }
            }
            foreach (var a in plan.actions.Where(a => a.retire))
            {
                Undo.RecordObject(links[a.scene], UndoName);
                links[a.scene].retired = true;
            }
            // вложенные папки раньше родительских, чтобы опустевший родитель тоже ушёл
            foreach (var kv in dirs.Where(x => x.Value).OrderByDescending(x => Depth(x.Value)).ToList())
            {
                var t = kv.Value;
                if (!t || t.childCount != 0 || disabled.Any(x => kv.Key.StartsWith(x.ToLowerInvariant() + "s")) ||
                    (!scatterChanged && kv.Key.StartsWith("scatter")) || (!terrainChanged && kv.Key == "terrain")) continue;
                if (t.GetComponents<Component>().All(c => c is Transform || c is ProtoLevelFolder || c is ProtoLevelGroup))
                    Undo.DestroyObjectImmediate(t.gameObject);
            }
            Progress("Saving assets", 0.95f);
            SaveMeshes();
            // Регистрация созданных объектов завершает текущие записи Undo.
            // Метаданные и ревизию записываем вместе после изменений иерархии.
            Undo.RegisterCompleteObjectUndo(world, UndoName);
            world.snapshotRevision = nextRevision;
            world.worldName = pkg.Name;
            world.assetFolder = assetDir;
            world.sourceFile = pkg.sourcePath;
            world.importedAt = DateTime.Now.ToString("yyyy-MM-dd HH:mm");
            world.importerVersion = Version;
            world.boundsMin = new Vector2(hf.minX, hf.minZ);
            world.boundsMax = new Vector2(hf.MaxX, hf.MaxZ);
            world.maxHeight = hf.maxHeight;
            var settings = JsonUtility.FromJson<ImportOptions>(JsonUtility.ToJson(opt));
            settings.mapPath = AssetDatabase.GetAssetPath(opt.prefabMap);
            settings.mapGuid = GuidOf(opt.prefabMap);
            settings.prefabMap = null;
            world.lastOptionsJson = JsonUtility.ToJson(settings);
            world.Rebuild();
            if (missingPrefabs.Count > 0) report.Add("Missing prefabs: " + string.Join(", ", missingPrefabs));
        }

        ProtoLevelMeshBundle bundle;
        readonly Dictionary<string, Mesh> meshes = new Dictionary<string, Mesh>();
        readonly HashSet<Mesh> usedAtStart = new HashSet<Mesh>();
        HashSet<Mesh> externalMeshes;

        // Обход мешей всех открытых сцен (мир может быть открыт вместе с другими сценами)
        static void ForEachMesh(Action<Component, Mesh> visit)
        {
            for (int i = 0; i < UnityEngine.SceneManagement.SceneManager.sceneCount; i++)
            {
                var scene = UnityEngine.SceneManagement.SceneManager.GetSceneAt(i);
                if (!scene.isLoaded) continue;
                foreach (var root in scene.GetRootGameObjects())
                {
                    foreach (var f in root.GetComponentsInChildren<MeshFilter>(true)) visit(f, f.sharedMesh);
                    foreach (var c in root.GetComponentsInChildren<MeshCollider>(true)) visit(c, c.sharedMesh);
                    foreach (var r in root.GetComponentsInChildren<SkinnedMeshRenderer>(true)) visit(r, r.sharedMesh);
                }
            }
        }

        void LoadMeshes()
        {
            bundle = AssetDatabase.LoadAssetAtPath<ProtoLevelMeshBundle>(assetDir + "/Meshes.asset");
            if (!bundle) return;
            foreach (var m in bundle.meshes) if (m) meshes[m.name] = m;
            // После Ctrl+D или Detach меш может остаться у локальной копии.
            // Её геометрию нельзя менять при обновлении основного объекта.
            ForEachMesh((component, mesh) =>
            {
                if (!mesh) return;
                usedAtStart.Add(mesh);
                ProtectMesh(component, mesh);
            });
        }

        readonly HashSet<Mesh> protectedMeshes = new HashSet<Mesh>();
        void ProtectMesh(Component component, Mesh mesh)
        {
            if (!meshes.TryGetValue(mesh.name, out var own) || own != mesh || mesh.name.StartsWith("unit_")) return;
            var owner = component.GetComponentInParent<ProtoLevelEntity>(true);
            if (!owner || !steps.TryGetValue(owner.id, out var step) || step.scene == null ||
                links[step.scene] != owner || (step.changes & Change.Visual) == 0) protectedMeshes.Add(mesh);
        }

        /// <summary>
        /// Меши мира, на которые ссылаются префабы и сцены, не открытые сейчас: менять и удалять их нельзя,
        /// иначе сломается чужой ассет (например, префаб, сделанный из стены).
        /// </summary>
        HashSet<Mesh> ExternalMeshes()
        {
            if (externalMeshes != null) return externalMeshes;
            externalMeshes = new HashSet<Mesh>();
            string bundlePath = bundle ? AssetDatabase.GetAssetPath(bundle) : "";
            if (string.IsNullOrEmpty(bundlePath)) return externalMeshes;
            string guid = AssetDatabase.AssetPathToGUID(bundlePath);
            var byLocalId = new Dictionary<long, Mesh>();
            foreach (var m in meshes.Values)
                if (m && AssetDatabase.TryGetGUIDAndLocalFileIdentifier(m, out string g, out long local) && g == guid) byLocalId[local] = m;
            // открытые сцены уже учтены по объектам в памяти; их файлы на диске могут быть устаревшими
            var open = new HashSet<string>();
            for (int i = 0; i < UnityEngine.SceneManagement.SceneManager.sceneCount; i++)
                open.Add(UnityEngine.SceneManagement.SceneManager.GetSceneAt(i).path);
            var reference = new Regex(@"fileID: (-?\d+), guid: " + guid);
            foreach (string path in AssetDatabase.GetAllAssetPaths())
            {
                if (!path.StartsWith("Assets/", StringComparison.Ordinal) || open.Contains(path) ||
                    !(path.EndsWith(".prefab", StringComparison.OrdinalIgnoreCase) || path.EndsWith(".unity", StringComparison.OrdinalIgnoreCase)) ||
                    Array.IndexOf(AssetDatabase.GetDependencies(path, false), bundlePath) < 0) continue;
                string text = File.ReadAllText(path);
                if (!text.StartsWith("%YAML", StringComparison.Ordinal))
                {
                    // двоичная сериализация: какие именно меши заняты, не узнать — бережём все
                    externalMeshes.UnionWith(byLocalId.Values);
                    break;
                }
                foreach (Match match in reference.Matches(text))
                    if (long.TryParse(match.Groups[1].Value, out long id) && byLocalId.TryGetValue(id, out var mesh))
                        externalMeshes.Add(mesh);
            }
            return externalMeshes;
        }

        static Mesh Overwrite(Mesh old, Mesh fresh)
        {
            old.Clear();
            EditorUtility.CopySerialized(fresh, old);
            Object.DestroyImmediate(fresh);
            EditorUtility.SetDirty(old);
            return old;
        }

        Mesh Keep(Mesh mesh, string name = null)
        {
            if (name != null) mesh.name = name;
            if (meshes.TryGetValue(mesh.name, out var old))
            {
                if (name != null)
                {
                    Object.DestroyImmediate(mesh);
                    return old;
                }
                if (!protectedMeshes.Contains(old) && !ExternalMeshes().Contains(old)) return Overwrite(old, mesh);
                old.name = "local_" + Guid.NewGuid().ToString("N");
                meshes.Add(old.name, old);
                EditorUtility.SetDirty(old);
            }
            generatedMeshes.Add(mesh);
            return meshes[mesh.name] = mesh;
        }

        void SaveMeshes()
        {
            if (!bundle && generatedMeshes.Count == 0) return;
            if (!bundle)
            {
                bundle = ScriptableObject.CreateInstance<ProtoLevelMeshBundle>();
                AssetDatabase.CreateAsset(bundle, assetDir + "/Meshes.asset");
            }
            foreach (var m in generatedMeshes) AssetDatabase.AddObjectToAsset(m, bundle);
            var used = new HashSet<Mesh>();
            ForEachMesh((component, mesh) => used.Add(mesh));
            // Удаляем только давний мусор: меш, ставший ненужным в этом обновлении (удалённая стена),
            // вернёт Ctrl+Z, и объекту он понадобится. Такой меш уйдёт при следующем обновлении.
            var garbage = meshes.Where(kv => !used.Contains(kv.Value) && !usedAtStart.Contains(kv.Value)).ToList();
            if (garbage.Count > 0)
            {
                var external = ExternalMeshes();
                foreach (var kv in garbage)
                    if (!external.Contains(kv.Value))
                    {
                        meshes.Remove(kv.Key);
                        Object.DestroyImmediate(kv.Value, true);
                    }
            }
            if (!bundle.meshes.SequenceEqual(meshes.Values))
            {
                bundle.meshes = meshes.Values.ToArray();
                EditorUtility.SetDirty(bundle);
            }
        }
    }
}
