-- Pastors & Elders registration, link-only administration and public directory.
-- Additive only: creates new tables, storage policies and functions. It does not
-- touch hymns, programmes, forms, live audio or any existing table.
--
-- Apply in the Supabase SQL Editor. After applying, copy the private admin link
-- key once with:  select share_key from public.pastor_admin_links;
-- The admin page URL is /pastors-submissions.html?k=THAT_KEY (it moves the key
-- into the # fragment so it never travels in a Referer header; ?key= also works).
-- Never commit the key to the repository.

create extension if not exists pgcrypto;

create table if not exists public.pastor_submissions (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique default ('LB-' || upper(substr(encode(gen_random_bytes(5), 'hex'), 1, 8))),
  position text not null check (position in ('pastor', 'elder')),
  first_name text not null default '',
  middle_name text not null default '',
  surname text not null default '',
  phone text not null default '',
  whatsapp text not null default '',
  email text not null default '',
  consent_public boolean not null default false,
  biography text not null default '',
  elder_department text not null default '',
  church_name text not null default '',
  country text not null default 'Nigeria',
  state text not null default '',
  lga text not null default '',
  town text not null default '',
  church_address text not null default '',
  church_photo_path text not null default '',
  church_place_id text not null default '',
  latitude double precision,
  longitude double precision,
  status text not null default 'pending' check (status in ('pending', 'published', 'rejected')),
  published_at timestamptz,
  rejected_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists pastor_submissions_status_created
  on public.pastor_submissions (status, created_at desc);
create index if not exists pastor_submissions_phone on public.pastor_submissions (phone);

create table if not exists public.pastor_submission_photos (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.pastor_submissions(id) on delete cascade,
  storage_path text not null,
  position integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists pastor_submission_photos_submission
  on public.pastor_submission_photos (submission_id, position);

create table if not exists public.pastor_programmes (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.pastor_submissions(id) on delete cascade,
  service_name text not null default '',
  service_title text not null default '',
  day_of_week text not null check (day_of_week in ('Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday')),
  start_time time not null,
  end_time time not null,
  position integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists pastor_programmes_submission
  on public.pastor_programmes (submission_id, position);

-- Link-only administration. One or more unguessable keys; possession of the key
-- is the only requirement. Keys can be revoked without touching submissions.
create table if not exists public.pastor_admin_links (
  id uuid primary key default gen_random_uuid(),
  share_key text not null unique,
  label text not null default 'Pastor submissions',
  revoked boolean not null default false,
  created_at timestamptz not null default now()
);

insert into public.pastor_admin_links (share_key)
select translate(encode(gen_random_bytes(24), 'base64'), '+/=', '-_')
where not exists (select 1 from public.pastor_admin_links)
on conflict (share_key) do nothing;

create or replace function public.pastor_admin_key_ok(p_key text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.pastor_admin_links l
    where l.share_key = coalesce(p_key, '') and l.revoked = false
  );
$$;

create or replace function public.pastor_require_key(p_key text)
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.pastor_admin_key_ok(p_key) then
    raise exception 'This administration link is not valid or has been revoked.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Submission
-- ---------------------------------------------------------------------------
create or replace function public.submit_pastor_submission(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_reference text;
  v_created timestamptz;
  v_position text;
  v_photos jsonb;
  v_photo_count integer;
  v_programmes jsonb;
  v_phone text;
  v_email text;
  v_recent integer;
  v_day text;
  v_start text;
  v_end text;
  v_row record;
  v_index integer;
begin
  p_payload := coalesce(p_payload, '{}'::jsonb);
  v_position := lower(trim(coalesce(p_payload->>'position', '')));

  if v_position not in ('pastor', 'elder') then
    raise exception 'Choose whether you are submitting as a Pastor or an Elder.';
  end if;
  if length(trim(coalesce(p_payload->>'first_name', ''))) = 0 then
    raise exception 'First name is required.';
  end if;
  if length(trim(coalesce(p_payload->>'surname', ''))) = 0 then
    raise exception 'Surname is required.';
  end if;

  v_phone := regexp_replace(coalesce(p_payload->>'phone', ''), '[^0-9]', '', 'g');
  if length(v_phone) < 10 then
    raise exception 'Enter a valid phone number.';
  end if;
  if length(regexp_replace(coalesce(p_payload->>'whatsapp', ''), '[^0-9]', '', 'g')) < 10 then
    raise exception 'Enter a valid WhatsApp number.';
  end if;

  v_email := lower(trim(coalesce(p_payload->>'email', '')));
  if v_email <> '' and v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'Enter a valid email address or leave it empty.';
  end if;

  if length(trim(coalesce(p_payload->>'church_name', ''))) = 0 then
    raise exception 'Church or centre name is required.';
  end if;
  if length(trim(coalesce(p_payload->>'state', ''))) = 0 then
    raise exception 'Select your state.';
  end if;
  if length(trim(coalesce(p_payload->>'lga', ''))) = 0 then
    raise exception 'Select your local government area.';
  end if;
  if length(trim(coalesce(p_payload->>'town', ''))) = 0 then
    raise exception 'Town or city is required.';
  end if;
  if length(trim(coalesce(p_payload->>'church_address', ''))) = 0 then
    raise exception 'Church street address is required.';
  end if;
  if length(trim(coalesce(p_payload->>'biography', ''))) < 20 then
    raise exception 'Please write a short biography of at least 20 characters.';
  end if;
  if coalesce((p_payload->>'consent')::boolean, false) is not true then
    raise exception 'Please agree that your profile and contact details may be published.';
  end if;

  v_photos := coalesce(p_payload->'photos', '[]'::jsonb);
  if jsonb_typeof(v_photos) <> 'array' then
    v_photos := '[]'::jsonb;
  end if;
  v_photo_count := jsonb_array_length(v_photos);
  if v_photo_count < 1 then
    raise exception 'Add at least one profile photograph.';
  end if;
  if v_position = 'elder' and v_photo_count > 1 then
    raise exception 'Elders submit one profile photograph.';
  end if;
  if v_photo_count > 5 then
    raise exception 'Add at most five photographs.';
  end if;

  if v_position = 'elder' and length(trim(coalesce(p_payload->>'elder_department', ''))) = 0 then
    raise exception 'Choose your ministry or department.';
  end if;

  -- Friendly duplicate guard: one open or published record per phone number.
  if exists (
    select 1 from public.pastor_submissions s
    where s.status <> 'rejected'
      and regexp_replace(s.phone, '[^0-9]', '', 'g') = v_phone
  ) then
    raise exception 'A submission with this phone number has already been received. Contact the church office if you need to update it.';
  end if;

  select count(*) into v_recent
  from public.pastor_submissions
  where created_at > now() - interval '1 hour';
  if v_recent > 40 then
    raise exception 'Too many submissions right now. Please try again later.';
  end if;

  insert into public.pastor_submissions (
    position, first_name, middle_name, surname, phone, whatsapp, email, consent_public,
    biography, elder_department, church_name, country, state, lga, town, church_address,
    church_photo_path, church_place_id, latitude, longitude
  ) values (
    v_position,
    trim(coalesce(p_payload->>'first_name', '')),
    trim(coalesce(p_payload->>'middle_name', '')),
    trim(coalesce(p_payload->>'surname', '')),
    trim(coalesce(p_payload->>'phone', '')),
    trim(coalesce(p_payload->>'whatsapp', '')),
    v_email,
    true,
    trim(coalesce(p_payload->>'biography', '')),
    trim(coalesce(p_payload->>'elder_department', '')),
    trim(coalesce(p_payload->>'church_name', '')),
    coalesce(nullif(trim(coalesce(p_payload->>'country', '')), ''), 'Nigeria'),
    trim(coalesce(p_payload->>'state', '')),
    trim(coalesce(p_payload->>'lga', '')),
    trim(coalesce(p_payload->>'town', '')),
    trim(coalesce(p_payload->>'church_address', '')),
    coalesce(trim(coalesce(p_payload->>'church_photo_path', '')), ''),
    coalesce(trim(coalesce(p_payload->>'church_place_id', '')), ''),
    nullif(p_payload->>'latitude', '')::double precision,
    nullif(p_payload->>'longitude', '')::double precision
  ) returning id, reference, created_at into v_id, v_reference, v_created;

  v_index := 0;
  for v_row in
    select value from jsonb_array_elements_text(v_photos) as t(value)
  loop
    if length(trim(v_row.value)) > 0 then
      insert into public.pastor_submission_photos (submission_id, storage_path, position)
      values (v_id, trim(v_row.value), v_index);
      v_index := v_index + 1;
    end if;
  end loop;

  if v_position = 'pastor' then
    v_programmes := coalesce(p_payload->'programmes', '[]'::jsonb);
    if jsonb_typeof(v_programmes) = 'array' then
      v_index := 0;
      for v_row in
        select
          coalesce(nullif(trim(x->>'day_of_week'), ''), nullif(trim(x->>'day'), '')) as day,
          trim(coalesce(x->>'start_time', '')) as start_time,
          trim(coalesce(x->>'end_time', '')) as end_time,
          trim(coalesce(x->>'service_name', '')) as service_name,
          trim(coalesce(x->>'service_title', '')) as service_title
        from jsonb_array_elements(v_programmes) as x
      loop
        v_day := v_row.day;
        v_start := v_row.start_time;
        v_end := v_row.end_time;
        if coalesce(v_day, '') = '' and coalesce(v_start, '') = '' and coalesce(v_end, '') = '' then
          continue;
        end if;
        if coalesce(v_day, '') not in ('Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday') then
          raise exception 'Choose a valid day for every programme.';
        end if;
        if v_start !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or v_end !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
          raise exception 'Use 24-hour times for every programme, for example 05:00 or 17:30.';
        end if;
        insert into public.pastor_programmes (submission_id, service_name, service_title, day_of_week, start_time, end_time, position)
        values (v_id, v_row.service_name, v_row.service_title, v_day, v_start::time, v_end::time, v_index);
        v_index := v_index + 1;
      end loop;
    end if;
  end if;

  return jsonb_build_object('id', v_id, 'reference', v_reference, 'created_at', v_created);
end;
$$;

-- ---------------------------------------------------------------------------
-- Link-only administration
-- ---------------------------------------------------------------------------
create or replace function public.pastor_admin_list(
  p_key text,
  p_search text default '',
  p_position text default '',
  p_status text default '',
  p_state text default '',
  p_church text default '',
  p_sort text default 'newest',
  p_limit integer default 60,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_stats jsonb;
  v_rows jsonb;
  v_search text := lower(trim(coalesce(p_search, '')));
  v_church text := lower(trim(coalesce(p_church, '')));
begin
  perform public.pastor_require_key(p_key);

  select jsonb_build_object(
    'total', count(*),
    'pending', count(*) filter (where status = 'pending'),
    'published', count(*) filter (where status = 'published'),
    'rejected', count(*) filter (where status = 'rejected')
  ) into v_stats
  from public.pastor_submissions;

  select coalesce(jsonb_agg(row_json), '[]'::jsonb) into v_rows
  from (
    select jsonb_build_object(
        'id', s.id,
        'reference', s.reference,
        'full_name', trim(s.first_name || ' ' || coalesce(nullif(s.middle_name, '') || ' ', '') || s.surname),
        'position', s.position,
        'church_name', s.church_name,
        'state', s.state,
        'town', s.town,
        'status', s.status,
        'created_at', s.created_at,
        'published_at', s.published_at,
        'photo', coalesce((
          select p.storage_path from public.pastor_submission_photos p
          where p.submission_id = s.id order by p.position limit 1
        ), '')
      ) as row_json
    from public.pastor_submissions s
    where (v_search = '' or lower(s.first_name || ' ' || s.middle_name || ' ' || s.surname) like '%' || v_search || '%')
      and (coalesce(p_position, '') = '' or s.position = p_position)
      and (coalesce(p_status, '') = '' or s.status = p_status)
      and (coalesce(p_state, '') = '' or s.state = p_state)
      and (v_church = '' or lower(s.church_name) like '%' || v_church || '%')
    order by
      case when p_sort = 'oldest' then s.created_at end asc nulls last,
      case when p_sort = 'oldest' then null else s.created_at end desc nulls last
    limit greatest(1, least(coalesce(p_limit, 60), 200))
    offset greatest(0, coalesce(p_offset, 0))
  ) q;

  return jsonb_build_object('stats', v_stats, 'rows', v_rows);
end;
$$;

create or replace function public.pastor_admin_detail(p_key text, p_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_row jsonb;
begin
  perform public.pastor_require_key(p_key);

  select to_jsonb(s) || jsonb_build_object(
    'full_name', trim(s.first_name || ' ' || coalesce(nullif(s.middle_name, '') || ' ', '') || s.surname),
    'photos', coalesce((
      select jsonb_agg(p.storage_path order by p.position)
      from public.pastor_submission_photos p where p.submission_id = s.id
    ), '[]'::jsonb),
    'programmes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', g.id,
        'service_name', g.service_name,
        'service_title', g.service_title,
        'day_of_week', g.day_of_week,
        'start_time', to_char(g.start_time, 'HH24:MI'),
        'end_time', to_char(g.end_time, 'HH24:MI')
      ) order by g.position, g.start_time)
      from public.pastor_programmes g where g.submission_id = s.id
    ), '[]'::jsonb)
  ) into v_row
  from public.pastor_submissions s
  where s.id = p_id;

  if v_row is null then
    raise exception 'Submission not found.';
  end if;
  return v_row;
end;
$$;

create or replace function public.pastor_admin_set_status(p_key text, p_id uuid, p_status text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text := lower(trim(coalesce(p_status, '')));
  v_consent boolean;
begin
  perform public.pastor_require_key(p_key);

  if v_status not in ('pending', 'published', 'rejected') then
    raise exception 'Unknown status.';
  end if;

  select consent_public into v_consent from public.pastor_submissions where id = p_id;
  if not found then
    raise exception 'Submission not found.';
  end if;
  if v_status = 'published' and v_consent is not true then
    raise exception 'This minister did not consent to publication, so the profile cannot be published.';
  end if;

  update public.pastor_submissions
  set status = v_status,
      published_at = case when v_status = 'published' then coalesce(published_at, now()) else published_at end,
      rejected_at = case when v_status = 'rejected' then now() else null end,
      updated_at = now()
  where id = p_id;

  return jsonb_build_object('id', p_id, 'status', v_status, 'published_at',
    (select published_at from public.pastor_submissions where id = p_id));
end;
$$;

create or replace function public.pastor_admin_update(p_key text, p_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_position text;
  v_row record;
  v_index integer := 0;
begin
  perform public.pastor_require_key(p_key);

  select position into v_position from public.pastor_submissions where id = p_id;
  if v_position is null then
    raise exception 'Submission not found.';
  end if;

  update public.pastor_submissions set
    first_name = coalesce(nullif(trim(v_payload->>'first_name'), ''), first_name),
    middle_name = coalesce(trim(v_payload->>'middle_name'), middle_name),
    surname = coalesce(nullif(trim(v_payload->>'surname'), ''), surname),
    phone = coalesce(nullif(trim(v_payload->>'phone'), ''), phone),
    whatsapp = coalesce(nullif(trim(v_payload->>'whatsapp'), ''), whatsapp),
    email = coalesce(lower(trim(v_payload->>'email')), email),
    biography = coalesce(nullif(trim(v_payload->>'biography'), ''), biography),
    elder_department = coalesce(trim(v_payload->>'elder_department'), elder_department),
    church_name = coalesce(nullif(trim(v_payload->>'church_name'), ''), church_name),
    state = coalesce(nullif(trim(v_payload->>'state'), ''), state),
    lga = coalesce(nullif(trim(v_payload->>'lga'), ''), lga),
    town = coalesce(nullif(trim(v_payload->>'town'), ''), town),
    church_address = coalesce(nullif(trim(v_payload->>'church_address'), ''), church_address),
    updated_at = now()
  where id = p_id;

  if v_position = 'pastor' and jsonb_typeof(v_payload->'programmes') = 'array' then
    delete from public.pastor_programmes where submission_id = p_id;
    for v_row in
      select
        coalesce(nullif(trim(x->>'day_of_week'), ''), nullif(trim(x->>'day'), '')) as day,
        trim(coalesce(x->>'start_time', '')) as start_time,
        trim(coalesce(x->>'end_time', '')) as end_time,
        trim(coalesce(x->>'service_name', '')) as service_name,
        trim(coalesce(x->>'service_title', '')) as service_title
      from jsonb_array_elements(v_payload->'programmes') as x
    loop
      if coalesce(v_row.day, '') = '' and coalesce(v_row.start_time, '') = '' and coalesce(v_row.end_time, '') = '' then
        continue;
      end if;
      if coalesce(v_row.day, '') not in ('Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday') then
        raise exception 'Choose a valid day for every programme.';
      end if;
      if v_row.start_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or v_row.end_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
        raise exception 'Use 24-hour times for every programme.';
      end if;
      insert into public.pastor_programmes (submission_id, service_name, service_title, day_of_week, start_time, end_time, position)
      values (p_id, v_row.service_name, v_row.service_title, v_row.day, v_row.start_time::time, v_row.end_time::time, v_index);
      v_index := v_index + 1;
    end loop;
  end if;

  return public.pastor_admin_detail(p_key, p_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Public output: published records only, whitelisted fields only.
-- ---------------------------------------------------------------------------
create or replace function public.pastor_directory(
  p_search text default '',
  p_state text default '',
  p_town text default ''
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id,
    'full_name', trim(s.first_name || ' ' || coalesce(nullif(s.middle_name, '') || ' ', '') || s.surname),
    'position', s.position,
    'church_name', s.church_name,
    'state', s.state,
    'lga', s.lga,
    'town', s.town,
    'email', s.email,
    'phone', s.phone,
    'whatsapp', s.whatsapp,
    'biography', s.biography,
    'elder_department', s.elder_department,
    'published_at', s.published_at,
    'photo', coalesce((select p.storage_path from public.pastor_submission_photos p
                       where p.submission_id = s.id order by p.position limit 1), '')
  ) order by s.published_at desc nulls last, s.created_at desc), '[]'::jsonb)
  from public.pastor_submissions s
  where s.status = 'published'
    and (coalesce(trim(p_search), '') = ''
         or lower(s.first_name || ' ' || s.middle_name || ' ' || s.surname || ' ' || s.church_name || ' ' || s.town)
            like '%' || lower(trim(p_search)) || '%')
    and (coalesce(trim(p_state), '') = '' or s.state = p_state)
    and (coalesce(trim(p_town), '') = '' or lower(s.town) = lower(trim(p_town)));
$$;

create or replace function public.pastor_public_profile(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select to_jsonb(x) from (
    select
      s.id,
      trim(s.first_name || ' ' || coalesce(nullif(s.middle_name, '') || ' ', '') || s.surname) as full_name,
      s.position,
      s.church_name,
      s.state,
      s.lga,
      s.town,
      s.church_address,
      s.church_photo_path,
      s.latitude,
      s.longitude,
      s.biography,
      s.elder_department,
      s.email,
      s.phone,
      s.whatsapp,
      s.published_at,
      coalesce((select jsonb_agg(p.storage_path order by p.position)
                from public.pastor_submission_photos p where p.submission_id = s.id), '[]'::jsonb) as photos,
      coalesce((select jsonb_agg(jsonb_build_object(
                  'service_name', g.service_name,
                  'service_title', g.service_title,
                  'day_of_week', g.day_of_week,
                  'start_time', to_char(g.start_time, 'HH24:MI'),
                  'end_time', to_char(g.end_time, 'HH24:MI')
                ) order by g.position, g.start_time)
                from public.pastor_programmes g where g.submission_id = s.id), '[]'::jsonb) as programmes
    from public.pastor_submissions s
    where s.id = p_id and s.status = 'published'
  ) x;
$$;

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------
alter table public.pastor_submissions enable row level security;
alter table public.pastor_submission_photos enable row level security;
alter table public.pastor_programmes enable row level security;
alter table public.pastor_admin_links enable row level security;

revoke all on public.pastor_submissions from anon, authenticated;
revoke all on public.pastor_submission_photos from anon, authenticated;
revoke all on public.pastor_programmes from anon, authenticated;
revoke all on public.pastor_admin_links from anon, authenticated;

revoke all on function public.pastor_admin_key_ok(text) from public, anon, authenticated;
revoke all on function public.pastor_require_key(text) from public, anon, authenticated;

revoke all on function public.submit_pastor_submission(jsonb) from public;
revoke all on function public.pastor_admin_list(text, text, text, text, text, text, text, integer, integer) from public;
revoke all on function public.pastor_admin_detail(text, uuid) from public;
revoke all on function public.pastor_admin_set_status(text, uuid, text) from public;
revoke all on function public.pastor_admin_update(text, uuid, jsonb) from public;
revoke all on function public.pastor_directory(text, text, text) from public;
revoke all on function public.pastor_public_profile(uuid) from public;

grant execute on function public.submit_pastor_submission(jsonb) to anon, authenticated;
grant execute on function public.pastor_admin_list(text, text, text, text, text, text, text, integer, integer) to anon, authenticated;
grant execute on function public.pastor_admin_detail(text, uuid) to anon, authenticated;
grant execute on function public.pastor_admin_set_status(text, uuid, text) to anon, authenticated;
grant execute on function public.pastor_admin_update(text, uuid, jsonb) to anon, authenticated;
grant execute on function public.pastor_directory(text, text, text) to anon, authenticated;
grant execute on function public.pastor_public_profile(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- Photograph storage: uploads land in an unguessable per-submission folder.
-- The bucket is public, so a known object URL renders without any policy. No
-- select policy is granted on purpose: a select policy would let anyone list
-- the bucket and enumerate photographs of ministers still pending review.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('pastor-photos', 'pastor-photos', true, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = true, file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg','image/png','image/webp'];

drop policy if exists pastor_photos_public_read on storage.objects;

drop policy if exists pastor_photos_public_upload on storage.objects;
create policy pastor_photos_public_upload on storage.objects
  for insert to anon, authenticated
  with check (bucket_id = 'pastor-photos' and (storage.foldername(name))[1] = 'submissions');

drop policy if exists pastor_photos_no_overwrite on storage.objects;
create policy pastor_photos_no_overwrite on storage.objects
  for update to anon, authenticated
  using (false) with check (false);

drop policy if exists pastor_photos_no_delete on storage.objects;
create policy pastor_photos_no_delete on storage.objects
  for delete to anon, authenticated
  using (false);
