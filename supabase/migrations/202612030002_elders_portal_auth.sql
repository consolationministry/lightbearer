create table if not exists public.elders_admin_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  role text not null default 'administrator' check (role in ('super_admin', 'administrator', 'reviewer')),
  permissions jsonb not null default '{"pastor_submissions": true}'::jsonb,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id)
);
alter table public.elders_admin_users enable row level security;
revoke all on table public.elders_admin_users from anon;
grant select on table public.elders_admin_users to authenticated;
drop policy if exists elders_admin_users_read_self on public.elders_admin_users;
create policy elders_admin_users_read_self on public.elders_admin_users
  for select to authenticated using (user_id = (select auth.uid()));
create or replace function public.is_elders_admin()
returns boolean language sql stable security definer set search_path = ''
as $function$
  select exists (select 1 from public.elders_admin_users where user_id = (select auth.uid()));
$function$;
revoke all on function public.is_elders_admin() from public, anon;
grant execute on function public.is_elders_admin() to authenticated;
insert into public.elders_admin_users (user_id, email, role, permissions)
select u.id, lower(u.email), 'super_admin',
  '{"pastor_submissions": true, "manage_admins": true, "programmes": true, "reports": true}'::jsonb
from auth.users u where lower(u.email) = lower('olaosebikanelijah936@gmail.com')
on conflict (user_id) do update set email = excluded.email, role = excluded.role, permissions = excluded.permissions;
create or replace function public.pastor_require_key(p_key text)
returns void language plpgsql stable security definer set search_path to 'public'
as $function$
begin
  if auth.uid() is null or not exists (
    select 1 from public.elders_admin_users e where e.user_id = auth.uid()
  ) then
    raise exception 'An authorised Elders administrator session is required.';
  end if;
end;
$function$;
revoke all on function public.pastor_admin_list(text,text,text,text,text,text,text,integer,integer) from public, anon;
revoke all on function public.pastor_admin_detail(text,uuid) from public, anon;
revoke all on function public.pastor_admin_set_status(text,uuid,text) from public, anon;
revoke all on function public.pastor_admin_update(text,uuid,jsonb) from public, anon;
revoke all on function public.pastor_require_key(text) from public, anon;
grant execute on function public.pastor_admin_list(text,text,text,text,text,text,text,integer,integer) to authenticated;
grant execute on function public.pastor_admin_detail(text,uuid) to authenticated;
grant execute on function public.pastor_admin_set_status(text,uuid,text) to authenticated;
grant execute on function public.pastor_admin_update(text,uuid,jsonb) to authenticated;
grant execute on function public.pastor_require_key(text) to authenticated;
