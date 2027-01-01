using System;
using Pose = ProtoLevel.Planner.Pose;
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
        internal const string Version = "0.5.1";
        ProtoLevelWorld world;
        bool updating, migrating;
        ReimportPlan plan;
        readonly Dictionary<string, SourceEntity> source = new Dictionary<string, SourceEntity>();
        readonly Dictionary<SceneEntity, ProtoLevelEntity> links = new Dictionary<SceneEntity, ProtoLevelEntity>();
        readonly Dictionary<string, Transform> dirs = new Dictionary<string, Transform>();
        readonly Dictionary<string, Step> steps = new Dictionary<string, Step>();
        readonly Dictionary<string, Row> rows = new Dictionary<string, Row>();
        readonly HashSet<string> disabled = new HashSet<string>();

        static Pose At(Vector3 p, Quaternion q) => new Pose
        { x = p.x, y = p.y, z = p.z, qx = q.x, qy = q.y, qz = q.z, qw = q.w };
        static Vector3 Position(Pose p) => new Vector3(p.x, p.y, p.z);
        static Quaternion Rotation(Pose p) => new Quaternion(p.qx, p.qy, p.qz, p.qw);

        // Длина каждого поля исключает коллизии разделителей в пользовательских строках.
        static string Key(params object[] values)
        {
            var b = new System.Text.StringBuilder();
            void Add(object x)
            {
                if (x is Row row)
                {
                    b.Append('{');
                    foreach (var k in row.Keys.OrderBy(k => k, StringComparer.Ordinal)) { Add(k); Add(row[k]); }
                    b.Append('}');
                }
                else if (!(x is string) && x is System.Collections.IEnumerable list)
                {
                    b.Append('[');
                    foreach (var item in list) Add(item);
                    b.Append(']');
                }
                else
                {
                    string s = x is Vector3 v ? v.ToString("R", System.Globalization.CultureInfo.InvariantCulture)
                        : x is Color c ? ColorUtility.ToHtmlStringRGBA(c)
                        : Convert.ToString(x, System.Globalization.CultureInfo.InvariantCulture) ?? "";
                    b.Append(s.Length).Append(':').Append(s);
                }
            }
            Add(values);
            return b.ToString();
        }

        static string GuidOf(Object o) => o ? AssetDatabase.AssetPathToGUID(AssetDatabase.GetAssetPath(o)) : "";
        static string Digest(byte[] bytes)
        {
            using (var h = System.Security.Cryptography.SHA256.Create())
                return Convert.ToBase64String(h.ComputeHash(bytes ?? Array.Empty<byte>()));
        }
        static string Fingerprint(params object[] fields) => Digest(System.Text.Encoding.UTF8.GetBytes(Key(fields)));

        string ObjectKey(Row d, string id, string preset, Shapes.PresetInfo pi, string kind)
        {
            var direct = LoadPrefab(d.Str("prefab"), d.Str("prefabGuid"));
            var rule = opt.prefabMap ? opt.prefabMap.Find(preset, d.Strings("tags")) : null;
            string model = Key(pi?.shape, pi?.color);
            if (direct) model = Key(d.Str("prefab"), GuidOf(direct));
            else if (rule != null)
            {
                var pf = rule.prefabs[Hash(id) % (uint)rule.prefabs.Length];
                if (!pf) pf = Array.Find(rule.prefabs, x => x);
                model = Key(GuidOf(pf), rule.fit, rule.randomYaw, rule.keepBlockoutCollider, pi?.shape);
            }
            return Key(preset, kind, d.Vec3("size", pi?.size ?? Vector3.one), model);
        }

        SourceEntity Describe(Row d, string type)
        {
            string id = d.Str("id"), gid = d.Str("group");
            string preset = type == "Object" ? d.Str("preset", "block") : "";
            presets.TryGetValue(preset, out var pi);
            string kind = type == "Wall" ? d.Str("type", "wall") : type == "Note" ? "note" :
                d.Str("kind", type == "Zone" ? "area" : type == "Path" ? "route" : pi?.kind ?? "prop");
            var s = new SourceEntity
            {
                id = id,
                type = type,
                name = type == "Note" ? id : Label(id, d.Str("name")),
                parent = gid != "" ? "group:" + gid : type == "Object" ? "objects/" + kind : type.ToLowerInvariant() + "s",
                data = Key(kind, preset, d.Str("name"), gid, d.Strings("tags"), d.Strings("refs"),
                    type == "Note" ? d.Str("text") : d.Str("note"), d.Str("attachedTo"))
            };
            var pos = d.Vec3("pos", Vector3.zero);
            var rot = Quaternion.identity;
            string visual = "";
            if (type == "Object")
            {
                if (opt.snapObjectsToTerrain) pos.y = Ground(pos.x, pos.z);
                rot = Quaternion.Euler(0, d.Num("rotY"), 0);
                visual = ObjectKey(d, id, preset, pi, kind);
            }
            else if (type != "Note")
            {
                s.line = true;
                var pts = d.Points2(type == "Zone" ? "polygon" : "points");
                if (pts.Count < (type == "Zone" ? 3 : 2)) throw new InvalidDataException("Invalid geometry: " + id);
                Vector2 c = type == "Zone" ? pts.Aggregate(Vector2.zero, (a, b) => a + b) / pts.Count : pts[0];
                pos = new Vector3(c.x, Ground(c.x, c.y), c.y);
                var samples = pts.Select(p => Ground(p.x, p.y)).ToList();
                bool closed = d.Bool("closed");
                // края полосы пути — по ширине в этом месте (у реки она меняется от точки к точке)
                var ws = type == "Path" ? RiverWidths(d, kind, pts.Count) : null;
                if (type != "Zone")
                {
                    float ext = type == "Wall" ? d.Num("thickness", 0.5f) / 2 : 0;
                    var line = new List<Vector2>();
                    var lw = new List<float>();
                    for (int j = 0; j < pts.Count - (closed ? 0 : 1); j++)
                    {
                        Vector2 a = pts[j], b = pts[(j + 1) % pts.Count], dir = (b - a).normalized;
                        float length = Vector2.Distance(a, b) + 2 * ext;
                        int n = Mathf.Max(1, Mathf.CeilToInt(length / (type == "Wall" ? 1.5f : 1)));
                        for (int k = 0; k <= n; k++)
                        {
                            var p = a - dir * ext + dir * (length * k / n);
                            if (type == "Wall") samples.Add(Ground(p.x, p.y));
                            else if (k < n) { line.Add(Vector2.Lerp(a, b, (float)k / n)); lw.Add(WidthOn(ws, d.Num("width"), j, (float)k / n)); }
                        }
                    }
                    if (type == "Path")
                    {
                        line.Add(closed ? pts[0] : pts.Last());
                        lw.Add(ws != null ? ws[closed ? 0 : pts.Count - 1] : d.Num("width"));
                        for (int j = 0; j < line.Count; j++)
                        {
                            var a = line[j == 0 ? (closed ? line.Count - 2 : 0) : j - 1];
                            var b = line[j == line.Count - 1 ? (closed ? 1 : j) : j + 1];
                            var dir = (b - a).normalized;
                            var delta = new Vector2(-dir.y, dir.x) * lw[j] / 2;
                            foreach (var p in new[] { line[j], line[j] + delta, line[j] - delta }) samples.Add(Ground(p.x, p.y));
                        }
                    }
                }
                s.shape = Fingerprint(kind, d.Get("points"), d.Get("polygon"), closed, d.Get("height"), d.Get("thickness"),
                    d.Get("surface"), d.Get("width"), d.Bool("carved"), samples, pos);
                // у реки с шириной по точкам или притока — и они: полоса притока обрезается у берега главной реки,
                // её линия — тоже форма (у прочих путей, стен и зон отпечаток прежний)
                string joins = type == "Path" && kind == "river" ? d.Str("joins") : "";
                if (type == "Path" && kind == "river" && (ws != null || joins != ""))
                {
                    var main = joins == "" || joins == id ? null : pkg.json.Arr("paths").OfType<Row>()
                        .FirstOrDefault(r => r.Str("id") == joins && r.Str("kind") == "river");
                    s.shape = Fingerprint(s.shape, d.Get("widths"), joins,
                        main?.Get("points"), main?.Get("widths"), main?.Get("width"), main?.Bool("closed"));
                }
                if (type == "Path" && kind == "road" && d.Get("heights") != null)
                    s.shape = Fingerprint(s.shape, d.Get("heights"));
                visual = Key(s.shape, type == "Zone" && opt.zoneTriggers, type == "Path" && opt.roadMeshes, type == "Path" && opt.riverMeshes);
            }
            s.visual = Fingerprint(type, visual, opt.markStatic);
            s.pose = At(pos, rot);
            return s;
        }

        static IEnumerable<Transform> Children(Transform t) => t.Cast<Transform>();
        static bool UserContent(ProtoLevelEntity e)
        {
            if (e.GetComponents<Component>().Any(c => !(c is Transform || c is ProtoLevelEntity ||
                c is ProtoLevelWall || c is ProtoLevelZone || c is ProtoLevelPath || c is ProtoLevelNote) &&
                (!c || !e.generated.Contains(c)))) return true;
            var z = e.GetComponent<ProtoLevelZone>();
            if (z && (z.filterTag != "Player" || z.onEnter.GetPersistentEventCount() + z.onExit.GetPersistentEventCount() > 0)) return true;
            return Children(e.transform).Any(t => !t.GetComponent<ProtoLevelGenerated>() && !e.generated.Contains(t.gameObject)
                || NestedUser(t).Any());
        }

        static IEnumerable<Transform> NestedUser(Transform root)
        {
            foreach (var t in Children(root))
            {
                if (!t.GetComponent<ProtoLevelGenerated>() && !PrefabUtility.IsPartOfPrefabInstance(t))
                    yield return t;
                else foreach (var child in NestedUser(t)) yield return child;
            }
        }

        bool LineDataChanged(ProtoLevelEntity e, Row d, SourceEntity s)
        {
            if (e.type == ProtoLevelEntityType.Zone)
            {
                var zone = e.GetComponent<ProtoLevelZone>();
                var poly = d.Points2("polygon");
                var center = poly.Aggregate(Vector2.zero, (a, b) => a + b) / poly.Count;
                return !zone || zone.kind != d.Str("kind", "area") ||
                    !zone.polygon.SequenceEqual(poly.Select(p => p - center));
            }
            var origin = Position(s.pose);
            var vertices = d.Points2("points");
            var heights = RoadHeights(d, vertices.Count);
            var points = vertices.Select((p, i) => new Vector3(p.x, PathY(p, heights, i), p.y) - origin);
            if (e.type == ProtoLevelEntityType.Wall)
            {
                var w = e.GetComponent<ProtoLevelWall>();
                return !w || w.type != d.Str("type", "wall") || w.closed != d.Bool("closed") ||
                    w.height != d.Num("height", 3.5f) || w.thickness != d.Num("thickness", 0.5f) || !w.points.SequenceEqual(points);
            }
            var path = e.GetComponent<ProtoLevelPath>();
            var widths = d.Widths("widths", d.Points2("points").Count);
            return !path || path.kind != d.Str("kind", "route") || path.width != d.Num("width") ||
                !(path.widths ?? new float[0]).SequenceEqual(widths) || (path.joins ?? "") != d.Str("joins") ||
                path.closed != d.Bool("closed") || (path.surface ?? "") != (path.kind == "road" ? d.Str("surface", "dirt") : "") ||
                !path.points.SequenceEqual(points);
        }

        SceneEntity ReadEntity(ProtoLevelEntity e)
        {
            var t = e.transform;
            var note = e.GetComponent<ProtoLevelNote>();
            bool legacy = !e.owner;
            var state = new SceneEntity
            {
                id = e.id,
                type = e.type.ToString(),
                name = e.name,
                protection = (Protection)e.lockMode,
                pose = At(t.position, t.rotation),
                visual = e.visualKey,
                data = Key(e.kind, e.preset, e.displayName, e.group, e.tags, e.refs, e.note, note?.attachedTo),
                dataDirty = e.disabledByImporter || (note && note.text != e.note),
                parent = t.parent ? t.parent.GetComponent<ProtoLevelFolder>()?.key : null,
                movedParent = !t.IsChildOf(rootT) || (!legacy && t.parent != e.importedParent),
                missing = e.generated.Any(x => !x),
                prefab = PrefabUtility.IsPartOfPrefabInstance(e),
                disabled = !e.gameObject.activeSelf,
                sketchBase = sketchBases != null && sketchBases.TryGetValue(e.id, out var known) ? known : null,
                imported = new BaseEntity
                {
                    name = legacy ? e.name : e.importedName,
                    data = e.importedData,
                    pose = legacy ? At(t.position, t.rotation) : At(e.importedPosition, e.importedRotation),
                    shape = e.importedShape
                }
            };
            for (var a = t.parent; a && a != rootT; a = a.parent)
                if (a.GetComponent<ProtoLevelEntity>()?.lockMode == ProtoLevelLock.DontTouch) state.protection = Protection.DontTouch;
            if (!source.TryGetValue(e.id, out var s) || s.type != state.type) state.userContent = UserContent(e) || legacy || state.prefab;
            else if (s.line && s.shape == e.importedShape) state.dataDirty |= LineDataChanged(e, rows[e.id], s);
            links[state] = e;
            return state;
        }

        void Prepare(ProtoLevelWorld target)
        {
            world = target;
            updating = target != null;
            migrating = updating && string.IsNullOrEmpty(world.importerVersion);
            if (updating)
            {
                rootT = world.transform;
                assetDir = FolderFor(world, opt);
                foreach (var f in world.GetComponentsInChildren<ProtoLevelFolder>(true))
                    if (!string.IsNullOrEmpty(f.key) && f.GetComponentInParent<ProtoLevelWorld>(true) == world)
                        dirs[f.key] = f.transform;
            }
            ValidateFolder(assetDir);
            snapshot = SnapshotForScene();
            foreach (var gd in pkg.json.Arr("groups").OfType<Row>()) groupDefs[gd.Str("id")] = gd;
            var options = new PlannerOptions
            {
                useSketch = opt.conflict == ConflictMode.UseSketch,
                migration = migrating,
                sketchWins = opt.migrationSketchWins == true,
                removal = opt.removal,
                disabled = disabled
            };
            var input = new List<SourceEntity>();
            void Section(string type, bool enabled)
            {
                if (!enabled) disabled.Add(type);
                foreach (var d in pkg.json.Arr(type.ToLowerInvariant() + "s").OfType<Row>())
                {
                    var s = enabled ? Describe(d, type) : new SourceEntity { id = d.Str("id"), type = type };
                    if (s.id == "" || source.ContainsKey(s.id)) throw new InvalidDataException("Missing or duplicate id: " + s.id);
                    source.Add(s.id, s);
                    rows.Add(s.id, d);
                    input.Add(s);
                }
            }
            Section("Object", opt.objects);
            Section("Wall", opt.walls);
            Section("Zone", opt.zones);
            Section("Path", opt.paths);
            Section("Note", opt.notes);
            if (updating && !migrating) LoadBases();
            var scene = new List<SceneEntity>();
            if (updating)
                foreach (var root in world.gameObject.scene.GetRootGameObjects())
                    foreach (var e in root.GetComponentsInChildren<ProtoLevelEntity>(true))
                        if (!e.retired && !string.IsNullOrEmpty(e.id) && (e.owner == world || (!e.owner && e.GetComponentInParent<ProtoLevelWorld>(true) == world)))
                        {
                            scene.Add(ReadEntity(e));
                            byId[e.id] = e;
                        }
            plan = ReimportPlanner.Build(input, scene, options);
            if (historyMissing)
                plan.warnings.Add("Undo history unavailable. Using scene values for entities and Source~ for terrain.");
            basesJson = BasesJson(ReimportPlanner.NextBases(sketchBases, input, plan), input);
            foreach (var a in plan.actions)
            {
                if (a.scene != null && a.kind != Operation.Keep) byId[a.id] = links[a.scene];
                if (a.kind == Operation.Create || a.kind == Operation.Update) steps[a.id] = a;
            }
            foreach (var a in steps.Values.Where(a => a.type == "Note" && a.scene != null))
            {
                string id = rows[a.id].Str("attachedTo");
                var n = links[a.scene].GetComponent<ProtoLevelNote>();
                byId.TryGetValue(id, out var linked);
                if (!n || n.target != linked || (steps.TryGetValue(id, out var other) && other.kind == Operation.Create))
                    a.changes |= Change.Data;
            }
            if (!updating || migrating || world.worldName != pkg.Name || world.sourceFile != pkg.sourcePath)
                plan.extra.Add(migrating ? "Migrate world from 0.3.0" : "Import world metadata");
            foreach (var kv in dirs.Where(x => x.Key.StartsWith("group:")))
            {
                var g = kv.Value.GetComponent<ProtoLevelGroup>();
                if (!groupDefs.TryGetValue(kv.Key.Substring(6), out var d))
                {
                    if (kv.Value.childCount > 0 || kv.Value.GetComponents<Component>().Any(c => !(c is Transform || c is ProtoLevelFolder || c is ProtoLevelGroup))) plan.warnings.Add("Removed group still contains objects: " + kv.Value.name);
                    else plan.extra.Add("Remove empty group " + kv.Value.name);
                }
                else if (!g || g.displayName != d.Str("name", g.id) || g.hiddenInEditor != d.Bool("hiddenInEditor"))
                    plan.extra.Add("Update group " + kv.Value.name);
            }
            PlanTerrain();
        }
    }
}
