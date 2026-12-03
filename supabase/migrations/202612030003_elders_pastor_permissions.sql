create or replace function public.pastor_require_key(p_key text)
returns void
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
begin
  if auth.uid() is null or not exists (
    select 1
    from public.elders_admin_users e
    where e.user_id = auth.uid()
      and coalesce((e.permissions ->> 'pastor_submissions')::boolean, false) is true
  ) then
    raise exception 'An Elders administrator with Pastor Submissions permission is required.';
  end if;
end;
$function$;
revoke all on function public.pastor_require_key(text) from public, anon;
grant execute on function public.pastor_require_key(text) to authenticated;
update public.pastor_admin_links set revoked = true where revoked = false;
