// Подложка: фоновая картинка (план, скетч) под рельефом.

import * as THREE from 'three';
import { UNDERLAY } from '../terrain.js';
import { t as tr } from '../i18n.js';
import { app } from './state.js';
import { markDirty } from './world.js';
import { minimap } from './view2d-mode.js';
import { $, toast } from './common.js';

// ======================= Подложка (фоновая картинка) =======================
// world.underlay = { src: dataURL, name, opacity, visible, rect: [minX, minZ, maxX, maxZ] } — только в проекте, не в экспорте.
let underlayImg = null, underlaySrc = null, underlayTex = null;

export function applyUnderlay() {
  const u = app.world.underlay;
  if (!u?.src) {
    UNDERLAY.alpha.value = 0;
    underlayImg = null; underlaySrc = null;
    minimap.invalidate();
    return;
  }
  if (u.src !== underlaySrc) {
    underlaySrc = u.src;
    const img = new Image();
    img.onload = () => {
      if (underlaySrc !== u.src) return;
      underlayImg = img;
      underlayTex?.dispose();
      underlayTex = new THREE.Texture(img);
      underlayTex.colorSpace = THREE.SRGBColorSpace;
      underlayTex.anisotropy = 4;
      underlayTex.needsUpdate = true;
      UNDERLAY.tex.value = underlayTex;
      applyUnderlay();
    };
    img.src = u.src;
    underlayImg = null;
  }
  const [x0, z0, x1, z1] = u.rect;
  UNDERLAY.rect.value.set(x0, z0, x1, z1);
  UNDERLAY.alpha.value = underlayImg && u.visible ? u.opacity : 0;
  minimap.invalidate();
}

/** Подложка для 2D-рисования или null. */
export function underlayDrawable() {
  const u = app.world?.underlay;
  return u?.visible && underlayImg ? { image: underlayImg, rect: u.rect, opacity: u.opacity } : null;
}

export async function loadUnderlayFile(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error(tr('картинка не читается'))); i.src = url; });
    // уменьшить до 2048 px по большей стороне, чтобы проект и автосохранение не раздувались
    const k = Math.min(1, 2048 / Math.max(img.naturalWidth, img.naturalHeight));
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(img.naturalWidth * k));
    cv.height = Math.max(1, Math.round(img.naturalHeight * k));
    cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
    const png = /png|gif|webp/i.test(file.type);
    const src = cv.toDataURL(png ? 'image/png' : 'image/jpeg', 0.85);
    const b = app.world.terrain.bounds;
    app.world.underlay = { src, name: file.name, opacity: app.world.underlay?.opacity ?? 0.6, visible: true, rect: [b.minX, b.minZ, b.maxX, b.maxZ] };
    applyUnderlay();
    renderUnderlayPanel();
    markDirty();
    toast(tr('Подложка «{name}» ({w}×{h}) растянута по границам карты', { name: file.name, w: cv.width, h: cv.height }), false, true);
  } catch (err) {
    toast(tr('Не удалось загрузить подложку: {msg}', { msg: err.message }), true);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function renderUnderlayPanel() {
  const u = app.world?.underlay;
  $('#underlay-opts').style.display = u ? '' : 'none';
  $('#underlay-name').textContent = u ? u.name || tr('картинка') : tr('Нет подложки');
  if (!u) return;
  $('#underlay-visible').checked = u.visible;
  $('#underlay-opacity').value = u.opacity;
  $('#underlay-opacity-val').textContent = Math.round(u.opacity * 100);
  document.querySelectorAll('[data-urect]').forEach((el) => { if (document.activeElement !== el) el.value = u.rect[+el.dataset.urect]; });
}
