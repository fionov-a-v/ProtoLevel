using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace ProtoLevel.Importer
{
    /// <summary>
    /// Каталог префабов проекта для редактора ProtoLevel: Tools → ProtoLevel → Export Prefab Catalog….
    /// Для каждого префаба: путь, GUID, категория (папка), габарит по рендерерам, превью PNG.
    /// В редакторе каталог открывается кнопкой «Каталог Unity…»; объекты ссылаются на префаб полем prefab.
    /// </summary>
    public static class ProtoLevelCatalogExporter
    {
        const int PreviewSize = 96;
        const double PreviewTimeout = 30; // секунд на генерацию превью
        static bool running;

        [MenuItem("Tools/ProtoLevel/Export Prefab Catalog…", false, 20)]
        public static void ExportFromMenu()
        {
            if (running) { EditorUtility.DisplayDialog("ProtoLevel", "The catalog is already being built, wait for it to finish.", "OK"); return; }
            var abs = EditorUtility.OpenFolderPanel("Prefab folder (inside Assets)", Application.dataPath, "");
            if (string.IsNullOrEmpty(abs)) return;
            var folder = ToAssetPath(abs);
            if (folder == null)
            {
                EditorUtility.DisplayDialog("ProtoLevel", "Pick a folder inside this project's Assets.", "OK");
                return;
            }
            var save = EditorUtility.SaveFilePanel("Save prefab catalog", "", "protolevel_catalog.json", "json");
            if (string.IsNullOrEmpty(save)) return;
            Export(folder, save);
        }

        static string ToAssetPath(string abs)
        {
            abs = abs.Replace('\\', '/').TrimEnd('/');
            var data = Application.dataPath.Replace('\\', '/').TrimEnd('/'); // …/Project/Assets
            if (string.Equals(abs, data, StringComparison.OrdinalIgnoreCase)) return "Assets";
            if (abs.StartsWith(data + "/", StringComparison.OrdinalIgnoreCase)) return "Assets" + abs.Substring(data.Length);
            return null;
        }

        class Item
        {
            public string id, name, path, guid, category, color, preview; // preview: null — ждём, "" — нет
            public string[] labels;
            public Vector3 size, offset;
            public GameObject prefab;
        }

        /// <summary>Собрать каталог префабов из папки folder (путь вида Assets/…) и записать в outPath.</summary>
        public static void Export(string folder, string outPath)
        {
            var guids = AssetDatabase.FindAssets("t:Prefab", new[] { folder });
            if (guids.Length == 0)
            {
                EditorUtility.DisplayDialog("ProtoLevel", $"No prefabs in {folder}.", "OK");
                return;
            }
            AssetPreview.SetPreviewTextureCacheSize(Mathf.Max(256, guids.Length + 64));
            var items = new List<Item>();
            var ids = new HashSet<string>();
            var scene = EditorSceneManager.NewPreviewScene();
            try
            {
                for (int i = 0; i < guids.Length; i++)
                {
                    var path = AssetDatabase.GUIDToAssetPath(guids[i]);
                    if (EditorUtility.DisplayCancelableProgressBar("ProtoLevel: prefab catalog", path, (float)i / guids.Length)) return;
                    var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(path);
                    if (prefab == null) continue;
                    var it = new Item
                    {
                        name = prefab.name, path = path, guid = guids[i], prefab = prefab,
                        labels = AssetDatabase.GetLabels(prefab),
                        category = Category(folder, path),
                        id = UniqueId(Slug(prefab.name), ids),
                    };
                    Measure(prefab, scene, out it.size, out it.offset);
                    AssetPreview.GetAssetPreview(prefab); // запросить превью заранее — они готовятся асинхронно
                    items.Add(it);
                }
            }
            finally
            {
                EditorSceneManager.ClosePreviewScene(scene);
                EditorUtility.ClearProgressBar();
            }

            // Превью готовятся в фоне: ждём в EditorApplication.update, затем пишем файл.
            running = true;
            double start = EditorApplication.timeSinceStartup;
            EditorApplication.CallbackFunction tick = null;
            int lastPending = int.MaxValue;
            bool cancelled = false;
            tick = () =>
            {
                int pending = 0;
                try
                {
                    bool loading = AssetPreview.IsLoadingAssetPreviews();
                    foreach (var it in items)
                    {
                        if (it.preview != null) continue;
                        if (it.prefab == null) { it.preview = ""; continue; } // префаб удалили, пока ждали
                        var tex = AssetPreview.GetAssetPreview(it.prefab);
                        if (tex != null) Encode(tex, it);
                        else if (loading) pending++;
                        else it.preview = ""; // превью не будет (нет рендереров и т. п.)
                    }
                    // таймаут — только если превью перестали появляться
                    if (pending < lastPending) { lastPending = pending; start = EditorApplication.timeSinceStartup; }
                    bool timeout = EditorApplication.timeSinceStartup - start > PreviewTimeout;
                    if (pending > 0 && !timeout && !cancelled)
                    {
                        cancelled = EditorUtility.DisplayCancelableProgressBar("ProtoLevel: prefab previews",
                            $"Remaining: {pending} (Cancel writes the catalog without them)", 1f - (float)pending / items.Count);
                        return;
                    }
                }
                catch (Exception e)
                {
                    Debug.LogException(e);
                }
                EditorApplication.update -= tick;
                running = false;
                EditorUtility.ClearProgressBar();
                try
                {
                    System.IO.File.WriteAllText(outPath, ToJson(folder, items), new UTF8Encoding(false));
                    int withPreview = items.FindAll(x => !string.IsNullOrEmpty(x.preview)).Count;
                    Debug.Log($"ProtoLevel: prefab catalog, {items.Count} prefabs ({withPreview} with previews) → {outPath}");
                    EditorUtility.DisplayDialog("ProtoLevel",
                        $"Catalog: {items.Count} prefabs ({withPreview} with previews).\n{outPath}\n\n" +
                        "In the ProtoLevel editor: “Unity catalog…” in the Objects section.", "OK");
                    EditorUtility.RevealInFinder(outPath);
                }
                catch (Exception e)
                {
                    Debug.LogError("ProtoLevel: catalog not written: " + e.Message);
                    EditorUtility.DisplayDialog("ProtoLevel", "Catalog not written: " + e.Message, "OK");
                }
            };
            EditorApplication.update += tick;
        }

        /// <summary>Категория — первая папка под выбранной (Assets/Prefabs/Buildings/House.prefab → Buildings).</summary>
        static string Category(string root, string path)
        {
            var rel = path.Substring(Mathf.Min(path.Length, root.Length)).TrimStart('/');
            int slash = rel.IndexOf('/');
            if (slash > 0) return rel.Substring(0, slash);
            int last = root.LastIndexOf('/');
            return last >= 0 ? root.Substring(last + 1) : root;
        }

        static string Slug(string name)
        {
            var sb = new StringBuilder();
            foreach (var ch in name.ToLowerInvariant())
                sb.Append((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') ? ch : '_');
            var s = sb.ToString().Trim('_');
            while (s.Contains("__")) s = s.Replace("__", "_");
            return s.Length > 0 ? s : "prefab";
        }

        static string UniqueId(string id, HashSet<string> used)
        {
            var s = id;
            for (int n = 2; used.Contains(s); n++) s = $"{id}_{n}";
            used.Add(s);
            return s;
        }

        /// <summary>
        /// Габарит так же, как его меряет импортёр (LocalBounds): префаб под пустым родителем в нуле,
        /// собственные смещение и поворот корня сохраняются; AABB всех рендереров.
        /// offset — центр нижней грани габарита относительно опорной точки префаба.
        /// </summary>
        static void Measure(GameObject prefab, Scene scene, out Vector3 size, out Vector3 offset)
        {
            var fit = new GameObject("Fit");
            SceneManager.MoveGameObjectToScene(fit, scene);
            try
            {
                var inst = PrefabUtility.InstantiatePrefab(prefab, scene) as GameObject;
                if (inst == null) { size = Vector3.one; offset = Vector3.zero; return; }
                inst.transform.SetParent(fit.transform, false);
                inst.transform.localPosition = prefab.transform.localPosition;
                inst.transform.localRotation = prefab.transform.localRotation;
                bool any = false;
                var b = new Bounds();
                foreach (var r in inst.GetComponentsInChildren<Renderer>())
                {
                    if (!any) { b = r.bounds; any = true; }
                    else b.Encapsulate(r.bounds);
                }
                if (!any || b.size.y < 1e-4f)
                {
                    size = Vector3.one;
                    offset = Vector3.zero;
                    return;
                }
                size = b.size;
                offset = new Vector3(b.center.x, b.min.y, b.center.z);
            }
            finally
            {
                UnityEngine.Object.DestroyImmediate(fit);
            }
        }

        /// <summary>Превью → PNG 96×96 (data URL) и средний цвет центральной части.</summary>
        static void Encode(Texture2D src, Item it)
        {
            // без лишнего перевода гаммы: RT в том же цветовом пространстве, что и текстура превью
            var rw = src.isDataSRGB ? RenderTextureReadWrite.sRGB : RenderTextureReadWrite.Linear;
            var rt = RenderTexture.GetTemporary(PreviewSize, PreviewSize, 0, RenderTextureFormat.ARGB32, rw);
            var prev = RenderTexture.active;
            Texture2D t = null;
            try
            {
                Graphics.Blit(src, rt);
                RenderTexture.active = rt;
                t = new Texture2D(PreviewSize, PreviewSize, TextureFormat.RGBA32, false);
                t.ReadPixels(new Rect(0, 0, PreviewSize, PreviewSize), 0, 0);
                t.Apply();
                var px = t.GetPixels32();
                long r = 0, g = 0, bl = 0, n = 0;
                for (int y = PreviewSize / 4; y < PreviewSize * 3 / 4; y++)
                    for (int x = PreviewSize / 4; x < PreviewSize * 3 / 4; x++)
                    {
                        var c = px[y * PreviewSize + x];
                        if (c.a < 128) continue;
                        r += c.r; g += c.g; bl += c.b; n++;
                    }
                if (n > 0) it.color = $"#{r / n:x2}{g / n:x2}{bl / n:x2}";
                it.preview = "data:image/png;base64," + Convert.ToBase64String(t.EncodeToPNG());
            }
            catch (Exception e)
            {
                Debug.LogWarning($"ProtoLevel: preview of {it.path} not saved: {e.Message}");
                it.preview = "";
            }
            finally
            {
                RenderTexture.active = prev;
                RenderTexture.ReleaseTemporary(rt);
                if (t != null) UnityEngine.Object.DestroyImmediate(t);
            }
        }

        static string ToJson(string root, List<Item> items)
        {
            var sb = new StringBuilder();
            sb.Append("{\n  \"format\": \"protolevel/prefab-catalog\",\n  \"version\": 1,\n");
            sb.Append("  \"project\": ").Append(Q(Application.productName)).Append(",\n");
            sb.Append("  \"unity\": ").Append(Q(Application.unityVersion)).Append(",\n");
            sb.Append("  \"generatedAt\": ").Append(Q(DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture))).Append(",\n");
            sb.Append("  \"root\": ").Append(Q(root)).Append(",\n");
            sb.Append("  \"note\": ").Append(Q("size is the renderer bounds [x, y, z] in meters; offset is the center of the bottom face of the bounds relative to the prefab pivot. " +
                                                 "The importer places a ProtoLevel object that has a prefab field as this prefab: bottom of the bounds at pos, scale = size / bounds.")).Append(",\n");
            sb.Append("  \"items\": [\n");
            for (int i = 0; i < items.Count; i++)
            {
                var it = items[i];
                sb.Append("    {\"id\": ").Append(Q(it.id))
                  .Append(", \"name\": ").Append(Q(it.name))
                  .Append(", \"path\": ").Append(Q(it.path))
                  .Append(", \"guid\": ").Append(Q(it.guid))
                  .Append(", \"category\": ").Append(Q(it.category))
                  .Append(", \"labels\": [");
                for (int l = 0; l < it.labels.Length; l++) sb.Append(l > 0 ? ", " : "").Append(Q(it.labels[l]));
                sb.Append("], \"size\": ").Append(V(it.size))
                  .Append(", \"offset\": ").Append(V(it.offset));
                if (!string.IsNullOrEmpty(it.color)) sb.Append(", \"color\": ").Append(Q(it.color));
                if (!string.IsNullOrEmpty(it.preview)) sb.Append(", \"preview\": ").Append(Q(it.preview));
                sb.Append(i < items.Count - 1 ? "},\n" : "}\n");
            }
            sb.Append("  ]\n}\n");
            return sb.ToString();
        }

        static string V(Vector3 v) => $"[{F(v.x)}, {F(v.y)}, {F(v.z)}]";

        static string F(float x) => float.IsNaN(x) || float.IsInfinity(x) ? "0" : x.ToString("0.###", CultureInfo.InvariantCulture);

        static string Q(string s)
        {
            if (s == null) return "\"\"";
            var sb = new StringBuilder("\"");
            foreach (var c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
                        else sb.Append(c);
                        break;
                }
            }
            return sb.Append('"').ToString();
        }
    }
}
