// Свои слои окраски, высоты разброса.
import { test, eq, ok, deepEq } from './harness.js';
import * as io from '../../js/io.js';
import { MAX_LAYERS, TERRAIN_LAYERS, normalizeCustomLayers, slugId } from '../../js/catalog.js';
import { defaultHeightRange, heightToScale, scatterDab } from '../../js/scatter.js';
import { PRESET_BY_ID } from '../../js/catalog.js';
import { sampleWorld, setPoint } from './fixtures.js';

const roundTrip = (w) => io.deserializeProject(JSON.parse(JSON.stringify(io.serializeProject(w))));

test('layers: свои слои — индексы с 8, уникальные id и символы, id из русского названия', () => {
  const list = normalizeCustomLayers([
    { label: 'Болото', color: '#3a5a40' },
    { label: 'Болото', color: 'не цвет' },
    { id: 'grass', label: 'Ещё трава', color: '#00ff00' },
  ]);
  eq(list.length, 3);
  deepEq(list.map((l) => l.index), [8, 9, 10]);
  eq(list[0].id, 'boloto');
  eq(list[1].id, 'boloto_2', 'повтор id получает номер');
  ok(list[2].id !== 'grass', 'id встроенного слоя не занимается');
  eq(list[1].color, '#c080ff', 'неверный цвет — цвет по умолчанию');
  const chars = new Set([...TERRAIN_LAYERS, ...list].map((l) => l.char));
  eq(chars.size, TERRAIN_LAYERS.length + 3, 'символы overview не повторяются');
  eq(slugId('Мокрый песок 2'), 'mokryy_pesok_2');
  eq(normalizeCustomLayers(Array.from({ length: 40 }, (_, i) => ({ label: `L${i}` }))).length, MAX_LAYERS - TERRAIN_LAYERS.length, 'не больше 32 слоёв всего');
});

test('layers: удаление слоя сдвигает индексы, его клетки становятся травой', () => {
  const w = sampleWorld();
  const T = w.terrain;
  T.setCustomLayers([{ label: 'A', color: '#111111' }, { label: 'B', color: '#222222' }]);
  eq(T.layers.length, 10);
  setPoint(T, 1, 0, null, 8); setPoint(T, 2, 0, null, 9);
  const remap = T.layers.map((x) => (x.index < 8 ? x.index : x.index === 8 ? 0 : x.index - 1));
  T.setCustomLayers(T.customLayers.filter((l) => l.index !== 8), remap);
  eq(T.layers.length, 9);
  eq(T.layers[8].label, 'B');
  eq(T.layerAt(1, 0), 0, 'точка удалённого слоя — трава');
  eq(T.layerAt(2, 0), 8, 'слой B теперь с индексом 8');
});

test('layers: свои слои сохраняются в проекте и уходят в world.json', () => {
  const w = sampleWorld();
  w.terrain.setCustomLayers([{ label: 'Болото', color: '#3a5a40' }]);
  for (let x = 0; x < 10; x++) setPoint(w.terrain, x, 0, null, 8);
  const back = roundTrip(w);
  deepEq(back.terrain.customLayers, w.terrain.customLayers);
  eq(back.terrain.layerAt(0, 0), 8);
  const wj = io.buildWorldJson(w);
  const l = wj.terrain.layers.find((x) => x.index === 8);
  ok(l && l.id === 'boloto' && l.color === '#3a5a40', 'слой в world.json');
  deepEq(wj.terrain.layers.map((x) => x.index), wj.terrain.layers.map((_, i) => i), 'индексы подряд');
  ok(wj.terrain.overview.layerMap.at(-1).map.startsWith(l.char), 'символ своего слоя в overview');
  // старый проект без customLayers открывается как раньше
  const plain = JSON.parse(JSON.stringify(io.serializeProject(sampleWorld())));
  eq(plain.terrain.customLayers, undefined);
  eq(io.deserializeProject(plain).terrain.layers.length, TERRAIN_LAYERS.length);
});

test('layers: снимок для отмены хранит свои слои и потолок высоты', () => {
  const w = sampleWorld();
  w.terrain.setCustomLayers([{ label: 'A', color: '#111111' }]);
  const s = w.terrain.undoSettings();
  eq(s.maxHeight, w.terrain.maxHeight);
  eq(s.customLayers.length, 1);
  w.terrain.customLayers[0].label = 'изменено';
  eq(s.customLayers[0].label, 'A', 'снимок — копия');
});

test('scatter: высота экземпляров в заданных пределах', () => {
  const w = sampleWorld();
  w.scatter = {};
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  scatterDab(w, 32, 24, { presets: ['tree', 'bush'], radius: 14, density: 3, heights: { tree: [5, 6], bush: [0.5, 0.8] } }, rnd);
  ok(w.scatter.tree?.length > 3 && w.scatter.bush?.length > 3, 'посажено');
  for (const [id, [lo, hi]] of [['tree', [5, 6]], ['bush', [0.5, 0.8]]]) {
    for (const it of w.scatter[id]) {
      const h = PRESET_BY_ID[id].size[1] * it[3];
      ok(h >= lo - 0.05 && h <= hi + 0.05, `${id}: высота ${h.toFixed(2)} м вне ${lo}…${hi}`);
    }
  }
  eq(heightToScale('tree', PRESET_BY_ID.tree.size[1] * 2), 2);
  deepEq(defaultHeightRange('tree'), [5.3, 8.8]);
});
