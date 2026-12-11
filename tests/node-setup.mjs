// Подготовка Node к модулям редактора: 'three' и 'three/addons/…' — из vendor/ (как importmap в index.html),
// и минимальный document для canvas, который Terrain создаёт под подложку.
import { register } from 'node:module';

register('./node-resolve.mjs', import.meta.url);

if (!globalThis.document) {
  const ctx = new Proxy({}, { get: (_, k) => (k === 'canvas' ? undefined : () => ({})) });
  globalThis.document = {
    createElement: (tag) => ({ tagName: String(tag).toUpperCase(), width: 0, height: 0, style: {}, getContext: () => ctx }),
  };
}
