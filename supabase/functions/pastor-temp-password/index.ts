import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

// Pastor Portal: first-password setup for the pastors who registered before password
// sign-in existed.
//
// An email address on its own is not proof of ownership, so this function never sets a
// password from an email alone. It needs the registered email AND the shared temporary
// password the church office gives out by phone or WhatsApp, and it only works for the
// small frozen set of registrations the migration armed (see
// supabase/migrations/202612040003_pastor_bootstrap_password.sql).
//
// The temporary password lives only in the server secret PASTOR_BOOTSTRAP_PASSWORD.
// It is never in this repo, the database, the public site, or any response.
//
// Step 1 (email only) always answers the same way, whether or not the email is on
// file, so this endpoint cannot be used to discover who has registered.
//
// Step 2 (email + temporary password) checks both and burns nothing, so a reload or a
// mistyped new password costs the pastor nothing.
//
// Step 3 (email + temporary password + new password) re-checks, burns the one use,
// creates the Supabase Auth login, links it to the registration and returns a normal
// session so the pastor lands in the portal already signed in.

const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const secretKeysRaw = Deno.env.get("SUPABASE_SECRET_KEYS");
const serviceKey = secretKeysRaw ? JSON.parse(secretKeysRaw).default : Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const bootstrapPassword = Deno.env.get("PASTOR_BOOTSTRAP_PASSWORD") ?? "";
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
  "To finish setting up your password, enter the temporary password the church office gave you. " +
  "This page cannot confirm email addresses over the internet, so ask the office if you do not have one.";

const TEMP_FAIL =
  "That email address and temporary password do not match a registration waiting for a password. " +
  "Check both, or contact the church office.";

function normaliseEmail(value: unknown) {
  return String(value ?? "").trim().toLowerCase().slice(0, 254);
}

// Compare without leaking how much of the value matched, so the endpoint cannot be
// used to guess the temporary password one character at a time.
function sameSecret(given: string, expected: string) {
  if (!expected) return false;
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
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
  if (!bootstrapPassword) {
    // Nothing works while the temporary password has not been set on the server, so
    // say so plainly instead of pretending an attempt failed.
    return reply({ error: "Password setup is not open yet. Please contact the church office." }, 503);
  }

  let body: { email?: string; temporaryPassword?: string; password?: string };
  try {
    body = await req.json();
  } catch {
    return reply({ error: "Invalid request body." }, 400);
  }

  const email = normaliseEmail(body.email);
  if (!email || !email.includes("@") || email.length < 5) {
    return reply({ error: "Enter the email address you registered with." }, 400);
  }
  const temporaryPassword = typeof body.temporaryPassword === "string" ? body.temporaryPassword : "";
  const password = typeof body.password === "string" ? body.password : "";

  const emailHash = await digest("setup-email:" + email);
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
  if (!temporaryPassword) {
    return reply({ step: "temporary", message: STEP_ONE_MESSAGE });
  }

  const fail = async () => {
    await admin.rpc("pastor_auth_record_attempt", { p_attempt_key: emailHash, p_outcome: "failure" });
    await admin.rpc("pastor_auth_record_attempt", { p_attempt_key: ipHash, p_outcome: "failure" });
    return reply({ error: TEMP_FAIL, field: "temporaryPassword" }, 400);
  };

  const { data: grant, error: grantError } = await admin.rpc("pastor_bootstrap_verify", { p_email: email });
  if (grantError) return reply({ error: "Password setup is temporarily unavailable. Try again shortly." }, 503);
  if (!grant?.ok) return fail();
  if (!sameSecret(temporaryPassword, bootstrapPassword)) return fail();

  // ---- Step 2: right email and right temporary password. Burn nothing.
  if (!password) {
    return reply({
      ok: true,
      step: "password",
      message: "That matched. Now choose your own password.",
      pastor: { reference: grant.reference, surname: grant.surname },
    });
  }

  const problem = passwordProblem(password);
  if (problem) return reply({ error: problem, field: "password" }, 400);

  // ---- Step 3: set it. One use only, so a used temporary password is dead here.
  const { data: consumed, error: consumeError } = await admin.rpc("pastor_bootstrap_consume", {
    p_submission_id: grant.submission_id,
  });
  if (consumeError) return reply({ error: "Password setup is temporarily unavailable. Try again shortly." }, 503);
  if (!consumed) {
    return reply(
      { error: "This temporary password has already been used for that email address. Sign in, or contact the church office." },
      409,
    );
  }

  const release = async () => {
    await admin.rpc("pastor_bootstrap_release", { p_submission_id: grant.submission_id });
  };

  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email: grant.email,
    password,
    email_confirm: true,
    user_metadata: { setup: "pastor-temporary-password", reference: grant.reference, surname: grant.surname },
  });
  if (createError || !created?.user?.id) {
    // The registration was armed only because it had no login, so a failure here means
    // a login appeared in the meantime. Hand the chance back instead of overwriting
    // somebody else's password.
    await release();
    const duplicate = /already|exists|registered/i.test(createError?.message || "");
    return reply(
      {
        error: duplicate
          ? "This email address already has a login. Please contact the church office so they can sort it out."
          : "That email address cannot be used for a new login right now. Please contact the church office.",
      },
      409,
    );
  }
  const userId = created.user.id;

  const { data: link, error: linkError } = await admin.rpc("pastor_auth_link_account", {
    p_user_id: userId,
    p_email: grant.email,
  });
  if (linkError || !link?.linked) {
    await release();
    return reply(
      {
        error:
          link?.reason === "already_claimed"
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
    body: JSON.stringify({ email: grant.email, password }),
  });
  const raw = await tokenResponse.text();
  let session: any = null;
  try {
    session = raw ? JSON.parse(raw) : null;
  } catch {
    session = null;
  }

  await admin.rpc("pastor_auth_record_attempt", { p_attempt_key: emailHash, p_outcome: "success" });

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
    user: { id: userId, email: grant.email },
    pastor: {
      submission_id: link.submission_id,
      reference: link.reference,
      surname: link.surname,
      status: link.status,
    },
  });
});
