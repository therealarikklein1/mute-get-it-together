import * as THREE from 'three';
import { mulberry32 } from './rng';

export function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return { c, ctx: c.getContext('2d')! };
}

export function toTex(c: HTMLCanvasElement, srgb = true, repeat = false) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

/** Tileable value noise via wrapped lattice, several octaves → Uint8 luminance. */
export function tileNoise(size: number, seed: number, octaves: number[], weights: number[]) {
  const out = new Float32Array(size * size);
  const rnd = mulberry32(seed);
  octaves.forEach((cells, oi) => {
    const lat = new Float32Array(cells * cells);
    for (let i = 0; i < lat.length; i++) lat[i] = rnd();
    const w = weights[oi];
    for (let y = 0; y < size; y++) {
      const fy = (y / size) * cells;
      const y0 = Math.floor(fy), ty = fy - y0;
      const sy = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < size; x++) {
        const fx = (x / size) * cells;
        const x0 = Math.floor(fx), tx = fx - x0;
        const sx = tx * tx * (3 - 2 * tx);
        const a = lat[(y0 % cells) * cells + (x0 % cells)];
        const b = lat[(y0 % cells) * cells + ((x0 + 1) % cells)];
        const c = lat[((y0 + 1) % cells) * cells + (x0 % cells)];
        const d = lat[((y0 + 1) % cells) * cells + ((x0 + 1) % cells)];
        out[y * size + x] += w * ((a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy);
      }
    }
  });
  const tw = weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < out.length; i++) out[i] /= tw;
  return out;
}

