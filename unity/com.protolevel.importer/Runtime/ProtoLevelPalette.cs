using System.Collections.Generic;
using UnityEngine;

namespace ProtoLevel
{
    /// <summary>Цвета типов ProtoLevel (как в редакторе) — для гизмо и материалов.</summary>
    public static class ProtoLevelPalette
    {
        static readonly Dictionary<string, string> Zones = new Dictionary<string, string>
        {
            { "area", "#ffffff" }, { "combat", "#e0483e" }, { "safe", "#3ccf6a" }, { "trigger", "#ffb020" },
            { "spawn_area", "#b04ae0" }, { "quest", "#4da3ff" }, { "restricted", "#40444c" },
        };
        static readonly Dictionary<string, string> Paths = new Dictionary<string, string>
        {
            { "route", "#3ccf6a" }, { "patrol", "#e0483e" }, { "arrow", "#ffd84a" }, { "road", "#7a6248" }, { "river", "#3f79b5" },
        };
        static readonly Dictionary<string, string> Surfaces = new Dictionary<string, string>
        {
            { "asphalt", "#4b4c52" }, { "gravel", "#9d9282" }, { "dirt", "#86653f" }, { "trail", "#b0956a" },
        };
        static readonly Dictionary<string, string> Walls = new Dictionary<string, string>
        {
            { "wall", "#b8b0a2" }, { "half_wall", "#d2c7b2" }, { "fence", "#9b7b52" }, { "cliff", "#6f6a63" }, { "boundary", "#ff4fd8" },
        };

        public static Color Hex(string hex, Color fallback)
        {
            return !string.IsNullOrEmpty(hex) && ColorUtility.TryParseHtmlString(hex, out var c) ? c : fallback;
        }

        static Color From(Dictionary<string, string> d, string key)
        {
            return key != null && d.TryGetValue(key, out var hex) ? Hex(hex, Color.white) : Color.white;
        }

        public static Color Zone(string kind) => From(Zones, kind);
        public static Color Wall(string type) => From(Walls, type);
        public static Color Surface(string surface) => From(Surfaces, surface ?? "dirt");
        public static Color Path(string kind, string surface) => kind == "road" ? Surface(surface) : From(Paths, kind);
    }
}
