import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

// Pastor Portal: first-password setup for pastors who registered before password
// sign-in existed.
//
// An email address on its own is not proof of ownership, so this function never
// creates a password from an email alone. It needs the registered email AND a
// one-time setup code that an Elders administrator issued and handed over by phone
// or WhatsApp. Without both, nothing here can be used to take over an account.
//
// Step 1 (email only) always answers the same way, whether or not the email is on
// file, so this endpoint cannot be used to discover who has registered.
//
// Step 2 (email + code + password) creates the Supabase Auth login, links it to the
// registration, burns the code and returns a normal session so the pastor lands in
// the portal already signed in.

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

const ATTEMPT_LIMIT = 6;
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 128;

// Identical for every email, so step 1 leaks nothing.
const STEP_ONE_MESSAGE =
  "To finish setting up your password, enter the setup code the church office gave you. " +
  "This page cannot confirm email addresses over the internet, so ask the office for a code if you do not have one.";

const CODE_FAIL =
  "That email address and setup code do not match our records. Check both, or contact the church office for a new code.";

function normaliseEmail(value: unknown) {
  return String(value ?? "").trim().toLowerCase().slice(0, 254);
}

// Codes are typed by hand, so dashes, spaces and case are ignored.
export function normaliseCode(value: unknown) {
  return String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 32);
}

async function digest(value: string) {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function clientIp(req: Request) {
  const forwarded = req.headers.get("x-forwarded-for") || "";
  return forwarded.split(",")[0].trim() || req.headers.get("cf-connecting-ip") || "unknown";
}

function passwordProblem(password: string) {
  if (password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters for your password.`;
  if (password.length > MAX_PASSWORD) return "That password is too long. Use 128 characters or fewer.";
  if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
    return "Use at least one letter and one number in your password.";
  }
  return "";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "Method not allowed." }, 405);
  if (!serviceKey) return reply({ error: "Password setup is not configured on the server." }, 503);

  let body: { email?: string; code?: string; password?: string };
  try {
    body = await req.json();
  } catch {
    return reply({ error: "Invalid request body." }, 400);
  }

  const email = normaliseEmail(body.email);
  if (!email || !email.includes("@") || email.length < 5) {
    return reply({ error: "Enter the email address you registered with." }, 400);
  }
  const code = normaliseCode(body.code);
  const password = typeof body.password === "string" ? body.password : "";

  const emailHash = await digest("claim-email:" + email);
  const ipHash = await digest("ip:" + clientIp(req));

  for (const key of [emailHash, ipHash]) {
    const { data: throttle, error: throttleError } = await admin.rpc("pastor_auth_throttle", {
      p_attempt_key: key,
      p_limit: ATTEMPT_LIMIT,
      p_window: "15 minutes",
    });
    if (throttleError) return reply({ error: "Password setup is temporarily unavailable. Try again shortly." }, 503);
    if (throttle && throttle.allowed === false) {
      const minutes = Math.max(1, Math.ceil(Number(throttle.retry_after || 60) / 60));
      return reply(
        { error: `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.` },
        429,
      );
    }
  }

  // ---- Step 1: email only. Same answer for everyone, on purpose.
  if (!code) {
    return reply({ step: "code", message: STEP_ONE_MESSAGE });
  }

  const fail = async () => {
    await admin.rpc("pastor_auth_record_attempt", { p_attempt_key: emailHash, p_outcome: "failure" });
    await admin.rpc("pastor_auth_record_attempt", { p_attempt_key: ipHash, p_outcome: "failure" });
    return reply({ error: CODE_FAIL }, 400);
  };

  if (!password) return reply({ error: "Choose a password.", field: "password" }, 400);
  const problem = passwordProblem(password);
  if (problem) return reply({ error: problem, field: "password" }, 400);

  const codeHash = await digest(code);
  const { data: claim, error: claimError } = await admin.rpc("pastor_auth_claim_verify", {
    p_email: email,
    p_code_hash: codeHash,
  });
  if (claimError) return reply({ error: "Password setup is temporarily unavailable. Try again shortly." }, 503);
  if (!claim?.ok) return fail();

  const { data: target, error: targetError } = await admin.rpc("pastor_auth_claim_target", {
    p_submission_id: claim.submission_id,
    p_email: claim.email,
  });
  if (targetError) return reply({ error: "Password setup is temporarily unavailable. Try again shortly." }, 503);
  if (target?.action === "refuse") {
    await admin.rpc("pastor_auth_record_attempt", { p_attempt_key: emailHash, p_outcome: "failure" });
    return reply(
      {
        error:
          "This email address is already attached to a different login. Please contact the church office so they can sort it out.",
      },
      409,
    );
  }

  // Burn the code before touching auth, so one code can only ever produce one login.
  const { data: consumed, error: consumeError } = await admin.rpc("pastor_auth_claim_consume", {
    p_claim_id: claim.claim_id,
  });
  if (consumeError) return reply({ error: "Password setup is temporarily unavailable. Try again shortly." }, 503);
  if (!consumed) {
    return reply({ error: "That setup code has already been used. Ask the church office for a new one." }, 409);
  }

  let userId = "";
  if (target?.action === "update" && target.user_id) {
    const { data: updated, error: updateError } = await admin.auth.admin.updateUserById(String(target.user_id), {
      password,
    });
    if (updateError || !updated?.user?.id) {
      return reply({ error: "Your password could not be saved. Ask the church office for a new code." }, 500);
    }
    userId = updated.user.id;
  } else {
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email: claim.email,
      password,
      email_confirm: true,
      user_metadata: { setup: "pastor-portal-claim", reference: claim.reference, surname: claim.surname },
    });
    if (createError || !created?.user?.id) {
      return reply(
        {
          error:
            "That email address cannot be used for a new login right now. Please contact the church office.",
        },
        409,
      );
    }
    userId = created.user.id;
  }

  const { data: link, error: linkError } = await admin.rpc("pastor_auth_link_account", {
    p_user_id: userId,
    p_email: claim.email,
  });
  if (linkError || !link?.linked) {
    const reason = link?.reason;
    return reply(
      {
        error:
          reason === "already_claimed"
            ? "This login is already attached to another registration. Please contact the church office."
            : "Your login was created but could not be attached to your registration. Please contact the church office.",
      },
      409,
    );
  }

  // Sign in straight away so the pastor is not asked for the password again.
  const tokenResponse = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: serviceKey!, "Content-Type": "application/json" },
    body: JSON.stringify({ email: claim.email, password }),
  });
  const raw = await tokenResponse.text();
  let session: any = null;
  try {
    session = raw ? JSON.parse(raw) : null;
  } catch {
    session = null;
  }

  await admin.rpc("pastor_auth_record_attempt", { p_attempt_key: emailHash, p_outcome: "success" });
  if (Math.random() < 0.05) await admin.rpc("pastor_auth_claims_prune", {});

  if (!tokenResponse.ok || !session?.access_token) {
    // The password is set; the browser can simply sign in with it.
    return reply({
      ok: true,
      signed_in: false,
      message: "Your password is saved. Sign in with your email address and that password.",
    });
  }

  return reply({
    ok: true,
    signed_in: true,
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    expires_in: Number(session.expires_in || 3600),
    token_type: session.token_type || "bearer",
    user: { id: userId, email: claim.email },
    pastor: {
      submission_id: link.submission_id,
      reference: link.reference,
      surname: link.surname,
      status: link.status,
    },
  });
});
