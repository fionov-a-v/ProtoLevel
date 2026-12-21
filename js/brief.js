import { layersOf, PRESET_BY_ID, KINDS, WALL_BY_ID, ZONE_BY_ID, PATH_BY_ID, SURFACE_BY_ID } from './catalog.js';
import { maxGrade } from './carve.js';
import { r1, polylineLength, polygonArea, pointInPolygon, centroid, dirName, vecDirName, sectorName } from './geom.js';
import { t as tr, tn } from './i18n.js';

// brief.md — описание мира человеческим языком. Генерируется только из данных, без ИИ.
// Предназначено как первый контекст для Claude/ChatGPT вместе с world.json и topdown.png.
// Пишется на языке интерфейса.

const fmtP = (x, z) => `(${r1(x)}, ${r1(z)})`;
const pts = (n) => tn(n, 'точка', 'точки', 'точек');

export function buildBrief(world) {
  const t = world.terrain;
  const S = t.bounds;
  const st = t.stats();
  const L = [];
  const zonesOf = (x, z) => world.zones.filter((zn) => zn.polygon.length >= 3 && pointInPolygon([x, z], zn.polygon))
    .sort((a, b) => polygonArea(a.polygon) - polygonArea(b.polygon));
  const where = (x, z) => {
    const zs = zonesOf(x, z);
    return `${fmtP(x, z)}, ${sectorName(x, z, S)}` + (zs.length ? tr(', в {zones}', { zones: zs.map((q) => q.id).join(' / ') }) : '');
  };
  const groupName = (e) => (e.group ? world.groups?.find((g) => g.id === e.group)?.name : null);
  const extra = (e) => [
    e.name ? tr('«{name}»', { name: e.name }) : '',
    groupName(e) ? tr('группа «{name}»', { name: groupName(e) }) : '',
    e.tags?.length ? tr('теги: {list}', { list: e.tags.join(', ') }) : '',
    e.refs?.length ? tr('связано с: {list}', { list: e.refs.join(', ') }) : '',
  ].filter(Boolean).join('; ');
  const notesFor = (id) => world.notes.filter((n) => n.attachedTo === id);
  const noteLine = (text) => `  - ${tr('Заметка: {text}', { text })}`;

  L.push(`# ${world.name}`, '');
  L.push(tr('Эскиз игрового мира из ProtoLevel. Точные данные — в world.json, вид сверху — topdown.png.'), '');
  L.push(tr('**Система координат (как в Unity):** метры; +X — восток, +Y — вверх, +Z — север; (0,0,0) — юго-западный угол на высоте 0. `rotY` — поворот по часовой при взгляде сверху: 0 — лицом на север, 90 — на восток.'), '');

  // ---------- рельеф ----------
  L.push(tr('## Рельеф'), '');
  L.push(tr('- Размер карты: {sx}×{sz} м, от ({x0}, {z0}) до ({x1}, {z1}). Высоты: от {min} до {max} м (средняя {mean} м, предел террейна {limit} м).', {
    sx: t.sizeX, sz: t.sizeZ, x0: S.minX, z0: S.minZ, x1: S.maxX, z1: S.maxZ, min: r1(st.min), max: r1(st.max), mean: r1(st.mean), limit: t.maxHeight,
  }));
  if (st.max - st.min > 1) {
    const [hx, hz] = st.maxAt, [lx, lz] = st.minAt;
    L.push(tr('- Самая высокая точка ≈ {hi} м в {hp} ({hs}); самая низкая ≈ {lo} м в {lp} ({ls}).', {
      hi: r1(st.max), hp: fmtP(hx, hz), hs: sectorName(hx, hz, S), lo: r1(st.min), lp: fmtP(lx, lz), ls: sectorName(lx, lz, S),
    }));
  } else {
    L.push(tr('- Рельеф практически плоский.'));
  }
  const LAYERS_T = layersOf(t);
  const counts = t.layerCounts(), total = counts.reduce((a, b) => a + b, 0);
  const layerStr = LAYERS_T.map((l) => [l, counts[l.index] / total]).filter(([, f]) => f > 0)
    .sort((a, b) => b[1] - a[1]).map(([l, f]) => `${l.label.toLowerCase()} (${l.id}) ${f < 0.01 ? '<1' : Math.round(f * 100)}%`).join(', ');
  L.push(tr('- Поверхность: {list}.', { list: layerStr }));
  L.push('', tr('По секторам (3×3, север сверху):'), '');
  L.push(tr('| | Запад | Центр | Восток |'), '|---|---|---|---|');
  for (const [rowName, r] of [[tr('Север'), 2], [tr('Середина'), 1], [tr('Юг'), 0]]) {
    const cells = [0, 1, 2].map((c) => {
      let sum = 0, n = 0, mx = -Infinity;
      const lc = new Array(LAYERS_T.length).fill(0);
      const w3 = t.sizeX / 3, h3 = t.sizeZ / 3;
      const x0 = S.minX + c * w3, z0 = S.minZ + r * h3, stp = Math.max(t.cell, Math.max(w3, h3) / 16);
      for (let x = x0; x <= x0 + w3; x += stp) for (let z = z0; z <= z0 + h3; z += stp) {
        const h = t.heightAt(x, z); sum += h; n++; mx = Math.max(mx, h); lc[t.layerAt(x, z)]++;
      }
      const dom = (LAYERS_T[lc.indexOf(Math.max(...lc))] ?? LAYERS_T[0]).label.toLowerCase();
      const here = sectorName(x0 + 1, z0 + 1, S);
      const objs = world.objects.filter((o) => sectorName(o.pos[0], o.pos[2], S) === here).length;
      let trees = 0;
      for (const [id, list] of Object.entries(world.scatter ?? {})) {
        if (PRESET_BY_ID[id]?.kind !== 'vegetation' || id === 'bush') continue;
        for (const it of list) if (sectorName(it[0], it[1], S) === here) trees++;
      }
      const forest = trees ? tr('; деревьев: {n} ({word})', { n: trees, word: forestWord((trees * 10000) / (w3 * h3)) }) : '';
      return tr('ср. {mean} м, макс {max} м; {layer}', { mean: r1(sum / n), max: r1(mx), layer: dom }) +
        (objs ? tr('; объектов: {n}', { n: objs }) : '') + forest;
    });
    L.push(`| **${rowName}** | ${cells.join(' | ')} |`);
  }
  L.push('');

  // ---------- зоны ----------
  if (world.zones.length) {
    L.push(tr('## Зоны и области'), '');
    for (const zn of world.zones) {
      const k = ZONE_BY_ID[zn.kind];
      const [cx, cz] = centroid(zn.polygon);
      const inside = world.objects.filter((o) => pointInPolygon([o.pos[0], o.pos[2]], zn.polygon)).map((o) => o.id);
      const more = inside.length > 25 ? tr(' и ещё {n}', { n: inside.length - 25 }) : '';
      L.push(`- **${zn.id}** — ${k?.label ?? zn.kind} (${zn.kind})${extra(zn) ? '; ' + extra(zn) : ''}. ` +
        tr('Центр {p}, {sector}, площадь ≈ {area} м². ', { p: fmtP(cx, cz), sector: sectorName(cx, cz, S), area: Math.round(polygonArea(zn.polygon)) }) +
        (inside.length ? tr('Внутри: {list}{more}.', { list: inside.slice(0, 25).join(', '), more }) : tr('Объектов внутри нет.')));
      if (zn.note) L.push(noteLine(zn.note));
      for (const n of notesFor(zn.id)) L.push(`  - ${n.id}: ${n.text}`);
    }
    L.push('');
  }

  // ---------- группы ----------
  const groups = (world.groups ?? []).map((g) => {
    const members = [];
    for (const k of ['objects', 'walls', 'zones', 'paths', 'notes']) for (const e of world[k]) if (e.group === g.id) members.push([k, e]);
    return [g, members];
  }).filter(([, m]) => m.length);
  if (groups.length) {
    L.push(tr('## Группы'), '');
    L.push(tr('Группа — именованная часть мира; у сущности поле `group` = id группы. В Unity группа становится родительским объектом.'), '');
    const TYPE_WORD = { objects: tr('объекты'), walls: tr('стены'), zones: tr('зоны'), paths: tr('пути'), notes: tr('заметки') };
    for (const [g, members] of groups) {
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (const [k, e] of members) {
        const ps = k === 'objects' || k === 'notes' ? [[e.pos[0], e.pos[2]]] : k === 'zones' ? e.polygon : e.points;
        for (const [x, z] of ps) { x0 = Math.min(x0, x); z0 = Math.min(z0, z); x1 = Math.max(x1, x); z1 = Math.max(z1, z); }
      }
      const byType = {};
      for (const [k, e] of members) (byType[k] ??= []).push(e.id);
      const parts = Object.entries(byType).map(([k, ids]) => `${TYPE_WORD[k]}: ${ids.slice(0, 30).join(', ')}` +
        (ids.length > 30 ? tr(' … (ещё {n})', { n: ids.length - 30 }) : ''));
      L.push(`- **${g.name}** (\`${g.id}\`) — ` +
        tr('{n} шт., область {a}–{b}, {sector}', { n: members.length, a: fmtP(x0, z0), b: fmtP(x1, z1), sector: sectorName((x0 + x1) / 2, (z0 + z1) / 2, S) }) +
        `${g.hidden ? tr(' (скрыта в редакторе)') : ''}. ${parts.join('; ')}.`);
    }
    L.push('');
  }

  // ---------- объекты ----------
  if (world.objects.length) {
    L.push(tr('## Объекты'), '');
    for (const kind of Object.keys(KINDS).concat([...new Set(world.objects.map((o) => o.kind))].filter((k) => !KINDS[k]))) {
      const list = world.objects.filter((o) => o.kind === kind);
      if (!list.length) continue;
      L.push(`### ${KINDS[kind]?.label ?? kind} (${list.length})`, '');
      const plain = [], detailed = [];
      for (const o of list) {
        const isPlain = ['vegetation', 'rock'].includes(kind) && !o.name && !o.note && !o.tags.length && !notesFor(o.id).length;
        (isPlain ? plain : detailed).push(o);
      }
      for (const o of detailed) {
        const p = PRESET_BY_ID[o.preset];
        L.push(`- **${o.id}** — ${p?.label ?? o.preset} (\`${o.preset}\`)` +
          (o.prefab ? tr(', префаб Unity `{path}`', { path: o.prefab }) : '') + `${extra(o) ? '; ' + extra(o) : ''}. ` +
          tr('{where}, высота основания {y} м, лицом на {dir} (rotY {rot}°), габарит {size} м.', {
            where: where(o.pos[0], o.pos[2]), y: r1(o.pos[1]), dir: dirName(o.rotY), rot: o.rotY, size: o.size.join('×'),
          }));
        if (o.note) L.push(noteLine(o.note));
        for (const n of notesFor(o.id)) L.push(`  - ${n.id}: ${n.text}`);
      }
      const byPreset = {};
      for (const o of plain) (byPreset[o.preset] ??= []).push(o);
      for (const [pid, arr] of Object.entries(byPreset)) {
        const sectors = {};
        for (const o of arr) { const s = sectorName(o.pos[0], o.pos[2], S); sectors[s] = (sectors[s] ?? 0) + 1; }
        const secStr = Object.entries(sectors).sort((a, b) => b[1] - a[1]).map(([s, n]) => `${s} ${n}`).join(', ');
        L.push(`- ${PRESET_BY_ID[pid]?.label ?? pid} (\`${pid}\`) × ${arr.length}: ${secStr}. ID: ${arr.map((o) => o.id).join(', ')}.`);
      }
      L.push('');
    }
  }

  // ---------- разброс ----------
  const sc = Object.entries(world.scatter ?? {}).filter(([id, l]) => PRESET_BY_ID[id] && l.length);
  if (sc.length) {
    L.push(tr('## Растительность и камни (разброс)'), '');
    L.push(tr('Расставлены кистью «Разброс»: у экземпляров нет id, полный список координат — в `scatter.json` (`[x, z, rotY, scale]`, высота — по рельефу). Грубая карта густоты — `scatter.map` в world.json.'), '');
    for (const [id, list] of sc) {
      const p = PRESET_BY_ID[id];
      const sectors = {};
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const [x, z] of list) {
        const s = sectorName(x, z, S); sectors[s] = (sectors[s] ?? 0) + 1;
        minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      }
      const secStr = Object.entries(sectors).sort((a, b) => b[1] - a[1]).map(([s, n]) => `${s} ${n}`).join(', ');
      L.push(`- ${p.label} (\`${id}\`) × ${list.length}: ${secStr}. ` +
        tr('Охват x {x0}…{x1}, z {z0}…{z1}; базовый габарит {size} м, масштаб экземпляров {scale}.', {
          x0: Math.round(minX), x1: Math.round(maxX), z0: Math.round(minZ), z1: Math.round(maxZ), size: p.size.join('×'), scale: scaleRange(list),
        }));
    }
    L.push('');
  }

  // ---------- стены ----------
  if (world.walls.length) {
    L.push(tr('## Стены и ограждения'), '');
    for (const w of world.walls) {
      const td = WALL_BY_ID[w.type];
      const a = w.points[0], b = w.points[w.points.length - 1];
      L.push(`- **${w.id}** — ${td?.label ?? w.type} (\`${w.type}\`: ${td?.description ?? ''}), ` +
        tr('высота {h} м, толщина {th} м', { h: w.height, th: w.thickness }) +
        `${extra(w) ? '; ' + extra(w) : ''}. ` +
        (w.closed
          ? tr('Замкнутый контур: {pts}, периметр ≈ {len} м, центр {c}.', { pts: pts(w.points.length), len: Math.round(polylineLength(w.points, true)), c: fmtP(...centroid(w.points)) })
          : tr('От {a} до {b} ({pts}, длина ≈ {len} м).', { a: fmtP(...a), b: fmtP(...b), pts: pts(w.points.length), len: Math.round(polylineLength(w.points)) })));
      if (w.note) L.push(noteLine(w.note));
      for (const n of notesFor(w.id)) L.push(`  - ${n.id}: ${n.text}`);
    }
    L.push('');
  }

  // ---------- пути ----------
  const tribs = (p) => {
    const ids = p.kind === 'river' ? world.paths.filter((q) => q.joins === p.id).map((q) => `**${q.id}**`) : [];
    return ids.length ? tr(', притоки: {ids}', { ids: ids.join(', ') }) : '';
  };
  if (world.paths.length) {
    L.push(tr('## Пути и стрелки'), '');
    for (const p of world.paths) {
      const kd = PATH_BY_ID[p.kind];
      const a = p.points[0], b = p.points[p.points.length - 1];
      const len = Math.round(polylineLength(p.points, p.closed));
      const dir = a && b && !p.closed ? tr(', общее направление — на {dir}', { dir: vecDirName(b[0] - a[0], b[1] - a[1]) }) : '';
      const surf = p.kind === 'road' ? SURFACE_BY_ID[p.surface] : null;
      const grade = p.kind === 'road' && p.points.length >= 2 ? tr(', макс. уклон ≈ {g}%', { g: Math.round(maxGrade(t, p.points, p.closed) * 100) }) : '';
      const carved = p.carved ? (p.kind === 'river' ? tr(', русло врезано в рельеф') : tr(', врезана в рельеф')) : '';
      L.push(`- **${p.id}** — ${kd?.label ?? p.kind} (\`${p.kind}\`)` +
        (surf ? tr(', покрытие: {s} (`{id}`)', { s: surf.label.toLowerCase(), id: surf.id }) : '') +
        (p.widths ? tr(', ширина от {min} до {max} м', { min: Math.min(...p.widths), max: p.width }) : p.width ? tr(', ширина {w} м', { w: p.width }) : '') +
        (p.joins ? tr(', впадает в **{id}**', { id: p.joins }) : '') + tribs(p) + `${grade}${carved}${extra(p) ? '; ' + extra(p) : ''}. ` +
        (p.closed ? tr('Замкнутый маршрут: {pts}, длина ≈ {len} м.', { pts: pts(p.points.length), len })
          : tr('Из {a} в {b}, {pts}, длина ≈ {len} м{dir}.', { a: where(...a), b: where(...b), pts: pts(p.points.length), len, dir })));
      if (p.note) L.push(noteLine(p.note));
      for (const n of notesFor(p.id)) L.push(`  - ${n.id}: ${n.text}`);
    }
    L.push('');
  }

  // ---------- свободные заметки ----------
  const free = world.notes.filter((n) => !n.attachedTo || !findAny(world, n.attachedTo));
  if (free.length) {
    L.push(tr('## Заметки на карте'), '');
    for (const n of free) L.push(`- **${n.id}** ` + tr('в {where}: {text}', { where: where(n.pos[0], n.pos[2]), text: n.text || '—' }));
    L.push('');
  }

  L.push('---', '');
  L.push(tr('Чтобы изменить мир, правьте world.json: сохраняйте существующие id, новые id делайте уникальными ([a-z0-9_]), preset/type/kind берите из словарей в world.json. Изменённый world.json открывается обратно в ProtoLevel.'));
  return L.join('\n');
}

function forestWord(perHa) {
  if (perHa >= 60) return tr('густой лес');
  if (perHa >= 20) return tr('лес');
  if (perHa >= 5) return tr('редколесье');
  return tr('отдельные деревья');
}

function scaleRange(list) {
  let a = Infinity, b = -Infinity;
  for (const it of list) { a = Math.min(a, it[3]); b = Math.max(b, it[3]); }
  return a === b ? `${a}` : `${a}…${b}`;
}

function findAny(world, id) {
  for (const k of ['objects', 'walls', 'zones', 'paths']) if (world[k].some((e) => e.id === id)) return true;
  return false;
}
