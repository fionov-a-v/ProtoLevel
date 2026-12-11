using System.Collections.Generic;
using UnityEngine;
using UnityEngine.Rendering;

namespace ProtoLevel.Importer
{
    /// <summary>Сборка простых мешей с плоским затенением; ориентация граней задаётся явно.</summary>
    public class MeshBuilder
    {
        readonly List<Vector3> _v = new List<Vector3>();
        readonly List<int> _t = new List<int>();
        readonly List<Vector2> _uv = new List<Vector2>();

        public int VertexCount => _v.Count;

        /// <summary>Треугольник, лицевая сторона которого смотрит по normal.</summary>
        public void TriN(Vector3 a, Vector3 b, Vector3 c, Vector3 normal)
        {
            // в Unity лицевая нормаль треугольника (a, b, c) = Cross(b - a, c - a)
            if (Vector3.Dot(Vector3.Cross(b - a, c - a), normal) < 0) { var tmp = b; b = c; c = tmp; }
            int i = _v.Count;
            _v.Add(a); _v.Add(b); _v.Add(c);
            _uv.Add(new Vector2(a.x + a.z, a.y)); _uv.Add(new Vector2(b.x + b.z, b.y)); _uv.Add(new Vector2(c.x + c.z, c.y));
            _t.Add(i); _t.Add(i + 1); _t.Add(i + 2);
        }

        /// <summary>Четырёхугольник a-b-c-d (по контуру), лицом по normal.</summary>
        public void QuadN(Vector3 a, Vector3 b, Vector3 c, Vector3 d, Vector3 normal)
        {
            TriN(a, b, c, normal);
            TriN(a, c, d, normal);
        }

        /// <summary>Треугольник выпуклого тела: лицом наружу от center.</summary>
        public void TriOut(Vector3 a, Vector3 b, Vector3 c, Vector3 center) => TriN(a, b, c, (a + b + c) / 3f - center);

        public void QuadOut(Vector3 a, Vector3 b, Vector3 c, Vector3 d, Vector3 center) =>
            QuadN(a, b, c, d, (a + b + c + d) / 4f - center);

        public Mesh Build(string name)
        {
            var m = new Mesh { name = name };
            if (_v.Count > 65000) m.indexFormat = IndexFormat.UInt32;
            m.SetVertices(_v);
            m.SetUVs(0, _uv);
            m.SetTriangles(_t, 0);
            m.RecalculateNormals();
            m.RecalculateBounds();
            return m;
        }
    }
}
