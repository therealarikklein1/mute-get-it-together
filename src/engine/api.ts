// Client for the MUTE game API (Supabase edge function "game").
// The anon key is public by design; all writes are validated server-side.
const URL_ = 'https://nhbgsttrfgdbhdonprpx.supabase.co/functions/v1/game';
const ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5oYmdzdHRyZmdkYmhkb25wcnB4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc0ODYwMjksImV4cCI6MjExMzA2MjAyOX0.9Jjz5vCoiavxJGzKrlk-yFbmcz6JDFKXjTd70saOxfA';

export interface Row { nickname: string; score: number; time_ms: number; created_at: string }
export class ApiError extends Error { constructor(public code: string) { super(code); } }

async function call<T>(body: Record<string, unknown>): Promise<T> {
  let res: Response;
  try {
    res = await fetch(URL_, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ANON}`, apikey: ANON },
      body: JSON.stringify(body),
    });
  } catch { throw new ApiError('offline'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError((data as { error?: string }).error || 'server');
  return data as T;
}

export const api = {
  start: () => call<{ run_id: string }>({ action: 'start' }),
  submit: (run_id: string, nickname: string, offsets: number[], time_ms: number) =>
    call<{ score: number; nickname: string; rank: number; total: number }>({ action: 'submit', run_id, nickname, offsets, time_ms }),
  top: (period: 'week' | 'all') => call<{ rows: Row[] }>({ action: 'top', period }),
  claim: (run_id: string, email: string, marketing_consent: boolean, consent_text: string) =>
    call<{ code: string; label: string }>({ action: 'claim', run_id, email, marketing_consent, consent_text }),
};

export const fmtTime = (ms: number) => {
  const s = ms / 1000;
  return s < 60 ? `${s.toFixed(2)}s` : `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
};

export const store = {
  get(k: string) { try { return localStorage.getItem('mute.' + k) || ''; } catch { return ''; } },
  set(k: string, v: string) { try { localStorage.setItem('mute.' + k, v); } catch { /* private mode */ } },
};
