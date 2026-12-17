import * as THREE from 'three';
import { mulberry32, clamp } from './rng';

/*
 * MUTE 300 mL shampoo bottle, reconstructed from the reference photo.
 * Units: "bottle units" — body radius = 1. (Photo: body 305 px wide → 152.5 px / unit.)
 *   body height 4.0, rounded base fillet, superelliptic shoulders closing to r 0.62,
 *   flip-top cap r 0.585, h 0.80.
 * The label is painted once into a texture in label space and every slice samples
 * the same UV space, so slices carry their own piece of the artwork.
 */

export const BODY_H = 4.0;
export const CAP_H = 0.8;
export const BOTTLE_H = BODY_H + CAP_H;
const RB = 0.14; // bottom fillet radius
const YS = 3.45; // shoulder start
const RN = 0.62; // shoulder top radius
export const CAP_R = 0.585;
export const BODY_SLICES = 12; // + cap = 13 pieces, base pre-placed → 12 player drops (~15-18s round)
const SEG = 96;

// Label space: an arc of 120° on the front, y from LY0 to LY1.
const LABEL_ARC = (Math.PI * 2) / 3;
const LY0 = 0.2;
const LY1 = 3.2;
const PX = 733; // label pixels per unit

interface PP { r: number; y: number; nr: number; ny: number }

function bodyProfile(): PP[] {
  const pts: { r: number; y: number }[] = [];
  for (let i = 0; i <= 14; i++) {
    const a = -Math.PI / 2 + (i / 14) * (Math.PI / 2);
    pts.push({ r: 1 - RB + RB * Math.cos(a), y: RB + RB * Math.sin(a) });
  }
  pts.push({ r: 1, y: YS });
  const p = 2.4;
  for (let i = 1; i <= 30; i++) {
    const th = (i / 30) * (Math.PI / 2);
    const c = Math.pow(Math.cos(th), 2 / p);
    const s = Math.pow(Math.sin(th), 2 / p);
    pts.push({ r: RN + (1 - RN) * c, y: YS + (BODY_H - YS) * s });
  }
  return withNormals(pts);
}

function withNormals(pts: { r: number; y: number }[]): PP[] {
  return pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    const dr = b.r - a.r;
    const dy = b.y - a.y;
    const l = Math.hypot(dr, dy) || 1;
    return { ...p, nr: dy / l, ny: -dr / l };
  });
}

function sampleAt(prof: PP[], y: number): PP {
  if (y <= prof[0].y) return prof[0];
  for (let i = 1; i < prof.length; i++) {
    const a = prof[i - 1];
    const b = prof[i];
    if (y <= b.y) {
      const t = (y - a.y) / (b.y - a.y || 1);
      const nr = a.nr + (b.nr - a.nr) * t;
      const ny = a.ny + (b.ny - a.ny) * t;
      const l = Math.hypot(nr, ny) || 1;
      return { r: a.r + (b.r - a.r) * t, y, nr: nr / l, ny: ny / l };
    }
  }
  return prof[prof.length - 1];
}

