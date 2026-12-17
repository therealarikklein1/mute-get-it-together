import * as THREE from 'three';
import videoUrl from '../assets/shower.mp4';
import envUrl from '../assets/plate-env.jpg';

/*
 * Background plate: a real-looking locked-off shower video (720×1280).
 * The 3D camera is solved to it from the tile grid: focal 1397 px, principal point
 * (360, 396) (product-photo lens shift: verticals stay vertical), yawed 31° to the wall,
 * 29 cm above the ledge and 77 cm from the bottle. 2D crops of the plate become
 * matching view-offsets of the 3D camera, so zooms and drifts stay locked together.
 */
export const PLATE = {
  W: 720, H: 1280, f: 1397, cx: 360, cy: 396,
  yaw: THREE.MathUtils.degToRad(31), height: 0.29, dist: 0.77,
  wallZ: -0.095, ledgeFront: 0.12,
  base: { x: 360, y: 922 }, top: { x: 360, y: 617 }, // bottle base / top in plate pixels
  sunDir: new THREE.Vector3(0.62, 0.52, 0.58).normalize(),
};
const VH = 2 * Math.max(PLATE.cy, PLATE.H - PLATE.cy); // virtual frame height centred on the principal point
const VY = VH / 2 - PLATE.cy;

export interface Crop { x: number; y: number; w: number; h: number }

/** Crop of the plate at zoom k around (cx, cy), shaped to the screen's aspect. */
export function cropFor(k: number, cx: number, cy: number, aspect: number): Crop {
  let h = PLATE.H / k, w = h * aspect;
  if (w > PLATE.W / k) { w = PLATE.W / k; h = w / aspect; }
  const x = Math.min(PLATE.W - w, Math.max(0, cx - w / 2));
  const y = Math.min(PLATE.H - h, Math.max(0, cy - h / 2));
  return { x, y, w, h };
}

export function setupPlateCamera(cam: THREE.PerspectiveCamera) {
  cam.fov = THREE.MathUtils.radToDeg(2 * Math.atan(VH / 2 / PLATE.f));
  cam.aspect = PLATE.W / VH;
  const fwd = new THREE.Vector3(Math.sin(PLATE.yaw), 0, -Math.cos(PLATE.yaw));
  cam.position.copy(fwd).multiplyScalar(-PLATE.dist).add(new THREE.Vector3(0, PLATE.height, 0));
  cam.up.set(0, 1, 0);
  cam.lookAt(cam.position.clone().add(fwd));
  cam.updateProjectionMatrix();
}

export function applyCrop(cam: THREE.PerspectiveCamera, c: Crop) {
  cam.setViewOffset(PLATE.W, VH, c.x, c.y + VY, c.w, c.h);
}

function dataUrlToBlobUrl(url: string, type: string) {
  if (!url.startsWith('data:')) return url;
  const b64 = url.slice(url.indexOf(',') + 1);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type }));
}

export interface Plate {
  video: HTMLVideoElement;
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  env: THREE.Texture;
  setCrop(c: Crop): void;
  play(): void;
}

export async function loadPlate(): Promise<Plate> {
  const video = document.createElement('video');
  video.src = dataUrlToBlobUrl(videoUrl, 'video/mp4');
  video.muted = true; video.loop = true; video.playsInline = true; video.autoplay = true;
  video.setAttribute('playsinline', ''); video.setAttribute('muted', '');
  video.preload = 'auto';
  await new Promise<void>((res, rej) => {
    const t = setTimeout(() => rej(new Error('plate timeout')), 15000);
    video.addEventListener('loadeddata', () => { clearTimeout(t); res(); }, { once: true });
    video.addEventListener('error', () => { clearTimeout(t); rej(new Error('plate error')); }, { once: true });
    video.load();
  });
  video.play().catch(() => { /* retried on first tap */ });

  const tex = new THREE.VideoTexture(video);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter; tex.magFilter = THREE.LinearFilter; tex.generateMipmaps = false;
  const mat = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false, depthTest: false, depthWrite: false });
  const geo = new THREE.PlaneGeometry(2, 2);
  const quad = new THREE.Mesh(geo, mat);
  quad.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(quad);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const uv = geo.attributes.uv as THREE.BufferAttribute;

  const env = await new THREE.TextureLoader().loadAsync(envUrl);
  env.colorSpace = THREE.SRGBColorSpace;

  return {
    video, scene, camera, env,
    setCrop(c) {
      const u0 = c.x / PLATE.W, u1 = (c.x + c.w) / PLATE.W;
      const v1 = 1 - c.y / PLATE.H, v0 = 1 - (c.y + c.h) / PLATE.H;
      // PlaneGeometry uv order: (0,1) (1,1) (0,0) (1,0)
      uv.setXY(0, u0, v1); uv.setXY(1, u1, v1); uv.setXY(2, u0, v0); uv.setXY(3, u1, v0);
      uv.needsUpdate = true;
    },
    play() { if (video.paused) video.play().catch(() => {}); },
  };
}
