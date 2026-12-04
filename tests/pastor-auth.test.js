import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  MIN_PASSWORD_LENGTH,
  MAX_PASSWORD_LENGTH,
  looksLikeEmail,
  passwordProblem,
  passwordStrength,
  validateIdentifier,
} from "../js/pastor-auth-rules.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => readFileSync(join(root, relative), "utf8");

test("password rules reject short, long and empty passwords but accept a normal one", () => {
  assert.ok(MIN_PASSWORD_LENGTH >= 8);
  assert.ok(passwordProblem(""));
  assert.ok(passwordProblem("abc"));
  assert.ok(passwordProblem("a".repeat(MAX_PASSWORD_LENGTH + 1)));
  assert.equal(passwordProblem("Pastor2026"), "");
  assert.ok(passwordStrength("Pastor2026").score >= 2);
});

test("identifier accepts an email address or a surname, never empty", () => {
  assert.equal(validateIdentifier("pastor@example.com"), "");
  assert.equal(validateIdentifier("Adebayo"), "");
  assert.equal(validateIdentifier("Ade Bayo"), "");
  assert.ok(validateIdentifier(""));
  assert.ok(validateIdentifier("a"));
  assert.ok(validateIdentifier("not-an-email@"));
  assert.ok(looksLikeEmail("pastor@example.com"));
  assert.ok(!looksLikeEmail("Adebayo"));
});

test("login page shows the password field by default and never mentions OTP or email links", () => {
  const html = read("pastor-login.html");
  assert.match(html, /id="pastor-password"[^>]*type="password"/);
  assert.doesNotMatch(html, /id="credential-fields"[^>]*hidden/);
  assert.doesNotMatch(html, /id="pastor-password"[^>]*hidden/);
  assert.doesNotMatch(html, /one-time (link|code)|send (me )?(a )?(link|code)|OTP/i);
  assert.match(html, /autocomplete="current-password"/);
});

test("sign-in client sends identifier plus password to the pastor-auth function and never a passwordless call", () => {
  const js = read("js/pastor-portal-auth.js");
  assert.match(js, /functions\/v1\/pastor-auth/);
  assert.match(js, /JSON\.stringify\(\{ identifier: value, password \}\)/);
  assert.doesNotMatch(js, /pastor-request-login|pastor-passwordless-login/);
  // Persistent session with a refresh token, not a permanent access token.
  assert.match(js, /localStorage\.setItem/);
  assert.match(js, /grant_type=refresh_token/);
  assert.match(js, /expires_at/);
});

test("pastor-auth edge function requires a password and verifies it server-side", () => {
  const source = read("supabase/functions/pastor-auth/index.ts");
  assert.match(source, /grant_type=password/);
  assert.match(source, /if \(password\.length === 0\)/);
  assert.match(source, /identifier/);
  // Surname lookups go through the service-role RPC, never from the browser.
  assert.match(source, /pastor_auth_email_candidates/);
  assert.match(source, /pastor_auth_throttle/);
});

test("registration collects a password and creates the login server-side", () => {
  const form = read("pastor-registration.html");
  assert.match(form, /id="portal-password"[^>]*type="password"/);
  assert.match(form, /id="portal-password-confirm"/);
  const register = read("supabase/functions/pastor-register/index.ts");
  assert.match(register, /admin\.auth\.admin\.createUser/);
  assert.match(register, /email_confirm: true/);
  assert.match(register, /password/);
  assert.match(register, /pastor_auth_link_account/);
});

test("migration keeps RLS on, adds no public policy and throttles attempts", () => {
  const sql = read("supabase/migrations/202612040001_pastor_password_auth.sql");
  assert.match(sql, /pastor_login_attempts/i);
  assert.match(sql, /enable row level security/i);
  assert.match(sql, /security definer/i);
  assert.match(sql, /revoke all on table public\.pastor_login_attempts from anon, authenticated/i);
  assert.match(sql, /grant execute on function public\.pastor_auth_email_candidates[\s\S]*?to service_role/i);
  assert.doesNotMatch(sql, /disable row level security/i);
  assert.doesNotMatch(sql, /create policy[\s\S]{0,120}to anon/i);
});

test("portal RPCs stay scoped to auth.uid() so one pastor cannot read another", () => {
  const core = read("supabase/migrations/202612030004_pastor_portal_core.sql");
  assert.match(core, /auth\.uid\(\)/);
  // Every portal read resolves the pastor's own submission from auth.uid(), never
  // from a submission id handed in by the browser.
  assert.match(core, /v_uid uuid\s*:=\s*auth\.uid\(\)/);
  assert.match(core, /from public\.pastor_accounts[\s\S]{0,120}user_id\s*=\s*v_uid/i);
  assert.doesNotMatch(core, /pastor_portal_dashboard\(p_submission_id/i);
  const portal = read("js/pastor-portal.js");
  assert.doesNotMatch(portal, /submission_id\s*[:=]\s*['"]/);
});
