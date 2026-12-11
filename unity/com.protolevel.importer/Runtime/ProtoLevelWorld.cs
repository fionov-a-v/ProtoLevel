using System.Collections.Generic;
using UnityEngine;

namespace ProtoLevel
{
    /// <summary>Корень импортированного мира: откуда он и поиск сущностей по id/тегу/виду.</summary>
    [DisallowMultipleComponent]
    public class ProtoLevelWorld : MonoBehaviour
    {
        public string worldName;
        [Tooltip("Файл, из которого импортирован мир (для повторного импорта)")] public string sourceFile;
        public string importedAt;
        [Tooltip("Прямоугольник террейна: min (x, z)")] public Vector2 boundsMin;
        [Tooltip("Прямоугольник террейна: max (x, z)")] public Vector2 boundsMax;
        public float maxHeight;

        Dictionary<string, ProtoLevelEntity> _byId;

        public ProtoLevelEntity Find(string id)
        {
            if (string.IsNullOrEmpty(id)) return null;
            if (_byId == null || (_byId.TryGetValue(id, out var cached) && cached == null)) Rebuild();
            return _byId.TryGetValue(id, out var e) ? e : null;
        }

        public List<ProtoLevelEntity> WithTag(string tag)
        {
            var list = new List<ProtoLevelEntity>();
            foreach (var e in GetComponentsInChildren<ProtoLevelEntity>(true)) if (e.HasTag(tag)) list.Add(e);
            return list;
        }

        public List<ProtoLevelEntity> OfPreset(string preset)
        {
            var list = new List<ProtoLevelEntity>();
            foreach (var e in GetComponentsInChildren<ProtoLevelEntity>(true)) if (e.preset == preset) list.Add(e);
            return list;
        }

        /// <summary>Группа по id (group_01) или по названию («Деревня»); null, если нет.</summary>
        public ProtoLevelGroup Group(string idOrName)
        {
            foreach (var g in GetComponentsInChildren<ProtoLevelGroup>(true))
                if (g.id == idOrName || g.displayName == idOrName) return g;
            return null;
        }

        void Rebuild()
        {
            _byId = new Dictionary<string, ProtoLevelEntity>();
            foreach (var e in GetComponentsInChildren<ProtoLevelEntity>(true))
                if (!string.IsNullOrEmpty(e.id)) _byId[e.id] = e;
        }

        void OnDrawGizmosSelected()
        {
            Gizmos.color = new Color(1f, 1f, 1f, 0.5f);
            var c = new Vector3((boundsMin.x + boundsMax.x) / 2, maxHeight / 2, (boundsMin.y + boundsMax.y) / 2);
            Gizmos.DrawWireCube(c, new Vector3(boundsMax.x - boundsMin.x, maxHeight, boundsMax.y - boundsMin.y));
        }
    }
}
