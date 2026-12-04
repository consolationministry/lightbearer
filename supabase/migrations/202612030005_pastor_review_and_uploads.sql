
-- Secure pastor uploads and Elders review workflows.
insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('pastor-portal-private','pastor-portal-private',false,15728640,
  array['image/jpeg','image/png','image/webp','application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','text/plain'])
on conflict (id) do update set public=false,file_size_limit=15728640,allowed_mime_types=excluded.allowed_mime_types;

create table if not exists public.pastor_gallery_assets (
 id uuid primary key default gen_random_uuid(),
 submission_id uuid not null references public.pastor_submissions(id) on delete cascade,
 storage_path text not null unique,
 caption text not null default '',
 status text not null default 'pending' check(status in ('pending','approved','revision_requested','rejected')),
 reviewer_note text not null default '',
 reviewed_by uuid references auth.users(id),
 reviewed_at timestamptz,
 public_storage_path text,
 created_at timestamptz not null default now()
);
create index if not exists pastor_gallery_assets_submission_created on public.pastor_gallery_assets(submission_id,created_at desc);

create table if not exists public.pastor_admin_audit (
 id uuid primary key default gen_random_uuid(),
 actor_user_id uuid references auth.users(id),
 submission_id uuid references public.pastor_submissions(id) on delete set null,
 entity_type text not null,
 entity_id uuid,
 action text not null,
 note text not null default '',
 created_at timestamptz not null default now()
);
create index if not exists pastor_admin_audit_created on public.pastor_admin_audit(created_at desc);

alter table public.pastor_gallery_assets enable row level security;
alter table public.pastor_admin_audit enable row level security;
revoke all on public.pastor_gallery_assets,public.pastor_admin_audit from anon,authenticated;

drop policy if exists pastor_portal_private_owner_upload on storage.objects;
create policy pastor_portal_private_owner_upload on storage.objects
for insert to authenticated
with check (
 bucket_id='pastor-portal-private'
 and (storage.foldername(name))[1]=(select auth.uid())::text
 and exists (
   select 1 from public.pastor_accounts a
   where a.user_id=(select auth.uid())
     and a.submission_id::text=(storage.foldername(name))[2]
 )
);
drop policy if exists pastor_portal_private_owner_or_elders_read on storage.objects;
create policy pastor_portal_private_owner_or_elders_read on storage.objects
for select to authenticated
using (
 bucket_id='pastor-portal-private'
 and (
   (
     (storage.foldername(name))[1]=(select auth.uid())::text
     and exists (
       select 1 from public.pastor_accounts a
       where a.user_id=(select auth.uid())
         and a.submission_id::text=(storage.foldername(name))[2]
     )
   )
   or exists (
     select 1 from public.elders_admin_users e
     where e.user_id=(select auth.uid())
       and coalesce((e.permissions->>'pastor_submissions')::boolean,false)
   )
 )
);

create or replace function public.pastor_claim_account()
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare v_uid uuid:=auth.uid(); v_email text; v_submission uuid; v_existing uuid;
begin
 if v_uid is null then raise exception 'Sign in before linking your pastor account.'; end if;
 select a.submission_id into v_existing from public.pastor_accounts a where a.user_id=v_uid;
 if v_existing is not null then
   update public.pastor_accounts set last_seen_at=now() where user_id=v_uid;
   return jsonb_build_object('linked',true,'submission_id',v_existing);
 end if;
 select lower(u.email) into v_email from auth.users u where u.id=v_uid and u.email_confirmed_at is not null;
 if v_email is null then raise exception 'Confirm your email address before linking your pastor account.'; end if;
 select s.id into v_submission from public.pastor_submissions s
 where lower(s.email)=v_email and s.status<>'rejected'
 order by s.created_at desc limit 1;
 if v_submission is null then raise exception 'No active pastor registration matches this confirmed email. Contact the church office to link your account.'; end if;
 insert into public.pastor_accounts(user_id,submission_id,last_seen_at) values(v_uid,v_submission,now());
 return jsonb_build_object('linked',true,'submission_id',v_submission);
end;
$function$;

