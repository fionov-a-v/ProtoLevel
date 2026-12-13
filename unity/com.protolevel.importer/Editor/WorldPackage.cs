using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Text;
using UnityEngine;

namespace ProtoLevel.Importer
{
    /// <summary>Содержимое экспорта ProtoLevel: world.json и карты рельефа (из .zip, папки или рядом с world.json).</summary>
    public class WorldPackage
    {
        internal Dictionary<string, byte[]> files;
        public string sourcePath;
        public Dictionary<string, object> json;
        public byte[] heightRaw;
        public byte[] splatRaw;
        /// <summary>scatter.json (лес, кусты, камни кистью «Разброс») или null.</summary>
        public Dictionary<string, object> scatter;

        public string Name => json.Str("name", "World");

        /// <summary>Файл формата kind? Экспорты до переименования проекта помечены "worldsketch/…" — их тоже принимаем.</summary>
        static bool IsFormat(Dictionary<string, object> j, string kind)
        {
            var f = j.Str("format");
            return f == "protolevel/" + kind || f == "worldsketch/" + kind;
        }

        public static WorldPackage Load(string path)
        {
            if (string.IsNullOrEmpty(path)) throw new ArgumentException("No export file selected");
            var files = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
            if (Directory.Exists(path))
            {
                foreach (var f in Directory.GetFiles(path)) Keep(files, f, () => File.ReadAllBytes(f));
            }
            else if (!File.Exists(path))
            {
                throw new FileNotFoundException("File not found: " + path);
            }
            else if (path.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
            {
                using (var fs = File.OpenRead(path))
                using (var zip = new ZipArchive(fs, ZipArchiveMode.Read))
                {
                    foreach (var e in zip.Entries)
                    {
                        if (string.IsNullOrEmpty(e.Name)) continue; // папка
                        var entry = e;
                        Keep(files, e.Name, () =>
                        {
                            using (var s = entry.Open())
                            using (var ms = new MemoryStream())
                            {
                                s.CopyTo(ms);
                                return ms.ToArray();
                            }
                        });
                    }
                }
            }
            else
            {
                // world.json (возможно, переименованный) — карты высот ищем рядом
                var dir = Path.GetDirectoryName(path) ?? ".";
                foreach (var f in Directory.GetFiles(dir))
                    if (!Path.GetFileName(f).Equals("world.json", StringComparison.OrdinalIgnoreCase))
                        Keep(files, f, () => File.ReadAllBytes(f));
                files["world.json"] = File.ReadAllBytes(path);
            }

            if (!files.TryGetValue("world.json", out var jsonBytes))
                throw new InvalidDataException("The export has no world.json");
            var root = MiniJson.Parse(Encoding.UTF8.GetString(jsonBytes)) as Dictionary<string, object>;
            if (root == null || !IsFormat(root, "world"))
                throw new InvalidDataException("Not a ProtoLevel world.json (no \"format\": \"protolevel/world\")");

            files.TryGetValue("terrain_height.raw", out var h);
            files.TryGetValue("terrain_splat.raw", out var sp);
            Dictionary<string, object> scatter = null;
            if (files.TryGetValue("scatter.json", out var sj))
            {
                try
                {
                    scatter = MiniJson.Parse(Encoding.UTF8.GetString(sj)) as Dictionary<string, object>;
                    if (scatter == null || !IsFormat(scatter, "scatter")) scatter = null;
                }
                catch (Exception e)
                {
                    scatter = null; // разброс необязателен — импортируем мир без него
                    Debug.LogWarning("ProtoLevel: could not read scatter.json, scatter skipped: " + e.Message);
                }
            }
            return new WorldPackage { files = files, sourcePath = path, json = root, heightRaw = h, splatRaw = sp, scatter = scatter };
        }

        static void Keep(Dictionary<string, byte[]> files, string pathOrName, Func<byte[]> read)
        {
            var name = Path.GetFileName(pathOrName);
            if (name == "world.json" || name == "terrain_height.raw" || name == "terrain_splat.raw" || name == "scatter.json") files[name] = read();
        }
    }

    /// <summary>Сетка высот и слоёв в мировых координатах (как в ProtoLevel).</summary>
    public class HeightField
    {
        public float minX, minZ, cell, maxHeight;
        public int resX, resZ;
        public float[] h;        // метры, строка 0 — южный край
        public byte[] layers;    // index слоя ProtoLevel или null
        public bool exact;       // true — из terrain_height.raw, false — из грубой сетки overview

        public float MaxX => minX + (resX - 1) * cell;
        public float MaxZ => minZ + (resZ - 1) * cell;
        public float SizeX => (resX - 1) * cell;
        public float SizeZ => (resZ - 1) * cell;

