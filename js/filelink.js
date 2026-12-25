// Запись проекта в файл, к которому браузер дал доступ (File System Access API: Chrome, Edge и другие на Chromium).
// Без DOM: проверяется в tests/unit/filelink.test.js; привязка мира к файлу и сообщения — в js/editor/project-file.js.

/**
 * Записать text в файл handle.
 * mtime — время изменения файла, каким мы его видели в последний раз; null — не сверять (файл только что выбрали).
 * confirmOverwrite() спрашивает пользователя, если файл с тех пор изменил кто-то другой.
 * → { status: 'saved', mtime } | { status: 'denied' | 'missing' | 'cancelled' }; прочие ошибки — исключением.
 * Браузер пишет во временный файл и подменяет им настоящий в close(): при сбое прежний файл остаётся целым.
 */
export async function writeProject(handle, text, { mtime = null, confirmOverwrite = () => true } = {}) {
  const mode = { mode: 'readwrite' };
  if (await handle.queryPermission(mode) !== 'granted' && await handle.requestPermission(mode) !== 'granted') return { status: 'denied' };
  try {
    const now = (await handle.getFile()).lastModified;
    if (mtime !== null && now !== mtime && !await confirmOverwrite()) return { status: 'cancelled' };
    const out = await handle.createWritable();
    try {
      await out.write(text);
      await out.close();
    } catch (e) {
      await out.abort?.().catch(() => {}); // временный файл не оставляем
      throw e;
    }
    return { status: 'saved', mtime: (await handle.getFile()).lastModified };
  } catch (e) {
    if (e?.name === 'NotFoundError') return { status: 'missing' };
    throw e;
  }
}
