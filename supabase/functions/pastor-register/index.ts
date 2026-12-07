import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

// Public minister registration. Saves the submission only; no portal user or
// password is created while the church portals are temporarily disabled.
const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const secretKeysRaw = Deno.env.get("SUPABASE_SECRET_KEYS");
const serviceKey = secretKeysRaw ? JSON.parse(secretKeysRaw).default : Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const admin = createClient(supabaseUrl, serviceKey || "", {
  auth: { persistSession: false, autoRefreshToken: false },
});
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: cors });
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "Method not allowed." }, 405);
  if (!serviceKey) return reply({ error: "Registration is not configured on the server." }, 503);

  let body: { payload?: Record<string, unknown> };
  try { body = await req.json(); }
  catch { return reply({ error: "Invalid request body." }, 400); }

  const payload = body.payload && typeof body.payload === "object" ? body.payload : null;
  if (!payload) return reply({ error: "Your registration details were not received. Please submit the form again." }, 400);
  const email = String(payload.email ?? "").trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return reply({ error: "Enter a valid email address." }, 400);
  const surname = String(payload.surname ?? "").trim();
  if (surname.length < 2) return reply({ error: "Enter your surname." }, 400);

  const { data: existing, error: existingError } = await admin
    .from("pastor_submissions").select("id").ilike("email", email)
    .neq("status", "rejected").limit(1);
  if (existingError) return reply({ error: "Registration is temporarily unavailable. Try again shortly." }, 503);
  if (Array.isArray(existing) && existing.length > 0) {
    return reply({ error: "This email address already has a minister registration. Contact the church office if you need to change your details.", code: "email_registered" }, 409);
  }

  const { data: submission, error: submitError } = await admin.rpc("submit_pastor_submission", { p_payload: payload });
  if (submitError || !submission?.reference) {
    return reply({ error: submitError?.message || "We could not save your registration. Please check the form and try again." }, 400);
  }
  return reply({
    registered: true,
    signed_in: false,
    receipt: { reference: submission.reference, surname, status: submission.status || "pending" },
  }, 200);
});
