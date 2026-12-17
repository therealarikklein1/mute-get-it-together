import * as THREE from 'three';
import { buildBottle, BottleKit, SliceDef, BODY_H, BOTTLE_H } from './bottle';
import type { Environment } from './environment';
import { buildBathroom, rainColliders } from './bathroom';
import { createDof, Dof } from './post';
import { loadPlates, Plates, INTRO_CAM, PlateCam, SUN_DIR_PLATE, setupPlateCamera, applyCrop, cropFor, Crop } from './plate';
import showerUrl from '../assets/shower.mp3';
import { AudioEngine } from './audio';
import { mulberry32, clamp, lerp, easeInOut, easeOut } from './rng';

/** Bottle units → metres. A 300 mL bottle ≈ 7 cm wide. */
export const S = 0.05; // a bit larger than a 300 mL travel size, in proportion with the soap and plant
const HOVER = 0.62;
const AMP = 1.3;
const GRAV = 38;
const PERFECT = 0.05;
const BOTTLE_FWD = 0.04; // metres toward the camera from the calibrated spot

export type Phase = 'loading' | 'intro' | 'play' | 'final' | 'reveal' | 'result';

export function scoreFromOffsets(offsets: number[]) {
  // Same for every player: each player-placed piece scores by its horizontal
  // distance from the true bottle axis; 0.02 units of tolerance, zero at 1.22 units.
  if (!offsets.length) return 0;
  const acc = offsets.map((d) => clamp(1 - Math.max(0, Math.abs(d) - 0.02) / 1.2, 0, 1));
  return Math.round((100 * acc.reduce((a, b) => a + b, 0)) / acc.length);
}
export function scoreLabel(s: number) {
  if (s >= 98) return 'PERFECTLY TOGETHER.';
  if (s >= 90) return 'ALMOST PERFECT.';
  if (s >= 75) return 'MOSTLY TOGETHER.';
  if (s >= 50) return 'A LITTLE OFF.';
  return 'BRO. GET IT TOGETHER.';
}

interface Active {
  def: SliceDef;
  mesh: THREE.Mesh;
  t: number;
  phi0: number;
  omega: number;
  x: number;
  y: number;
  vy: number;
  state: 'spawn' | 'move' | 'fall';
}

interface Pose { pos: THREE.Vector3; look: THREE.Vector3; fov: number }

export interface GameEvents {
  onPhase(p: Phase): void;
  onRoundStart?(): void;
  onScore(score: number, label: string): void;
  onVideoReady?(blob: Blob, mime: string): void;
  /** A slice landed: callout text, tier and where on screen (CSS px) it happened. */
  onLand?(e: LandEvent): void;
}

export interface LandEvent { text: string; tier: 'perfect' | 'clean' | 'close' | 'off' | 'bad' | 'fire'; streak: number; /** right edge of the slice */ x: number; /** left edge */ xl: number; y: number; /** top of the slice */ yt: number; /** above the next slice's hover spot */ yh: number }

function landCallout(d: number, streak: number): { text: string; tier: LandEvent['tier'] } {
  if (streak >= 7) return { text: `GETTING IT TOGETHER ×${streak}`, tier: 'fire' };
  if (streak >= 5) return { text: `FLAKE-FREE ×${streak}`, tier: 'fire' };
  if (streak >= 3) return { text: `ON FIRE ×${streak}`, tier: 'fire' };
  if (streak >= 1) return { text: 'PERFECT', tier: 'perfect' };
  if (d <= 0.18) return { text: 'CLEAN', tier: 'clean' };
  if (d <= 0.4) return { text: 'NEARLY', tier: 'close' };
  if (d <= 0.75) return { text: 'OOPS', tier: 'off' };
  return { text: 'BRO…', tier: 'bad' };
}

