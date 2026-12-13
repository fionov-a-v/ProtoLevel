using System;
using System.Collections.Generic;

namespace ProtoLevel.Planner
{
    public enum Protection { Update, KeepTransform, DontTouch }
    public enum Removal { Delete, Disable, Keep }
    public class PlannerOptions
    {
        public bool useSketch, migration, sketchWins;
        public Removal removal;
        public HashSet<string> disabled = new HashSet<string>();
    }

    public struct Pose
    {
        public float x, y, z, qx, qy, qz, qw;

        public bool Near(Pose b)
        {
            double Sq(double n) => n * n;
            if (Sq(x - b.x) + Sq(y - b.y) + Sq(z - b.z) > 1.000001e-6) return false;
            // q и -q задают один поворот. Длина хорды точнее acos на малых углах.
            int s = qx * b.qx + qy * b.qy + qz * b.qz + qw * b.qw < 0 ? -1 : 1;
            return Sq(qx - s * b.qx) + Sq(qy - s * b.qy) + Sq(qz - s * b.qz) + Sq(qw - s * b.qw)
                <= Sq(2 * Math.Sin(Math.PI / 72000));
        }
    }

    public class BaseEntity
    {
        public Pose pose;
        public string name, parent, shape, visual, data;
    }

    public class SourceEntity : BaseEntity
    {
        public string id, type;
        public bool line;
    }

    public class SceneEntity : SourceEntity
    {
        public BaseEntity imported = new BaseEntity();
        // Что эскиз говорил на прошлом обновлении (Source~/entities.json); null — сравнивать с imported.
        // Отдельно от imported: решённый в пользу Unity конфликт не должен всплывать снова.
        public BaseEntity sketchBase;
        public Protection protection;
        public bool userContent, missing, prefab, disabled, movedParent, dataDirty;
    }
}
