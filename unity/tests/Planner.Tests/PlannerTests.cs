using System.Collections.Generic;
using System.Linq;
using ProtoLevel.Planner;
using Xunit;

public class PlannerTests
{
    readonly SourceEntity s = new SourceEntity { id = "a", type = "Object" };
    readonly SceneEntity e = new SceneEntity { id = "a", type = "Object" };
    readonly PlannerOptions opt = new PlannerOptions();
    ReimportPlan Build() => ReimportPlanner.Build(new[] { s }, new[] { e }, opt);
    Step Step() => Build().actions.Single();
    Step Remove() => ReimportPlanner.Build(new SourceEntity[0], new[] { e }, opt).actions.Single();

    [Fact]
    public void New()
    {
        Assert.Equal(Operation.Create, ReimportPlanner.Build(new[] { s }, new SceneEntity[0], opt).actions.Single().kind);
    }
    [Fact]
    public void Unchanged()
    {
        Assert.Equal(Change.None, Step().changes);
        Assert.StartsWith("0 changes", Build().Summary);
    }
    [Fact]
    public void SourceMove()
    {
        s.pose.x = 1;
        Assert.Equal(Change.Pose, Step().changes);
    }
    [Fact]
    public void LocalMove()
    {
        e.pose.x = 1;
        Assert.Equal(Change.None, Step().changes);
        Assert.Empty(Step().conflicts);
    }
    [Fact]
    public void Conflict()
    {
        e.pose.x = 1;
        s.pose.x = 2;
        Assert.Single(Step().conflicts);
        Assert.Equal(Change.None, Step().changes);
        opt.useSketch = true;
        Assert.Equal(Change.Pose, Step().changes);
    }
    [Fact]
    public void KeepTransform()
    {
        e.protection = Protection.KeepTransform;
        s.pose.x = 2;
        s.visual = s.data = "new";
        Assert.Equal(Change.Data | Change.Visual, Step().changes);
    }
    [Fact]
    public void Locked()
    {
        e.protection = Protection.DontTouch;
        s.data = "changed";
        Assert.Equal(Operation.Skip, Step().kind);
        Assert.Single(Step().notes);
        Assert.Equal(Operation.Keep, Remove().kind);
    }
    [Theory]
    [InlineData(Removal.Delete, Operation.Remove)]
    [InlineData(Removal.Disable, Operation.Disable)]
    [InlineData(Removal.Keep, Operation.Keep)]
    public void Removed(Removal mode, Operation kind)
    {
        opt.removal = mode;
        Assert.Equal(kind, Remove().kind);
    }
    [Fact]
    public void UserContent()
    {
        e.userContent = true;
        Assert.Equal(Operation.Disable, Remove().kind);
        Assert.Single(Remove().notes);
    }
    [Fact]
    public void DisabledSection()
    {
        opt.disabled.Add(s.type);
        Assert.Empty(Build().actions);
        s.id = "b";
        Assert.Empty(Build().actions);
    }
    [Fact]
    public void DataOnly()
    {
        s.data = "tags";
        Assert.Equal(Change.Data, Step().changes);
    }
    [Fact]
    public void NewPrefab()
    {
        s.visual = "prefab";
        Assert.Equal(Change.Visual, Step().changes);
    }
    [Fact]
    public void Missing()
    {
        e.missing = true;
        Assert.Single(Step().notes);
        Assert.Equal(Change.None, Step().changes);
        NewPrefab();
    }
    [Fact]
    public void Lines()
    {
        s.line = true;
        s.shape = s.visual = "points";
        Assert.Equal(Change.Shape | Change.Visual, Step().changes);
        e.pose.x = 1;
        Assert.Single(Step().conflicts);
        Assert.Equal(Change.None, Step().changes);
        opt.useSketch = true;
        Assert.Equal(Change.Shape | Change.Visual, Step().changes);
    }
    [Fact]
    public void Rename()
    {
        s.name = "new";
        Assert.Equal(Change.Name, Step().changes);
        e.name = "mine";
        Assert.Equal(Change.None, Step().changes);
    }
    [Fact]
    public void Reparent()
    {
        s.parent = "group:b";
        Assert.Equal(Change.Parent, Step().changes);
        e.movedParent = true;
        Assert.Equal(Change.None, Step().changes);
    }
    [Fact]
    public void TypeChange()
    {
        e.type = "Wall";
        s.type = "Zone";
        Assert.Equal(new[] { Operation.Remove, Operation.Create }, Build().actions.Select(a => a.kind));
        e.protection = Protection.DontTouch;
        Assert.Equal(Operation.Skip, Step().kind);
        Assert.Single(Step().conflicts);
    }
    [Fact]
    public void Duplicate()
    {
        var copy = new SceneEntity { id = e.id, type = e.type, pose = new Pose { x = 3 } };
        var actions = ReimportPlanner.Build(new[] { s }, new[] { copy, e }, opt).actions;
        Assert.Same(e, actions[0].scene);
        Assert.Equal(Operation.Keep, actions[1].kind);
        Assert.Single(actions[1].notes);
    }
    [Fact]
    public void Migration()
    {
        opt.migration = true;
        s.pose.z = 3;
        Assert.Single(Step().conflicts);
        Assert.False(Step().changes.HasFlag(Change.Pose));
        opt.sketchWins = true;
        Assert.True(Step().changes.HasFlag(Change.Pose));
    }
    [Fact]
    public void Tolerance()
    {
        s.pose.x = 0.0005f;
        s.pose.qw = e.pose.qw = e.imported.pose.qw = 1;
        s.pose.qy = 0.0000436332f;
        Assert.Equal(Change.None, Step().changes);
    }
    [Fact]
    public void OrderAndCounts()
    {
        var b = new SourceEntity { id = "b", type = "Path" };
        var c = new SceneEntity { id = "c", type = "Wall" };
        s.data = "changed";
        var plan = ReimportPlanner.Build(new[] { s, b }, new[] { c, e }, opt);
        Assert.Equal(new[] { "a", "b", "c" }, plan.actions.Select(a => a.id));
        Assert.Equal(3, plan.Changes);
        Assert.Equal(1, plan.Count(Operation.Update));
        Assert.Equal(1, plan.Count(Operation.Create));
        Assert.Equal(1, plan.Count(Operation.Remove));
    }
    [Fact]
    public void ConflictDecidedOnce()
    {
        e.pose.x = 1;
        s.pose.x = 2;
        var plan = Build();
        Assert.Single(plan.actions.Single().conflicts);
        // после обновления база эскиза = решённое значение: конфликт не повторяется
        e.sketchBase = ReimportPlanner.NextBases(null, new[] { s }, plan)["a"];
        Assert.Empty(Step().conflicts);
        Assert.Equal(Change.None, Step().changes);
        s.pose.x = 3;
        Assert.Single(Step().conflicts);
    }
    [Fact]
    public void LineKeptInUnityStaysKept()
    {
        s.line = true;
        s.shape = s.visual = "points";
        e.pose.x = 1;
        var plan = Build();
        Assert.Single(plan.actions.Single().conflicts);
        e.sketchBase = ReimportPlanner.NextBases(null, new[] { s }, plan)["a"];
        Assert.Equal(Change.None, Step().changes);
        Assert.Empty(Step().conflicts);
    }
    [Fact]
    public void KeptLineSurvivesMetadataAndVisualOptions()
    {
        s.line = true;
        s.shape = s.visual = "new";
        e.pose.x = 1;
        var plan = Build();
        Assert.True(plan.actions.Single().keepLine);
        e.sketchBase = ReimportPlanner.NextBases(null, new[] { s }, plan)["a"];
        s.data = "note";
        s.visual = "other options";
        Assert.True(Step().keepLine);
        Assert.Equal(Change.Data, Step().changes);
        s.shape = "next";
        opt.useSketch = true;
        Assert.False(Step().keepLine);
        Assert.True(Step().changes.HasFlag(Change.Shape | Change.Visual));
    }
    [Fact]
    public void NextBasesKeepOldForProtected()
    {
        var old = new Dictionary<string, BaseEntity> { ["a"] = new BaseEntity { data = "old" }, ["gone"] = new BaseEntity() };
        s.data = "new";
        e.protection = Protection.KeepTransform;
        s.pose.x = 2;
        s.shape = "polygon";
        s.visual = "mesh";
        var locked = ReimportPlanner.NextBases(old, new[] { s }, Build())["a"];
        Assert.Equal(0, locked.pose.x);
        Assert.Equal("new", locked.data);
        Assert.Equal(s.shape, locked.shape);
        Assert.Equal(s.visual, locked.visual);
        e.protection = Protection.DontTouch;
        Assert.Equal("old", ReimportPlanner.NextBases(old, new[] { s }, Build())["a"].data);
        e.protection = Protection.Update;
        var next = ReimportPlanner.NextBases(old, new[] { s }, Build());
        Assert.Equal("new", next["a"].data);
        Assert.False(next.ContainsKey("gone"));
        opt.disabled.Add(s.type);
        Assert.Equal("old", ReimportPlanner.NextBases(old, new[] { s }, Build())["a"].data);
    }
    [Fact]
    public void LockedComparesWithSketchBase()
    {
        e.protection = Protection.DontTouch;
        s.data = "changed";
        e.sketchBase = new BaseEntity { data = "changed" };
        Assert.Empty(Step().notes);
    }
    [Fact]
    public void Rotation()
    {
        e.pose.qw = e.imported.pose.qw = 1;
        s.pose.qw = -1; // тот же поворот
        Assert.Equal(Change.None, Step().changes);
        s.pose.qy = 0.0002f; // ≈ 0.023° — больше допуска
        Assert.Equal(Change.Pose, Step().changes);
    }
    [Fact]
    public void DuplicateWithoutMatchingPose()
    {
        e.pose.x = 1;
        var copy = new SceneEntity { id = e.id, type = e.type, pose = new Pose { x = 3 } };
        var actions = ReimportPlanner.Build(new[] { s }, new[] { copy, e }, opt).actions;
        Assert.Same(copy, actions[0].scene);
        Assert.Equal(Operation.Keep, actions[1].kind);
    }
    [Fact]
    public void TypeChangeKeepsUserCopy()
    {
        e.type = "Wall";
        s.type = "Zone";
        e.userContent = true;
        Assert.Equal(new[] { Operation.Disable, Operation.Create }, Build().actions.Select(a => a.kind));
        opt.removal = Removal.Keep;
        var kept = Build().actions[0];
        Assert.Equal(Operation.Keep, kept.kind);
        Assert.True(kept.retire);
    }

