#!/usr/bin/env python3
"""Проверка перевода интерфейса (см. js/i18n.js).

1. Каждая русская строка в js/*.js и js/editor/*.js стоит внутри вызова t/tr/tn/tw (или это подпись словаря в catalog.js:
   label/description/hint, которую переводит localize()). Строки на строке кода с комментарием «// i18n-key» —
   ключи, которые переводятся через переменную (t(DIRS[i])): они тоже должны быть в словаре.
   Строка с комментарием «// i18n-ok» не проверяется (не текст интерфейса).
2. Для каждой такой строки есть перевод в js/locales/en.js; для tn/tw — ключ «одна|две|пять».
3. Русский текст и подсказки (title, placeholder, aria-label) в index.html есть в en.js — их переводит translateDom().

  python3 tests/check_i18n.py           проверка (код выхода 1 при ошибках)
  python3 tests/check_i18n.py --missing  только список недостающих ключей, по строке JSON на ключ
"""
import html.parser
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
CYR = re.compile('[А-Яа-яЁё]')
CALLS = {'t', 'tr', 'tn', 'tw'}
CATALOG_FIELDS = re.compile(r'\b(label|description|hint)\s*:\s*$')


def load_en():
    src = (ROOT / 'js/locales/en.js').read_text(encoding='utf-8')
    m = re.search(r'^export default', src, re.M)
    body = src[m.end():].strip().rstrip(';')
    return json.loads(body)


def scan(src, line0=1):
    """Строковые литералы JS: (строка, кавычка, текст, имя вызова, номер аргумента, текст перед литералом).
    У шаблонов `…${expr}…` текст — только статичные части; выражения внутри ${} разбираются отдельно."""
    out, stack = [], []  # stack: [имя вызова, номер аргумента]
    i, n, line = 0, len(src), line0
    while i < n:
        c = src[i]
        if c == '\n':
            line += 1; i += 1; continue
        if src.startswith('//', i):
            j = src.find('\n', i); i = n if j < 0 else j; continue
        if src.startswith('/*', i):
            j = src.find('*/', i); line += src.count('\n', i, j); i = j + 2; continue
        if c in '\'"`':
            q, j, start = c, i + 1, line
            static, nested = [], []
            seg = j
            while j < n and src[j] != q:
                if src[j] == '\\':
                    j += 2; continue
                if q == '`' and src.startswith('${', j):
                    static.append(src[seg:j])
                    k, depth = j + 2, 1
                    while k < n and depth:
                        depth += {'{': 1, '}': -1}.get(src[k], 0); k += 1
                    nested.append((j + 2, k - 1))
                    j = seg = k
                    continue
                j += 1
            static.append(src[seg:j])
            text = '${…}'.join(static)
            call = stack[-1] if stack else [None, 0]
            out.append((start, q, text, call[0], call[1], src[max(0, i - 40):i]))
            for a, b in nested:
                out.extend(scan(src[a:b], start + src.count('\n', i, a)))
            line += src.count('\n', i, j)
            i = j + 1; continue
        if c == '/' and i and re.match(r'[=(,:!&|?{};\s]', src[i - 1]) and src[i + 1:i + 2] not in (' ', '='):
            j = i + 1  # регулярное выражение
            while j < n and src[j] not in '/\n':
                if src[j] == '\\': j += 1
                elif src[j] == '[':
                    while j < n and src[j] != ']': j += 1
                j += 1
            i = j + 1; continue
        if c == '(':
            m = re.search(r'([A-Za-z_$][\w$]*)\s*$', src[max(0, i - 40):i])
            stack.append([m.group(1) if m else None, 0])
        elif c == ')' and stack:
            stack.pop()
        elif c == ',' and stack:
            stack[-1][1] += 1
        i += 1
    return out


class HtmlTexts(html.parser.HTMLParser):
    def __init__(self):
        super().__init__(); self.items = []; self.skip = 0
    def handle_starttag(self, tag, attrs):
        if tag in ('script', 'style'): self.skip += 1
        for k, v in attrs:
            if k in ('title', 'placeholder', 'aria-label') and v and CYR.search(v): self.items.append((self.getpos()[0], v.strip()))
    def handle_endtag(self, tag):
        if tag in ('script', 'style'): self.skip -= 1
    def handle_data(self, data):
        if not self.skip and CYR.search(data): self.items.append((self.getpos()[0], data.strip()))


def main():
    en = load_en()
    errors, missing = [], {}
    for path in sorted([*(ROOT / 'js').glob('*.js'), *(ROOT / 'js/editor').glob('*.js')]):
        if path.name == 'i18n.js':
            continue
        src = path.read_text(encoding='utf-8')
        lines = src.split('\n')
        for ln, q, text, call, arg, before in scan(src):
            if not CYR.search(text) or 'i18n-ok' in lines[ln - 1]:
                continue
            where = f'{path.relative_to(ROOT)}:{ln}'
            if path.name == 'catalog.js' and CATALOG_FIELDS.search(before) or 'i18n-key' in lines[ln - 1]:
                key = text
            elif call in ('t', 'tr') and arg == 0 and '${…}' not in text:
                key = text
            elif call in ('tn', 'tw') and arg in (1, 2, 3) and '${…}' not in text:
                continue  # ключ собирается ниже из трёх форм
            else:
                errors.append(f'{where}: русская строка не переведена (оберните в t()): {text[:90]}')
                continue
            if key not in en:
                missing[key] = where
        # tn/tw: три формы подряд
        for m in re.finditer(r"\bt[nw]\([^,()]+,\s*'([^']*)',\s*'([^']*)',\s*'([^']*)'\)", src):
            key = '|'.join(m.groups())
            if key not in en:
                missing[key] = f'{path.relative_to(ROOT)}:{src.count(chr(10), 0, m.start()) + 1}'
    parser = HtmlTexts()
    parser.feed((ROOT / 'index.html').read_text(encoding='utf-8'))
    for ln, text in parser.items:
        if text not in en:
            missing[text] = f'index.html:{ln}'

    if '--missing' in sys.argv:
        for k, where in missing.items():
            print(json.dumps({'key': k, 'where': where}, ensure_ascii=False))
        return 0
    for e in errors:
        print('✗', e)
    for k, where in missing.items():
        print(f'✗ {where}: нет перевода в js/locales/en.js: {k[:90]}')
    if errors or missing:
        print(f'\nне переведено: {len(errors)}, нет в словаре: {len(missing)}')
        return 1
    print(f'✓ перевод полный: {len(en)} фраз в js/locales/en.js')
    return 0


if __name__ == '__main__':
    sys.exit(main())