create or replace function public.pastor_portal_dashboard()
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare v_uid uuid:=auth.uid(); v_submission uuid; v_profile jsonb; v_data jsonb;
begin
 if v_uid is null then raise exception 'Sign in to continue.'; end if;
 select a.submission_id into v_submission from public.pastor_accounts a where a.user_id=v_uid;
 if v_submission is null then raise exception 'Your login is not linked to a pastor registration yet.'; end if;
 select to_jsonb(s)||jsonb_build_object(
  'submission_id',s.id,
  'full_name',trim(concat_ws(' ',s.first_name,nullif(s.middle_name,''),s.surname)),
  'photos',coalesce((select jsonb_agg(p.storage_path order by p.position) from public.pastor_submission_photos p where p.submission_id=s.id),'[]'::jsonb),
  'programmes',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'service_name',p.service_name,'service_title',p.service_title,'day_of_week',p.day_of_week,'start_time',to_char(p.start_time,'HH24:MI'),'end_time',to_char(p.end_time,'HH24:MI')) order by p.position,p.start_time) from public.pastor_programmes p where p.submission_id=s.id),'[]'::jsonb),
  'gallery_assets',coalesce((select jsonb_agg(jsonb_build_object('id,g.id','id',g.id,'storage_path',g.storage_path,'caption',g.caption,'status',g.status,'reviewer_note',g.reviewer_note,'created_at',g.created_at,'public_storage_path',g.public_storage_path) order by g.created_at desc) from public.pastor_gallery_assets g where g.submission_id=s.id),'[]'::jsonb)
 ) into v_profile from public.pastor_submissions s where s.id=v_submission;
 select jsonb_build_object(
  'profile',v_profile,
  'counts',jsonb_build_object(
   'profile_reviews',(select count(*) from public.pastor_profile_revisions r where r.submission_id=v_submission),
   'pending_programmes',(select count(*) from public.pastor_special_programmes p where p.submission_id=v_submission and p.status='pending'),
   'reports',(select count(*) from public.pastor_church_reports r where r.submission_id=v_submission),
   'unread_notifications',(select count(*) from public.pastor_notifications n where n.submission_id=v_submission and n.read_at is null),
   'unpaid_invoices',(select count(*) from public.pastor_invoices i where i.submission_id=v_submission and i.status in ('pending','processing'))
  ),
  'recent_notifications',(select coalesce(jsonb_agg(to_jsonb(n) order by n.created_at desc),'[]'::jsonb) from (select * from public.pastor_notifications where submission_id=v_submission order by created_at desc limit 12) n),
  'recent_programmes',(select coalesce(jsonb_agg(to_jsonb(p) order by p.created_at desc),'[]'::jsonb) from (select * from public.pastor_special_programmes where submission_id=v_submission order by created_at desc limit 10) p),
  'recent_reports',(select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc),'[]'::jsonb) from (select * from public.pastor_church_reports where submission_id=v_submission order by created_at desc limit 10) r),
  'recent_invoices',(select coalesce(jsonb_agg(to_jsonb(i) order by i.created_at desc),'[]'::jsonb) from (select * from public.pastor_invoices where submission_id=v_submission order by created_at desc limit 10) i),
  'recent_reviews',(select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc),'[]'::jsonb) from (select * from public.pastor_profile_revisions where submission_id=v_submission order by created_at desc limit 10) r)
 ) into v_data;
 return v_data;
end;
$function$;

create or replace function public.pastor_submit_gallery_asset(p_path text,p_caption text default '')
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare v_uid uuid:=auth.uid(); v_submission uuid; v_id uuid;
begin
 if v_uid is null then raise exception 'Sign in to continue.'; end if;
 select submission_id into v_submission from public.pastor_accounts where user_id=v_uid;
 if v_submission is null then raise exception 'Pastor account not linked.'; end if;
 if p_path is null or split_part(p_path,'/',1)<>v_uid::text or split_part(p_path,'/',2)<>v_submission::text or split_part(p_path,'/',3)<>'gallery' then raise exception 'This upload does not belong to your pastor account.'; end if;
 insert into public.pastor_gallery_assets(submission_id,storage_path,caption) values(v_submission,p_path,left(coalesce(p_caption,''),240)) returning id into v_id;
 insert into public.pastor_notifications(submission_id,title,message,category) values(v_submission,'Gallery photo submitted','Your new gallery photo is waiting for Elders review.','profile');
 return jsonb_build_object('id',v_id,'status','pending');
end;
$function$;

