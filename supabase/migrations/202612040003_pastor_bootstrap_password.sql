-- Pastor Portal: one shared temporary password for the pastors who registered before
-- the portal asked for a password.
--
-- Why this exists: some pastors sent their details in before password sign-in was
-- switched on, so they have a registration row and no login. Asking the office to issue
-- a separate setup code for each one is slow, so this migration freezes exactly the
-- registrations the office has cleared and lets ONE temporary password unlock the
-- password step for each of them, once each.
--
-- Scope of this rollout: exactly ONE registration was cleared for the temporary
-- password, so issue() is armed with 1 and hard-aborts if the live eligible count is
-- anything else. A pastor who already has a login (including one whose registration is
-- still pending) is not eligible and is not touched. The setup-code flow in
-- pastor-password-setup stays exactly as it was for everybody else.
--
-- Where the temporary password lives: in the edge function secret
-- PASTOR_BOOTSTRAP_PASSWORD. It is NOT stored in this migration, in the table below,
-- in the repo, or in the public site. The database never sees it; it only records
-- which registrations are allowed to use it and whether each has been used yet.
--
-- Safety rules baked in here, not assumed:
--   * The snapshot is frozen at issue time. A pastor who registers later is never
--     covered, even while the temporary password is still open.
--   * pastor_bootstrap_issue() hard-aborts unless the eligible count is exactly the
--     number the caller expects. It cannot quietly cover somebody extra, and the
--     rollout arms it with the one cleared registration.
--   * Only registrations with an email, not rejected, and with no login attached yet
--     are eligible.
--   * Consuming is a single-winner update, so two simultaneous submissions cannot
--     both create a login.
--   * release() gives a burnt chance back when no login was created, so a network
--     blip cannot lock a pastor out.
--
-- Nothing here makes a pastor table readable, changes an RLS policy on an existing
-- table, changes auth settings, or stores password material. Chosen passwords stay in
-- auth.users.encrypted_password.

create table if not exists public.pastor_bootstrap_grants (
  submission_id uuid primary key references public.pastor_submissions(id) on delete cascade,
  snapshot_at timestamp with time zone not null default now(),
  consumed_at timestamp with time zone,
  created_at timestamp with time zone not null default now()
);

comment on table public.pastor_bootstrap_grants is
  'Frozen list of pastor registrations the shared temporary password may unlock, one use each. Holds no password material.';

create index if not exists pastor_bootstrap_grants_open_idx
  on public.pastor_bootstrap_grants (submission_id)
  where consumed_at is null;

alter table public.pastor_bootstrap_grants enable row level security;

-- No policies at all: grants are invisible to anon and authenticated.
revoke all on table public.pastor_bootstrap_grants from anon, authenticated;
grant all on table public.pastor_bootstrap_grants to service_role;

-- ---------------------------------------------------------------------------
-- Issuing the snapshot (service role / SQL editor only, once)
-- ---------------------------------------------------------------------------

create or replace function public.pastor_bootstrap_issue(p_expected integer default 1)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_expected integer := coalesce(p_expected, 1);
  v_ids uuid[];
  v_count integer;
begin
  if v_expected < 1 then
    raise exception 'Expected count must be at least 1.';
  end if;

  select coalesce(array_agg(s.id order by s.created_at, s.id), '{}'::uuid[])
    into v_ids
    from public.pastor_submissions s
   where coalesce(btrim(s.email), '') <> ''
     and s.status <> 'rejected'
     and not exists (
       select 1 from public.pastor_accounts a where a.submission_id = s.id
     )
     and not exists (
       select 1 from auth.users u
        where lower(u.email) = lower(btrim(s.email))
     );

  v_count := coalesce(array_length(v_ids, 1), 0);

  -- Hard stop. A wrong count means the live data does not match what was approved,
  -- so nothing is written and no pastor is covered by accident.
  if v_count <> v_expected then
    raise exception 'Refusing to arm the temporary password: expected % eligible pastor registrations, found %.', v_expected, v_count;
  end if;

  delete from public.pastor_bootstrap_grants
   where submission_id = any (v_ids)
     and consumed_at is null;

  insert into public.pastor_bootstrap_grants (submission_id)
  select t.id from unnest(v_ids) as t(id)
  on conflict (submission_id) do update
     set snapshot_at = now(),
         consumed_at = null;

  return jsonb_build_object(
    'ok', true,
    'armed', v_count,
    'expected', v_expected,
    'submission_ids', to_jsonb(v_ids)
  );
end;
$$;

