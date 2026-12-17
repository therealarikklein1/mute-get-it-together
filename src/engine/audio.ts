/*
 * Audio: original synthesized SFX (WebAudio) + licensed track integration point.
 *
 * ─── MUSIC INTEGRATION POINT ──────────────────────────────────────────────
 * Song: THE FLAKERS — "I Got Your Back, Bro."  (file not supplied yet)
 * Drop the MP3 next to index.html at the path below and it will play from the
 * first tap, loop through the game and the reveal, and be included in exported
 * videos. If the file is missing the game runs with SFX only — no substitute.
 * ──────────────────────────────────────────────────────────────────────────
 */
import musicUrl from '../assets/music.mp3';

export class AudioEngine {
  ctx: AudioContext | null = null;
  master!: GainNode;
  sfx!: GainNode;
  musicGain!: GainNode;
  recordDest: MediaStreamAudioDestinationNode | null = null;
  music: HTMLAudioElement | null = null;
  ambience: HTMLAudioElement | null = null;
  musicAvailable: boolean | null = null;
  enabled = true;
  /** Recorded shower ambience (plate mode); falls back to synthesized hiss. */
  ambienceUrl = '';
  private noise!: AudioBuffer;

  /** Must be called from a user gesture. */
  unlock() {
    // iOS: play through the ring/silent switch like a video would (Safari 16.4+)
    try { const n = navigator as unknown as { audioSession?: { type: string } }; if (n.audioSession) n.audioSession.type = 'playback'; } catch { /* */ }
    if (this.ctx) { if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {}); this.kick(); return; }
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    ctx.resume().catch(() => {});
    this.kick();
    // in-app browsers (Instagram) can suspend/interrupt audio: wake it on the next touch
    const wake = () => { if (this.ctx && this.ctx.state !== 'running' && !document.hidden) this.ctx.resume().catch(() => {}); };
    window.addEventListener('pointerdown', wake, true);
    window.addEventListener('touchend', wake, true);
    this.master = ctx.createGain();
    this.master.gain.value = this.enabled ? 1 : 0;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10; comp.ratio.value = 3;
    this.master.connect(comp).connect(ctx.destination);
    try { this.recordDest = ctx.createMediaStreamDestination(); comp.connect(this.recordDest); } catch { this.recordDest = null; }
    this.sfx = ctx.createGain(); this.sfx.gain.value = 0.9; this.sfx.connect(this.master);
    this.musicGain = ctx.createGain(); this.musicGain.gain.value = 1; this.musicGain.connect(this.master);
    const len = ctx.sampleRate * 1.0;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.startMusic();
    this.startShower();
  }

  /** Continuous soft shower hiss under everything. */
  private startShower() {
    const ctx = this.ctx!;
    if (this.ambienceUrl) {
      // gapless loop of the running-shower recording (decoded, not an <audio> element)
      const bin = atob(this.ambienceUrl.slice(this.ambienceUrl.indexOf(',') + 1));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      ctx.decodeAudioData(bytes.buffer).then((buf) => {
        const src = ctx.createBufferSource();
        src.buffer = buf; src.loop = true;
        src.loopStart = 0.06; src.loopEnd = buf.duration - 0.06; // skip MP3 encoder padding
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, ctx.currentTime);
        g.gain.exponentialRampToValueAtTime(0.22, ctx.currentTime + 1.2);
        src.connect(g).connect(this.master);
        src.start(0, 0.06);
      }).catch(() => { /* no ambience */ });
      return;
    }
    const s = ctx.createBufferSource(); s.buffer = this.noise; s.loop = true;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 500;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 5200;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, ctx.currentTime); g.gain.exponentialRampToValueAtTime(0.035, ctx.currentTime + 1.5);
    s.connect(hp).connect(lp).connect(g).connect(this.master);
    s.start();
  }

  /** A silent blip started inside the tap itself; iOS needs one to open the audio output. */
  private silentEl: HTMLAudioElement | null = null;
  private kick() {
    // older iOS: a looping silent <audio> element moves the page onto the media channel, so the
    // ring/silent switch no longer mutes the game
    if (!this.silentEl) {
      const n = 4410, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
      const w = (o: number, t: string) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
      w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true);
      v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 44100, true); v.setUint32(28, 88200, true);
      v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
      const el = new Audio(URL.createObjectURL(new Blob([buf], { type: 'audio/wav' })));
      el.loop = true; el.setAttribute('playsinline', ''); el.volume = 0.01;
      this.silentEl = el;
    }
    this.silentEl.play().catch(() => {});
    const ctx = this.ctx; if (!ctx) return;
    try { const b = ctx.createBuffer(1, 1, 22050); const src = ctx.createBufferSource(); src.buffer = b; src.connect(ctx.destination); src.start(0); } catch { /* */ }
  }

  private musicBuf: AudioBuffer | null = null;
  private musicSrc: { src: AudioBufferSourceNode; g: GainNode } | null = null;
  private wantMusic = true;

  private startMusic() {
    // THE FLAKERS — "I Got Your Back, Bro." mixed as if playing from a speaker in the next room:
    // the file is pre-filtered (muffled + tiled-room echo); here it loops gaplessly under the shower.
    const ctx = this.ctx!;
    const bin = atob(musicUrl.slice(musicUrl.indexOf(',') + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    ctx.decodeAudioData(bytes.buffer).then((buf) => {
      this.musicBuf = buf;
      this.musicAvailable = true;
      if (this.wantMusic) this.playMusic();
    }).catch(() => { this.musicAvailable = false; });
  }

  /** Start the track from the top (fades in). */
  playMusic() {
    this.wantMusic = true;
    const ctx = this.ctx;
    if (!ctx || !this.musicBuf || this.musicSrc) return;
    const src = ctx.createBufferSource();
    src.buffer = this.musicBuf; src.loop = true;
    src.loopStart = 0.05; src.loopEnd = this.musicBuf.duration - 0.05;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.68, ctx.currentTime + 1.5);
    src.connect(g).connect(this.musicGain);
    src.start(0, 0.05);
    this.musicSrc = { src, g };
  }

  /** Fade the track out and stop it (home screen). */
  stopMusic() {
    this.wantMusic = false;
    const ctx = this.ctx, m = this.musicSrc;
    if (!ctx || !m) return;
    this.musicSrc = null;
    m.g.gain.cancelScheduledValues(ctx.currentTime);
    m.g.gain.setValueAtTime(m.g.gain.value, ctx.currentTime);
    m.g.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.5);
    m.src.stop(ctx.currentTime + 0.55);
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    if (this.ctx) this.master.gain.setTargetAtTime(on ? 1 : 0, this.ctx.currentTime, 0.05);
    if (this.music) this.music.muted = !on;
    if (this.ambience) this.ambience.muted = !on;
  }

  suspend() { this.ctx?.suspend(); this.silentEl?.pause(); this.music?.pause(); this.ambience?.pause(); }
  resume() { this.ctx?.resume(); this.silentEl?.play().catch(() => {}); this.ambience?.play().catch(() => {}); if (this.music && this.musicAvailable !== false) this.music.play().catch(() => {}); }

  private env(g: GainNode, t: number, peak: number, attack: number, decay: number) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }
  private noiseBurst(t: number, freq: number, q: number, peak: number, decay: number, type: BiquadFilterType = 'bandpass') {
    const ctx = this.ctx!;
    const s = ctx.createBufferSource(); s.buffer = this.noise;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain(); this.env(g, t, peak, 0.002, decay);
    s.connect(f).connect(g).connect(this.sfx);
    s.start(t, Math.random() * 0.5); s.stop(t + decay + 0.05);
  }
  private tone(t: number, type: OscillatorType, f0: number, f1: number, peak: number, attack: number, decay: number, glide = 0.06) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(f1, t + glide);
    const g = ctx.createGain(); this.env(g, t, peak, attack, decay);
    o.connect(g).connect(this.sfx);
    o.start(t); o.stop(t + attack + decay + 0.05);
  }

  /** Matte-plastic contact. progress 0..1 raises pitch slightly as the bottle grows. */
  impact(progress: number, accuracy: number, streak = 0) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.005;
    const p = Math.pow(2, (progress * 7) / 12);
    this.tone(t, 'sine', 210 * p, 105 * p, 0.55, 0.002, 0.13);
    this.tone(t, 'triangle', 640 * p, 520 * p, 0.12, 0.001, 0.06, 0.03);
    this.noiseBurst(t, 2400, 1.1, 0.32, 0.03);
    this.noiseBurst(t, 600, 0.8, 0.12, 0.06, 'lowpass');
    if (accuracy > 0.985) {
      // soft lime "lock" chime for exceptional placement
      // the chime climbs two semitones per perfect in a row (capped), so a streak sounds like one
      const c = p * Math.pow(2, (Math.min(Math.max(streak - 1, 0), 6) * 2) / 12);
      this.tone(t + 0.02, 'sine', 1318.5 * c, 1318.5 * c, 0.07, 0.004, 0.5, 0.01);
      this.tone(t + 0.03, 'sine', 1975.5 * c, 1975.5 * c, 0.04, 0.004, 0.42, 0.01);
      if (streak >= 3) this.tone(t + 0.09, 'sine', 2637 * c, 2637 * c, 0.03, 0.004, 0.35, 0.01);
    }
  }

  /** Flip-top cap: deeper body + double snap. */
  capLand(accuracy: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.005;
    this.tone(t, 'sine', 170, 70, 0.7, 0.002, 0.22, 0.1);
    this.noiseBurst(t, 3200, 1.6, 0.35, 0.02);
    this.noiseBurst(t + 0.045, 4200, 2, 0.28, 0.018);
    this.noiseBurst(t, 300, 0.7, 0.2, 0.15, 'lowpass');
    const ch = accuracy > 0.9 ? [523.25, 659.25, 783.99, 1046.5] : [523.25, 622.25, 783.99];
    ch.forEach((f, i) => this.tone(t + 0.12 + i * 0.035, 'sine', f, f, 0.05, 0.01, 1.3, 0.01));
  }

  whoosh() {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const s = ctx.createBufferSource(); s.buffer = this.noise;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 0.9;
    f.frequency.setValueAtTime(500, t); f.frequency.exponentialRampToValueAtTime(1800, t + 0.18);
    const g = ctx.createGain(); this.env(g, t, 0.035, 0.06, 0.15);
    s.connect(f).connect(g).connect(this.sfx);
    s.start(t); s.stop(t + 0.3);
  }

  reveal() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.noiseBurst(t, 900, 0.4, 0.04, 1.6, 'lowpass');
  }
}

function blobUrl(url: string, type: string) {
  const bin = atob(url.slice(url.indexOf(',') + 1));
  const b = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([b], { type }));
}
