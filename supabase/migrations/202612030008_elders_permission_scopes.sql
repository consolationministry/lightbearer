
create or replace function public.pastor_require_permission(p_permission text)
returns void language plpgsql stable security definer set search_path=''
as $function$
begin
 if auth.uid() is null then raise exception 'An authorised Elders administrator session is required.'; end if;
 if p_permission not in ('pastor_submissions','programmes','reports','payments','manage_admins') then raise exception 'Unknown administrator permission.'; end if;
 if not exists(
  select 1 from public.elders_admin_users e
  where e.user_id=auth.uid()
    and coalesce((e.permissions->>p_permission)::boolean,false) is true
 ) then raise exception 'Your Elders account does not have the required permission: %.',p_permission; end if;
end;
$function$;
revoke all on function public.pastor_require_permission(text) from public,anon;
grant execute on function public.pastor_require_permission(text) to authenticated;

create or replace function public.pastor_admin_review_profile(p_key text,p_revision_id uuid,p_decision text,p_note text default '')
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare v_row public.pastor_profile_revisions%rowtype; v_decision text:=lower(trim(coalesce(p_decision,''))); v_payload jsonb;
begin
 perform public.pastor_require_permission('pastor_submissions');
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
 perform public.pastor_require_permission('programmes');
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
 perform public.pastor_require_permission('reports');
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
 perform public.pastor_require_permission('pastor_submissions');
 if v_decision not in ('revision_requested','rejected') then raise exception 'Gallery photos must be published through the secure asset review action.'; end if;
 select * into v_row from public.pastor_gallery_assets where id=p_id for update;
 if not found or v_row.status<>'pending' then raise exception 'This photo is no longer awaiting review.'; end if;
 update public.pastor_gallery_assets set status=v_decision,reviewer_note=left(coalesce(p_note,''),2000),reviewed_by=auth.uid(),reviewed_at=now() where id=p_id;
 insert into public.pastor_notifications(submission_id,title,message,category) values(v_row.submission_id,'Gallery photo review update',coalesce(nullif(trim(p_note),''),'Your gallery photo was not approved for publication.'),'profile');
 insert into public.pastor_admin_audit(actor_user_id,submission_id,entity_type,entity_id,action,note) values(auth.uid(),v_row.submission_id,'gallery_asset',p_id,v_decision,left(coalesce(p_note,''),2000));
 return jsonb_build_object('id',p_id,'status',v_decision);
end;
$function$;

create or replace function public.pastor_admin_note_invoice(p_key text,p_id uuid,p_note text)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare v_submission uuid;
begin
 perform public.pastor_require_permission('payments');
 update public.pastor_invoices set admin_note=left(coalesce(p_note,''),2000) where id=p_id returning submission_id into v_submission;
 if not found then raise exception 'Invoice not found.'; end if;
 insert into public.pastor_admin_audit(actor_user_id,submission_id,entity_type,entity_id,action,note)
 values(auth.uid(),v_submission,'invoice',p_id,'admin_note_updated',left(coalesce(p_note,''),2000));
 return jsonb_build_object('id',p_id,'saved',true);
end;
$function$;

