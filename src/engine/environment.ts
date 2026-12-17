import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mulberry32, lerp } from './rng';
import {
  canvas, toTex, concreteTextures, facadeTexture, towerTexture, palmAtlas, barkTexture,
  cloudTexture, louverTexture, grilleTexture, tileNoise,
} from './textures';

/*
 * World units are metres. The bottle stands on the concrete parapet coping of a
 * 4-storey apartment roof (coping top = y 0) on a hill street, looking south
 * (−z) across a fictional LA-style neighbourhood toward a hazy downtown skyline.
 */

export const SUN_DIR = new THREE.Vector3(-0.45, 0.62, 0.64).normalize();
const STREET_Y = -15;

type V3 = [number, number, number];

// ---------- geometry helpers ----------
class Builder {
  pos: number[] = []; nor: number[] = []; uv: number[] = []; col: number[] = []; idx: number[] = [];
  quad(p: V3[], n: V3, uvs: [number, number][], c: THREE.Color) {
    const b = this.pos.length / 3;
    for (let i = 0; i < 4; i++) {
      this.pos.push(...p[i]); this.nor.push(...n); this.uv.push(...uvs[i]); this.col.push(c.r, c.g, c.b);
    }
    this.idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

/** Four walls with facade UVs (12 m × 3.2 m tile). */
function addWalls(b: Builder, x0: number, x1: number, z0: number, z1: number, y0: number, y1: number, c: THREE.Color, uOff = 0) {
  const fu = 12, fv = 3.2;
  const v0 = 0, v1 = (y1 - y0) / fv;
  // south (−z)
  b.quad([[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]], [0, 0, -1], [[uOff, v0], [uOff + (x1 - x0) / fu, v0], [uOff + (x1 - x0) / fu, v1], [uOff, v1]], c);
  // north (+z)
  b.quad([[x1, y0, z1], [x0, y0, z1], [x0, y1, z1], [x1, y1, z1]], [0, 0, 1], [[uOff, v0], [uOff + (x1 - x0) / fu, v0], [uOff + (x1 - x0) / fu, v1], [uOff, v1]], c);
  // east (+x)
  b.quad([[x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0]], [1, 0, 0], [[uOff, v0], [uOff + (z1 - z0) / fu, v0], [uOff + (z1 - z0) / fu, v1], [uOff, v1]], c);
  // west (−x)
  b.quad([[x0, y0, z1], [x0, y0, z0], [x0, y1, z0], [x0, y1, z1]], [-1, 0, 0], [[uOff, v0], [uOff + (z1 - z0) / fu, v0], [uOff + (z1 - z0) / fu, v1], [uOff, v1]], c);
}
function addTop(b: Builder, x0: number, x1: number, z0: number, z1: number, y: number, c: THREE.Color, t = 10) {
  b.quad([[x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0]], [0, 1, 0], [[x0 / t, z1 / t], [x1 / t, z1 / t], [x1 / t, z0 / t], [x0 / t, z0 / t]], c);
}

/** Box geometry whose UVs are in world metres / tile. */
function worldBox(w: number, h: number, d: number, cx: number, cy: number, cz: number, tile: number) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(cx, cy, cz);
  const p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i));
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    if (ay > 0.5) uv.setXY(i, x / tile, z / tile);
    else if (ax > 0.5) uv.setXY(i, z / tile, y / tile);
    else uv.setXY(i, x / tile, y / tile);
  }
  return g;
}

