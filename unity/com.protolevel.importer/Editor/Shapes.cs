using System.Collections.Generic;
using UnityEngine;

namespace ProtoLevel.Importer
{
    /// <summary>
    /// Заглушки (блокаут) для пресетов ProtoLevel — те же формы, что в редакторе.
    /// Все формы задаются в единичном объёме: x, z ∈ [-0.5, 0.5], y ∈ [0, 1]; лицевая сторона — +Z.
    /// Контейнер "Blockout" масштабируется до size объекта.
    /// </summary>
    public static class Shapes
    {
        public enum PartType { Cube, Cylinder, Sphere, Capsule, Cone, Ramp, Roof, Rock }
        public enum Col { None, Native, ConvexMesh }

        public struct Part
        {
            public PartType type;
            public Vector3 center, dims, euler;
            public string color;   // null — основной цвет объекта
            public float shade;    // множитель яркости (0 — не менять)
            public Col col;
        }

        public class PresetInfo
        {
            public string kind, shape, color;
            public Vector3 size;
        }

        /// <summary>Пресеты редактора (на случай, если в world.json нет секции presets).</summary>
        public static readonly Dictionary<string, PresetInfo> Presets = new Dictionary<string, PresetInfo>
        {
            { "block", P("structure", "box", "#9aa3ad", 2, 2, 2) },
            { "platform", P("structure", "box", "#8c96a0", 6, 0.5f, 6) },
            { "ramp", P("structure", "ramp", "#a7aeb6", 4, 2, 6) },
            { "stairs", P("structure", "stairs", "#a7aeb6", 2, 3, 4) },
            { "pillar", P("structure", "cylinder", "#b3b7bc", 1, 4, 1) },
            { "house_small", P("building", "house", "#c9b38f", 8, 5, 6) },
            { "house_large", P("building", "house", "#bfa178", 12, 7, 10) },
            { "tower", P("building", "tower", "#a89e90", 5, 15, 5) },
            { "tree", P("vegetation", "tree", "#4f8a3a", 4, 7, 4) },
            { "tree_pine", P("vegetation", "pine", "#2f6b3a", 3, 10, 3) },
            { "bush", P("vegetation", "bush", "#5a9645", 2, 1.4f, 2) },
            { "rock", P("rock", "rock", "#8a8a86", 3, 2, 3) },
            { "cliff", P("rock", "rock", "#77736d", 10, 8, 8) },
            { "crate", P("prop", "box", "#b08850", 1, 1, 1) },
            { "barrel", P("prop", "cylinder", "#8a5a35", 0.8f, 1.2f, 0.8f) },
            { "light", P("prop", "lamp", "#ffd36b", 0.4f, 3, 0.4f) },
            { "spawn_player", P("gameplay", "spawn", "#3ccf6a", 1.2f, 2, 1.2f) },
            { "spawn_enemy", P("gameplay", "spawn", "#e0483e", 1.2f, 2, 1.2f) },
            { "npc", P("gameplay", "capsule", "#4da3ff", 0.7f, 1.8f, 0.7f) },
            { "loot", P("gameplay", "chest", "#e8b830", 1, 0.8f, 0.6f) },
            { "objective", P("gameplay", "flag", "#ff7a1a", 1, 3, 1) },
            { "checkpoint", P("gameplay", "flag", "#22c2c2", 1, 3, 1) },
        };

        public static IEnumerable<string> KnownPresetIds => Presets.Keys;

        static PresetInfo P(string kind, string shape, string color, float x, float y, float z) =>
            new PresetInfo { kind = kind, shape = shape, color = color, size = new Vector3(x, y, z) };

        static Part Pt(PartType t, float cx, float cy, float cz, float dx, float dy, float dz, string color = null,
            Col col = Col.None, float shade = 0f, Vector3 euler = default) =>
            new Part { type = t, center = new Vector3(cx, cy, cz), dims = new Vector3(dx, dy, dz), color = color, col = col, shade = shade, euler = euler };

