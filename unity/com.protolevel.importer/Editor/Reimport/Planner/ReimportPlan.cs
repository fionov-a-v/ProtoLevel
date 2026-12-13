using System;
using System.Collections.Generic;
using System.Linq;

namespace ProtoLevel.Planner
{
    public enum Operation { Create, Update, Remove, Disable, Keep, Skip }
    [Flags] public enum Change { None = 0, Pose = 1, Parent = 2, Shape = 4, Data = 8, Name = 16, Visual = 32 }

    public class Step
    {
        public string id, type;
        public SceneEntity scene;
        public bool retire;
        public bool keepLine;
        public Operation kind;
        public Change changes;
        public List<string> conflicts = new List<string>(), notes = new List<string>();
        public bool Writes => kind == Operation.Create || kind == Operation.Remove ||
            kind == Operation.Disable || changes != 0;
        public override string ToString() => $"{kind} {type} {id} {changes} " +
            string.Join(" ", conflicts.Concat(notes));
    }

    public class ReimportPlan
    {
        public List<Step> actions = new List<Step>();
        public List<string> extra = new List<string>(), warnings = new List<string>();
        public int Count(Operation op) => actions.Count(a => a.kind == op && (op != Operation.Update || a.Writes));
        public int Changes => actions.Count(a => a.Writes) + extra.Count;
        public int Conflicts => actions.Sum(a => a.conflicts.Count);
        public string Summary => $"{Changes} changes · {Count(Operation.Create)} created · {Count(Operation.Update)} updated · " +
            $"{Count(Operation.Remove)} removed · {Count(Operation.Disable)} disabled · {Conflicts} conflicts";
        public IEnumerable<string> Lines => extra.Concat(warnings).Concat(actions
            .Where(a => a.Writes || a.notes.Count + a.conflicts.Count > 0).Select(a => a.ToString()));
    }
}
