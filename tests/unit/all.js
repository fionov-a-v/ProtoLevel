// Все юнит-тесты. Новый файл *.test.js — добавьте сюда.
// Тесты пишутся под русский интерфейс; английский проверяет i18n.test.js (переключает язык сам).
import { setLang } from '../../js/i18n.js';
setLang('ru', { persist: false });
import './geom.test.js';
import './terrain_carve.test.js';
import './io.test.js';
import './misc.test.js';
import './schema.test.js';
import './i18n.test.js';
import './templates.test.js';
import './gltf.test.js';
import './layers.test.js';
import './playtest.test.js';
import './contours.test.js';
import './ai-ops.test.js';
import './rivers.test.js';
import './labels.test.js';
import './filelink.test.js';
import './lod.test.js';
import './object-view.test.js';

export { run } from './harness.js';
export { sampleWorld } from './fixtures.js';
