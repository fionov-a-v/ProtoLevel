using System;
using UnityEngine;

namespace ProtoLevel
{
    public enum ProtoLevelLock { Update, KeepTransform, DontTouch }
    public enum ProtoLevelEntityType { Object, Wall, Zone, Path, Note }

    /// <summary>
    /// Данные сущности из ProtoLevel: id, тип, пресет, название, теги, заметка для ИИ.
    /// Висит на каждом импортированном объекте, стене, зоне, пути и заметке.
    /// </summary>
    [DisallowMultipleComponent]
    public class ProtoLevelEntity : MonoBehaviour
    {
        [Tooltip("Unique id from world.json")] public string id;
        public ProtoLevelEntityType type;
        [Tooltip("Kind: the kind of an object/zone/path or the type of a wall")] public string kind;
        [Tooltip("Object preset (house_small, tree, spawn_player…)")] public string preset;
        public string displayName;
        [Tooltip("ProtoLevel group id (empty means no group)")] public string group;
        public string[] tags = Array.Empty<string>();
        [Tooltip("Ids of related entities (who patrols, who is in the zone)")] public string[] refs = Array.Empty<string>();
        [TextArea(2, 6)] public string note;

        public ProtoLevelLock lockMode;
        public ProtoLevelWorld owner;
        [HideInInspector] public string importedName, visualKey, importedShape, importedData;
        [HideInInspector] public Vector3 importedPosition;
        [HideInInspector] public Quaternion importedRotation;
        [HideInInspector] public Transform importedParent;
        [HideInInspector] public bool disabledByImporter, retired;
        [HideInInspector] public System.Collections.Generic.List<UnityEngine.Object> generated = new System.Collections.Generic.List<UnityEngine.Object>();

        public bool HasTag(string tag) => Array.IndexOf(tags, tag) >= 0;
    }
}