        /// <summary>Части формы. Коллайдеры: Native — родной коллайдер примитива, ConvexMesh — выпуклый меш.</summary>
        public static List<Part> PartsOf(string shape)
        {
            var L = new List<Part>();
            switch (shape)
            {
                case "box": L.Add(Pt(PartType.Cube, 0, .5f, 0, 1, 1, 1, col: Col.Native)); break;
                case "cylinder": L.Add(Pt(PartType.Cylinder, 0, .5f, 0, 1, 1, 1, col: Col.ConvexMesh)); break;
                case "bush": L.Add(Pt(PartType.Sphere, 0, .5f, 0, 1, 1, 1)); break;
                case "ramp": L.Add(Pt(PartType.Ramp, 0, .5f, 0, 1, 1, 1, col: Col.ConvexMesh)); break;
                case "stairs":
                {
                    const int n = 6;
                    for (int i = 0; i < n; i++)
                    {
                        float h = (i + 1f) / n, d = 1f / n;
                        L.Add(Pt(PartType.Cube, 0, h / 2, d * (i + .5f) - .5f, 1, h, d, col: Col.Native, shade: i % 2 == 1 ? 0 : 0.9f));
                    }
                    break;
                }
                case "house":
                    L.Add(Pt(PartType.Cube, 0, .31f, 0, 1, .62f, 1, col: Col.Native));
                    L.Add(Pt(PartType.Roof, 0, .81f, 0, 1.08f, .38f, 1.08f, "#a0493a", Col.ConvexMesh));
                    L.Add(Pt(PartType.Cube, 0, .17f, .5f, .18f, .34f, .04f, "#3b2a1e"));
                    break;
                case "tower":
                    L.Add(Pt(PartType.Cylinder, 0, .41f, 0, .95f, .82f, .95f, col: Col.Native));
                    L.Add(Pt(PartType.Cylinder, 0, .85f, 0, 1.1f, .06f, 1.1f, shade: .8f));
                    L.Add(Pt(PartType.Cone, 0, .94f, 0, 1.16f, .12f, 1.16f, "#8f3d31"));
                    L.Add(Pt(PartType.Cube, 0, .05f, .48f, .16f, .1f, .04f, "#3b2a1e"));
                    break;
                case "tree":
                    L.Add(Pt(PartType.Cylinder, 0, .2f, 0, .14f, .4f, .14f, "#6b4a2d", Col.Native));
                    L.Add(Pt(PartType.Sphere, 0, .64f, 0, 1, .7f, 1));
                    break;
                case "pine":
                    L.Add(Pt(PartType.Cylinder, 0, .1f, 0, .12f, .2f, .12f, "#5e4128", Col.Native));
                    L.Add(Pt(PartType.Cone, 0, .575f, 0, 1, .85f, 1));
                    break;
                case "rock": L.Add(Pt(PartType.Rock, 0, .45f, 0, 1, 1, 1, col: Col.ConvexMesh)); break;
                case "lamp":
                    L.Add(Pt(PartType.Cylinder, 0, .425f, 0, .24f, .85f, .24f, "#3a3a3a", Col.Native));
                    L.Add(Pt(PartType.Sphere, 0, .92f, 0, .8f, .1f, .8f));
                    break;
                case "spawn":
                    L.Add(Pt(PartType.Cylinder, 0, .015f, 0, 1, .03f, 1));
                    // плоская стрелка-конус, остриём в +Z
                    L.Add(Pt(PartType.Cone, 0, .05f, .2f, .5f, .5f, .125f, shade: .6f, euler: new Vector3(90, 0, 0)));
                    L.Add(Pt(PartType.Cylinder, 0, .45f, 0, .08f, .8f, .08f));
                    L.Add(Pt(PartType.Sphere, 0, .9f, 0, .3f, .3f, .3f));
                    break;
                case "capsule":
                    L.Add(Pt(PartType.Capsule, 0, .5f, 0, 1, 1, 1));
                    L.Add(Pt(PartType.Cube, 0, .8f, .45f, .4f, .08f, .3f, "#1c2733"));
                    break;
                case "chest":
                    L.Add(Pt(PartType.Cube, 0, .31f, 0, 1, .62f, 1, shade: .7f, col: Col.Native));
                    L.Add(Pt(PartType.Cube, 0, .74f, 0, 1.04f, .3f, 1.04f, col: Col.Native));
                    L.Add(Pt(PartType.Cube, 0, .62f, .52f, .14f, .2f, .06f, "#3a2c10"));
                    break;
                case "flag":
                    L.Add(Pt(PartType.Cube, 0, .02f, 0, .5f, .04f, .5f, "#555555"));
                    L.Add(Pt(PartType.Cylinder, 0, .5f, 0, .08f, 1, .08f, "#dddddd"));
                    L.Add(Pt(PartType.Cube, .27f, .84f, 0, .5f, .28f, .03f));
                    break;
                default: L.Add(Pt(PartType.Cube, 0, .5f, 0, 1, 1, 1, col: Col.Native)); break;
            }
            return L;
        }

        // ---------- единичные меши: всё в кубе [-0.5, 0.5]³ ----------

