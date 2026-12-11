import { test, eq, ok } from './harness.js';
import { buildBrief } from '../../js/brief.js';
import { crc32, makeZip } from '../../js/zip.js';
import { History } from '../../js/history.js';
import { sampleWorld } from './fixtures.js';

test('brief: упоминает мир, сущности и группы', () => {
  const md = buildBrief(sampleWorld());
  ok(md.startsWith('# Тестовый мир'), 'заголовок');
  for (const s of ['house_small_01', 'wall_01', 'zone_01', 'road_01', 'note_01', 'Деревня', 'Кузнец даёт первый квест']) {
    ok(md.includes(s), `нет «${s}»`);
  }
});

test('zip: crc32 и структура архива', async () => {
  eq(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const blob = makeZip([{ name: 'a.txt', data: 'hello' }, { name: 'папка/б.json', data: new Uint8Array([1, 2, 3]) }]);
  const b = new Uint8Array(await blob.arrayBuffer());
  const dv = new DataView(b.buffer);
  eq(dv.getUint32(0, true), 0x04034b50, 'локальный заголовок');
  const end = b.length - 22;
  eq(dv.getUint32(end, true), 0x06054b50, 'конец центрального каталога');
  eq(dv.getUint16(end + 10, true), 2, 'два файла');
  eq(new TextDecoder().decode(b.slice(30 + 5, 30 + 10)), 'hello', 'данные без сжатия');
});

test('history: undo/redo и сброс redo новой записью', () => {
  let state = 0;
  const h = new History(() => state, (s) => { state = s; }, 3);
  h.record(); state = 1;
  h.record(); state = 2;
  ok(h.undo()); eq(state, 1);
  ok(h.redo()); eq(state, 2);
  h.undo(); h.record(); state = 5;
  ok(!h.redo(), 'после новой записи redo пуст');
  for (let i = 0; i < 5; i++) { h.record(); state += 1; }
  eq(h.undoStack.length, 3, 'лимит истории');
});