/** Weathered concrete detail, 1 tile ≈ 1 m. Returns colour + bump. */
export function concreteTextures(size = 1024, seed = 11) {
  const n = tileNoise(size, seed, [4, 9, 23, 61, 170, 400], [1.2, 0.9, 0.6, 0.45, 0.35, 0.3]);
  const rnd = mulberry32(seed + 1);
  const { c, ctx } = canvas(size, size);
  const img = ctx.createImageData(size, size);
  const bumpC = canvas(size, size);
  const bimg = bumpC.ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    const v = n[i];
    const base = 150 + (v - 0.5) * 70;
    img.data[i * 4] = base + 4;
    img.data[i * 4 + 1] = base;
    img.data[i * 4 + 2] = base - 7;
    img.data[i * 4 + 3] = 255;
    const b = 128 + (v - 0.5) * 120;
    bimg.data[i * 4] = bimg.data[i * 4 + 1] = bimg.data[i * 4 + 2] = b;
    bimg.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  bumpC.ctx.putImageData(bimg, 0, 0);
  // pits & aggregate
  for (let i = 0; i < Math.round(size * 1.6); i++) {
    const x = rnd() * size, y = rnd() * size, r = (0.4 + rnd() * rnd() * 1.6) * (size / 1024);
    const dark = rnd() < 0.7;
    ctx.fillStyle = dark ? `rgba(70,66,60,${0.15 + rnd() * 0.25})` : `rgba(215,210,200,${0.15 + rnd() * 0.25})`;
    ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
    bumpC.ctx.fillStyle = dark ? 'rgba(20,20,20,0.7)' : 'rgba(220,220,220,0.4)';
    bumpC.ctx.beginPath(); bumpC.ctx.arc(x, y, r, 0, 7); bumpC.ctx.fill();
  }
  // water stains & grime blotches
  for (let i = 0; i < 14; i++) {
    const x = rnd() * size, y = rnd() * size, r = 40 + rnd() * 160;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(70,64,55,${0.08 + rnd() * 0.12})`);
    g.addColorStop(1, 'rgba(70,64,55,0)');
    ctx.fillStyle = g;
    for (const ox of [-size, 0, size]) for (const oy of [-size, 0, size]) {
      ctx.save(); ctx.translate(ox, oy); ctx.fillRect(x - r, y - r, r * 2, r * 2); ctx.restore();
    }
  }
  // hairline cracks
  ctx.lineWidth = 1.1;
  bumpC.ctx.lineWidth = 1.6;
  for (let k = 0; k < 4; k++) {
    let x = rnd() * size, y = rnd() * size, a = rnd() * 6.28;
    ctx.strokeStyle = 'rgba(45,42,38,0.28)';
    bumpC.ctx.strokeStyle = 'rgba(10,10,10,0.8)';
    ctx.beginPath(); ctx.moveTo(x, y);
    bumpC.ctx.beginPath(); bumpC.ctx.moveTo(x, y);
    for (let s = 0; s < 22; s++) {
      a += (rnd() - 0.5) * 0.9; x += Math.cos(a) * 6; y += Math.sin(a) * 6;
      ctx.lineTo(x, y); bumpC.ctx.lineTo(x, y);
    }
    ctx.stroke(); bumpC.ctx.stroke();
  }
  return { map: toTex(c, true, true), bump: toTex(bumpC.c, false, true) };
}

/** Facade strip: 3 bays (12 m) × 1 floor (3.2 m). Returns colour + roughness. */
export function facadeTexture(style: 'stucco' | 'ribbon' | 'balcony', seed: number) {
  const W = 1024, H = 272; // 85 px / m
  const PXM = W / 12;
  const rnd = mulberry32(seed);
  const { c, ctx } = canvas(W, H);
  const r = canvas(W, H);
  // stucco wall (white; tinted later by vertex colour)
  const n = tileNoise(256, seed, [6, 17, 50], [1, 0.6, 0.4]);
  const img = ctx.createImageData(W, H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = n[(y % 256) * 256 + (x % 256)];
    const b = 228 + (v - 0.5) * 34;
    const i = (y * W + x) * 4;
    img.data[i] = b; img.data[i + 1] = b; img.data[i + 2] = b - 3; img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  r.ctx.fillStyle = '#f2f2f2'; r.ctx.fillRect(0, 0, W, H);
  // floor band / drip stains
  ctx.fillStyle = 'rgba(0,0,0,0.06)';
  ctx.fillRect(0, 0, W, 6);
  const glass = (x: number, y: number, w: number, h: number) => {
    const g = ctx.createLinearGradient(x, y, x + w * 0.3, y + h);
    g.addColorStop(0, '#5b6f80'); g.addColorStop(0.45, '#2c3842'); g.addColorStop(1, '#1d252c');
    ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
    r.ctx.fillStyle = '#1c1c1c'; r.ctx.fillRect(x, y, w, h);
  };
  const frame = (x: number, y: number, w: number, h: number, t = 6) => {
    ctx.strokeStyle = '#f7f5ef'; ctx.lineWidth = t; ctx.strokeRect(x, y, w, h);
  };
  for (let b = 0; b < 3; b++) {
    const bx = b * 4 * PXM;
    if (style === 'stucco') {
      const ww = 1.5 * PXM, wh = 1.3 * PXM;
      const x = bx + 2 * PXM - ww / 2, y = 0.75 * PXM;
      ctx.fillStyle = 'rgba(0,0,0,0.12)'; ctx.fillRect(x - 3, y - 3, ww + 6, wh + 10);
      glass(x, y, ww, wh);
      if (rnd() < 0.6) { // blinds
        const bh = wh * (0.25 + rnd() * 0.6);
        ctx.fillStyle = '#e6e0d2'; ctx.fillRect(x, y, ww, bh);
        ctx.fillStyle = 'rgba(0,0,0,0.08)';
        for (let s = 0; s < bh; s += 5) ctx.fillRect(x, y + s, ww, 1);
      }
      frame(x, y, ww, wh);
      ctx.fillStyle = '#f4f1ea'; ctx.fillRect(x, y + ww * 0.5, ww, 3);
      ctx.fillStyle = '#ebe7dd'; ctx.fillRect(x - 8, y + wh + 2, ww + 16, 8);
      if (b === 1) { // window AC unit
        ctx.fillStyle = '#d6d3cb'; ctx.fillRect(x + ww * 0.55, y + wh - 30, 60, 34);
        ctx.fillStyle = 'rgba(0,0,0,0.25)';
        for (let s = 0; s < 6; s++) ctx.fillRect(x + ww * 0.55 + 4, y + wh - 26 + s * 5, 52, 2);
        ctx.fillStyle = 'rgba(60,50,40,0.25)'; ctx.fillRect(x + ww * 0.55 + 20, y + wh + 10, 3, 60);
      }
    } else if (style === 'ribbon') {
      if (b === 0) glass(0, 0.9 * PXM, W, 1.15 * PXM);
      ctx.fillStyle = '#efece4';
      ctx.fillRect(bx, 0.9 * PXM, 5, 1.15 * PXM);
      ctx.fillRect(bx + 2 * PXM, 0.9 * PXM, 4, 1.15 * PXM);
      if (rnd() < 0.5) { ctx.fillStyle = 'rgba(230,224,210,0.95)'; ctx.fillRect(bx + 5, 0.9 * PXM, 2 * PXM - 5, 0.5 * PXM); }
      ctx.fillStyle = 'rgba(0,0,0,0.1)'; ctx.fillRect(0, 2.05 * PXM, W, 4);
    } else {
      const dw = 2.2 * PXM, dh = 2.2 * PXM, x = bx + 0.9 * PXM, y = 0.55 * PXM;
      glass(x, y, dw, dh);
      if (rnd() < 0.7) { ctx.fillStyle = ['#d9cfbd', '#c6b59a', '#e8e4da'][Math.floor(rnd() * 3)]; ctx.fillRect(x + dw * 0.5, y, dw * 0.5, dh); }
      frame(x, y, dw, dh, 5);
      ctx.fillStyle = '#f5f3ee'; ctx.fillRect(x + dw / 2 - 2, y, 4, dh);
      // balcony slab + rail
      ctx.fillStyle = 'rgba(0,0,0,0.22)'; ctx.fillRect(x - 20, y + dh, dw + 40, 12);
      ctx.fillStyle = '#ece9e1'; ctx.fillRect(x - 20, y + dh - 4, dw + 40, 8);
      ctx.fillStyle = '#2a2a2a';
      ctx.fillRect(x - 20, y + dh - 0.95 * PXM, dw + 40, 4);
      for (let s = x - 20; s < x + dw + 20; s += 9) ctx.fillRect(s, y + dh - 0.95 * PXM, 2, 0.95 * PXM);
      r.ctx.fillStyle = '#6a6a6a'; r.ctx.fillRect(x - 20, y + dh - 0.95 * PXM, dw + 40, 0.95 * PXM);
    }
    // weather streaks
    for (let s = 0; s < 3; s++) {
      const sx = bx + rnd() * 4 * PXM;
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, 'rgba(90,80,70,0.10)'); g.addColorStop(1, 'rgba(90,80,70,0)');
      ctx.fillStyle = g; ctx.fillRect(sx, 0, 3 + rnd() * 8, H);
    }
  }
  const map = toTex(c, true, true);
  const rough = toTex(r.c, false, true);
  return { map, rough };
}

export function towerTexture(kind: 'glass' | 'stone', seed: number) {
  const W = 256, H = 512; // 12 m × 24 m
  const rnd = mulberry32(seed);
  const { c, ctx } = canvas(W, H);
  const r = canvas(W, H);
  if (kind === 'glass') {
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#5f7689'); g.addColorStop(0.5, '#34485a'); g.addColorStop(1, '#4d6477');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    for (let f = 0; f < 6; f++) {
      const y = (f * H) / 6;
      ctx.fillStyle = 'rgba(40,52,62,0.55)'; ctx.fillRect(0, y, W, 9);
      for (let p = 0; p < 8; p++) {
        if (rnd() < 0.25) { ctx.fillStyle = `rgba(200,215,225,${0.15 + rnd() * 0.2})`; ctx.fillRect((p * W) / 8, y + 9, W / 8, H / 6 - 9); }
      }
    }
    ctx.fillStyle = 'rgba(30,38,46,0.6)';
    for (let m = 0; m < 8; m++) ctx.fillRect((m * W) / 8, 0, 2, H);
    r.ctx.fillStyle = '#262626'; r.ctx.fillRect(0, 0, W, H);
  } else {
    ctx.fillStyle = '#b8ac98'; ctx.fillRect(0, 0, W, H);
    for (let f = 0; f < 6; f++) for (let p = 0; p < 6; p++) {
      const x = p * (W / 6) + 8, y = f * (H / 6) + 18;
      ctx.fillStyle = rnd() < 0.2 ? '#7d8d99' : '#3b4752'; ctx.fillRect(x, y, W / 6 - 16, H / 6 - 34);
    }
    r.ctx.fillStyle = '#e0e0e0'; r.ctx.fillRect(0, 0, W, H);
  }
  return { map: toTex(c, true, true), rough: toTex(r.c, false, true) };
}

/** Palm atlas: left = fan leaf, right = dead-frond skirt. */
export function palmAtlas() {
  const W = 512, H = 256;
  const rnd = mulberry32(21);
  const { c, ctx } = canvas(W, H);
  ctx.clearRect(0, 0, W, H);
  // fan leaf (cx,cy) bottom-centre of left half
  const cx = 128, cy = 236;
  for (let i = 0; i < 46; i++) {
    const a = Math.PI * (1.05 + (i / 45) * 0.9) + (rnd() - 0.5) * 0.04;
    const len = 150 + rnd() * 70;
    const wBase = 5.5;
    const col = [`#4f6a2c`, `#5d7a33`, `#6c8a3a`, `#46602a`, '#7a8f42'][Math.floor(rnd() * 5)];
    ctx.fillStyle = col;
    ctx.beginPath();
    const px = Math.cos(a + Math.PI / 2), py = Math.sin(a + Math.PI / 2);
    ctx.moveTo(cx + px * wBase * 0.3, cy + py * wBase * 0.3);
    const mx = cx + Math.cos(a) * len * 0.55, my = cy + Math.sin(a) * len * 0.55;
    ctx.lineTo(mx + px * wBase, my + py * wBase);
    ctx.lineTo(cx + Math.cos(a + 0.02) * len, cy + Math.sin(a + 0.02) * len);
    ctx.lineTo(cx + Math.cos(a - 0.02) * len * 0.92, cy + Math.sin(a - 0.02) * len * 0.92);
    ctx.lineTo(mx - px * wBase, my - py * wBase);
    ctx.closePath(); ctx.fill();
  }
  // dead skirt strands
  for (let i = 0; i < 160; i++) {
    const x = 262 + rnd() * 236;
    const len = 150 + rnd() * 100;
    const shade = 90 + rnd() * 60;
    ctx.strokeStyle = `rgb(${shade + 40},${shade + 22},${shade - 10})`;
    ctx.lineWidth = 2 + rnd() * 4;
    ctx.beginPath(); ctx.moveTo(x, 4);
    ctx.quadraticCurveTo(x + (rnd() - 0.5) * 20, len * 0.5, x + (rnd() - 0.5) * 30, Math.min(H - 2, len));
    ctx.stroke();
  }
  const t = toTex(c);
  t.premultiplyAlpha = false;
  return t;
}

