using System;
using ProtoLevel.Planner;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using UnityEditor;
using UnityEngine;
using UnityEngine.Rendering;

namespace ProtoLevel.Importer
{
    public enum TerrainMode { UpdateChangedAreas, Keep, Rebuild }
    public enum ScatterMode { Update, Keep }
    public enum ConflictMode { KeepUnity, UseSketch }

    [Serializable]
    public class ImportOptions
    {
        public ConflictMode conflict;
        public Removal removal;
        public TerrainMode terrainMode;
        public ScatterMode scatterMode;
        public string mapPath, mapGuid;
        [NonSerialized] public bool? migrationSketchWins;
        public bool terrain = true;
        public bool paintRoads = true;
        public bool objects = true;
        public bool walls = true;
        public bool zones = true;
        public bool zoneTriggers = true;
        public bool paths = true;
        public bool roadMeshes = false;
        public bool riverMeshes = true;
        public bool notes = true;
        public bool scatter = true;
        public bool snapObjectsToTerrain = false;
        public bool markStatic = true;
        public int maxTileSize = 512;
        public string outputFolder = "Assets/ProtoLevel";
        public ProtoLevelPrefabMap prefabMap;
        [NonSerialized] internal int? maxLayers; // предел слоёв на тайл вместо предела конвейера (для тестов)
    }

    /// <summary>Импорт экспорта ProtoLevel в открытую сцену.</summary>
    public partial class ProtoLevelImporter
    {
        // слои террейна: 0..7 — встроенные слои ProtoLevel, 8.. — свои слои мира (terrain.layers в world.json),
        // RoadLayerBase.. — покрытия дорог (их рисует импортёр по путям)
        static readonly string[] LayerIds = { "grass", "forest", "dirt", "sand", "road", "rock", "water", "snow" };
        static readonly string[] LayerColors = { "#6f9e4c", "#4b6e36", "#8a6a45", "#d6c189", "#66605a", "#8e8d89", "#3f79b5", "#eef2f5" };
        const int WaterLayer = 6;
        const int RoadLayerBase = 1000;
        static readonly string[] RoadLayerIds = { "road_asphalt", "road_gravel", "road_dirt", "road_trail" };
        static readonly string[] RoadLayerColors = { "#4b4c52", "#9d9282", "#86653f", "#b0956a" };
        static readonly Dictionary<string, int> SurfaceLayer = new Dictionary<string, int>
            { { "asphalt", RoadLayerBase }, { "gravel", RoadLayerBase + 1 }, { "dirt", RoadLayerBase + 2 }, { "trail", RoadLayerBase + 3 } };
        // свои слои мира: index → (id, цвет)
        readonly Dictionary<int, (string id, string color)> customLayers = new Dictionary<int, (string, string)>();

        readonly WorldPackage pkg;
        readonly ImportOptions opt;
        readonly HeightField hf;
        string assetDir;
        readonly Dictionary<string, Material> mats = new Dictionary<string, Material>();
        readonly Dictionary<Shapes.PartType, Mesh> unitMeshes = new Dictionary<Shapes.PartType, Mesh>();
        readonly List<Mesh> generatedMeshes = new List<Mesh>();
        readonly Dictionary<string, ProtoLevelEntity> byId = new Dictionary<string, ProtoLevelEntity>();
        readonly Dictionary<string, Shapes.PresetInfo> presets = new Dictionary<string, Shapes.PresetInfo>();
        Shader litShader;
        Terrain[,] terrainTiles;   // тайлы террейна (для деревьев разброса) или null
        Transform rootT;
        readonly Dictionary<string, Dictionary<string, object>> groupDefs = new Dictionary<string, Dictionary<string, object>>();
        readonly Dictionary<string, Transform> groupRoots = new Dictionary<string, Transform>();
        Transform groupsParent;
        readonly Dictionary<string, GameObject> prefabCache = new Dictionary<string, GameObject>();
        readonly HashSet<string> missingPrefabs = new HashSet<string>();
        float tileSide;
        public readonly List<string> report = new List<string>();

        ProtoLevelImporter(WorldPackage pkg, ImportOptions opt)
        {
            this.pkg = pkg;
            this.opt = opt;
            hf = HeightField.From(pkg);
            assetDir = $"{opt.outputFolder.TrimEnd('/')}/{Slug(pkg.Name)}";
            foreach (var lo in (pkg.json.Obj("terrain") ?? new Dictionary<string, object>()).Arr("layers"))
            {
                if (!(lo is Dictionary<string, object> l)) continue;
                int index = (int)l.Num("index", -1);
                if (index < LayerIds.Length || index >= RoadLayerBase) continue;
                string id = Slug(l.Str("id", $"layer_{index}"));
                customLayers[index] = (id.Length > 0 ? id : $"layer_{index}", l.Str("color", "#c080ff"));
            }
            foreach (var kv in Shapes.Presets) presets[kv.Key] = kv.Value;
            var jp = pkg.json.Obj("presets");
            if (jp != null)
                foreach (var kv in jp)
                {
                    if (!(kv.Value is Dictionary<string, object> p)) continue;
                    presets.TryGetValue(kv.Key, out var known);
                    presets[kv.Key] = new Shapes.PresetInfo
                    {
                        kind = p.Str("kind", known?.kind ?? "prop"),
                        shape = p.Str("shape", known?.shape ?? "box"),
                        color = p.Str("color", known?.color ?? "#9aa3ad"),
                        size = p.Vec3("defaultSize", known?.size ?? Vector3.one),
                    };
                }
        }

        static void Progress(string what, float t) => EditorUtility.DisplayProgressBar("ProtoLevel", what, t);

        void BuildTerrain(Transform root)
        {
            float sizeX = hf.SizeX, sizeZ = hf.SizeZ;
            float tile = ChooseTile(sizeX, sizeZ);
            int nx = Mathf.Max(1, Mathf.CeilToInt(sizeX / tile - 1e-4f));
            int nz = Mathf.Max(1, Mathf.CeilToInt(sizeZ / tile - 1e-4f));
            // крайние тайлы короче (прямоугольные), чтобы террейн точно совпал с картой эскиза
            float TileW(int ix) => Mathf.Min(tile, sizeX - ix * tile);
            float TileH(int iz) => Mathf.Min(tile, sizeZ - iz * tile);
            int samples = Mathf.Clamp(Mathf.NextPowerOfTwo(Mathf.RoundToInt(tile / Mathf.Max(0.01f, hf.cell))), 32, 4096);
            int res = samples + 1;
            int alphaRes = Mathf.Clamp(samples, 16, 2048);

            // какие слои реально нужны
            var roads = opt.paintRoads ? CollectRoadStrokes() : new List<Stroke>();
            var layerList = new List<int>(UsedLayers(roads));
            var terrainLayers = new TerrainLayer[layerList.Count];
            EnsureFolder(assetDir + "/Terrain");
            for (int i = 0; i < layerList.Count; i++) terrainLayers[i] = MakeTerrainLayer(layerList[i]);

            Material terrainMat = FindTerrainMaterial();
            var group = Group(root, "Terrain");
            var tiles = new Terrain[nx, nz];
            terrainTiles = tiles; tileSide = tile;
            for (int tz = 0; tz < nz; tz++)
            for (int tx = 0; tx < nx; tx++)
            {
                Progress($"Terrain: tile {tz * nx + tx + 1} of {nx * nz}", 0.1f + 0.4f * (tz * nx + tx) / (nx * nz));
                float ox = hf.minX + tx * tile, oz = hf.minZ + tz * tile;
                float tw = TileW(tx), th = TileH(tz);
                // сначала сохраняем TerrainData ассетом: иначе Unity не сохранит текстуры карты слоёв
                var td = UpdateTile(tx, tz, res, alphaRes, ox, oz, tw, th, terrainLayers, layerList, roads, out var existing);
                if (existing != null)
                {
                    tiles[tx, tz] = existing;
                    continue;
                }
                var go = Terrain.CreateTerrainGameObject(td);
                go.name = nx * nz == 1 ? "Terrain" : $"Terrain_{tx}_{tz}";
                go.transform.SetParent(group, false);
                go.transform.position = new Vector3(ox, 0, oz);
                Undo.RegisterCreatedObjectUndo(go, UndoName);
                var t = go.GetComponent<Terrain>();
                if (terrainMat != null) t.materialTemplate = terrainMat;
                t.allowAutoConnect = true;
                t.groupingID = 0;
                t.heightmapPixelError = 3;
                tiles[tx, tz] = t;
                if (opt.markStatic) go.isStatic = true;
            }
            if (rebuild)
            {
                for (int tz = 0; tz < nz; tz++)
                for (int tx = 0; tx < nx; tx++)
                    tiles[tx, tz].SetNeighbors(
                        tx > 0 ? tiles[tx - 1, tz] : null, tz < nz - 1 ? tiles[tx, tz + 1] : null,
                        tx < nx - 1 ? tiles[tx + 1, tz] : null, tz > 0 ? tiles[tx, tz - 1] : null);
            }
            ReportMergedLayers();
            report.Add(nx * nz == 1
                ? $"Terrain {sizeX}×{sizeZ} m, heightmap {res}."
                : $"Terrain {sizeX}×{sizeZ} m: {nx}×{nz} tiles of {tile} m (edge tiles shorter), heightmap {res}.");
        }

