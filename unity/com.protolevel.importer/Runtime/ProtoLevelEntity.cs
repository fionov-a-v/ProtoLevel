using System;
using UnityEngine;

namespace ProtoLevel
{
    public enum ProtoLevelEntityType { Object, Wall, Zone, Path, Note }

    /// <summary>
    /// Данные сущности из ProtoLevel: id, тип, пресет, название, теги, заметка для ИИ.
    /// Висит на каждом импортированном объекте, стене, зоне, пути и заметке.
    /// </summary>
    [DisallowMultipleComponent]
    public class ProtoLevelEntity : MonoBehaviour
    {
        [Tooltip("Уникальный id из world.json")] public string id;
        public ProtoLevelEntityType type;
        [Tooltip("Вид: kind объекта/зоны/пути или type стены")] public string kind;
        [Tooltip("Пресет объекта (house_small, tree, spawn_player…)")] public string preset;
        public string displayName;
        [Tooltip("id группы ProtoLevel (пусто — без группы)")] public string group;
        public string[] tags = Array.Empty<string>();
        [Tooltip("id связанных сущностей (кто патрулирует, кто в зоне)")] public string[] refs = Array.Empty<string>();
        [TextArea(2, 6)] public string note;

        public bool HasTag(string tag) => Array.IndexOf(tags, tag) >= 0;
    }
}