comment on function public.pastor_bootstrap_issue(integer) is
  'Service-role only. Freezes the eligible pastor registrations for the shared temporary password and aborts unless the count is exactly the expected number. Stores no password material.';

revoke all on function public.pastor_bootstrap_issue(integer) from public, anon, authenticated;
grant execute on function public.pastor_bootstrap_issue(integer) to service_role;

-- ---------------------------------------------------------------------------
-- Verification and one-time use (edge function only)
-- ---------------------------------------------------------------------------

-- Resolve an email to a frozen, unused grant. The temporary password itself is checked
-- in the edge function against its secret, never here. Returns {ok:false} for an
-- unknown email, a registration never in the snapshot, a rejected registration and an
-- already-used grant alike, so the caller cannot tell them apart.
create or replace function public.pastor_bootstrap_verify(p_email text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_grant public.pastor_bootstrap_grants;
  v_submission public.pastor_submissions;
begin
  if v_email = '' then
    return jsonb_build_object('ok', false, 'reason', 'no_match');
  end if;

  select g.* into v_grant
    from public.pastor_bootstrap_grants g
    join public.pastor_submissions s on s.id = g.submission_id
   where lower(btrim(s.email)) = v_email
     and g.consumed_at is null
   limit 1;

  if v_grant.submission_id is null then
    return jsonb_build_object('ok', false, 'reason', 'no_match');
  end if;

  select * into v_submission from public.pastor_submissions where id = v_grant.submission_id;

  if v_submission.id is null or v_submission.status = 'rejected' then
    return jsonb_build_object('ok', false, 'reason', 'no_match');
  end if;

  return jsonb_build_object(
    'ok', true,
    'submission_id', v_submission.id,
    'reference', v_submission.reference,
    'surname', v_submission.surname,
    'status', v_submission.status,
    'email', lower(btrim(v_submission.email))
  );
end;
$$;

comment on function public.pastor_bootstrap_verify(text) is
  'Service-role only. Resolves a registered email to an unused frozen grant for the shared temporary password. Holds no password material.';

revoke all on function public.pastor_bootstrap_verify(text) from public, anon, authenticated;
grant execute on function public.pastor_bootstrap_verify(text) to service_role;

-- Burn the one use. True only for the single call that consumed it.
create or replace function public.pastor_bootstrap_consume(p_submission_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_updated integer;
begin
  update public.pastor_bootstrap_grants
     set consumed_at = now()
   where submission_id = p_submission_id
     and consumed_at is null;

  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

comment on function public.pastor_bootstrap_consume(uuid) is
  'Service-role only. Marks the grant as used. True only for the single call that consumed it.';

revoke all on function public.pastor_bootstrap_consume(uuid) from public, anon, authenticated;
grant execute on function public.pastor_bootstrap_consume(uuid) to service_role;

-- Give the chance back when the auth step failed before a login was attached, so a
-- network blip does not lock a pastor out. Refuses when a login already exists.
create or replace function public.pastor_bootstrap_release(p_submission_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_email text;
  v_updated integer;
begin
  select lower(btrim(coalesce(email, ''))) into v_email
    from public.pastor_submissions where id = p_submission_id;

  if coalesce(v_email, '') = '' then return false; end if;

  if exists (select 1 from public.pastor_accounts a where a.submission_id = p_submission_id) then
    return false;
  end if;
  if exists (select 1 from auth.users u where lower(u.email) = v_email) then
    return false;
  end if;

  update public.pastor_bootstrap_grants
     set consumed_at = null
   where submission_id = p_submission_id
     and consumed_at is not null;

  get diagnostics v_updated = row_count;
  return v_updated = 1;
end;
$$;

comment on function public.pastor_bootstrap_release(uuid) is
  'Service-role only. Returns a burnt grant when no login was created for that registration.';

revoke all on function public.pastor_bootstrap_release(uuid) from public, anon, authenticated;
grant execute on function public.pastor_bootstrap_release(uuid) to service_role;

-- How many grants are open right now (service-role diagnostic, never an email list).
create or replace function public.pastor_bootstrap_state()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_total integer;
  v_open integer;
begin
  select count(*), count(*) filter (where consumed_at is null)
    into v_total, v_open
    from public.pastor_bootstrap_grants;

  return jsonb_build_object('total', v_total, 'open', v_open);
end;
$$;

comment on function public.pastor_bootstrap_state() is
  'Service-role only. Counts the frozen grants and how many are still unused. Returns no emails.';

revoke all on function public.pastor_bootstrap_state() from public, anon, authenticated;
grant execute on function public.pastor_bootstrap_state() to service_role;