        /// <summary>Сторона тайла: maxTileSize, но не больше, чем нужно для карты (степень двойки).</summary>
        float ChooseTile(float sizeX, float sizeZ)
        {
            int max = Mathf.ClosestPowerOfTwo(Mathf.Clamp(opt.maxTileSize, 32, 2048));
            return Mathf.Clamp(Mathf.NextPowerOfTwo(Mathf.CeilToInt(Mathf.Max(sizeX, sizeZ) - 1e-3f)), 32, max);
        }

        struct Stroke
        {
            public Vector2 a, b;
            public float half;
            public int layer;
        }

        SortedSet<int> UsedLayers(List<Stroke> roads)
        {
            var used = new SortedSet<int>();
            if (hf.layers != null) foreach (var l in hf.layers) used.Add(KnownLayer(l));
            else used.Add(0);
            foreach (var s in roads) used.Add(s.layer);
            return used;
        }

        List<Stroke> CollectRoadStrokes()
        {
            var list = new List<Stroke>();
            foreach (var o in pkg.json.Arr("paths"))
            {
                if (!(o is Dictionary<string, object> p)) continue;
                string kind = p.Str("kind");
                int layer;
                if (kind == "road") layer = SurfaceLayer.TryGetValue(p.Str("surface", "dirt"), out var l) ? l : SurfaceLayer["dirt"];
                else if (kind == "river") layer = WaterLayer;
                else continue;
                float w = p.Num("width", kind == "river" ? 6 : 4);
                if (w <= 0) continue;
                var pts = p.Points2("points");
                var ws = RiverWidths(p, kind, pts.Count);
                int n = p.Bool("closed") ? pts.Count : pts.Count - 1;
                for (int i = 0; i < n && pts.Count >= 2; i++)
                {
                    Vector2 a = pts[i], b = pts[(i + 1) % pts.Count];
                    if (ws == null) { list.Add(new Stroke { a = a, b = b, half = w / 2, layer = layer }); continue; }
                    // река разной ширины: отрезок кусками по ~1 м, у каждого своя ширина
                    int k = Mathf.Max(1, Mathf.CeilToInt(Vector2.Distance(a, b)));
                    for (int j = 0; j < k; j++)
                    {
                        float t0 = (float)j / k, t1 = (float)(j + 1) / k;
                        float half = Mathf.Max(WidthOn(ws, w, i, t0), WidthOn(ws, w, i, t1)) / 2;
                        list.Add(new Stroke { a = Vector2.Lerp(a, b, t0), b = Vector2.Lerp(a, b, t1), half = half, layer = layer });
                    }
                }
            }
            return list;
        }

        float[,,] Alphamap(float ox, float oz, float tw, float th, int ares, Dictionary<int, int> slot, int nLayers, List<Stroke> roads)
        {
            var a = new float[ares, ares, nLayers];
            float tx = tw / ares, tz = th / ares, texel = Mathf.Max(tx, tz);
            for (int j = 0; j < ares; j++)
            for (int i = 0; i < ares; i++)
            {
                float x = ox + (i + 0.5f) * tx, z = oz + (j + 0.5f) * tz;
                int l = KnownLayer(hf.Layer(x, z));
                a[j, i, slot.TryGetValue(l, out var s) ? s : 0] = 1;
            }
            // дороги и реки поверх, с мягким краем в один тексель
            foreach (var st in roads)
            {
                float pad = st.half + texel;
                float minx = Mathf.Min(st.a.x, st.b.x) - pad, maxx = Mathf.Max(st.a.x, st.b.x) + pad;
                float minz = Mathf.Min(st.a.y, st.b.y) - pad, maxz = Mathf.Max(st.a.y, st.b.y) + pad;
                int i0 = Mathf.Max(0, Mathf.FloorToInt((minx - ox) / tx)), i1 = Mathf.Min(ares - 1, Mathf.CeilToInt((maxx - ox) / tx));
                int j0 = Mathf.Max(0, Mathf.FloorToInt((minz - oz) / tz)), j1 = Mathf.Min(ares - 1, Mathf.CeilToInt((maxz - oz) / tz));
                if (i0 > i1 || j0 > j1) continue;
                int ls = slot[st.layer];
                for (int j = j0; j <= j1; j++)
                for (int i = i0; i <= i1; i++)
                {
                    var p = new Vector2(ox + (i + 0.5f) * tx, oz + (j + 0.5f) * tz);
                    float d = DistToSegment(p, st.a, st.b);
                    float w = Mathf.Clamp01((st.half + texel * 0.5f - d) / texel);
                    if (w <= a[j, i, ls]) continue;
                    // доля слоя дороги = w, остальные пропорционально уменьшаются
                    float rest = 1 - a[j, i, ls];
                    float k = rest > 1e-5f ? (1 - w) / rest : 0;
                    for (int L = 0; L < nLayers; L++) if (L != ls) a[j, i, L] *= k;
                    a[j, i, ls] = w;
                }
            }
            return a;
        }

        static float DistToSegment(Vector2 p, Vector2 a, Vector2 b)
        {
            Vector2 ab = b - a;
            float len2 = ab.sqrMagnitude;
            float t = len2 > 1e-8f ? Mathf.Clamp01(Vector2.Dot(p - a, ab) / len2) : 0;
            return Vector2.Distance(p, a + ab * t);
        }

        /// <summary>Слой из карты слоёв: встроенный, свой слой мира или 0 (трава), если такого нет.</summary>
        int KnownLayer(int l) => l >= 0 && l < LayerIds.Length || customLayers.ContainsKey(l) ? l : 0;

        string LayerId(int index) =>
            index < LayerIds.Length ? LayerIds[index]
            : index >= RoadLayerBase ? RoadLayerIds[index - RoadLayerBase]
            : customLayers.TryGetValue(index, out var c) ? c.id : LayerIds[0];

        string LayerColor(int index) =>
            index < LayerColors.Length ? LayerColors[index]
            : index >= RoadLayerBase ? RoadLayerColors[index - RoadLayerBase]
            : customLayers.TryGetValue(index, out var c) ? c.color : LayerColors[0];

