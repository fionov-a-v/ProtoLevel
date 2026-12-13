using System.Collections.Generic;
using UnityEngine;

namespace ProtoLevel
{
    /// <summary>Корень импортированного мира: откуда он и поиск сущностей по id/тегу/виду.</summary>
    [DisallowMultipleComponent]
    public class ProtoLevelWorld : MonoBehaviour
    {
        [System.Serializable]
        public class TreePrototypeRef
        {
            public TerrainData tile;
            public GameObject prefab;
            public int index;
        }

        public string importerVersion, assetFolder;
        // Undo возвращает ревизию вместе со сценой. Сами файлы в сцену не сериализуем.
        [HideInInspector] public string snapshotRevision;
        [HideInInspector] public string lastOptionsJson, scatterKey, terrainKey;
        [HideInInspector] public List<TreePrototypeRef> ownTreePrototypes = new List<TreePrototypeRef>();
        public string worldName;
        [Tooltip("File the world was imported from (for reimport)")] public string sourceFile;
        public string importedAt;
        [Tooltip("Terrain rectangle: min (x, z)")] public Vector2 boundsMin;
        [Tooltip("Terrain rectangle: max (x, z)")] public Vector2 boundsMax;
        public float maxHeight;

        Dictionary<string, ProtoLevelEntity> _byId;
        int _indexedCount; // число трансформов иерархии, когда строился индекс

        public ProtoLevelEntity Find(string id)
        {
            if (string.IsNullOrEmpty(id)) return null;
            // Промах пересобирает индекс, только если иерархия с тех пор изменилась (Undo вернул объект,
            // импорт добавил новые): поиск отсутствующих id в цикле не обходит весь мир на каждом вызове.
            bool stale = _byId == null || (_byId.TryGetValue(id, out var cached)
                ? cached == null || cached.id != id || cached.retired
                : transform.hierarchyCount != _indexedCount);
            if (stale) Rebuild();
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

        public void InvalidateIndex() => _byId = null;

        public void Rebuild()
        {
            _byId = new Dictionary<string, ProtoLevelEntity>();
            _indexedCount = transform.hierarchyCount;
            foreach (var e in GetComponentsInChildren<ProtoLevelEntity>(true))
                if (!e.retired && !string.IsNullOrEmpty(e.id) && !_byId.ContainsKey(e.id)) _byId[e.id] = e;
        }

        void OnDrawGizmosSelected()
        {
            Gizmos.color = new Color(1f, 1f, 1f, 0.5f);
            var c = new Vector3((boundsMin.x + boundsMax.x) / 2, maxHeight / 2, (boundsMin.y + boundsMax.y) / 2);
            Gizmos.DrawWireCube(c, new Vector3(boundsMax.x - boundsMin.x, maxHeight, boundsMax.y - boundsMin.y));
        }
    }
}
