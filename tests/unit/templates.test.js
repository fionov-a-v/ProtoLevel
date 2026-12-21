import { test, eq, ok, deepEq } from './harness.js';
import { validate } from './mini-schema.js';
import { TEMPLATES, worldFromTemplate } from '../../js/templates.js';
import { buildBrief } from '../../js/brief.js';
import { maxGrade, gradeLimit } from '../../js/carve.js';
import { scatterCount } from '../../js/scatter.js';
import { grid } from './fixtures.js';
import * as io from '../../js/io.js';
import worldSchema from '../../schemas/world.schema.json' with { type: 'json' };
import scatterSchema from '../../schemas/scatter.schema.json' with { type: 'json' };

const plain = (o) => JSON.parse(JSON.stringify(o));
const built = Object.fromEntries(TEMPLATES.filter((x) => x.build).map((x) => [x.id, worldFromTemplate(x.id)]));

test('templates: пустой шаблон — обычный пустой мир с заданными параметрами', () => {
  const w = worldFromTemplate('empty', { name: 'X', size: 64, baseHeight: 3, maxHeight: 20 });
  eq(w.name, 'X');
  eq(w.terrain.sizeX, 64);
  eq(w.objects.length, 0);
});

for (const [id, w] of Object.entries(built)) {
  test(`templates: «${id}» — данные целы, схема и ссылки в порядке`, () => {
    deepEq(validate(worldSchema, plain(io.buildWorldJson(w))), [], 'world.json по схеме');
    if (scatterCount(w.scatter)) deepEq(validate(scatterSchema, plain(io.buildScatterJson(w))), [], 'scatter.json по схеме');
    const ids = new Set();
    for (const k of io.LAYER_KEYS) for (const e of w[k]) { ok(e.id && !ids.has(e.id), `повторный id ${e.id}`); ids.add(e.id); }
    const groups = new Set(w.groups.map((g) => g.id));
    const b = w.terrain.bounds;
    const inside = ([x, z]) => x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ;
    for (const k of io.LAYER_KEYS) {
      for (const e of w[k]) {
        if (e.group) ok(groups.has(e.group), `${e.id}: нет группы ${e.group}`);
        for (const r of e.refs ?? []) ok(ids.has(r), `${e.id}: ссылка на несуществующий ${r}`);
        if (e.attachedTo) ok(ids.has(e.attachedTo), `${e.id}: привязка к несуществующему ${e.attachedTo}`);
        const pts = e.pos ? [[e.pos[0], e.pos[2]]] : e.polygon ?? e.points;
        for (const p of pts) ok(inside(p), `${e.id}: точка ${p} за картой`);
      }
    }
    for (const o of w.objects) ok(Math.abs(o.pos[1] - w.terrain.heightAt(o.pos[0], o.pos[2])) < 0.11, `${o.id} не на земле`);
    ok(w.objects.length >= 10 && w.zones.length >= 2 && w.paths.length >= 2 && w.notes.length >= 1, 'шаблон показывает основные сущности');
    ok(buildBrief(w).length > 1000, 'brief.md построен');
  });
}

test('templates: врезанные дороги укладываются в норму уклона', () => {
  for (const w of Object.values(built)) {
    for (const p of w.paths.filter((x) => x.kind === 'road')) {
      ok(p.carved, `${p.id} не врезана`);
      ok(maxGrade(w.terrain, p.points, p.closed) <= gradeLimit(p) + 0.03, `${p.id}: уклон круче нормы`);
    }
  }
});

test('templates: шаблон строится одинаково каждый раз', () => {
  const a = worldFromTemplate('arena'), b = worldFromTemplate('arena');
  const json = (w) => JSON.stringify({ ...io.buildWorldJson(w), generatedAt: null });
  eq(json(a), json(b));
  eq(grid(a.terrain).heights.join(), grid(b.terrain).heights.join());
  eq(JSON.stringify(a.terrain.leafStats()), JSON.stringify(b.terrain.leafStats()), 'то же деление сетки');
  eq(JSON.stringify(a.scatter), JSON.stringify(b.scatter));
});