        TerrainLayer MakeTerrainLayer(int index)
        {
            var existing = AssetDatabase.LoadAssetAtPath<TerrainLayer>($"{assetDir}/Terrain/{LayerId(index)}.terrainlayer");
            if (existing) return existing;
            var baseColor = ProtoLevelPalette.Hex(LayerColor(index), Color.gray);
            const int n = 64;
            int seed = index % 97;
            var tex = new Texture2D(n, n, TextureFormat.RGBA32, true) { name = $"pl_{LayerId(index)}", wrapMode = TextureWrapMode.Repeat };
            var px = new Color[n * n];
            for (int y = 0; y < n; y++)
            for (int x = 0; x < n; x++)
            {
                float s = Mathf.Sin((x + seed * 17) * 12.9898f + (y + seed * 31) * 78.233f) * 43758.5453f;
                float k = 0.9f + 0.2f * (s - Mathf.Floor(s));
                px[y * n + x] = new Color(baseColor.r * k, baseColor.g * k, baseColor.b * k, 1);
            }
            tex.SetPixels(px);
            tex.Apply(true);
            var texPath = $"{assetDir}/Terrain/{tex.name}.asset";
            var saved = AssetDatabase.LoadAssetAtPath<Texture2D>(texPath);
            if (saved) { UnityEngine.Object.DestroyImmediate(tex); tex = saved; }
            else AssetDatabase.CreateAsset(tex, texPath);
            var layer = new TerrainLayer
            {
                name = LayerId(index),
                diffuseTexture = tex,
                tileSize = new Vector2(4, 4),
                smoothness = index == WaterLayer ? 0.85f : 0f,
                metallic = 0f,
            };
            AssetDatabase.CreateAsset(layer, $"{assetDir}/Terrain/{LayerId(index)}.terrainlayer");
            return layer;
        }

        Material FindTerrainMaterial()
        {
            if (GraphicsSettings.currentRenderPipeline == null) return null; // встроенный конвейер — материал по умолчанию
            var sh = Shader.Find("Universal Render Pipeline/Terrain/Lit") ?? Shader.Find("HDRP/TerrainLit");
            if (sh == null) return null;
            var old = AssetDatabase.LoadAssetAtPath<Material>($"{assetDir}/Terrain/pl_terrain.mat");
            if (old) return old;
            var m = new Material(sh) { name = "pl_terrain" };
            AssetDatabase.CreateAsset(m, $"{assetDir}/Terrain/pl_terrain.mat");
            return m;
        }

        float Ground(float x, float z) => hf.Sample(x, z);

        static float?[] RoadHeights(Dictionary<string, object> d, int count)
        {
            if (d.Str("kind") != "road" || d.Bool("carved")) return null;
            var raw = d.Arr("heights");
            if (raw.Count != count) return null;
            return raw.ConvertAll(v => v is double h ? (float?)h : null).ToArray();
        }

        float PathY(Vector2 point, float?[] heights, int i) =>
            heights?[i] ?? Ground(point.x, point.y);

        // ======================= Объекты =======================

        void BuildObjects(Transform root)
        {
            int n = 0, prefabbed = 0;
            foreach (var o in pkg.json.Arr("objects"))
            {
                if (!(o is Dictionary<string, object> d)) continue;
                string id = d.Str("id"), presetId = d.Str("preset", "block");
                presets.TryGetValue(presetId, out var pi);
                string kind = d.Str("kind", pi?.kind ?? "prop");
                var size = d.Vec3("size", pi?.size ?? Vector3.one);
                if (!Begin(d, kind, out var go, out var e, out bool visual)) continue;
                e.preset = presetId;
                if (!visual) continue;
                var entry = opt.prefabMap != null ? opt.prefabMap.Find(presetId, e.tags) : null;
                bool gameplayMarker = kind == "gameplay" && presetId != "loot";
                // префаб из каталога (поле prefab) — ставится напрямую, Prefab Map не нужен
                var direct = LoadPrefab(d.Str("prefab"), d.Str("prefabGuid"));
                if (direct != null)
                {
                    PlacePrefabAsset(go, direct, size, ProtoLevelPrefabMap.Fit.FitBounds, 0f, true);
                    prefabbed++;
                }
                else if (entry != null)
                {
                    PlacePrefab(go, entry, id, size);
                    prefabbed++;
                    if (entry.keepBlockoutCollider) AddShapeCollider(go, pi?.shape ?? "box", size);
                }
                else
                {
                    var color = ProtoLevelPalette.Hex(pi?.color, new Color(0.6f, 0.64f, 0.68f));
                    var vis = BuildBlockout(go.transform, pi?.shape ?? "box", size, color, !gameplayMarker);
                    if (gameplayMarker) SetTagRecursive(vis, "EditorOnly"); // маркеры не попадают в билд
                    if (pi?.shape == "lamp") AddLamp(go, size, color);
                }
                Finish(e, opt.markStatic && !gameplayMarker && kind != "prop");
                n++;
            }
            report.Add($"Objects: {n}" + (prefabbed > 0 ? $" (prefabs: {prefabbed})" : "") + ".");
        }

        static string KindTitle(string kind)
        {
            switch (kind)
            {
                case "structure": return "Blockout";
                case "building": return "Buildings";
                case "vegetation": return "Vegetation";
                case "rock": return "Rocks";
                case "prop": return "Props";
                case "gameplay": return "Gameplay";
                default: return kind;
            }
        }

        GameObject BuildBlockout(Transform parent, string shape, Vector3 size, Color main, bool colliders)
        {
            var vis = new GameObject("Blockout");
            vis.transform.SetParent(parent, false);
            vis.transform.localScale = size;
            foreach (var part in Shapes.PartsOf(shape))
            {
                GameObject g;
                Vector3 scale = part.dims;
                switch (part.type)
                {
                    case Shapes.PartType.Cube: g = GameObject.CreatePrimitive(PrimitiveType.Cube); break;
                    case Shapes.PartType.Sphere: g = GameObject.CreatePrimitive(PrimitiveType.Sphere); break;
                    case Shapes.PartType.Cylinder: g = GameObject.CreatePrimitive(PrimitiveType.Cylinder); scale.y /= 2; break;
                    case Shapes.PartType.Capsule: g = GameObject.CreatePrimitive(PrimitiveType.Capsule); scale.y /= 2; break;
                    default:
                        g = new GameObject(part.type.ToString());
                        g.AddComponent<MeshFilter>().sharedMesh = UnitMesh(part.type);
                        g.AddComponent<MeshRenderer>();
                        break;
                }
                g.name = part.type.ToString();
                g.transform.SetParent(vis.transform, false);
                g.transform.localPosition = part.center;
                g.transform.localRotation = Quaternion.Euler(part.euler);
                g.transform.localScale = scale;

                var c = part.color != null ? ProtoLevelPalette.Hex(part.color, main) : main;
                if (part.shade > 0) c = new Color(c.r * part.shade, c.g * part.shade, c.b * part.shade, 1);
                g.GetComponent<MeshRenderer>().sharedMaterial = Mat(c);

                var native = g.GetComponent<Collider>();
                bool keep = colliders && part.col == Shapes.Col.Native;
                if (native != null && !keep) UnityEngine.Object.DestroyImmediate(native);
                if (colliders && part.col == Shapes.Col.ConvexMesh)
                {
                    var mc = g.AddComponent<MeshCollider>();
                    mc.sharedMesh = g.GetComponent<MeshFilter>().sharedMesh;
                    mc.convex = true;
                }
            }
            return vis;
        }

        /// <summary>Коллайдер по форме, когда визуал — префаб.</summary>
        void AddShapeCollider(GameObject go, string shape, Vector3 size)
        {
            if (shape == "tree" || shape == "pine" || shape == "lamp")
            {
                var cc = Generated<CapsuleCollider>(go);
                cc.radius = Mathf.Max(0.15f, Mathf.Min(size.x, size.z) * 0.07f);
                cc.height = size.y;
                cc.center = new Vector3(0, size.y / 2, 0);
                return;
            }
            if (shape == "bush" || shape == "spawn" || shape == "flag" || shape == "capsule") return;
            var bc = Generated<BoxCollider>(go);
            bc.size = size;
            bc.center = new Vector3(0, size.y / 2, 0);
        }

