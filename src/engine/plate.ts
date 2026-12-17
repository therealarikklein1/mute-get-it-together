import * as THREE from 'three';
import introVideoUrl from '../assets/shower.mp4';
import envUrl from '../assets/plate-env.jpg';

/*
 * Real-footage backgrounds (all 720×1280, vertical).
 *  - INTRO: locked-off shower loop (angled view).
 *  - FLY:   optional drone move from the intro framing down to the game framing.
 *  - GAME:  the user's own shot, where the bottle is built.
 * Each 3D camera is solved from the tile grid (focal, principal point, yaw to the wall,
 * height above the ledge, distance to the bottle). 2D crops of the footage become
 * matching view-offsets of that camera, so zooms and drifts stay locked to the plate.
 */
export interface PlateCam {
  W: number; H: number; f: number; cx: number; cy: number;
  yaw: number; height: number; dist: number; wallZ: number; ledgeFront: number;
  base: { x: number; y: number }; top: { x: number; y: number };
}
export const INTRO_CAM: PlateCam = {
  W: 720, H: 1280, f: 1397, cx: 360, cy: 396, yaw: THREE.MathUtils.degToRad(31),
  height: 0.29, dist: 0.77, wallZ: -0.095, ledgeFront: 0.12,
  base: { x: 360, y: 922 }, top: { x: 360, y: 617 },
};
export const GAME_CAM: PlateCam = {
  W: 720, H: 1280, f: 1595.3, cx: 359.6, cy: 624.4, yaw: THREE.MathUtils.degToRad(57.8),
  height: 0.07, dist: 0.62, wallZ: -0.163, ledgeFront: 0.094,
  base: { x: 360, y: 804 }, top: { x: 360, y: 372 },
};
// sun from the right of the shot, above (matches the leaf shadows on the wall)
export const SUN_DIR_PLATE = new THREE.Vector3(0.62, 0.52, 0.58).normalize();

const vh = (p: PlateCam) => 2 * Math.max(p.cy, p.H - p.cy);
export interface Crop { x: number; y: number; w: number; h: number }

/** Crop of the plate at zoom k around (cx, cy), shaped to the screen's aspect. */
export function cropFor(p: PlateCam, k: number, cx: number, cy: number, aspect: number): Crop {
  let h = p.H / k, w = h * aspect;
  if (w > p.W / k) { w = p.W / k; h = w / aspect; }
  const x = Math.min(p.W - w, Math.max(0, cx - w / 2));
  const y = Math.min(p.H - h, Math.max(0, cy - h / 2));
  return { x, y, w, h };
}

export function setupPlateCamera(cam: THREE.PerspectiveCamera, p: PlateCam) {
  const H = vh(p);
  cam.fov = THREE.MathUtils.radToDeg(2 * Math.atan(H / 2 / p.f));
  cam.aspect = p.W / H;
  const fwd = new THREE.Vector3(Math.sin(p.yaw), 0, -Math.cos(p.yaw));
  cam.position.copy(fwd).multiplyScalar(-p.dist).add(new THREE.Vector3(0, p.height, 0));
  cam.up.set(0, 1, 0);
  cam.lookAt(cam.position.clone().add(fwd));
  cam.updateProjectionMatrix();
}

export function applyCrop(cam: THREE.PerspectiveCamera, p: PlateCam, c: Crop) {
  const H = vh(p);
  cam.setViewOffset(p.W, H, c.x, c.y + (H / 2 - p.cy), c.w, c.h);
}

function blobUrl(url: string, type: string) {
  if (!url.startsWith('data:')) return url;
  const bin = atob(url.slice(url.indexOf(',') + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type }));
}

function makeVideo(url: string, loop: boolean) {
  const v = document.createElement('video');
  v.src = blobUrl(url, 'video/mp4');
  v.muted = true; v.loop = loop; v.playsInline = true; v.autoplay = loop; v.preload = 'auto';
  v.setAttribute('playsinline', ''); v.setAttribute('muted', '');
  return v;
}
const ready = (v: HTMLVideoElement) => new Promise<void>((res, rej) => {
  if (v.readyState >= 2) return res();
  const t = setTimeout(() => rej(new Error('video timeout')), 15000);
  v.addEventListener('loadeddata', () => { clearTimeout(t); res(); }, { once: true });
  v.addEventListener('error', () => { clearTimeout(t); rej(new Error('video error')); }, { once: true });
  v.load();
});
function videoTex(v: HTMLVideoElement) {
  const t = new THREE.VideoTexture(v);
  t.colorSpace = THREE.SRGBColorSpace; t.minFilter = THREE.LinearFilter; t.generateMipmaps = false;
  return t;
}

export type Stage = 'intro' | 'fly' | 'game';

export interface Plates {
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  env: THREE.Texture;
  hasFly: boolean;
  stage: Stage;
  setStage(s: Stage): void;
  setCrop(c: Crop, p: PlateCam): void;
  /** 0..1 progress of the drone move (1 when done or unavailable). */
  flyProgress(): number;
  /** Blend factor 0..1 towards the game still (used when no drone video exists). */
  setMix(m: number): void;
  play(): void;
}

export async function loadPlates(flyUrl?: string): Promise<Plates> {
  const intro = makeVideo(introVideoUrl, true);
  await ready(intro);
  intro.play().catch(() => {});
  const introTex = videoTex(intro);

  let fly: HTMLVideoElement | null = null, flyTex: THREE.Texture | null = null;
  if (flyUrl) {
    try { fly = makeVideo(flyUrl, false); await ready(fly); flyTex = videoTex(fly); } catch { fly = null; }
  }
  const loader = new THREE.TextureLoader();
  const env = await loader.loadAsync(envUrl);
  env.colorSpace = THREE.SRGBColorSpace;

  // plain textured quad: keeps the footage's colours exactly (no tone mapping)
  const mat = new THREE.MeshBasicMaterial({ map: introTex, toneMapped: false, depthTest: false, depthWrite: false });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false;
  const scene = new THREE.Scene(); scene.add(quad);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const rect = (c: Crop, p: PlateCam) => new THREE.Vector4(c.x / p.W, 1 - (c.y + c.h) / p.H, c.w / p.W, c.h / p.H);

  const api: Plates = {
    scene, camera, env, hasFly: false, stage: 'intro',
    setStage(st) { api.stage = st; },
    setCrop(c, p) {
      introTex.repeat.set(c.w / p.W, c.h / p.H);
      introTex.offset.set(c.x / p.W, 1 - (c.y + c.h) / p.H);
    },
    flyProgress() { return 1; },
    setMix() { /* single shot */ },
    play() { if (intro.paused) intro.play().catch(() => {}); },
  };
  return api;
}