create or replace function public.pastor_submit_special_programme(p_title text,p_description text,p_venue text,p_starts_at timestamptz,p_ends_at timestamptz,p_flyer_path text default '')
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare v_uid uuid:=auth.uid(); v_submission uuid; v_id uuid;
begin
 if v_uid is null then raise exception 'Sign in to continue.'; end if;
 select submission_id into v_submission from public.pastor_accounts where user_id=v_uid;
 if v_submission is null then raise exception 'Pastor account not linked.'; end if;
 if nullif(trim(coalesce(p_title,'')),'') is null or p_starts_at is null then raise exception 'Programme title and start date are required.'; end if;
 if p_ends_at is not null and p_ends_at<p_starts_at then raise exception 'End date cannot be before start date.'; end if;
 if coalesce(p_flyer_path,'')<>'' and (split_part(p_flyer_path,'/',1)<>v_uid::text or split_part(p_flyer_path,'/',2)<>v_submission::text or split_part(p_flyer_path,'/',3)<>'programmes') then raise exception 'The programme flyer upload does not belong to your account.'; end if;
 insert into public.pastor_special_programmes(submission_id,title,description,venue,starts_at,ends_at,flyer_path)
 values(v_submission,left(trim(p_title),160),left(coalesce(p_description,''),5000),left(coalesce(p_venue,''),240),p_starts_at,p_ends_at,left(coalesce(p_flyer_path,''),500)) returning id into v_id;
 insert into public.pastor_notifications(submission_id,title,message,category) values(v_submission,'Special programme submitted','Your programme has been sent to the Elders for review.','programme');
 return jsonb_build_object('id',v_id,'status','pending');
end;
$function$;

create or replace function public.pastor_submit_church_report(p_title text,p_period text,p_body text,p_attachments text[] default '{}')
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare v_uid uuid:=auth.uid(); v_submission uuid; v_id uuid; v_path text;
begin
 if v_uid is null then raise exception 'Sign in to continue.'; end if;
 select submission_id into v_submission from public.pastor_accounts where user_id=v_uid;
 if v_submission is null then raise exception 'Pastor account not linked.'; end if;
 if nullif(trim(coalesce(p_title,'')),'') is null or nullif(trim(coalesce(p_body,'')),'') is null then raise exception 'Report title and report details are required.'; end if;
 foreach v_path in array coalesce(p_attachments,'{}'::text[]) loop
  if split_part(v_path,'/',1)<>v_uid::text or split_part(v_path,'/',2)<>v_submission::text or split_part(v_path,'/',3)<>'reports' then raise exception 'A report attachment does not belong to your account.'; end if;
 end loop;
 insert into public.pastor_church_reports(submission_id,title,report_period,report_body,attachment_paths)
 values(v_submission,left(trim(p_title),160),left(coalesce(p_period,''),80),left(p_body,20000),coalesce(p_attachments,'{}'::text[])) returning id into v_id;
 insert into public.pastor_notifications(submission_id,title,message,category) values(v_submission,'Church report submitted','Your church report has been sent to the Elders for review.','report');
 return jsonb_build_object('id',v_id,'status','pending');
end;
$function$;

create or replace function public.pastor_admin_review_queue(p_key text)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare v_uid uuid:=auth.uid();
begin
 perform public.pastor_require_key(p_key);
 return jsonb_build_object(
  'profiles',(select coalesce(jsonb_agg(x order by (x->>'created_at') desc),'[]'::jsonb) from (
   select jsonb_build_object('id',r.id,'submission_id',s.id,'reference',s.reference,'full_name',trim(concat_ws(' ',s.first_name,nullif(s.middle_name,''),s.surname)),'church_name',s.church_name,'email',s.email,'payload',r.payload,'pastor_note',r.pastor_note,'created_at',r.created_at) x from public.pastor_profile_revisions r join public.pastor_submissions s on s.id=r.submission_id where r.status='pending'
  ) q),
  'programmes',(select coalesce(jsonb_agg(x order by (x->>'created_at') desc),'[]'::jsonb) from (
   select jsonb_build_object('id,p.id','id',p.id,'submission_id',s.id,'reference',s.reference,'full_name',trim(concat_ws(' ',s.first_name,nullif(s.middle_name,''),s.surname)),'church_name',s.church_name,'title',p.title,'description',p.description,'venue',p.venue,'starts_at',p.starts_at,'ends_at',p.ends_at,'flyer_path',p.flyer_path,'created_at',p.created_at) x from public.pastor_special_programmes p join public.pastor_submissions s on s.id=p.submission_id where p.status='pending'
  ) q),
  'reports',(select coalesce(jsonb_agg(x order by (x->>'created_at') desc),'[]'::jsonb) from (
   select jsonb_build_object('id',r.id,'submission_id',s.id,'reference',s.reference,'full_name',trim(concat_ws(' ',s.first_name,nullif(s.middle_name,''),s.surname)),'church_name',s.church_name,'title',r.title,'report_period',r.report_period,'report_body',r.report_body,'attachment_paths',r.attachment_paths,'created_at',r.created_at) x from public.pastor_church_reports r join public.pastor_submissions s on s.id=r.submission_id where r.status='pending'
  ) q),
  'gallery',(select coalesce(jsonb_agg(x order by (x->>'created_at') desc),'[]'::jsonb) from (
   select jsonb_build_object('id',g.id,'submission_id',s.id,'reference',s.reference,'full_name',trim(concat_ws(' ',s.first_name,nullif(s.middle_name,''),s.surname)),'church_name',s.church_name,'storage_path',g.storage_path,'caption',g.caption,'created_at',g.created_at) x from public.pastor_gallery_assets g join public.pastor_submissions s on s.id=g.submission_id where g.status='pending'
  ) q)
 );