        void PlacePrefab(GameObject owner, ProtoLevelPrefabMap.Entry entry, string id, Vector3 size)
        {
            uint h = Hash(id);
            var prefab = entry.prefabs[h % (uint)entry.prefabs.Length];
            if (prefab == null) prefab = Array.Find(entry.prefabs, p => p != null);
            if (prefab == null) return;
            PlacePrefabAsset(owner, prefab, size, entry.fit, entry.randomYaw ? (h >> 8) % 360 : 0f, false);
        }

        /// <summary>Префаб по пути ассета (или по GUID, если его переместили); null и запись в отчёт, если не найден.</summary>
        GameObject LoadPrefab(string path, string guid)
        {
            if (string.IsNullOrEmpty(path) && string.IsNullOrEmpty(guid)) return null;
            string key = path + "|" + guid;
            if (prefabCache.TryGetValue(key, out var cached)) return cached;
            GameObject p = string.IsNullOrEmpty(path) ? null : AssetDatabase.LoadAssetAtPath<GameObject>(path);
            if (p == null && !string.IsNullOrEmpty(guid))
            {
                var gp = AssetDatabase.GUIDToAssetPath(guid);
                if (!string.IsNullOrEmpty(gp)) p = AssetDatabase.LoadAssetAtPath<GameObject>(gp);
            }
            if (p == null) missingPrefabs.Add(string.IsNullOrEmpty(path) ? guid : path);
            prefabCache[key] = p;
            return p;
        }

        /// <summary>
        /// Поставить префаб внутрь owner: низ габарита — на опорную точку, центр по XZ — в неё же; fit — подгонка под size.
        /// snapUnit: масштаб, отличающийся от 1 меньше чем на 2 %, считать равным 1 (габарит из каталога округлён).
        /// </summary>
        void PlacePrefabAsset(GameObject owner, GameObject prefab, Vector3 size, ProtoLevelPrefabMap.Fit fit, float yaw, bool snapUnit)
        {
            // габарит меряем при нулевом повороте владельца: иначе AABB повёрнутого префаба раздувается дважды
            var ownerRot = owner.transform.rotation;
            owner.transform.rotation = Quaternion.identity;
            try { PlacePrefabUnrotated(owner, prefab, size, fit, yaw, snapUnit); }
            finally { owner.transform.rotation = ownerRot; }
        }

        void PlacePrefabUnrotated(GameObject owner, GameObject prefab, Vector3 size, ProtoLevelPrefabMap.Fit fit, float yaw, bool snapUnit)
        {
            // holder: случайный поворот; fit: подгонка размера в осях объекта (до поворота)
            var holder = new GameObject("Model").transform;
            holder.SetParent(owner.transform, false);
            var fitT = new GameObject("Fit").transform;
            fitT.SetParent(holder, false);
            var inst = PrefabUtility.InstantiatePrefab(prefab, fitT) as GameObject;
            if (inst == null)
            {
                UnityEngine.Object.DestroyImmediate(holder.gameObject);
                Debug.LogWarning($"ProtoLevel: could not instantiate prefab {prefab.name}");
                return;
            }
            // собственные смещение и поворот корня префаба сохраняем (FBX из Blender часто повёрнут на -90° по X)
            inst.transform.localPosition = prefab.transform.localPosition;
            inst.transform.localRotation = prefab.transform.localRotation;
            if (fit != ProtoLevelPrefabMap.Fit.KeepPrefabScale)
            {
                var b = LocalBounds(fitT, inst);
                if (b.size.y > 1e-4f)
                {
                    Vector3 k = fit == ProtoLevelPrefabMap.Fit.FitHeight
                        ? Vector3.one * (size.y / b.size.y)
                        : new Vector3(size.x / Mathf.Max(1e-4f, b.size.x), size.y / b.size.y, size.z / Mathf.Max(1e-4f, b.size.z));
                    if (snapUnit)
                        for (int a = 0; a < 3; a++)
                            if (Mathf.Abs(k[a] - 1f) < 0.02f) k[a] = 1f;
                    fitT.localScale = k;
                    // низ — на опорную точку, центр по XZ — в опорную точку
                    fitT.localPosition = -Vector3.Scale(new Vector3(b.center.x, b.min.y, b.center.z), k);
                }
            }
            if (yaw != 0f) holder.localRotation = Quaternion.Euler(0, yaw, 0);
        }

        static Bounds LocalBounds(Transform owner, GameObject inst)
        {
            var rs = inst.GetComponentsInChildren<Renderer>();
            bool any = false;
            var b = new Bounds();
            foreach (var r in rs)
            {
                var wb = r.bounds;
                for (int i = 0; i < 8; i++)
                {
                    var corner = new Vector3((i & 1) == 0 ? wb.min.x : wb.max.x, (i & 2) == 0 ? wb.min.y : wb.max.y, (i & 4) == 0 ? wb.min.z : wb.max.z);
                    var lp = owner.InverseTransformPoint(corner);
                    if (!any) { b = new Bounds(lp, Vector3.zero); any = true; }
                    else b.Encapsulate(lp);
                }
            }
            return b;
        }

        void AddLamp(GameObject go, Vector3 size, Color c)
        {
            var lg = new GameObject("Light");
            lg.transform.SetParent(go.transform, false);
            lg.transform.localPosition = new Vector3(0, size.y * 0.9f, 0);
            var l = lg.AddComponent<Light>();
            l.type = LightType.Point;
            l.color = c;
            l.range = Mathf.Max(8, size.y * 4);
            bool hdrp = GraphicsSettings.currentRenderPipeline != null &&
                        GraphicsSettings.currentRenderPipeline.GetType().Name.Contains("HDRenderPipeline");
            l.intensity = hdrp ? 600 : 2; // в HDRP — физические единицы (люмены)
            l.shadows = LightShadows.Soft;
        }

        // ======================= Стены =======================

        void BuildWalls(Transform root)
        {
            int n = 0;
            foreach (var o in pkg.json.Arr("walls"))
            {
                if (!(o is Dictionary<string, object> d)) continue;
                var pts = d.Points2("points");
                if (pts.Count < 2) continue;
                string type = d.Str("type", "wall");
                float height = d.Num("height", 3.5f), thick = d.Num("thickness", 0.5f);
                bool closed = d.Bool("closed");
                var origin = new Vector3(pts[0].x, Ground(pts[0].x, pts[0].y), pts[0].y);

                if (!Begin(d, type, out var go, out var e, out bool visual)) continue;
                if (KeepLine(e)) continue;
                var wall = Data<ProtoLevelWall>(go);
                wall.type = type; wall.height = height; wall.thickness = thick; wall.closed = closed;
                wall.points = pts.ConvertAll(p => new Vector3(p.x, Ground(p.x, p.y), p.y) - origin).ToArray();

                if (!visual) continue;
                var mesh = WallMesh(pts, closed, height, thick, origin, $"wall_{d.Str("id")}");
                if (type != "boundary")
                {
                    Generated<MeshFilter>(go).sharedMesh = mesh;
                    Generated<MeshRenderer>(go).sharedMaterial = Mat(ProtoLevelPalette.Wall(type));
                }
                Generated<MeshCollider>(go).sharedMesh = mesh;
                Finish(e, opt.markStatic);
                n++;
            }
            report.Add($"Walls: {n}.");
        }

