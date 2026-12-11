using System.Collections.Generic;
using UnityEngine;

namespace ProtoLevel
{
    /// <summary>
    /// Группа из ProtoLevel («Деревня», «Лес на севере»): родительский объект её стен, зон, путей, объектов и заметок.
    /// </summary>
    [DisallowMultipleComponent]
    public class ProtoLevelGroup : MonoBehaviour
    {
        [Tooltip("Group id from world.json (group_01…)")] public string id;
        public string displayName;
        [Tooltip("The group was hidden in the ProtoLevel editor (it is still active in the scene)")] public bool hiddenInEditor;

        /// <summary>Все сущности группы (включая неактивные).</summary>
        public List<ProtoLevelEntity> Members()
        {
            var list = new List<ProtoLevelEntity>();
            foreach (var e in GetComponentsInChildren<ProtoLevelEntity>(true)) if (e.group == id) list.Add(e);
            return list;
        }
    }
}
