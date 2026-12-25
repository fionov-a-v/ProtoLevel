// Запись проекта в открытый файл: разрешения, чужие изменения, пропавший файл, сбой записи.
import { test, eq, ok } from './harness.js';
import { writeProject } from '../../js/filelink.js';

/** Файл «на диске» с тем же интерфейсом, что у FileSystemFileHandle. */
function fakeFile(text, { permission = 'granted', answer = 'granted', failWrite = false } = {}) {
  const f = {
    text, mtime: 1000, missing: false, asked: 0, aborted: false,
    touch(t) { f.text = t; f.mtime += 1000; },
    queryPermission: async () => permission,
    requestPermission: async () => { f.asked++; return (permission = answer); },
    getFile: async () => {
      if (f.missing) throw Object.assign(new Error('нет файла'), { name: 'NotFoundError' });
      return { lastModified: f.mtime };
    },
    createWritable: async () => {
      let buf = '';
      return {
        write: async (t) => { if (failWrite) throw new Error('диск полон'); buf += t; },
        close: async () => f.touch(buf),
        abort: async () => { f.aborted = true; },
      };
    },
  };
  return f;
}

test('filelink: пишет в тот же файл и возвращает его новое время', async () => {
  const f = fakeFile('старое');
  const r = await writeProject(f, 'новое', { mtime: 1000, confirmOverwrite: () => { throw new Error('спрашивать незачем'); } });
  eq(r.status, 'saved');
  eq(r.mtime, 2000);
  eq(f.text, 'новое');
  eq(f.asked, 0, 'разрешение уже есть');
  // второе сохранение — с временем, которое вернуло первое
  eq((await writeProject(f, 'ещё', { mtime: r.mtime, confirmOverwrite: () => false })).status, 'saved');
});

test('filelink: разрешение спрашивает один раз, при отказе файл не трогает', async () => {
  const yes = fakeFile('старое', { permission: 'prompt' });
  eq((await writeProject(yes, 'новое')).status, 'saved');
  await writeProject(yes, 'ещё');
  eq(yes.asked, 1);
  const no = fakeFile('старое', { permission: 'prompt', answer: 'denied' });
  eq((await writeProject(no, 'новое')).status, 'denied');
  eq(no.text, 'старое');
});

test('filelink: файл изменила другая программа — без согласия не перезаписывает', async () => {
  const f = fakeFile('старое');
  f.touch('чужое');
  eq((await writeProject(f, 'новое', { mtime: 1000, confirmOverwrite: () => false })).status, 'cancelled');
  eq(f.text, 'чужое');
  eq((await writeProject(f, 'новое', { mtime: 1000, confirmOverwrite: () => true })).status, 'saved');
  eq(f.text, 'новое');
});

test('filelink: пропавший файл не создаётся заново', async () => {
  const f = fakeFile('старое');
  f.missing = true;
  eq((await writeProject(f, 'новое', { mtime: 1000 })).status, 'missing');
});

test('filelink: при сбое записи прежний файл цел', async () => {
  const f = fakeFile('старое', { failWrite: true });
  let msg = '';
  try { await writeProject(f, 'новое', { mtime: 1000 }); } catch (e) { msg = e.message; }
  eq(msg, 'диск полон');
  eq(f.text, 'старое');
  ok(f.aborted, 'временный файл должен быть отброшен');
});