        /// <summary>Лента стены: низ на 0.5 м ниже рельефа, верх = рельеф + height (как в редакторе).</summary>
        Mesh WallMesh(List<Vector2> pts, bool closed, float height, float thickness, Vector3 origin, string name)
        {
            var b = new MeshBuilder();
            float ext = thickness / 2;
            int segs = closed ? pts.Count : pts.Count - 1;
            for (int s = 0; s < segs; s++)
            {
                Vector2 a = pts[s], c = pts[(s + 1) % pts.Count];
                float len = Vector2.Distance(a, c);
                if (len < 1e-3f) continue;
                Vector2 dir = (c - a) / len;
                Vector2 nrm = new Vector2(-dir.y, dir.x);
                Vector2 start = a - dir * ext;
                float L = len + ext * 2;
                int steps = Mathf.Max(1, Mathf.CeilToInt(L / 1.5f));
                Vector3 N3 = new Vector3(nrm.x, 0, nrm.y), D3 = new Vector3(dir.x, 0, dir.y);
                Vector3 Pt(Vector2 p, float y) => new Vector3(p.x, y, p.y) - origin;
                Vector3 plb = default, plt = default, prb = default, prt = default;
                for (int k = 0; k <= steps; k++)
                {
                    Vector2 p = start + dir * (L * k / steps);
                    float h = Ground(p.x, p.y);
                    Vector2 lp = p + nrm * ext, rp = p - nrm * ext;
                    Vector3 lb = Pt(lp, h - 0.5f), lt = Pt(lp, h + height), rb = Pt(rp, h - 0.5f), rt = Pt(rp, h + height);
                    if (k == 0) b.QuadN(lb, lt, rt, rb, -D3);
                    else
                    {
                        b.QuadN(plb, lb, lt, plt, N3);
                        b.QuadN(prb, rb, rt, prt, -N3);
                        b.QuadN(plt, lt, rt, prt, Vector3.up);
                    }
                    if (k == steps) b.QuadN(lb, lt, rt, rb, D3);
                    plb = lb; plt = lt; prb = rb; prt = rt;
                }
            }
            return Keep(b.Build(name));
        }

        // ======================= Зоны =======================

        void BuildZones(Transform root)
        {
            int n = 0, triggers = 0;
            foreach (var o in pkg.json.Arr("zones"))
            {
                if (!(o is Dictionary<string, object> d)) continue;
                var poly = d.Points2("polygon");
                if (poly.Count < 3) continue;
                string kind = d.Str("kind", "area");
                var c = Vector2.zero;
                foreach (var p in poly) c += p;
                c /= poly.Count;
                float gmin = float.MaxValue, gmax = float.MinValue;
                foreach (var p in poly) { float g = Ground(p.x, p.y); gmin = Mathf.Min(gmin, g); gmax = Mathf.Max(gmax, g); }
                float cy = Ground(c.x, c.y);

                if (!Begin(d, kind, out var go, out var e, out bool visual)) continue;
                if (KeepLine(e)) continue;
                var zone = Data<ProtoLevelZone>(go);
                zone.kind = kind;
                zone.polygon = poly.ConvertAll(p => p - c).ToArray();

                if (!visual) continue;
                if (opt.zoneTriggers && kind != "area")
                {
                    // триггер = набор выпуклых призм (по треугольникам многоугольника), общий кинематический Rigidbody
                    var rb = Generated<Rigidbody>(go);
                    rb.isKinematic = true;
                    rb.useGravity = false;
                    float y0 = gmin - cy - 2, y1 = gmax - cy + 30;
                    int ti = 0;
                    foreach (var tri in Triangulate(zone.polygon))
                    {
                        var part = new GameObject($"Trigger_{ti++}");
                        part.transform.SetParent(go.transform, false);
                        var mc = part.AddComponent<MeshCollider>();
                        mc.sharedMesh = PrismMesh(tri, y0, y1, $"zone_{d.Str("id")}_{ti}");
                        mc.convex = true;
                        mc.isTrigger = true;
                        triggers++;
                    }
                }
                Finish(e, false);
                n++;
            }
            report.Add($"Zones: {n}" + (triggers > 0 ? $" (trigger prisms: {triggers})" : "") + ".");
        }

        Mesh PrismMesh(Vector2[] tri, float y0, float y1, string name)
        {
            var b = new MeshBuilder();
            var lo = new Vector3[3];
            var hi = new Vector3[3];
            var center = Vector3.zero;
            for (int i = 0; i < 3; i++)
            {
                lo[i] = new Vector3(tri[i].x, y0, tri[i].y);
                hi[i] = new Vector3(tri[i].x, y1, tri[i].y);
                center += (lo[i] + hi[i]) / 6f;
            }
            b.TriOut(lo[0], lo[1], lo[2], center);
            b.TriOut(hi[0], hi[1], hi[2], center);
            for (int i = 0; i < 3; i++)
            {
                int j = (i + 1) % 3;
                b.QuadOut(lo[i], lo[j], hi[j], hi[i], center);
            }
            return Keep(b.Build(name));
        }

        /// <summary>Триангуляция простого многоугольника «отрезанием ушей».</summary>
        static List<Vector2[]> Triangulate(Vector2[] poly)
        {
            var res = new List<Vector2[]>();
            var idx = new List<int>();
            for (int i = 0; i < poly.Length; i++) idx.Add(i);
            float area = 0;
            for (int i = 0; i < poly.Length; i++)
            {
                var a = poly[i];
                var b = poly[(i + 1) % poly.Length];
                area += a.x * b.y - b.x * a.y;
            }
            if (area < 0) idx.Reverse(); // делаем обход против часовой стрелки
            int guard = 0;
            while (idx.Count > 3 && guard++ < 10000)
            {
                bool cut = false;
                for (int k = 0; k < idx.Count; k++)
                {
                    Vector2 A = poly[idx[(k + idx.Count - 1) % idx.Count]], B = poly[idx[k]], C = poly[idx[(k + 1) % idx.Count]];
                    if (Cross(B - A, C - B) <= 1e-6f) continue; // вогнутая вершина
                    bool empty = true;
                    foreach (int m in idx)
                    {
                        var P = poly[m];
                        if (P == A || P == B || P == C) continue;
                        if (InTri(P, A, B, C)) { empty = false; break; }
                    }
                    if (!empty) continue;
                    res.Add(new[] { A, B, C });
                    idx.RemoveAt(k);
                    cut = true;
                    break;
                }
                if (!cut) break; // самопересечение — оставшееся отдаём веером
            }
            for (int k = 1; k + 1 < idx.Count; k++)
            {
                Vector2 A = poly[idx[0]], B = poly[idx[k]], C = poly[idx[k + 1]];
                if (Mathf.Abs(Cross(B - A, C - A)) > 1e-6f) res.Add(new[] { A, B, C });
            }
            return res;
        }

        static float Cross(Vector2 a, Vector2 b) => a.x * b.y - a.y * b.x;

        static bool InTri(Vector2 p, Vector2 a, Vector2 b, Vector2 c) =>
            Cross(b - a, p - a) > 0 && Cross(c - b, p - b) > 0 && Cross(a - c, p - c) > 0;

        // ======================= Пути =======================

