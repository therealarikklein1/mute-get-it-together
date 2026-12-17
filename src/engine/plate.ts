import * as THREE from 'three';
import introVideoUrl from '../assets/shower.mp4';
import gamePlateUrl from '../assets/game-plate.jpg';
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
// from the right of the game shot, above, a little in front (matches the plant shadows)
export const SUN_DIR_PLATE = new THREE.Vector3(0.146, 0.5, 0.794).normalize();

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
  const gameTex = await loader.loadAsync(gamePlateUrl);
  gameTex.colorSpace = THREE.SRGBColorSpace;
  const env = await loader.loadAsync(envUrl);
  env.colorSpace = THREE.SRGBColorSpace;

  const mat = new THREE.ShaderMaterial({
    uniforms: { tA: { value: introTex }, tB: { value: gameTex }, uMix: { value: 0 }, uvA: { value: new THREE.Vector4(0, 0, 1, 1) }, uvB: { value: new THREE.Vector4(0, 0, 1, 1) } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `uniform sampler2D tA; uniform sampler2D tB; uniform float uMix; uniform vec4 uvA; uniform vec4 uvB; varying vec2 vUv;
      void main(){
        vec4 a = texture2D(tA, uvA.xy + vUv * uvA.zw);
        vec4 b = texture2D(tB, uvB.xy + vUv * uvB.zw);
        gl_FragColor = mix(a, b, uMix);
        #include <colorspace_fragment>
      }`,
    depthTest: false, depthWrite: false, toneMapped: false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false;
  const scene = new THREE.Scene(); scene.add(quad);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const u = mat.uniforms;
  const rect = (c: Crop, p: PlateCam) => new THREE.Vector4(c.x / p.W, 1 - (c.y + c.h) / p.H, c.w / p.W, c.h / p.H);

  const api: Plates = {
    scene, camera, env, hasFly: !!fly, stage: 'intro',
    setStage(s) {
      api.stage = s;
      if (s === 'intro') { u.tA.value = introTex; u.uMix.value = 0; intro.play().catch(() => {}); }
      if (s === 'fly') {
        if (fly && flyTex) { u.tA.value = flyTex; u.uMix.value = 0; fly.currentTime = 0; fly.play().catch(() => {}); }
      }
      if (s === 'game') { u.uMix.value = 1; intro.pause(); }
    },
    setCrop(c, p) {
      const r = rect(c, p);
      // the game still uses the same crop when blending; the drone video is full-frame like the plates
      u.uvA.value.copy(r); u.uvB.value.copy(r);
    },
    flyProgress() {
      if (!fly) return 1;
      return fly.duration ? Math.min(1, fly.currentTime / Math.max(0.1, fly.duration - 0.05)) : 0;
    },
    setMix(m) { u.uMix.value = m; },
    play() { if (api.stage === 'intro' && intro.paused) intro.play().catch(() => {}); if (api.stage === 'fly' && fly?.paused) fly.play().catch(() => {}); },
  };
  return api;
}
