// MUTE — Get It Together: public game API (start a run, submit, leaderboard, claim 10%).
// The browser never touches tables directly; this function holds the service role.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const PIECES = [12, 17]; // player-placed pieces: 11 body slices + cap (17 = older 16-slice build, still accepted)
const AMP = 1.46;

// Must match scoreFromOffsets() in the game.
function score(offsets: number[]) {
  const acc = offsets.map((d) => Math.min(1, Math.max(0, 1 - Math.max(0, Math.abs(d) - 0.02) / 1.2)));
  return Math.round((100 * acc.reduce((a, b) => a + b, 0)) / acc.length);
}

const BLOCKED = ["fuck", "shit", "cunt", "nigg", "fag", "rape", "hitler", "nazi", "bitch", "whore", "slut", "dick", "pussy", "cock"];
function cleanName(raw: unknown) {
  const n = String(raw ?? "").replace(/[^\p{L}\p{N} _.\-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 16);
  if (n.length < 2) return null;
  const flat = n.toLowerCase().replace(/[^a-z]/g, "").replace(/0/g, "o").replace(/1/g, "i").replace(/3/g, "e").replace(/4/g, "a").replace(/5/g, "s");
  if (BLOCKED.some((b) => flat.includes(b))) return null;
  return n;
}

async function ipHash(req: Request) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "unknown";
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("mute-salt:" + ip));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method" }, 405);
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }

  try {
    switch (body.action) {
      case "start": {
        const ip = await ipHash(req);
        const since = new Date(Date.now() - 60_000).toISOString();
        const { count } = await db.from("runs").select("id", { count: "exact", head: true }).eq("ip_hash", ip).gte("started_at", since);
        if ((count ?? 0) > 30) return json({ error: "slow_down" }, 429);
        const { data, error } = await db.from("runs").insert({ ip_hash: ip }).select("id").single();
        if (error) throw error;
        return json({ run_id: data.id });
      }

      case "submit": {
        const runId = String(body.run_id ?? "");
        const name = cleanName(body.nickname);
        if (!name) return json({ error: "bad_name" }, 400);
        const offs = body.offsets;
        if (!Array.isArray(offs) || !PIECES.includes(offs.length) || !offs.every((x) => typeof x === "number" && isFinite(x) && Math.abs(x) <= AMP))
          return json({ error: "bad_offsets" }, 400);
        const timeMs = Math.round(Number(body.time_ms));
        if (!(timeMs >= 3500 && timeMs <= 600000)) return json({ error: "bad_time" }, 400);

        const { data: run } = await db.from("runs").select("id, started_at, submitted").eq("id", runId).maybeSingle();
        if (!run) return json({ error: "no_run" }, 400);
        if (run.submitted) return json({ error: "already_submitted" }, 409);
        const elapsed = Date.now() - new Date(run.started_at).getTime();
        // the client timer starts after the run is opened, so it can't exceed real elapsed time
        if (timeMs > elapsed + 2000) return json({ error: "bad_time" }, 400);
        if (elapsed > 30 * 60_000) return json({ error: "expired" }, 400);

        const s = score(offs as number[]);
        await db.from("runs").update({ submitted: true }).eq("id", runId);
        const { error } = await db.from("scores").insert({ run_id: runId, nickname: name, score: s, time_ms: timeMs, offsets: offs });
        if (error) throw error;
        const { data: rank } = await db.rpc("rank_of", { p_score: s, p_time: timeMs });
        const r = Array.isArray(rank) ? rank[0] : rank;
        return json({ score: s, nickname: name, rank: Number(r?.rank ?? 0), total: Number(r?.total ?? 0) });
      }

      case "top": {
        const period = body.period === "week" ? "week" : "all";
        const { data, error } = await db.rpc("leaderboard", { period, lim: 20 });
        if (error) throw error;
        return json({ period, rows: data });
      }

      case "claim": {
        const email = String(body.email ?? "").trim().toLowerCase();
        if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,24}$/.test(email)) return json({ error: "bad_email" }, 400);
        const runId = String(body.run_id ?? "");
        const { data: sc } = await db.from("scores").select("score, nickname").eq("run_id", runId).maybeSingle();
        if (!sc) return json({ error: "finish_first" }, 400);
        const consent = body.marketing_consent === true;
        const { data: prev } = await db.from("leads").select("best_score, marketing_consent").eq("email", email).maybeSingle();
        const row = {
          email,
          nickname: sc.nickname,
          best_score: Math.max(prev?.best_score ?? 0, sc.score),
          marketing_consent: consent || prev?.marketing_consent === true,
          consent_text: consent ? String(body.consent_text ?? "").slice(0, 400) : (prev ? undefined : null),
          run_id: runId,
          updated_at: new Date().toISOString(),
        };
        const { error } = await db.from("leads").upsert(row, { onConflict: "email" });
        if (error) throw error;
        const { data: set } = await db.from("settings").select("key, value").in("key", ["discount_code", "discount_label"]);
        const get = (k: string) => set?.find((x) => x.key === k)?.value ?? "";
        return json({ code: get("discount_code"), label: get("discount_label") });
      }

      default:
        return json({ error: "unknown_action" }, 400);
    }
  } catch (e) {
    console.error(e);
    return json({ error: "server" }, 500);
  }
});
