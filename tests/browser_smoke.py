#!/usr/bin/env python3
"""Проверка редактора в настоящем браузере (headless Chromium через Playwright) — для CI.

1. tests/unit.html — юнит-тесты в браузере (те же, что `npm test`, но в Chromium).
2. Первый вход открывает пример «Деревня у реки» один раз. index.html?2d на русском и английском — редактор
   загружается без ошибок, по каждому шаблону создаётся мир,
   на английском в интерфейсе не остаётся русского текста.
3. Открытый файл: Ctrl+S пишет в него же, привязка переживает перезагрузку, чужие правки не затираются.
4. tests/ui-smoke.html — та же проверка шаблонов в 3D-ветке кода (рендерер-заглушка вместо WebGL).

Любая ошибка JS (pageerror, console.error, красное окно ошибки редактора) — провал.

  pip install playwright && python -m playwright install --with-deps chromium
  python3 tests/browser_smoke.py
"""
import socket
import subprocess
import sys
import tempfile
import time
import pathlib
import urllib.request

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
failures = []


def check(cond, msg):
    if not cond:
        failures.append(msg)
        print('  ✗', msg)
    return cond


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def start_server():
    port = free_port()
    proc = subprocess.Popen([sys.executable, str(ROOT / 'serve.py'), str(port)], cwd=ROOT,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = f'http://127.0.0.1:{port}'
    for _ in range(100):
        try:
            urllib.request.urlopen(base + '/index.html', timeout=1)
            return proc, base
        except OSError:
            time.sleep(0.1)
    proc.kill()
    raise SystemExit('serve.py не запустился')


def open_page(browser, url, lang=None):
    """Новая страница в чистом контексте (без автосохранения прошлых проверок); ошибки JS собираются в errors."""
    ctx = browser.new_context(viewport={'width': 1366, 'height': 800}, locale='en-US')
    if lang:
        ctx.add_init_script(f"localStorage.setItem('protolevel.lang', '{lang}')")
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(f'pageerror: {e}'))
    page.on('console', lambda m: m.type == 'error' and errors.append(f'console.error: {m.text}'))
    page.goto(url)
    return page, errors


# Создать мир по шаблону через диалог «Новый мир» и вернуть строку состояния и текст окна ошибки.
MAKE_WORLD = """async (id) => {
  const d = document.querySelector('#dlg-new');
  d.showModal();
  const sel = d.querySelector('#new-template');
  sel.value = id;
  sel.dispatchEvent(new Event('change'));
  // обработчик редактора подписан раньше, поэтому к этому моменту мир уже построен
  const closed = new Promise((r) => d.addEventListener('close', r, { once: true }));
  d.close('ok');
  await closed;
  await new Promise((r) => setTimeout(r, 50));
  return {
    status: document.querySelector('#status-msg')?.textContent ?? '',
    error: document.querySelector('#error-box')?.innerText ?? null,
    objects: document.querySelectorAll('#scene-list .list-item').length,
  };
}"""

# Русский текст в интерфейсе (кроме названия языка в переключателе и содержимого <script>).
CYRILLIC_LEFT = """() => {
  const out = [];
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const s = n.nodeValue.trim();
    if (s && /[А-Яа-яЁё]/.test(s) && s !== 'Русский' && n.parentElement?.tagName !== 'SCRIPT') out.push(s.slice(0, 80));
  }
  for (const el of document.querySelectorAll('[title],[placeholder],[aria-label]')) {
    for (const a of ['title', 'placeholder', 'aria-label']) {
      const v = el.getAttribute(a);
      if (v && /[А-Яа-яЁё]/.test(v)) out.push(`${a}: ${v.slice(0, 80)}`);
    }
  }
  return out;
}"""


# Подписи на карте в каждом режиме меню «Показать»: сколько видно и есть ли наложения.
LABELS = """async () => {
  const sel = document.querySelector('#opt-labels');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = {};
  for (const mode of ['all', 'selected', 'none', 'auto']) {
    sel.value = mode;
    sel.dispatchEvent(new Event('change'));
    await wait(500);
    const box = document.querySelector('.label-layer').getBoundingClientRect();
    const r = [...document.querySelectorAll('.obj-label')].filter((el) => el.checkVisibility({ visibilityProperty: true }))
      .map((el) => el.getBoundingClientRect()).filter((a) => a.right > box.left && a.left < box.right && a.bottom > box.top && a.top < box.bottom);
    let overlaps = 0;
    r.forEach((a, i) => r.slice(i + 1).forEach((b) => { if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) overlaps++; }));
    out[mode] = { shown: r.length, overlaps };
  }
  return { ...out, saved: localStorage.getItem('protolevel.labels.v1') };
}"""