        public static Mesh BuildUnitMesh(PartType t)
        {
            var b = new MeshBuilder();
            switch (t)
            {
                case PartType.Cone:
                {
                    const int seg = 16;
                    var apex = new Vector3(0, .5f, 0);
                    var bc = new Vector3(0, -.5f, 0);
                    var inner = new Vector3(0, -.25f, 0);
                    for (int i = 0; i < seg; i++)
                    {
                        float a0 = i * Mathf.PI * 2 / seg, a1 = (i + 1) * Mathf.PI * 2 / seg;
                        var p0 = new Vector3(Mathf.Cos(a0) * .5f, -.5f, Mathf.Sin(a0) * .5f);
                        var p1 = new Vector3(Mathf.Cos(a1) * .5f, -.5f, Mathf.Sin(a1) * .5f);
                        b.TriOut(p0, p1, apex, inner);
                        b.TriN(bc, p0, p1, Vector3.down);
                    }
                    return b.Build("pl_cone");
                }
                case PartType.Ramp:
                {
                    Vector3 A = new Vector3(-.5f, -.5f, -.5f), B = new Vector3(.5f, -.5f, -.5f), C = new Vector3(.5f, -.5f, .5f),
                        D = new Vector3(-.5f, -.5f, .5f), E = new Vector3(-.5f, .5f, .5f), F = new Vector3(.5f, .5f, .5f);
                    var c = new Vector3(0, -.17f, .17f);
                    b.QuadOut(A, B, C, D, c);
                    b.QuadOut(D, C, F, E, c);
                    b.QuadOut(A, B, F, E, c);
                    b.TriOut(A, D, E, c);
                    b.TriOut(B, C, F, c);
                    return b.Build("pl_ramp");
                }
                case PartType.Roof:
                {
                    Vector3 a = new Vector3(-.5f, -.5f, -.5f), bb = new Vector3(.5f, -.5f, -.5f), c = new Vector3(.5f, -.5f, .5f),
                        d = new Vector3(-.5f, -.5f, .5f), e = new Vector3(-.5f, .5f, 0), f = new Vector3(.5f, .5f, 0);
                    var ctr = new Vector3(0, -.2f, 0);
                    b.QuadOut(a, bb, c, d, ctr);
                    b.QuadOut(d, c, f, e, ctr);
                    b.QuadOut(a, bb, f, e, ctr);
                    b.TriOut(a, d, e, ctr);
                    b.TriOut(bb, c, f, ctr);
                    return b.Build("pl_roof");
                }
                case PartType.Rock:
                {
                    foreach (var tri in IcoSphere(1))
                        b.TriOut(Jitter(tri[0]), Jitter(tri[1]), Jitter(tri[2]), Vector3.zero);
                    return b.Build("pl_rock");
                }
                default: return null;
            }
        }

        static Vector3 Jitter(Vector3 p)
        {
            float s = Mathf.Sin(p.x * 91.7f + p.y * 47.3f + p.z * 13.1f) * 43758.5453f;
            return p * (0.82f + 0.3f * (s - Mathf.Floor(s)));
        }

        /// <summary>Икосфера радиуса 0.5: список треугольников.</summary>
        static List<Vector3[]> IcoSphere(int subdiv)
        {
            float t = (1f + Mathf.Sqrt(5f)) / 2f;
            var v = new[]
            {
                new Vector3(-1, t, 0), new Vector3(1, t, 0), new Vector3(-1, -t, 0), new Vector3(1, -t, 0),
                new Vector3(0, -1, t), new Vector3(0, 1, t), new Vector3(0, -1, -t), new Vector3(0, 1, -t),
                new Vector3(t, 0, -1), new Vector3(t, 0, 1), new Vector3(-t, 0, -1), new Vector3(-t, 0, 1),
            };
            int[] f =
            {
                0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
                3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1,
            };
            var tris = new List<Vector3[]>();
            for (int i = 0; i < f.Length; i += 3)
                tris.Add(new[] { v[f[i]].normalized * .5f, v[f[i + 1]].normalized * .5f, v[f[i + 2]].normalized * .5f });
            for (int s = 0; s < subdiv; s++)
            {
                var next = new List<Vector3[]>();
                foreach (var tr in tris)
                {
                    Vector3 ab = ((tr[0] + tr[1]) / 2).normalized * .5f, bc = ((tr[1] + tr[2]) / 2).normalized * .5f,
                        ca = ((tr[2] + tr[0]) / 2).normalized * .5f;
                    next.Add(new[] { tr[0], ab, ca });
                    next.Add(new[] { ab, tr[1], bc });
                    next.Add(new[] { ca, bc, tr[2] });
                    next.Add(new[] { ab, bc, ca });
                }
                tris = next;
            }
            return tris;
        }
    }
}
