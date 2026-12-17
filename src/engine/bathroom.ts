import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mulberry32, lerp } from './rng';
import { canvas, toTex, tileNoise } from './textures';
import type { Environment } from './environment';

/*
 * Shower scene from the reference photo (metres, ledge top = y 0, camera looks −z):
 * cobalt glazed tile ledge, warm yellow zellige wall with a blue tiled shower corner
 * behind a wet glass screen, pothos in a speckled pot, soap on a stone dish, a
 * striped towel, sunlight with leaf shadows, and a shower raining from above.
 */

/** Rain colliders (world metres): uA = (x, yTop, rTop, –), uB = (yBottom, rBottom, –, –). */
export const rainColliders = {
  a: { value: Array.from({ length: 20 }, () => new THREE.Vector4()) },
  b: { value: Array.from({ length: 20 }, () => new THREE.Vector4()) },
  n: { value: 0 },
};

export const SUN_DIR = new THREE.Vector3(0.52, 0.58, 0.63).normalize();
const WALL_Z = -0.22;
const LEDGE_FRONT = 0.16;
const GLASS_X = -0.33;

// ---------- textures ----------
function tileSet(opts: { cols: number; rows: number; tw: number; th: number; colors: string[]; grout: string; seed: number; px: number }) {
  const { cols, rows, tw, th, colors, grout, seed, px } = opts;
  const W = Math.round(cols * tw * px), H = Math.round(rows * th * px);
  const rnd = mulberry32(seed);
  const col = canvas(W, H), rough = canvas(W, H), bump = canvas(W, H);
  col.ctx.fillStyle = grout; col.ctx.fillRect(0, 0, W, H);
  rough.ctx.fillStyle = '#d0d0d0'; rough.ctx.fillRect(0, 0, W, H);
  bump.ctx.fillStyle = '#202020'; bump.ctx.fillRect(0, 0, W, H);
  const g = Math.max(2, Math.round(0.0035 * px));
  const n = tileNoise(256, seed, [3, 7, 19], [1, 0.6, 0.4]);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const x = c * tw * px + g / 2, y = r * th * px + g / 2, w = tw * px - g, h = th * px - g;
    const base = new THREE.Color(colors[Math.floor(rnd() * colors.length)]);
    base.offsetHSL((rnd() - 0.5) * 0.012, (rnd() - 0.5) * 0.08, (rnd() - 0.5) * 0.07);
    const grd = col.ctx.createRadialGradient(x + w * (0.3 + rnd() * 0.4), y + h * (0.3 + rnd() * 0.4), 2, x + w / 2, y + h / 2, Math.max(w, h) * 0.75);
    grd.addColorStop(0, '#' + base.clone().offsetHSL(0, 0, 0.05).getHexString());
    grd.addColorStop(1, '#' + base.clone().offsetHSL(0, 0.04, -0.06).getHexString());
    col.ctx.fillStyle = grd; col.ctx.fillRect(x, y, w, h);
    // glaze pooling at edges
    col.ctx.strokeStyle = 'rgba(0,0,0,0.12)'; col.ctx.lineWidth = g * 0.8; col.ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
    rough.ctx.fillStyle = `rgb(${18 + rnd() * 25},${18 + rnd() * 25},${18 + rnd() * 25})`;
    rough.ctx.fillRect(x, y, w, h);
    // zellige wobble in the bump
    const img = bump.ctx.createImageData(Math.ceil(w), Math.ceil(h));
    const ox = Math.floor(rnd() * 200), oy = Math.floor(rnd() * 200);
    for (let yy = 0; yy < img.height; yy++) for (let xx = 0; xx < img.width; xx++) {
      const e = Math.min(xx, yy, img.width - 1 - xx, img.height - 1 - yy) / (0.012 * px);
      const edge = Math.min(1, e);
      const v = 150 + edge * 60 + (n[((yy + oy) % 256) * 256 + ((xx + ox) % 256)] - 0.5) * 50;
      const i = (yy * img.width + xx) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255;
    }
    bump.ctx.putImageData(img, Math.round(x), Math.round(y));
  }
  const map = toTex(col.c, true, true), rm = toTex(rough.c, false, true), bm = toTex(bump.c, false, true);
  return { map, rough: rm, bump: bm, size: new THREE.Vector2(cols * tw, rows * th) };
}

