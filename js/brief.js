import { TERRAIN_LAYERS, PRESET_BY_ID, KINDS, WALL_BY_ID, ZONE_BY_ID, PATH_BY_ID, SURFACE_BY_ID } from './catalog.js';
import { maxGrade } from './carve.js';
import { r1, polylineLength, polygonArea, pointInPolygon, centroid, dirName, vecDirName, sectorName } from './geom.js';

// brief.md — описание мира человеческим языком. Генерируется только из данных, без ИИ.
// Предназначено как первый контекст для Claude/ChatGPT вместе с world.json и topdown.png.

const fmtP = (x, z) => `(${r1(x)}, ${r1(z)})`;
/** Склонение: plural(3, 'точка', 'точки', 'точек') → «3 точки». */
function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  const w = m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
  return `${n} ${w}`;
}
const pts = (n) => plural(n, 'точка', 'точки', 'точек');

export function buildBrief(world) {
  const t = world.terrain;
  const S = t.bounds;
  const st = t.stats();
  const L = [];
  const zonesOf = (x, z) => world.zones.filter((zn) => zn.polygon.length >= 3 && pointInPolygon([x, z], zn.polygon))
    .sort((a, b) => polygonArea(a.polygon) - polygonArea(b.polygon));
  const where = (x, z) => {
    const zs = zonesOf(x, z);
    return `${fmtP(x, z)}, ${sectorName(x, z, S)}` + (zs.length ? `, в ${zs.map((q) => q.id).join(' / ')}` : '');
  };
  const groupName = (e) => (e.group ? world.groups?.find((g) => g.id === e.group)?.name : null);
  const extra = (e) => [
    e.name ? `«${e.name}»` : '',
    groupName(e) ? `группа «${groupName(e)}»` : '',
    e.tags?.length ? `теги: ${e.tags.join(', ')}` : '',
    e.refs?.length ? `связано с: ${e.refs.join(', ')}` : '',
  ].filter(Boolean).join('; ');
  const notesFor = (id) => world.notes.filter((n) => n.attachedTo === id);

  L.push(`# ${world.name}`, '');
  L.push('Эскиз игрового мира из ProtoLevel. Точные данные — в world.json, вид сверху — topdown.png.', '');
  L.push('**Система координат (как в Unity):** метры; +X — восток, +Y — вверх, +Z — север; (0,0,0) — юго-западный угол на высоте 0. ' +
    '`rotY` — поворот по часовой при взгляде сверху: 0 — лицом на север, 90 — на восток.', '');

  // ---------- рельеф ----------
  L.push('## Рельеф', '');
  L.push(`- Размер карты: ${t.sizeX}×${t.sizeZ} м, от (${S.minX}, ${S.minZ}) до (${S.maxX}, ${S.maxZ}). Высоты: от ${r1(st.min)} до ${r1(st.max)} м (средняя ${r1(st.mean)} м, предел террейна ${t.maxHeight} м).`);
  let hi = 0, lo = 0;
  for (let i = 1; i < t.heights.length; i++) { if (t.heights[i] > t.heights[hi]) hi = i; if (t.heights[i] < t.heights[lo]) lo = i; }
  const ipt = (i) => [S.minX + (i % t.resX) * t.cell, S.minZ + Math.floor(i / t.resX) * t.cell];
  if (st.max - st.min > 1) {
    const [hx, hz] = ipt(hi), [lx, lz] = ipt(lo);
    L.push(`- Самая высокая точка ≈ ${r1(st.max)} м в ${fmtP(hx, hz)} (${sectorName(hx, hz, S)}); самая низкая ≈ ${r1(st.min)} м в ${fmtP(lx, lz)} (${sectorName(lx, lz, S)}).`);
  } else {
    L.push('- Рельеф практически плоский.');
  }
  const counts = new Array(TERRAIN_LAYERS.length).fill(0);
  for (const v of t.splat) counts[v]++;
  const layerStr = TERRAIN_LAYERS.map((l) => [l, counts[l.index] / t.splat.length]).filter(([, f]) => f > 0)
    .sort((a, b) => b[1] - a[1]).map(([l, f]) => `${l.label.toLowerCase()} (${l.id}) ${f < 0.01 ? '<1' : Math.round(f * 100)}%`).join(', ');
  L.push(`- Поверхность: ${layerStr}.`);
  L.push('', 'По секторам (3×3, север сверху):', '');
  L.push('| | Запад | Центр | Восток |', '|---|---|---|---|');
  for (const [rowName, r] of [['Север', 2], ['Середина', 1], ['Юг', 0]]) {
    const cells = [0, 1, 2].map((c) => {
      let sum = 0, n = 0, mx = -Infinity;
      const lc = new Array(TERRAIN_LAYERS.length).fill(0);
      const w3 = t.sizeX / 3, h3 = t.sizeZ / 3;
      const x0 = S.minX + c * w3, z0 = S.minZ + r * h3, stp = Math.max(t.cell, Math.max(w3, h3) / 16);
      for (let x = x0; x <= x0 + w3; x += stp) for (let z = z0; z <= z0 + h3; z += stp) {
        const h = t.heightAt(x, z); sum += h; n++; mx = Math.max(mx, h); lc[t.layerAt(x, z)]++;
      }
      const dom = TERRAIN_LAYERS[lc.indexOf(Math.max(...lc))].label.toLowerCase();
      const here = sectorName(x0 + 1, z0 + 1, S);
      const objs = world.objects.filter((o) => sectorName(o.pos[0], o.pos[2], S) === here).length;
      let trees = 0;
      for (const [id, list] of Object.entries(world.scatter ?? {})) {
        if (PRESET_BY_ID[id]?.kind !== 'vegetation' || id === 'bush') continue;
        for (const it of list) if (sectorName(it[0], it[1], S) === here) trees++;
      }
      const forest = trees ? `; деревьев: ${trees} (${forestWord((trees * 10000) / (w3 * h3))})` : '';
      return `ср. ${r1(sum / n)} м, макс ${r1(mx)} м; ${dom}${objs ? `; объектов: ${objs}` : ''}${forest}`;
    });
    L.push(`| **${rowName}** | ${cells.join(' | ')} |`);
  }
  L.push('');

  // ---------- зоны ----------
  if (world.zones.length) {
    L.push('## Зоны и области', '');
    for (const zn of world.zones) {
      const k = ZONE_BY_ID[zn.kind];
      const [cx, cz] = centroid(zn.polygon);
      const inside = world.objects.filter((o) => pointInPolygon([o.pos[0], o.pos[2]], zn.polygon)).map((o) => o.id);
      L.push(`- **${zn.id}** — ${k?.label ?? zn.kind} (${zn.kind})${extra(zn) ? '; ' + extra(zn) : ''}. ` +
        `Центр ${fmtP(cx, cz)}, ${sectorName(cx, cz, S)}, площадь ≈ ${Math.round(polygonArea(zn.polygon))} м². ` +
        (inside.length ? `Внутри: ${inside.slice(0, 25).join(', ')}${inside.length > 25 ? ` и ещё ${inside.length - 25}` : ''}.` : 'Объектов внутри нет.'));
      if (zn.note) L.push(`  - Заметка: ${zn.note}`);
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
    L.push('## Группы', '');
    L.push('Группа — именованная часть мира; у сущности поле `group` = id группы. В Unity группа становится родительским объектом.', '');
    const TYPE_WORD = { objects: 'объекты', walls: 'стены', zones: 'зоны', paths: 'пути', notes: 'заметки' };
    for (const [g, members] of groups) {
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (const [k, e] of members) {
        const ps = k === 'objects' || k === 'notes' ? [[e.pos[0], e.pos[2]]] : k === 'zones' ? e.polygon : e.points;
        for (const [x, z] of ps) { x0 = Math.min(x0, x); z0 = Math.min(z0, z); x1 = Math.max(x1, x); z1 = Math.max(z1, z); }
      }
      const byType = {};
      for (const [k, e] of members) (byType[k] ??= []).push(e.id);
      const parts = Object.entries(byType).map(([k, ids]) => `${TYPE_WORD[k]}: ${ids.slice(0, 30).join(', ')}${ids.length > 30 ? ` … (ещё ${ids.length - 30})` : ''}`);
      L.push(`- **${g.name}** (\`${g.id}\`) — ${members.length} шт., область ${fmtP(x0, z0)}–${fmtP(x1, z1)}, ${sectorName((x0 + x1) / 2, (z0 + z1) / 2, S)}` +
        `${g.hidden ? ' (скрыта в редакторе)' : ''}. ${parts.join('; ')}.`);
    }
    L.push('');
  }

  // ---------- объекты ----------
  if (world.objects.length) {
    L.push('## Объекты', '');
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
        L.push(`- **${o.id}** — ${p?.label ?? o.preset} (\`${o.preset}\`)${o.prefab ? `, префаб Unity \`${o.prefab}\`` : ''}${extra(o) ? '; ' + extra(o) : ''}. ` +
          `${where(o.pos[0], o.pos[2])}, высота основания ${r1(o.pos[1])} м, лицом на ${dirName(o.rotY)} (rotY ${o.rotY}°), ` +
          `габарит ${o.size.join('×')} м.`);
        if (o.note) L.push(`  - Заметка: ${o.note}`);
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
    L.push('## Растительность и камни (разброс)', '');
    L.push('Расставлены кистью «Разброс»: у экземпляров нет id, полный список координат — в `scatter.json` ' +
      '(`[x, z, rotY, scale]`, высота — по рельефу). Грубая карта густоты — `scatter.map` в world.json.', '');
    for (const [id, list] of sc) {
      const p = PRESET_BY_ID[id];
      const sectors = {};
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const [x, z] of list) {
        const s = sectorName(x, z, S); sectors[s] = (sectors[s] ?? 0) + 1;
        minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
      }
      const secStr = Object.entries(sectors).sort((a, b) => b[1] - a[1]).map(([s, n]) => `${s} ${n}`).join(', ');
      L.push(`- ${p.label} (\`${id}\`) × ${list.length}: ${secStr}. Охват x ${Math.round(minX)}…${Math.round(maxX)}, z ${Math.round(minZ)}…${Math.round(maxZ)}; ` +
        `базовый габарит ${p.size.join('×')} м, масштаб экземпляров ${scaleRange(list)}.`);
    }
    L.push('');
  }

  // ---------- стены ----------
  if (world.walls.length) {
    L.push('## Стены и ограждения', '');
    for (const w of world.walls) {
      const td = WALL_BY_ID[w.type];
      const a = w.points[0], b = w.points[w.points.length - 1];
      L.push(`- **${w.id}** — ${td?.label ?? w.type} (\`${w.type}\`: ${td?.description ?? ''}), высота ${w.height} м, толщина ${w.thickness} м` +
        `${extra(w) ? '; ' + extra(w) : ''}. ` +
        (w.closed
          ? `Замкнутый контур: ${pts(w.points.length)}, периметр ≈ ${Math.round(polylineLength(w.points, true))} м, центр ${fmtP(...centroid(w.points))}.`
          : `От ${fmtP(...a)} до ${fmtP(...b)} (${pts(w.points.length)}, длина ≈ ${Math.round(polylineLength(w.points))} м).`));
      if (w.note) L.push(`  - Заметка: ${w.note}`);
      for (const n of notesFor(w.id)) L.push(`  - ${n.id}: ${n.text}`);
    }
    L.push('');
  }

  // ---------- пути ----------
  if (world.paths.length) {
    L.push('## Пути и стрелки', '');
    for (const p of world.paths) {
      const kd = PATH_BY_ID[p.kind];
      const a = p.points[0], b = p.points[p.points.length - 1];
      const len = Math.round(polylineLength(p.points, p.closed));
      const dir = a && b && !p.closed ? `, общее направление — на ${vecDirName(b[0] - a[0], b[1] - a[1])}` : '';
      const surf = p.kind === 'road' ? SURFACE_BY_ID[p.surface] : null;
      const grade = p.kind === 'road' && p.points.length >= 2 ? `, макс. уклон ≈ ${Math.round(maxGrade(t, p.points, p.closed) * 100)}%` : '';
      const carved = p.carved ? (p.kind === 'river' ? ', русло врезано в рельеф' : ', врезана в рельеф') : '';
      L.push(`- **${p.id}** — ${kd?.label ?? p.kind} (\`${p.kind}\`)${surf ? `, покрытие: ${surf.label.toLowerCase()} (\`${surf.id}\`)` : ''}${p.width ? `, ширина ${p.width} м` : ''}${grade}${carved}${extra(p) ? '; ' + extra(p) : ''}. ` +
        (p.closed ? `Замкнутый маршрут: ${pts(p.points.length)}, длина ≈ ${len} м.`
          : `Из ${where(...a)} в ${where(...b)}, ${pts(p.points.length)}, длина ≈ ${len} м${dir}.`));
      if (p.note) L.push(`  - Заметка: ${p.note}`);
      for (const n of notesFor(p.id)) L.push(`  - ${n.id}: ${n.text}`);
    }
    L.push('');
  }

  // ---------- свободные заметки ----------
  const free = world.notes.filter((n) => !n.attachedTo || !findAny(world, n.attachedTo));
  if (free.length) {
    L.push('## Заметки на карте', '');
    for (const n of free) L.push(`- **${n.id}** в ${where(n.pos[0], n.pos[2])}: ${n.text || '—'}`);
    L.push('');
  }

  L.push('---', '');
  L.push('Чтобы изменить мир, правьте world.json: сохраняйте существующие id, новые id делайте уникальными ([a-z0-9_]), ' +
    'preset/type/kind берите из словарей в world.json. Изменённый world.json открывается обратно в ProtoLevel.');
  return L.join('\n');
}

function forestWord(perHa) {
  if (perHa >= 60) return 'густой лес';
  if (perHa >= 20) return 'лес';
  if (perHa >= 5) return 'редколесье';
  return 'отдельные деревья';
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
