// food-photo: Sage snaps a meal in the tracker, Claude estimates calories and protein.
// Security: the caller must be signed in to the app (Supabase session token), and only Sage's
// account (OWNER_USER_ID) may use it, so nobody else can run up the Anthropic bill.
// Needs the ANTHROPIC_API_KEY secret. Saves nothing itself: the app shows the estimate and
// Sage confirms or edits before anything is logged.
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});
const OWNER = Deno.env.get("OWNER_USER_ID") ?? "";
const API_KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string", description: "Short food name with portion, e.g. 'Chicken breast (6 oz)'" },
          calories: { type: "integer" },
          protein: { type: "integer", description: "grams" },
        },
        required: ["name", "calories", "protein"],
        additionalProperties: false,
      },
    },
    confidence: { type: "string", enum: ["high", "medium", "low"] },
    note: { type: "string", description: "One short sentence: what was hard to judge, or empty" },
  },
  required: ["items", "confidence", "note"],
  additionalProperties: false,
};

const SYSTEM = `You estimate calories and protein from photos of food for a 19-year-old college student who lifts daily and is trying to eat enough to gain weight.
List each distinct food or drink you can see as its own item with a realistic portion size in the name.
Estimate like a dietitian: judge portion from plate size, utensils, and packaging; include visible oils, sauces, and dressings in the item they are on.
If a restaurant or packaged item is recognizable, use its typical nutrition.
Do not lowball: when unsure between two portion sizes, pick the middle.
If the photo shows no food, return an empty items list and say so in note.
Use the user's text hint, if any, to correct portions or identify foods.`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return reply({ error: "Use POST" }, 405);
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: auth } = await db.auth.getUser(token);
  if (!auth?.user || auth.user.id !== OWNER) return reply({ error: "Sign in first." }, 401);
  if (!API_KEY) return reply({ error: "Photo estimates are not set up yet (no Anthropic API key)." }, 503);

  let body: { image?: string; mediaType?: string; hint?: string };
  try { body = await req.json(); } catch { return reply({ error: "Bad request" }, 400); }
  const image = String(body.image ?? "");
  const mediaType = ["image/jpeg", "image/png", "image/webp"].includes(String(body.mediaType)) ? body.mediaType! : "image/jpeg";
  if (!image || image.length > 6_000_000) return reply({ error: "Photo missing or too large." }, 400);
  const hint = String(body.hint ?? "").slice(0, 300).trim();

  const client = new Anthropic({ apiKey: API_KEY });
  try {
    // Haiku at low effort: Sage chose the cheapest option (about 40x cheaper than Opus).
    // Estimates are rougher, and Sage edits the numbers before adding anyway.
    const response = await client.messages.create({
      model: "claude-haiku-5-5",
      max_tokens: 16000,
      system: SYSTEM,
      output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: mediaType as "image/jpeg", data: image } },
          { type: "text", text: hint ? `Hint from me: ${hint}` : "Estimate this meal." },
        ],
      }],
    // deno-lint-ignore no-explicit-any
    } as any);

    if (response.stop_reason === "refusal") return reply({ error: "Could not estimate this photo. Try another angle." }, 422);
    // deno-lint-ignore no-explicit-any
    const text = (response.content as any[]).filter((b) => b.type === "text").map((b) => b.text).join("");
    const result = JSON.parse(text);
    console.log("food-photo ok", result.items?.length, "items", response.usage?.input_tokens, "in", response.usage?.output_tokens, "out");
    return reply(result);
  } catch (e) {
    console.error("food-photo failed", e);
    const status = (e as { status?: number }).status;
    const msg = status === 401 ? "The Anthropic API key is invalid."
      : status === 429 ? "Too many requests, try again in a minute."
      : status === 400 && String((e as Error).message).includes("credit") ? "The Anthropic account is out of credit."
      : "Estimate failed: " + (e as Error).message;
    return reply({ error: msg }, 502);
  }
});
