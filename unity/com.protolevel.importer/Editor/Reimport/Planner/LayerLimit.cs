using System.Collections.Generic;

namespace ProtoLevel.Planner
{
    /// <summary>Слой террейна на одном тайле.</summary>
    public sealed class PaintLayer
    {
        public string id;
        public bool own;      // слой создал импортёр; чужие слои не трогаем
        public float area;    // сколько им закрашено (сумма весов)
        public int r, g, b;
    }

    /// <summary>
    /// Сокращает слои тайла до предела шейдера. HDRP рисует не больше 8 слоёв, а лишние молча пропускает.
    /// </summary>
    public static class LayerLimit
    {
        /// <summary>
        /// Для каждого слоя: его индекс, если он остаётся; индекс слоя, которым он будет закрашен; -1, если слой
        /// на тайле не нужен. Сначала уходят незакрашенные слои импортёра, потом самые похожие по цвету сливаются
        /// попарно: меньший по площади в больший. Если чужих слоёв слишком много, предел может быть превышен.
        /// </summary>
        public static int[] Fit(IReadOnlyList<PaintLayer> layers, int limit)
        {
            int n = layers.Count, count = n;
            var target = new int[n];
            var area = new float[n];
            for (int i = 0; i < n; i++) { target[i] = i; area[i] = layers[i].area; }
            if (count <= limit) return target;
            for (int i = 0; i < n; i++)
                if (layers[i].own && area[i] <= 0) { target[i] = -1; count--; }
            while (count > limit)
            {
                int from = -1, to = -1;
                float best = float.MaxValue, bestArea = 0;
                for (int i = 0; i < n; i++)
                    for (int j = i + 1; j < n; j++)
                    {
                        if (target[i] != i || target[j] != j || !layers[i].own || !layers[j].own) continue;
                        float d = Distance(layers[i], layers[j]);
                        int small = area[i] < area[j] ? i : j;
                        if (d > best || (d == best && area[small] >= bestArea)) continue;
                        best = d; bestArea = area[small];
                        from = small; to = small == i ? j : i;
                    }
                if (from < 0) break;
                area[to] += area[from];
                for (int k = 0; k < n; k++) if (target[k] == from) target[k] = to;
                count--;
            }
            return target;
        }

        static float Distance(PaintLayer a, PaintLayer b)
        {
            float r = a.r - b.r, g = a.g - b.g, c = a.b - b.b;
            return r * r + g * g + c * c;
        }
    }
}