function dropletMaps(size: number, count: number, rMin: number, rMax: number, seed: number, background = 0) {
  const rnd = mulberry32(seed);
  const mask = new Uint8ClampedArray(size * size * 4);
  const nrm = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) { nrm[i * 4] = 128; nrm[i * 4 + 1] = 128; nrm[i * 4 + 2] = 255; nrm[i * 4 + 3] = 255; mask[i * 4] = mask[i * 4 + 1] = mask[i * 4 + 2] = background; mask[i * 4 + 3] = 255; }
  for (let k = 0; k < count; k++) {
    const cx = rnd() * size, cy = rnd() * size;
    const r = rMin + Math.pow(rnd(), 2.5) * (rMax - rMin);
    const sy = 1 + rnd() * 0.35; // slightly elongated by gravity
    for (let dy = -Math.ceil(r * sy); dy <= Math.ceil(r * sy); dy++) for (let dx = -Math.ceil(r); dx <= Math.ceil(r); dx++) {
      const ux = dx / r, uy = dy / (r * sy);
      const d2 = ux * ux + uy * uy;
      if (d2 > 1) continue;
      const x = ((Math.floor(cx + dx) % size) + size) % size, y = ((Math.floor(cy + dy) % size) + size) % size;
      const i = (y * size + x) * 4;
      const nz = Math.sqrt(1 - d2);
      nrm[i] = 128 + ux * 110; nrm[i + 1] = 128 - uy * 110; nrm[i + 2] = 128 + nz * 127;
      mask[i] = mask[i + 1] = mask[i + 2] = 255;
    }
  }
  const mk = (data: Uint8ClampedArray) => { const c = canvas(size, size); c.ctx.putImageData(new ImageData(data as unknown as ImageDataArray, size, size), 0, 0); return toTex(c.c, false, true); };
  return { mask: mk(mask), normal: mk(nrm) };
}

/** Adds water droplets to a bottle material (clearcoat only where droplets sit). */
export function wetten(m: THREE.MeshPhysicalMaterial, quality: 'high' | 'low') {
  const d = dropletMaps(512, 34, 9, 24, 5);
  for (const t of [d.mask, d.normal]) { t.channel = 1; t.repeat.set(0.3, 0.3); }
  m.clearcoat = 1;
  m.clearcoatMap = d.mask;
  m.clearcoatRoughness = 0.08;
  m.clearcoatNormalMap = d.normal;
  m.clearcoatNormalScale = new THREE.Vector2(1.6, 1.6);
}

function worldBox(w: number, h: number, d: number, cx: number, cy: number, cz: number, tile: THREE.Vector2) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(cx, cy, cz);
  const p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i));
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    if (ay > 0.5) uv.setXY(i, x / tile.x, z / tile.y);
    else if (ax > 0.5) uv.setXY(i, z / tile.x, y / tile.y);
    else uv.setXY(i, x / tile.x, y / tile.y);
  }
  return g;
}

function leafTexture() {
  const W = 256, H = 256;
  const { c, ctx } = canvas(W, H);
  // heart-shaped pothos leaf, tip at top
  const path = new Path2D();
  path.moveTo(128, 250);
  path.bezierCurveTo(40, 230, 0, 150, 40, 80);
  path.bezierCurveTo(70, 30, 110, 20, 128, 4);
  path.bezierCurveTo(146, 20, 186, 30, 216, 80);
  path.bezierCurveTo(256, 150, 216, 230, 128, 250);
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#5c9a2e'); g.addColorStop(0.6, '#3f7a22'); g.addColorStop(1, '#2f6119');
  ctx.fillStyle = g; ctx.fill(path);
  ctx.save(); ctx.clip(path);
  const rnd = mulberry32(8);
  for (let i = 0; i < 9; i++) { // variegation
    ctx.fillStyle = `rgba(215,225,140,${0.1 + rnd() * 0.18})`;
    ctx.beginPath(); ctx.ellipse(60 + rnd() * 140, 40 + rnd() * 180, 6 + rnd() * 20, 3 + rnd() * 8, rnd() * 3, 0, 7); ctx.fill();
  }
  ctx.strokeStyle = 'rgba(200,220,150,0.55)'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(128, 248); ctx.lineTo(128, 12); ctx.stroke();
  ctx.lineWidth = 1.6;
  for (let k = 0; k < 5; k++) {
    const y = 210 - k * 40;
    ctx.beginPath(); ctx.moveTo(128, y); ctx.quadraticCurveTo(90, y - 20, 50 + k * 8, y - 50); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(128, y); ctx.quadraticCurveTo(166, y - 20, 206 - k * 8, y - 50); ctx.stroke();
  }
  ctx.restore();
  return toTex(c);
}

