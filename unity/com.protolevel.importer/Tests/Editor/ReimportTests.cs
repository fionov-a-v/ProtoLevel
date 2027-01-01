using System;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using NUnit.Framework;
using ProtoLevel.Importer;
using UnityEditor;
using UnityEditor.Events;
using UnityEditor.SceneManagement;
using UnityEngine;
using Object = UnityEngine.Object;

namespace ProtoLevel.Tests
{
    public class ReimportTests
    {
        ImportOptions options;
        ProtoLevelWorld world;
        string folder, temp;
        UnityEngine.SceneManagement.Scene testScene;
        static string Fixture(string name) => Path.Combine(UnityEditor.PackageManager.PackageInfo
            .FindForAssembly(typeof(ProtoLevelImporter).Assembly).resolvedPath, "Tests/Fixtures~", name);

        [SetUp]
        public void Setup()
        {
            testScene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, Application.isBatchMode ? NewSceneMode.Single : NewSceneMode.Additive);
            UnityEngine.SceneManagement.SceneManager.SetActiveScene(testScene);
            folder = "Assets/PLTest_" + Guid.NewGuid().ToString("N");
            options = new ImportOptions { outputFolder = folder };
            // копия, а не Import: тест не должен заменить одноимённый мир в открытых сценах пользователя
            world = ProtoLevelImporter.ImportCopy(Fixture("base"), options, out _).GetComponent<ProtoLevelWorld>();
        }

