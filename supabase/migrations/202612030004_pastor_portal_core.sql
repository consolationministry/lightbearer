
-- Pastor Portal foundation. Existing public registration and directory records remain intact.
create table if not exists public.pastor_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  submission_id uuid not null unique references public.pastor_submissions(id) on delete cascade,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz
);

create table if not exists public.pastor_profile_revisions (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.pastor_submissions(id) on delete cascade,
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending','approved','revision_requested','rejected')),
  pastor_note text not null default '',
  reviewer_note text not null default '',
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists pastor_profile_revisions_submission_created on public.pastor_profile_revisions(submission_id, created_at desc);

create table if not exists public.pastor_special_programmes (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.pastor_submissions(id) on delete cascade,
  title text not null,
  description text not null default '',
  venue text not null default '',
  starts_at timestamptz not null,
  ends_at timestamptz,
  flyer_path text not null default '',
  status text not null default 'pending' check (status in ('pending','approved','revision_requested','rejected')),
  reviewer_note text not null default '',
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  check (ends_at is null or ends_at >= starts_at)
);
create index if not exists pastor_special_programmes_submission_created on public.pastor_special_programmes(submission_id, created_at desc);

create table if not exists public.pastor_church_reports (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.pastor_submissions(id) on delete cascade,
  title text not null,
  report_period text not null default '',
  report_body text not null default '',
  attachment_paths text[] not null default '{}',
  status text not null default 'pending' check (status in ('pending','reviewed','revision_requested','rejected')),
  reviewer_note text not null default '',
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists pastor_church_reports_submission_created on public.pastor_church_reports(submission_id, created_at desc);

create table if not exists public.pastor_invoices (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.pastor_submissions(id) on delete cascade,
  invoice_type text not null check (invoice_type in ('offering','tithe','special_programme')),
  description text not null default '',
  amount numeric(12,2) not null check (amount > 0),
  currency text not null default 'NGN' check (currency = 'NGN'),
  reference text not null unique default ('LBP-' || upper(substr(encode(gen_random_bytes(8),'hex'),1,12))),
  paystack_reference text unique,
  status text not null default 'pending' check (status in ('pending','processing','paid','failed','cancelled')),
  paid_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists pastor_invoices_submission_created on public.pastor_invoices(submission_id, created_at desc);

create table if not exists public.pastor_notifications (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.pastor_submissions(id) on delete cascade,
  title text not null,
  message text not null,
  category text not null default 'general',
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists pastor_notifications_submission_created on public.pastor_notifications(submission_id, created_at desc);

alter table public.pastor_accounts enable row level security;
alter table public.pastor_profile_revisions enable row level security;
alter table public.pastor_special_programmes enable row level security;
alter table public.pastor_church_reports enable row level security;
alter table public.pastor_invoices enable row level security;
alter table public.pastor_notifications enable row level security;

revoke all on public.pastor_accounts, public.pastor_profile_revisions, public.pastor_special_programmes,
  public.pastor_church_reports, public.pastor_invoices, public.pastor_notifications from anon, authenticated;

create or replace function public.pastor_claim_account()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_submission uuid;
begin
  if v_uid is null then raise exception 'Sign in before linking your pastor account.'; end if;
  select lower(u.email) into v_email from auth.users u
    where u.id = v_uid and u.email_confirmed_at is not null;
  if v_email is null then raise exception 'Confirm your email address before linking your pastor account.'; end if;

  select s.id into v_submission
  from public.pastor_submissions s
  where lower(s.email) = v_email and s.status <> 'rejected'
  order by s.created_at desc limit 1;

  if v_submission is null then
    raise exception 'No active pastor registration matches this confirmed email. Contact the church office to link your account.';
  end if;

  insert into public.pastor_accounts(user_id, submission_id, last_seen_at)
  values (v_uid, v_submission, now())
  on conflict (user_id) do update set last_seen_at = now()
  where public.pastor_accounts.submission_id = excluded.submission_id;

  if not found then raise exception 'This login is already linked to a different pastor record. Contact the church office.'; end if;

  return jsonb_build_object('linked', true, 'submission_id', v_submission);
end;
$function$;

create or replace function public.pastor_portal_dashboard()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_submission uuid;
  v_profile jsonb;
  v_data jsonb;
begin
  if v_uid is null then raise exception 'Sign in to continue.'; end if;
  select a.submission_id into v_submission from public.pastor_accounts a where a.user_id = v_uid;
  if v_submission is null then raise exception 'Your login is not linked to a pastor registration yet.'; end if;

  select to_jsonb(s) || jsonb_build_object(
    'full_name', trim(concat_ws(' ', s.first_name, nullif(s.middle_name,''), s.surname)),
    'photos', coalesce((select jsonb_agg(p.storage_path order by p.position) from public.pastor_submission_photos p where p.submission_id=s.id),'[]'::jsonb),
    'programmes', coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'service_name',p.service_name,'service_title',p.service_title,'day_of_week',p.day_of_week,'start_time',to_char(p.start_time,'HH24:MI'),'end_time',to_char(p.end_time,'HH24:MI')) order by p.position,p.start_time) from public.pastor_programmes p where p.submission_id=s.id),'[]'::jsonb)
  ) into v_profile from public.pastor_submissions s where s.id=v_submission;

  select jsonb_build_object(
    'profile', v_profile,
    'counts', jsonb_build_object(
      'profile_reviews',(select count(*) from public.pastor_profile_revisions r where r.submission_id=v_submission),
      'pending_programmes',(select count(*) from public.pastor_special_programmes p where p.submission_id=v_submission and p.status='pending'),
      'reports',(select count(*) from public.pastor_church_reports r where r.submission_id=v_submission),
      'unread_notifications',(select count(*) from public.pastor_notifications n where n.submission_id=v_submission and n.read_at is null),
      'unpaid_invoices',(select count(*) from public.pastor_invoices i where i.submission_id=v_submission and i.status in ('pending','processing'))
    ),
    'recent_notifications',(select coalesce(jsonb_agg(to_jsonb(n) order by n.created_at desc),'[]'::jsonb) from (select * from public.pastor_notifications where submission_id=v_submission order by created_at desc limit 6) n),
    'recent_programmes',(select coalesce(jsonb_agg(to_jsonb(p) order by p.created_at desc),'[]'::jsonb) from (select * from public.pastor_special_programmes where submission_id=v_submission order by created_at desc limit 5) p),
    'recent_reports',(select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc),'[]'::jsonb) from (select * from public.pastor_church_reports where submission_id=v_submission order by created_at desc limit 5) r),
    'recent_invoices',(select coalesce(jsonb_agg(to_jsonb(i) order by i.created_at desc),'[]'::jsonb) from (select * from public.pastor_invoices where submission_id=v_submission order by created_at desc limit 5) i),
    'recent_reviews',(select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc),'[]'::jsonb) from (select * from public.pastor_profile_revisions where submission_id=v_submission order by created_at desc limit 5) r)
  ) into v_data;
  return v_data;
