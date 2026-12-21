using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace ProtoLevel.Importer
{
    /// <summary>
    /// Небольшой JSON-парсер: объект → Dictionary&lt;string, object&gt;, массив → List&lt;object&gt;,
    /// число → double, строка, bool, null. JsonUtility не умеет вложенные массивы вроде [[x, z], ...].
    /// </summary>
    public static class MiniJson
    {
        public static object Parse(string text)
        {
            var p = new Parser(text);
            p.SkipWs();
            var v = p.Value();
            p.SkipWs();
            if (!p.End) throw p.Error("extra characters after JSON");
            return v;
        }

        class Parser
        {
            readonly string s;
            int i;
            public Parser(string text) { s = text ?? ""; if (s.Length > 0 && s[0] == '\uFEFF') i = 1; }
            public bool End => i >= s.Length;

            public FormatException Error(string msg)
            {
                int line = 1;
                for (int k = 0; k < i && k < s.Length; k++) if (s[k] == '\n') line++;
                return new FormatException($"world.json, line {line}: {msg}");
            }

            public void SkipWs()
            {
                while (i < s.Length && char.IsWhiteSpace(s[i])) i++;
            }

            public object Value()
            {
                if (End) throw Error("unexpected end of input");
                char c = s[i];
                switch (c)
                {
                    case '{': return Obj();
                    case '[': return Arr();
                    case '"': return Str();
                    case 't': Lit("true"); return true;
                    case 'f': Lit("false"); return false;
                    case 'n': Lit("null"); return null;
                    default:
                        if (c == '-' || (c >= '0' && c <= '9')) return Num();
                        throw Error($"unexpected character '{c}'");
                }
            }

            void Lit(string w)
            {
                if (string.CompareOrdinal(s, i, w, 0, w.Length) != 0) throw Error($"expected {w}");
                i += w.Length;
            }

            Dictionary<string, object> Obj()
            {
                var d = new Dictionary<string, object>();
                i++;
                SkipWs();
                if (!End && s[i] == '}') { i++; return d; }
                while (true)
                {
                    SkipWs();
                    if (End || s[i] != '"') throw Error("ожидался ключ в кавычках");
                    string k = Str();
                    SkipWs();
                    if (End || s[i] != ':') throw Error("expected ':'");
                    i++;
                    SkipWs();
                    d[k] = Value();
                    SkipWs();
                    if (End) throw Error("unterminated object");
                    if (s[i] == ',') { i++; continue; }
                    if (s[i] == '}') { i++; return d; }
                    throw Error("expected ',' or '}'");
                }
            }

            List<object> Arr()
            {
                var l = new List<object>();
                i++;
                SkipWs();
                if (!End && s[i] == ']') { i++; return l; }
                while (true)
                {
                    SkipWs();
                    l.Add(Value());
                    SkipWs();
                    if (End) throw Error("unterminated array");
                    if (s[i] == ',') { i++; continue; }
                    if (s[i] == ']') { i++; return l; }
                    throw Error("expected ',' or ']'");
                }
            }

            string Str()
            {
                var sb = new StringBuilder();
                i++;
                while (true)
                {
                    if (End) throw Error("unterminated string");
                    char c = s[i++];
                    if (c == '"') return sb.ToString();
                    if (c != '\\') { sb.Append(c); continue; }
                    if (End) throw Error("unterminated string");
                    char e = s[i++];
                    switch (e)
                    {
                        case '"': sb.Append('"'); break;
                        case '\\': sb.Append('\\'); break;
                        case '/': sb.Append('/'); break;
                        case 'b': sb.Append('\b'); break;
                        case 'f': sb.Append('\f'); break;
                        case 'n': sb.Append('\n'); break;
                        case 'r': sb.Append('\r'); break;
                        case 't': sb.Append('\t'); break;
                        case 'u':
                            if (i + 4 > s.Length) throw Error("truncated \\u escape");
                            sb.Append((char)int.Parse(s.Substring(i, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture));
                            i += 4;
                            break;
                        default: throw Error($"unknown escape sequence \\{e}");
                    }
                }
            }

            double Num()
            {
                int start = i;
                if (s[i] == '-') i++;
                while (i < s.Length && "0123456789.eE+-".IndexOf(s[i]) >= 0) i++;
                string t = s.Substring(start, i - start);
                if (!double.TryParse(t, NumberStyles.Float, CultureInfo.InvariantCulture, out var v)) throw Error($"invalid number '{t}'");
                return v;
            }
        }
    }

    /// <summary>Удобный доступ к разобранному JSON с значениями по умолчанию.</summary>
    public static class JsonExt
    {
        public static object Get(this Dictionary<string, object> d, string key) =>
            d != null && d.TryGetValue(key, out var v) ? v : null;

        public static string Str(this Dictionary<string, object> d, string key, string def = "") =>
            d.Get(key) is string s ? s : (d.Get(key) is double n ? n.ToString(CultureInfo.InvariantCulture) : def);

        public static float Num(this Dictionary<string, object> d, string key, float def = 0f) =>
            d.Get(key) is double n ? (float)n : def;

        public static bool Bool(this Dictionary<string, object> d, string key, bool def = false) =>
            d.Get(key) is bool b ? b : def;

        public static Dictionary<string, object> Obj(this Dictionary<string, object> d, string key) =>
            d.Get(key) as Dictionary<string, object>;

        public static List<object> Arr(this Dictionary<string, object> d, string key) =>
            d.Get(key) as List<object> ?? new List<object>();

        public static float AsFloat(object o, float def = 0f) => o is double n ? (float)n : def;

        public static string[] Strings(this Dictionary<string, object> d, string key)
        {
            var l = d.Arr(key);
            var r = new List<string>();
            foreach (var o in l) if (o != null) r.Add(o is double n ? n.ToString(CultureInfo.InvariantCulture) : o.ToString());
            return r.ToArray();
        }

        /// <summary>Ширина реки в каждой из count точек (key = "widths"); пусто, если чисел не столько, сколько точек.</summary>
        public static float[] Widths(this Dictionary<string, object> d, string key, int count)
        {
            var l = d.Arr(key);
            if (count == 0 || l.Count != count) return new float[0];
            var r = new float[count];
            for (int i = 0; i < count; i++) r[i] = Math.Max(0.5f, AsFloat(l[i], 0.5f));
            return r;
        }

        /// <summary>[[x, z], ...] → список точек (x, z).</summary>
        public static List<UnityEngine.Vector2> Points2(this Dictionary<string, object> d, string key)
        {
            var r = new List<UnityEngine.Vector2>();
            foreach (var o in d.Arr(key))
                if (o is List<object> p && p.Count >= 2) r.Add(new UnityEngine.Vector2(AsFloat(p[0]), AsFloat(p[1])));
            return r;
        }

        /// <summary>[a, b, c] → Vector3 (или def).</summary>
        public static UnityEngine.Vector3 Vec3(this Dictionary<string, object> d, string key, UnityEngine.Vector3 def)
        {
            return d.Get(key) is List<object> p && p.Count >= 3
                ? new UnityEngine.Vector3(AsFloat(p[0]), AsFloat(p[1]), AsFloat(p[2]))
                : def;
        }
    }
}
