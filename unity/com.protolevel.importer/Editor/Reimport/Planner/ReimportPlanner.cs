using System.Collections.Generic;
using System.Linq;

namespace ProtoLevel.Planner
{
    public static class ReimportPlanner
    {
        public static ReimportPlan Build(IEnumerable<SourceEntity> input, IList<SceneEntity> scene, PlannerOptions opt)
        {
            var plan = new ReimportPlan();
            var primary = new Dictionary<string, SceneEntity>();
            foreach (var group in scene.GroupBy(e => e.id))
            {
                var matches = group.Where(e => e.pose.Near(e.imported.pose)).Take(2).ToList();
                primary[group.Key] = matches.Count == 1 ? matches[0] : group.First();
                if (group.Count() > 1)
                    plan.warnings.Add($"Duplicate id {group.Key}: {group.Count() - 1} copies left untouched (Detach them to silence this)");
            }
            Step Add(SourceEntity e, Operation kind)
            {
                var a = new Step { id = e.id, type = e.type, scene = e as SceneEntity, kind = kind };
                plan.actions.Add(a);
                return a;
            }
            void Remove(SceneEntity e, bool replacing = false)
            {
                var a = Add(e, Operation.Keep);
                if (e.protection == Protection.DontTouch || opt.removal == Removal.Keep)
                    a.notes.Add("Removed from sketch, kept in Unity.");
                else if (opt.removal == Removal.Disable || e.userContent)
                {
                    if (!e.disabled) a.kind = Operation.Disable;
                    if (opt.removal == Removal.Delete) a.notes.Add("Contains your changes — disabled instead of deleted.");
                }
                else a.kind = Operation.Remove;
                if (replacing && a.kind == Operation.Keep)
                {
                    a.retire = true;
                    a.notes.Add("Previous type kept as a local copy.");
                }
            }
            var seen = new HashSet<string>();
            foreach (var s in input)
            {
                seen.Add(s.id);
                primary.TryGetValue(s.id, out var e);
                if (opt.disabled.Contains(s.type) || (e != null && opt.disabled.Contains(e.type))) continue;
                if (e != null && e.protection == Protection.DontTouch)
                {
                    var skip = Add(e, Operation.Skip);
                    var lb = e.sketchBase ?? e.imported;
                    if (s.type != e.type) skip.conflicts.Add("Type changed while locked.");
                    if (s.type != e.type || s.data != lb.data || s.visual != (e.sketchBase?.visual ?? e.visual) ||
                        !s.pose.Near(lb.pose) || (s.line && s.shape != lb.shape))
                        skip.notes.Add("Locked, sketch changed.");
                    continue;
                }
                if (e == null || e.type != s.type)
                {
                    if (e != null) Remove(e, true);
                    Add(s, Operation.Create);
                    continue;
                }
                var a = Add(e, Operation.Update);
                // b — что применил импортёр (двигали ли в Unity), sb — что эскиз говорил прошлый раз (менялся ли эскиз)
                var b = e.imported;
                var sb = e.sketchBase ?? b;
                bool canMove = e.protection == Protection.Update;
                bool moved = !e.pose.Near(b.pose);
                bool take = opt.migration ? opt.sketchWins : opt.useSketch;
                bool shape = s.line && s.shape != sb.shape;
                // визуал, оставленный прошлым решением (Keep Unity у линии), не перестраивать, пока эскиз его снова не изменит
                bool visual = s.visual != e.visual && (e.sketchBase == null || s.visual != e.sketchBase.visual);
                bool conflict = opt.migration ? !s.pose.Near(e.pose) : moved && !s.pose.Near(e.pose);
                if (canMove && (shape || !s.pose.Near(sb.pose) || opt.migration) && (shape || !s.pose.Near(e.pose)))
                {
                    var flag = s.line ? Change.Shape : Change.Pose;
                    if (conflict && !(opt.migration && take))
                        a.conflicts.Add($"{flag} changed in Unity and sketch. " + (take ? "Using sketch." : "Keeping Unity."));
                    if (!conflict || take) a.changes |= flag;
                    else if (s.line) a.keepLine = true;
                }
                // После Keep Unity рассмотренная форма отличается от применённой.
                // Обновление метаданных не должно менять точки отдельно от коллайдеров.
                if (s.line && !shape && sb.shape != b.shape && !opt.migration) a.keepLine = true;
                if (a.keepLine) visual = false;
                if (canMove && !e.movedParent && e.parent != s.parent) a.changes |= Change.Parent;
                if (s.name != e.name && (opt.migration ? take : e.name == b.name)) a.changes |= Change.Name;
                if (e.dataDirty || s.data != e.data || opt.migration) a.changes |= Change.Data;
                if (visual && e.prefab) a.notes.Add("Prefab instance, visual kept.");
                else if (visual) a.changes |= Change.Visual;
                else if (e.missing) a.notes.Add("Generated content missing, left as is.");
            }
            foreach (var e in scene)
            {
                if (opt.disabled.Contains(e.type)) continue;
                if (primary[e.id] != e) Add(e, Operation.Keep).notes.Add("Duplicate id, copy left untouched.");
                else if (!seen.Contains(e.id)) Remove(e);
            }
            return plan;
        }

        // При Keep transform только поза ждёт снятия защиты. Геометрия и данные
        // уже применены, поэтому следующий эскиз сравниваем с их новыми значениями.
        public static Dictionary<string, BaseEntity> NextBases(IReadOnlyDictionary<string, BaseEntity> old,
            IEnumerable<SourceEntity> input, ReimportPlan plan)
        {
            var decided = plan.actions.Where(a => a.kind == Operation.Create || a.kind == Operation.Update)
                .ToDictionary(a => a.id);
            var next = new Dictionary<string, BaseEntity>();
            foreach (var s in input)
            {
                BaseEntity prior = null;
                old?.TryGetValue(s.id, out prior);
                if (!decided.TryGetValue(s.id, out var step))
                {
                    if (prior != null) next[s.id] = prior;
                    continue;
                }
                var pose = step.scene?.protection == Protection.KeepTransform
                    ? (prior ?? step.scene.imported).pose : s.pose;
                next[s.id] = new BaseEntity { pose = pose, shape = s.shape, visual = s.visual, data = s.data };
            }
            return next;
        }
    }
}
