// Проверка экспорта .glb официальным Khronos glTF Validator (в CI; локально: npm i --no-save gltf-validator@2.0.0-dev.3.10).
// Запуск: node --import ./tests/node-setup.mjs tests/validate_gltf.mjs
// Ошибки и предупреждения валидатора — провал; информационные сообщения только печатаются.
import validator from 'gltf-validator';
import { setLang } from '../js/i18n.js';
import { buildBlockoutGlb } from '../js/gltf.js';
import { worldFromTemplate } from '../js/templates.js';
import { sampleWorld } from './unit/fixtures.js';

setLang('ru', { persist: false });
const worlds = { sample: sampleWorld(), village: worldFromTemplate('village'), arena: worldFromTemplate('arena'), pass: worldFromTemplate('pass') };
let bad = 0;
for (const [name, w] of Object.entries(worlds)) {
  const { glb } = buildBlockoutGlb(w);
  const report = await validator.validateBytes(glb, { uri: `${name}.glb`, maxIssues: 50 });
  const { numErrors, numWarnings, numInfos, messages } = report.issues;
  console.log(`${name}.glb: ${(glb.byteLength / 1024).toFixed(0)} КБ, ошибок ${numErrors}, предупреждений ${numWarnings}, инфо ${numInfos}`);
  for (const m of messages) console.log(`  [${['error', 'warning', 'info', 'hint'][m.severity]}] ${m.code} ${m.pointer ?? ''}: ${m.message}`);
  if (numErrors || numWarnings) bad++;
}
if (bad) { console.error(`✗ glTF Validator: замечания в ${bad} файл(ах)`); process.exit(1); }
console.log('✓ все .glb проходят glTF Validator');
