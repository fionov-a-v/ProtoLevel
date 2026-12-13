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
        ProtoLevelImporter previous;
        bool terrainChanged, scatterChanged, rebuild;
        string terrainKey, scatterKey;
        readonly Dictionary<string, Terrain> existingTiles = new Dictionary<string, Terrain>();
        readonly HashSet<TerrainData> recorded = new HashSet<TerrainData>();

        string TilePath(int x, int z) => $"{assetDir}/Terrain/TerrainData_{x}_{z}.asset";

        void PlanTerrain()
        {
            string snapshot = terrainSnapshot;
            if (updating && !migrating && File.Exists(snapshot + "/world.json") && File.Exists(snapshot + "/terrain-options.json"))
            {
                var old = JsonUtility.FromJson<ImportOptions>(File.ReadAllText(snapshot + "/terrain-options.json"));
                previous = new ProtoLevelImporter(WorldPackage.Load(Directory.Exists(snapshot + "/Terrain") ?
                    snapshot + "/Terrain" : snapshot), old);
            }
            terrainKey = Fingerprint(pkg.json.Get("terrain"), Digest(pkg.heightRaw), Digest(pkg.splatRaw),
                opt.maxTileSize, opt.paintRoads, opt.paintRoads ? CollectRoadStrokes().Select(s => Key(
                    s.a.x, s.a.y, s.b.x, s.b.y, s.half, s.layer)) : null);
            if (updating)
            {
                if (!dirs.TryGetValue("terrain", out var group) && migrating) group = rootT.Find("Terrain");
                if (group)
                    foreach (var t in group.GetComponentsInChildren<Terrain>(true))
                    {
                        string path = AssetDatabase.GetAssetPath(t.terrainData);
                        if (path.StartsWith(assetDir + "/Terrain/TerrainData_", StringComparison.Ordinal)) existingTiles[path] = t;
                    }
            }
            tileSide = ChooseTile(hf.SizeX, hf.SizeZ);
            int nx = Mathf.Max(1, Mathf.CeilToInt(hf.SizeX / tileSide - 1e-4f));
            int nz = Mathf.Max(1, Mathf.CeilToInt(hf.SizeZ / tileSide - 1e-4f));
            int n = Mathf.Clamp(Mathf.NextPowerOfTwo(Mathf.RoundToInt(tileSide / Mathf.Max(0.01f, hf.cell))), 32, 4096);
            rebuild = previous == null || opt.terrainMode == TerrainMode.Rebuild || existingTiles.Count < nx * nz ||
                previous.hf.cell != hf.cell || previous.hf.maxHeight != hf.maxHeight || previous.hf.SizeX != hf.SizeX ||
                previous.hf.SizeZ != hf.SizeZ || previous.hf.minX != hf.minX || previous.hf.minZ != hf.minZ ||
                previous.opt.maxTileSize != opt.maxTileSize;
            if (!rebuild)
            {
                terrainTiles = new Terrain[nx, nz];
                for (int x = 0; x < nx; x++)
                    for (int z = 0; z < nz; z++)
                    {
                        if (!existingTiles.TryGetValue(TilePath(x, z), out var t) || t.terrainData.heightmapResolution != n + 1 ||
                            t.terrainData.alphamapResolution != Mathf.Min(n, 2048)) rebuild = true;
                        else terrainTiles[x, z] = t;
                    }
                if (rebuild) terrainTiles = null;
            }
            if (opt.terrain && (rebuild || !updating || terrainKey != world.terrainKey))
            {
                terrainChanged = !updating || opt.terrainMode != TerrainMode.Keep;
                if (terrainChanged && n >= 2049) plan.warnings.Add("Terrain changes can't be undone at this size.");
                if (terrainChanged) plan.extra.Add(rebuild && updating ?
                    "Terrain rebuilt (layout changed / no previous import data / requested): manual terrain edits were replaced" :
                    "Update terrain");
                else plan.warnings.Add("Terrain changed in sketch, kept in Unity.");
            }
            var items = pkg.scatter?.Obj("items");
            var rules = new List<string>();
            if (items != null) foreach (string id in items.Keys)
                {
                    var rule = opt.prefabMap ? opt.prefabMap.Find(id, Array.Empty<string>()) : null;
                    presets.TryGetValue(id, out var pi);
                    rules.Add(Key(id, rule?.fit, rule?.prefabs.Select(x => GuidOf(x)), pi?.color, pi?.shape, pi?.size));
                }
            pkg.files.TryGetValue("scatter.json", out var raw);
            scatterKey = Fingerprint(Digest(raw), rules, opt.scatter, terrainChanged || existingTiles.Count > 0);
            if (opt.scatter && (items != null || (updating && (world.ownTreePrototypes.Count > 0 || dirs.ContainsKey("scatter") || migrating))) &&
                (!updating || migrating || scatterKey != world.scatterKey || (terrainChanged && rebuild)))
            {
                scatterChanged = (!updating || opt.scatterMode != ScatterMode.Keep) && !(raw != null && pkg.scatter == null);
                if (scatterChanged) plan.extra.Add("Update scatter");
                else plan.warnings.Add("Scatter kept.");
            }
        }

        void RecordTile(TerrainData td)
        {
            if (!recorded.Add(td)) return;
            if (td.heightmapResolution <= 2049) Undo.RegisterCompleteObjectUndo(td, UndoName);
            else if (!plan.warnings.Any(w => w.Contains("undone"))) report.Add("Terrain changes can't be undone at this size.");
        }

        TerrainData UpdateTile(int tx, int tz, int res, int alpha, float ox, float oz, float width, float depth,
            TerrainLayer[] layers, List<int> ids, List<Stroke> roads, out Terrain existing)
        {
            string path = TilePath(tx, tz);
            existingTiles.TryGetValue(path, out existing);
            existingTiles.Remove(path);
            var td = existing ? existing.terrainData : AssetDatabase.LoadAssetAtPath<TerrainData>(path);
            if (!td)
            {
                td = new TerrainData();
                AssetDatabase.CreateAsset(td, path);
            }
            else RecordTile(td);
            if (rebuild)
            {
                if (td.heightmapResolution != res) td.heightmapResolution = res;
                if (td.alphamapResolution != alpha) td.alphamapResolution = alpha;
                td.baseMapResolution = Mathf.Clamp(alpha, 16, 1024);
                td.size = new Vector3(width, hf.maxHeight, depth);
                if (existing)
                {
                    Undo.RecordObject(existing.transform, UndoName);
                    existing.transform.position = new Vector3(ox, 0, oz);
                }
            }
            int left = res, top = res, right = -1, bottom = -1;
            var heights = rebuild ? new float[res, res] : td.GetHeights(0, 0, res, res);
            for (int j = 0; j < res; j++)
                for (int i = 0; i < res; i++)
                {
                    float x = ox + width * i / (res - 1), z = oz + depth * j / (res - 1);
                    float y = hf.Sample(x, z);
                    if (!rebuild && Mathf.Abs(y - previous.hf.Sample(x, z)) <= 1e-4f * hf.maxHeight) continue;
                    heights[j, i] = Mathf.Clamp01(y / hf.maxHeight);
                    left = Math.Min(left, i); right = Math.Max(right, i);
                    top = Math.Min(top, j); bottom = Math.Max(bottom, j);
                }
            if (right >= left)
            {
                var block = new float[bottom - top + 1, right - left + 1];
                for (int j = top; j <= bottom; j++) for (int i = left; i <= right; i++) block[j - top, i - left] = heights[j, i];
                td.SetHeights(left, top, block);
            }

            var all = td.terrainLayers.ToList();
            foreach (var layer in layers) if (!all.Contains(layer)) all.Add(layer);
            if (all.Count != td.terrainLayers.Length) td.terrainLayers = all.ToArray();
            var slot = new Dictionary<int, int>();
            for (int i = 0; i < ids.Count; i++) slot[ids[i]] = all.IndexOf(layers[i]);
            var next = Alphamap(ox, oz, width, depth, alpha, slot, all.Count, roads);
            if (rebuild) td.SetAlphamaps(0, 0, next);
            else
            {
                var oldSlot = new Dictionary<int, int>();
                for (int i = 0; i < all.Count; i++)
                    if (all[i])
                    {
                        string id = Path.GetFileNameWithoutExtension(AssetDatabase.GetAssetPath(all[i]));
                        foreach (int k in Enumerable.Range(0, LayerIds.Length).Concat(previous.customLayers.Keys)
                            .Concat(Enumerable.Range(RoadLayerBase, RoadLayerIds.Length)))
                            if (previous.LayerId(k) == id) oldSlot[k] = i;
                    }
                var strokes = previous.opt.paintRoads ? previous.CollectRoadStrokes() : new List<Stroke>();
                foreach (var stroke in strokes) if (!oldSlot.ContainsKey(stroke.layer)) oldSlot[stroke.layer] = 0;
                var before = previous.Alphamap(ox, oz, width, depth, alpha, oldSlot, all.Count, strokes);
                left = top = alpha; right = bottom = -1;
                for (int j = 0; j < alpha; j++) for (int i = 0; i < alpha; i++)
                        for (int k = 0; k < all.Count; k++)
                            if (before[j, i, k] != next[j, i, k])
                            {
                                left = Math.Min(left, i); right = Math.Max(right, i);
                                top = Math.Min(top, j); bottom = Math.Max(bottom, j);
                                break;
                            }
                if (right >= left)
                {
                    var current = td.GetAlphamaps(left, top, right - left + 1, bottom - top + 1);
                    for (int j = top; j <= bottom; j++) for (int i = left; i <= right; i++)
                            for (int k = 0; k < all.Count; k++)
                                if (before[j, i, k] != next[j, i, k])
                                {
                                    for (int l = 0; l < all.Count; l++) current[j - top, i - left, l] = next[j, i, l];
                                    break;
                                }
                    td.SetAlphamaps(left, top, current);
                }
            }
            EditorUtility.SetDirty(td);
            return td;
        }

        void ApplyTerrain()
        {
            if (scatterChanged)
            {
                foreach (var kv in dirs.Where(x => x.Key.StartsWith("scatter/")))
                    foreach (var child in Children(kv.Value).Where(t => t.GetComponent<ProtoLevelGenerated>()).ToList())
                    {
                        foreach (var user in NestedUser(child).ToArray())
                            Undo.SetTransformParent(user, kv.Value, UndoName);
                        Undo.DestroyObjectImmediate(child.gameObject);
                    }
                foreach (var t in existingTiles.Values)
                {
                    var td = t.terrainData;
                    var prototypes = td.treePrototypes;
                    // В старой сцене нет списка владельцев. Узнаём только заглушки этой папки.
                    var own = new HashSet<int>(world.ownTreePrototypes.Where(r => r.tile == td && r.index >= 0 &&
                        r.index < prototypes.Length && prototypes[r.index].prefab == r.prefab).Select(r => r.index));
                    if (migrating && world.ownTreePrototypes.Count == 0)
                    {
                        for (int i = 0; i < prototypes.Length; i++)
                        {
                            var prefab = prototypes[i].prefab;
                            var file = AssetDatabase.GetAssetPath(prefab);
                            var mesh = prefab ? prefab.GetComponent<MeshFilter>()?.sharedMesh : null;
                            if (mesh && file.StartsWith(assetDir + "/Prefabs/", StringComparison.Ordinal) &&
                                AssetDatabase.GetAssetPath(mesh) == assetDir + "/Prefabs/" + Path.GetFileNameWithoutExtension(file) + "_mesh.asset")
                                own.Add(i);
                        }
                        if (own.Count < prototypes.Length)
                            report.Add("Legacy tree prototypes without ownership data were retained. Check for duplicate mapped trees.");
                    }
                    if (own.Count == 0) continue;
                    RecordTile(td);
                    var keep = td.treeInstances.Where(x => !own.Contains(x.prototypeIndex)).Select(x =>
                    {
                        int index = x.prototypeIndex;
                        x.prototypeIndex -= own.Count(k => k < index);
                        return x;
                    }).ToArray();
                    td.treeInstances = Array.Empty<TreeInstance>();
                    td.treePrototypes = prototypes.Where((p, i) => !own.Contains(i)).ToArray();
                    td.SetTreeInstances(keep, false);
                    EditorUtility.SetDirty(td);
                }
                world.ownTreePrototypes.Clear();
            }
            if (terrainChanged)
            {
                BuildTerrain(rootT);
                world.terrainKey = terrainKey;
                foreach (var t in existingTiles.Values)
                {
                    if (t.transform.childCount > 0 || t.terrainData.treeInstanceCount > 0 || t.terrainData.detailPrototypes.Length > 0 ||
                        t.GetComponents<Component>().Any(c => !(c is Transform || c is Terrain || c is TerrainCollider)))
                    {
                        report.Add("Kept obsolete terrain tile with user content: " + t.name);
                        continue;
                    }
                    var td = t.terrainData;
                    Undo.DestroyObjectImmediate(t.gameObject);
                    if (td) AssetDatabase.DeleteAsset(AssetDatabase.GetAssetPath(td));
                }
            }
            if (scatterChanged)
            {
                if (pkg.scatter != null) BuildScatter(rootT);
                world.scatterKey = scatterKey;
            }
        }

        void AppendTrees(TerrainData td, TreePrototype[] added, List<TreeInstance> instances)
        {
            RecordTile(td);
            var prototypes = td.treePrototypes.ToList();
            var trees = td.treeInstances.ToList();
            int offset = prototypes.Count;
            foreach (var p in added)
            {
                world.ownTreePrototypes.Add(new ProtoLevelWorld.TreePrototypeRef { tile = td, prefab = p.prefab, index = prototypes.Count });
                prototypes.Add(p);
            }
            td.treePrototypes = prototypes.ToArray();
            td.RefreshPrototypes();
            td.SetTreeInstances((instances ?? new List<TreeInstance>()).Select(x =>
            {
                x.prototypeIndex += offset;
                return x;
            }).ToArray(), true);
            td.SetTreeInstances(trees.Concat(td.treeInstances).ToArray(), false);
        }
    }
}
