# Live approval preview: pastor first-password setup (claim code)

Prepared 2026-12-04. Nothing here has been applied to the live Supabase project yet.
Code is committed on `main`; the live migration, the new edge function and the site
deploy all wait for an explicit yes.

## Why a claim code and not just an email

The request was: a pastor types their registered email, the system sees they are
registered but have no password, opens a password field, they set it and sign in.

Done literally, that is an account takeover: anyone who knows a pastor's email
address, including anyone who reads the public directory contact list, could set a
password and take over that pastor's portal. An email address is not proof that the
person typing it owns the mailbox, and this design has no email confirmation (by
request), so there is nothing else to check. Typing an email can never be made safe
on its own.

The safe version keeps the same feel for the pastor and adds one short secret that a
human hands over:

1. The setup page asks for the registered email. It always answers the same way,
   whether or not that email is on file, so it cannot be used to find out who is
   registered.
2. The pastor then enters the one-time setup code the church office gave them plus
   their new password. Only email + code + registration on file creates the login.
3. No OTP, no verification email, no email link. The code travels by phone or
   WhatsApp from a person, not by mail.

Codes are generated in the admin browser with `crypto.getRandomValues`
(8 characters from a 32-symbol alphabet, no I/O/0/1), shown once, valid 14 days,
single use, and stored only as a SHA-256 hash. Issuing a new code retires the old
one. Rejected registrations cannot get a code.

## What is new (already in the repo, tested)

- `supabase/migrations/202612040002_pastor_password_setup_claims.sql` (new, additive)
  - `public.pastor_password_claims` table: submission_id, code_hash (unique),
    created_by, expires_at, used_at, created_at. RLS on, no policies, anon and
    authenticated revoked, service_role only.
  - `pastor_admin_portal_state(p_key, p_submission_id)` - admin only: has_login,
    has_email, email, rejected, open code expiry, last_seen_at. Never returns a code.
  - `pastor_admin_issue_setup_code(p_key, p_submission_id, p_code_hash, p_valid_days)`
  - `pastor_admin_cancel_setup_code(p_key, p_submission_id)`
  - `pastor_auth_claim_verify(p_email, p_code_hash)` - service role only, returns
    `{ok:false, reason:'no_match'}` for unknown email, wrong code, expired code and
    used code alike.
  - `pastor_auth_claim_target(p_submission_id, p_email)` - service role only,
    create / update / refuse so an email already tied to another login is never taken.
  - `pastor_auth_claim_consume(p_claim_id)` - single-winner burn.
  - `pastor_auth_claims_prune()` - housekeeping.
  - No existing table, policy, auth setting or password is altered or deleted.
  - Reuses `pastor_auth_throttle`, `pastor_auth_record_attempt`,
    `pastor_auth_link_account` and `pastor_require_permission` from 202612040001 and
    202612030008/10.
- `supabase/functions/pastor-password-setup/index.ts` (new function, not deployed)
  - POST `{email}` returns one neutral message for everybody.
  - POST `{email, code, password}` verifies, burns the code, creates or updates the
    Supabase auth user with `email_confirm: true`, links it to the registration,
    records the attempt, then signs in and returns a normal session so the pastor
    lands in the dashboard already signed in.
  - Throttled 6 attempts / 15 min per email hash and per IP.
- Site (not deployed): `pastor-password-setup.html`, `js/pastor-password-setup.js`,
  `css/pastor-password-setup.css`, a link from `pastor-login.html`, an admin block in
  the elders review panel (`js/pastor-admin.js`) with "Issue setup code" / "Cancel open
  code" / "Copy code", styles in `css/elders-portal.css`, and a `pastorPasswordSetup`
  entry in `vite.config.js`.
- Untouched: new-user registration with password, email-or-surname + password login,
  the persistent localStorage session and refresh-token grant.

## Verification already done

- `npm test`: 414 pass, 0 fail.
- `npm run build`: succeeds, `dist/pastor-password-setup.html` emitted.
- `node --check` clean on every touched JS file.

## Exact live steps awaiting approval

1. Migration (SQL editor or `supabase db push`), one file:
   `supabase/migrations/202612040002_pastor_password_setup_claims.sql`
   Creates 1 table + 3 indexes + 7 functions, all new. No drops, no alters of
   existing objects.
2. Deploy one new function:
   `supabase functions deploy pastor-password-setup --project-ref <project-ref>`
   It needs the existing `SUPABASE_URL` and `SUPABASE_SECRET_KEYS` (or
   `SUPABASE_SERVICE_ROLE_KEY`) secrets that `pastor-auth` already uses. No new secret.
3. Commit and deploy the site so the new page and admin buttons go live.

## Live data check

`pastor_submissions` and `pastor_accounts` are not readable with the publishable key
(both return 401 `42501` permission denied for anon), and the management API token is
not in this workspace, so the current live count of pastor registrations and pastor
accounts is unverified. The design assumes any number of registrations: the admin
panel shows per-submission portal state and issues codes one registration at a time,
so nothing depends on there being exactly two pastors.

## Safe limitation (plain)

Anyone who can read a pastor's email address cannot use it to set a password. A code
must come from the church office first. That is the only way to keep the portal safe
without email verification, which was ruled out.