        void BuildPaths(Transform root)
        {
            int n = 0;
            // оси и ширины рек — чтобы обрезать полосу притока у берега главной реки
            var rivers = new Dictionary<string, River>();
            foreach (var o in pkg.json.Arr("paths"))
            {
                if (!(o is Dictionary<string, object> r) || r.Str("kind") != "river") continue;
                var rp = r.Points2("points");
                if (rp.Count >= 2) rivers[r.Str("id")] = new River { pts = rp, ws = RiverWidths(r, "river", rp.Count), width = r.Num("width", 6), closed = r.Bool("closed") };
            }
            foreach (var o in pkg.json.Arr("paths"))
            {
                if (!(o is Dictionary<string, object> d)) continue;
                var pts = d.Points2("points");
                if (pts.Count < 2) continue;
                string kind = d.Str("kind", "route");
                string surface = kind == "road" ? d.Str("surface", "dirt") : null;
                float width = d.Num("width", 0);
                bool closed = d.Bool("closed");
                var ws = RiverWidths(d, kind, pts.Count);
                string joins = kind == "river" ? d.Str("joins") : "";
                var origin = new Vector3(pts[0].x, Ground(pts[0].x, pts[0].y), pts[0].y);

                if (!Begin(d, kind, out var go, out var e, out bool visual)) continue;
                if (KeepLine(e)) continue;
                var path = Data<ProtoLevelPath>(go);
                path.kind = kind; path.surface = surface; path.width = width; path.closed = closed;
                path.widths = ws != null ? ws.ToArray() : new float[0];
                path.joins = joins;
                var heights = RoadHeights(d, pts.Count);
                path.points = new Vector3[pts.Count];
                for (int i = 0; i < pts.Count; i++)
                    path.points[i] = new Vector3(pts[i].x, PathY(pts[i], heights, i), pts[i].y) - origin;

                if (!visual) continue;
                bool ribbon = width > 0 && ((kind == "road" && opt.roadMeshes) || (kind == "river" && opt.riverMeshes));
                if (ribbon)
                {
                    // врезанная река: вода — ровная гладь в русле на 0,2 м ниже бровки (при любой ширине; глубина
                    // русла — четверть ширины, от 1 до 3 м); иначе — полоса чуть над землёй
                    bool carvedRiver = kind == "river" && d.Bool("carved");
                    float flat = kind == "river" ? 0.15f : 0.05f;
                    Func<float, float> lift = carvedRiver ? (Func<float, float>)(w => Mathf.Min(3f, Mathf.Max(1, w * 0.25f)) - 0.2f) : (w => flat);
                    River mouth = null;
                    if (joins != "" && joins != d.Str("id")) rivers.TryGetValue(joins, out mouth);
                    var mesh = RibbonMesh(pts, ws, width, closed, lift, origin, $"path_{d.Str("id")}", carvedRiver, mouth, heights);
                    Generated<MeshFilter>(go).sharedMesh = mesh;
                    Generated<MeshRenderer>(go).sharedMaterial = kind == "river"
                        ? Mat(ProtoLevelPalette.Hex("#3f79b5", Color.blue), 0.9f)
                        : Mat(ProtoLevelPalette.Surface(surface));
                }
                Finish(e, false);
                n++;
            }
            report.Add($"Paths: {n}.");
        }

        /// <summary>
        /// Полоса по земле (дорога/река). ws — ширина в каждой точке (null — width везде), между точками плавный
        /// переход, как в редакторе. lift — подъём над рельефом по ширине. mouth — река, в которую впадает эта:
        /// полоса обрезается у её берега, чтобы гладь не ложилась на гладь.
        /// </summary>
        Mesh RibbonMesh(List<Vector2> pts, List<float> ws, float width, bool closed, Func<float, float> lift, Vector3 origin, string name,
            bool levelAcross = false, River mouth = null, float?[] heights = null)
        {
            // плотная выборка вдоль ломаной (шаг 1 м), чтобы полоса шла по рельефу
            var line = new List<Vector2>();
            var lw = new List<float>();
            var levels = heights == null ? null : new List<float?>();
            int np = pts.Count, segs = closed && np > 2 ? np : np - 1;
            for (int s = 0; s < segs; s++)
            {
                Vector2 a = pts[s], c = pts[(s + 1) % np];
                int k = Mathf.Max(1, Mathf.CeilToInt(Vector2.Distance(a, c)));
                int next = (s + 1) % np;
                bool fixedGrade = heights != null && (heights[s].HasValue || heights[next].HasValue);
                float from = fixedGrade ? PathY(a, heights, s) : 0;
                float to = fixedGrade ? PathY(c, heights, next) : 0;
                for (int i = 0; i < k; i++)
                {
                    float t = (float)i / k;
                    line.Add(Vector2.Lerp(a, c, t));
                    lw.Add(WidthOn(ws, width, s, t));
                    levels?.Add(fixedGrade ? (float?)Mathf.Lerp(from, to, t) : null);
                }
            }
            int last = closed && np > 2 ? 0 : np - 1;
            line.Add(pts[last]);
            lw.Add(ws != null ? ws[last] : width);
            levels?.Add(heights[last]);
            if (mouth != null) ClipAtMouth(line, lw, mouth);

            var b = new MeshBuilder();
            Vector3 prevL = default, prevR = default;
            for (int i = 0; i < line.Count; i++)
            {
                float half = lw[i] / 2, up = lift(lw[i]);
                Vector2 prev = line[Mathf.Max(0, i - 1)], next = line[Mathf.Min(line.Count - 1, i + 1)];
                if (closed && i == 0) prev = line[line.Count - 2];
                if (closed && i == line.Count - 1) next = line[1];
                Vector2 dir = (next - prev).sqrMagnitude > 1e-8f ? (next - prev).normalized : Vector2.up;
                Vector2 nrm = new Vector2(-dir.y, dir.x);
                Vector2 lp = line[i] + nrm * half, rp = line[i] - nrm * half;
                float? elevation = levels?[i];
                float yc = (elevation ?? Ground(line[i].x, line[i].y)) + up;
                bool flat = levelAcross || elevation.HasValue;
                var L = new Vector3(lp.x, flat ? yc : Ground(lp.x, lp.y) + up, lp.y) - origin;
                var R = new Vector3(rp.x, flat ? yc : Ground(rp.x, rp.y) + up, rp.y) - origin;
                if (i > 0) b.QuadN(prevL, L, R, prevR, Vector3.up);
                prevL = L; prevR = R;
            }
            return Keep(b.Build(name));
        }

        // ======================= Реки: ширина по точкам и устья притоков =======================

        /// <summary>Ось и ширина реки — для обрезки устья притока.</summary>
        class River
        {
            public List<Vector2> pts;
            public List<float> ws;
            public float width;
            public bool closed;
        }

        /// <summary>Ширина реки в каждой точке (widths) или null — одна ширина width на всю реку.</summary>
        static List<float> RiverWidths(Dictionary<string, object> d, string kind, int count)
        {
            if (kind != "river") return null;
            var ws = d.Widths("widths", count);
            return ws.Length > 0 ? new List<float>(ws) : null;
        }

        static float Smooth01(float t) => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);

        /// <summary>Ширина на отрезке seg в доле t: от точки к точке плавно (smoothstep), как в редакторе.</summary>
        static float WidthOn(List<float> ws, float width, int seg, float t) =>
            ws == null ? width : ws[seg] + (ws[(seg + 1) % ws.Count] - ws[seg]) * Smooth01(t);

        /// <summary>Расстояние от p до края полосы реки (внутри полосы — отрицательное).</summary>
        static float BandDist(Vector2 p, River m)
        {
            int n = m.pts.Count, segs = m.closed && n > 2 ? n : n - 1;
            float best = float.MaxValue, bw = m.width;
            for (int i = 0; i < segs; i++)
            {
                Vector2 a = m.pts[i], ab = m.pts[(i + 1) % n] - a;
                float l2 = ab.sqrMagnitude;
                float t = l2 > 1e-8f ? Mathf.Clamp01(Vector2.Dot(p - a, ab) / l2) : 0;
                float d = Vector2.Distance(p, a + ab * t);
                if (d < best) { best = d; bw = WidthOn(m.ws, m.width, i, t); }
            }
            return best - bw / 2;
        }

        /// <summary>
        /// Конец притока внутри полосы главной реки убирается: последней становится точка на её берегу
        /// (с заходом overlap внутрь), как clipAtMouth в редакторе.
        /// </summary>
        static void ClipAtMouth(List<Vector2> line, List<float> lw, River m, float overlap = 0.3f)
        {
            int n = line.Count, k = n - 1;
            while (k > 0 && BandDist(line[k], m) < -overlap) k--;
            if (k == n - 1 || (k == 0 && BandDist(line[0], m) < -overlap)) return;
            Vector2 a = line[k], c = line[k + 1];
            float wa = lw[k], wc = lw[k + 1], lo = 0, hi = 1;
            for (int i = 0; i < 20; i++)
            {
                float mid = (lo + hi) / 2;
                if (BandDist(Vector2.Lerp(a, c, mid), m) < -overlap) hi = mid; else lo = mid;
            }
            line.RemoveRange(k + 1, n - k - 1);
            lw.RemoveRange(k + 1, n - k - 1);
            if (lo > 1e-3f) { line.Add(Vector2.Lerp(a, c, lo)); lw.Add(wa + (wc - wa) * lo); }
        }

