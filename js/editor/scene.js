// Three.js: рендерер (WebGL или 2D-заглушка), сцена, камеры, OrbitControls/TransformControls, служебные объекты.
// Зависит только от листовых модулей: остальной редактор импортирует его и видит уже готовые canvas и scene.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import { ObjectView } from '../object-view.js';
import { ScatterView } from '../scatter-view.js';
import { View2DRenderer, webglAvailable } from '../view2d.js';
import { Ruler } from '../ruler.js';
import { t as tr } from '../i18n.js';
import { app } from './state.js';
import { $ } from './common.js';
import { showError } from './errors.js';

// ======================= Three.js =======================
export const viewport = $('#viewport');
// Без WebGL (или с ?2d в адресе) редактор работает в 2D-режиме: вид сверху на Canvas 2D.
// Сцена Three всё равно строится — по ней считаются выбор, перетаскивание и подписи.
app.mode2d = new URLSearchParams(location.search).has('2d');
app.mode2dReason = app.mode2d ? tr('выбран в адресе (?2d)') : '';
if (!app.mode2d) {
  try {
    if (!webglAvailable() && !window.PL_FAKE_WEBGL) throw new Error(tr('браузер не дал WebGL-контекст'));
    app.renderer = new THREE.WebGLRenderer({ antialias: true });
  } catch (e) {
    app.mode2d = true;
    app.mode2dReason = tr('WebGL недоступен: {msg}', { msg: e.message });
    console.warn(app.mode2dReason);
  }
}
if (app.mode2d) app.renderer = new View2DRenderer();
app.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
if (app.renderer.debug) {
  app.renderer.debug.onShaderError = (gl, program, vs, fs) => {
    const log = (sh) => (gl.getShaderInfoLog(sh) || '').trim();
    showError(`${tr('Ошибка шейдера:')}\n${gl.getProgramInfoLog(program) || ''}\nVS: ${log(vs)}\nFS: ${log(fs)}`);
  };
}
viewport.appendChild(app.renderer.domElement);
export const canvas = app.renderer.domElement;
export const labelRenderer = new CSS2DRenderer();
labelRenderer.domElement.className = 'label-layer';
viewport.appendChild(labelRenderer.domElement);

export const scene = new THREE.Scene();
scene.background = new THREE.Color('#a9c4dc');
scene.add(new THREE.HemisphereLight('#e4f0ff', '#4a4636', 1.5));
const sun = new THREE.DirectionalLight('#fff4e0', 1.7);
sun.position.set(-50, 100, 35);
scene.add(sun);

export const objectsRoot = new THREE.Group();
export const annoRoot = new THREE.Group();
export const handlesGroup = new THREE.Group();
scene.add(objectsRoot, annoRoot, handlesGroup);
// сцена и корень объектов не двигаются: без этого Three пересчитывал бы мировые матрицы всех моделей в каждом кадре
for (const o of [scene, objectsRoot]) o.matrixAutoUpdate = false;
export const vis = new Map(); // id → Object3D

// Колесо регистрируем раньше OrbitControls, чтобы перехватывать его в виде сверху и для радиуса кисти.
// Сам обработчик — в модуле ввода (setWheelHandler): сцена не зависит от остального редактора.
let wheelHandler = null;
export function setWheelHandler(fn) { wheelHandler = fn; }
canvas.addEventListener('wheel', (e) => wheelHandler?.(e), { passive: false });

export const persp = new THREE.PerspectiveCamera(55, 1, 0.3, 6000);
export const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 6000);
ortho.up.set(0, 0, -1); // экран «вверх» = север
app.camera = persp;
export const top = { cx: 128, cz: 128, scale: 150 };

export const orbit = new OrbitControls(persp, canvas);
orbit.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
orbit.enableDamping = true;
orbit.dampingFactor = 0.15;
orbit.maxPolarAngle = Math.PI * 0.495;
orbit.screenSpacePanning = false;
orbit.zoomToCursor = true;
orbit.maxDistance = 2500;

export const tc = new TransformControls(persp, canvas);
tc.setSize(0.9);
scene.add(tc.getHelper());

export const selBox3 = new THREE.Box3();
export const selBox = new THREE.Box3Helper(selBox3, 0xffd84a);
selBox.material.depthTest = false;
selBox.renderOrder = 10;
selBox.visible = false;
scene.add(selBox);

// Кольцо кисти
export const RING_N = 72;
export const ringGeo = new THREE.BufferGeometry();
ringGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(RING_N * 3), 3));
export const brushRing = new THREE.LineLoop(ringGeo, new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.9 }));
brushRing.renderOrder = 11;
brushRing.frustumCulled = false;
brushRing.visible = false;
scene.add(brushRing);
export const scatterView = new ScatterView(scene);
export const objectView = new ObjectView(scene, objectsRoot);
export const ruler = new Ruler(scene);

// Ручки вершин
export const hGeo = new THREE.SphereGeometry(1, 12, 8);
hGeo.userData.shared = true;
export const hMat = new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false });
export const hMatActive = new THREE.MeshBasicMaterial({ color: 0xffd84a, depthTest: false });
export const hMatMid = new THREE.MeshBasicMaterial({ color: 0x9fb4c8, depthTest: false, transparent: true, opacity: 0.75 });
export const hMatFirst = new THREE.MeshBasicMaterial({ color: 0x3ccf6a, depthTest: false });
/** Ручка ширины реки на берегу у вершины. */
export const hMatBank = new THREE.MeshBasicMaterial({ color: 0x7fc4ff, depthTest: false });
