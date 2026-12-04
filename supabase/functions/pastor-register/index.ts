import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

// Pastor registration with password setup.
//
// Creates one Supabase Auth user per pastor email (email already confirmed, because
// there is no verification mail in this flow), then stores the registration through
// the existing submit_pastor_submission RPC and links the new login to it.
// The browser never sees a service key: this function holds it server-side only.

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
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 128;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "Method not allowed." }, 405);
  if (!serviceKey) return reply({ error: "Registration is not configured on the server." }, 503);

  let body: { payload?: Record<string, unknown>; password?: string };
  try {
    body = await req.json();
  } catch {
    return reply({ error: "Invalid request body." }, 400);
  }

  const payload = body.payload && typeof body.payload === "object" ? body.payload : null;
  const password = typeof body.password === "string" ? body.password : "";
  if (!payload) return reply({ error: "Your registration details were not received. Please submit the form again." }, 400);

  const email = String(payload.email ?? "").trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return reply({ error: "Enter a valid email address. You will use it to sign in." }, 400);
  if (password.length < MIN_PASSWORD) {
    return reply({ error: `Your password needs at least ${MIN_PASSWORD} characters.` }, 400);
  }
  if (password.length > MAX_PASSWORD) return reply({ error: "Your password is too long." }, 400);

  const surname = String(payload.surname ?? "").trim();
  if (surname.length < 2) return reply({ error: "Enter your surname; you can use it to sign in." }, 400);

  // One registration per email address, so a login always points at one record.
  const { data: existing, error: existingError } = await admin
    .from("pastor_submissions")
    .select("id")
    .ilike("email", email)
    .neq("status", "rejected")
    .limit(1);
  if (existingError) return reply({ error: "Registration is temporarily unavailable. Try again shortly." }, 503);
  if (Array.isArray(existing) && existing.length > 0) {
    return reply(
      {
        error:
          "This email address already has a pastor registration. Sign in with it, or contact the church office if you need to change your details.",
        code: "email_registered",
      },
      409,
    );
  }

  const fullName = [payload.first_name, payload.middle_name, payload.surname]
    .map((part) => String(part ?? "").trim())
    .filter(Boolean)
    .join(" ");

  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName, surname, position: String(payload.position ?? "") },
  });
  if (createError || !created?.user?.id) {
    const message = String(createError?.message || "").toLowerCase();
    if (message.includes("already") || message.includes("exists") || message.includes("registered")) {
      return reply(
        {
          error:
            "This email address already has a pastor login. Sign in with it, or contact the church office if you need help.",
          code: "email_registered",
        },
        409,
      );
    }
    return reply({ error: "We could not create your login. Please try again." }, 500);
  }

  const userId = created.user.id;

  const { data: submission, error: submitError } = await admin.rpc("submit_pastor_submission", {
    p_payload: payload,
  });

  if (submitError || !submission?.reference) {
    // Never leave an orphan login behind if the registration did not save.
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    return reply(
      { error: submitError?.message || "We could not save your registration. Please check the form and try again." },
      400,
    );
  }

  const { data: link, error: linkError } = await admin.rpc("pastor_auth_link_account", {
    p_user_id: userId,
    p_email: email,
  });
  if (linkError || !link?.linked) {
    await admin.auth.admin.deleteUser(userId).catch(() => {});
    return reply({ error: "Your registration saved but the portal login could not be linked. Contact the church office." }, 500);
  }

  const tokenResponse = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: serviceKey, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const tokenRaw = await tokenResponse.text();
  let tokenData: any = null;
  try {
    tokenData = tokenRaw ? JSON.parse(tokenRaw) : null;
  } catch {
    tokenData = null;
  }

  const receipt = {
    reference: submission.reference,
    submission_id: link.submission_id,
    surname: link.surname,
    status: link.status,
  };

  if (!tokenResponse.ok || !tokenData?.access_token) {
    // Registration is safe; the pastor can simply sign in on the login page.
    return reply({ registered: true, signed_in: false, receipt }, 200);
  }

  return reply({
    registered: true,
    signed_in: true,
    receipt,
    access_token: tokenData.access_token,
    refresh_token: tokenData.refresh_token,
    expires_in: Number(tokenData.expires_in || 3600),
    token_type: tokenData.token_type || "bearer",
    user: { id: userId, email },
  });
});
