// robinhood-sync: reads Sage's Robinhood holdings through SnapTrade (READ-ONLY, Personal API key)
// and copies them into the holdings table (source = 'snaptrade'). Never places trades.
//   App POST {action:"connect"}: returns a SnapTrade portal link where Sage logs into Robinhood
//     themself (the password goes to Robinhood via SnapTrade, never to this code).
//   App POST {action:"sync"} or cron ?mode=cron (x-cron-key): pulls positions now.
// Every sync writes broker_sync (the app shows it) and job_runs (system_status shows it).
// Secrets: SNAPTRADE_CLIENT_ID, SNAPTRADE_CONSUMER_KEY (set by ops/bin/set-snaptrade-keys.sh).
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});
const OWNER = Deno.env.get("OWNER_USER_ID") ?? "";
const CRON_KEY = Deno.env.get("REMINDER_CRON_KEY") ?? "";
const CLIENT_ID = Deno.env.get("SNAPTRADE_CLIENT_ID") ?? "";
const CONSUMER_KEY = Deno.env.get("SNAPTRADE_CONSUMER_KEY") ?? "";
const APP_URL = "https://sage3313.github.io/open-brain-student/invest.html";
const BASE = "https://api.snaptrade.com";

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

// Canonical JSON: keys sorted at every level, no whitespace (SnapTrade request-signature spec).
// deno-lint-ignore no-explicit-any
function canon(v: any): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canon).join(",") + "]";
  return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canon(v[k])).join(",") + "}";
}

