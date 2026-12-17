export function composeCard(frame: HTMLCanvasElement, score: number, label: string, url: string, time = '') {
  const W = 1080, H = 1920;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(frame, 0, 0);
  let g = ctx.createLinearGradient(0, 0, 0, 520);
  g.addColorStop(0, 'rgba(0,0,0,0.55)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, 520);
  g = ctx.createLinearGradient(0, H - 760, 0, H);
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(0.45, 'rgba(0,0,0,0.6)'); g.addColorStop(1, 'rgba(0,0,0,0.85)');
  ctx.fillStyle = g; ctx.fillRect(0, H - 760, W, 760);

  const spaced = (text: string, x: number, y: number, font: string, spacing: number, color: string, align: 'center' | 'left' = 'center') => {
    ctx.font = font; ctx.fillStyle = color; ctx.textBaseline = 'alphabetic';
    const chars = [...text];
    const widths = chars.map((ch) => ctx.measureText(ch).width);
    const total = widths.reduce((a, b) => a + b, 0) + spacing * (chars.length - 1);
    let cx = align === 'center' ? x - total / 2 : x;
    chars.forEach((ch, i) => { ctx.fillText(ch, cx, y); cx += widths[i] + spacing; });
  };
  spaced('MUTE', W / 2, 150, '900 92px Inter, Arial, sans-serif', 26, '#ffffff');
  spaced('GET IT TOGETHER', W / 2, 212, '600 30px Inter, Arial, sans-serif', 12, 'rgba(255,255,255,0.82)');
  ctx.fillStyle = '#a7da2c'; ctx.fillRect(W / 2 - 60, 244, 120, 5);

  spaced(`I’M ${score}% TOGETHER.`, W / 2, H - 330, '900 84px Inter, Arial, sans-serif', 2, '#ffffff');
  spaced(time ? `${label}  ·  ${time}` : label, W / 2, H - 250, '700 38px Inter, Arial, sans-serif', 6, '#b8ec3a');
  spaced('HOW ABOUT YOU?', W / 2, H - 160, '600 40px Inter, Arial, sans-serif', 10, 'rgba(255,255,255,0.9)');
  if (url) spaced(url.replace(/^https?:\/\//, '').slice(0, 48), W / 2, H - 80, '500 26px Inter, Arial, sans-serif', 2, 'rgba(255,255,255,0.55)');
  return c;
}

export const canvasToBlob = (c: HTMLCanvasElement) =>
  new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('blob'))), 'image/png'));

export function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}

type Downloads = { save(r: { filename: string; data: Blob }): Promise<{ status: string }> };
let dl: Promise<Downloads | null> | null = null;
/** claude.ai artifact downloads capability (null outside claude.ai or for outside viewers). */
export function platformDownloads() {
  if (!dl) {
    const c = (window as unknown as { claude?: { use(n: string): Promise<unknown> } }).claude;
    dl = c?.use ? (c.use('downloads') as Promise<Downloads | null>).catch(() => null) : Promise.resolve(null);
  }
  return dl;
}
platformDownloads();

export type SaveResult = 'saved' | 'shared' | 'downloaded' | 'cancelled' | 'unavailable';

/** Save/share a file: claude.ai downloads → Web Share → plain download link. */
export async function shareFile(blob: Blob, name: string, text: string, url: string): Promise<SaveResult> {
  const d = await platformDownloads();
  if (d) {
    try { await d.save({ filename: name, data: blob }); return 'saved'; }
    catch (e) { const code = (e as { code?: string }).code; if (code === 'declined') return 'cancelled'; }
  }
  const file = new File([blob], name, { type: blob.type });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.share && nav.canShare?.({ files: [file] })) {
    try { await nav.share({ files: [file], text: url ? `${text} ${url}` : text }); return 'shared'; }
    catch (e) { if ((e as Error).name === 'AbortError') return 'cancelled'; }
  }
  try { download(blob, name); return 'downloaded'; } catch { return 'unavailable'; }
}

export async function copyText(t: string) {
  try { await navigator.clipboard.writeText(t); return true; } catch { return false; }
}

export async function shareLink(text: string, url: string): Promise<'shared' | 'copied' | 'cancelled' | 'none'> {
  if (navigator.share) {
    try { await navigator.share({ text, url }); return 'shared'; } catch (e) { if ((e as Error).name === 'AbortError') return 'cancelled'; }
  }
  return (await copyText(`${text} ${url}`)) ? 'copied' : 'none';
}
