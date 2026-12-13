#!/usr/bin/env python3
"""Проверяет, что офлайн-кэш sw.js перечисляет все файлы редактора и что все перечисленные файлы существуют."""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sw = (ROOT / 'sw.js').read_text(encoding='utf-8')
block = re.search(r'const PRECACHE = \[(.*?)\];', sw, re.S)
listed = set(re.findall(r"'([^']+)'", block.group(1))) if block else set()

needed = {'index.html', 'manifest.webmanifest'}
for pattern in ('css/*.css', 'js/*.js', 'js/editor/*.js', 'js/ai/*.js', 'js/locales/*.js', 'vendor/**/*.js', 'icons/*'):
    needed |= {p.relative_to(ROOT).as_posix() for p in ROOT.glob(pattern) if p.is_file()}

missing = sorted(needed - listed)
absent = sorted(p for p in listed if p != './' and not (ROOT / p).is_file())
for p in missing:
    print(f'✗ нет в PRECACHE sw.js: {p}')
for p in absent:
    print(f'✗ в PRECACHE sw.js, но файла нет: {p}')
if missing or absent:
    sys.exit(1)
print(f'✓ sw.js: все файлы редактора в офлайн-кэше ({len(needed)})')
