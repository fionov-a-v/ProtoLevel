using System;
using UnityEditor;
using UnityEngine;
using ProtoLevel.Planner;

namespace ProtoLevel.Importer
{
    internal class ReimportPreviewWindow : EditorWindow
    {
        ReimportPlan plan;
        Action apply;
        Vector2 scroll;
        int filter;
        static readonly string[] Filters = { "All", "Create", "Update", "Remove", "Disable", "Keep", "Skip" };

        internal static void Open(ReimportPlan plan, Action apply)
        {
            var w = CreateInstance<ReimportPreviewWindow>();
            w.titleContent = new GUIContent("Preview changes");
            w.plan = plan;
            w.apply = apply;
            w.minSize = new Vector2(510, 330);
            w.ShowModalUtility();
        }

        void OnGUI()
        {
            if (plan == null) return;
            EditorGUILayout.LabelField(plan.Summary, EditorStyles.boldLabel);
            filter = EditorGUILayout.Popup("Action", filter, Filters);
            scroll = EditorGUILayout.BeginScrollView(scroll);
            if (filter == 0)
            {
                foreach (string line in plan.extra) EditorGUILayout.LabelField(line);
                foreach (string line in plan.warnings) EditorGUILayout.HelpBox(line, MessageType.Warning);
            }
            foreach (var a in plan.actions)
                if ((filter == 0 || filter == (int)a.kind + 1) && (a.Writes || a.notes.Count + a.conflicts.Count > 0))
                    EditorGUILayout.LabelField(a.ToString(), EditorStyles.wordWrappedLabel);
            EditorGUILayout.EndScrollView();
            // без изменений, но с конфликтами Apply тоже нужен: он запоминает решение «оставить как в Unity»
            using (new EditorGUI.DisabledScope(plan.Changes == 0 && plan.Conflicts == 0))
                if (GUILayout.Button("Apply"))
                {
                    EditorApplication.delayCall += apply.Invoke;
                    Close();
                }
        }
    }
}
