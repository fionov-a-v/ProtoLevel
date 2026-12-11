import { test, eq, ok, deepEq, throws } from './harness.js';
import { validate } from './mini-schema.js';
import * as io from '../../js/io.js';
import { sampleWorld } from './fixtures.js';
import worldSchema from '../../schemas/world.schema.json' with { type: 'json' };
import scatterSchema from '../../schemas/scatter.schema.json' with { type: 'json' };

const plain = (o) => JSON.parse(JSON.stringify(o));

test('schema: экспорт world.json соответствует schemas/world.schema.json', () => {
  deepEq(validate(worldSchema, plain(io.buildWorldJson(sampleWorld()))), []);
});

test('schema: пустой мир тоже валиден', () => {
  deepEq(validate(worldSchema, plain(io.buildWorldJson(io.emptyWorld({ sizeX: 32, sizeZ: 32 })))), []);
});

test('schema: scatter.json соответствует схеме', () => {
  deepEq(validate(scatterSchema, plain(io.buildScatterJson(sampleWorld()))), []);
});

test('schema: минимальный world.json, написанный ИИ, валиден', () => {
  const j = {
    format: 'protolevel/world', version: 1, name: 'От ИИ',
    terrain: { bounds: { minX: 0, minZ: 0, maxX: 128, maxZ: 128 }, size: [128, 128], heightRange: [0, 40] },
    objects: [{ id: 'tower_01', preset: 'tower', pos: [64, 5, 64] }],
  };
  deepEq(validate(worldSchema, j), []);
});

test('schema: ловит типичные ошибки', () => {
  const j = plain(io.buildWorldJson(sampleWorld()));
  j.objects[0].pos = [1, 2];
  j.paths[0].kind = 'highway';
  j.walls[0].colour = 'red';
  delete j.terrain.bounds;
  const errs = validate(worldSchema, j);
  eq(errs.length, 4, errs.join('\n'));
  ok(errs.some((e) => e.startsWith('/objects/0/pos')));
  ok(errs.some((e) => e.includes('highway')));
  ok(errs.some((e) => e.includes('colour')));
  ok(errs.some((e) => e.includes('bounds')));
});

test('schema: валидатор не пропускает незнакомые ключевые слова', () => {
  throws(() => validate({ type: 'string', pattern: '^a' }, 'a'), /не поддерживается: pattern/);
});

test('io: файл новее редактора не открывается, старые версии мигрируют', () => {
  const p = plain(io.serializeProject(sampleWorld()));
  throws(() => io.deserializeProject({ ...p, version: 999 }), /более новой версией/);
  throws(() => io.layersFromWorldJson({ ...plain(io.buildWorldJson(sampleWorld())), version: 999 }), /более новой версией/);
  eq(io.migrate({ format: 'protolevel/world' }).version, 1, 'без version — считается версией 1');
});
