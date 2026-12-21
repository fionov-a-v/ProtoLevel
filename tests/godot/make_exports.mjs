// Экспорты для проверки импортёра Godot (CI): те же файлы, что кладёт в .zip кнопка «Экспорт .zip».
// Запуск: node --import ./tests/node-setup.mjs tests/godot/make_exports.mjs <папка>
// Пишет <папка>/<мир>_export.zip, распакованную папку и отдельный world.json для мира sample,
// village_blockout.glb (проверка загрузки .glb в Godot) и expected.json — что импортёр должен построить.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setLang } from '../../js/i18n.js';
import * as io from '../../js/io.js';
import { makeZip } from '../../js/zip.js';
import { scatterCount } from '../../js/scatter.js';
import { worldFromTemplate } from '../../js/templates.js';
import { buildBlockoutGlb, ribbonPrimitive } from '../../js/gltf.js';
import { widthsOf } from '../../js/rivers.js';
import { sampleWorld } from '../unit/fixtures.js';

setLang('en', { persist: false });
const out = resolve(process.argv[2] ?? 'godot-exports');
mkdirSync(out, { recursive: true });

// Карта высот с шагом не 1 м: coarse — 2 м (рельеф из квадратов 4 м, сетка 2 м передаёт его точно),
// fine — 0,5 м (на карте есть детализация 0,5 м, авто-шаг её сохраняет).
function coarseWorld() {
  const w = io.emptyWorld({ name: 'Coarse', sizeX: 256, sizeZ: 192, baseHeight: 5, maxHeight: 60 });
  const r = w.terrain.readRegion(w.terrain.bounds, { step: 4 });
  for (let j = 0; j < r.h; j++) for (let i = 0; i < r.w; i++) r.heights[j * r.w + i] = 5 + 6 * Math.sin(i / 7) * Math.cos(j / 5) ** 2;
  w.terrain.writeRegion(r);
  w.exportStep = 2;
  return w;
}
function fineWorld() {
  const w = sampleWorld();
  w.terrain.applyBrush('detail', 20, 20, 4, 0, 0, { detail: 0.5 }); w.terrain.endStroke();
  const r = w.terrain.readRegion({ minX: 18, minZ: 18, maxX: 22, maxZ: 22 });
  for (let i = 0; i < r.heights.length; i++) r.heights[i] += (i % 2) * 0.3;
  w.terrain.writeRegion(r);
  return w;
}
const worlds = { sample: sampleWorld(), village: worldFromTemplate('village'), arena: worldFromTemplate('arena'), pass: worldFromTemplate('pass'), coarse: coarseWorld(), fine: fineWorld() };
const expected = {};

for (const [name, w] of Object.entries(worlds)) {
  const wj = io.buildWorldJson(w);
  const raw = io.terrainRaw(w);
  const files = [
    { name: 'world.json', data: JSON.stringify(wj, null, 2) },
    { name: 'terrain_height.raw', data: raw.height },
    { name: 'terrain_splat.raw', data: raw.splat },
    ...(scatterCount(w.scatter) ? [{ name: 'scatter.json', data: JSON.stringify(io.buildScatterJson(w)) }] : []),
  ];
  writeFileSync(join(out, `${name}_export.zip`), new Uint8Array(await makeZip(files).arrayBuffer()));  // makeZip → Blob
  if (name === 'village') writeFileSync(join(out, 'village_blockout.glb'), buildBlockoutGlb(w).glb);
  if (name === 'sample') {
    // распакованная папка и одиночный world.json — другие пути чтения в package.gd
    mkdirSync(join(out, 'sample_dir'), { recursive: true });
    for (const f of files) writeFileSync(join(out, 'sample_dir', f.name), f.data);
    mkdirSync(join(out, 'sample_json'), { recursive: true });
    writeFileSync(join(out, 'sample_json', 'world.json'), files[0].data);
  }

  const t = w.terrain;
  const b = wj.terrain.bounds;
  // точки рельефа: углы, центр и несколько середин клеток (сравнение с HeightField.height_at)
  const probes = [[b.minX, b.minZ], [b.maxX, b.maxZ], [(b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2],
    [b.minX + t.cell * 2.5, b.minZ + t.cell * 7.25], [b.maxX - t.cell * 3.75, b.minZ + t.cell * 1.5], [b.minX + 20.25, b.minZ + 19.75]]
    .map(([x, z]) => [x, z, t.heightAt(x, z)]);
  expected[name] = {
    name: wj.name,
    objects: wj.objects.length,
    walls: wj.walls.filter((x) => x.points.length >= 2).length,
    zones: wj.zones.filter((x) => x.polygon.length >= 3).length,
    triggers: wj.zones.filter((x) => x.polygon.length >= 3 && x.kind !== 'area').length,
    paths: wj.paths.filter((x) => x.points.length >= 2).length,
    strips: wj.paths.filter((x) => x.points.length >= 2 && x.width > 0 && (x.kind === 'road' || x.kind === 'river')).length,
    notes: wj.notes.length,
    scatter: scatterCount(w.scatter),
    resolution: wj.terrain.resolution,
    heightStep: wj.terrain.heightRange[1] / 65535,
    probes,
    // объекты: id → позиция в эскизе и rotY (импортёр: Godot = (x, y, −z), rotation.y = −rotY)
    sampleObjects: wj.objects.slice(0, 8).map((o) => ({ id: o.id, pos: o.pos, rotY: o.rotY, size: o.size })),
    // реки разной ширины и притоки: id → [minX, minZ, maxX, maxZ] полосы воды в координатах Godot (как glTF: z = −z эскиза)
    // (по данным world.json — тем же, что читает импортёр)
    riverStrips: Object.fromEntries(wj.paths.filter((p) => p.kind === 'river' && p.width > 0 && p.points.length >= 2 && (p.widths || p.joins)).map((p) => {
      const main = p.joins ? wj.paths.find((q) => q.id === p.joins) : null;
      const pos = ribbonPrimitive(p.points, p.closed, widthsOf(p), 0, t, false, 0, main).positions;
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (let i = 0; i < pos.length; i += 3) {
        x0 = Math.min(x0, pos[i]); x1 = Math.max(x1, pos[i]); z0 = Math.min(z0, pos[i + 2]); z1 = Math.max(z1, pos[i + 2]);
      }
      return [p.id, [x0, z0, x1, z1]];
    })),
  };
  console.log(`${name}: ${wj.objects.length} objects, ${expected[name].walls} walls, ${expected[name].zones} zones, ${expected[name].paths} paths, scatter ${expected[name].scatter}`);
}
writeFileSync(join(out, 'expected.json'), JSON.stringify(expected, null, 2));
console.log(`→ ${out}`);