    static PaintLayer Paint(string id, int rgb, float area, bool own = true) =>
        new PaintLayer { id = id, own = own, area = area, r = rgb >> 16, g = (rgb >> 8) & 255, b = rgb & 255 };
    static string[] Fit(int limit, params PaintLayer[] layers) =>
        LayerLimit.Fit(layers, limit).Select((t, i) => t == i ? "" : layers[i].id + ":" + (t < 0 ? "-" : layers[t].id))
            .Where(x => x != "").ToArray();

    [Fact]
    public void LayersUnderLimitStay()
    {
        Assert.Empty(Fit(3, Paint("grass", 0x6f9e4c, 9), Paint("dirt", 0x8a6a45, 0), Paint("road_dirt", 0x86653f, 1)));
    }
    [Fact]
    public void UnpaintedLayersGoFirst()
    {
        // пустые слои импортёра убраны, пустой слой пользователя остался, слияния не понадобились
        Assert.Equal(new[] { "sand:-", "snow:-" }, Fit(3, Paint("grass", 0x6f9e4c, 9), Paint("sand", 0xd6c189, 0),
            Paint("mine", 0x6f9e4d, 0, false), Paint("snow", 0xeef2f5, 0), Paint("road_gravel", 0x9d9282, 1)));
    }
    [Fact]
    public void ClosestColorsMerge()
    {
        // тайл настоящей карты: 10 слоёв при пределе HDRP в 8
        Assert.Equal(new[] { "road_gravel:rock", "road_dirt:dirt" }, Fit(8,
            Paint("grass", 0x6f9e4c, 97300), Paint("forest", 0x4b6e36, 64156), Paint("dirt", 0x8a6a45, 5569),
            Paint("rock", 0x8e8d89, 8664), Paint("water", 0x3f79b5, 2393), Paint("boloto", 0x6bd1bd, 4033),
            Paint("polya", 0x06fe72, 14493), Paint("road_asphalt", 0x4b4c52, 466), Paint("road_gravel", 0x9d9282, 22),
            Paint("road_dirt", 0x86653f, 513)));
    }
    [Fact]
    public void MergedLayerFollowsItsTarget()
    {
        // a слит с b, затем b слит с c: a тоже закрашен слоем c
        Assert.Equal(new[] { "a:c", "b:c" }, Fit(2, Paint("a", 0x101010, 1), Paint("b", 0x111111, 2),
            Paint("c", 0x141414, 9), Paint("d", 0xffffff, 5)));
    }
    [Fact]
    public void UserLayersAreNotMerged()
    {
        Assert.Empty(Fit(1, Paint("a", 0x101010, 1, false), Paint("b", 0x101010, 0, false), Paint("c", 0x101010, 3)));
    }
}