end;
$function$;

create or replace function public.pastor_submit_profile_revision(p_payload jsonb, p_note text default '')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare v_uid uuid := auth.uid(); v_submission uuid; v_id uuid; v_payload jsonb;
begin
  if v_uid is null then raise exception 'Sign in to continue.'; end if;
  select submission_id into v_submission from public.pastor_accounts where user_id=v_uid;
  if v_submission is null then raise exception 'Pastor account not linked.'; end if;
  v_payload := jsonb_strip_nulls(jsonb_build_object(
    'first_name',nullif(trim(p_payload->>'first_name'),''),
    'middle_name',trim(coalesce(p_payload->>'middle_name','')),
    'surname',nullif(trim(p_payload->>'surname'),''),
    'phone',nullif(trim(p_payload->>'phone'),''),
    'whatsapp',nullif(trim(p_payload->>'whatsapp'),''),
    'email',nullif(lower(trim(p_payload->>'email')),''),
    'biography',nullif(trim(p_payload->>'biography'),''),
    'church_name',nullif(trim(p_payload->>'church_name'),''),
    'country',coalesce(nullif(trim(p_payload->>'country'),''),'Nigeria'),
    'state',nullif(trim(p_payload->>'state'),''),
    'lga',nullif(trim(p_payload->>'lga'),''),
    'town',trim(coalesce(p_payload->>'town','')),
    'church_address',nullif(trim(p_payload->>'church_address'),'')
  ));
  if v_payload = '{}'::jsonb then raise exception 'Add at least one profile change.'; end if;
  insert into public.pastor_profile_revisions(submission_id,payload,pastor_note)
  values(v_submission,v_payload,left(coalesce(p_note,''),2000)) returning id into v_id;
  insert into public.pastor_notifications(submission_id,title,message,category)
  values(v_submission,'Profile changes submitted','Your profile changes are waiting for Elders review. Your published profile remains unchanged until approval.','profile');
  return jsonb_build_object('id',v_id,'status','pending');
end;
$function$;