end;
$function$;

create or replace function public.pastor_admin_review_profile(p_key text,p_revision_id uuid,p_decision text,p_note text default '')
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare v_row public.pastor_profile_revisions%rowtype; v_decision text:=lower(trim(coalesce(p_decision,''))); v_payload jsonb;
begin
 perform public.pastor_require_key(p_key);
 if v_decision not in ('approved','revision_requested','rejected') then raise exception 'Choose a valid review decision.'; end if;
 select * into v_row from public.pastor_profile_revisions where id=p_revision_id for update;
 if not found or v_row.status<>'pending' then raise exception 'This profile revision is no longer awaiting review.'; end if;
 v_payload:=v_row.payload;
 if v_decision='approved' then
  update public.pastor_submissions set
   first_name=coalesce(v_payload->>'first_name',first_name),
   middle_name=coalesce(v_payload->>'middle_name',middle_name),
   surname=coalesce(v_payload->>'surname',surname),
   phone=coalesce(v_payload->>'phone',phone),
   whatsapp=coalesce(v_payload->>'whatsapp',whatsapp),
   email=coalesce(v_payload->>'email',email),
   biography=coalesce(v_payload->>'biography',biography),
   church_name=coalesce(v_payload->>'church_name',church_name),
   country=coalesce(v_payload->>'country',country),
   state=coalesce(v_payload->>'state',state),
   lga=coalesce(v_payload->>'lga',lga),
   town=coalesce(v_payload->>'town',town),
   church_address=coalesce(v_payload->>'church_address',church_address),
   updated_at=now()
  where id=v_row.submission_id;
 end if;
 update public.pastor_profile_revisions set status=v_decision,reviewer_note=left(coalesce(p_note,''),2000),reviewed_by=auth.uid(),reviewed_at=now() where id=p_revision_id;
 insert into public.pastor_notifications(submission_id,title,message,category) values(v_row.submission_id,
  case when v_decision='approved' then 'Profile changes approved' when v_decision='revision_requested' then 'Profile changes need revision' else 'Profile changes declined' end,
  case when v_decision='approved' then 'Your approved profile changes are now reflected in your pastor profile.' else coalesce(nullif(trim(p_note),''),'Please contact the Elders office for more information.') end,'profile');
 insert into public.pastor_admin_audit(actor_user_id,submission_id,entity_type,entity_id,action,note) values(auth.uid(),v_row.submission_id,'profile_revision',p_revision_id,v_decision,left(coalesce(p_note,''),2000));
 return jsonb_build_object('id',p_revision_id,'status',v_decision);
end;
$function$;

create or replace function public.pastor_admin_review_programme(p_key text,p_id uuid,p_decision text,p_note text default '')
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare v_row public.pastor_special_programmes%rowtype; v_decision text:=lower(trim(coalesce(p_decision,'')));
begin
 perform public.pastor_require_key(p_key);
 if v_decision not in ('approved','revision_requested','rejected') then raise exception 'Choose a valid review decision.'; end if;
 select * into v_row from public.pastor_special_programmes where id=p_id for update;
 if not found or v_row.status<>'pending' then raise exception 'This programme is no longer awaiting review.'; end if;
 update public.pastor_special_programmes set status=v_decision,reviewer_note=left(coalesce(p_note,''),2000),reviewed_by=auth.uid(),reviewed_at=now() where id=p_id;
 insert into public.pastor_notifications(submission_id,title,message,category) values(v_row.submission_id,'Special programme review update',case when v_decision='approved' then 'Your special programme has been approved.' else coalesce(nullif(trim(p_note),''),'Your programme requires attention from you.') end,'programme');
 insert into public.pastor_admin_audit(actor_user_id,submission_id,entity_type,entity_id,action,note) values(auth.uid(),v_row.submission_id,'special_programme',p_id,v_decision,left(coalesce(p_note,''),2000));
 return jsonb_build_object('id',p_id,'status',v_decision);
