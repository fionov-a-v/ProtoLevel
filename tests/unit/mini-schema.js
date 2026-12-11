// Маленький валидатор JSON Schema (подмножество draft 2020-12) — только то, что используют schemas/*.json.
// Незнакомое ключевое слово — ошибка: схема не должна молча проверяться слабее, чем написано.

const ANNOTATIONS = new Set(['$schema', '$id', 'title', 'description', '$defs']);
const KEYWORDS = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'minItems', 'maxItems',
  'enum', 'const', 'minimum', 'maximum', 'exclusiveMinimum', 'minLength', 'maxLength', '$ref']);

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const typeMatches = (v, t) => typeOf(v) === t || (t === 'number' && typeOf(v) === 'integer');

/** Проверить value по schema. Возвращает список ошибок вида «/objects/0/pos: …» (пустой — значит, верно). */
export function validate(schema, value) {
  const errors = [];
  const root = schema;
  const resolve = (ref) => {
    if (!ref.startsWith('#/')) throw new Error(`Внешние $ref не поддерживаются: ${ref}`);
    return ref.slice(2).split('/').reduce((s, k) => s?.[k], root) ?? (() => { throw new Error(`Нет ${ref}`); })();
  };
  const walk = (s, v, path) => {
    for (const k of Object.keys(s)) if (!KEYWORDS.has(k) && !ANNOTATIONS.has(k)) throw new Error(`Ключевое слово схемы не поддерживается: ${k} (${path || '/'})`);
    const err = (m) => errors.push(`${path || '/'}: ${m}`);
    if (s.$ref) walk(resolve(s.$ref), v, path);
    if (s.type) {
      const types = [].concat(s.type);
      if (!types.some((t) => typeMatches(v, t))) { err(`тип ${typeOf(v)}, ожидался ${types.join(' | ')}`); return; }
    }
    if (s.enum && !s.enum.some((e) => e === v)) err(`${JSON.stringify(v)} не из ${JSON.stringify(s.enum)}`);
    if ('const' in s && s.const !== v) err(`ожидалось ${JSON.stringify(s.const)}`);
    if (typeof v === 'number') {
      if (s.minimum !== undefined && v < s.minimum) err(`${v} < ${s.minimum}`);
      if (s.maximum !== undefined && v > s.maximum) err(`${v} > ${s.maximum}`);
      if (s.exclusiveMinimum !== undefined && v <= s.exclusiveMinimum) err(`${v} ≤ ${s.exclusiveMinimum}`);
    }
    if (typeof v === 'string') {
      if (s.minLength !== undefined && v.length < s.minLength) err(`строка короче ${s.minLength}`);
      if (s.maxLength !== undefined && v.length > s.maxLength) err(`строка длиннее ${s.maxLength}`);
    }
    if (Array.isArray(v)) {
      if (s.minItems !== undefined && v.length < s.minItems) err(`элементов ${v.length} < ${s.minItems}`);
      if (s.maxItems !== undefined && v.length > s.maxItems) err(`элементов ${v.length} > ${s.maxItems}`);
      if (s.items) v.forEach((it, i) => walk(s.items, it, `${path}/${i}`));
    }
    if (typeOf(v) === 'object') {
      for (const r of s.required ?? []) if (!(r in v)) err(`нет обязательного поля ${r}`);
      for (const [k, val] of Object.entries(v)) {
        if (s.properties && k in s.properties) walk(s.properties[k], val, `${path}/${k}`);
        else if (s.additionalProperties === false) err(`лишнее поле ${k}`);
        else if (typeof s.additionalProperties === 'object') walk(s.additionalProperties, val, `${path}/${k}`);
      }
    }
  };
  walk(schema, value, '');
  return errors;
}
