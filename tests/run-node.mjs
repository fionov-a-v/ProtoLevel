// Юнит-тесты в Node (для CI): node --import ./tests/node-setup.mjs tests/run-node.mjs
// Тесты те же, что в браузере (tests/unit.html).
const { run } = await import('./unit/all.js');
const r = await run();
for (const t of r.results) {
  console.log(`${t.ok ? '✓' : '✗'} ${t.name}`);
  if (!t.ok) console.log('    ' + String(t.error).replace(/\n/g, '\n    '));
}
console.log(`\nпройдено ${r.passed}, упало ${r.failed}`);
process.exitCode = r.failed ? 1 : 0;
