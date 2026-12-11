using UnityEngine;

namespace ProtoLevel
{
    /// <summary>Заметка-стикер из ProtoLevel. В игре не видна; в редакторе — жёлтая метка с текстом.</summary>
    public class ProtoLevelNote : MonoBehaviour
    {
        [TextArea(3, 10)] public string text;
        [Tooltip("id сущности, к которой относится заметка")] public string attachedTo;
        public ProtoLevelEntity target;

        void OnDrawGizmos()
        {
            Gizmos.color = new Color(1f, 0.85f, 0.29f);
            Vector3 p = transform.position;
            Gizmos.DrawLine(p, p + Vector3.up * 3f);
            Gizmos.DrawSphere(p + Vector3.up * 3f, 0.25f);
            if (target != null) Gizmos.DrawLine(p + Vector3.up * 3f, target.transform.position + Vector3.up);
#if UNITY_EDITOR
            var style = new GUIStyle(UnityEditor.EditorStyles.helpBox) { fontSize = 11, wordWrap = true, fixedWidth = 220 };
            UnityEditor.Handles.Label(p + Vector3.up * 3.4f, text, style);
#endif
        }
    }
}