        public static HeightField From(WorldPackage pkg)
        {
            var t = pkg.json.Obj("terrain") ?? new Dictionary<string, object>();
            var f = new HeightField();
            var range = t.Arr("heightRange");
            f.maxHeight = range.Count >= 2 ? JsonExt.AsFloat(range[1], 60) : 60;
            if (f.maxHeight <= 0) f.maxHeight = 60;

            var size = t.Arr("size");
            float sizeX = size.Count >= 1 ? JsonExt.AsFloat(size[0], 256) : 256;
            float sizeZ = size.Count >= 2 ? JsonExt.AsFloat(size[1], sizeX) : sizeX;
            var b = t.Obj("bounds");
            f.minX = b != null ? b.Num("minX") : 0;
            f.minZ = b != null ? b.Num("minZ") : 0;

            // resolution: [resX, resZ] (новый формат) или одно число (старый квадратный)
            int resX, resZ;
            var resArr = t.Get("resolution") as List<object>;
            if (resArr != null && resArr.Count >= 2) { resX = (int)JsonExt.AsFloat(resArr[0]); resZ = (int)JsonExt.AsFloat(resArr[1]); }
            else { resX = resZ = (int)t.Num("resolution", 0); }
            f.cell = t.Num("cell", 0);
            if (f.cell <= 0 && resX > 1) f.cell = sizeX / (resX - 1);

            if (pkg.heightRaw != null && resX > 1 && resZ > 1 && pkg.heightRaw.Length == resX * resZ * 2)
            {
                f.resX = resX; f.resZ = resZ; f.exact = true;
                f.h = new float[resX * resZ];
                float k = f.maxHeight / 65535f;
                for (int i = 0; i < f.h.Length; i++) f.h[i] = (pkg.heightRaw[i * 2] | (pkg.heightRaw[i * 2 + 1] << 8)) * k;
                if (pkg.splatRaw != null && pkg.splatRaw.Length == resX * resZ) f.layers = pkg.splatRaw;
                return f;
            }

            if (pkg.heightRaw != null)
                Debug.LogWarning($"ProtoLevel: terrain_height.raw size ({pkg.heightRaw.Length} bytes) does not match resolution {resX}×{resZ}; using the coarse overview grid.");
            return FromOverview(f, t, sizeX, sizeZ);
        }

        /// <summary>Нет точной карты высот (например, world.json написан ИИ) — строим по overview.</summary>
        static HeightField FromOverview(HeightField f, Dictionary<string, object> t, float sizeX, float sizeZ)
        {
            var ov = t.Obj("overview");
            var xs = ov?.Arr("xs");
            var rows = ov?.Arr("heights");
            var lrows = ov?.Arr("layerMap");
            var chars = new Dictionary<char, byte>();
            foreach (var lo in t.Arr("layers"))
                if (lo is Dictionary<string, object> l && l.Str("char").Length > 0)
                    chars[l.Str("char")[0]] = (byte)l.Num("index", chars.Count);

            if (xs == null || rows == null || xs.Count < 2 || rows.Count < 2)
            {
                f.cell = Mathf.Max(1, sizeX / 64);
                f.resX = Mathf.RoundToInt(sizeX / f.cell) + 1;
                f.resZ = Mathf.RoundToInt(sizeZ / f.cell) + 1;
                f.h = new float[f.resX * f.resZ];
                float mean = t.Obj("stats")?.Num("meanHeight", 0) ?? 0;
                for (int i = 0; i < f.h.Length; i++) f.h[i] = mean;
                Debug.LogWarning("ProtoLevel: neither terrain_height.raw nor overview; the terrain is flat.");
                return f;
            }
            f.resX = xs.Count;
            f.resZ = rows.Count;
            f.minX = JsonExt.AsFloat(xs[0]);
            f.cell = JsonExt.AsFloat(xs[1]) - f.minX;
            f.h = new float[f.resX * f.resZ];
            f.layers = new byte[f.resX * f.resZ];
            // строки overview — с севера на юг
            for (int r = 0; r < rows.Count; r++)
            {
                var row = rows[r] as Dictionary<string, object>;
                var hs = row?.Arr("h");
                int zi = f.resZ - 1 - r;
                if (r == rows.Count - 1) f.minZ = row?.Num("z", f.minZ) ?? f.minZ;
                for (int c = 0; c < f.resX; c++) f.h[zi * f.resX + c] = hs != null && c < hs.Count ? JsonExt.AsFloat(hs[c]) : 0;
                var map = lrows != null && r < lrows.Count ? (lrows[r] as Dictionary<string, object>)?.Str("map") : null;
                if (map != null)
                    for (int c = 0; c < f.resX && c < map.Length; c++)
                        f.layers[zi * f.resX + c] = chars.TryGetValue(map[c], out var li) ? li : (byte)0;
            }
            Debug.LogWarning("ProtoLevel: terrain_height.raw not found; terrain built from the coarse overview grid in world.json.");
            return f;
        }

        public float Sample(float x, float z)
        {
            float fx = Mathf.Clamp((x - minX) / cell, 0, resX - 1);
            float fz = Mathf.Clamp((z - minZ) / cell, 0, resZ - 1);
            int x0 = Mathf.Min((int)fx, resX - 2), z0 = Mathf.Min((int)fz, resZ - 2);
            float tx = fx - x0, tz = fz - z0;
            int i = z0 * resX + x0;
            float a = Mathf.Lerp(h[i], h[i + 1], tx);
            float b = Mathf.Lerp(h[i + resX], h[i + resX + 1], tx);
            return Mathf.Lerp(a, b, tz);
        }

        public int Layer(float x, float z)
        {
            if (layers == null) return 0;
            int ix = Mathf.Clamp(Mathf.RoundToInt((x - minX) / cell), 0, resX - 1);
            int iz = Mathf.Clamp(Mathf.RoundToInt((z - minZ) / cell), 0, resZ - 1);
            return layers[iz * resX + ix];
        }
    }
}
