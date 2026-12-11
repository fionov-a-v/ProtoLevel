using UnityEngine;

namespace ProtoLevel
{
    /// <summary>Ассет-контейнер для мешей, созданных импортёром (стены, полосы дорог и рек, триггеры зон, заглушки).</summary>
    public class ProtoLevelMeshBundle : ScriptableObject
    {
        public Mesh[] meshes = new Mesh[0];
    }
}