function hull(pts: [number, number][]) {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: [number, number][] = [], up: [number, number][] = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of p.reverse()) { while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

const shadowOff = (h: number): [number, number] => [(-SUN_DIR.x / SUN_DIR.y) * h, (-SUN_DIR.z / SUN_DIR.y) * h];

/** Paints baked sun shadows into a top-down canvas with an (x,z)→(px,py) mapping. */
class ShadowPainter {
  ctx: CanvasRenderingContext2D;
  constructor(public c: HTMLCanvasElement, public map: (x: number, z: number) => [number, number]) {
    this.ctx = c.getContext('2d')!;
    this.ctx.fillStyle = '#ffffff';
    this.ctx.fillRect(0, 0, c.width, c.height);
    this.ctx.fillStyle = 'rgb(128,136,160)';
  }
  poly(pts: [number, number][]) {
    const h = hull(pts);
    this.ctx.beginPath();
    h.forEach(([x, z], i) => { const [px, py] = this.map(x, z); i ? this.ctx.lineTo(px, py) : this.ctx.moveTo(px, py); });
    this.ctx.closePath(); this.ctx.fill();
  }
  box(x0: number, x1: number, z0: number, z1: number, h: number) {
    const [dx, dz] = shadowOff(h);
    const pts: [number, number][] = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
    this.poly(pts.concat(pts.map(([x, z]) => [x + dx, z + dz] as [number, number])));
  }
  disc(x: number, z: number, r: number, hLow: number, hHigh: number) {
    const pts: [number, number][] = [];
    for (const h of [hLow, hHigh]) {
      const [dx, dz] = shadowOff(h);
      for (let i = 0; i < 16; i++) pts.push([x + dx + Math.cos(i * 0.39) * r, z + dz + Math.sin(i * 0.39) * r]);
    }
    this.poly(pts);
  }
  blob(x: number, z: number, r: number, h: number, alpha = 1) {
    const [dx, dz] = shadowOff(h);
    const [px, py] = this.map(x + dx, z + dz);
    const [qx] = this.map(x + dx + r, z);
    this.ctx.globalAlpha = alpha;
    this.ctx.beginPath(); this.ctx.ellipse(px, py, Math.abs(qx - px), Math.abs(qx - px) * 0.9, 0, 0, 7); this.ctx.fill();
    this.ctx.globalAlpha = 1;
  }
  line(x: number, z: number, h0: number, h1: number, w: number) {
    const [ax, az] = shadowOff(h0), [bx, bz] = shadowOff(h1);
    const [p0x, p0y] = this.map(x + ax, z + az), [p1x, p1y] = this.map(x + bx, z + bz);
    this.ctx.strokeStyle = this.ctx.fillStyle as string;
    this.ctx.lineWidth = w;
    this.ctx.beginPath(); this.ctx.moveTo(p0x, p0y); this.ctx.lineTo(p1x, p1y); this.ctx.stroke();
  }
}

// ---------- materials with custom shader bits ----------
function windMaterial(params: THREE.MeshStandardMaterialParameters, uniforms: { uTime: { value: number } }) {
  const m = new THREE.MeshStandardMaterial(params);
  m.onBeforeCompile = (s) => {
    s.uniforms.uTime = uniforms.uTime;
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;\nattribute vec4 aWind;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        float hh = clamp((position.y - aWind.x) / aWind.y, 0.0, 1.25);
        float sw = sin(uTime * 0.71 + aWind.z) * 0.6 + sin(uTime * 1.63 + aWind.z * 1.7) * 0.4;
        float amp = hh * hh * aWind.y * 0.016;
        transformed.x += amp * (0.55 + 0.45 * sw);
        transformed.z += amp * 0.3 * sin(uTime * 0.93 + aWind.z * 2.1);
        float fl = aWind.w;
        transformed.y += fl * 0.16 * sin(uTime * 2.4 + aWind.z * 3.0 + position.x * 0.9 + position.z * 0.7);
        transformed.x += fl * 0.12 * sin(uTime * 3.1 + position.y * 1.3 + aWind.z);`);
  };
  m.customProgramCacheKey = () => 'wind';
  return m;
}

/** Concrete with a second, finer detail octave + optional large-scale world-space overlay. */
function concreteMaterial(tex: { map: THREE.Texture; bump: THREE.Texture }, tint: string, overlay?: { tex: THREE.Texture; rect: THREE.Vector4 }) {
  const m = new THREE.MeshStandardMaterial({ color: tint, map: tex.map, bumpMap: tex.bump, bumpScale: 1.2, roughness: 0.93, metalness: 0 });
  m.onBeforeCompile = (s) => {
    if (overlay) { s.uniforms.uOver = { value: overlay.tex }; s.uniforms.uRect = { value: overlay.rect }; }
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWp;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWp = (modelMatrix * vec4(transformed,1.0)).xyz;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vWp;\n${overlay ? 'uniform sampler2D uOver; uniform vec4 uRect;' : ''}`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        float dt = texture2D(map, vMapUv * 5.31 + vec2(0.37, 0.71)).g;
        diffuseColor.rgb *= mix(0.86, 1.14, dt);
        ${overlay ? 'vec2 ouv = (vWp.xz - uRect.xy) / uRect.zw; diffuseColor.rgb *= texture2D(uOver, ouv).rgb;' : ''}`);
  };
  m.customProgramCacheKey = () => 'concrete' + (overlay ? 'o' : '');
  return m;
}

export interface Environment {
  sun: THREE.DirectionalLight;
  update(t: number, dt: number): void;
  envMap: THREE.Texture;
  /** Contact shadow under the bottle (plate mode), hidden while the bottle is. */
  contact?: THREE.Object3D;
}

export function buildEnvironment(scene: THREE.Scene, renderer: THREE.WebGLRenderer, quality: 'high' | 'low'): Environment {
  const rnd = mulberry32(1234);
  const windU = { uTime: { value: 0 } };

  // ---------- sky, fog, light ----------
  const HOR = new THREE.Color('#bcd5ea').multiplyScalar(2.0);
  const ZEN = new THREE.Color('#1b5ccc').multiplyScalar(1.9);
  const skyMat = () => new THREE.ShaderMaterial({
    uniforms: { zen: { value: ZEN }, hor: { value: HOR }, sunDir: { value: SUN_DIR }, sunCol: { value: new THREE.Color('#fff1da').multiplyScalar(2.2) } },
    vertexShader: 'varying vec3 vDir; void main(){ vDir = position; vec4 p = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position = p.xyww; }',
    fragmentShader: `#include <common>
      uniform vec3 zen; uniform vec3 hor; uniform vec3 sunDir; uniform vec3 sunCol; varying vec3 vDir;
      void main(){
        vec3 d = normalize(vDir);
        float h = d.y;
        vec3 c = mix(hor, zen, pow(clamp(h, 0.0, 1.0), 0.36));
        c = mix(c, hor * 0.92, smoothstep(0.0, -0.08, h));
        float s = max(dot(d, sunDir), 0.0);
        c += sunCol * (pow(s, 5.0) * 0.28 + pow(s, 64.0) * 0.6 + pow(s, 1800.0) * 40.0);
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    side: THREE.BackSide, depthWrite: false, fog: false,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(20000, 48, 24), skyMat());
  sky.frustumCulled = false; sky.renderOrder = -1;
  scene.add(sky);
  scene.fog = new THREE.FogExp2(HOR.clone(), 0.00019);

  const envScene = new THREE.Scene();
  envScene.add(new THREE.Mesh(new THREE.SphereGeometry(60, 32, 16), skyMat()));
  const envGround = new THREE.Mesh(new THREE.CircleGeometry(80, 32), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.32, 0.29, 0.25) }));
  envGround.rotation.x = -Math.PI / 2; envGround.position.y = -2;
  envScene.add(envGround);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envMap = pmrem.fromScene(envScene, 0.02, 0.1, 100).texture;
  scene.environment = envMap;
  scene.environmentIntensity = 0.8;
  pmrem.dispose();

  const sun = new THREE.DirectionalLight('#ffe6c8', 4.3);
  sun.position.copy(SUN_DIR).multiplyScalar(4);
  sun.target.position.set(0, 0.05, 0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(quality === 'high' ? 2048 : 1024, quality === 'high' ? 2048 : 1024);
  const sc = sun.shadow.camera;
  sc.left = -0.42; sc.right = 0.42; sc.top = 0.42; sc.bottom = -0.42; sc.near = 1; sc.far = 8;
  sun.shadow.bias = -0.00015;
  sun.shadow.normalBias = 0.0006;
  sun.shadow.radius = 3;
  scene.add(sun, sun.target);
  scene.add(new THREE.HemisphereLight('#e6ecf2', '#9a8566', 0.4));

  // ---------- our roof ----------
  const concTex = concreteTextures(quality === 'high' ? 1024 : 512, 11);
  const copingMat = concreteMaterial(concTex, '#ebdfca');
  const coping = new THREE.Mesh(worldBox(22.4, 0.07, 0.4, 0, -0.035, 0.04, 1.05), copingMat);
  coping.receiveShadow = true; coping.castShadow = true;
  scene.add(coping);
  const parapet = new THREE.Mesh(
    mergeGeometries([
      worldBox(22, 0.95, 0.32, 0, -0.545, 0.04, 1.05),
      worldBox(0.32, 1.0, 22, -11.0, -0.5, 11.2, 1.05),
      worldBox(0.32, 1.0, 22, 11.0, -0.5, 11.2, 1.05),
    ]),
    concreteMaterial(concTex, '#d6cab5'),
  );
  scene.add(parapet);

  // deck with baked equipment shadows + stains in a large overlay
  const deckRect = new THREE.Vector4(-11, 0.2, 22, 22);
  const dc = canvas(1024, 1024);
  const deckShadow = new ShadowPainter(dc.c, (x, z) => [((x - deckRect.x) / deckRect.z) * 1024, ((z - deckRect.y) / deckRect.w) * 1024]);
  const overlayC = canvas(1024, 1024);
  {
    const o = overlayC.ctx;
    const n = tileNoise(256, 77, [3, 8, 20], [1, 0.7, 0.4]);
    const img = o.createImageData(256, 256);
    for (let i = 0; i < 256 * 256; i++) {
      const v = 0.86 + n[i] * 0.2;
      img.data[i * 4] = 255 * v; img.data[i * 4 + 1] = 252 * v; img.data[i * 4 + 2] = 246 * v; img.data[i * 4 + 3] = 255;
    }
    const tmp = canvas(256, 256); tmp.ctx.putImageData(img, 0, 0);
    o.drawImage(tmp.c, 0, 0, 1024, 1024);
    // expansion joints
    o.strokeStyle = 'rgba(60,55,50,0.55)'; o.lineWidth = 2.5;
    for (let k = 1; k < 8; k++) { o.beginPath(); o.moveTo(k * 128, 0); o.lineTo(k * 128, 1024); o.stroke(); o.beginPath(); o.moveTo(0, k * 128); o.lineTo(1024, k * 128); o.stroke(); }
    // tar patches & drain stains
    for (let i = 0; i < 18; i++) {
      const x = rnd() * 1024, y = rnd() * 1024, r = 20 + rnd() * 90;
      const g = o.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `rgba(80,70,60,${0.15 + rnd() * 0.25})`); g.addColorStop(1, 'rgba(80,70,60,0)');
      o.fillStyle = g; o.fillRect(x - r, y - r, r * 2, r * 2);
    }
  }
  const deckObjects = new THREE.Group();
  scene.add(deckObjects);
  const painted = new THREE.MeshStandardMaterial({ color: '#cfc9bb', roughness: 0.55, metalness: 0.35 });
  const galv = new THREE.MeshStandardMaterial({ color: '#b9bdbf', roughness: 0.42, metalness: 0.85 });
  const darkMetal = new THREE.MeshStandardMaterial({ color: '#3b3d3f', roughness: 0.6, metalness: 0.5 });
  const louver = louverTexture();
  const louverMat = new THREE.MeshStandardMaterial({ map: louver, roughness: 0.6, metalness: 0.3 });
  const grilleMat = new THREE.MeshStandardMaterial({ map: grilleTexture(), roughness: 0.5, metalness: 0.6 });
  const DY = -1;
  const hvac = (x: number, z: number, w: number, h: number, d: number) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), [louverMat, louverMat, painted, painted, louverMat, louverMat]);
    m.position.set(x, DY + h / 2 + 0.08, z);
    const curb = new THREE.Mesh(new THREE.BoxGeometry(w + 0.1, 0.08, d + 0.1), darkMetal);
    curb.position.set(x, DY + 0.04, z);
    const fan = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.22, w * 0.22, 0.14, 32), [painted, grilleMat, painted]);
    fan.position.set(x + w * 0.18, DY + h + 0.15, z);
    deckObjects.add(m, curb, fan);
    deckShadow.box(x - w / 2, x + w / 2, z - d / 2, z + d / 2, h + 0.15);
  };
  hvac(-2.7, 2.1, 1.9, 1.1, 1.25);
  hvac(3.8, 4.4, 1.4, 0.9, 1.0);
  hvac(-6.5, 7.5, 1.6, 1.0, 1.1);
  const mushroom = (x: number, z: number, s: number) => {
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.26 * s, 0.3 * s, 0.4 * s, 24), galv);
    base.position.set(x, DY + 0.2 * s, z);
    const hood = new THREE.Mesh(new THREE.SphereGeometry(0.44 * s, 24, 10, 0, Math.PI * 2, 0, Math.PI / 2), galv);
    hood.scale.y = 0.55; hood.position.set(x, DY + 0.46 * s, z);
    deckObjects.add(base, hood);
    deckShadow.disc(x, z, 0.42 * s, 0, 0.6 * s);
  };
  mushroom(1.7, 1.4, 1);
  mushroom(6.2, 2.2, 0.8);
  mushroom(-4.4, 4.2, 0.9);
  const pipe = (x: number, z: number, r: number, h: number) => {
    const p = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 16), darkMetal);
    p.position.set(x, DY + h / 2, z);
    const cap = new THREE.Mesh(new THREE.ConeGeometry(r * 2.2, r * 1.6, 16), darkMetal);
    cap.position.set(x, DY + h + r * 0.9, z);
    deckObjects.add(p, cap);
    deckShadow.disc(x, z, r, 0, h);
  };
  pipe(0.6, 0.95, 0.05, 0.65); pipe(-0.95, 1.4, 0.065, 0.5); pipe(2.9, 0.9, 0.04, 0.8); pipe(-8.5, 3, 0.05, 0.6);
  // conduit along the deck
  const conduit = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 16, 8), galv);
  conduit.rotation.z = Math.PI / 2; conduit.position.set(-1, DY + 0.08, 0.55);
  deckObjects.add(conduit);
  deckShadow.box(-9, 7, 0.52, 0.58, 0.1);
  // roof hatch
  const hatch = new THREE.Mesh(new RoundedBoxGeometry(1.0, 0.5, 1.0, 2, 0.04), painted);
  hatch.position.set(-1.2, DY + 0.25, 7.5);
  deckObjects.add(hatch);
  deckShadow.box(-1.7, -0.7, 7, 8, 0.5);
  // satellite dish on the coping
  {
    const dish = new THREE.Group();
    const bowl = new THREE.Mesh(new THREE.SphereGeometry(0.34, 32, 8, 0, Math.PI * 2, 0, 0.62), new THREE.MeshStandardMaterial({ color: '#e9e8e4', roughness: 0.5, side: THREE.DoubleSide }));
    bowl.rotation.x = -Math.PI / 2 - 0.5;
    bowl.position.set(0, 0.55, 0);
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.55, 8), darkMetal);
    mast.position.y = 0.27;
    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.42, 6), darkMetal);
    arm.position.set(0, 0.45, -0.22); arm.rotation.x = 1.2;
    const lnb = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.08), darkMetal);
    lnb.position.set(0, 0.36, -0.4);
    dish.add(bowl, mast, arm, lnb);
    dish.position.set(-4.2, 0, 0.06);
    dish.rotation.y = 0.5;
    dish.traverse((o) => { (o as THREE.Mesh).castShadow = true; });
    scene.add(dish);
  }
  // neighbour building (taller, left) casts onto deck
  deckShadow.box(-40, -11.3, -1, 30, 3.5);
  // parapets cast onto deck (left/right side walls)
  deckShadow.box(-11.2, -10.85, 0.2, 22, 1.0);
  deckShadow.box(10.85, 11.2, 0.2, 22, 1.0);
  {
    const o = overlayC.ctx;
    o.globalCompositeOperation = 'multiply';
    o.filter = 'blur(2px)';
    o.drawImage(dc.c, 0, 0);
    o.filter = 'none';
    o.globalCompositeOperation = 'source-over';
  }
  const overlayTex = toTex(overlayC.c);
  overlayTex.flipY = false;
  const deckMat = concreteMaterial(concTex, '#d4c8b2', { tex: overlayTex, rect: deckRect });
  const deck = new THREE.Mesh(worldBox(22, 0.2, 22, 0, DY - 0.1, 11.2, 1.4), deckMat);
  scene.add(deck);

  // ---------- city ----------
  const facadeStyles = (['stucco', 'ribbon', 'balcony'] as const).map((s, i) => facadeTexture(s, 40 + i));
  const builders = facadeStyles.map(() => new Builder());
  const roofB = new Builder();
  const towerB = [new Builder(), new Builder()];
  const palette = ['#efe4cf', '#f4efe6', '#e3cdb0', '#d7c4a6', '#e9d3c0', '#c4cdb8', '#f2f1ec', '#dcbda4', '#b8c3cb', '#e7d9b8', '#cfa98a'].map((c) => new THREE.Color(c));
  const roofCol = new THREE.Color('#bdb7ad');

  // ground canvas (near zone)
  const GW = quality === 'high' ? 2048 : 1024;
  const GX0 = -512, GZN = 20, GSIZE = 1024; // covers x∈[-512,512], z∈[-1004,20]
  const gmap = (x: number, z: number): [number, number] => [((x - GX0) / GSIZE) * GW, ((GZN - z) / GSIZE) * GW];
  const gc = canvas(GW, GW);
  const g = gc.ctx;
  const gs = canvas(GW, GW);
  const groundShadow = new ShadowPainter(gs.c, gmap);
  const m2p = GW / GSIZE;

  // base dirt/yard
  g.fillStyle = '#8f8a7c'; g.fillRect(0, 0, GW, GW);
  for (let i = 0; i < 2500; i++) {
    const x = rnd() * GW, y = rnd() * GW, r = 4 + rnd() * 30;
    g.fillStyle = rnd() < 0.5 ? `rgba(105,112,78,${0.2 + rnd() * 0.3})` : `rgba(160,150,130,${0.15 + rnd() * 0.25})`;
    g.beginPath(); g.arc(x, y, r * m2p * 0.5, 0, 7); g.fill();
  }
  const Z_STREETS: number[] = []; for (let k = 0; k < 10; k++) Z_STREETS.push(-10.6 - k * 100);
  const X_AVES = [-494, -374, -254, -134, -14, 106, 226, 346, 466];
  const rectW = (x0: number, z0: number, x1: number, z1: number, col: string) => {
    const [a, b] = gmap(x0, z1), [c, d] = gmap(x1, z0);
    g.fillStyle = col; g.fillRect(a, b, c - a, d - b);
  };
  // sidewalks then roads
  for (const z of Z_STREETS) rectW(-520, z - 9, 520, z + 9, '#b7b1a5');
  for (const x of X_AVES) rectW(x - (x === -14 ? 11 : 9), -1010, x + (x === -14 ? 11 : 9), 20, '#b7b1a5');
  for (const z of Z_STREETS) rectW(-520, z - 6, 520, z + 6, '#3c3d3f');
  for (const x of X_AVES) { const hw = x === -14 ? 8 : 6; rectW(x - hw, -1010, x + hw, 20, '#3c3d3f'); }
  // markings
  g.fillStyle = 'rgba(240,240,232,0.75)';
  for (const z of Z_STREETS) for (let x = -520; x < 520; x += 9) rectW(x, z - 0.07, x + 4, z + 0.07, 'rgba(235,235,225,0.7)');
  for (const x of X_AVES) {
    if (x === -14) { rectW(x - 0.35, -1010, x - 0.15, 20, '#d9b53a'); rectW(x + 0.15, -1010, x + 0.35, 20, '#d9b53a'); }
    else for (let z = 20; z > -1010; z -= 9) rectW(x - 0.07, z - 4, x + 0.07, z, 'rgba(235,235,225,0.7)');
  }
  for (const z of Z_STREETS) for (const x of X_AVES) { // crosswalks
    const hw = x === -14 ? 8 : 6;
    for (let s = -hw; s < hw; s += 1.2) { rectW(x + s, z + 6.5, x + s + 0.6, z + 9, 'rgba(240,240,232,0.8)'); rectW(x + s, z - 9, x + s + 0.6, z - 6.5, 'rgba(240,240,232,0.8)'); }
  }

  // buildings
  const trees: { x: number; z: number; r: number; h: number }[] = [];
  const palms: { x: number; z: number; h: number }[] = [];
  const addBuilding = (x0: number, x1: number, z0: number, z1: number, h: number, styleIdx: number, col: THREE.Color) => {
    addWalls(builders[styleIdx], x0, x1, z0, z1, STREET_Y, STREET_Y + h, col, rnd());
    addTop(roofB, x0, x1, z0, z1, STREET_Y + h, roofCol.clone().multiplyScalar(0.92 + rnd() * 0.12));
    // parapet lip
    addWalls(roofB, x0, x1, z0, z1, STREET_Y + h, STREET_Y + h + 0.5, col.clone().multiplyScalar(0.95));
    if (rnd() < 0.6 && x1 - x0 > 8) { // rooftop units
      const ux = lerp(x0 + 2, x1 - 4, rnd()), uz = lerp(z0 + 2, z1 - 4, rnd());
      addWalls(roofB, ux, ux + 1.8, uz, uz + 1.2, STREET_Y + h, STREET_Y + h + 1.1, new THREE.Color('#c8c4bb'));
      addTop(roofB, ux, ux + 1.8, uz, uz + 1.2, STREET_Y + h + 1.1, new THREE.Color('#d6d2ca'));
    }
    groundShadow.box(x0, x1, z0, z1, h);
  };
  for (let si = 0; si < Z_STREETS.length - 1; si++) {
    const zTop = Z_STREETS[si] - 9, zBot = Z_STREETS[si + 1] + 9;
    for (let ai = 0; ai < X_AVES.length - 1; ai++) {
      const xL = X_AVES[ai] + (X_AVES[ai] === -14 ? 11 : 9), xR = X_AVES[ai + 1] - (X_AVES[ai + 1] === -14 ? 11 : 9);
      const near = si < 3 && Math.abs((xL + xR) / 2) < 200;
      for (const row of [0, 1]) {
        let x = xL + 1;
        const depth = (zTop - zBot) / 2;
        while (x < xR - 8) {
          const w = Math.min(xR - 1 - x, 13 + rnd() * 14);
          const r = rnd();
          const fz0 = row === 0 ? zTop - 3 - (8 + rnd() * (depth - 14)) : zBot + 3;
          const fz1 = row === 0 ? zTop - 3 : zBot + 3 + (8 + rnd() * (depth - 14));
          if (r < 0.12) { // parking lot
            rectW(x, fz0, x + w - 2, fz1, '#4a4a4b');
            for (let s = x + 1; s < x + w - 3; s += 2.7) rectW(s, fz0 + 1, s + 0.12, fz0 + 5.5, 'rgba(230,230,220,0.8)');
          } else if (r < 0.2) { // yard with trees
            for (let k = 0; k < 3; k++) trees.push({ x: x + rnd() * w, z: lerp(fz0, fz1, rnd()), r: 2.5 + rnd() * 2.5, h: 5 + rnd() * 6 });
            if (rnd() < 0.5) palms.push({ x: x + rnd() * w, z: lerp(fz0, fz1, rnd()), h: 14 + rnd() * 10 });
          } else {
            const floors = near ? 1 + Math.floor(rnd() * 3.2) : 1 + Math.floor(rnd() * rnd() * 5);
            const h = floors * 3.2 + 0.4;
            const style = floors === 1 ? 0 : Math.floor(rnd() * 3);
            addBuilding(x + 1, x + w - 1, fz0, fz1, h, style, palette[Math.floor(rnd() * palette.length)]);
            rectW(x + 1, fz0 - 1, x + w - 1, fz1 + 1, '#a9a396');
            if (rnd() < 0.55) trees.push({ x: x + rnd() * w, z: row === 0 ? zTop - 1.5 : zBot + 1.5, r: 2 + rnd() * 2, h: 4 + rnd() * 5 });
          }
          x += w;
        }
      }
    }
  }
  // neighbours of our building
  addWalls(builders[0], -40, -11.3, -0.5, 30, STREET_Y, 2.5, palette[2], 0.3);
  addTop(roofB, -40, -11.3, -0.5, 30, 2.5, roofCol);
  addWalls(roofB, -40, -11.3, -0.5, 30, 2.5, 3.1, palette[2]);
  addWalls(builders[2], 11.3, 40, -0.3, 30, STREET_Y, -4.2, palette[0], 0.6);
  addTop(roofB, 11.3, 40, -0.3, 30, -4.2, roofCol);
  addWalls(roofB, 11.3, 40, -0.3, 30, -4.2, -3.6, palette[0]);
  // our facade below the parapet
  addWalls(builders[1], -11.2, 11.2, -0.12, 22, STREET_Y, -1, palette[5], 0.1);
  groundShadow.box(-40, 40, -0.5, 30, 16);

  // palm-lined avenue + street palms
  for (let z = -26; z > -950; z -= 16) { palms.push({ x: -14 - 9.6, z, h: 21 + rnd() * 6 }); palms.push({ x: -14 + 9.6, z: z - 8, h: 21 + rnd() * 6 }); }
  for (let x = -130; x < 130; x += 17 + rnd() * 6) if (Math.abs(x + 14) > 12) palms.push({ x, z: -18 - rnd() * 0.8, h: 20 + rnd() * 7 });
  palms.push({ x: 2.4, z: -19, h: 24 });
  palms.push({ x: -7.5, z: -2.4, h: 22 }, { x: 8.2, z: -2.6, h: 25 });
  for (let i = 0; i < 25; i++) palms.push({ x: (rnd() - 0.5) * 900, z: -60 - rnd() * 500, h: 18 + rnd() * 10 });

  // mid-distance fill (fogged)
  for (let i = 0; i < (quality === 'high' ? 700 : 400); i++) {
    const x = (rnd() - 0.5) * 2400, z = -1010 - rnd() * 1300;
    const w = 10 + rnd() * 22, d = 10 + rnd() * 22, h = 4 + rnd() * rnd() * 22;
    const s = Math.floor(rnd() * 3);
    addWalls(builders[s], x, x + w, z, z + d, STREET_Y - 2, STREET_Y + h, palette[Math.floor(rnd() * palette.length)], rnd());
    addTop(roofB, x, x + w, z, z + d, STREET_Y + h, roofCol);
  }
  // downtown towers
  for (let i = 0; i < 34; i++) {
    const cx = (rnd() - 0.5) * 900 + (rnd() - 0.5) * 300, cz = -2350 - rnd() * 650;
    const w = 22 + rnd() * 30, d = 22 + rnd() * 30;
    const h = 60 + rnd() * rnd() * 260 + (Math.abs(cx) < 250 ? 60 : 0);
    const kind = rnd() < 0.7 ? 0 : 1;
    const col = new THREE.Color().setHSL(0.55 + rnd() * 0.08, 0.12 + rnd() * 0.18, 0.45 + rnd() * 0.3);
    const tiers = rnd() < 0.4 ? 2 : 1;
    let y0 = STREET_Y, ww = w, dd = d;
    for (let t = 0; t < tiers; t++) {
      const th = t === tiers - 1 ? h - (y0 - STREET_Y) : h * 0.6;
      addWalls(towerB[kind], cx - ww / 2, cx + ww / 2, cz - dd / 2, cz + dd / 2, y0, y0 + th, kind ? new THREE.Color('#f0ece4') : col, rnd());
      addTop(roofB, cx - ww / 2, cx + ww / 2, cz - dd / 2, cz + dd / 2, y0 + th, roofCol);
      y0 += th; ww *= 0.72; dd *= 0.72;
    }
  }

  const wallMeshes = builders.map((b, i) => {
    const m = new THREE.Mesh(b.geometry(), new THREE.MeshStandardMaterial({
      map: facadeStyles[i].map, roughnessMap: facadeStyles[i].rough, roughness: 1, metalness: 0, vertexColors: true, envMapIntensity: 1.1,
    }));
    return m;
  });
  const towerTex = [towerTexture('glass', 5), towerTexture('stone', 6)];
  // tower UVs: rescale (walls used 12 × 3.2 tile → towers want 12 × 24)
  for (const tb of towerB) for (let i = 1; i < tb.uv.length; i += 2) tb.uv[i] *= 3.2 / 24;
  const towerMeshes = towerB.map((b, i) => new THREE.Mesh(b.geometry(), new THREE.MeshStandardMaterial({
    map: towerTex[i].map, roughnessMap: towerTex[i].rough, roughness: 1, metalness: i === 0 ? 0.35 : 0, vertexColors: true,
  })));
  const roofConc = concreteTextures(256, 99);
  const roofMesh = new THREE.Mesh(roofB.geometry(), new THREE.MeshStandardMaterial({ map: roofConc.map, roughness: 0.9, vertexColors: true }));
  scene.add(...wallMeshes, ...towerMeshes, roofMesh);

  // trees (instanced)
  {
    const geo = new THREE.IcosahedronGeometry(1, 2);
    const p = geo.attributes.position;
    const tr = mulberry32(5);
    for (let i = 0; i < p.count; i++) { const s = 0.85 + tr() * 0.3; p.setXYZ(i, p.getX(i) * s, p.getY(i) * s * 0.8, p.getZ(i) * s); }
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ color: '#56653a', roughness: 0.95 });
    const inst = new THREE.InstancedMesh(geo, mat, trees.length);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), c = new THREE.Color();
    trees.forEach((t, i) => {
      m4.compose(new THREE.Vector3(t.x, STREET_Y + t.h - t.r * 0.6, t.z), q, new THREE.Vector3(t.r, t.r, t.r));
      inst.setMatrixAt(i, m4);
      inst.setColorAt(i, c.setHSL(0.2 + rnd() * 0.08, 0.25 + rnd() * 0.15, 0.25 + rnd() * 0.12));
      groundShadow.blob(t.x, t.z, t.r, t.h - t.r * 0.6);
    });
    scene.add(inst);
  }

  // palms (merged; wind in vertex shader)
  {
    const tPos: number[] = [], tNor: number[] = [], tUv: number[] = [], tW: number[] = [], tIdx: number[] = [];
    const fPos: number[] = [], fNor: number[] = [], fUv: number[] = [], fW: number[] = [], fIdx: number[] = [];
    const pr = mulberry32(77);
    for (const p of palms) {
      const H = p.h, yb = STREET_Y, phase = pr() * 6.28;
      const la = pr() * 6.28, lean = 0.4 + pr() * 1.2;
      const RAD = 8, RINGS = 12;
      const tb = tPos.length / 3;
      const offs = (t: number): [number, number] => [Math.cos(la) * lean * t * t, Math.sin(la) * lean * t * t];
      for (let k = 0; k < RINGS; k++) {
        const t = k / (RINGS - 1);
        const r = t < 0.06 ? lerp(0.5, 0.33, t / 0.06) : lerp(0.33, 0.21, (t - 0.06) / 0.94);
        const [ox, oz] = offs(t);
        for (let j = 0; j <= RAD; j++) {
          const a = (j / RAD) * Math.PI * 2;
          tPos.push(p.x + ox + Math.cos(a) * r, yb + t * H, p.z + oz + Math.sin(a) * r);
          tNor.push(Math.cos(a), 0, Math.sin(a));
          tUv.push(j / RAD, t * H);
          tW.push(yb, H, phase, 0);
        }
      }
      for (let k = 0; k < RINGS - 1; k++) for (let j = 0; j < RAD; j++) {
        const a = tb + k * (RAD + 1) + j, b = a + 1, c = a + RAD + 1, d = c + 1;
        tIdx.push(a, c, b, b, c, d);
      }
      const [tx, tz] = offs(1);
      const C = new THREE.Vector3(p.x + tx, yb + H, p.z + tz);
      const quadF = (v: THREE.Vector3[], uv: [number, number][], n: THREE.Vector3, flex: number[]) => {
        const b = fPos.length / 3;
        v.forEach((q, i) => { fPos.push(q.x, q.y, q.z); fNor.push(n.x, n.y, n.z); fUv.push(...uv[i]); fW.push(yb, H, phase, flex[i]); });
        fIdx.push(b, b + 1, b + 2, b, b + 2, b + 3);
      };
      // skirt of dead fronds
      for (let s = 0; s < 8; s++) {
        const a0 = (s / 8) * Math.PI * 2, a1 = ((s + 1) / 8) * Math.PI * 2;
        const rt = 0.42, rb2 = 0.62, top = C.y - 0.15, bot = C.y - 1.4 - pr() * 0.6;
        const P = [
          new THREE.Vector3(C.x + Math.cos(a0) * rb2, bot, C.z + Math.sin(a0) * rb2),
          new THREE.Vector3(C.x + Math.cos(a1) * rb2, bot, C.z + Math.sin(a1) * rb2),
          new THREE.Vector3(C.x + Math.cos(a1) * rt, top, C.z + Math.sin(a1) * rt),
          new THREE.Vector3(C.x + Math.cos(a0) * rt, top, C.z + Math.sin(a0) * rt),
        ];
        const am = (a0 + a1) / 2;
        quadF(P, [[0.52, 0.02], [0.98, 0.02], [0.98, 0.98], [0.52, 0.98]], new THREE.Vector3(Math.cos(am), 0.2, Math.sin(am)).normalize(), [0.15, 0.15, 0.05, 0.05]);
      }
      // fan fronds
      const NF = 26;
      for (let f = 0; f < NF; f++) {
        const az = f * 2.39996 + pr() * 0.3;
        const el = lerp(1.05, -0.7, (f % 9) / 8) + (pr() - 0.5) * 0.25;
        const dir = new THREE.Vector3(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el));
        const pl = 1.0 + pr() * 0.5;
        const P = C.clone().addScaledVector(dir, pl);
        const lat = new THREE.Vector3(-Math.sin(az), 0, Math.cos(az));
        const dir2 = dir.clone().add(new THREE.Vector3(0, -0.35, 0)).normalize();
        const size = 1.5 + pr() * 0.5;
        const T = P.clone().addScaledVector(dir2, size);
        const n = new THREE.Vector3().crossVectors(lat, dir2).normalize();
        quadF(
          [P.clone().addScaledVector(lat, -size * 0.5), P.clone().addScaledVector(lat, size * 0.5), T.clone().addScaledVector(lat, size * 0.5), T.clone().addScaledVector(lat, -size * 0.5)],
          [[0.03, 0.08], [0.47, 0.08], [0.47, 0.97], [0.03, 0.97]], n, [0.45, 0.45, 1, 1],
        );
        // petiole
        quadF(
          [C.clone().addScaledVector(lat, -0.05), C.clone().addScaledVector(lat, 0.05), P.clone().addScaledVector(lat, 0.04), P.clone().addScaledVector(lat, -0.04)],
          [[0.24, 0.1], [0.26, 0.1], [0.26, 0.2], [0.24, 0.2]], n, [0, 0, 0.45, 0.45],
        );
      }
      // baked shadow: trunk + crown
      groundShadow.line(p.x, p.z, 0, H * 0.9, Math.max(1.2, 0.5 * m2p));
      groundShadow.blob(p.x + tx, p.z + tz, 2.6, H, 0.85);
    }
    const tg = new THREE.BufferGeometry();
    tg.setAttribute('position', new THREE.Float32BufferAttribute(tPos, 3));
    tg.setAttribute('normal', new THREE.Float32BufferAttribute(tNor, 3));
    tg.setAttribute('uv', new THREE.Float32BufferAttribute(tUv, 2));
    tg.setAttribute('aWind', new THREE.Float32BufferAttribute(tW, 4));
    tg.setIndex(tIdx);
    const bark = barkTexture();
    bark.repeat.set(1, 0.33);
    const trunks = new THREE.Mesh(tg, windMaterial({ map: bark, roughness: 0.95 }, windU));
    const fg = new THREE.BufferGeometry();
    fg.setAttribute('position', new THREE.Float32BufferAttribute(fPos, 3));
    fg.setAttribute('normal', new THREE.Float32BufferAttribute(fNor, 3));
    fg.setAttribute('uv', new THREE.Float32BufferAttribute(fUv, 2));
    fg.setAttribute('aWind', new THREE.Float32BufferAttribute(fW, 4));
    fg.setIndex(fIdx);
    const fronds = new THREE.Mesh(fg, windMaterial({ map: palmAtlas(), alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.8 }, windU));
    trunks.frustumCulled = fronds.frustumCulled = false;
    scene.add(trunks, fronds);
  }

  // composite baked shadows into ground, then build ground meshes
  g.globalCompositeOperation = 'multiply';
  g.filter = `blur(${quality === 'high' ? 1.5 : 1}px)`;
  g.drawImage(gs.c, 0, 0);
  g.filter = 'none';
  g.globalCompositeOperation = 'source-over';
  const groundTex = toTex(gc.c);
  groundTex.flipY = false;
  groundTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const groundGeo = new THREE.PlaneGeometry(GSIZE, GSIZE);
  groundGeo.rotateX(-Math.PI / 2);
  // remap uv so (0,0) = (x0, zNear)
  {
    const p = groundGeo.attributes.position, uv = groundGeo.attributes.uv;
    for (let i = 0; i < p.count; i++) uv.setXY(i, (p.getX(i) + GSIZE / 2) / GSIZE, (GSIZE / 2 - p.getZ(i)) / GSIZE);
  }
  const ground = new THREE.Mesh(groundGeo, new THREE.MeshStandardMaterial({ map: groundTex, roughness: 0.95 }));
  ground.position.set(0, STREET_Y, GZN - GSIZE / 2);
  const far = new THREE.Mesh(new THREE.PlaneGeometry(9000, 6000), new THREE.MeshStandardMaterial({ color: '#8e897d', roughness: 1 }));
  far.rotation.x = -Math.PI / 2; far.position.set(0, STREET_Y - 0.6, -3000);
  scene.add(ground, far);

  // mountains (beyond fog, flat haze colour)
  {
    const pts: number[] = [], idx: number[] = [];
    const N = 160, mr = mulberry32(9);
    let hgt = 400;
    const heights: number[] = [];
    for (let i = 0; i <= N; i++) { hgt += (mr() - 0.5) * 160; hgt = Math.max(250, Math.min(1100, hgt)); heights.push(hgt); }
    for (let i = 0; i <= N; i++) {
      const x = -16000 + (i / N) * 32000;
      const h = (heights[i] * (0.6 + 0.4 * Math.sin(i * 0.11)) + 150) * 0.55;
      pts.push(x, -200, -11000 + Math.sin(i * 0.3) * 600, x, h, -11000 + Math.sin(i * 0.3) * 600);
      if (i < N) { const b = i * 2; idx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3); }
    }
    const mg = new THREE.BufferGeometry();
    mg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    mg.setIndex(idx);
    const mm = new THREE.Mesh(mg, new THREE.MeshBasicMaterial({ color: new THREE.Color('#b9c6d4').multiplyScalar(1.9), fog: false }));
    scene.add(mm);
  }

  // clouds
  const clouds: THREE.Mesh[] = [];
  for (let i = 0; i < 6; i++) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(2600, 800), new THREE.MeshBasicMaterial({ map: cloudTexture(60 + i), transparent: true, depthWrite: false, fog: false, opacity: 0.85 }));
    const a = -Math.PI / 2 + (rnd() - 0.5) * 2.2;
    m.position.set(Math.cos(a) * 9000, 900 + rnd() * 1500, Math.sin(a) * 9000);
    m.lookAt(0, m.position.y * 0.6, 0);
    clouds.push(m); scene.add(m);
  }

  // cars (instanced)
  interface Car { lane: { axis: 'x' | 'z'; c: number; dir: number; min: number; max: number }; s: number; v: number }
  const lanes: Car['lane'][] = [];
  for (const z of Z_STREETS.slice(0, 7)) { lanes.push({ axis: 'x', c: z + 2.4, dir: -1, min: -520, max: 520 }); lanes.push({ axis: 'x', c: z - 2.4, dir: 1, min: -520, max: 520 }); }
  for (const x of [-14, 106, -134, 226]) { const o = x === -14 ? 3.5 : 2.4; lanes.push({ axis: 'z', c: x - o, dir: 1, min: -1000, max: 10 }); lanes.push({ axis: 'z', c: x + o, dir: -1, min: -1000, max: 10 }); }
  const cars: Car[] = [];
  const NCARS = quality === 'high' ? 70 : 40;
  for (let i = 0; i < NCARS; i++) {
    const lane = lanes[i % lanes.length];
    cars.push({ lane, s: lerp(lane.min, lane.max, rnd()), v: 9 + rnd() * 6 });
  }
  const bodyGeo = new RoundedBoxGeometry(4.5, 0.85, 1.85, 2, 0.2); bodyGeo.translate(0, 0.72, 0);
  const cabGeo = new RoundedBoxGeometry(2.5, 0.62, 1.62, 2, 0.18); cabGeo.translate(-0.25, 1.38, 0);
  const wheels: THREE.BufferGeometry[] = [];
  for (const [wx, wz] of [[1.45, 0.86], [-1.45, 0.86], [1.45, -0.86], [-1.45, -0.86]]) {
    const w = new THREE.CylinderGeometry(0.34, 0.34, 0.24, 12); w.rotateX(Math.PI / 2); w.translate(wx, 0.34, wz); wheels.push(w);
  }
  const bodyI = new THREE.InstancedMesh(bodyGeo, new THREE.MeshStandardMaterial({ roughness: 0.32, metalness: 0.55 }), NCARS);
  const cabI = new THREE.InstancedMesh(cabGeo, new THREE.MeshStandardMaterial({ color: '#1b2229', roughness: 0.08, metalness: 0.2 }), NCARS);
  const wheelI = new THREE.InstancedMesh(mergeGeometries(wheels), new THREE.MeshStandardMaterial({ color: '#151515', roughness: 0.8 }), NCARS);
  const carCols = ['#f2f2f0', '#e8e8e6', '#1b1c1e', '#9aa0a6', '#b51f24', '#2b4f7a', '#c9c3b5', '#5a5f63', '#f2f2f0', '#20242a'].map((c) => new THREE.Color(c));
  cars.forEach((_, i) => bodyI.setColorAt(i, carCols[i % carCols.length]));
  for (const m of [bodyI, cabI, wheelI]) { m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); }
  scene.add(bodyI, cabI, wheelI);

  // birds
  const birdMat = new THREE.MeshBasicMaterial({ color: '#2b2b2d', side: THREE.DoubleSide });
  const wingGeo = new THREE.BufferGeometry();
  wingGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0.12, 0, 0, -0.12, 0.6, 0, 0.02], 3));
  const birds: { g: THREE.Group; l: THREE.Mesh; r: THREE.Mesh; a: number; rad: number; c: THREE.Vector3; sp: number; ph: number }[] = [];
  for (let i = 0; i < 5; i++) {
    const gp = new THREE.Group();
    const l = new THREE.Mesh(wingGeo, birdMat), r = new THREE.Mesh(wingGeo, birdMat);
    r.scale.x = -1;
    gp.add(l, r);
    gp.scale.setScalar(0.8);
    const b = { g: gp, l, r, a: rnd() * 6.28, rad: 14 + rnd() * 18, c: new THREE.Vector3(-10 + rnd() * 30, 6 + rnd() * 10, -45 - rnd() * 30), sp: 0.12 + rnd() * 0.08, ph: rnd() * 6 };
    birds.push(b); scene.add(gp);
  }

  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1), pv = new THREE.Vector3();
  const update = (t: number, dt: number) => {
    windU.uTime.value = t;
    cars.forEach((c, i) => {
      const L = c.lane;
      c.s += c.v * dt * L.dir;
      if (c.s > L.max) c.s = L.min; if (c.s < L.min) c.s = L.max;
      if (L.axis === 'x') { pv.set(c.s, STREET_Y, L.c); q.setFromAxisAngle(up, L.dir > 0 ? 0 : Math.PI); }
      else { pv.set(L.c, STREET_Y, c.s); q.setFromAxisAngle(up, L.dir > 0 ? -Math.PI / 2 : Math.PI / 2); }
      m4.compose(pv, q, one);
      bodyI.setMatrixAt(i, m4); cabI.setMatrixAt(i, m4); wheelI.setMatrixAt(i, m4);
    });
    bodyI.instanceMatrix.needsUpdate = cabI.instanceMatrix.needsUpdate = wheelI.instanceMatrix.needsUpdate = true;
    for (const b of birds) {
      b.a += b.sp * dt;
      const x = b.c.x + Math.cos(b.a) * b.rad, z = b.c.z + Math.sin(b.a) * b.rad * 0.6;
      b.g.position.set(x, b.c.y + Math.sin(t * 0.5 + b.ph) * 1.5, z);
      b.g.rotation.y = -b.a;
      const flap = Math.sin(t * 9 + b.ph) * 0.55 * (Math.sin(t * 0.7 + b.ph) > 0 ? 1 : 0.15);
      b.l.rotation.z = flap; b.r.rotation.z = -flap;
    }
    for (const c of clouds) c.position.x += dt * 3;
  };
  update(0, 0);

  return { sun, update, envMap };
}
