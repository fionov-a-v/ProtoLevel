// Окружение Node для модулей редактора: 'three' и 'three/addons/…' — из vendor/ (как importmap в index.html)
// и минимальный document (Terrain создаёт canvas под подложку). Импортировать до модулей редактора.
import { register } from 'node:module';

register('./node-resolve.mjs', import.meta.url);

if (!globalThis.document) {
  const ctx = new Proxy({}, { get: (_, k) => (k === 'canvas' ? undefined : () => ({})) });
  globalThis.document = {
    createElement: (tag) => ({ tagName: String(tag).toUpperCase(), width: 0, height: 0, style: {}, getContext: () => ctx }),
  };
}
