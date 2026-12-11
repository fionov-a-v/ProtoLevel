// Минимальный тестовый каркас без зависимостей: одни и те же тесты идут в браузере (tests/unit.html)
// и в Node (tests/run-node.mjs, для CI).

const tests = [];

/** Зарегистрировать тест. fn может быть async. */
export function test(name, fn) { tests.push({ name, fn }); }

class AssertionError extends Error {}

export function ok(value, msg = 'ожидалось истинное значение') {
  if (!value) throw new AssertionError(msg);
}

export function eq(actual, expected, msg = '') {
  if (!Object.is(actual, expected)) {
    throw new AssertionError(`${msg ? msg + ': ' : ''}ожидалось ${fmt(expected)}, получено ${fmt(actual)}`);
  }
}

export function near(actual, expected, eps = 1e-6, msg = '') {
  if (!(Math.abs(actual - expected) <= eps)) {
    throw new AssertionError(`${msg ? msg + ': ' : ''}ожидалось ${expected} ± ${eps}, получено ${actual}`);
  }
}

export function deepEq(actual, expected, msg = '') {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new AssertionError(`${msg ? msg + ': ' : ''}ожидалось ${e}, получено ${a}`);
}

export function throws(fn, pattern, msg = 'ожидалось исключение') {
  try { fn(); } catch (e) {
    if (pattern && !pattern.test(String(e?.message ?? e))) {
      throw new AssertionError(`${msg}: текст ошибки «${e?.message}» не подходит под ${pattern}`);
    }
    return;
  }
  throw new AssertionError(msg);
}

const fmt = (v) => (typeof v === 'string' ? JSON.stringify(v) : String(v));

/** Прогнать все зарегистрированные тесты. Возвращает { passed, failed, results }. */
export async function run() {
  const results = [];
  for (const t of tests) {
    try {
      await t.fn();
      results.push({ name: t.name, ok: true });
    } catch (e) {
      results.push({ name: t.name, ok: false, error: e instanceof AssertionError ? e.message : (e?.stack ?? String(e)) });
    }
  }
  const failed = results.filter((r) => !r.ok).length;
  return { passed: results.length - failed, failed, results };
}
