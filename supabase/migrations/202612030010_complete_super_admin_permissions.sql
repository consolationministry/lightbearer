
update public.elders_admin_users
set permissions=coalesce(permissions,'{}'::jsonb)||'{"pastor_submissions":true,"programmes":true,"reports":true,"payments":true,"manage_admins":true}'::jsonb
where role='super_admin';

create or replace function public.pastor_require_permission(p_permission text)
returns void language plpgsql stable security definer set search_path=''
as $function$
begin
 if auth.uid() is null then raise exception 'An authorised Elders administrator session is required.'; end if;
 if p_permission not in ('pastor_submissions','programmes','reports','payments','manage_admins') then raise exception 'Unknown administrator permission.'; end if;
 if not exists(
  select 1 from public.elders_admin_users e
  where e.user_id=auth.uid()
    and (e.role='super_admin' or coalesce((e.permissions->>p_permission)::boolean,false) is true)
 ) then raise exception 'Your Elders account does not have the required permission: %.',p_permission; end if;
end;
$function$;
revoke all on function public.pastor_require_permission(text) from public,anon;
grant execute on function public.pastor_require_permission(text) to authenticated;
