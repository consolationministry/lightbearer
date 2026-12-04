import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

// Pastor Portal sign-in: email address OR exact registered surname, plus password.
// There is no passwordless path. The password is verified by Supabase Auth
// (GoTrue) itself; this function only decides which account email a surname
// belongs to and refuses to run without a password.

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

const GENERIC_FAIL = "That email or surname and password do not match our records.";
const ATTEMPT_LIMIT = 8;

async function digest(value: string) {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function clientIp(req: Request) {
  const forwarded = req.headers.get("x-forwarded-for") || "";
  return forwarded.split(",")[0].trim() || req.headers.get("cf-connecting-ip") || "unknown";
}

function normalIdentifier(value: unknown) {
  return String(value ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "Method not allowed." }, 405);
  if (!serviceKey) return reply({ error: "Sign-in is not configured on the server." }, 503);

  let body: { identifier?: string; password?: string };
  try {
    body = await req.json();
  } catch {
    return reply({ error: "Invalid request body." }, 400);
  }

  const identifier = normalIdentifier(body.identifier);
  const password = typeof body.password === "string" ? body.password : "";

  // A password is mandatory. Without one there is no way in.
  if (identifier.length < 2) return reply({ error: "Enter your registered email address or surname." }, 400);
  if (password.length === 0) return reply({ error: "Enter your password." }, 400);
  if (password.length > 200) return reply({ error: GENERIC_FAIL }, 401);

  const keyHash = await digest("id:" + identifier.toLowerCase());
  const ipHash = await digest("ip:" + clientIp(req));

  for (const key of [keyHash, ipHash]) {
    const { data: throttle, error: throttleError } = await admin.rpc("pastor_auth_throttle", {
      p_attempt_key: key,
      p_limit: ATTEMPT_LIMIT,
      p_window: "15 minutes",
    });
    if (throttleError) return reply({ error: "Sign-in is temporarily unavailable. Try again shortly." }, 503);
    if (throttle && throttle.allowed === false) {
      const minutes = Math.max(1, Math.ceil(Number(throttle.retry_after || 60) / 60));
      return reply(
        { error: `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.` },
        429,
      );
    }
  }

  const fail = async () => {
    await admin.rpc("pastor_auth_record_attempt", { p_attempt_key: keyHash, p_outcome: "failure" });
    await admin.rpc("pastor_auth_record_attempt", { p_attempt_key: ipHash, p_outcome: "failure" });
    return reply({ error: GENERIC_FAIL }, 401);
  };

  const { data: candidates, error: lookupError } = await admin.rpc("pastor_auth_email_candidates", {
    p_identifier: identifier,
  });
  if (lookupError) return reply({ error: "Sign-in is temporarily unavailable. Try again shortly." }, 503);
  if (!Array.isArray(candidates) || candidates.length === 0) return fail();

  const emails: string[] = [];
  for (const row of candidates) {
    const email = String(row?.email || "").trim().toLowerCase();
    if (email && !emails.includes(email)) emails.push(email);
  }
  if (emails.length === 0) return fail();

  for (const email of emails.slice(0, 5)) {
    const response = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: serviceKey!, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });

    const raw = await response.text();
    let data: any = null;
    try {
      data = raw ? JSON.parse(raw) : null;
    } catch {
      data = null;
    }

    if (response.status === 429) {
      return reply({ error: "Too many sign-in attempts. Wait a few minutes and try again." }, 429);
    }

    if (!response.ok || !data?.access_token || !data?.refresh_token) {
      // Wrong password for this candidate: try the next matching registration.
      continue;
    }

    const { data: userData, error: userError } = await admin.auth.getUser(data.access_token);
    if (userError || !userData?.user?.email) {
      return reply({ error: "Sign-in could not be completed. Try again." }, 500);
    }

    // Only the verified identity decides which registration is opened.
    const { data: link, error: linkError } = await admin.rpc("pastor_auth_link_account", {
      p_user_id: userData.user.id,
      p_email: userData.user.email,
    });
    if (linkError) return reply({ error: "Sign-in could not be completed. Try again." }, 500);

    if (!link?.linked) {
      if (link?.reason === "already_claimed") {
        return reply(
          { error: "This login is already attached to another registration. Please contact the church office." },
          409,
        );
      }
      return reply(
        {
          error:
            "This login is not attached to a pastor registration yet. Use the email address you registered with, or contact the church office.",
        },
        403,
      );
    }

    await admin.rpc("pastor_auth_record_attempt", { p_attempt_key: keyHash, p_outcome: "success" });

    return reply({
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_in: Number(data.expires_in || 3600),
      token_type: data.token_type || "bearer",
      user: { id: userData.user.id, email: userData.user.email },
      pastor: {
        submission_id: link.submission_id,
        reference: link.reference,
        surname: link.surname,
        status: link.status,
      },
    });
  }

  return fail();
});
