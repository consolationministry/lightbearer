-- Pastor Portal: first-password setup for pastors who registered before passwords existed.
--
-- The problem: a pastor who submitted the directory form before password sign-in was
-- switched on has a registration row but no login. Their email address alone is not
-- proof that they own that mailbox, so this migration deliberately does NOT create an
-- "enter your email and set a password" path.
--
-- Instead an Elders administrator with the pastor_submissions permission issues a
-- short, one-time setup code and hands it to the pastor by phone or WhatsApp. The
-- pastor enters their registered email + that code + a new password on the setup
-- page, and only then does the pastor-password-setup edge function create the login.
--
-- Added here:
--   * pastor_password_claims - hashed one-time codes, service-role only, no policies.
--   * pastor_admin_issue_setup_code / pastor_admin_cancel_setup_code / pastor_admin_portal_state
--       - administrator-only (elders session + pastor_submissions permission).
--   * pastor_auth_claim_verify / pastor_auth_claim_target / pastor_auth_claim_consume
--       - service-role only helpers used by the edge function.
--
-- Setup codes are generated and hashed in the browser / edge function (WebCrypto), so
-- no crypto extension is needed here and the plain code never reaches Postgres.
--
-- Nothing here makes a pastor table readable, changes an RLS policy on an existing
-- table, changes auth settings, or stores password material. Passwords stay in
-- auth.users.encrypted_password.

create table if not exists public.pastor_password_claims (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.pastor_submissions(id) on delete cascade,
  code_hash text not null unique,
  created_by uuid references auth.users(id),
  expires_at timestamp with time zone not null,
  used_at timestamp with time zone,
  created_at timestamp with time zone not null default now()
);

comment on table public.pastor_password_claims is
  'One-time Pastor Portal password setup codes, stored only as SHA-256 hashes. Issued by an Elders administrator and consumed once.';

create index if not exists pastor_password_claims_submission_idx
  on public.pastor_password_claims (submission_id, created_at desc);

create index if not exists pastor_password_claims_open_idx
  on public.pastor_password_claims (expires_at)
  where used_at is null;

alter table public.pastor_password_claims enable row level security;

-- No policies at all: the codes are invisible to anon and authenticated roles.
revoke all on table public.pastor_password_claims from anon, authenticated;
grant all on table public.pastor_password_claims to service_role;

-- ---------------------------------------------------------------------------
-- Administrator side (elders session + pastor_submissions permission)
-- ---------------------------------------------------------------------------