function speckleTexture(base: string, dot: string, seed: number, size = 512, count = 1400) {
  const rnd = mulberry32(seed);
  const { c, ctx } = canvas(size, size);
  ctx.fillStyle = base; ctx.fillRect(0, 0, size, size);
  const n = tileNoise(size, seed, [4, 11], [1, 0.5]);
  const img = ctx.getImageData(0, 0, size, size);
  for (let i = 0; i < size * size; i++) { const v = (n[i] - 0.5) * 26; img.data[i * 4] += v; img.data[i * 4 + 1] += v; img.data[i * 4 + 2] += v; }
  ctx.putImageData(img, 0, 0);
  for (let i = 0; i < count; i++) {
    ctx.fillStyle = dot; ctx.globalAlpha = 0.4 + rnd() * 0.6;
    ctx.beginPath(); ctx.arc(rnd() * size, rnd() * size, 0.6 + rnd() * rnd() * 3.5, 0, 7); ctx.fill();
  }
  ctx.globalAlpha = 1;
  return toTex(c, true, true);
}

function towelTexture() {
  const W = 512, H = 512;
  const rnd = mulberry32(14);
  const { c, ctx } = canvas(W, H);
  ctx.fillStyle = '#a9a69e'; ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < 26000; i++) {
    const v = 120 + rnd() * 90;
    ctx.fillStyle = `rgb(${v},${v - 3},${v - 9})`;
    ctx.fillRect(rnd() * W, rnd() * H, 2, 2);
  }
  for (const y of [300, 330, 352]) {
    for (let i = 0; i < 2600; i++) { const v = 30 + rnd() * 40; ctx.fillStyle = `rgb(${v},${v + 8},${v + 70})`; ctx.fillRect(rnd() * W, y + rnd() * 14, 2, 2); }
  }
  return toTex(c, true, true);
}

function streakTexture() {
  const { c, ctx } = canvas(8, 128);
  const g = ctx.createLinearGradient(0, 0, 0, 128);
  g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.7, 'rgba(255,255,255,0.7)'); g.addColorStop(1, 'rgba(255,255,255,1)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, 8, 128);
  return toTex(c, false);
}

// ---------- scene ----------
/** Plate mode: the room is real footage; 3D keeps only the bottle, light, shadows, reflection and water. */
export interface PlateOpts { env: THREE.Texture; sunDir: THREE.Vector3; wallZ: number; ledgeFront: number }