create or replace function public.pastor_submit_special_programme(
  p_title text,p_description text,p_venue text,p_starts_at timestamptz,p_ends_at timestamptz,p_flyer_path text default ''
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare v_uid uuid:=auth.uid(); v_submission uuid; v_id uuid;
begin
  if v_uid is null then raise exception 'Sign in to continue.'; end if;
  select submission_id into v_submission from public.pastor_accounts where user_id=v_uid;
  if v_submission is null then raise exception 'Pastor account not linked.'; end if;
  if nullif(trim(coalesce(p_title,'')),'') is null or p_starts_at is null then raise exception 'Programme title and start date are required.'; end if;
  if p_ends_at is not null and p_ends_at < p_starts_at then raise exception 'End date cannot be before start date.'; end if;
  insert into public.pastor_special_programmes(submission_id,title,description,venue,starts_at,ends_at,flyer_path)
  values(v_submission,left(trim(p_title),160),left(coalesce(p_description,''),5000),left(coalesce(p_venue,''),240),p_starts_at,p_ends_at,left(coalesce(p_flyer_path,''),500))
  returning id into v_id;
  insert into public.pastor_notifications(submission_id,title,message,category)
  values(v_submission,'Special programme submitted','Your programme has been sent to the Elders for review.','programme');
  return jsonb_build_object('id',v_id,'status','pending');
end;
$function$;

create or replace function public.pastor_submit_church_report(
  p_title text,p_period text,p_body text,p_attachments text[] default '{}'
) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare v_uid uuid:=auth.uid(); v_submission uuid; v_id uuid;
begin
  if v_uid is null then raise exception 'Sign in to continue.'; end if;
  select submission_id into v_submission from public.pastor_accounts where user_id=v_uid;
  if v_submission is null then raise exception 'Pastor account not linked.'; end if;
  if nullif(trim(coalesce(p_title,'')),'') is null or nullif(trim(coalesce(p_body,'')),'') is null then raise exception 'Report title and report details are required.'; end if;
  insert into public.pastor_church_reports(submission_id,title,report_period,report_body,attachment_paths)
  values(v_submission,left(trim(p_title),160),left(coalesce(p_period,''),80),left(p_body,20000),coalesce(p_attachments,'{}'::text[]))
  returning id into v_id;
  insert into public.pastor_notifications(submission_id,title,message,category)
  values(v_submission,'Church report submitted','Your church report has been sent to the Elders for review.','report');
  return jsonb_build_object('id',v_id,'status','pending');
end;
$function$;

create or replace function public.pastor_create_invoice(p_type text,p_amount numeric,p_description text default '')
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare v_uid uuid:=auth.uid(); v_submission uuid; v_id uuid; v_reference text;
begin
  if v_uid is null then raise exception 'Sign in to continue.'; end if;
  select submission_id into v_submission from public.pastor_accounts where user_id=v_uid;
  if v_submission is null then raise exception 'Pastor account not linked.'; end if;
  if p_type not in ('offering','tithe','special_programme') then raise exception 'Choose a valid invoice type.'; end if;
  if p_amount is null or p_amount<=0 or p_amount>100000000 then raise exception 'Enter a valid invoice amount.'; end if;
  insert into public.pastor_invoices(submission_id,invoice_type,amount,description)
  values(v_submission,p_type,p_amount,left(coalesce(p_description,''),500))
  returning id,reference into v_id,v_reference;
  return jsonb_build_object('id',v_id,'reference',v_reference,'status','pending','payment_ready',false);
end;
$function$;

create or replace function public.pastor_mark_notification_read(p_id uuid)
returns boolean language plpgsql security definer set search_path = ''
as $function$
declare v_uid uuid:=auth.uid(); v_submission uuid;
begin
  if v_uid is null then raise exception 'Sign in to continue.'; end if;
  select submission_id into v_submission from public.pastor_accounts where user_id=v_uid;
  if v_submission is null then raise exception 'Pastor account not linked.'; end if;
  update public.pastor_notifications set read_at=now() where id=p_id and submission_id=v_submission and read_at is null;
  return found;
end;
$function$;

revoke all on function public.pastor_claim_account() from public, anon;
revoke all on function public.pastor_portal_dashboard() from public, anon;
revoke all on function public.pastor_submit_profile_revision(jsonb,text) from public, anon;
revoke all on function public.pastor_submit_special_programme(text,text,text,timestamptz,timestamptz,text) from public, anon;
revoke all on function public.pastor_submit_church_report(text,text,text,text[]) from public, anon;
revoke all on function public.pastor_create_invoice(text,numeric,text) from public, anon;
revoke all on function public.pastor_mark_notification_read(uuid) from public, anon;
grant execute on function public.pastor_claim_account() to authenticated;
grant execute on function public.pastor_portal_dashboard() to authenticated;
grant execute on function public.pastor_submit_profile_revision(jsonb,text) to authenticated;
grant execute on function public.pastor_submit_special_programme(text,text,text,timestamptz,timestamptz,text) to authenticated;
grant execute on function public.pastor_submit_church_report(text,text,text,text[]) to authenticated;
grant execute on function public.pastor_create_invoice(text,numeric,text) to authenticated;
grant execute on function public.pastor_mark_notification_read(uuid) to authenticated;
