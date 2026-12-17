import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Game, Phase, LandEvent } from './engine/Game';
import { composeCard, canvasToBlob, shareFile, shareLink, copyText, platformDownloads } from './engine/share';
import { api, ApiError, Row, fmtTime, store } from './engine/api';
import logoUrl from './assets/mute-logo.png';
import loaderUrl from './assets/loader-m.webp';

const inFrame = window.top !== window.self;
// Public link used on the share card and in "Challenge a friend".
const PUBLIC_URL: string = import.meta.env.VITE_PUBLIC_URL || 'https://claude.ai/artifact/3PkYAFMMGVit2rn61H9dJg';
const gameUrl = () => (inFrame || !location.protocol.startsWith('http') ? PUBLIC_URL : location.href.split(/[?#]/)[0]);
const manual = new URLSearchParams(location.search).has('test');
const CONSENT = 'Yes, send me MUTE news and offers by email. I can unsubscribe any time.';

type Sheet = null | 'board' | 'claim';

export default function App() {
  const mount = useRef<HTMLDivElement>(null);
  const game = useRef<Game | null>(null);
  const scoreRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<HTMLDivElement>(null);
  const calloutsRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const runId = useRef<Promise<string | null> | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [score, setScore] = useState<{ v: number; label: string } | null>(null);
  const [sound, setSound] = useState(true);
  const [video, setVideo] = useState<{ blob: Blob; mime: string } | null>(null);
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState(false);
  const [clock, setClock] = useState(0);
  const [hintGone, setHintGone] = useState(false);
  const [timeMs, setTimeMs] = useState(0);
  const [name, setName] = useState(store.get('name'));
  const [posted, setPosted] = useState<{ rank: number; total: number } | null>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [period, setPeriod] = useState<'week' | 'all'>('week');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [boardErr, setBoardErr] = useState('');
  const [email, setEmail] = useState(store.get('email'));
  const [consent, setConsent] = useState(false);
  const [code, setCode] = useState<{ code: string; label: string } | null>(null);
  const [claimErr, setClaimErr] = useState('');
  const [top1, setTop1] = useState<Row | null>(null);

  useEffect(() => {
    if (!mount.current || game.current) return;
    const g = new Game(mount.current, {
      onPhase: (p) => {
        setPhase(p);
        if (p === 'play') { setScore(null); setVideo(null); setPosted(null); setSheet(null); setCode(null); }
        if (p === 'final') setTimeMs(g.elapsedMs);
      },
      onRoundStart: () => { setHintGone(false); runId.current = api.start().then((r) => r.run_id).catch(() => null); },
      onScore: (v, label) => setScore({ v, label }),
      onVideoReady: (blob, mime) => setVideo({ blob, mime }),
      onLand: (e) => { setHintGone(true); showCallout(calloutsRef.current, e, timerRef.current); },
    }, manual);
    game.current = g;
    (window as unknown as { __mute: Game }).__mute = g;
    g.init();
  }, []);

  // live round timer
  useEffect(() => {
    if (phase !== 'play') return;
    let raf = 0;
    // write the text directly (no React re-render every frame); only when the shown value changes
    let last = '';
    const tick = () => {
      const t = fmtTime(game.current?.elapsedMs ?? 0);
      if (t !== last && timerRef.current) { timerRef.current.textContent = t; last = t; }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [phase]);

  const tap = useCallback((e?: { preventDefault(): void }) => { e?.preventDefault(); game.current?.tap(); }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (e.code === 'Space' || e.code === 'Enter') { e.preventDefault(); tap(); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [tap]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 2400); return () => clearTimeout(t); }, [toast]);


  const errText = (e: unknown) => {
    const c = e instanceof ApiError ? e.code : 'server';
    return ({ offline: 'Scores are available on the public game link.', bad_name: 'Pick another name (2–16 letters).', bad_email: 'That email doesn’t look right.', already_submitted: 'Score already posted.', slow_down: 'Too many plays — try again in a minute.' } as Record<string, string>)[c] || 'Something went wrong. Try again.';
  };

  async function postScore(rid: string) {
    const g = game.current!;
    const r = await api.submit(rid, name.trim(), g.offsets, g.elapsedMs);
    store.set('name', r.nickname); setName(r.nickname);
    setPosted({ rank: r.rank, total: r.total });
  }

  async function openBoard(p = period) {
    setSheet('board'); setPeriod(p); setRows(null); setBoardErr('');
    try { setRows((await api.top(p)).rows); } catch (e) { setBoardErr(errText(e)); }
  }

  async function claim() {
    const rid = runId.current ? await runId.current : null;
    if (!rid) { setClaimErr(errText(new ApiError('offline'))); return; }
    setBusy(true); setClaimErr('');
    try {
      if (!posted) await postScore(rid);
      const r = await api.claim(rid, email.trim(), consent, consent ? CONSENT : '');
      store.set('email', email.trim());
      setCode(r);
    } catch (e) { setClaimErr(errText(e)); }
    finally { setBusy(false); }
  }

  const stop = (e: React.PointerEvent | React.MouseEvent) => e.stopPropagation();
  const makeCard = async () => {
    const g = game.current!;
    return canvasToBlob(composeCard(g.renderCardFrame(), score?.v ?? g.score, score?.label ?? '', gameUrl(), fmtTime(timeMs)));
  };
  const text = () => `I’m ${score?.v ?? 0}% together in ${fmtTime(timeMs)}. Beat that. MUTE — Get It Together.`;
  const msg = (r: string, what: string) => (r === 'saved' || r === 'downloaded' ? `${what} SAVED` : r === 'shared' || r === 'cancelled' ? '' : `OPEN ON A PHONE OR COMPUTER TO SAVE THE ${what}`);
  const fileName = (ext: string) => `mute-${score?.v ?? 0}-percent-together.${ext}`;

  const challenge = async () => {
    if (busy) return; setBusy(true);
    try {
      const blob = await makeCard();
      if (inFrame || (await platformDownloads())) {
        const copied = await copyText(`${text()} ${gameUrl()}`);
        const r = await shareFile(blob, fileName('png'), text(), gameUrl());
        setToast(copied ? (r === 'saved' ? 'LINK COPIED · CARD SAVED' : 'LINK COPIED') : msg(r, 'CARD'));
      } else {
        const r = await shareFile(blob, fileName('png'), text(), gameUrl());
        if (r === 'downloaded') { const l = await shareLink(text(), gameUrl()); setToast(l === 'copied' ? 'CARD SAVED · LINK COPIED' : 'CARD SAVED'); }
      }
    } finally { setBusy(false); }
  };
  const saveImage = async () => { if (busy) return; setBusy(true); try { setToast(msg(await shareFile(await makeCard(), fileName('png'), text(), gameUrl()), 'IMAGE')); } finally { setBusy(false); } };
  const saveVideo = async () => { if (!video) return; setToast(msg(await shareFile(video.blob, fileName(video.mime.includes('mp4') ? 'mp4' : 'webm'), text(), gameUrl()), 'VIDEO')); };
  const toggleSound = (e: React.PointerEvent) => { e.stopPropagation(); const on = !sound; setSound(on); game.current?.audio.setEnabled(on); };

  const showTitle = phase === 'intro' || phase === 'loading';
  // tell the engine how much room the bottle has between the score card and the buttons
  useLayoutEffect(() => {
    if (phase !== 'reveal' && phase !== 'result') return;
    const measure = () => {
      const sc = scoreRef.current, m = mount.current;
      if (!sc || !m) return;
      const par = sc.offsetParent as HTMLElement | null;
      const off = par ? par.getBoundingClientRect().top - m.getBoundingClientRect().top : 0;
      const parH = par ? par.clientHeight : m.clientHeight;
      const top = off + sc.offsetTop + sc.offsetHeight;
      const en = endRef.current;
      const bottom = off + (en ? en.offsetTop : parH - 92);
      game.current?.setResultBand(top, bottom);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [phase, score]);

  return (
    <>
      <div className="stage" ref={mount} onPointerDown={(e) => { if (phase === 'intro' || phase === 'play') tap(e); }} />
      <div className="overlay">
        {showTitle && (
          <div className="titleCard">
            <img className="logo" src={logoUrl} alt="mute." />
            <div className="lbl">GET IT TOGETHER · UNLOCK 10% OFF</div>
          </div>
        )}
        {phase === 'intro' && (
          <div className="introCard" onPointerDown={stop}>
            <button className="btn lime play" onClick={() => tap()}>
              PLAY
              <svg viewBox="0 0 24 24" fill="#0b0b0b" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" /></svg>
            </button>
          </div>
        )}
        {(phase === 'play' || phase === 'final') && <div className="timer" ref={timerRef}>{fmtTime(phase === 'final' ? timeMs : clock)}</div>}
        <div className="callouts" ref={calloutsRef} />
        {phase === 'play' && <div className={`hint${hintGone ? ' gone' : ''}`}><b>TAP</b> TO DROP · STACK THE PERFECT BOTTLE</div>}
        {score && (phase === 'reveal' || phase === 'result') && (
          <>
            <div className="scoreCard" ref={scoreRef}>
              <div className="col">
                <div className="pct"><CountUp to={score.v} /><span>%</span></div>
                <div className="cap">TOGETHER</div>
              </div>
              <div className="sep" />
              <div className="col">
                <div className="stime">{fmtTime(timeMs).replace(/s$/, '')}<span>s</span></div>
                <div className="cap">TIME</div>
              </div>
            </div>
          </>
        )}
        {phase === 'result' && !sheet && (
          <div className="endCard" ref={endRef} onPointerDown={stop}>
            <button className="btn lime" onClick={() => { setSheet('claim'); setClaimErr(''); }}>{code ? 'SEE MY 10% CODE' : 'GET 10% OFF'}</button>
            <button className="replay" aria-label="Play again" onClick={() => game.current?.playAgain()}>
              <svg viewBox="0 0 24 24" fill="none" stroke="#0b0b0b" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7" /><path d="M3 4v5h5" /></svg>
            </button>
          </div>
        )}
        {sheet && (
          <div className="sheetWrap" onPointerDown={stop} onClick={() => setSheet(null)}>
            <div className="sheet" onClick={(e) => e.stopPropagation()}>
              <button className="close" aria-label="Close" onClick={() => setSheet(null)}>×</button>
              {sheet === 'board' && (
                <>
                  <h2>LEADERBOARD</h2>
                  <div className="tabs">
                    <button className={period === 'week' ? 'on' : ''} onClick={() => openBoard('week')}>THIS WEEK</button>
                    <button className={period === 'all' ? 'on' : ''} onClick={() => openBoard('all')}>ALL TIME</button>
                  </div>
                  <div className="note">Ranked by accuracy. Faster time wins ties.</div>
                  {boardErr ? <div className="err">{boardErr}</div> : !rows ? <div className="muted">Loading…</div> : rows.length === 0 ? <div className="muted">No scores yet. Be the first.</div> : (
                    <ol className="board">
                      {rows.map((r, i) => (
                        <li key={i} className={r.nickname === name ? 'me' : ''}>
                          <span className="n">{i + 1}</span><span className="who">{r.nickname}</span><span className="pc">{r.score}%</span><span className="t">{fmtTime(r.time_ms)}</span>
                        </li>
                      ))}
                    </ol>
                  )}
                </>
              )}
              {sheet === 'claim' && (code ? (
                <>
                  <h2>{code.label}</h2>
                  <div className="code">{code.code}</div>
                  <button className="btn lime" onClick={async () => setToast((await copyText(code.code)) ? 'CODE COPIED' : code.code)}>COPY CODE</button>
                  <div className="note">Use it at checkout. One use per customer.</div>
                </>
              ) : (
                <form onSubmit={(e) => { e.preventDefault(); claim(); }}>
                  <h2>GET 10% OFF</h2>
                  <div className="note">Enter your name and email to unlock your code.</div>
                  {!posted && <input id="nick2" className="field" value={name} maxLength={16} placeholder="NAME" autoComplete="nickname" onChange={(e) => setName(e.target.value)} />}
                  <input id="email" type="email" inputMode="email" autoComplete="email" placeholder="EMAIL" value={email} onChange={(e) => setEmail(e.target.value)} />
                  <label className="check"><input id="consent" type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /> <span>{CONSENT}</span></label>
                  {claimErr && <div className="err">{claimErr}</div>}
                  <button className="btn lime" disabled={busy || (!posted && name.trim().length < 2) || !email.includes('@')}>UNLOCK MY CODE</button>
                  <div className="fine">We store your email, name and score to give you the code{consent ? ' and to send you MUTE emails' : ''}.</div>
                </form>
              ))}
            </div>
          </div>
        )}
        {toast && <div className="toast">{toast}</div>}
      </div>
      {phase === 'play' && (
        <button className="restart" aria-label="Back to start" onPointerDown={(e) => { e.stopPropagation(); game.current?.toHome(); }}>
          <svg viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7" /><path d="M3 4v5h5" /></svg>
        </button>
      )}
      {phase !== 'loading' && (
        <button className="sound" aria-label={sound ? 'Mute sound' : 'Unmute sound'} onPointerDown={toggleSound}>
          <svg viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 9v6h4l5 4V5L8 9H4z" fill="#fff" />
            {sound ? <><path d="M16.5 8.5a5 5 0 0 1 0 7" /><path d="M19 6a8.5 8.5 0 0 1 0 12" /></> : <><path d="M17 9l5 6" /><path d="M22 9l-5 6" /></>}
          </svg>
        </button>
      )}
      <div className={`loading ${phase === 'loading' ? '' : 'hide'}`}><img className="mark" src={loaderUrl} alt="mute." /></div>
    </>
  );
}

/**
 * Per-drop callout ("PERFECT", "ON FIRE ×3"...). Plain DOM, outside React, animated only with
 * transform + opacity through the Web Animations API, so it runs on the compositor and never
 * re-renders the UI or touches the WebGL frame.
 */
function showCallout(host: HTMLDivElement | null, e: LandEvent, timer: HTMLElement | null) {
  if (!host) return;
  const pool = host.children;
  let el = Array.from(pool).find((c) => !(c as HTMLElement).dataset.busy) as HTMLDivElement | undefined;
  if (!el) {
    if (pool.length < 3) { el = document.createElement('div'); host.appendChild(el); }
    else { el = pool[0] as HTMLDivElement; el.getAnimations().forEach((a) => a.cancel()); host.appendChild(el); }
  }
  el.className = `callout t-${e.tier}`;
  el.textContent = e.text;
  el.dataset.busy = '1';
  // pops up just above the slice that just landed, then rises past the spot where the next
  // slice hovers and fades out there
  const w = el.offsetWidth, h = el.offsetHeight, W = host.clientWidth;
  const cx = (e.x + e.xl) / 2;
  const top0 = e.yt - h - 8;
  el.style.left = `${Math.min(W - 6 - w, Math.max(6, cx - w / 2))}px`;
  el.style.top = `${top0}px`;
  // end halfway between the next slice's hover spot and the timer
  const hostTop = host.getBoundingClientRect().top;
  const timerBottom = timer ? timer.getBoundingClientRect().bottom - hostTop : 56;
  const endCenter = (timerBottom + e.yh) / 2;
  const rise = Math.max(60, top0 - (endCenter - h / 2));
  const fire = e.tier === 'fire', big = fire || e.tier === 'perfect';
  const dur = Math.min(1250, (fire ? 820 : big ? 780 : 740) + rise * 0.9);
  // one continuous rise from the slice to the end point; on the way: fade in → grow a little →
  // settle back → fade away
  const Y = (f: number) => `translateY(${(-rise * f).toFixed(1)}px)`;
  const a = el.animate([
    { transform: `${Y(0)} scale(.9)`, opacity: 0 },
    { transform: `${Y(0.2)} scale(1)`, opacity: 1, offset: 0.16 },
    { transform: `${Y(0.5)} scale(1.16)`, opacity: 1, offset: 0.42 },
    { transform: `${Y(0.74)} scale(1)`, opacity: 1, offset: 0.66 },
    { transform: `${Y(1)} scale(1)`, opacity: 0 },
  ], { duration: dur, easing: 'linear', fill: 'forwards' });
  a.onfinish = a.oncancel = () => { delete el!.dataset.busy; };
}

function CountUp({ to }: { to: number }) {
  const [v, setV] = useState(0);
  useEffect(() => {
    let raf = 0; const t0 = performance.now(), d = 650;
    const tick = (t: number) => { const k = Math.min(1, (t - t0) / d); setV(Math.round(to * (1 - Math.pow(1 - k, 3)))); if (k < 1) raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [to]);
  return <>{v}</>;
}
