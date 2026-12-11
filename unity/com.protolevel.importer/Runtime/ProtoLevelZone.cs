using System.Collections.Generic;
using UnityEngine;
using UnityEngine.Events;

namespace ProtoLevel
{
    /// <summary>
    /// Зона ProtoLevel: многоугольник на земле (по вертикали не ограничен).
    /// Contains() — проверка точки. Если у зоны есть триггер-коллайдеры (дочерние призмы),
    /// события onEnter/onExit срабатывают по объектам с тегом filterTag (пусто — любые).
    /// </summary>
    public class ProtoLevelZone : MonoBehaviour
    {
        public string kind = "area";
        [Tooltip("Вершины многоугольника (x, z) в локальных координатах этого объекта")]
        public Vector2[] polygon = new Vector2[0];
        [Tooltip("Реагировать только на объекты с этим тегом (пусто — на любые)")]
        public string filterTag = "Player";
        public UnityEvent<Collider> onEnter = new UnityEvent<Collider>();
        public UnityEvent<Collider> onExit = new UnityEvent<Collider>();

        // одна зона = несколько выпуклых призм; считаем касания, чтобы событие было одно
        readonly Dictionary<Collider, int> _inside = new Dictionary<Collider, int>();

        /// <summary>Лежит ли мировая точка внутри многоугольника (высота не важна).</summary>
        public bool Contains(Vector3 worldPoint)
        {
            var p = transform.InverseTransformPoint(worldPoint);
            bool inside = false;
            for (int i = 0, j = polygon.Length - 1; i < polygon.Length; j = i++)
            {
                Vector2 a = polygon[i], b = polygon[j];
                if ((a.y > p.z) != (b.y > p.z) && p.x < (b.x - a.x) * (p.z - a.y) / (b.y - a.y) + a.x) inside = !inside;
            }
            return inside;
        }

        bool Accept(Collider other) => string.IsNullOrEmpty(filterTag) || other.CompareTag(filterTag);

        void OnTriggerEnter(Collider other)
        {
            if (!Accept(other)) return;
            _inside.TryGetValue(other, out var n);
            _inside[other] = n + 1;
            if (n == 0) onEnter.Invoke(other);
        }

        void OnTriggerExit(Collider other)
        {
            if (!Accept(other) || !_inside.TryGetValue(other, out var n)) return;
            if (n <= 1) { _inside.Remove(other); onExit.Invoke(other); }
            else _inside[other] = n - 1;
        }

        void OnDrawGizmos()
        {
            if (polygon == null || polygon.Length < 2) return;
            var c = ProtoLevelPalette.Zone(kind);
            Gizmos.color = c;
            for (int i = 0; i < polygon.Length; i++)
            {
                Vector2 a = polygon[i], b = polygon[(i + 1) % polygon.Length];
                Vector3 wa = transform.TransformPoint(new Vector3(a.x, 0.3f, a.y));
                Vector3 wb = transform.TransformPoint(new Vector3(b.x, 0.3f, b.y));
                Gizmos.DrawLine(wa, wb);
                Gizmos.DrawLine(wa, wa + Vector3.up * 3f);
            }
        }
    }
}
