"""Проверка метаданных пакета без установки Unity."""
from pathlib import Path
import re
import sys

repo = Path(__file__).resolve().parents[1]
package = repo / 'unity/com.protolevel.importer'
errors = []
guids = {}
for path in sorted(repo.rglob('*')):
    if '.git' in path.parts or any(s.endswith('~') for s in path.parts):
        continue
    inside = package in path.parents
    if path.suffix != '.meta':
        if inside and not Path(str(path) + '.meta').is_file():
            errors.append(f'Missing meta: {path}')
        continue
    if inside and not path.with_suffix('').exists():
        errors.append(f'Orphan: {path}')
    match = re.search(r'^guid: ([0-9a-fA-F]{32})\s*$', path.read_text(encoding='utf-8-sig'), re.M)
    if not match:
        errors.append(f'Invalid GUID: {path}')
        continue
    guid = match[1].lower()
    if guid in guids:
        errors.append(f'Duplicate GUID: {path}, {guids[guid]}')
    guids[guid] = path

if errors or not package.is_dir():
    sys.exit('\n'.join(errors) or 'Missing Unity package')
print(f'Unity metadata OK ({len(guids)} GUIDs)')