create or replace function public.pastor_admin_portal_state(p_key text, p_submission_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_submission public.pastor_submissions;
  v_account public.pastor_accounts;
  v_claim public.pastor_password_claims;
begin
  perform public.pastor_require_permission('pastor_submissions');

  select * into v_submission
    from public.pastor_submissions
   where id = p_submission_id;

  if v_submission.id is null then
    raise exception 'That pastor registration was not found.';
  end if;

  select * into v_account
    from public.pastor_accounts
   where submission_id = v_submission.id
   limit 1;

  select * into v_claim
    from public.pastor_password_claims
   where submission_id = v_submission.id
     and used_at is null
     and expires_at > now()
   order by created_at desc
   limit 1;

  return jsonb_build_object(
    'has_login', v_account.user_id is not null,
    'has_email', btrim(coalesce(v_submission.email, '')) <> '',
    'email', v_submission.email,
    'rejected', v_submission.status = 'rejected',
    'open_code_expires_at', v_claim.expires_at,
    'open_code_created_at', v_claim.created_at,
    'last_seen_at', v_account.last_seen_at
  );
end;
$$;

comment on function public.pastor_admin_portal_state(text, uuid) is
  'Administrator only. Reports whether a pastor registration already has a login and whether a setup code is still open. Never returns a code.';

revoke all on function public.pastor_admin_portal_state(text, uuid) from public, anon;
grant execute on function public.pastor_admin_portal_state(text, uuid) to authenticated;

-- The administrator page generates the code with crypto.getRandomValues and sends
-- only its SHA-256 hash here, so the database never holds a usable code.
create or replace function public.pastor_admin_issue_setup_code(
  p_key text,
  p_submission_id uuid,
  p_code_hash text,
  p_valid_days integer default 14
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_submission public.pastor_submissions;
  v_hash text := lower(btrim(coalesce(p_code_hash, '')));
  v_days integer := least(greatest(coalesce(p_valid_days, 14), 1), 30);
  v_expires timestamp with time zone;
begin
  perform public.pastor_require_permission('pastor_submissions');

  if v_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'The setup code hash is not valid.';
  end if;

  select * into v_submission
    from public.pastor_submissions
   where id = p_submission_id
   for update;

  if v_submission.id is null then
    raise exception 'That pastor registration was not found.';
  end if;
  if v_submission.status = 'rejected' then
    raise exception 'A rejected registration cannot be given portal access. Restore it to review first.';
  end if;
  if btrim(coalesce(v_submission.email, '')) = '' then
    raise exception 'This registration has no email address. Add one before issuing a setup code.';
  end if;

  -- One live code per registration: issuing again retires the old code silently.
  delete from public.pastor_password_claims
   where submission_id = v_submission.id
     and used_at is null;

  v_expires := now() + make_interval(days => v_days);

  insert into public.pastor_password_claims (submission_id, code_hash, created_by, expires_at)
  values (v_submission.id, v_hash, auth.uid(), v_expires);

  return jsonb_build_object(
    'expires_at', v_expires,
    'email', v_submission.email,
    'reference', v_submission.reference,
    'surname', v_submission.surname
  );
end;
$$;

comment on function public.pastor_admin_issue_setup_code(text, uuid, text, integer) is
  'Administrator only. Stores the hash of a one-time Pastor Portal setup code for one registration.';

revoke all on function public.pastor_admin_issue_setup_code(text, uuid, text, integer) from public, anon;
grant execute on function public.pastor_admin_issue_setup_code(text, uuid, text, integer) to authenticated;

create or replace function public.pastor_admin_cancel_setup_code(p_key text, p_submission_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_removed integer;
begin
  perform public.pastor_require_permission('pastor_submissions');

  delete from public.pastor_password_claims
   where submission_id = p_submission_id
     and used_at is null;

  get diagnostics v_removed = row_count;
  return jsonb_build_object('cancelled', v_removed);
end;
$$;

comment on function public.pastor_admin_cancel_setup_code(text, uuid) is
  'Administrator only. Retires any unused setup code for one registration.';

revoke all on function public.pastor_admin_cancel_setup_code(text, uuid) from public, anon;
grant execute on function public.pastor_admin_cancel_setup_code(text, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Service-role side (called only by the pastor-password-setup edge function)
-- ---------------------------------------------------------------------------

-- Resolve email + code hash to a usable claim. Returns {ok:false, reason:'no_match'}
-- for an unknown email, a wrong code, an expired code and a used code alike, so the
-- caller cannot tell anything apart.
create or replace function public.pastor_auth_claim_verify(p_email text, p_code_hash text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_claim public.pastor_password_claims;
  v_submission public.pastor_submissions;
begin
  if v_email = '' or coalesce(p_code_hash, '') = '' then
    return jsonb_build_object('ok', false, 'reason', 'no_match');
  end if;

  select * into v_claim
    from public.pastor_password_claims
   where code_hash = lower(btrim(p_code_hash))
     and used_at is null
     and expires_at > now()
   limit 1;

  if v_claim.id is null then
    return jsonb_build_object('ok', false, 'reason', 'no_match');
  end if;

  select * into v_submission
    from public.pastor_submissions
   where id = v_claim.submission_id;

  if v_submission.id is null or lower(btrim(v_submission.email)) <> v_email then
    return jsonb_build_object('ok', false, 'reason', 'no_match');
  end if;

  if v_submission.status = 'rejected' then
    return jsonb_build_object('ok', false, 'reason', 'no_match');
  end if;

  return jsonb_build_object(
    'ok', true,
    'claim_id', v_claim.id,
    'submission_id', v_submission.id,
    'reference', v_submission.reference,
    'surname', v_submission.surname,
    'status', v_submission.status,
    'email', lower(btrim(v_submission.email)),
    'expires_at', v_claim.expires_at
  );
end;
$$;

comment on function public.pastor_auth_claim_verify(text, text) is
  'Service-role only. Verifies a pastor setup code against the registered email without revealing which part failed.';

revoke all on function public.pastor_auth_claim_verify(text, text) from public, anon, authenticated;
grant execute on function public.pastor_auth_claim_verify(text, text) to service_role;

-- Is there already an auth user for this email, and may it take this registration?
-- action = 'create' (no auth user yet) or 'update' (auth user already linked to this
-- registration). action = 'refuse' means the email belongs to some other login and is
-- therefore never taken over.
create or replace function public.pastor_auth_claim_target(p_submission_id uuid, p_email text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_user_id uuid;
  v_linked_submission uuid;
begin
  select u.id into v_user_id
    from auth.users u
   where lower(u.email) = v_email
   limit 1;

  if v_user_id is null then
    return jsonb_build_object('action', 'create', 'user_id', null);
  end if;

  select a.submission_id into v_linked_submission
    from public.pastor_accounts a
   where a.user_id = v_user_id
   limit 1;

  if v_linked_submission is not null and v_linked_submission <> p_submission_id then
    return jsonb_build_object('action', 'refuse', 'reason', 'in_use', 'user_id', null);
  end if;

  if v_linked_submission is null and exists (
    select 1 from public.pastor_accounts a where a.submission_id = p_submission_id
  ) then
    return jsonb_build_object('action', 'refuse', 'reason', 'in_use', 'user_id', null);
  end if;

  return jsonb_build_object('action', 'update', 'user_id', v_user_id);
end;
$$;

comment on function public.pastor_auth_claim_target(uuid, text) is
  'Service-role only. Decides whether a verified setup claim creates a new auth user or reuses the one already linked to that registration.';

revoke all on function public.pastor_auth_claim_target(uuid, text) from public, anon, authenticated;
grant execute on function public.pastor_auth_claim_target(uuid, text) to service_role;

-- Burn the claim. True only for the call that actually consumed it, so two
-- simultaneous submissions of the same code cannot both create a login.
create or replace function public.pastor_auth_claim_consume(p_claim_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_updated integer;
begin
  update public.pastor_password_claims
     set used_at = now()
   where id = p_claim_id
     and used_at is null
     and expires_at > now();

  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

comment on function public.pastor_auth_claim_consume(uuid) is
  'Service-role only. Marks a setup claim as used. True only for the single call that consumed it.';

revoke all on function public.pastor_auth_claim_consume(uuid) from public, anon, authenticated;
grant execute on function public.pastor_auth_claim_consume(uuid) to service_role;

-- Housekeeping: drop codes that were used or expired more than a month ago.
create or replace function public.pastor_auth_claims_prune()
returns void
language sql
volatile
security definer
set search_path = public
as $$
  delete from public.pastor_password_claims
   where coalesce(used_at, expires_at) < now() - interval '30 days';
$$;

comment on function public.pastor_auth_claims_prune() is
  'Service-role only. Removes used or expired setup codes older than 30 days.';

revoke all on function public.pastor_auth_claims_prune() from public, anon, authenticated;
grant execute on function public.pastor_auth_claims_prune() to service_role;
