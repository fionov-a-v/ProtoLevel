// Ошибки на экран: необработанные исключения показываются окном во вьюпорте, а не теряются в консоли.

import { t as tr } from '../i18n.js';
import { $ } from './common.js';

// ======================= Ошибки на экран =======================
// Чёрный экран без объяснений хуже любой ошибки: показываем её прямо во вьюпорте.
const shownErrors = new Set();
export function showError(msg) {
  const text = String(msg).slice(0, 2000);
  if (shownErrors.has(text)) return;
  shownErrors.add(text);
  let box = $('#error-box');
  if (!box) {
    box = document.createElement('div');
    box.id = 'error-box';
    box.innerHTML = `<b>${tr('Ошибка — пришлите этот текст разработчику')}</b><button title="${tr('Скрыть')}">×</button><pre></pre>`;
    box.querySelector('button').onclick = () => box.remove();
    $('#viewport').appendChild(box);
  }
  box.querySelector('pre').textContent += text + '\n\n';
  console.error(msg);
}
window.addEventListener('error', (e) => showError(`${e.message}\n${e.filename}:${e.lineno}:${e.colno}\n${e.error?.stack ?? ''}`));
window.addEventListener('unhandledrejection', (e) => showError(e.reason?.stack ?? e.reason));
