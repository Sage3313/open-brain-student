// portfolio: live prices for the tracker's Portfolio tab, plus a daily value snapshot.
//   POST from the app (Sage's session token): returns positions with live prices and totals.
//   ?mode=snapshot from pg_cron (x-cron-key): saves today's total value so progress shows over
//   time, and records the run in job_runs (a silent stop shows up in system_status).
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { getQuotes, portfolio } from "../_shared/portfolio.ts";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});
const OWNER = Deno.env.get("OWNER_USER_ID") ?? "";
const CRON_KEY = Deno.env.get("REMINDER_CRON_KEY") ?? "";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

function sameKey(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
const record = (status: string, detail: string) =>
  db.from("job_runs").upsert({ job: "portfolio-snapshot", last_run: new Date().toISOString(), status, detail });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const mode = new URL(req.url).searchParams.get("mode");

  if (mode === "snapshot") {
    if (!CRON_KEY || !sameKey(req.headers.get("x-cron-key") ?? "", CRON_KEY)) return reply({ error: "Forbidden" }, 403);
    try {
      const p = await portfolio(db, OWNER);
      if (!p.positions.length) { await record("ok", "no holdings yet, nothing to save"); return reply({ ok: true, skipped: true }); }
      if (p.missing.length) throw new Error("missing prices: " + p.missing.join(", "));
      const day = new Date(Date.now() - 7 * 3600_000).toISOString().slice(0, 10);
      const { error } = await db.from("portfolio_snapshots").upsert({ user_id: OWNER, day, value: p.total.toFixed(2), cost: p.cost.toFixed(2) });
      if (error) throw new Error(error.message);
      await record("ok", `saved ${day}: $${p.total.toFixed(2)}`);
      return reply({ ok: true, day, value: p.total });
    } catch (e) {
      await record("FAILED", (e as Error).message);
      return reply({ ok: false, error: (e as Error).message }, 500);
    }
  }

  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: auth } = await db.auth.getUser(token);
  if (!auth?.user || auth.user.id !== OWNER) return reply({ error: "Sign in first." }, 401);
  try {
    // deno-lint-ignore no-explicit-any
    const body: any = await req.json().catch(() => ({}));
    if (Array.isArray(body.quotes)) {
      const list = body.quotes.slice(0, 40).map((q: { symbol: string; kind?: string }) => ({
        symbol: String(q.symbol).toUpperCase().slice(0, 15), kind: q.kind === "crypto" ? "crypto" : "stock",
      }));
      return reply(await getQuotes(list));
    }
    return reply(await portfolio(db, OWNER));
  } catch (e) {
    return reply({ error: (e as Error).message }, 500);
  }
});
