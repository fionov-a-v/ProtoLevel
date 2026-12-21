using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEngine;
using ProtoLevel.Planner;

namespace ProtoLevel.Importer
{
    [CustomEditor(typeof(ProtoLevelEntity)), CanEditMultipleObjects]
    public class ProtoLevelEntityEditor : Editor
    {
        // План мира дорогой (разбор экспорта и Source~, обход сцены), поэтому при выделении он не считается:
        // только по кнопке, а результат помнится, пока не изменились сцена или исходный файл.
        class CachedPlan
        {
            public int version;
            public DateTime stamp;
            public ReimportPlan plan;
        }

        // ключ — сам мир (не GetInstanceID: в Unity 6.7 он устарел с ошибкой компиляции, а GetEntityId нет в 2021.3)
        static readonly Dictionary<ProtoLevelWorld, CachedPlan> plans = new Dictionary<ProtoLevelWorld, CachedPlan>();
        static int version;

        [InitializeOnLoadMethod]
        static void TrackChanges()
        {
            ObjectChangeEvents.changesPublished += (ref ObjectChangeEventStream stream) => version++;
            Undo.undoRedoPerformed += () => version++;
        }

        string status;
        bool canCheck;
        int shownVersion = -1;

        static DateTime Latest(IEnumerable<string> files) =>
            files.Select(f => File.GetLastWriteTimeUtc(f)).DefaultIfEmpty(DateTime.MinValue).Max();

        // Время изменения исходника: .zip, папка экспорта или world.json вместе с картами рядом
        static DateTime Stamp(string path)
        {
            try
            {
                if (string.IsNullOrEmpty(path)) return DateTime.MinValue;
                if (Directory.Exists(path)) return Latest(Directory.GetFiles(path));
                if (!File.Exists(path)) return DateTime.MinValue;
                if (path.EndsWith(".zip", StringComparison.OrdinalIgnoreCase)) return File.GetLastWriteTimeUtc(path);
                string dir = Path.GetDirectoryName(path);
                return Latest(Directory.GetFiles(string.IsNullOrEmpty(dir) ? "." : dir));
            }
            catch (Exception) { return DateTime.MinValue; }
        }

        void OnEnable() => Refresh(false);

        void Refresh(bool compute)
        {
            shownVersion = version;
            status = null;
            canCheck = false;
            var e = (ProtoLevelEntity)target;
            if (!e || !e.owner || Application.isPlaying) return;
            var w = e.owner;
            status = "Imported " + w.importedAt;
            var key = w;
            var stamp = Stamp(w.sourceFile);
            if (!plans.TryGetValue(key, out var cached) || cached.version != version || cached.stamp != stamp)
            {
                if (!compute)
                {
                    canCheck = true;
                    return;
                }
                try
                {
                    var opt = ProtoLevelImporter.LastOptions(w) ?? new ImportOptions();
                    cached = plans[key] = new CachedPlan { version = version, stamp = stamp, plan = ProtoLevelImporter.Plan(w.sourceFile, w, opt) };
                }
                catch (Exception)
                {
                    status += " · source unavailable";
                    return;
                }
            }
            var step = cached.plan.actions.FirstOrDefault(a => a.id == e.id);
            string state = step == null ? "section disabled" :
                step.kind == Operation.Remove || step.kind == Operation.Disable || step.kind == Operation.Keep ?
                "removed from sketch" : step.Writes || step.notes.Count + step.conflicts.Count > 0 ? "source changed" : "up to date";
            status += " · " + state;
        }

        public override void OnInspectorGUI()
        {
            if (shownVersion != version) Refresh(false);
            serializedObject.Update();
            var mode = serializedObject.FindProperty("lockMode");
            EditorGUI.showMixedValue = mode.hasMultipleDifferentValues;
            EditorGUI.BeginChangeCheck();
            int choice = EditorGUILayout.Popup("On reimport", mode.enumValueIndex, new[] { "Update", "Keep transform", "Don't touch" });
            if (EditorGUI.EndChangeCheck()) mode.enumValueIndex = choice;
            EditorGUI.showMixedValue = false;
            if (status != null) EditorGUILayout.HelpBox(status, MessageType.Info);
            if (canCheck && GUILayout.Button("Compare with source")) Refresh(true);
            DrawPropertiesExcluding(serializedObject, "m_Script", "lockMode");
            serializedObject.ApplyModifiedProperties();
        }

        static ProtoLevelEntity[] Selected() => Selection.gameObjects.Where(g => g.scene.isLoaded)
            .Select(g => g.GetComponent<ProtoLevelEntity>()).Where(e => e).ToArray();

        static void Set(ProtoLevelLock mode)
        {
            var items = Selected();
            Undo.RecordObjects(items, "On reimport");
            foreach (var e in items) e.lockMode = mode;
        }

        [MenuItem("GameObject/ProtoLevel/Don't touch on reimport", false, 20)]
        static void Lock() => Set(ProtoLevelLock.DontTouch);
        [MenuItem("GameObject/ProtoLevel/Keep transform on reimport", false, 21)]
        static void Protect() => Set(ProtoLevelLock.KeepTransform);
        [MenuItem("GameObject/ProtoLevel/Update on reimport", false, 22)]
        static void Unlock() => Set(ProtoLevelLock.Update);
        [MenuItem("GameObject/ProtoLevel/Detach from ProtoLevel", false, 23)]
        static void Detach()
        {
            var selected = Selected();
            if (selected.Length == 0 || !EditorUtility.DisplayDialog("Detach from ProtoLevel",
                "Detached objects stay in Unity. Reimport creates a new object for each ID still in the sketch.",
                "Detach", "Cancel")) return;
            foreach (var e in selected)
            {
                foreach (var marker in e.GetComponentsInChildren<ProtoLevelGenerated>(true))
                    if (marker.GetComponentInParent<ProtoLevelEntity>(true) == e) Undo.DestroyObjectImmediate(marker);
                if (e.owner) e.owner.InvalidateIndex();
                Undo.DestroyObjectImmediate(e);
            }
        }
    }
}