WORLD_STATE = """() => ({
  name: document.querySelector('#world-name').value,
  objects: document.querySelectorAll('#scene-list .list-item').length,
  saved: !!localStorage.getItem('protolevel.autosave.v1'),
})"""


# Диалоги выбора файла в headless не открыть: подставляем настоящие файлы из закрытого хранилища браузера (OPFS).
FAKE_PICKERS = """(() => {
  const dir = () => navigator.storage.getDirectory();
  window.showOpenFilePicker = async () => [await (await dir()).getFileHandle('level.protolevel.json')];
  window.showSaveFilePicker = async (o) => { window.SAVE_ASKED = o.suggestedName; return (await dir()).getFileHandle('copy.protolevel.json', { create: true }); };
  window.FILES = {
    read: async (name) => JSON.parse(await (await (await (await dir()).getFileHandle(name)).getFile()).text()),
    write: async (name, text) => { const w = await (await (await dir()).getFileHandle(name, { create: true })).createWritable(); await w.write(text); await w.close(); },
    remove: async (name) => (await dir()).removeEntry(name),
    save: async (shiftKey = false) => { document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS', key: 's', ctrlKey: true, shiftKey, bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 500)); },
    rename: async (name) => { const i = document.querySelector('#world-name'); i.value = name; i.dispatchEvent(new Event('change')); await new Promise((r) => setTimeout(r, 50)); },
    state: () => { const el = document.querySelector('#file-name'); return el.hidden ? null : el.textContent + (el.classList.contains('dirty') ? ' *' : ''); },
  };
})()"""

# Открыли файл, поправили, Ctrl+S — правка в том же файле.
FILE_OPEN_SAVE = """async () => {
  const F = window.FILES, wait = (ms) => new Promise((r) => setTimeout(r, ms)), out = {};
  const { serializeProject } = await import('/js/io.js');
  const { worldFromTemplate } = await import('/js/templates.js');
  await F.write('level.protolevel.json', JSON.stringify(serializeProject(worldFromTemplate('village', { name: 'Из файла' }))));
  document.querySelector('[data-cmd=open]').click();
  await wait(1500);
  out.opened = [document.querySelector('#world-name').value, F.state()];
  await F.rename('Правка 1');
  out.edited = F.state();
  await F.save();
  out.saved = [(await F.read('level.protolevel.json')).name, F.state()];
  await F.rename('Правка 2');
  await wait(1000); // автосохранение
  return out;
}"""

# После перезагрузки: мир и файл на месте; чужая правка; удалённый файл; новый мир.
FILE_AFTER_RELOAD = """async () => {
  const F = window.FILES, out = {}, asked = [];
  let answer = false;
  window.confirm = (m) => { asked.push(m); return answer; };
  out.restored = [document.querySelector('#world-name').value, F.state()];
  await F.save();
  out.saved = [(await F.read('level.protolevel.json')).name, F.state(), asked.length];
  const other = await F.read('level.protolevel.json');
  await F.write('level.protolevel.json', JSON.stringify({ ...other, name: 'Чужая' }));
  await F.rename('Правка 3');
  await F.save();
  out.refused = [(await F.read('level.protolevel.json')).name, F.state(), asked.length];
  answer = true;
  await F.save();
  out.agreed = [(await F.read('level.protolevel.json')).name, F.state(), asked.length];
  await F.remove('level.protolevel.json');
  await F.rename('Правка 4');
  await F.save();
  out.missing = [(await F.read('copy.protolevel.json')).name, F.state()];
  const d = document.querySelector('#dlg-new');
  d.showModal();
  d.close('ok');
  await new Promise((r) => setTimeout(r, 800));
  out.fresh = [F.state(), (await F.read('copy.protolevel.json')).name];
  return out;
}"""


def wait_editor(page):
    page.wait_for_function("document.querySelector('#mode-hint')?.textContent.length > 0", timeout=30000)


