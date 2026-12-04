
alter table public.pastor_invoices add column if not exists admin_note text not null default '';

create or replace function public.pastor_get_receipt(p_reference text)
returns jsonb language plpgsql stable security definer set search_path=''
as $function$
declare v_uid uuid:=auth.uid(); v_submission uuid; v_data jsonb;
begin
 if v_uid is null then raise exception 'Sign in to view receipts.'; end if;
 select submission_id into v_submission from public.pastor_accounts where user_id=v_uid;
 if v_submission is null then raise exception 'Pastor account not linked.'; end if;
 select jsonb_build_object(
  'invoice',to_jsonb(i),
  'pastor',jsonb_build_object('name',trim(concat_ws(' ',s.first_name,nullif(s.middle_name,''),s.surname)),'email',s.email,'church_name',s.church_name,'town',s.town,'state',s.state,'reference',s.reference)
 ) into v_data
 from public.pastor_invoices i join public.pastor_submissions s on s.id=i.submission_id
 where i.reference=p_reference and i.submission_id=v_submission and i.status='paid';
 if v_data is null then raise exception 'A verified paid invoice with this reference was not found.'; end if;
 return v_data;
end;
$function$;

create or replace function public.pastor_admin_note_invoice(p_key text,p_id uuid,p_note text)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare v_submission uuid;
begin
 perform public.pastor_require_key(p_key);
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
  ) q),
  'payments',(select coalesce(jsonb_agg(x order by x->>'created_at' desc),'[]'::jsonb) from (
   select jsonb_build_object('id',i.id,'submission_id',s.id,'reference',s.reference,'full_name',trim(concat_ws(' ',s.first_name,nullif(s.middle_name,''),s.surname)),'church_name',s.church_name,'invoice_reference',i.reference,'invoice_type',i.invoice_type,'amount',i.amount,'currency',i.currency,'status',i.status,'paystack_reference',i.paystack_reference,'paid_at',i.paid_at,'created_at',i.created_at,'admin_note',i.admin_note) x
   from public.pastor_invoices i join public.pastor_submissions s on s.id=i.submission_id
  ) q),
  'payment_summary',(select jsonb_build_object(
   'total_received',coalesce(sum(amount) filter(where status='paid'),0),
   'paid_count',count(*) filter(where status='paid'),
   'pending_count',count(*) filter(where status in ('pending','processing')),
   'total_count',count(*)
  ) from public.pastor_invoices)
 );
end;
$function$;

revoke all on function public.pastor_get_receipt(text) from public,anon;
revoke all on function public.pastor_admin_note_invoice(text,uuid,text) from public,anon;
grant execute on function public.pastor_get_receipt(text) to authenticated;
grant execute on function public.pastor_admin_note_invoice(text,uuid,text) to authenticated;