create or replace function public.pastor_admin_review_queue(p_key text)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare v_permissions jsonb;
begin
 select permissions into v_permissions from public.elders_admin_users where user_id=auth.uid();
 if auth.uid() is null or v_permissions is null then raise exception 'An authorised Elders administrator session is required.'; end if;
 return jsonb_build_object(
  'profiles',case when coalesce((v_permissions->>'pastor_submissions')::boolean,false) then (select coalesce(jsonb_agg(x order by x->>'created_at' desc),'[]'::jsonb) from (select jsonb_build_object('id',r.id,'submission_id',s.id,'reference',s.reference,'full_name',trim(concat_ws(' ',s.first_name,nullif(s.middle_name,''),s.surname)),'church_name',s.church_name,'email',s.email,'payload',r.payload,'pastor_note',r.pastor_note,'created_at',r.created_at) x from public.pastor_profile_revisions r join public.pastor_submissions s on s.id=r.submission_id where r.status='pending') q) else '[]'::jsonb end,
  'programmes',case when coalesce((v_permissions->>'programmes')::boolean,false) then (select coalesce(jsonb_agg(x order by x->>'created_at' desc),'[]'::jsonb) from (select jsonb_build_object('id',p.id,'submission_id',s.id,'reference',s.reference,'full_name',trim(concat_ws(' ',s.first_name,nullif(s.middle_name,''),s.surname)),'church_name',s.church_name,'title',p.title,'description',p.description,'venue',p.venue,'starts_at',p.starts_at,'ends_at',p.ends_at,'flyer_path',p.flyer_path,'created_at',p.created_at) x from public.pastor_special_programmes p join public.pastor_submissions s on s.id=p.submission_id where p.status='pending') q) else '[]'::jsonb end,
  'reports',case when coalesce((v_permissions->>'reports')::boolean,false) then (select coalesce(jsonb_agg(x order by x->>'created_at' desc),'[]'::jsonb) from (select jsonb_build_object('id',r.id,'submission_id',s.id,'reference',s.reference,'full_name',trim(concat_ws(' ',s.first_name,nullif(s.middle_name,''),s.surname)),'church_name',s.church_name,'title',r.title,'report_period',r.report_period,'report_body',r.report_body,'attachment_paths',r.attachment_paths,'created_at',r.created_at) x from public.pastor_church_reports r join public.pastor_submissions s on s.id=r.submission_id where r.status='pending') q) else '[]'::jsonb end,
  'gallery',case when coalesce((v_permissions->>'pastor_submissions')::boolean,false) then (select coalesce(jsonb_agg(x order by x->>'created_at' desc),'[]'::jsonb) from (select jsonb_build_object('id',g.id,'submission_id',s.id,'reference',s.reference,'full_name',trim(concat_ws(' ',s.first_name,nullif(s.middle_name,''),s.surname)),'church_name',s.church_name,'storage_path',g.storage_path,'caption',g.caption,'created_at',g.created_at) x from public.pastor_gallery_assets g join public.pastor_submissions s on s.id=g.submission_id where g.status='pending') q) else '[]'::jsonb end,
  'payments',case when coalesce((v_permissions->>'payments')::boolean,false) then (select coalesce(jsonb_agg(x order by x->>'created_at' desc),'[]'::jsonb) from (select jsonb_build_object('id',i.id,'submission_id',s.id,'reference',s.reference,'full_name',trim(concat_ws(' ',s.first_name,nullif(s.middle_name,''),s.surname)),'church_name',s.church_name,'invoice_reference',i.reference,'invoice_type',i.invoice_type,'amount',i.amount,'currency',i.currency,'status',i.status,'paystack_reference',i.paystack_reference,'paid_at',i.paid_at,'created_at',i.created_at,'admin_note',i.admin_note) x from public.pastor_invoices i join public.pastor_submissions s on s.id=i.submission_id) q) else '[]'::jsonb end,
  'payment_summary',case when coalesce((v_permissions->>'payments')::boolean,false) then (select jsonb_build_object('total_received',coalesce(sum(amount) filter(where status='paid'),0),'paid_count',count(*) filter(where status='paid'),'pending_count',count(*) filter(where status in ('pending','processing')),'total_count',count(*),'paid_percent',case when count(*)=0 then 0 else round(100.0*count(*) filter(where status='paid')/count(*),1) end) from public.pastor_invoices) else jsonb_build_object('total_received',0,'paid_count',0,'pending_count',0,'total_count',0,'paid_percent',0) end
 );
end;
$function$;

revoke all on function public.pastor_require_permission(text) from public,anon;
revoke all on function public.pastor_admin_review_queue(text) from public,anon;
revoke all on function public.pastor_admin_review_profile(text,uuid,text,text) from public,anon;
revoke all on function public.pastor_admin_review_programme(text,uuid,text,text) from public,anon;
revoke all on function public.pastor_admin_review_report(text,uuid,text,text) from public,anon;
revoke all on function public.pastor_admin_review_gallery(text,uuid,text,text) from public,anon;
revoke all on function public.pastor_admin_note_invoice(text,uuid,text) from public,anon;
grant execute on function public.pastor_require_permission(text) to authenticated;
grant execute on function public.pastor_admin_review_queue(text) to authenticated;
grant execute on function public.pastor_admin_review_profile(text,uuid,text,text) to authenticated;
grant execute on function public.pastor_admin_review_programme(text,uuid,text,text) to authenticated;
grant execute on function public.pastor_admin_review_report(text,uuid,text,text) to authenticated;
grant execute on function public.pastor_admin_review_gallery(text,uuid,text,text) to authenticated;
grant execute on function public.pastor_admin_note_invoice(text,uuid,text) to authenticated;
