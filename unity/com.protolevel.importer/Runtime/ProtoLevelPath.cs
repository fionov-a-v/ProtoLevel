using UnityEngine;

namespace ProtoLevel
{
    /// <summary>
    /// Путь ProtoLevel: маршрут игрока, патруль, стрелка, дорога, река.
    /// Точки лежат на земле, направление движения = порядок точек.
    /// </summary>
    public class ProtoLevelPath : MonoBehaviour
    {
        public string kind = "route";
        [Tooltip("Road surface: asphalt, gravel, dirt, trail (road only)")] public string surface;
        [Tooltip("Strip width, m (roads and rivers); for a river with widths — the largest")] public float width;
        [Tooltip("River width at each point, m (empty: width everywhere); it changes smoothly between points")] public float[] widths = new float[0];
        [Tooltip("Id of the river this one flows into (a tributary); its last point lies on that river")] public string joins;
        public bool closed;
        [Tooltip("Points in this object's local coordinates")] public Vector3[] points = new Vector3[0];

        public int Count => points.Length;

        public Vector3 GetPoint(int i) => transform.TransformPoint(points[i]);

        public float Length
        {
            get
            {
                float len = 0;
                int n = closed ? points.Length : points.Length - 1;
                for (int i = 0; i < n; i++) len += Vector3.Distance(points[i], points[(i + 1) % points.Length]);
                return len;
            }
        }

        /// <summary>Мировая точка на расстоянии distance вдоль пути (для замкнутого — по кругу).</summary>
        public Vector3 Evaluate(float distance)
        {
            if (points.Length == 0) return transform.position;
            if (points.Length == 1) return GetPoint(0);
            float total = Length;
            if (closed && total > 0) distance = Mathf.Repeat(distance, total);
            int n = closed ? points.Length : points.Length - 1;
            for (int i = 0; i < n; i++)
            {
                Vector3 a = points[i], b = points[(i + 1) % points.Length];
                float seg = Vector3.Distance(a, b);
                if (distance <= seg || i == n - 1)
                    return transform.TransformPoint(Vector3.Lerp(a, b, seg > 0 ? Mathf.Clamp01(distance / seg) : 0));
                distance -= seg;
            }
            return GetPoint(points.Length - 1);
        }

        void OnDrawGizmos()
        {
            if (points == null || points.Length < 2) return;
            Gizmos.color = ProtoLevelPalette.Path(kind, surface);
            bool arrows = kind != "road";
            int n = closed ? points.Length : points.Length - 1;
            for (int i = 0; i < n; i++)
            {
                Vector3 a = GetPoint(i) + Vector3.up * 0.4f, b = GetPoint((i + 1) % points.Length) + Vector3.up * 0.4f;
                Gizmos.DrawLine(a, b);
                if (!arrows) continue;
                Vector3 d = b - a;
                if (d.sqrMagnitude < 0.01f) continue;
                Vector3 dir = d.normalized, side = Vector3.Cross(Vector3.up, dir) * 0.6f;
                Vector3 m = Vector3.Lerp(a, b, 0.5f);
                Gizmos.DrawLine(m + dir * 0.9f, m - dir * 0.3f + side);
                Gizmos.DrawLine(m + dir * 0.9f, m - dir * 0.3f - side);
            }
        }
    }
}
