#!/usr/bin/env python3
"""Проверяет schemas/*.schema.json эталонной библиотекой jsonschema (pip install jsonschema).

1. Каждая схема корректна по метасхеме JSON Schema 2020-12.
2. Примеры из docs и examples/ (если есть) проходят свою схему: файл *.json с "format": "protolevel/world"
   проверяется по world.schema.json, "protolevel/scatter" — по scatter.schema.json.

Юнит-тесты (tests/unit) проверяют свежий экспорт редактора той же схемой, этот скрипт — саму схему и файлы в репозитории.
"""
import json
import pathlib
import sys

from jsonschema import Draft202012Validator

ROOT = pathlib.Path(__file__).resolve().parent.parent
SCHEMAS = {
    'world': json.loads((ROOT / 'schemas/world.schema.json').read_text(encoding='utf-8')),
    'scatter': json.loads((ROOT / 'schemas/scatter.schema.json').read_text(encoding='utf-8')),
}

failed = False
for name, schema in SCHEMAS.items():
    Draft202012Validator.check_schema(schema)
    print(f'✓ schemas/{name}.schema.json — корректная схема')

for path in sorted((ROOT / 'examples').glob('**/*.json')) if (ROOT / 'examples').exists() else []:
    data = json.loads(path.read_text(encoding='utf-8'))
    kind = str(data.get('format', '')).split('/')[-1] if isinstance(data, dict) else ''
    if kind not in SCHEMAS:
        continue
    errors = sorted(Draft202012Validator(SCHEMAS[kind]).iter_errors(data), key=lambda e: list(e.path))
    rel = path.relative_to(ROOT)
    if errors:
        failed = True
        print(f'✗ {rel}')
        for e in errors[:20]:
            print(f'    /{"/".join(map(str, e.path))}: {e.message}')
    else:
        print(f'✓ {rel}')

sys.exit(1 if failed else 0)
