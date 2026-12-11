// Three.js без WebGL: для дымовых тестов интерфейса в средах без GPU.
export * from '../vendor/three/build/three.module.min.js';
export class WebGLRenderer {
  constructor() { this.domElement = document.createElement('canvas'); this.renders = 0; }
  setPixelRatio() {}
  setSize(w, h) { this.domElement.width = w; this.domElement.height = h; this.domElement.style.width = w + 'px'; this.domElement.style.height = h + 'px'; }
  render(scene, camera) { scene.updateMatrixWorld(); if (!camera.parent) camera.updateMatrixWorld(); this.renders++; }
}