export function buildBathroom(scene: THREE.Scene, renderer: THREE.WebGLRenderer, quality: 'high' | 'low', plate?: PlateOpts): Environment {
  const WZ = plate ? plate.wallZ : WALL_Z;
  const LF = plate ? plate.ledgeFront : LEDGE_FRONT;
  const sunDir = plate ? plate.sunDir : SUN_DIR;
  const leaves: { m: THREE.Mesh; base: THREE.Quaternion; ph: number }[] = [];
  const steam: THREE.Mesh[] = [];
  const rnd = mulberry32(42);
  const hi = quality === 'high';
  const uTime = { value: 0 };

  let envMap: THREE.Texture;
  let contactObj: THREE.Object3D | undefined;
  if (plate) {
    const pm = new THREE.PMREMGenerator(renderer);
    plate.env.mapping = THREE.EquirectangularReflectionMapping;
    envMap = pm.fromEquirectangular(plate.env).texture;
    pm.dispose();
    scene.environment = envMap;
    scene.environmentIntensity = 0.6;
  } else {
  // reflections: a warm little room with a bright window on the right
  const envScene = new THREE.Scene();
  const room = new THREE.Mesh(new THREE.BoxGeometry(6, 4, 6), [
    new THREE.MeshBasicMaterial({ color: '#e9b437', side: THREE.BackSide }),
    new THREE.MeshBasicMaterial({ color: '#2a49b0', side: THREE.BackSide }),
    new THREE.MeshBasicMaterial({ color: '#f2efe8', side: THREE.BackSide }),
    new THREE.MeshBasicMaterial({ color: '#28408f', side: THREE.BackSide }),
    new THREE.MeshBasicMaterial({ color: '#f0bc3c', side: THREE.BackSide }),
    new THREE.MeshBasicMaterial({ color: '#d9cdb8', side: THREE.BackSide }),
  ]);
  room.position.y = 1;
  const win = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 1.8), new THREE.MeshBasicMaterial({ color: new THREE.Color('#fff4e0').multiplyScalar(9) }));
  win.position.set(2.95, 1.6, 1.2); win.rotation.y = -Math.PI / 2;
  const win2 = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 1.0), new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffffff').multiplyScalar(3) }));
  win2.position.set(0.5, 2.98, 0.5); win2.rotation.x = Math.PI / 2;
  envScene.add(room, win, win2);
  const pmrem = new THREE.PMREMGenerator(renderer);
  envMap = pmrem.fromScene(envScene, 0.03, 0.1, 20).texture;
  pmrem.dispose();
  scene.environment = envMap;
  scene.environmentIntensity = 0.75;
  scene.background = new THREE.Color('#c99a2e');
  }

  const sun = new THREE.DirectionalLight('#fff0d6', plate ? 3.0 : 3.6);
  sun.position.copy(sunDir).multiplyScalar(3);
  sun.target.position.set(plate ? 0 : -0.05, plate ? 0.08 : 0.25, plate ? 0 : -0.1);
  sun.castShadow = true;
  sun.shadow.mapSize.set(plate ? 1024 : (hi ? 2048 : 1536), plate ? 1024 : (hi ? 2048 : 1536));
  const sc = sun.shadow.camera;
  const ext = plate ? 0.32 : 0.75;
  sc.left = -ext; sc.right = ext; sc.top = ext; sc.bottom = -ext; sc.near = 1.5; sc.far = 5;
  sun.shadow.bias = plate ? -0.0006 : -0.0002; sun.shadow.normalBias = 0.0012; sun.shadow.radius = plate ? 14 : 4; sun.shadow.blurSamples = 20;
  scene.add(sun, sun.target);
  scene.add(new THREE.HemisphereLight('#fff3dc', '#5b4a2a', 0.55));

  if (plate) {
    // soft contact shadow under the stack's base
    const cc = canvas(128, 128);
    const gr = cc.ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(0,0,0,0.85)'); gr.addColorStop(0.5, 'rgba(0,0,0,0.6)'); gr.addColorStop(0.62, 'rgba(0,0,0,0.25)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    cc.ctx.fillStyle = gr; cc.ctx.fillRect(0, 0, 128, 128);
    const contact = new THREE.Mesh(new THREE.PlaneGeometry(0.085, 0.085), new THREE.MeshBasicMaterial({ map: toTex(cc.c), transparent: true, depthWrite: false }));
    contact.rotation.x = -Math.PI / 2; contact.position.set(0.004, 0.0008, -0.004);
    scene.add(contact);
    contactObj = contact;
    // invisible catchers: they only show the bottle's shadow on the real ledge and wall
    const shadowMat = new THREE.ShadowMaterial({ color: new THREE.Color('#2a1a08'), opacity: 0.5 });
    const top = new THREE.Mesh(new THREE.PlaneGeometry(1.2, LF - WZ), shadowMat);
    top.rotation.x = -Math.PI / 2; top.position.set(0, 0.0005, (LF + WZ) / 2); top.receiveShadow = true;
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.8), shadowMat);
    wall.position.set(0, 0.4, WZ + 0.0005); wall.receiveShadow = true;
    scene.add(top, wall);
  }
  if (!plate) {
  // tiles
  const px = hi ? 1100 : 750;
  const yellow = tileSet({ cols: 6, rows: 6, tw: 0.1, th: 0.1, colors: ['#f4b51c', '#f7bd27', '#eeac17', '#f9c535', '#f1b020'], grout: '#d8c79a', seed: 3, px });
  const blue = tileSet({ cols: 6, rows: 6, tw: 0.1, th: 0.1, colors: ['#14318f', '#1a3aa3', '#122b82', '#1e42b2', '#0f2777'], grout: '#cfd2d6', seed: 9, px });
  const tileMat = (t: ReturnType<typeof tileSet>) => new THREE.MeshPhysicalMaterial({
    map: t.map, roughnessMap: t.rough, roughness: 1, bumpMap: t.bump, bumpScale: 1.2, clearcoat: 0.6, clearcoatRoughness: 0.08, envMapIntensity: 1,
  });
  const yMat = tileMat(yellow), bMat = tileMat(blue);
  {
    const wet = dropletMaps(hi ? 512 : 384, 160, 2.5, 9, 31, 90);
    for (const t of [wet.mask, wet.normal]) t.repeat.set(2, 2);
    for (const m of [yMat, bMat]) {
      m.clearcoat = 1; m.clearcoatMap = wet.mask; m.clearcoatNormalMap = wet.normal;
      m.clearcoatNormalScale = new THREE.Vector2(1.2, 1.2); m.clearcoatRoughness = 0.05;
    }
  }

  // ledge (blue), front face drops away
  const ledge = new THREE.Mesh(worldBox(2.4, 0.6, LEDGE_FRONT - WALL_Z, 0, -0.3, (LEDGE_FRONT + WALL_Z) / 2, blue.size), bMat);
  ledge.receiveShadow = true;
  // bullnose edge
  const nose = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 2.4, 16, 1), bMat);
  nose.rotation.z = Math.PI / 2; nose.position.set(0, -0.012, LEDGE_FRONT);
  nose.receiveShadow = true;
  // wall: yellow, blue in the shower corner
  const wallY = new THREE.Mesh(worldBox(1.6, 1.8, 0.02, GLASS_X + 0.8, 0.9, WALL_Z - 0.01, yellow.size), yMat);
  const wallB = new THREE.Mesh(worldBox(1.2, 1.8, 0.02, GLASS_X - 0.6, 0.9, WALL_Z - 0.01, blue.size), bMat);
  const stripB = new THREE.Mesh(worldBox(0.1, 1.8, 0.024, GLASS_X + 0.05, 0.9, WALL_Z - 0.008, blue.size), bMat);
  for (const m of [wallY, wallB, stripB]) m.receiveShadow = true;
  // low tiled side wall far right (so the view never hits empty space)
  const sideR = new THREE.Mesh(worldBox(0.02, 1.8, 1.2, 0.95, 0.9, 0.3, yellow.size), yMat);
  sideR.receiveShadow = true;
  // shower-floor wall continuing down in front of the ledge
  const front = new THREE.Mesh(worldBox(2.4, 0.02, 1.4, 0, -0.6, 0.8, blue.size), bMat);
  scene.add(ledge, wallY, wallB, stripB, sideR, front);

  // glass shower screen with droplets
  {
    const d = dropletMaps(hi ? 512 : 384, 900, 1, 7, 21, 30);
    for (const t of [d.mask, d.normal]) t.repeat.set(3, 3);
    const glass = new THREE.Mesh(new THREE.BoxGeometry(0.008, 1.9, 0.36), new THREE.MeshPhysicalMaterial({
      color: '#e8f4f2', transparent: true, alphaMap: d.mask, opacity: 0.32, roughness: 0.05, metalness: 0,
      normalMap: d.normal, normalScale: new THREE.Vector2(0.8, 0.8), envMapIntensity: 1.6, depthWrite: false, side: THREE.DoubleSide,
    }));
    glass.position.set(GLASS_X, 0.95, WALL_Z + 0.18);
    const edge = new THREE.Mesh(new THREE.BoxGeometry(0.012, 1.9, 0.012), new THREE.MeshStandardMaterial({ color: '#d8dcdc', metalness: 1, roughness: 0.22 }));
    edge.position.set(GLASS_X, 0.95, WALL_Z + 0.36);
    scene.add(glass, edge);
  }

  // shower head + arm (chrome), high above
  {
    const chrome = new THREE.MeshStandardMaterial({ color: '#e4e6e8', metalness: 1, roughness: 0.12 });
    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.3, 16), chrome);
    arm.rotation.x = Math.PI / 2; arm.position.set(-0.08, 1.15, WALL_Z + 0.15);
    const head = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.09, 0.025, 40), chrome);
    head.position.set(-0.08, 1.13, WALL_Z + 0.3);
    scene.add(arm, head);
  }

  // speckled pot with pothos
  const potTex = speckleTexture('#ddd6c9', '#3b3a3c', 4, 512, 2200);
  const pot = new THREE.Mesh(new THREE.LatheGeometry([
    new THREE.Vector2(0.0, 0), new THREE.Vector2(0.085, 0), new THREE.Vector2(0.1, 0.03), new THREE.Vector2(0.112, 0.12),
    new THREE.Vector2(0.118, 0.2), new THREE.Vector2(0.108, 0.205), new THREE.Vector2(0.104, 0.19), new THREE.Vector2(0, 0.19),
  ], 48), new THREE.MeshStandardMaterial({ map: potTex, roughness: 0.75 }));
  const POT = new THREE.Vector3(0.5, 0, -0.08);
  pot.position.copy(POT); pot.castShadow = pot.receiveShadow = true;
  scene.add(pot);
  {
    const leafMat = new THREE.MeshStandardMaterial({ map: leafTexture(), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.45, envMapIntensity: 0.7 });
    const stemMat = new THREE.MeshStandardMaterial({ color: '#6b8f3a', roughness: 0.6 });
    const leafGeo = new THREE.PlaneGeometry(1, 1); leafGeo.translate(0, 0.5, 0);
    const vines = 7;
    for (let v = 0; v < vines; v++) {
      const pts: THREE.Vector3[] = [];
      const a = (v / vines) * Math.PI * 2 + rnd() * 0.5;
      const reach = 0.25 + rnd() * 0.45;
      const up = 0.15 + rnd() * 0.55;
      const leftward = v < 3 ? -1 : (rnd() - 0.5);
      for (let k = 0; k <= 8; k++) {
        const t = k / 8;
        pts.push(new THREE.Vector3(
          POT.x + Math.cos(a) * 0.05 + leftward * reach * t + Math.sin(t * 5 + v) * 0.02,
          0.2 + up * Math.sin(t * Math.PI * 0.85) - (v >= 5 ? t * t * 0.3 : 0),
          POT.z + Math.sin(a) * 0.05 * (1 - t) - 0.04 * t - (v < 3 ? 0.05 * t : 0),
        ));
      }
      const curve = new THREE.CatmullRomCurve3(pts);
      const stem = new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.0025, 5), stemMat);
      stem.castShadow = true; scene.add(stem);
      const nLeaves = 5 + Math.floor(rnd() * 5);
      for (let l = 0; l < nLeaves; l++) {
        const t = 0.15 + (l / nLeaves) * 0.85;
        const p = curve.getPoint(t);
        const s = 0.05 + rnd() * 0.05;
        const m = new THREE.Mesh(leafGeo, leafMat);
        m.position.copy(p);
        m.scale.set(s * 0.8, s, s);
        m.rotation.set(-0.4 - rnd() * 0.9, rnd() * Math.PI * 2, (rnd() - 0.5) * 1.6, 'YXZ');
        m.castShadow = true; m.receiveShadow = true;
        scene.add(m);
        leaves.push({ m, base: m.quaternion.clone(), ph: rnd() * 6 });
      }
    }
  }

  // soap on a stone dish
  {
    const stone = speckleTexture('#cbbba4', '#6e5f4f', 12, 256, 500);
    const dish = new THREE.Mesh(new THREE.LatheGeometry([
      new THREE.Vector2(0, 0), new THREE.Vector2(0.075, 0), new THREE.Vector2(0.09, 0.006), new THREE.Vector2(0.095, 0.02),
      new THREE.Vector2(0.088, 0.022), new THREE.Vector2(0.08, 0.01), new THREE.Vector2(0, 0.009),
    ], 48), new THREE.MeshStandardMaterial({ map: stone, roughness: 0.8 }));
    dish.position.set(0.27, 0, 0.02);
    const soap = new THREE.Mesh(new RoundedBoxGeometry(0.075, 0.035, 0.05, 3, 0.008), new THREE.MeshStandardMaterial({ map: speckleTexture('#eadcb8', '#9a6f3c', 15, 256, 700), roughness: 0.6 }));
    soap.position.set(0.27, 0.027, 0.02); soap.rotation.y = 0.2;
    for (const m of [dish, soap]) { m.castShadow = m.receiveShadow = true; }
    scene.add(dish, soap);
  }

  // folded towel at front-left
  {
    const t = towelTexture();
    const towel = new THREE.Mesh(new RoundedBoxGeometry(0.3, 0.08, 0.22, 4, 0.03), new THREE.MeshStandardMaterial({ map: t, roughness: 1, bumpMap: t, bumpScale: 2 }));
    towel.position.set(-0.52, 0.04, 0.05); towel.rotation.y = 0.12;
    towel.castShadow = towel.receiveShadow = true;
    scene.add(towel);
  }

  }
  // shower water, Weather-app style: depth-layered motion-blurred streaks that stop on whatever is
  // below them; each impact throws droplets that arc under real gravity, bounce once, and leave short trails.
  const NS = hi ? 900 : 560;
  const NPER = hi ? 5 : 4;
  const TRAIL = 3;
  const drops = new Float32Array(NS * 4);  // x, z, fall speed, phase
  const look = new Float32Array(NS * 4);   // length, alpha, width, depth layer
  for (let i = 0; i < NS; i++) {
    const r = rnd();
    let z: number;
    if (r < 0.34) { // concentrated over the bottle so the slices get hit
      drops[i * 4] = -0.1 + rnd() * 0.2; z = plate ? -0.08 + rnd() * 0.16 : -0.045 + rnd() * 0.09;
    } else if (r < 0.48) {
      drops[i * 4] = -0.32 + rnd() * 0.64; z = lerp(0.06, LF - 0.01, rnd());
    } else {
      drops[i * 4] = -0.32 + rnd() * 0.64; z = lerp(WZ + 0.03, 0.04, rnd());
    }
    drops[i * 4 + 1] = z;
    // depth layer: 0 = near the lens (big, soft, fast) … 1 = far (thin, faint)
    const layer = rnd() < 0.18 ? 0 : rnd() < 0.5 ? 0.5 : 1;
    drops[i * 4 + 2] = lerp(4.2, 3.0, layer) + rnd() * 0.8;
    drops[i * 4 + 3] = rnd();
    const near = 1 - layer;
    look[i * 4] = lerp(0.05, 0.12, near) * (0.7 + rnd() * 0.6);
    look[i * 4 + 1] = (plate ? 0.42 : 0.6) * lerp(0.55, 1.0, near) * (0.6 + rnd() * 0.4);
    look[i * 4 + 2] = lerp(0.0007, 0.0022, near * near) * (0.8 + rnd() * 0.4);
    look[i * 4 + 3] = layer;
  }
  const collide = `
    uniform vec4 uA[20]; uniform vec4 uB[20]; uniform int uN;
    float floorAt(vec2 p) {
      float f = 0.0;
      for (int i = 0; i < 20; i++) {
        if (i >= uN) break;
        vec4 a = uA[i]; vec4 b = uB[i];
        float d = length(vec2(p.x - a.x, p.y - a.w));
        float rmax = max(a.z, b.y);
        if (d < rmax) {
          float h = d <= a.z ? a.y : mix(a.y, b.x, (d - a.z) / max(1e-5, b.y - a.z));
          f = max(f, h);
        }
      }
      return f;
    }
    const float TOP = 1.1; const float SPAN = 1.3;
    float fallen(vec4 dr) { return mod(dr.w * SPAN + uTime * dr.z, SPAN); }`;
  {
    const sc = canvas(32, 256);
    const img = sc.ctx.createImageData(32, 256);
    for (let y = 0; y < 256; y++) for (let x = 0; x < 32; x++) {
      const u = (x - 15.5) / 16, v = y / 255; // v: 0 tail (top) … 1 head (bottom)
      const across = Math.exp(-u * u * 5.5);
      const along = Math.pow(v, 1.6) * (v > 0.94 ? 1.25 : 1);
      const k = (y * 32 + x) * 4;
      img.data[k] = img.data[k + 1] = img.data[k + 2] = 255; img.data[k + 3] = Math.min(255, across * along * 255);
    }
    sc.ctx.putImageData(img, 0, 0);
    const streak = toTex(sc.c, false);
    const geo = new THREE.InstancedBufferGeometry();
    const base = new THREE.PlaneGeometry(1, 1); base.translate(0, 0.5, 0);
    geo.index = base.index; geo.attributes.position = base.attributes.position; geo.attributes.uv = base.attributes.uv;
    geo.setAttribute('aDrop', new THREE.InstancedBufferAttribute(drops, 4));
    geo.setAttribute('aLook', new THREE.InstancedBufferAttribute(look, 4));
    geo.instanceCount = NS;
    const mat = new THREE.ShaderMaterial({
      uniforms: { uTime, uMap: { value: streak }, uA: rainColliders.a, uB: rainColliders.b, uN: rainColliders.n },
      vertexShader: `uniform float uTime; attribute vec4 aDrop; attribute vec4 aLook; varying vec2 vUv; varying float vA; varying float vY; varying float vF;
        ${collide}
        void main(){
          float head = TOP - fallen(aDrop);
          // slight wind slant, more for near drops
          float slant = 0.06 * (1.0 - aLook.w * 0.5);
          vec3 p = vec3(aDrop.x + (position.y * aLook.x) * slant, head + position.y * aLook.x, aDrop.y);
          // camera-facing width: billboard across the view direction
          vec3 toCam = normalize(cameraPosition - p);
          vec3 side = normalize(cross(vec3(0.0, 1.0, 0.0), toCam));
          p += side * position.x * aLook.z;
          vF = floorAt(aDrop.xy); vY = p.y; vUv = uv; vA = aLook.y;
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: `uniform sampler2D uMap; varying vec2 vUv; varying float vA; varying float vY; varying float vF;
        void main(){ if (vY < vF) discard; float a = texture2D(uMap, vUv).a * vA; gl_FragColor = vec4(vec3(0.9,0.95,1.0) * a, a); }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const rain = new THREE.Mesh(geo, mat);
    rain.frustumCulled = false;
    scene.add(rain);
  }
  {
    const NP = NS * NPER * TRAIL;
    const pos = new Float32Array(NP * 3), dd = new Float32Array(NP * 4), vv = new Float32Array(NP * 4), tr = new Float32Array(NP);
    for (let i = 0; i < NS; i++) for (let k = 0; k < NPER; k++) {
      const ang = rnd() * Math.PI * 2, out = 0.15 + rnd() * 0.45, up = 0.45 + rnd() * 0.75, size = 0.0011 + rnd() * 0.0016;
      for (let t = 0; t < TRAIL; t++) {
        const j = (i * NPER + k) * TRAIL + t;
        dd.set(drops.subarray(i * 4, i * 4 + 4), j * 4);
        vv[j * 4] = Math.cos(ang) * out; vv[j * 4 + 1] = up; vv[j * 4 + 2] = Math.sin(ang) * out * 0.7; vv[j * 4 + 3] = size * (1 - t * 0.22);
        tr[j] = t;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aDrop', new THREE.BufferAttribute(dd, 4));
    g.setAttribute('aVel', new THREE.BufferAttribute(vv, 4));
    g.setAttribute('aTrail', new THREE.BufferAttribute(tr, 1));
    const mat = new THREE.ShaderMaterial({
      uniforms: { uTime, uScale: { value: 600 }, uA: rainColliders.a, uB: rainColliders.b, uN: rainColliders.n },
      vertexShader: `uniform float uTime; uniform float uScale; attribute vec4 aDrop; attribute vec4 aVel; attribute float aTrail; varying float vA;
        ${collide}
        const float G = 9.8;
        // ballistic hop from the impact point, one damped bounce on the same surface height
        vec3 hop(vec3 v0, float t, float fl) {
          float t1 = 2.0 * v0.y / G;
          if (t < t1) return vec3(v0.x * t, v0.y * t - 0.5 * G * t * t, v0.z * t);
          vec3 v1 = vec3(v0.x * 0.55, v0.y * 0.32, v0.z * 0.55);
          float u = t - t1;
          return vec3(v0.x * t1 + v1.x * u, max(-0.2, v1.y * u - 0.5 * G * u * u), v0.z * t1 + v1.z * u);
        }
        void main(){
          float fl = floorAt(aDrop.xy);
          float s = fallen(aDrop);
          float tau = (s - (TOP - fl)) / aDrop.z - aTrail * 0.009;
          float life = 0.42;
          vA = 0.0;
          vec3 p = vec3(0.0, -10.0, 0.0);
          if (tau > 0.0 && tau < life) {
            p = vec3(aDrop.x, fl + 0.0005, aDrop.y) + hop(aVel.xyz, tau, fl);
            vA = (1.0 - tau / life) * (1.0 - aTrail * 0.3);
          }
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = vA > 0.0 ? max(1.0, aVel.w * uScale / -mv.z) : 0.0;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `varying float vA; void main(){ vec2 c = gl_PointCoord - 0.5; float r = dot(c,c); if (r > 0.25) discard;
        float rim = smoothstep(0.25, 0.05, r); float a = vA * rim * 0.95; gl_FragColor = vec4(vec3(0.93,0.97,1.0)*a, a); }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const pts = new THREE.Points(g, mat);
    pts.frustumCulled = false;
    pts.onBeforeRender = (r, _s, cam) => {
      const c = cam as THREE.PerspectiveCamera;
      const v = r.getDrawingBufferSize(new THREE.Vector2());
      const zoom = c.view && c.view.enabled ? c.view.fullHeight / c.view.height : 1;
      mat.uniforms.uScale.value = (v.y * zoom) / (2 * Math.tan(THREE.MathUtils.degToRad(c.fov / 2)));
    };
    scene.add(pts);
  }
  // soft steam
  if (!plate) {
    const { c, ctx } = canvas(128, 128);
    const gr = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(255,255,255,0.35)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = gr; ctx.fillRect(0, 0, 128, 128);
    const tex = toTex(c);
    for (let i = 0; i < 7; i++) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.6), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0.22 }));
      m.position.set(-0.3 + rnd() * 0.6, 0.2 + rnd() * 0.8, WZ + 0.05 + rnd() * 0.1);
      m.userData.ph = rnd() * 6;
      steam.push(m); scene.add(m);
    }
  }

  const q = new THREE.Quaternion(), e = new THREE.Euler();
  const update = (t: number) => {
    uTime.value = t;
    for (const l of leaves) {
      e.set(Math.sin(t * 1.3 + l.ph) * 0.03, 0, Math.sin(t * 1.7 + l.ph * 2) * 0.04);
      l.m.quaternion.copy(l.base).multiply(q.setFromEuler(e));
    }
    for (const s of steam) {
      s.position.y += 0.012 / 60;
      if (s.position.y > 1.2) s.position.y = 0.1;
      s.position.x += Math.sin(t * 0.2 + s.userData.ph) * 0.00008;
      (s.material as THREE.MeshBasicMaterial).opacity = 0.16 + Math.sin(t * 0.4 + s.userData.ph) * 0.06;
    }
  };
  return { sun, update, envMap, contact: contactObj };
}
