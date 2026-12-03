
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
  'gallery_assets',coalesce((select jsonb_agg(jsonb_build_object('id',g.id,'storage_path',g.storage_path,'caption',g.caption,'status',g.status,'reviewer_note',g.reviewer_note,'created_at',g.created_at,'public_storage_path',g.public_storage_path) order by g.created_at desc) from public.pastor_gallery_assets g where g.submission_id=s.id),'[]'::jsonb)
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

create or replace function public.pastor_admin_review_queue(p_key text)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
begin
 perform public.pastor_require_key(p_key);
 return jsonb_build_object(
  'profiles',(select coalesce(jsonb_agg(x order by x->>'created_at' desc),'[]'::jsonb) from (
   select jsonb_build_object('id',r.id,'submission_id',s.id,'reference',s.reference,'full_name',trim(concat_ws(' ',s.first_name,nullif(s.middle_name,''),s.surname)),'church_name',s.church_name,'email',s.email,'payload',r.payload,'pastor_note',r.pastor_note,'created_at',r.created_at) x
   from public.pastor_profile_revisions r join public.pastor_submissions s on s.id=r.submission_id where r.status='pending'
  ) q),
  'programmes',(select coalesce(jsonb_agg(x order by x->>'created_at' desc),'[]'::jsonb) from (
   select jsonb_build_object('id',p.id,'submission_id',s.id,'reference',s.reference,'full_name',trim(concat_ws(' ',s.first_name,nullif(s.middle_name,''),s.surname)),'church_name',s.church_name,'title',p.title,'description',p.description,'venue',p.venue,'starts_at',p.starts_at,'ends_at',p.ends_at,'flyer_path',p.flyer_path,'created_at',p.created_at) x
   from public.pastor_special_programmes p join public.pastor_submissions s on s.id=p.submission_id where p.status='pending'
  ) q),
  'reports',(select coalesce(jsonb_agg(x order by x->>'created_at' desc),'[]'::jsonb) from (
   select jsonb_build_object('id',r.id,'submission_id',s.id,'reference',s.reference,'full_name',trim(concat_ws(' ',s.first_name,nullif(s.middle_name,''),s.surname)),'church_name',s.church_name,'title',r.title,'report_period',r.report_period,'report_body',r.report_body,'attachment_paths',r.attachment_paths,'created_at',r.created_at) x
   from public.pastor_church_reports r join public.pastor_submissions s on s.id=r.submission_id where r.status='pending'
  ) q),
  'gallery',(select coalesce(jsonb_agg(x order by x->>'created_at' desc),'[]'::jsonb) from (
   select jsonb_build_object('id',g.id,'submission_id',s.id,'reference',s.reference,'full_name',trim(concat_ws(' ',s.first_name,nullif(s.middle_name,''),s.surname)),'church_name',s.church_name,'storage_path',g.storage_path,'caption',g.caption,'created_at',g.created_at) x
   from public.pastor_gallery_assets g join public.pastor_submissions s on s.id=g.submission_id where g.status='pending'
  ) q)
 );
end;
$function$;
