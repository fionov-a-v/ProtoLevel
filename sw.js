// Service worker ProtoLevel: редактор работает без сети после первого открытия.
// Стратегия «сначала сеть»: онлайн всегда грузится свежая версия (старые и новые модули не смешиваются),
// без сети — копия из кэша. Регистрируется из index.html только не на localhost.
// Новый файл редактора — добавьте в PRECACHE (это проверяет tests/check_pwa.py) и поднимите VERSION.

const VERSION = 'protolevel-v16';
const PRECACHE = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/app.css',
  'js/annotations.js',
  'js/brief.js',
  'js/carve.js',
  'js/catalog.js',
  'js/editor/common.js',
  'js/editor/errors.js',
  'js/editor/files.js',
  'js/editor/groups.js',
  'js/editor/input.js',
  'js/editor/labels.js',
  'js/editor/inspector.js', 'js/editor/layers.js', 'js/editor/menus.js', 'js/editor/playtest-mode.js', 'js/editor/contours-mode.js', 'js/editor/world-settings.js',
  'js/editor/mcp-link.js', 'js/ai/ops.js', 'js/ai/tools.js',
  'js/editor/left-panel.js',
  'js/editor/operations.js',
  'js/editor/prefabs.js',
  'js/editor/project-file.js',
  'js/editor/scene-list.js',
  'js/editor/scene.js',
  'js/editor/selection.js',
  'js/editor/state.js',
  'js/editor/tools.js',
  'js/editor/underlay.js',
  'js/editor/view.js',
  'js/editor/view2d-mode.js',
  'js/editor/world.js',
  'js/filelink.js',
  'js/geom.js',
  'js/gltf.js',
  'js/history.js',
  'js/i18n.js',
  'js/io.js',
  'js/labels.js',
  'js/main.js',
  'js/map2d.js',
  'js/object-view.js',
  'js/objects.js',
  'js/contours.js',
  'js/playtest.js',
  'js/rivers.js',
  'js/ruler.js',
  'js/scatter-view.js',
  'js/scatter.js',
  'js/templates.js',
  'js/terrain.js',
  'js/view2d.js',
  'js/zip.js',
  'js/locales/en.js',
  'js/lod.js',
  'vendor/three/build/three.module.min.js',
  'vendor/three/examples/jsm/controls/OrbitControls.js',
  'vendor/three/examples/jsm/controls/TransformControls.js',
  'vendor/three/examples/jsm/lines/Line2.js',
  'vendor/three/examples/jsm/lines/LineGeometry.js',
  'vendor/three/examples/jsm/lines/LineMaterial.js',
  'vendor/three/examples/jsm/lines/LineSegments2.js',
  'vendor/three/examples/jsm/lines/LineSegmentsGeometry.js',
  'vendor/three/examples/jsm/renderers/CSS2DRenderer.js',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/icon.svg',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit ?? caches.match('index.html'))),
  );
});
