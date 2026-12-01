// Portfolio math and live prices, shared by the portfolio function (app + daily snapshot)
// and the Claude tools. Prices: stocks and ETFs from Finnhub (FINNHUB_API_KEY), crypto from
// Coinbase (no key), cash is always $1. Prices are for information only, not trading.
// deno-lint-ignore-file no-explicit-any

const FINNHUB = Deno.env.get("FINNHUB_API_KEY") ?? "";

export type Quote = { price: number | null; prevClose: number | null; name?: string; industry?: string; error?: string };

async function getJson(url: string, ms = 8000): Promise<any> {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms), headers: { "User-Agent": "sagebrain-tracker" } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

async function stockQuote(symbol: string): Promise<Quote> {
  if (!FINNHUB) return { price: null, prevClose: null, error: "no price key yet" };
  const s = encodeURIComponent(symbol);
  const [q, p] = await Promise.all([
    getJson(`https://finnhub.io/api/v1/quote?symbol=${s}&token=${FINNHUB}`),
    getJson(`https://finnhub.io/api/v1/stock/profile2?symbol=${s}&token=${FINNHUB}`).catch(() => ({})),
  ]);
  if (!q || !q.c) return { price: null, prevClose: null, error: "unknown symbol" };
  return { price: q.c, prevClose: q.pc || null, name: p?.name || undefined, industry: p?.finnhubIndustry || undefined };
}

async function cryptoQuote(symbol: string): Promise<Quote> {
  const pair = encodeURIComponent(symbol.replace(/-USD$/i, "") + "-USD");
  const yday = new Date(Date.now() - 86400_000).toISOString().slice(0, 10);
  const [now, prev] = await Promise.all([
    getJson(`https://api.coinbase.com/v2/prices/${pair}/spot`),
    getJson(`https://api.coinbase.com/v2/prices/${pair}/spot?date=${yday}`).catch(() => null),
  ]);
  const price = Number(now?.data?.amount);
  if (!price) return { price: null, prevClose: null, error: "unknown coin" };
  return { price, prevClose: Number(prev?.data?.amount) || null, name: now?.data?.base, industry: "Crypto" };
}

export async function getQuotes(list: { symbol: string; kind: string }[]): Promise<Record<string, Quote>> {
  const out: Record<string, Quote> = {};
  await Promise.all(list.map(async ({ symbol, kind }) => {
    try {
      out[symbol] = kind === "cash" ? { price: 1, prevClose: 1, name: "Cash", industry: "Cash" }
        : kind === "crypto" ? await cryptoQuote(symbol)
        : await stockQuote(symbol);
    } catch (e) {
      out[symbol] = { price: null, prevClose: null, error: (e as Error).message };
    }
  }));
  return out;
}

export type Position = {
  symbol: string; kind: string; shares: number; avgCost: number; name?: string; industry?: string;
  price: number | null; value: number | null; cost: number; gain: number | null; gainPct: number | null;
  dayChange: number | null; dayPct: number | null; weight: number | null; error?: string;
};

export async function portfolio(db: any, owner: string) {
  const { data, error } = await db.from("holdings").select("symbol, kind, shares, avg_cost").eq("user_id", owner).order("symbol");
  if (error) throw new Error(error.message);
  const rows = (data ?? []).map((h: any) => ({ symbol: h.symbol, kind: h.kind, shares: Number(h.shares), avgCost: Number(h.avg_cost) }));
  const quotes = await getQuotes(rows);
  const positions: Position[] = rows.map((h: any) => {
    const q = quotes[h.symbol] ?? { price: null, prevClose: null };
    const cost = h.kind === "cash" ? h.shares : h.shares * h.avgCost;
    const value = q.price == null ? null : h.shares * q.price;
    const dayChange = q.price != null && q.prevClose ? h.shares * (q.price - q.prevClose) : null;
    return {
      ...h, name: q.name, industry: q.industry, price: q.price, value, cost,
      gain: value == null || h.kind === "cash" ? null : value - cost,
      gainPct: value == null || !cost || h.kind === "cash" ? null : (value - cost) / cost * 100,
      dayChange, dayPct: q.price != null && q.prevClose ? (q.price / q.prevClose - 1) * 100 : null,
      weight: null, error: q.error,
    };
  });
  const priced = positions.filter((p) => p.value != null);
  const total = priced.reduce((s, p) => s + (p.value as number), 0);
  for (const p of positions) p.weight = p.value != null && total ? (p.value / total) * 100 : null;
  const invested = priced.filter((p) => p.kind !== "cash");
  const cost = invested.reduce((s, p) => s + p.cost, 0);
  const investedValue = invested.reduce((s, p) => s + (p.value as number), 0);
  const day = priced.reduce((s, p) => s + (p.dayChange ?? 0), 0);
  return {
    positions: positions.sort((a, b) => (b.value ?? -1) - (a.value ?? -1)),
    total, cost, gain: investedValue - cost, gainPct: cost ? (investedValue - cost) / cost * 100 : null,
    dayChange: day, dayPct: total - day ? day / (total - day) * 100 : null,
    missing: positions.filter((p) => p.value == null).map((p) => `${p.symbol} (${p.error ?? "no price"})`),
    pricesReady: !!FINNHUB,
  };
}

const usd = (n: number) => (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (n: number | null) => n == null ? "n/a" : (n > 0 ? "+" : "") + n.toFixed(2) + "%";

// Plain-text version for Claude.
export function portfolioText(p: Awaited<ReturnType<typeof portfolio>>): string {
  if (!p.positions.length) return "No holdings entered yet.";
  const lines = [
    `Total value: ${usd(p.total)} | Invested cost: ${usd(p.cost)} | Total gain: ${usd(p.gain)} (${pct(p.gainPct)}) | Today: ${usd(p.dayChange)} (${pct(p.dayPct)})`,
    "",
    "Positions (largest first):",
  ];
  for (const x of p.positions) {
    lines.push(`- ${x.symbol}${x.name ? ` (${x.name})` : ""} [${x.kind}${x.industry ? ", " + x.industry : ""}]: ${x.shares} @ avg ${usd(x.avgCost)}` +
      (x.price == null ? ` | price unavailable: ${x.error ?? "unknown"}` :
        ` | price ${usd(x.price)} | value ${usd(x.value!)} | ${x.weight!.toFixed(1)}% of portfolio | gain ${x.gain == null ? "n/a" : usd(x.gain)} (${pct(x.gainPct)}) | today ${pct(x.dayPct)}`));
  }
  if (p.missing.length) lines.push("", "Missing prices: " + p.missing.join(", "));
  return lines.join("\n");
}
