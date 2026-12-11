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
            [Tooltip("Префаб как есть, опорная точка префаба — в pos объекта")] KeepPrefabScale,
            [Tooltip("Равномерно масштабировать до высоты size[1] из эскиза, низ — на землю")] FitHeight,
            [Tooltip("Растянуть до габарита size из эскиза, низ — на землю")] FitBounds,
        }

        [Serializable]
        public class Entry
        {
            [Tooltip("id пресета ProtoLevel: house_small, tree, rock, spawn_player…")] public string preset;
            [Tooltip("Необязательно: правило только для объектов с этим тегом")] public string tag;
            [Tooltip("Один или несколько вариантов; выбирается стабильно по id объекта")] public GameObject[] prefabs = new GameObject[0];
            public Fit fit = Fit.KeepPrefabScale;
            [Tooltip("Случайный (по id) поворот вокруг Y — для деревьев и камней")] public bool randomYaw;
            [Tooltip("Оставить заглушку-коллайдер ProtoLevel вместе с префабом")] public bool keepBlockoutCollider;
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

        [ContextMenu("Добавить строки для всех пресетов ProtoLevel")]
        void AddAllPresets()
        {
            foreach (var id in Shapes.KnownPresetIds)
                if (!entries.Exists(e => e.preset == id && string.IsNullOrEmpty(e.tag)))
                    entries.Add(new Entry { preset = id, randomYaw = id.StartsWith("tree") || id == "rock" || id == "bush" });
            UnityEditor.EditorUtility.SetDirty(this);
        }
    }
}
