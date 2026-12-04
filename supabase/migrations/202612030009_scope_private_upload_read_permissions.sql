
drop policy if exists pastor_portal_private_owner_or_elders_read on storage.objects;
create policy pastor_portal_private_owner_or_elders_read on storage.objects
for select to authenticated
using (
 bucket_id='pastor-portal-private'
 and (
  (
   (storage.foldername(name))[1]=(select auth.uid())::text
   and exists(select 1 from public.pastor_accounts a where a.user_id=(select auth.uid()) and a.submission_id::text=(storage.foldername(name))[2])
  )
  or exists(
   select 1 from public.elders_admin_users e
   where e.user_id=(select auth.uid())
    and (
     ((storage.foldername(name))[3]='gallery' and coalesce((e.permissions->>'pastor_submissions')::boolean,false))
     or ((storage.foldername(name))[3]='programmes' and coalesce((e.permissions->>'programmes')::boolean,false))
     or ((storage.foldername(name))[3]='reports' and coalesce((e.permissions->>'reports')::boolean,false))
    )
  )
 )
);
