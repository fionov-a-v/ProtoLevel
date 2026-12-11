using UnityEngine;

namespace ProtoLevel
{
    /// <summary>Стена ProtoLevel: ломаная по земле с высотой и толщиной (меш и коллайдер — на этом объекте).</summary>
    public class ProtoLevelWall : MonoBehaviour
    {
        [Tooltip("wall, half_wall, fence, cliff, boundary")] public string type = "wall";
        public float height = 3.5f;
        public float thickness = 0.5f;
        public bool closed;
        [Tooltip("Точки по земле в локальных координатах этого объекта")] public Vector3[] points = new Vector3[0];

        void OnDrawGizmos()
        {
            // невидимую границу показываем гизмо; у остальных и так есть меш
            if (type != "boundary" || points == null || points.Length < 2) return;
            Gizmos.color = ProtoLevelPalette.Wall(type);
            int n = closed ? points.Length : points.Length - 1;
            for (int i = 0; i < n; i++)
            {
                Vector3 a = transform.TransformPoint(points[i]), b = transform.TransformPoint(points[(i + 1) % points.Length]);
                Vector3 up = Vector3.up * height;
                Gizmos.DrawLine(a, b);
                Gizmos.DrawLine(a + up, b + up);
                Gizmos.DrawLine(a, a + up);
            }
        }
    }
}