// deno-lint-ignore no-explicit-any
async function snap(method: "GET" | "POST", path: string, body: any = null): Promise<any> {
  const query = `clientId=${encodeURIComponent(CLIENT_ID)}&timestamp=${Math.floor(Date.now() / 1000)}`;
  const sigText = canon({ content: body, path, query });
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(CONSUMER_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(sigText)));
  const r = await fetch(`${BASE}${path}?${query}`, {
    method,
    headers: { "Signature": btoa(String.fromCharCode(...sig)), "Content-Type": "application/json", "Accept": "application/json" },
    body: body === null ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const text = await r.text();
  // deno-lint-ignore no-explicit-any
  let data: any = null; try { data = JSON.parse(text); } catch { /* not json */ }
  if (!r.ok) throw new Error(`SnapTrade ${path} HTTP ${r.status}: ${(data?.detail || data?.message || text).toString().slice(0, 200)}`);
  return data;
}

async function setStatus(status: string, detail: string, synced = false) {
  const now = new Date().toISOString();
  await db.from("broker_sync").upsert({ user_id: OWNER, status, detail, updated_at: now, ...(synced ? { last_sync: now } : {}) });
  await db.from("job_runs").upsert({ job: "robinhood-sync", last_run: now, status: status === "ok" ? "ok" : "FAILED", detail });
}

const KIND: Record<string, string> = { stock: "stock", adr: "stock", preferred_stock: "stock", etf: "etf", cef: "etf", mutualfund: "etf", crypto: "crypto" };

async function sync() {
  // Broken connection check first, so a stale link fails loudly instead of silently.
  const auths = await snap("GET", "/authorizations");
  const list = Array.isArray(auths) ? auths : auths?.results ?? [];
  if (!list.length) { await setStatus("not_connected", "Robinhood is not connected yet. Tap Connect Robinhood."); return { connected: false }; }
  const broken = list.filter((a: { disabled?: boolean }) => a.disabled);
  if (broken.length) { await setStatus("broken", "Robinhood connection needs to be reconnected. Tap Reconnect."); return { connected: true, broken: true }; }

  const accounts = await snap("GET", "/accounts/all");
  // deno-lint-ignore no-explicit-any
  const invest = (accounts?.results ?? accounts ?? []).filter((a: any) => !a.kind || a.kind === "investment");
  const merged: Record<string, { symbol: string; kind: string; shares: number; cost: number }> = {};
  let cash = 0, skipped = 0;
  for (const acct of invest) {
    const pos = await snap("GET", `/accounts/${acct.id}/positions/all`);
    for (const p of pos?.results ?? []) {
      const inst = p.instrument ?? {};
      const units = Number(p.units ?? 0);
      if (inst.kind === "cash") { if ((inst.code ?? "USD") === "USD") cash += units; continue; }
      const kind = KIND[inst.kind];
      if (!kind || !units || units < 0) { skipped++; continue; } // options, futures, shorts: not tracked here
      const symbol = String(inst.raw_symbol || inst.symbol || "").toUpperCase();
      if (!symbol) { skipped++; continue; }
      const m = merged[symbol] ?? (merged[symbol] = { symbol, kind, shares: 0, cost: 0 });
      m.shares += units; m.cost += units * Number(p.cost_basis ?? 0);
    }
    if (!(pos?.results ?? []).some((p: { instrument?: { kind?: string } }) => p.instrument?.kind === "cash")) {
      const bal = await snap("GET", `/accounts/${acct.id}/balances`).catch(() => []);
      for (const b of (Array.isArray(bal) ? bal : [])) if ((b.currency?.code ?? "USD") === "USD") cash += Number(b.cash ?? 0);
    }
  }
  const rows = Object.values(merged).map((m) => ({
    user_id: OWNER, symbol: m.symbol, kind: m.kind, shares: +m.shares.toFixed(6),
    avg_cost: m.shares ? +(m.cost / m.shares).toFixed(4) : 0, source: "snaptrade", updated_at: new Date().toISOString(),
  }));
  if (cash > 0) rows.push({ user_id: OWNER, symbol: "CASH", kind: "cash", shares: +cash.toFixed(2), avg_cost: 1, source: "snaptrade", updated_at: new Date().toISOString() });

  if (rows.length) {
    const { error } = await db.from("holdings").upsert(rows, { onConflict: "user_id,symbol" });
    if (error) throw new Error(error.message);
  }
  // Remove synced positions Sage no longer holds (manual rows are never touched).
  const keep = rows.map((r) => r.symbol);
  const { data: old } = await db.from("holdings").select("symbol").eq("user_id", OWNER).eq("source", "snaptrade");
  const gone = (old ?? []).map((o) => o.symbol).filter((s) => !keep.includes(s));
  if (gone.length) await db.from("holdings").delete().eq("user_id", OWNER).eq("source", "snaptrade").in("symbol", gone);

  const detail = `${rows.length} holdings synced from ${invest.length} account(s)` + (skipped ? `, ${skipped} skipped (options or unsupported)` : "");
  await setStatus("ok", detail, true);
  return { connected: true, synced: rows.length, removed: gone.length, skipped };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const isCron = new URL(req.url).searchParams.get("mode") === "cron";
  // deno-lint-ignore no-explicit-any
  let body: any = {};
  if (isCron) {
    if (!CRON_KEY || !sameKey(req.headers.get("x-cron-key") ?? "", CRON_KEY)) return reply({ error: "Forbidden" }, 403);
  } else {
    const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: auth } = await db.auth.getUser(token);
    if (!auth?.user || auth.user.id !== OWNER) return reply({ error: "Sign in first." }, 401);
    body = await req.json().catch(() => ({}));
  }
  if (!CLIENT_ID || !CONSUMER_KEY) {
    if (isCron) return reply({ ok: true, skipped: "not set up" }); // not set up yet is not a failure
    return reply({ error: "Robinhood sync is not set up yet (SnapTrade keys missing). Ask Claude to finish setup." }, 503);
  }

  try {
    if (body.action === "connect") {
      const login = await snap("POST", "/snapTrade/login", { connectionType: "read", customRedirect: APP_URL, showCloseButton: true });
      const url = login?.redirectURI;
      if (!url) throw new Error("SnapTrade did not return a connect link");
      return reply({ url });
    }
    return reply({ ok: true, ...(await sync()) });
  } catch (e) {
    const msg = (e as Error).message;
    await setStatus("error", msg).catch(() => {});
    return reply({ error: msg }, 502);
  }
});
