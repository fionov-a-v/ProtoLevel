// Хук разрешения модулей для Node: повторяет importmap из index.html.
const VENDOR = new URL('../vendor/three/', import.meta.url);

export async function resolve(specifier, context, next) {
  if (specifier === 'three') return next(new URL('build/three.module.min.js', VENDOR).href, context);
  if (specifier.startsWith('three/addons/')) return next(new URL('examples/jsm/' + specifier.slice('three/addons/'.length), VENDOR).href, context);
  return next(specifier, context);
}
