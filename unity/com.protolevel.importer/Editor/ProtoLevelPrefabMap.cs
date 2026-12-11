using System;
using System.Collections.Generic;
using UnityEngine;

namespace ProtoLevel.Importer
{
    /// <summary>
    /// Какие префабы ставить вместо заглушек. Создать: Assets → Create → ProtoLevel → Prefab Map.
    /// Правило с тегом важнее правила без тега: например, house_small + тег "tavern" → префаб таверны.
    /// </summary>
    [CreateAssetMenu(fileName = "ProtoLevelPrefabMap", menuName = "ProtoLevel/Prefab Map")]
    public class ProtoLevelPrefabMap : ScriptableObject
    {
        public enum Fit
        {
            [Tooltip("Prefab as is, prefab pivot at the object's pos")] KeepPrefabScale,
            [Tooltip("Scale uniformly to the sketch height size[1], bottom on the ground")] FitHeight,
            [Tooltip("Stretch to the sketch bounds size, bottom on the ground")] FitBounds,
        }

        [Serializable]
        public class Entry
        {
            [Tooltip("ProtoLevel preset id: house_small, tree, rock, spawn_player…")] public string preset;
            [Tooltip("Optional: apply the rule only to objects with this tag")] public string tag;
            [Tooltip("One or more variants; picked deterministically by object id")] public GameObject[] prefabs = new GameObject[0];
            public Fit fit = Fit.KeepPrefabScale;
            [Tooltip("Random (by id) rotation around Y, for trees and rocks")] public bool randomYaw;
            [Tooltip("Keep the ProtoLevel placeholder collider together with the prefab")] public bool keepBlockoutCollider;
        }

        public List<Entry> entries = new List<Entry>();

        public Entry Find(string preset, string[] tags)
        {
            Entry fallback = null;
            foreach (var e in entries)
            {
                if (e == null || e.preset != preset || e.prefabs == null || e.prefabs.Length == 0) continue;
                if (string.IsNullOrEmpty(e.tag)) { if (fallback == null) fallback = e; continue; }
                if (tags != null && Array.IndexOf(tags, e.tag) >= 0) return e;
            }
            return fallback;
        }

        [ContextMenu("Add rows for all ProtoLevel presets")]
        void AddAllPresets()
        {
            foreach (var id in Shapes.KnownPresetIds)
                if (!entries.Exists(e => e.preset == id && string.IsNullOrEmpty(e.tag)))
                    entries.Add(new Entry { preset = id, randomYaw = id.StartsWith("tree") || id == "rock" || id == "bush" });
            UnityEditor.EditorUtility.SetDirty(this);
        }
    }
}