export class Game {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  env!: Environment;
  kit!: BottleKit;
  audio = new AudioEngine();
  root = new THREE.Group();
  stack = new THREE.Group();
  phase: Phase = 'loading';
  placed: { def: SliceDef; mesh: THREE.Mesh; x: number }[] = [];
  active: Active | null = null;
  time = 0;
  phaseT = 0;
  score = 0;
  quality: 'high' | 'low';
  private rnd = mulberry32((Date.now() ^ 0x5eed) >>> 0);
  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private camFov = 40;
  private fromPose: Pose | null = null;
  private shake = 0;
  private squash = 0;
  private streak = 0;
  private tmpV = new THREE.Vector3();
  private flashes: { m: THREE.Mesh; t: number }[] = [];
  private nextSpawnIn = -1;
  private scoreShown = false;
  private revealT = 0;
  /** Round timer (game clock, pauses with the tab). */
  startT = -1;
  endT = -1;
  get elapsedMs() { return this.startT < 0 ? 0 : Math.round(((this.endT >= 0 ? this.endT : this.time) - this.startT) * 1000); }
  private raf = 0;
  private last = 0;
  private running = false;
  private recorder: MediaRecorder | null = null;
  private recChunks: Blob[] = [];
  private fpsAcc = { n: 0, t: 0, checked: false, at: 0 };
  private ringGeo = new THREE.TorusGeometry(1, 0.012, 6, 96);
  /** Reused landing rings (making/disposing a material per landing forces a shader rebuild: a visible hitch on phones). */
  private ringPool: THREE.Mesh[] = [];
  private takeRing(color: THREE.ColorRepresentation, opacity: number) {
    let ring = this.ringPool.find((r) => !r.visible);
    if (!ring) {
      ring = new THREE.Mesh(this.ringGeo, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false }));
      ring.rotation.x = Math.PI / 2; ring.frustumCulled = false;
      this.ringPool.push(ring); this.root.add(ring);
    }
    (ring.material as THREE.MeshBasicMaterial).color.set(color);
    (ring.material as THREE.MeshBasicMaterial).opacity = opacity;
    ring.userData.o = opacity; ring.visible = true;
    this.flashes = this.flashes.filter((f) => f.m !== ring);
    this.flashes.push({ m: ring, t: 0 });
    return ring;
  }
  dof: Dof;
  plate: Plates | null = null;
  private crop = { k: 1, x: 360, y: 640 };
  private cropFrom = { k: 1, x: 360, y: 640 };
  private flying = false;
  private baseDrop = -1;
  /** End of round: slices glide back into the perfect MUTE bottle (score already locked). */
  private assembleT = -1;
  /** Home screen: the complete bottle stands on the ledge; on Play it lifts apart down to the base. */
  private showcase = new THREE.Group();
  private takeApartT = -1;
  private plateCam: PlateCam = INTRO_CAM;
  private mirror = new THREE.Group();
  private reflMat = makeReflectionMaterial();
  dofOn = true;
  private focus = new THREE.Vector3();

  constructor(private container: HTMLElement, private events: GameEvents, private manual = false) {
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    this.quality = coarse || Math.min(window.innerWidth, window.innerHeight) < 700 ? 'low' : 'high';
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.quality === 'high' ? 2 : 1.5));
    this.renderer.shadowMap.enabled = true;
    // variance shadows: wide, natural penumbra (sunlight through a window, not a hard cut-out)
    this.renderer.shadowMap.type = THREE.VSMShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.8;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(this.renderer.domElement);
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.01, 12);
    this.dof = createDof();
    this.resize();
    window.addEventListener('resize', this.resize);
    document.addEventListener('visibilitychange', this.onVis);
  }

  async init() {
    try { await (document as Document & { fonts: FontFaceSet }).fonts.load('500 100px Inter'); await document.fonts.load('400 100px Inter'); } catch { /* system fallback */ }
    try {
      this.plate = await loadPlates();
      this.env = buildBathroom(this.scene, this.renderer, this.quality, { env: this.plate.env, sunDir: SUN_DIR_PLATE, wallZ: INTRO_CAM.wallZ, ledgeFront: INTRO_CAM.ledgeFront });
      setupPlateCamera(this.camera, INTRO_CAM);
      this.plateCam = INTRO_CAM;
      // slices slide along the screen's horizontal axis, label facing the lens
      this.root.rotation.y = -INTRO_CAM.yaw;
      // stand the bottle a little forward, toward the middle of the blue ledge
      this.root.position.set(-0.515 * BOTTLE_FWD, 0, 0.857 * BOTTLE_FWD);
      if (this.env.contact) { this.env.contact.position.x += this.root.position.x; this.env.contact.position.z += this.root.position.z; }
      this.env.sun.target.position.copy(this.root.position).setY(0.08);
      // framing follows where the bottle really lands in the footage
      const b = projectToPlate(INTRO_CAM, this.root.position), t = projectToPlate(INTRO_CAM, this.root.position.clone().setY(BOTTLE_H * S));
      INTRO_CAM.base = b; INTRO_CAM.top = t;
      this.dofOn = false;
      this.audio.ambienceUrl = showerUrl;
      this.root.add(makeWetReflection());
    } catch (e) {
      console.warn('[MUTE] shower video unavailable, using the 3D shower', e);
      this.plate = null;
      this.env = buildBathroom(this.scene, this.renderer, this.quality);
    }
    this.kit = buildBottle(this.renderer);
    this.root.scale.setScalar(S);
    this.root.add(this.stack);
    this.scene.add(this.root);
    this.reset();
    this.root.add(this.showcase);
    this.buildShowcase();
    // warm up the landing-ring shader during the home screen so the first landing doesn't hitch
    for (let k = 0; k < 3; k++) this.takeRing(0xffffff, 0.001).scale.setScalar(0.001);
    this.setPhase('intro');
    const p = this.introPose(0);
    this.camPos.copy(p.pos); this.camLook.copy(p.look); this.camFov = p.fov;
    this.renderer.compile(this.scene, this.camera);
    if (!this.manual) this.start();
  }

  // ---------- lifecycle ----------
  start() { this.running = true; this.last = performance.now(); this.raf = requestAnimationFrame(this.loop); }
  private onVis = () => {
    if (document.hidden) { cancelAnimationFrame(this.raf); this.running = false; this.audio.suspend(); }
    else if (!this.manual && !this.running) { this.audio.resume(); this.start(); }
  };
  private resize = () => {
    const w = this.container.clientWidth || window.innerWidth, h = this.container.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h);
    if (this.plate) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  };
  private loop = (now: number) => {
    if (!this.running) return;
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.step(dt);
    this.adaptQuality(dt);
    this.raf = requestAnimationFrame(this.loop);
  };
  private adaptQuality(dt: number) {
    // keep watching (home screen and play): if frames are slow, render fewer pixels, down to 1.2x
    if (this.phase !== 'intro' && this.phase !== 'play') return;
    const A = this.fpsAcc;
    if (A.checked && performance.now() - A.at < 1500) return;
    A.n++; A.t += dt;
    if (A.t > 2) {
      const fps = A.n / A.t;
      A.n = 0; A.t = 0;
      if (fps < 50) {
        const pr = this.renderer.getPixelRatio();
        if (pr > 1.25) { this.renderer.setPixelRatio(Math.max(1.2, pr * 0.8)); this.resize(); A.checked = true; A.at = performance.now(); }
        else this.dofOn = false;
      }
    }
  }


  private setPhase(p: Phase) { this.phase = p; this.phaseT = 0; this.events.onPhase(p); }

  reset() {
    for (const p of this.placed) this.stack.remove(p.mesh);
    this.mirror.clear();
    if (this.active) this.root.remove(this.active.mesh);
    this.placed = []; this.active = null; this.scoreShown = false; this.score = 0; this.streak = 0;
    this.startT = -1; this.endT = -1; this.assembleT = -1;
    const base = this.kit.makeMesh(this.kit.slices[0]);
    base.position.set(0, 0, 0);
    this.stack.add(base);
    this.addReflection(base);
    this.placed.push({ def: this.kit.slices[0], mesh: base, x: 0 });
  }

  // ---------- input ----------
  private buildShowcase() {
    this.showcase.clear();
    for (const def of this.kit.slices.slice(1)) {
      const m = this.kit.makeMesh(def);
      m.position.set(0, def.y0, 0);
      this.showcase.add(m);
    }
    this.showcase.visible = true;
    this.setBottleVisible(true);
    this.placed[0].mesh.position.y = 0;
  }

  private setBottleVisible(v: boolean) {
    this.root.visible = v;
    if (this.env.contact) this.env.contact.visible = v;
  }

  tap() {
    this.audio.unlock();
    this.plate?.play();
    if (this.phase === 'intro') {
      this.audio.playMusic();
      this.fromPose = { pos: this.camPos.clone(), look: this.camLook.clone(), fov: this.camFov };
      this.setPhase('play');
      // the showcase bottle steps aside; the round starts from the base dropping in, as before
      this.showcase.visible = false;
      this.baseDrop = 0; this.placed[0].mesh.position.y = 0.6;
      this.nextSpawnIn = 1.0;
      this.events.onRoundStart?.();
      return;
    }
    if (this.phase === 'play' && this.active && this.active.state !== 'fall' && this.active.t > 0.12) {
      this.active.state = 'fall';
      this.active.vy = 0;
    }
  }

  /** Abandon the round and go back to the title screen (empty ledge, Play card). */
  toHome() {
    this.audio.stopMusic();
    this.stopRecording(false);
    this.reset();
    this.buildShowcase();
    this.takeApartT = -1;
    this.nextSpawnIn = -1;
    this.baseDrop = -1;
    this.setPhase('intro');
  }

  playAgain() {
    this.stopRecording(false);
    this.reset();
    this.fromPose = { pos: this.camPos.clone(), look: this.camLook.clone(), fov: this.camFov };
    this.setPhase('play');
    if (this.plate) { this.baseDrop = 0; this.placed[0].mesh.position.y = 0.6; }
    this.nextSpawnIn = this.plate ? 0.9 : 0.7;
    this.events.onRoundStart?.();
  }

  // ---------- gameplay ----------
  private spawn() {
    const idx = this.placed.length;
    if (this.startT < 0) this.startT = this.time;
    const def = this.kit.slices[idx];
    const mesh = this.kit.makeMesh(def);
    const i = idx - 1, n = this.kit.slices.length - 2;
    const period = lerp(2.3, 1.2, clamp(i / n, 0, 1));
    const side = this.rnd() < 0.5 ? -1 : 1;
    const mag = 0.55 + 0.45 * this.rnd();
    const base = Math.asin(mag);
    const away = this.rnd() < 0.5;
    const phi0 = side > 0 ? (away ? base : Math.PI - base) : (away ? Math.PI + base : -base);
    this.active = { def, mesh, t: 0, phi0, omega: (Math.PI * 2) / period, x: AMP * Math.sin(phi0), y: def.y0 + HOVER + 0.4, vy: 0, state: 'spawn' };
    mesh.position.set(this.active.x, this.active.y, 0);
    mesh.scale.setScalar(0.001);
    this.root.add(mesh);
    this.audio.whoosh();
  }

  private land(a: Active) {
    a.mesh.position.set(a.x, a.def.y0, 0);
    this.root.remove(a.mesh);
    this.stack.add(a.mesh);
    this.addReflection(a.mesh);
    this.placed.push({ def: a.def, mesh: a.mesh, x: a.x });
    this.active = null;
    const acc = clamp(1 - Math.max(0, Math.abs(a.x) - 0.02) / 1.2, 0, 1);
    const progress = (this.placed.length - 1) / (this.kit.slices.length - 1);
    const perfect = Math.abs(a.x) <= PERFECT;
    this.streak = perfect ? this.streak + 1 : 0;
    if (a.def.isCap) this.audio.capLand(acc); else this.audio.impact(progress, perfect ? 1 : acc, this.streak);
    if (this.events.onLand) {
      // screen position of the top of the slice that just landed
      // edges + vertical middle of the slice that just landed (the label sits on it)
      const el = this.renderer.domElement, W = el.clientWidth, H = el.clientHeight;
      const ym = (a.def.y0 + a.def.y1) / 2, r = a.def.rBottom * 1.02;
      const pr = this.root.localToWorld(this.tmpV.set(a.x + r, ym, 0)).project(this.camera);
      const xr = (pr.x + 1) / 2 * W, y = (1 - pr.y) / 2 * H;
      const pl = this.root.localToWorld(this.tmpV.set(a.x - r, ym, 0)).project(this.camera);
      const xl = (pl.x + 1) / 2 * W;
      const c = landCallout(Math.abs(a.x), this.streak);
      const pt = this.root.localToWorld(this.tmpV.set(a.x, a.def.y1, 0)).project(this.camera);
      const yt = (1 - pt.y) / 2 * H;
      // above where the next slice will hover
      const ph = this.root.localToWorld(this.tmpV.set(a.x, a.def.y1 + HOVER + (a.def.y1 - a.def.y0) + 0.12, 0)).project(this.camera);
      this.events.onLand({ ...c, streak: this.streak, x: xr, y, xl, yt, yh: (1 - ph.y) / 2 * H });
    }
    if (navigator.vibrate) navigator.vibrate(a.def.isCap ? [18, 40, 12] : perfect ? [8, 24, 8] : 10);
    this.shake = a.def.isCap ? 1.4 : 1;
    this.squash = 1;
    {
      // contact ring on every landing: soft white for sloppy, brighter as it gets closer, full lime when perfect
      const q = perfect ? 1 : clamp((acc - 0.55) / 0.43, 0, 1) * 0.75;
      const col = new THREE.Color(0xffffff).lerp(new THREE.Color(0xb4ef2e), perfect ? 1 : q * 0.6);
      const ring = this.takeRing(col, 0.3 + 0.6 * q);
      ring.position.set(a.x, a.def.y0, 0);
      ring.scale.setScalar(a.def.rBottom * 1.004);
    }
    if (a.def.isCap) {
      this.endT = this.time;
      this.score = scoreFromOffsets(this.placed.slice(1).map((p) => p.x));
      this.setPhase('final');
    } else {
      this.nextSpawnIn = 0.16;
    }
  }

  // ---------- camera ----------
  private introPose(t: number): Pose {
    const th = 0.32 + 0.14 * Math.sin(t * 0.12);
    const r = 0.62 + 0.04 * Math.sin(t * 0.09);
    return { pos: new THREE.Vector3(Math.sin(th) * r, 0.2 + 0.02 * Math.sin(t * 0.2), Math.cos(th) * r), look: new THREE.Vector3(0.02, 0.12, -0.1), fov: this.camera.aspect < 1 ? 60 : 42 };
  }
  private playPose(): Pose {
    const top = this.placed.length ? this.placed[this.placed.length - 1].def.y1 : 0;
    const fov = this.camera.aspect < 1 ? 40 : 32;
    const tanH = Math.tan(THREE.MathUtils.degToRad(fov / 2));
    const hw = 2.95, hh = 3.3;
    const d = Math.max(hh / tanH, hw / (tanH * this.camera.aspect)) * 1.04;
    const yc = Math.max(top + 0.3, 1.25);
    const pitch = THREE.MathUtils.degToRad(5.5);
    const look = new THREE.Vector3(0, yc * S, 0);
    const pos = new THREE.Vector3(0, (yc + Math.sin(pitch) * d) * S, Math.cos(pitch) * d * S);
    return { pos, look, fov };
  }
  private revealPose(t: number): Pose {
    const fov = this.camera.aspect < 1 ? 36 : 30;
    const tanH = Math.tan(THREE.MathUtils.degToRad(fov / 2));
    const maxX = Math.max(1.2, ...this.placed.map((p) => Math.abs(p.x) + 1));
    const d = Math.max((BOTTLE_H * 0.92) / tanH, (maxX * 1.25) / (tanH * this.camera.aspect)) * S;
    const dur = 9;
    const u = Math.min(1, t / dur);
    // wall behind the bottle: sweep an arc in front of it instead of a full orbit
    const ang = -0.8 + easeInOut(u) * 1.6 - Math.sin(Math.max(0, t - dur) * 0.18) * 0.8;
    const mid = (BOTTLE_H / 2) * S;
    const pos = new THREE.Vector3(Math.sin(ang) * d, mid * 0.95 + Math.sin(u * Math.PI) * 0.015, Math.cos(ang) * d);
    return { pos, look: new THREE.Vector3(0, mid * 1.02, 0), fov };
  }

  // ---------- frame ----------
  step(dt: number) {
    this.time += dt;
    this.phaseT += dt;
    if (this.phase === 'reveal' || this.phase === 'result') this.revealT += dt;
    this.env.update(this.time, dt);

    if (this.takeApartT >= 0) {
      this.takeApartT += dt;
      const n = this.showcase.children.length;
      this.showcase.children.forEach((c, i) => {
        // top slices leave first: rise, drift and shrink away
        const k = clamp((this.takeApartT - (n - 1 - i) * 0.03) / 0.38, 0, 1);
        const e = k * k * (3 - 2 * k);
        const def = this.kit.slices[i + 1];
        const side = i % 2 === 0 ? 1 : -1;
        c.position.set(side * e * (0.8 + i * 0.05), def.y0 + e * (1.6 + i * 0.12), 0);
        c.scale.setScalar(Math.max(0.001, 1 - e));
      });
      if (this.takeApartT > 0.38 + n * 0.03) { this.takeApartT = -1; this.showcase.visible = false; }
    }
    if (this.baseDrop >= 0) {
      this.baseDrop += dt;
      const k = Math.max(0, Math.min(1, (this.baseDrop - 0.45) / 0.22));
      this.placed[0].mesh.position.y = 0.6 * (1 - k * k);
      if (k >= 1) { this.baseDrop = -1; this.placed[0].mesh.position.y = 0; this.audio.impact(0, 0.9); this.shake = 0.6; }
    }
    if (this.phase === 'play') {
      if (this.nextSpawnIn >= 0) { this.nextSpawnIn -= dt; if (this.nextSpawnIn < 0) this.spawn(); }
      const a = this.active;
      if (a) {
        a.t += dt;
        if (a.state !== 'fall') {
          a.x = AMP * Math.sin(a.omega * a.t + a.phi0);
          const target = a.def.y0 + HOVER;
          if (a.state === 'spawn') {
            const k = Math.min(1, a.t / 0.22);
            a.y = target + 0.4 * (1 - easeOut(k));
            a.mesh.scale.setScalar(0.6 + 0.4 * easeOut(k));
            if (k >= 1) a.state = 'move';
          } else {
            a.y = target + Math.sin(this.time * 3.1) * 0.012;
          }
        } else {
          a.mesh.scale.setScalar(1);
          a.vy -= GRAV * dt;
          a.y += a.vy * dt;
          if (a.y <= a.def.y0) { this.land(a); }
        }
        if (this.active === a) a.mesh.position.set(a.x, a.y, 0);
      }
    } else if (this.phase === 'final' && this.phaseT > 0.3) {
      this.fromPose = { pos: this.camPos.clone(), look: this.camLook.clone(), fov: this.camFov };
      this.revealT = 0;
      this.setPhase('reveal');
      this.audio.reveal();
      this.startRecording();
    } else if (this.phase === 'reveal') {
      if (!this.scoreShown && this.phaseT > 0.15) { this.scoreShown = true; this.events.onScore(this.score, scoreLabel(this.score)); }
      if (this.phaseT > 0.45) { this.stopRecording(false); this.setPhase('result'); this.assembleT = 0; }
    }

    if (this.assembleT >= 0) {
      this.assembleT += dt;
      const delay = 0.35, stag = 0.045, dur = 0.5;
      let done = true;
      this.placed.forEach((p, i) => {
        const k = clamp((this.assembleT - delay - i * stag) / dur, 0, 1);
        if (k < 1) done = false;
        const c1 = 1.70158, c3 = c1 + 1; // ease-out-back: a little settle past centre
        const e = k === 0 ? 0 : 1 + c3 * Math.pow(k - 1, 3) + c1 * Math.pow(k - 1, 2);
        const x = p.x * (1 - e);
        p.mesh.position.x = x;
        const r = this.mirror.children[i];
        if (r) r.position.x = x;
      });
      if (done) {
        this.assembleT = -1;
        this.audio.capLand(1);
        const ring = this.takeRing(0xb4ef2e, 0.9);
        ring.position.set(0, 0.02, 0); ring.scale.setScalar(1.01);
      }
    }
    // stack impact: tiny vertical compression
    if (this.squash > 0) {
      this.squash = Math.max(0, this.squash - dt / 0.22);
      const k = 1 - this.squash;
      this.stack.scale.y = 1 - 0.014 * Math.exp(-k * 4) * Math.cos(k * 18) * this.squash;
    } else this.stack.scale.y = 1;
    for (const f of this.flashes) {
      f.t += dt;
      const m = f.m.material as THREE.MeshBasicMaterial;
      m.opacity = (f.m.userData.o ?? 0.9) * Math.max(0, 1 - f.t / 0.55);
      f.m.scale.multiplyScalar(1 + dt * 0.12);
    }
    this.flashes = this.flashes.filter((f) => { if (f.t > 0.6) { f.m.visible = false; return false; } return true; });

    this.updateColliders();
    this.updateCamera(dt);
    this.draw(this.camera);
  }

  private updateColliders() {
    const A = rainColliders.a.value, B = rainColliders.b.value;
    let n = 0;
    const add = (def: SliceDef, x: number, y0: number) => {
      if (n >= 20) return;
      const h = def.y1 - def.y0;
      A[n].set(this.root.position.x + x * S * Math.cos(this.root.rotation.y), (y0 + h) * S, def.rTop * S, this.root.position.z - x * S * Math.sin(this.root.rotation.y));
      B[n].set(y0 * S, def.rBottom * S, 0, 0);
      n++;
    };
    for (const p of this.placed) add(p.def, p.x, p.def.y0);
    if (this.showcase.visible && this.takeApartT < 0) for (const d of this.kit.slices.slice(1)) add(d, 0, d.y0);
    if (!this.root.visible) n = 0;
    else if (this.active && this.active.state !== 'spawn') add(this.active.def, this.active.x, this.active.y);
    rainColliders.n.value = n;
  }

  /** Render through the depth-of-field / film pass (or straight, on weak GPUs). */
  /** Reflections are a single soft streak now (see makeWetReflection); slices add none. */
  private addReflection(_m: THREE.Mesh) { /* intentionally empty */ }

  draw(cam: THREE.PerspectiveCamera) {
    if (this.plate) {
      const r = this.renderer;
      r.autoClear = false;
      r.clear();
      r.render(this.plate.scene, this.plate.camera);
      r.clearDepth();
      r.render(this.scene, cam);
      r.autoClear = true;
      return;
    }
    if (!this.dofOn) { this.renderer.render(this.scene, cam); return; }
    const fp = this.phase === 'intro' || this.phase === 'loading' ? this.focus.set(0, 0.02, 0) : this.focus.copy(this.camLook);
    this.dof.render(this.renderer, this.scene, cam, cam.position.distanceTo(fp), this.time);
  }

  /**
   * Plate mode: locked-off shot. Title screen shows the whole frame; on Play the
   * framing eases in once onto the bottle and then holds perfectly still; the
   * result screen sits the bottle above the buttons.
   */
  private updatePlateCamera(dt: number) {
    this.shake = 0;
    const P = this.plateCam, ph = this.phase;
    let k = 1, x = 360, y = 640;
    if (ph === 'play' || ph === 'final') { k = 1.22; x = P.base.x; y = (P.base.y + P.top.y) / 2 - 20; }
    const size = this.renderer.getSize(new THREE.Vector2());
    if (ph === 'reveal' || ph === 'result') {
      // fit the whole bottle in the gap between the score card and the buttons
      const Hs = size.y, aspect = size.x / size.y;
      const top = this.resultBand ? this.resultBand.top : Hs * 0.36;
      const bot = this.resultBand ? this.resultBand.bottom : Hs - 96;
      const margin = 16, band = Math.max(40, bot - top - margin * 2);
      const bh = (P.base.y - P.top.y) * 1.06; // a little extra for the bottom rim
      // plate px visible vertically at zoom k (height- or width-limited, like cropFor)
      const visH = (kk: number) => Math.min(P.H / kk, (P.W / kk) / aspect);
      const kFit = visH(1) * band / (bh * Hs); // zoom at which the bottle exactly fills the band
      k = Math.min(1.45, Math.max(1, kFit));
      const s = Hs / visH(k); // screen px per plate px
      const mid = (P.base.y + P.top.y) / 2 + (bh / 1.06) * 0.03;
      y = mid - ((top + bot) / 2) / s + visH(k) / 2;
      x = P.base.x;
    }
    const a = dt <= 0 ? 1 : 1 - Math.exp(-dt / 0.38);
    this.crop.k = lerp(this.crop.k, k, a); this.crop.x = lerp(this.crop.x, x, a); this.crop.y = lerp(this.crop.y, y, a);
    this.setPlateCrop(cropFor(P, this.crop.k, this.crop.x, this.crop.y, size.x / size.y));
  }
  /** Screen space (CSS px from the top of the canvas) left free between the score card and the buttons. */
  resultBand: { top: number; bottom: number } | null = null;
  setResultBand(top: number, bottom: number) { this.resultBand = { top, bottom }; }
  private setPlateCrop(c: Crop) { applyCrop(this.camera, this.plateCam, c); this.plate!.setCrop(c, this.plateCam); }

  private updateCamera(dt: number) {
    if (this.plate) { this.updatePlateCamera(dt); return; }
    let target: Pose;
    if (this.phase === 'intro' || this.phase === 'loading') target = this.introPose(this.time);
    else if (this.phase === 'play' || this.phase === 'final') target = this.playPose();
    else target = this.revealPose(this.revealT);

    const blendDur = this.phase === 'play' ? 1.1 : this.phase === 'reveal' || this.phase === 'result' ? 1.6 : 0;
    if (this.fromPose && blendDur > 0 && this.phaseT < blendDur && (this.phase === 'play' || this.phase === 'reveal')) {
      const k = easeInOut(this.phaseT / blendDur);
      this.camPos.lerpVectors(this.fromPose.pos, target.pos, k);
      this.camLook.lerpVectors(this.fromPose.look, target.look, k);
      this.camFov = lerp(this.fromPose.fov, target.fov, k);
    } else if (this.phase === 'play' || this.phase === 'final') {
      const a = 1 - Math.exp(-dt / 0.16);
      this.camPos.lerp(target.pos, a); this.camLook.lerp(target.look, a); this.camFov = lerp(this.camFov, target.fov, a);
    } else {
      this.camPos.copy(target.pos); this.camLook.copy(target.look); this.camFov = target.fov;
    }
    this.camera.position.copy(this.camPos);
    const hand = this.phase === 'intro' || this.phase === 'reveal' || this.phase === 'result' ? 1 : this.phase === 'play' ? Math.max(0, 1 - this.phaseT / 1.1) : 0;
    if (hand > 0) {
      const t = this.time;
      this.camera.position.x += (Math.sin(t * 0.83) * 0.6 + Math.sin(t * 2.1 + 1) * 0.25) * 0.0022 * hand;
      this.camera.position.y += (Math.sin(t * 0.71 + 2) * 0.6 + Math.sin(t * 1.9) * 0.2) * 0.0016 * hand;
    }
    if (this.shake > 0) {
      this.shake = Math.max(0, this.shake - dt / 0.2);
      this.camera.position.y -= Math.sin((1 - this.shake) * Math.PI) * this.shake * 0.0016;
    }
    this.camera.lookAt(this.camLook);
    if (Math.abs(this.camera.fov - this.camFov) > 0.01) { this.camera.fov = this.camFov; this.camera.updateProjectionMatrix(); }
  }

  // ---------- capture ----------
  private pickMime() {
    if (typeof MediaRecorder === 'undefined') return null;
    for (const m of ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm']) if (MediaRecorder.isTypeSupported(m)) return m;
    return null;
  }
  private startRecording() {
    const mime = this.pickMime();
    const cv = this.renderer.domElement as HTMLCanvasElement & { captureStream?: (fps: number) => MediaStream };
    if (!mime || !cv.captureStream || this.manual) return;
    try {
      const stream = cv.captureStream(30);
      this.audio.recordDest?.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
      this.recChunks = [];
      this.recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 });
      this.recorder.ondataavailable = (e) => { if (e.data.size) this.recChunks.push(e.data); };
      this.recorder.onstop = () => {
        if (this.recChunks.length && this.events.onVideoReady) this.events.onVideoReady(new Blob(this.recChunks, { type: mime }), mime);
      };
      this.recorder.start(250);
    } catch { this.recorder = null; }
  }
  private stopRecording(keep: boolean) {
    if (!this.recorder) return;
    if (!keep) this.recorder.onstop = null;
    if (this.recorder.state !== 'inactive') this.recorder.stop();
    this.recorder = null;
  }

  /** Renders the player's real bottle into a 1080×1920 frame (sync, no visible flash). */
  renderCardFrame(): HTMLCanvasElement {
    const W = 1080, H = 1920;
    const prevPR = this.renderer.getPixelRatio();
    const size = this.renderer.getSize(new THREE.Vector2());
    const out = document.createElement('canvas');
    out.width = W; out.height = H;
    if (this.plate) {
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(W, H, false);
      this.setPlateCrop(cropFor(this.plateCam, 1.25, this.plateCam.base.x, (this.plateCam.base.y + this.plateCam.top.y) / 2 - 10, W / H));
      this.draw(this.camera);
      out.getContext('2d')!.drawImage(this.renderer.domElement, 0, 0, W, H);
      this.renderer.setPixelRatio(prevPR);
      this.renderer.setSize(size.x, size.y, false);
      this.updatePlateCamera(0);
      this.draw(this.camera);
      return out;
    }
    const cam = this.camera.clone();
    cam.aspect = W / H; cam.fov = 34; cam.updateProjectionMatrix();
    const tanH = Math.tan(THREE.MathUtils.degToRad(17));
    const maxX = Math.max(1.2, ...this.placed.map((p) => Math.abs(p.x) + 1));
    const d = Math.max((BOTTLE_H * 0.85) / tanH, (maxX * 1.6) / (tanH * cam.aspect)) * S;
    const ang = 0.38;
    cam.position.set(Math.sin(ang) * d, BOTTLE_H * 0.3 * S, Math.cos(ang) * d);
    cam.lookAt(0, BOTTLE_H * 0.5 * S + 0.012, 0);
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(W, H, false);
    this.draw(cam);
    out.getContext('2d')!.drawImage(this.renderer.domElement, 0, 0, W, H);
    this.renderer.setPixelRatio(prevPR);
    this.renderer.setSize(size.x, size.y, false);
    this.draw(this.camera);
    return out;
  }

  get offsets() { return this.placed.slice(1).map((p) => p.x); }
  get bodyHeight() { return BODY_H; }
}

