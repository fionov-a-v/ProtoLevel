// Выпадающие меню верхней панели («Файл», «Экспорт», «Показать») и вкладки правой панели («Сцена», «Группы»).

import { $ } from './common.js';

const TAB_KEY = 'protolevel.right-tab.v1';

export function closeMenus(except = null) {
  for (const m of document.querySelectorAll('.menu.open')) {
    if (m === except) continue;
    m.classList.remove('open');
    m.querySelector('.menu-pop').hidden = true;
    m.querySelector('.menu-btn').setAttribute('aria-expanded', 'false');
  }
}

function toggleMenu(m) {
  const open = !m.classList.contains('open');
  closeMenus(m);
  m.classList.toggle('open', open);
  m.querySelector('.menu-pop').hidden = !open;
  m.querySelector('.menu-btn').setAttribute('aria-expanded', String(open));
  if (open) m.querySelector('.menu-pop :is(button, input, select)')?.focus({ preventScroll: true });
}

export function initMenus() {
  for (const m of document.querySelectorAll('.menu')) {
    m.querySelector('.menu-btn').addEventListener('click', () => toggleMenu(m));
    // команда выбрана — меню закрывается; флажки («Показать») и кнопки с data-keep оставляют его открытым
    m.querySelector('.menu-pop').addEventListener('click', (e) => { if (e.target.closest('button:not([data-keep])')) closeMenus(); });
    // открытое меню переключается наведением на соседнее, как в настольных программах
    m.addEventListener('pointerenter', () => { if (document.querySelector('.menu.open') && !m.classList.contains('open')) toggleMenu(m); });
  }
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.menu')) closeMenus(); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !document.querySelector('.menu.open')) return;
    const btn = document.querySelector('.menu.open .menu-btn');
    closeMenus();
    btn?.focus();
    e.stopPropagation();
  }, true);
}

export function showTab(tab) {
  for (const b of document.querySelectorAll('#right .tab')) {
    const on = b.dataset.tab === tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  }
  for (const s of document.querySelectorAll('[data-tab-for]')) s.hidden = s.dataset.tabFor !== tab;
  try { localStorage.setItem(TAB_KEY, tab); } catch { /* только на сессию */ }
}

export function initTabs() {
  $('#right .tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) showTab(b.dataset.tab); });
  let tab = 'scene';
  try { tab = localStorage.getItem(TAB_KEY) === 'groups' ? 'groups' : 'scene'; } catch { /* по умолчанию */ }
  showTab(tab);
}