        [TearDown]
        public void Cleanup()
        {
            if (Application.isBatchMode) EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);
            else if (testScene.IsValid()) EditorSceneManager.CloseScene(testScene, true);
            if (AssetDatabase.IsValidFolder(folder)) AssetDatabase.DeleteAsset(folder);
            if (temp != null && Directory.Exists(temp)) Directory.Delete(temp, true);
        }

        // Изменяемая копия фикстуры во временной папке проекта
        string CopyFixture(string name)
        {
            temp = FileUtil.GetUniqueTempPathInProject();
            Directory.CreateDirectory(temp);
            foreach (string file in Directory.GetFiles(Fixture(name))) File.Copy(file, Path.Combine(temp, Path.GetFileName(file)));
            return temp;
        }

        void UpdateWorld() => ProtoLevelImporter.Update(Fixture("changed"), world, options, out _);
        Transform Child(ProtoLevelEntity e)
        {
            var t = new GameObject("User").transform;
            t.SetParent(e.transform);
            return t;
        }

        [Test]
        public void PoseAndUserContent()
        {
            var a = world.Find("a");
            a.transform.position = Vector3.up;
            var user = Child(a);
            var light = a.gameObject.AddComponent<Light>();
            UpdateWorld();
            Assert.AreEqual(Vector3.up, a.transform.position);
            Assert.AreEqual(5, world.Find("b").transform.position.x);
            Assert.AreEqual(a.transform, user.parent);
            Assert.IsTrue(light);
        }

        [Test]
        public void ZoneEvent()
        {
            var zone = world.Find("z").GetComponent<ProtoLevelZone>();
            zone.filterTag = "Enemy";
            UnityEventTools.AddVoidPersistentListener(zone.onEnter, zone.transform.SetAsFirstSibling);
            UpdateWorld();
            Assert.AreEqual("Enemy", zone.filterTag);
            Assert.AreEqual(1, zone.onEnter.GetPersistentEventCount());
            Assert.AreEqual(3.5f, zone.polygon[1].x);
        }

        [Test]
        public void SafeRemoval()
        {
            var c = world.Find("c");
            Child(c);
            UpdateWorld();
            Assert.IsFalse(world.Find("w"));
            Assert.IsFalse(c.gameObject.activeSelf);
            Assert.AreEqual(0, ProtoLevelImporter.Plan(Fixture("changed"), world, options).Changes);
        }

        [Test]
        public void AssetsAndHeights()
        {
            var td = world.GetComponentInChildren<Terrain>().terrainData;
            var layer = td.terrainLayers[0];
            var tex = td.terrainLayers[1].diffuseTexture;
            layer.diffuseTexture = tex;
            var mat = world.Find("a").GetComponentInChildren<Renderer>().sharedMaterial;
            mat.color = Color.red;
            td.SetHeights(0, 0, new float[,] { { 0.25f } });
            UpdateWorld();
            Assert.AreSame(tex, td.terrainLayers[0].diffuseTexture);
            Assert.AreEqual(Color.red, mat.color);
            Assert.AreEqual(15, td.GetHeight(0, 0), 0.01);
            Assert.AreEqual(30, td.GetHeight(64, 64), 0.01);
        }

        [Test]
        public void NoChanges()
        {
            UpdateWorld();
            var scene = world.gameObject.scene;
            Assert.IsTrue(EditorSceneManager.SaveScene(scene, folder + "/Test.unity"));
            var plan = ProtoLevelImporter.Plan(Fixture("changed"), world, options);
            Assert.AreEqual(0, plan.Changes, string.Join("\n", plan.Lines));
            var file = world.assetFolder + "/Source~/world.json";
            var stamp = File.GetLastWriteTimeUtc(file);
            UpdateWorld();
            Assert.IsFalse(scene.isDirty);
            Assert.AreEqual(stamp, File.GetLastWriteTimeUtc(file));
        }

        [Test]
        public void UndoUpdate()
        {
            UpdateWorld();
            Undo.PerformUndo();
            Assert.AreEqual(4, world.Find("b").transform.position.x);
            Assert.IsTrue(world.Find("w"));
            // меш удалённой стены не уничтожен в том же обновлении: Ctrl+Z возвращает её целой
            Assert.IsTrue(world.Find("w").GetComponent<MeshCollider>().sharedMesh);
        }

        [Test]
        public void CopyIsIndependent()
        {
            var copy = ProtoLevelImporter.ImportCopy(Fixture("base"), options, out _).GetComponent<ProtoLevelWorld>();
            Assert.IsFalse(Directory.Exists(folder + " 1"));
            Assert.AreEqual(world.assetFolder + "_2", copy.assetFolder);
            UpdateWorld();
            Assert.IsTrue(copy.Find("w"));
            Assert.AreEqual(4, copy.Find("b").transform.position.x);
        }

        [Test]
        public void KeepTerrainThenApply()
        {
            var td = world.GetComponentInChildren<Terrain>().terrainData;
            options.terrainMode = TerrainMode.Keep;
            UpdateWorld();
            Assert.AreEqual(0, td.GetHeight(64, 64));
            options.terrainMode = TerrainMode.UpdateChangedAreas;
            UpdateWorld();
            Assert.AreEqual(30, td.GetHeight(64, 64), 0.01);
        }

        [Test]
        public void Retile()
        {
            options.maxTileSize = 32;
            UpdateWorld();
            Assert.AreEqual(4, world.GetComponentsInChildren<Terrain>().Length);
            options.maxTileSize = 512;
            UpdateWorld();
            Assert.AreEqual(1, world.GetComponentsInChildren<Terrain>().Length);
            Assert.IsFalse(File.Exists(world.assetFolder + "/Terrain/TerrainData_1_1.asset"));
            Assert.AreEqual(0, ProtoLevelImporter.Plan(Fixture("changed"), world, options).Changes);
        }

        [Test]
        public void KeepUserTrees()
        {
            var td = world.GetComponentInChildren<Terrain>().terrainData;
            Assert.AreEqual(10, td.treeInstanceCount);
            var first = td.treePrototypes[0];
            var tree = td.treeInstances[0];
            var other = world.assetFolder + "/Prefabs/User.prefab";
            Assert.IsTrue(AssetDatabase.CopyAsset(AssetDatabase.GetAssetPath(first.prefab), other));
            td.treePrototypes = new[] { first, new TreePrototype { prefab = AssetDatabase.LoadAssetAtPath<GameObject>(other) } };
            td.RefreshPrototypes();
            tree.prototypeIndex = 1;
            td.SetTreeInstances(td.treeInstances.Concat(new[] { tree }).ToArray(), false);
            world.scatterKey = "";
            UpdateWorld();
            Assert.AreEqual(11, td.treeInstanceCount);
            Assert.AreEqual(1, td.treeInstances.Count(t => AssetDatabase.GetAssetPath(td.treePrototypes[t.prototypeIndex].prefab) == other));
        }

        [Test]
        public void LockedAndExcluded()
        {
            var a = world.Find("a");
            a.lockMode = ProtoLevelLock.DontTouch;
            var old = a.transform.GetChild(0);
            options.walls = false;
            UpdateWorld();
            Assert.AreEqual(old, a.transform.GetChild(0));
            Assert.IsTrue(world.Find("w"));
            options.walls = true;
            a.lockMode = ProtoLevelLock.Update;
            UpdateWorld();
            Assert.IsFalse(world.Find("w"));
            Assert.AreEqual(2, a.transform.position.x);
        }

        [Test]
        public void MeshIdentityAndPaint()
        {
            var td = world.GetComponentInChildren<Terrain>().terrainData;
            var weights = new float[1, 1, 2];
            weights[0, 0, 1] = 1;
            td.SetAlphamaps(0, 0, weights);
            var mesh = world.Find("z").GetComponentInChildren<MeshCollider>().sharedMesh;
            UpdateWorld();
            Assert.AreSame(mesh, world.Find("z").GetComponentInChildren<MeshCollider>().sharedMesh);
            Assert.AreEqual(1, td.GetAlphamaps(0, 0, 1, 1)[0, 0, 1]);
        }

        [Test]
        public void DuplicateDoesNotShareChangedGeometry()
        {
            var zone = world.Find("z");
            var copy = Object.Instantiate(zone, zone.transform.parent);
            copy.transform.position += Vector3.up;
            var original = copy.GetComponentInChildren<MeshCollider>().sharedMesh;
            var points = original.vertices;
            UpdateWorld();
            Assert.AreSame(original, copy.GetComponentInChildren<MeshCollider>().sharedMesh);
            Assert.AreNotSame(original, zone.GetComponentInChildren<MeshCollider>().sharedMesh);
            CollectionAssert.AreEqual(points, original.vertices);
        }

        // Ширина реки по точкам: реимпорт, где сменилась только она, перестраивает полосу притока как чистый импорт
        [Test]
        public void RiverWidthsRebuildMesh()
        {
            string dir = CopyFixture("base"), json = Path.Combine(dir, "world.json"), text = File.ReadAllText(json);
            void Write(string w) => File.WriteAllText(json, text.Replace("\"paths\": [",
                "\"paths\": [{\"id\":\"r1\",\"kind\":\"river\",\"width\":6,\"widths\":[4,6],\"points\":[[30,2],[30,60]]}," +
                "{\"id\":\"r2\",\"kind\":\"river\",\"width\":" + w + ",\"widths\":[2," + w + "],\"joins\":\"r1\",\"points\":[[60,30],[30,30]]},"));
            Vector3[] Strip(ProtoLevelWorld w) => w.Find("r2").GetComponent<MeshFilter>().sharedMesh.vertices;
            var opt = new ImportOptions { outputFolder = folder + "/Rivers" };
            Write("3");
            var rivers = ProtoLevelImporter.ImportCopy(dir, opt, out _).GetComponent<ProtoLevelWorld>();
            var before = Strip(rivers);
            Write("4");
            ProtoLevelImporter.Update(dir, rivers, opt, out _);
            var after = Strip(rivers);
            var fresh = Strip(ProtoLevelImporter.ImportCopy(dir, new ImportOptions { outputFolder = folder + "/Fresh" }, out _)
                .GetComponent<ProtoLevelWorld>());
            CollectionAssert.AreEqual(new float[] { 2, 4 }, rivers.Find("r2").GetComponent<ProtoLevelPath>().widths);
            Assert.IsFalse(before.SequenceEqual(after), "полоса притока перестроена");
            Assert.AreEqual(fresh.Length, after.Length);
            Assert.Less(after.Zip(fresh, Vector3.Distance).Max(), 1e-3f, "как чистый импорт");
        }

        [Test]
        public void DataOnlyLeavesVisualAlone()
        {
            var z = world.Find("z").GetComponent<ProtoLevelZone>();
            var trigger = z.transform.GetChild(0);
            z.polygon[0] = Vector2.up;
            ProtoLevelImporter.Update(Fixture("base"), world, options, out _);
            Assert.AreEqual(new Vector2(-2, -2), z.polygon[0]);
            Assert.AreSame(trigger, z.transform.GetChild(0));
        }

        [Test]
        public void Migration()
        {
            world.importerVersion = "";
            world.ownTreePrototypes.Clear();
            foreach (var e in world.GetComponentsInChildren<ProtoLevelEntity>())
            {
                e.owner = null;
                e.generated.Clear();
                e.visualKey = "";
            }
            foreach (var f in world.GetComponentsInChildren<ProtoLevelFolder>()) Object.DestroyImmediate(f);
            foreach (var g in world.GetComponentsInChildren<ProtoLevelGenerated>()) Object.DestroyImmediate(g);
            options.migrationSketchWins = true;
            UpdateWorld();
            Assert.AreEqual("0.5.1", world.importerVersion);
            Assert.AreEqual(10, world.GetComponentInChildren<Terrain>().terrainData.treeInstanceCount);
            Assert.AreSame(world, world.Find("a").owner);
            Assert.AreEqual(5, world.Find("b").transform.position.x);
        }

        [Test]
        public void ImportCancellationPreservesSceneAndAssets()
        {
            string assets = world.assetFolder;
            var original = world.Find("a");
            var snapshot = File.ReadAllBytes(assets + "/Source~/world.json");
            int prompts = 0;
            var result = ProtoLevelImporter.Execute(Fixture("changed"), null, options, false, out _,
                byName: true, confirmReplace: (root, path) =>
                {
                    prompts++;
                    Assert.AreEqual(world.name, root);
                    Assert.AreEqual(assets, path);
                    return false;
                });
            Assert.AreEqual(1, prompts);
            Assert.IsNull(result);
            if (Application.isBatchMode)
            {
                var error = Assert.Throws<InvalidOperationException>(() =>
                    ProtoLevelImporter.Import(Fixture("changed"), options, out _));
                StringAssert.Contains("Update", error.Message);
                StringAssert.Contains("ImportCopy", error.Message);
            }
            Assert.AreSame(original, world.Find("a"));
            CollectionAssert.AreEqual(snapshot, File.ReadAllBytes(assets + "/Source~/world.json"));
        }

        [Test]
        public void ImportReplacesSameWorldAfterConfirmation()
        {
            string assets = world.assetFolder;
            int prompts = 0;
            var again = ProtoLevelImporter.Execute(Fixture("base"), null, options, false, out _,
                byName: true, confirmReplace: (root, path) => { prompts++; return true; }).GetComponent<ProtoLevelWorld>();
            Assert.AreEqual(1, prompts);
            Assert.IsFalse(world);
            Assert.AreEqual(assets, again.assetFolder);
            Assert.AreEqual(1, testScene.GetRootGameObjects().Count(g => g.GetComponent<ProtoLevelWorld>()));
            Assert.IsTrue(File.Exists(assets + "/Source~/world.json"));
            Assert.IsFalse(Directory.GetDirectories(folder).Any(d => d.Contains("_replaced_")));
            world = again;
        }

        [Test]
        public void UndoThenApplyAgain()
        {
            UpdateWorld();
            Undo.PerformUndo();
            Assert.AreEqual(4, world.Find("b").transform.position.x);
            UpdateWorld();
            Assert.AreEqual(5, world.Find("b").transform.position.x);
            Assert.AreEqual(0, ProtoLevelImporter.Plan(Fixture("changed"), world, options).Changes);
        }

        [Test]
        public void UndoThenApplyZoneAgain()
        {
            UpdateWorld();
            Undo.PerformUndo();
            Assert.AreEqual(2, world.Find("z").GetComponent<ProtoLevelZone>().polygon[1].x);
            UpdateWorld();
            Assert.AreEqual(3.5f, world.Find("z").GetComponent<ProtoLevelZone>().polygon[1].x);
        }

        [Test]
        public void UndoThenApplyTerrainAgain()
        {
            var td = world.GetComponentInChildren<Terrain>().terrainData;
            td.SetHeights(0, 0, new float[,] { { 0.25f } });
            UpdateWorld();
            Undo.PerformUndo();
            Assert.AreEqual(0, td.GetHeight(64, 64), 0.01);
            UpdateWorld();
            Assert.AreEqual(30, td.GetHeight(64, 64), 0.01);
            Assert.AreEqual(15, td.GetHeight(0, 0), 0.01);
        }

        [Test]
        public void UndoRedoSelectsMatchingSnapshot()
        {
            UpdateWorld();
            var revision = world.snapshotRevision;
            Undo.PerformUndo();
            Assert.AreNotEqual(revision, world.snapshotRevision);
            Assert.Greater(ProtoLevelImporter.Plan(Fixture("changed"), world, options).Changes, 0);
            Undo.PerformRedo();
            Assert.AreEqual(revision, world.snapshotRevision, world.sourceFile);
            var plan = ProtoLevelImporter.Plan(Fixture("changed"), world, options);
            Assert.AreEqual(0, plan.Changes, string.Join("\n", plan.Lines));
        }

        [Test]
        public void MissingHistoryPreservesTerrainAndUsesScenePose()
        {
            UpdateWorld();
            Undo.PerformUndo();
            // Имитируем открытие сохранённой старой сцены в новом сеансе без истории Undo.
            world.snapshotRevision = Guid.NewGuid().ToString("N");
            var td = world.GetComponentInChildren<Terrain>().terrainData;
            td.SetHeights(0, 0, new float[,] { { 0.25f } });
            var plan = ProtoLevelImporter.Plan(Fixture("changed"), world, options);
            Assert.IsTrue(plan.warnings.Any(line => line.Contains("Undo history unavailable")));
            Assert.IsFalse(plan.extra.Any(line => line.Contains("rebuilt") || line.Contains("scatter")));
            UpdateWorld();
            Assert.AreEqual(15, td.GetHeight(0, 0), 0.01);
            Assert.AreEqual(5, world.Find("b").transform.position.x);
            Assert.AreEqual(0, ProtoLevelImporter.Plan(Fixture("changed"), world, options).Changes);
        }

        [Test]
        public void KeepTransformAcceptsReturningPolygon()
        {
            var z = world.Find("z");
            z.lockMode = ProtoLevelLock.KeepTransform;
            var position = z.transform.position;
            var zone = z.GetComponent<ProtoLevelZone>();
            var polygon = zone.polygon.ToArray();
            UpdateWorld();
            Assert.AreEqual(3.5f, zone.polygon[1].x);
            ProtoLevelImporter.Update(Fixture("base"), world, options, out _);
            CollectionAssert.AreEqual(polygon, zone.polygon);
            Assert.AreEqual(position, z.transform.position);
            Assert.AreEqual(0, ProtoLevelImporter.Plan(Fixture("base"), world, options).Changes);
        }

        [Test]
        public void ObjectOnlyUpdatesShareTerrainHistory()
        {
            var dir = CopyFixture("base");
            var file = Path.Combine(dir, "world.json");
            var json = File.ReadAllText(file);
            var before = Directory.Exists("Temp/ProtoLevelUndo")
                ? Directory.GetFiles("Temp/ProtoLevelUndo", "terrain_height.raw", SearchOption.AllDirectories).Length : 0;
            var a = world.Find("a");
            var original = a.displayName;
            foreach (var name in new[] { "First", "Second" })
            {
                File.WriteAllText(file, json.Replace("\"id\": \"a\"", "\"id\": \"a\", \"name\": \"" + name + "\""));
                ProtoLevelImporter.Update(dir, world, options, out _);
                Assert.AreEqual(name, a.displayName);
            }
            Assert.AreEqual(before + 1, Directory.GetFiles("Temp/ProtoLevelUndo", "terrain_height.raw", SearchOption.AllDirectories).Length);
            Undo.PerformUndo();
            Assert.AreEqual("First", a.displayName);
            Undo.PerformUndo();
            Assert.AreEqual(original, a.displayName);
            Assert.AreEqual(0, ProtoLevelImporter.Plan(Fixture("base"), world, options).Changes);
        }

        [Test]
        public void UnlockPose()
        {
            var a = world.Find("a");
            a.lockMode = ProtoLevelLock.KeepTransform;
            UpdateWorld();
            Assert.AreEqual(1, a.transform.position.x);
            a.lockMode = ProtoLevelLock.Update;
            UpdateWorld();
            Assert.AreEqual(2, a.transform.position.x);
        }

        [Test]
        public void KeepLineWithMetadataEdit()
        {
            var z = world.Find("z");
            z.transform.position += Vector3.up;
            UpdateWorld();
            var zone = z.GetComponent<ProtoLevelZone>();
            var polygon = zone.polygon.ToArray();
            Assert.AreEqual(2, polygon[1].x);
            var mesh = z.GetComponentInChildren<MeshCollider>().sharedMesh;
            var points = mesh.vertices;
            z.note = "local";
            UpdateWorld();
            Assert.IsEmpty(z.note);
            Assert.AreSame(mesh, z.GetComponentInChildren<MeshCollider>().sharedMesh);
            CollectionAssert.AreEqual(points, mesh.vertices);
            CollectionAssert.AreEqual(polygon, zone.polygon);
            Assert.AreEqual(0, ProtoLevelImporter.Plan(Fixture("changed"), world, options).Changes);
        }

        [Test]
        public void ConflictKeptInUnityIsReportedOnce()
        {
            string dir = CopyFixture("changed");
            ProtoLevelImporter.Update(dir, world, options, out _);
            var a = world.Find("a");
            a.transform.position = Vector3.up;
            // в эскизе дом снова сдвинули: x 2 → 3
            string json = Path.Combine(dir, "world.json");
            File.WriteAllText(json, Regex.Replace(File.ReadAllText(json), @"(""id"":\s*""a"",\s*""pos"":\s*\[\s*)2", "${1}3"));
            var plan = ProtoLevelImporter.Plan(dir, world, options);
            Assert.AreEqual(0, plan.Changes, string.Join("\n", plan.Lines));
            Assert.AreEqual(1, plan.Conflicts);
            var scene = world.gameObject.scene;
            Assert.IsTrue(EditorSceneManager.SaveScene(scene, folder + "/Test.unity"));
            ProtoLevelImporter.Update(dir, world, options, out _);
            Assert.IsFalse(scene.isDirty);
            Assert.AreEqual(Vector3.up, a.transform.position);
            Assert.AreEqual(0, ProtoLevelImporter.Plan(dir, world, options).Conflicts);
        }

        [Test]
        public void UserPrefabKeepsGeometry()
        {
            var zone = world.Find("z");
            string path = folder + "/UserZone.prefab";
            Assert.IsTrue(PrefabUtility.SaveAsPrefabAsset(zone.gameObject, path));
            var mesh = AssetDatabase.LoadAssetAtPath<GameObject>(path).GetComponentInChildren<MeshCollider>().sharedMesh;
            var points = mesh.vertices;
            UpdateWorld();
            Assert.IsTrue(mesh);
            CollectionAssert.AreEqual(points, mesh.vertices);
            Assert.AreNotSame(mesh, zone.GetComponentInChildren<MeshCollider>().sharedMesh);
        }

        // У HDRP не больше 8 слоёв на тайл. Здесь предел 4, а слоёв 5: трава, лес, грунт, скала и грунтовая дорога.
        [TestCase(false)]
        [TestCase(true)]
        public void LayerLimitKeepsRoadPainted(bool fresh)
        {
            string dir = CopyFixture("changed");
            var splat = new byte[65 * 65];
            for (int z = 0; z < 65; z++) for (int x = 0; x < 65; x++) splat[z * 65 + x] = (byte)(x < 32 ? z < 32 ? 0 : 1 : z < 32 ? 2 : 5);
            File.WriteAllBytes(dir + "/terrain_splat.raw", splat);
            options.maxLayers = 4;
            System.Collections.Generic.List<string> report;
            if (fresh)
                world = ProtoLevelImporter.ImportCopy(dir, options, out report).GetComponent<ProtoLevelWorld>();
            else
                ProtoLevelImporter.Update(dir, world, options, out report);
            var td = world.GetComponentInChildren<Terrain>().terrainData;
            CollectionAssert.AreEquivalent(new[] { "grass", "forest", "dirt", "rock" }, td.terrainLayers.Select(l => l.name));
            Assert.Greater(td.GetAlphamaps(7, 7, 1, 1)[0, 0, Array.FindIndex(td.terrainLayers, l => l.name == "dirt")], 0.9f);
            Assert.IsTrue(report.Any(l => l.Contains("road_dirt → dirt (tile 0_0)")), string.Join("\n", report));
            Assert.AreEqual(0, ProtoLevelImporter.Plan(dir, world, options).Changes);
        }
    }
}
