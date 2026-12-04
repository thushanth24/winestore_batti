import { createClient } from "npm:@supabase/supabase-js@2";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
});
async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { headers: CORS_HEADERS });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  let pin = ""; let terminalId = "";
  try {
    const body = await request.json() as { pin?: unknown; terminal_id?: unknown };
    pin = typeof body.pin === "string" ? body.pin : "";
    terminalId = typeof body.terminal_id === "string" ? body.terminal_id : "";
  } catch { return json({ code: "INVALID_REQUEST", error: "Invalid request." }, 400); }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(terminalId)) {
    return json({ code: "INVALID_PIN", error: "Incorrect PIN" }, 401);
  }

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !serviceKey || !anonKey) return json({ code: "SERVER_CONFIG", error: "Sign-in service is not configured." }, 500);
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const clientKey = await sha256(request.headers.get("cf-connecting-ip") || forwarded || "unknown-client");
  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: matches, error: resolveError } = await admin.rpc("resolve_cashier_pin_secure", {
    p_pin: pin, p_client_key: clientKey, p_terminal_id: terminalId,
  });
  if (resolveError) {
    if (resolveError.message.includes("PIN_RATE_LIMITED")) return json({ code: "RATE_LIMITED", error: "Too many requests. Wait briefly and try again." }, 429);
    console.error("PIN resolution failed", resolveError);
    return json({ code: "SERVER_ERROR", error: "Sign-in service is temporarily unavailable." }, 503);
  }
  const outcome = matches?.[0]?.outcome;
  if (outcome === "rate_limited") {
    return json({ code: "RATE_LIMITED", error: "Too many requests. Wait briefly and try again." }, 429);
  }
  const email = matches?.[0]?.email;
  if (!email) return json({ code: "INVALID_PIN", error: "Incorrect PIN" }, 401);

  const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type: "magiclink", email });
  const tokenHash = link?.properties?.hashed_token;
  if (linkError || !tokenHash) {
    console.error("One-time sign-in link failed", linkError);
    return json({ code: "SERVER_ERROR", error: "Sign-in service is temporarily unavailable." }, 503);
  }
  const authClient = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: authData, error: authError } = await authClient.auth.verifyOtp({ token_hash: tokenHash, type: "magiclink" });
  if (authError || !authData.session) {
    console.error("One-time token exchange failed", authError);
    return json({ code: "SERVER_ERROR", error: "Sign-in service is temporarily unavailable." }, 503);
  }
  return json({ access_token: authData.session.access_token, refresh_token: authData.session.refresh_token,
    expires_at: authData.session.expires_at });
});