/** Dark mirrored copy of the stack on the wet tiles, fading out below the ledge surface. */
function makeReflectionMaterial() {
  const m = new THREE.MeshBasicMaterial({ color: 0x050403, transparent: true, opacity: 0.42, depthWrite: false });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying float vWy;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWy = (modelMatrix * vec4(transformed, 1.0)).y;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vWy;')
      .replace('#include <opaque_fragment>', '#include <opaque_fragment>\ngl_FragColor.a *= 1.0 - smoothstep(0.0, 0.045, -vWy);');
  };
  return m;
}

/** Wet-tile reflection of a dark bottle: a soft dark streak on the ledge, running toward the lens and fading. */
function makeWetReflection() {
  const c = document.createElement('canvas'); c.width = 128; c.height = 256;
  const x = c.getContext('2d')!;
  const img = x.createImageData(128, 256);
  for (let j = 0; j < 256; j++) for (let i = 0; i < 128; i++) {
    const u = (i / 127) * 2 - 1, v = j / 255; // v: 0 at the base, 1 toward the camera
    const across = Math.pow(Math.max(0, 1 - Math.pow(Math.abs(u), 2.2)), 0.8);
    const along = Math.pow(1 - v, 1.6) * Math.min(1, v * 12 + 0.25);
    const a = across * along * 0.55;
    const k = (j * 128 + i) * 4;
    img.data[k] = 6; img.data[k + 1] = 5; img.data[k + 2] = 8; img.data[k + 3] = a * 255;
  }
  x.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(2.1, 3.2), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
  m.rotation.x = -Math.PI / 2; m.position.set(0, 0.02, 1.6 - 0.2);
  m.renderOrder = -1;
  return m;
}

/** Plate pixel of a world point for a solved plate camera (no crop). */
function projectToPlate(p: PlateCam, w: THREE.Vector3) {
  const fwd = new THREE.Vector3(Math.sin(p.yaw), 0, -Math.cos(p.yaw));
  const right = new THREE.Vector3(Math.cos(p.yaw), 0, Math.sin(p.yaw));
  const C = fwd.clone().multiplyScalar(-p.dist).add(new THREE.Vector3(0, p.height, 0));
  const d = w.clone().sub(C);
  const z = d.dot(fwd);
  return { x: p.cx + (p.f * d.dot(right)) / z, y: p.cy - (p.f * d.y) / z };
}