def first_visit_checks(browser, base):
    """Первый вход — пример «Деревня у реки», он сразу в автосохранении; больше пример сам не появляется."""
    print('· первый вход (index.html?2d, en)')
    page, errors = open_page(browser, base + '/index.html?2d', 'en')
    wait_editor(page)
    r = page.evaluate(WORLD_STATE)
    check(r['name'] == 'Riverside village' and r['objects'] >= 10 and r['saved'],
          f'первый вход: ожидался сохранённый пример «Riverside village», получено {r}')
    page.reload()
    wait_editor(page)
    r = page.evaluate(WORLD_STATE)
    check(r['name'] == 'Riverside village', f'второй вход: пример не восстановлен из автосохранения: {r}')
    page.evaluate(MAKE_WORLD, 'empty')
    page.wait_for_timeout(1000)  # автосохранение через 0,7 с после правки
    page.reload()
    wait_editor(page)
    r = page.evaluate(WORLD_STATE)
    check(r['objects'] == 0, f'после «Нового мира» снова открылся пример: {r}')
    page.evaluate("localStorage.removeItem('protolevel.autosave.v1')")
    page.reload()
    wait_editor(page)
    r = page.evaluate(WORLD_STATE)
    check(r['objects'] == 0, f'без автосохранения у вернувшегося пользователя снова открылся пример: {r}')
    check(not errors, f'первый вход: ошибки JS: {errors[:5]}')
    page.context.close()


def file_checks(playwright, base):
    """Ctrl+S пишет в открытый файл, в том числе после перезагрузки. Профиль — на диске: в анонимном доступ к файлу не хранится."""
    print('· сохранение в открытый файл')
    with tempfile.TemporaryDirectory() as profile:
        ctx = playwright.chromium.launch_persistent_context(profile, viewport={'width': 1366, 'height': 800}, locale='ru-RU')
        ctx.add_init_script(FAKE_PICKERS)
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(f'pageerror: {e}'))
        page.on('console', lambda m: m.type == 'error' and errors.append(f'console.error: {m.text}'))
        page.goto(base + '/index.html?2d')
        wait_editor(page)
        r = page.evaluate(FILE_OPEN_SAVE)
        print(f'    {r}')
        name = 'level.protolevel.json'
        check(r['opened'] == ['Из файла', name], f'открытие: мир не связан с файлом: {r["opened"]}')
        check(r['edited'] == name + ' *', f'правка не отмечена: {r["edited"]}')
        check(r['saved'] == ['Правка 1', name], f'Ctrl+S не записал в открытый файл: {r["saved"]}')
        page.reload()
        wait_editor(page)
        page.wait_for_timeout(500)
        r = page.evaluate(FILE_AFTER_RELOAD)
        print(f'    {r}')
        check(r['restored'] == ['Правка 2', name + ' *'], f'после перезагрузки: {r["restored"]}')
        check(r['saved'] == ['Правка 2', name, 0], f'Ctrl+S после перезагрузки: {r["saved"]}')
        check(r['refused'] == ['Чужая', name + ' *', 1], f'чужая правка затёрта без согласия: {r["refused"]}')
        check(r['agreed'] == ['Правка 3', name, 2], f'перезапись с согласия: {r["agreed"]}')
        check(r['missing'] == ['Правка 4', 'copy.protolevel.json'], f'пропавший файл: {r["missing"]}')
        check(r['fresh'] == [None, 'Правка 4'], f'новый мир остался связан со старым файлом: {r["fresh"]}')
        check(not errors, f'сохранение в файл: ошибки JS: {errors[:5]}')
        ctx.close()