/** Build a lathe section between y0 and y1 of a profile, positioned relative to y0. */
function sectionGeometry(prof: PP[], y0: number, y1: number, uvMode: 'label' | 'cap', closeBottom: boolean, closeTop: boolean) {
  const rings: PP[] = [sampleAt(prof, y0)];
  for (const p of prof) if (p.y > y0 + 1e-5 && p.y < y1 - 1e-5) rings.push(p);
  rings.push(sampleAt(prof, y1));

  const pos: number[] = [], nor: number[] = [], uv: number[] = [], uv1: number[] = [], idx: number[] = [];
  const groups: { start: number; count: number; mat: number }[] = [];
  const pushV = (x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, u1: number, v1: number) => {
    pos.push(x, y - y0, z); nor.push(nx, ny, nz); uv.push(u, v); uv1.push(u1, v1);
    return pos.length / 3 - 1;
  };
  const uvOf = (phi: number, y: number): [number, number] =>
    uvMode === 'label'
      ? [phi / LABEL_ARC + 0.5, (y - LY0) / (LY1 - LY0)]
      : [phi / (Math.PI * 2) + 0.5, y / CAP_H];

  // side
  const base = pos.length / 3;
  for (const p of rings) {
    for (let j = 0; j <= SEG; j++) {
      const phi = -Math.PI + (j / SEG) * Math.PI * 2;
      const s = Math.sin(phi), c = Math.cos(phi);
      const [u, v] = uvOf(phi, p.y);
      pushV(p.r * s, p.y, p.r * c, p.nr * s, p.ny, p.nr * c, u, v, phi * 1.6, p.y * 1.6);
    }
  }
  const sideStart = idx.length;
  for (let i = 0; i < rings.length - 1; i++) {
    for (let j = 0; j < SEG; j++) {
      const a = base + i * (SEG + 1) + j, b = a + 1, c = a + SEG + 1, d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  groups.push({ start: sideStart, count: idx.length - sideStart, mat: 0 });

  const disk = (p: PP, up: boolean) => {
    const st = idx.length;
    const center = pushV(0, p.y, 0, 0, up ? 1 : -1, 0, 0.5, -5, 0, 0);
    const first = pos.length / 3;
    for (let j = 0; j <= SEG; j++) {
      const phi = -Math.PI + (j / SEG) * Math.PI * 2;
      pushV(p.r * Math.sin(phi), p.y, p.r * Math.cos(phi), 0, up ? 1 : -1, 0, 0.5, -5, Math.sin(phi) * p.r, Math.cos(phi) * p.r);
    }
    for (let j = 0; j < SEG; j++) {
      if (up) idx.push(center, first + j, first + j + 1);
      else idx.push(center, first + j + 1, first + j);
    }
    groups.push({ start: st, count: idx.length - st, mat: 1 });
  };
  if (closeBottom) disk(rings[0], false);
  if (closeTop) disk(rings[rings.length - 1], true);

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('uv1', new THREE.Float32BufferAttribute(uv1, 2));
  g.setIndex(idx);
  for (const gr of groups) g.addGroup(gr.start, gr.count, gr.mat);
  g.computeBoundingSphere();
  return g;
}

function capProfile(): PP[] {
  const pts: { r: number; y: number }[] = [];
  // tiny bottom chamfer
  pts.push({ r: CAP_R - 0.02, y: 0 });
  pts.push({ r: CAP_R, y: 0.02 });
  // lid parting line groove
  const gy = 0.52;
  pts.push({ r: CAP_R, y: gy - 0.012 });
  pts.push({ r: CAP_R - 0.012, y: gy });
  pts.push({ r: CAP_R, y: gy + 0.012 });
  // rounded top edge
  const tr = 0.07;
  pts.push({ r: CAP_R, y: CAP_H - tr });
  for (let i = 1; i <= 10; i++) {
    const a = (i / 10) * (Math.PI / 2);
    pts.push({ r: CAP_R - tr + tr * Math.cos(a), y: CAP_H - tr + tr * Math.sin(a) });
  }
  return withNormals(pts);
}

// ---------- label artwork ----------

function sdRoundBox(px: number, py: number, cx: number, cy: number, hw: number, hh: number, rl: number, rr: number) {
  const x = px - cx, y = py - cy;
  const r = x > 0 ? rr : rl;
  const qx = Math.abs(x) - hw + r;
  const qy = Math.abs(y) - hh + r;
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
}

/** Signed distance to the MUTE "B" mark (units: label units, centred). */
function sdB(x: number, y: number) {
  // stem + two bowls (top bowl narrower), rounded like the MUTE mark
  const stem = sdRoundBox(x, y, -0.2, 0.0, 0.15, 0.4, 0.09, 0.0);
  const top = sdRoundBox(x, y, -0.04, 0.205, 0.31, 0.195, 0.09, 0.195);
  const bot = sdRoundBox(x, y, 0.0, -0.19, 0.35, 0.21, 0.09, 0.21);
  return Math.min(stem, top, bot);
}

export function makeLabelTexture(renderer: THREE.WebGLRenderer) {
  const W = Math.round(LABEL_ARC * PX);
  const H = Math.round((LY1 - LY0) * PX);
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d')!;
  ctx.fillStyle = '#0c0c0c';
  ctx.fillRect(0, 0, W, H);
  const X = (u: number) => W / 2 + u * PX; // u: arc-length from front centre
  const Y = (y: number) => (LY1 - y) * PX;

  // dotted B — stipple shading
  const rnd = mulberry32(7);
  const bcx = 0.02, bcy = 2.43, bs = 1.0;
  ctx.fillStyle = '#ffffff';
  const tries = 140000;
  for (let i = 0; i < tries; i++) {
    const lx = (rnd() - 0.5) * 0.8;
    const ly = (rnd() - 0.5) * 0.86;
    const d = sdB(lx, ly);
    if (d > 0.0) continue;
    const edge = Math.exp(d / 0.022); // dense outline band
    const lobeY = ly > 0.0 ? 0.205 : -0.19;
    const nx = (lx + 0.02) / 0.34, ny = (ly - lobeY) / 0.2;
    const shade = clamp(0.55 - 0.6 * nx + 0.5 * ny, 0, 1); // lit from upper-left
    const rim = clamp(0.5 * nx - 0.5 * ny - 0.2, 0, 1);
    const dens = clamp(0.03 + 0.95 * edge + 0.42 * shade * shade * shade + 0.25 * rim, 0, 1);
    if (rnd() > dens * 0.15) continue;
    const r = 1.6 + rnd() * 2.4 + edge * 0.9; // bigger, separated dots so the B reads as dotted on a phone
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(X(bcx + lx * bs), Y(bcy + ly * bs), r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // spaced typography, fitted to measured widths
  const drawSpaced = (text: string, weight: number, capH: number, cy: number, width: number) => {
    const size = (capH / 0.727) * PX;
    ctx.font = `${weight} ${size}px Inter, "Helvetica Neue", Arial, sans-serif`;
    ctx.textBaseline = 'alphabetic';
    const ws = [...text].map((ch) => ctx.measureText(ch).width);
    const raw = ws.reduce((a, b) => a + b, 0);
    const gap = (width * PX - raw) / (text.length - 1);
    let x = X(-width / 2);
    const baseY = Y(cy - capH / 2);
    ctx.fillStyle = '#ffffff';
    [...text].forEach((ch, i) => { ctx.fillText(ch, x, baseY); x += ws[i] + gap; });
  };
  drawSpaced('SHAMPOO', 500, 0.128, 1.35, 0.95);
  drawSpaced('300 mL', 400, 0.092, 0.48, 0.5);
  ctx.fillStyle = '#a7da2c';
  ctx.fillRect(X(-0.54), Y(1.105 + 0.017), 1.08 * PX, 0.034 * PX);

  (window as unknown as { __label: HTMLCanvasElement }).__label = cv;
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  tex.generateMipmaps = true;
  return { tex, canvas: cv };
}

function makeCapTexture() {
  const W = 1024, H = 224;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d')!;
  ctx.fillStyle = '#0c0c0c';
  ctx.fillRect(0, 0, W, H);
  // thumb notch under the lid line, front centre (u = 0.5)
  const cx = W / 2, lineY = H * (1 - 0.52);
  const r = (0.17 / (Math.PI * 2 * CAP_R)) * W;
  ctx.fillStyle = '#0c0c0c';
  ctx.beginPath(); ctx.arc(cx, lineY, r, 0, Math.PI); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(cx, lineY, r, 0.1, Math.PI - 0.1); ctx.stroke();
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  // bump for the recess
  const bc = document.createElement('canvas');
  bc.width = W; bc.height = H;
  const b = bc.getContext('2d')!;
  b.fillStyle = '#808080'; b.fillRect(0, 0, W, H);
  b.fillStyle = '#303030';
  b.beginPath(); b.arc(cx, lineY, r, 0, Math.PI); b.fill();
  const bump = new THREE.CanvasTexture(bc);
  return { tex, bump };
}

function makeGrainTexture() {
  const s = 256;
  const cv = document.createElement('canvas');
  cv.width = cv.height = s;
  const ctx = cv.getContext('2d')!;
  const img = ctx.createImageData(s, s);
  const rnd = mulberry32(3);
  for (let i = 0; i < s * s; i++) {
    const v = 110 + rnd() * 40;
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.channel = 1;
  return t;
}

export interface SliceDef {
  index: number;
  y0: number;
  y1: number;
  isCap: boolean;
  rBottom: number;
  rTop: number;
  geometry: THREE.BufferGeometry;
}

export interface BottleKit {
  slices: SliceDef[];
  bodyMaterial: THREE.MeshPhysicalMaterial;
  capMaterial: THREE.MeshPhysicalMaterial;
  cutMaterial: THREE.MeshStandardMaterial;
  makeMesh(def: SliceDef): THREE.Mesh;
}

export function buildBottle(renderer: THREE.WebGLRenderer): BottleKit {
  const prof = bodyProfile();
  const capProf = capProfile();
  const { tex } = makeLabelTexture(renderer);
  const grain = makeGrainTexture();
  const capT = makeCapTexture();

  const bodyMaterial = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.75, roughness: 0.6, metalness: 0,
    bumpMap: grain, bumpScale: 0.35, envMapIntensity: 0.45,
  });
  const capMaterial = new THREE.MeshPhysicalMaterial({
    color: 0xffffff, map: capT.tex, roughness: 0.52, metalness: 0,
    bumpMap: capT.bump, bumpScale: 2.0, envMapIntensity: 0.5,
  });
  const cutMaterial = new THREE.MeshStandardMaterial({ color: 0x0e0e0e, roughness: 0.85, envMapIntensity: 0.5 });

  const slices: SliceDef[] = [];
  const h = BODY_H / BODY_SLICES;
  for (let i = 0; i < BODY_SLICES; i++) {
    const y0 = i * h, y1 = (i + 1) * h;
    slices.push({
      index: i, y0, y1, isCap: false,
      rBottom: sampleAt(prof, y0).r, rTop: sampleAt(prof, y1).r,
      geometry: sectionGeometry(prof, y0, y1, 'label', true, true),
    });
  }
  slices.push({
    index: BODY_SLICES, y0: BODY_H, y1: BOTTLE_H, isCap: true, rBottom: CAP_R, rTop: CAP_R - 0.07,
    geometry: sectionGeometry(capProf, 0, CAP_H, 'cap', true, true),
  });
  // cap geometry was built relative to its own y=0, which is what we want.

  const makeMesh = (def: SliceDef) => {
    const m = new THREE.Mesh(def.geometry, [def.isCap ? capMaterial : bodyMaterial, cutMaterial]);
    m.castShadow = true;
    m.receiveShadow = true;
    return m;
  };
  return { slices, bodyMaterial, capMaterial, cutMaterial, makeMesh };
}