end;
$function$;

create or replace function public.pastor_admin_review_report(p_key text,p_id uuid,p_decision text,p_note text default '')
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare v_row public.pastor_church_reports%rowtype; v_decision text:=lower(trim(coalesce(p_decision,''))); v_status text;
begin
 perform public.pastor_require_key(p_key);
 if v_decision not in ('approved','revision_requested','rejected') then raise exception 'Choose a valid review decision.'; end if;
 select * into v_row from public.pastor_church_reports where id=p_id for update;
 if not found or v_row.status<>'pending' then raise exception 'This report is no longer awaiting review.'; end if;
 v_status:=case when v_decision='approved' then 'reviewed' else v_decision end;
 update public.pastor_church_reports set status=v_status,reviewer_note=left(coalesce(p_note,''),2000),reviewed_by=auth.uid(),reviewed_at=now() where id=p_id;
 insert into public.pastor_notifications(submission_id,title,message,category) values(v_row.submission_id,'Church report review update',case when v_decision='approved' then 'Your church report has been reviewed.' else coalesce(nullif(trim(p_note),''),'Your report requires attention from you.') end,'report');
 insert into public.pastor_admin_audit(actor_user_id,submission_id,entity_type,entity_id,action,note) values(auth.uid(),v_row.submission_id,'church_report',p_id,v_decision,left(coalesce(p_note,''),2000));
 return jsonb_build_object('id',p_id,'status',v_status);
end;
$function$;

create or replace function public.pastor_admin_review_gallery(p_key text,p_id uuid,p_decision text,p_note text default '')
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare v_row public.pastor_gallery_assets%rowtype; v_decision text:=lower(trim(coalesce(p_decision,'')));
begin
 perform public.pastor_require_key(p_key);
 if v_decision not in ('revision_requested','rejected') then raise exception 'Gallery photos must be published through the secure asset review action.'; end if;
 select * into v_row from public.pastor_gallery_assets where id=p_id for update;
 if not found or v_row.status<>'pending' then raise exception 'This photo is no longer awaiting review.'; end if;
 update public.pastor_gallery_assets set status=v_decision,reviewer_note=left(coalesce(p_note,''),2000),reviewed_by=auth.uid(),reviewed_at=now() where id=p_id;
 insert into public.pastor_notifications(submission_id,title,message,category) values(v_row.submission_id,'Gallery photo review update',coalesce(nullif(trim(p_note),''),'Your gallery photo was not approved for publication.'),'profile');
 insert into public.pastor_admin_audit(actor_user_id,submission_id,entity_type,entity_id,action,note) values(auth.uid(),v_row.submission_id,'gallery_asset',p_id,v_decision,left(coalesce(p_note,''),2000));
 return jsonb_build_object('id',p_id,'status',v_decision);
end;
$function$;

revoke all on function public.pastor_submit_gallery_asset(text,text) from public,anon;
revoke all on function public.pastor_admin_review_queue(text) from public,anon;
revoke all on function public.pastor_admin_review_profile(text,uuid,text,text) from public,anon;
revoke all on function public.pastor_admin_review_programme(text,uuid,text,text) from public,anon;
revoke all on function public.pastor_admin_review_report(text,uuid,text,text) from public,anon;
revoke all on function public.pastor_admin_review_gallery(text,uuid,text,text) from public,anon;
grant execute on function public.pastor_submit_gallery_asset(text,text) to authenticated;
grant execute on function public.pastor_admin_review_queue(text) to authenticated;
grant execute on function public.pastor_admin_review_profile(text,uuid,text,text) to authenticated;
grant execute on function public.pastor_admin_review_programme(text,uuid,text,text) to authenticated;
grant execute on function public.pastor_admin_review_report(text,uuid,text,text) to authenticated;
grant execute on function public.pastor_admin_review_gallery(text,uuid,text,text) to authenticated;