def editor_checks(browser, base, path, lang, templates):
    print(f'· {path} ({lang})')
    page, errors = open_page(browser, base + path, lang)
    page.wait_for_function("document.querySelector('#mode-hint')?.textContent.length > 0", timeout=30000)
    check(page.evaluate("document.querySelector('#error-box') === null"), f'{path} [{lang}]: окно ошибки при загрузке')
    if lang == 'en':
        left = page.evaluate(CYRILLIC_LEFT)
        check(not left, f'{path} [en]: русский текст в интерфейсе: {left[:5]}')
    for tpl in templates:
        r = page.evaluate(MAKE_WORLD, tpl)
        check(r['error'] is None, f'{path} [{lang}]: шаблон {tpl}: {(r["error"] or "")[:300]}')
        check(tpl == 'empty' or r['objects'] >= 10, f'{path} [{lang}]: шаблон {tpl}: в списке сцены {r["objects"]} элементов')
        print(f'    {tpl}: {r["status"]}')
        if tpl == 'village':
            lb = page.evaluate(LABELS)
            print(f'    подписи: {lb}')
            check(lb['auto']['shown'] >= 3 and lb['auto']['overlaps'] == 0, f'{path} [{lang}]: подписи «Авто»: {lb["auto"]}')
            check(lb['all']['shown'] > lb['auto']['shown'], f'{path} [{lang}]: «Все» показывает не больше, чем «Авто»: {lb}')
            check(lb['selected']['shown'] == 0 and lb['none']['shown'] == 0, f'{path} [{lang}]: подписи не скрыты: {lb}')
            check(lb['saved'] == 'auto', f'{path} [{lang}]: режим подписей не запомнен: {lb["saved"]}')
    if path == '/index.html?2d':
        contours = page.evaluate("""async () => {
          const { app } = await import('/js/editor/state.js');
          const { setBrush } = await import('/js/editor/tools.js');
          const h = await import('/js/editor/contours-mode.js');
          setBrush('lasso');
          h.setLassoMode('points');
          const draw = x => {
            for (const [dx, z] of [[0, 30], [20, 30], [20, 50], [0, 50]]) {
              app.hit = { x: x + dx, z };
              h.startLasso();
            }
            h.finishLasso();
          };
          const t = app.world.terrain, before = t.version;
          const field = document.querySelector('#lasso-level');
          draw(30);
          const pending = document.querySelector('#dlg-lasso').open && t.version === before;
          field.value = '17';
          document.querySelector('#lasso-apply').click();
          const c = app.world.contours.at(-1), version = t.version;
          draw(80);
          const firstHeight = field.valueAsNumber === +t.heightAt(80, 30).toFixed(2);
          document.querySelector('#lasso-cancel').click();
          app.selectedId = null;
          app.hit = { x: 30, z: 40 };
          h.startLasso();
          return { pending, firstHeight, applied: c?.level === 17 && t.heightAt(40, 40) === 17,
                   unchanged: t.version === version, selected: app.selectedId === c?.id };
        }""")
        check(all(contours.values()), f'{path} [{lang}]: горизонтали {contours}')
        paths = page.evaluate("""async () => {
          const { app, state } = await import('/js/editor/state.js');
          const { setTool, addDraftPoint, finishDraft } = await import('/js/editor/tools.js');
          const { pickAny, select } = await import('/js/editor/selection.js');
          const { history } = await import('/js/editor/world.js');
          const t = app.world.terrain, z = 90, old = t.heightAt(50, z);
          const draw = kind => {
            const terrain = ['ditch', 'river'].includes(kind);
            setTool(terrain ? 'terrain' : 'path');
            const attr = terrain ? 'data-terrain-line' : 'data-draw';
            document.querySelector('[' + attr + '="' + kind + '"]').click();
            for (const x of [30, 50, 70]) { app.hit = { x, z, y: old }; addDraftPoint(); }
            finishDraft();
            return app.world.paths.at(-1);
          };
          const ditch = draw('ditch');
          const cut = Math.abs(t.heightAt(50, z) - old + ditch.depth) < .01;
          history.undo();
          const restored = Math.abs(t.heightAt(50, z) - old) < .01;
          const road = draw('road');
          setTool('select');
          select(road.id);
          const setHeight = (index, height) => {
            const vertex = document.querySelector('[data-t=vertex]');
            vertex.value = index;
            vertex.dispatchEvent(new Event('change', {bubbles:true}));
            const field = document.querySelector('[data-t=vheight]');
            field.value = height;
            field.dispatchEvent(new Event('change', {bubbles:true}));
          };
          setHeight(1, old + 2);
          const raised = road.carved && Math.abs(t.heightAt(50, z) - old - 2) < .01;
          setHeight(2, old + 3);
          const straight = Math.abs(t.heightAt(60, z) - old - 2.5) < .01;
          const route = draw('route');
          app.hit = {x: 40, z, y: t.heightAt(40,z)};
          const routePicked = pickAny() === route.id;
          const river = draw('river');
          const inTerrain = state.panel === 'terrain' && river.kind === 'river';
          setTool('path');
          const separate = !state.terrainLine && !document.querySelector('[data-draw="ditch"],[data-draw="river"]');
          return {cut, restored, raised, straight, routePicked, inTerrain, separate};
        }""")
        check(all(paths.values()), f'{path} [{lang}]: пути {paths}')

        # Кисть задевает только одну половину дороги с заданными высотами.
        before = page.evaluate("""async () => {
          const { top } = await import('/js/editor/scene.js');
          const { app } = await import('/js/editor/state.js');
          const { setBrush, setRadius } = await import('/js/editor/tools.js');
          const { updateOrtho } = await import('/js/editor/view.js');
          setBrush('lower');
          setRadius(1.5);
          Object.assign(top, {cx: 60, cz: 91, scale: 12});
          updateOrtho();
          return [app.world.terrain.heightAt(60, 91), app.world.terrain.heightAt(60, 89)];
        }""")
        # Дождаться доступного холста и провести мазок до измеримого изменения грунта.
        # Одиночный клик сразу после смены камеры зависит от порядка событий и кадров.
        page.locator('#viewport canvas.view2d').hover()
        page.mouse.down()
        try:
            page.wait_for_function("h => window.ws.world.terrain.heightAt(60, 91) < h - 0.05",
                                   arg=before[0], timeout=5000)
        finally:
            page.mouse.up()
        brushed = page.evaluate("""async ([left, right]) => {
          const { app } = await import('/js/editor/state.js');
          const { setTool } = await import('/js/editor/tools.js');
          const { select } = await import('/js/editor/selection.js');
          const { vis } = await import('/js/editor/scene.js');
          const { history } = await import('/js/editor/world.js');
          const road = () => app.world.paths.find(p => p.kind === 'road');
          const t = app.world.terrain;
          const floating = () => vis.get(road().id).children.some(c => c.userData.ownMaterial);
          const sameProfile = (a, b) => Math.abs(t.heightAt(60, 91) - a) < .01 && Math.abs(t.heightAt(60, 89) - b) < .01;
          const lowered = t.heightAt(60, 91);
          const cut = lowered < left - .01 && Math.abs(t.heightAt(60, 89) - right) < .01;
          const draped = !road().carved && !floating();
          const restored = history.undo() && road().carved && sameProfile(left, right);
          const redone = history.redo() && !road().carved && !floating() && sameProfile(lowered, right);
          setTool('select');
          select(road().id);
          const vertex = document.querySelector('[data-t=vertex]');
          vertex.value = 2;
          vertex.dispatchEvent(new Event('change', {bubbles:true}));
          const field = document.querySelector('[data-t=vheight]');
          field.value = road().heights[1];
          field.dispatchEvent(new Event('change', {bubbles:true}));
          const leveled = road().carved && [89, 90, 91].every(z => Math.abs(t.heightAt(60,z) - road().heights[1]) < .01);
          return {cut, draped, restored, redone, leveled};
        }""", before)
        check(all(brushed.values()), f'{path} [{lang}]: кисть поверх дороги {brushed}')
    if path == '/tests/ui-smoke.html':
        states = page.evaluate("""async () => {
          const { vis } = await import('/js/editor/scene.js');
          const click = id => document.getElementById(id).click();
          click('btn-play');
          const sel = document.getElementById('pt-start');
          const marker = vis.get(sel.value);
          const result = [marker.visible];
          click('pt-restart');
          result.push(marker.visible);
          for (const index of [sel.options.length - 1, 0]) {
            sel.selectedIndex = index;
            sel.dispatchEvent(new Event('change'));
            result.push(marker.visible);
          }
          click('pt-stop');
          result.push(marker.visible);
          return result;
        }""")
        check(states == [False, False, True, False, True], f'Видимость маркера старта: {states}')
    check(not errors, f'{path} [{lang}]: ошибки JS: {errors[:5]}')
    page.context.close()


def main():
    proc, base = start_server()
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            print('· tests/unit.html')
            page, errors = open_page(browser, base + '/tests/unit.html')
            page.wait_for_function('window.TEST_RESULTS', timeout=120000)
            r = page.evaluate('({ passed: TEST_RESULTS.passed, failed: TEST_RESULTS.failed, '
                              'fails: TEST_RESULTS.results.filter((t) => !t.ok).map((t) => t.name + ": " + t.error) })')
            print(f'    пройдено {r["passed"]}, упало {r["failed"]}')
            for f in r['fails']:
                check(False, f'unit: {f[:500]}')
            check(not errors, f'unit.html: ошибки JS: {errors[:5]}')
            page.context.close()

            first_visit_checks(browser, base)
            file_checks(p, base)
            for lang in ('ru', 'en'):
                editor_checks(browser, base, '/index.html?2d', lang, ['village', 'arena', 'pass', 'empty'])
            editor_checks(browser, base, '/tests/ui-smoke.html', 'ru', ['village', 'pass'])
            browser.close()
    finally:
        proc.terminate()
    if failures:
        print(f'\n✗ провалов: {len(failures)}')
        return 1
    print('\n✓ редактор в браузере работает')
    return 0


if __name__ == '__main__':
    sys.exit(main())