        // ======================= Разброс (лес, кусты, камни) =======================

        void BuildScatter(Transform root)
        {
            var items = pkg.scatter.Obj("items");
            if (items == null || items.Count == 0) return;
            var sp = pkg.scatter.Obj("presets");
            if (sp != null)
                foreach (var kv in sp)
                    if (kv.Value is Dictionary<string, object> p && !(pkg.json.Obj("presets")?.ContainsKey(kv.Key) ?? false))
                        presets[kv.Key] = new Shapes.PresetInfo
                        {
                            kind = p.Str("kind", "vegetation"), shape = p.Str("shape", "tree"),
                            color = p.Str("color", "#4f8a3a"), size = p.Vec3("defaultSize", Vector3.one),
                        };

            EnsureFolder(assetDir + "/Prefabs");
            bool useTerrain = terrainTiles != null;
            var protos = new List<TreePrototype>();
            int nx = useTerrain ? terrainTiles.GetLength(0) : 0, nz = useTerrain ? terrainTiles.GetLength(1) : 0;
            var perTile = new List<TreeInstance>[nx, nz];
            Transform goGroup = null;
            int asTrees = 0, asObjects = 0;

            foreach (var kv in items)
            {
                string id = kv.Key;
                if (!(kv.Value is List<object> list) || list.Count == 0) continue;
                presets.TryGetValue(id, out var pi);
                var size = pi?.size ?? Vector3.one;

                // варианты: префабы из Prefab Map или сгенерированная заглушка
                var entry = opt.prefabMap != null ? opt.prefabMap.Find(id, Array.Empty<string>()) : null;
                var variants = new List<GameObject>();
                var scales = new List<Vector2>(); // (ширина, высота) — множитель масштаба варианта
                if (entry != null)
                    foreach (var pf in entry.prefabs)
                    {
                        if (pf == null) continue;
                        variants.Add(pf);
                        scales.Add(PrefabScale(pf, entry.fit, size));
                    }
                if (variants.Count == 0)
                {
                    variants.Add(BlockoutPrefab(id, pi?.shape ?? "tree", size, ProtoLevelPalette.Hex(pi?.color, Color.green)));
                    scales.Add(Vector2.one);
                }

                // деревья террейна умеют только префабы с MeshRenderer или LODGroup на корне
                // и не учитывают поворот корня префаба (FBX из Blender часто повёрнут на -90° по X)
                bool treeOk = useTerrain && variants.TrueForAll(v =>
                    (v.GetComponent<LODGroup>() != null || v.GetComponent<MeshRenderer>() != null) &&
                    Quaternion.Angle(v.transform.localRotation, Quaternion.identity) < 0.1f);
                if (useTerrain && !treeOk)
                    report.Add($"Scatter “{id}”: the prefab has no MeshRenderer/LODGroup on its root, or the root is rotated; placing regular objects instead of terrain trees.");
                int protoBase = protos.Count;
                if (treeOk) foreach (var v in variants) protos.Add(new TreePrototype { prefab = v, bendFactor = 0 });

                Transform presetGroup = null;
                foreach (var o in list)
                {
                    if (!(o is List<object> it) || it.Count < 2) continue;
                    float x = JsonExt.AsFloat(it[0]), z = JsonExt.AsFloat(it[1]);
                    float rot = it.Count > 2 ? JsonExt.AsFloat(it[2]) : 0, sc = it.Count > 3 ? JsonExt.AsFloat(it[3], 1) : 1;
                    int vi = (int)(Hash(id + ":" + x.ToString("R", CultureInfo.InvariantCulture) + ":" + z.ToString("R", CultureInfo.InvariantCulture)) % (uint)variants.Count);
                    var k = scales[vi] * sc;
                    if (x < hf.minX - 0.01f || x > hf.MaxX + 0.01f || z < hf.minZ - 0.01f || z > hf.MaxZ + 0.01f) continue; // за краем карты
                    if (treeOk)
                    {
                        int tx = Mathf.Clamp(Mathf.FloorToInt((x - hf.minX) / tileSide), 0, nx - 1);
                        int tz = Mathf.Clamp(Mathf.FloorToInt((z - hf.minZ) / tileSide), 0, nz - 1);
                        var td = terrainTiles[tx, tz].terrainData;
                        var tp = terrainTiles[tx, tz].transform.position;
                        (perTile[tx, tz] ??= new List<TreeInstance>()).Add(new TreeInstance
                        {
                            position = new Vector3(Mathf.Clamp01((x - tp.x) / td.size.x), 0, Mathf.Clamp01((z - tp.z) / td.size.z)),
                            rotation = rot * Mathf.Deg2Rad,
                            widthScale = k.x, heightScale = k.y,
                            color = Color.white, lightmapColor = Color.white,
                            prototypeIndex = protoBase + vi,
                        });
                        asTrees++;
                    }
                    else
                    {
                        if (goGroup == null) goGroup = Group(root, "Scatter");
                        if (presetGroup == null) presetGroup = Group(goGroup, id, "scatter/" + id);
                        // holder: место, поворот по Y и масштаб в мировых осях; корень префаба сохраняет свой поворот
                        var holder = new GameObject(id).transform;
                        holder.SetParent(presetGroup, false);
                        holder.position = new Vector3(x, Ground(x, z), z);
                        holder.rotation = Quaternion.Euler(0, rot, 0);
                        holder.localScale = new Vector3(k.x, k.y, k.x);
                        var go = (GameObject)PrefabUtility.InstantiatePrefab(variants[vi], holder);
                        go.transform.localPosition = variants[vi].transform.localPosition;
                        go.transform.localRotation = variants[vi].transform.localRotation;
                        if (opt.markStatic) SetStaticRecursive(holder.gameObject);
                        holder.gameObject.AddComponent<ProtoLevelGenerated>();
                        Undo.RegisterCreatedObjectUndo(holder.gameObject, UndoName);
                        asObjects++;
                    }
                }
            }

            if (asTrees > 0)
            {
                var protoArr = protos.ToArray();
                for (int tz = 0; tz < nz; tz++)
                for (int tx = 0; tx < nx; tx++)
                {
                    var t = terrainTiles[tx, tz];
                    AppendTrees(t.terrainData, protoArr, perTile[tx, tz]);
                    if (!updating) t.treeDistance = t.treeBillboardDistance = 2000;
                    EditorUtility.SetDirty(t.terrainData);
                }
            }
            report.Add($"Scatter: {asTrees + asObjects} instances" +
                       (asTrees > 0 ? $", as terrain trees: {asTrees}" : "") + (asObjects > 0 ? $", as objects: {asObjects}" : "") + ".");
        }

        /// <summary>Множитель масштаба префаба под габарит пресета: (по ширине, по высоте).</summary>
        static Vector2 PrefabScale(GameObject prefab, ProtoLevelPrefabMap.Fit fit, Vector3 size)
        {
            if (fit == ProtoLevelPrefabMap.Fit.KeepPrefabScale) return Vector2.one;
            var tmp = (GameObject)PrefabUtility.InstantiatePrefab(prefab);
            try
            {
                // габарит в мировых осях с учётом поворота и масштаба корня префаба
                tmp.transform.position = Vector3.zero;
                Bounds b = default;
                bool any = false;
                foreach (var r in tmp.GetComponentsInChildren<Renderer>())
                {
                    if (!any) { b = r.bounds; any = true; }
                    else b.Encapsulate(r.bounds);
                }
                if (!any || b.size.y < 1e-4f) return Vector2.one;
                float kh = size.y / b.size.y;
                float kw = fit == ProtoLevelPrefabMap.Fit.FitBounds ? Mathf.Max(size.x, size.z) / Mathf.Max(1e-4f, Mathf.Max(b.size.x, b.size.z)) : kh;
                return new Vector2(kw, kh);
            }
            finally
            {
                UnityEngine.Object.DestroyImmediate(tmp);
            }
        }