export function barkTexture() {
  const W = 64, H = 256;
  const rnd = mulberry32(31);
  const { c, ctx } = canvas(W, H);
  ctx.fillStyle = '#8a7a66'; ctx.fillRect(0, 0, W, H);
  for (let y = 0; y < H; y += 3 + rnd() * 3) {
    ctx.fillStyle = `rgba(${50 + rnd() * 40},${45 + rnd() * 30},${35 + rnd() * 25},${0.3 + rnd() * 0.4})`;
    ctx.fillRect(0, y, W, 1 + rnd() * 2);
  }
  for (let i = 0; i < 200; i++) {
    ctx.fillStyle = `rgba(160,150,135,${rnd() * 0.25})`;
    ctx.fillRect(rnd() * W, rnd() * H, 1 + rnd() * 6, 1);
  }
  return toTex(c, true, true);
}

export function softSprite(color: string, size = 128) {
  const { c, ctx } = canvas(size, size);
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, color); g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, size, size);
  return toTex(c);
}

export function cloudTexture(seed: number) {
  const W = 512, H = 160;
  const rnd = mulberry32(seed);
  const { c, ctx } = canvas(W, H);
  for (let i = 0; i < 70; i++) {
    const x = 60 + rnd() * (W - 120), y = 60 + rnd() * 50 - Math.abs(x - W / 2) * 0.08;
    const r = 20 + rnd() * 50;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(255,255,255,${0.1 + rnd() * 0.12})`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  return toTex(c);
}

export function louverTexture() {
  const W = 256, H = 256;
  const { c, ctx } = canvas(W, H);
  ctx.fillStyle = '#c9c4b8'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#8c877c';
  for (let y = 20; y < H - 20; y += 9) ctx.fillRect(16, y, W - 32, 4);
  ctx.strokeStyle = '#a19c90'; ctx.lineWidth = 4; ctx.strokeRect(10, 10, W - 20, H - 20);
  ctx.fillStyle = 'rgba(120,80,40,0.25)';
  for (let i = 0; i < 6; i++) ctx.fillRect(20 + i * 37, H - 40, 6, 40);
  return toTex(c);
}

export function grilleTexture() {
  const S = 256;
  const { c, ctx } = canvas(S, S);
  ctx.fillStyle = '#1c1c1c'; ctx.fillRect(0, 0, S, S);
  ctx.strokeStyle = '#8f8a80'; ctx.lineWidth = 3;
  for (let r = 14; r < S / 2; r += 14) { ctx.beginPath(); ctx.arc(S / 2, S / 2, r, 0, 7); ctx.stroke(); }
  for (let a = 0; a < 8; a++) {
    ctx.beginPath(); ctx.moveTo(S / 2, S / 2);
    ctx.lineTo(S / 2 + Math.cos(a * 0.785) * S / 2, S / 2 + Math.sin(a * 0.785) * S / 2); ctx.stroke();
  }
  return toTex(c);
}