        /// <summary>Префаб-заглушка для разброса: один меш (часть формы = подмеш) и коллайдер-ствол.</summary>
        GameObject BlockoutPrefab(string id, string shape, Vector3 size, Color color)
        {
            string file = $"{assetDir}/Prefabs/{Slug(id)}.prefab";
            var saved = AssetDatabase.LoadAssetAtPath<GameObject>(file);
            string key = Key(shape, size, color);
            if (saved && saved.GetComponent<ProtoLevelScatterStamp>()?.key == key) return saved;
            var tmp = new GameObject("tmp_" + id);
            try
            {
                BuildBlockout(tmp.transform, shape, size, color, false);
                var filters = tmp.GetComponentsInChildren<MeshFilter>();
                var combine = new CombineInstance[filters.Length];
                var mats = new Material[filters.Length];
                for (int i = 0; i < filters.Length; i++)
                {
                    combine[i] = new CombineInstance { mesh = filters[i].sharedMesh, transform = tmp.transform.worldToLocalMatrix * filters[i].transform.localToWorldMatrix };
                    mats[i] = filters[i].GetComponent<MeshRenderer>().sharedMaterial;
                }
                var mesh = new Mesh { name = $"pl_{id}_scatter" };
                mesh.CombineMeshes(combine, false, true);
                mesh.RecalculateBounds();
                string meshPath = $"{assetDir}/Prefabs/{Slug(id)}_mesh.asset";
                var old = AssetDatabase.LoadAssetAtPath<Mesh>(meshPath);
                if (old) mesh = Overwrite(old, mesh);
                else AssetDatabase.CreateAsset(mesh, meshPath);

                var go = new GameObject(id);
                try
                {
                    go.AddComponent<MeshFilter>().sharedMesh = mesh;
                    go.AddComponent<MeshRenderer>().sharedMaterials = mats;
                    if (shape == "tree" || shape == "pine")
                    {
                        var cc = go.AddComponent<CapsuleCollider>();
                        cc.radius = Mathf.Max(0.15f, Mathf.Min(size.x, size.z) * 0.07f);
                        cc.height = size.y; cc.center = new Vector3(0, size.y / 2, 0);
                    }
                    else if (shape == "rock")
                    {
                        var cc = go.AddComponent<CapsuleCollider>();
                        cc.radius = Mathf.Min(size.x, size.z) * 0.4f;
                        cc.height = Mathf.Max(size.y, cc.radius * 2); cc.center = new Vector3(0, cc.height / 2, 0);
                    }
                    go.AddComponent<ProtoLevelScatterStamp>().key = key;
                    // Unity возвращает null для ещё не импортированного префаба внутри пакета изменений.
                    AssetDatabase.StopAssetEditing();
                    try { return PrefabUtility.SaveAsPrefabAsset(go, file); }
                    finally { AssetDatabase.StartAssetEditing(); }
                }
                finally
                {
                    UnityEngine.Object.DestroyImmediate(go);
                }
            }
            finally
            {
                UnityEngine.Object.DestroyImmediate(tmp);
            }
        }

        // ======================= Заметки =======================

        void BuildNotes(Transform root)
        {
            int n = 0;
            foreach (var o in pkg.json.Arr("notes"))
            {
                if (!(o is Dictionary<string, object> d)) continue;
                if (!Begin(d, "note", out var go, out var e, out bool visual)) continue;
                if (creating) go.tag = "EditorOnly";
                e.note = d.Str("text");
                var note = Data<ProtoLevelNote>(go);
                note.text = d.Str("text");
                note.attachedTo = d.Get("attachedTo") as string;
                if (visual) Finish(e, false);
                n++;
            }
            report.Add($"Notes: {n}.");
        }

        // ======================= Общее =======================

        Transform GroupRoot(string gid)
        {
            if (string.IsNullOrEmpty(gid)) return null;
            if (groupRoots.TryGetValue(gid, out var t)) return t;
            // группы нет в списке groups (world.json правили руками или ИИ) — родитель с названием = id
            if (!groupDefs.TryGetValue(gid, out var gd)) gd = new Dictionary<string, object>();
            if (groupsParent == null) groupsParent = Group(rootT, "Groups");
            t = Group(groupsParent, gd.Str("name", gid), "group:" + gid);
            var c = Data<ProtoLevelGroup>(t.gameObject);
            c.id = gid;
            c.displayName = gd.Str("name", gid);
            c.hiddenInEditor = gd.Bool("hiddenInEditor");
            groupRoots[gid] = t;
            return t;
        }

        static string Label(string id, string name) => string.IsNullOrEmpty(name) ? id : $"{id} · {name}";

        Mesh UnitMesh(Shapes.PartType t)
        {
            if (!unitMeshes.TryGetValue(t, out var m)) unitMeshes[t] = m = Keep(Shapes.BuildUnitMesh(t), "unit_" + t);
            return m;
        }

        static Shader FindLitShader()
        {
            if (GraphicsSettings.currentRenderPipeline != null)
            {
                var s = Shader.Find("Universal Render Pipeline/Lit") ?? Shader.Find("HDRP/Lit");
                if (s != null) return s;
            }
            return Shader.Find("Standard") ?? Shader.Find("Universal Render Pipeline/Lit") ?? Shader.Find("HDRP/Lit")
                ?? Shader.Find("Hidden/InternalErrorShader");
        }

        Material Mat(Color c, float smoothness = 0.1f)
        {
            string key = ColorUtility.ToHtmlStringRGB(c) + (smoothness > 0.5f ? "_wet" : "");
            if (mats.TryGetValue(key, out var m)) return m;
            m = AssetDatabase.LoadAssetAtPath<Material>($"{assetDir}/Materials/pl_{key}.mat");
            if (m) return mats[key] = m;
            m = new Material(litShader) { name = "pl_" + key, color = c, enableInstancing = true };
            if (m.HasProperty("_BaseColor")) m.SetColor("_BaseColor", c);
            if (m.HasProperty("_Smoothness")) m.SetFloat("_Smoothness", smoothness);
            if (m.HasProperty("_Glossiness")) m.SetFloat("_Glossiness", smoothness);
            EnsureFolder(assetDir + "/Materials");
            AssetDatabase.CreateAsset(m, $"{assetDir}/Materials/{m.name}.mat");
            mats[key] = m;
            return m;
        }

        static void SetStaticRecursive(GameObject go)
        {
            foreach (var t in go.GetComponentsInChildren<Transform>(true)) t.gameObject.isStatic = true;
        }

        static void SetTagRecursive(GameObject go, string tag)
        {
            foreach (var t in go.GetComponentsInChildren<Transform>(true)) t.gameObject.tag = tag;
        }

        static uint Hash(string s)
        {
            uint h = 2166136261;
            foreach (char ch in s ?? "") { h ^= ch; h *= 16777619; }
            return h;
        }

        public static string Slug(string name)
        {
            var chars = (name ?? "World").Trim().ToCharArray();
            var invalid = Path.GetInvalidFileNameChars();
            for (int i = 0; i < chars.Length; i++)
                if (Array.IndexOf(invalid, chars[i]) >= 0 || char.IsWhiteSpace(chars[i]) || chars[i] == '.') chars[i] = '_';
            var s = new string(chars);
            return string.IsNullOrEmpty(s) ? "World" : s;
        }

        static void EnsureFolder(string path)
        {
            if (Directory.Exists(path) || AssetDatabase.IsValidFolder(path)) return;
            string parent = Path.GetDirectoryName(path)?.Replace('\\', '/');
            if (!string.IsNullOrEmpty(parent) && !AssetDatabase.IsValidFolder(parent)) EnsureFolder(parent);
            AssetDatabase.CreateFolder(parent, Path.GetFileName(path));
        }
    }
}
