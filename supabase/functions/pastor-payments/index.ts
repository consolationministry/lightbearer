import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
const url=Deno.env.get("SUPABASE_URL")!;
const secretKeys=Deno.env.get("SUPABASE_SECRET_KEYS");
const serviceKey=secretKeys?JSON.parse(secretKeys).default:Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const paystackKey=Deno.env.get("PAYSTACK_SECRET_KEY");
const admin=createClient(url,serviceKey||"",{auth:{persistSession:false,autoRefreshToken:false}});
const origin="https://consolationministry.github.io";
const headers={"Access-Control-Allow-Origin":origin,"Access-Control-Allow-Headers":"authorization, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Content-Type":"application/json"};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers});
async function paystackVerify(reference:string){const r=await fetch("https://api.paystack.co/transaction/verify/"+encodeURIComponent(reference),{headers:{Authorization:"Bearer "+paystackKey}});const d=await r.json();if(!r.ok||!d.status||!d.data)throw new Error(d.message||"Paystack verification failed.");return d.data;}
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers});
 if(req.method!=="POST")return reply({error:"Method not allowed."},405);
 if(!serviceKey)return reply({error:"Server database credentials are not configured."},503);
 if(!paystackKey)return reply({error:"Paystack is not configured yet. The church administrator must add PAYSTACK_SECRET_KEY to Supabase Edge Function secrets."},503);
 const token=(req.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
 if(!token)return reply({error:"Sign in to continue."},401);
 const {data:userData,error:userError}=await admin.auth.getUser(token);
 if(userError||!userData.user)return reply({error:"Your session is invalid. Sign in again."},401);
 let body:{action?:string;invoice_id?:string;reference?:string};
 try{body=await req.json()}catch{return reply({error:"Invalid request body."},400)}
 const {data:account}=await admin.from("pastor_accounts").select("submission_id").eq("user_id",userData.user.id).maybeSingle();
 if(!account)return reply({error:"Your pastor account is not linked."},403);
 if(body.action==="initialize"){
  if(!body.invoice_id)return reply({error:"Invoice ID is required."},400);
  const {data:invoice,error}=await admin.from("pastor_invoices").select("*").eq("id",body.invoice_id).eq("submission_id",account.submission_id).maybeSingle();
  if(error||!invoice)return reply({error:"Invoice not found."},404);
  if(!["pending","processing"].includes(invoice.status))return reply({error:"This invoice is not awaiting payment."},409);
  if(invoice.status==="processing"&&invoice.paystack_reference)return reply({error:"A payment has already been started for this invoice. Use Verify payment after completing checkout."},409);
  const ref=invoice.reference;
  const referer=req.headers.get("referer")||"";
  let callback="https://consolationministry.github.io/lightbearer/pastor-payment-callback.html";
  try{const u=new URL(referer);if(u.origin===origin&&u.pathname.startsWith("/lightbearer/"))callback=u.origin+u.pathname.replace(/[^/]*$/,"pastor-payment-callback.html")}catch{}
  const {error:lockError}=await admin.from("pastor_invoices").update({paystack_reference:ref,status:"processing"}).eq("id",invoice.id).eq("submission_id",account.submission_id).eq("status","pending");
  if(lockError)return reply({error:"The invoice could not be prepared for checkout. Please try again."},500);
  const init=await fetch("https://api.paystack.co/transaction/initialize",{method:"POST",headers:{Authorization:"Bearer "+paystackKey,"Content-Type":"application/json"},body:JSON.stringify({email:userData.user.email,amount:Math.round(Number(invoice.amount)*100),currency:"NGN",reference:ref,callback_url:callback,metadata:{invoice_id:invoice.id,submission_id:account.submission_id,invoice_type:invoice.invoice_type}})});
  const result=await init.json();
  if(!init.ok||!result.status||!result.data?.authorization_url){
   await admin.from("pastor_invoices").update({paystack_reference:null,status:"pending"}).eq("id",invoice.id).eq("submission_id",account.submission_id).eq("status","processing");
   return reply({error:result.message||"Paystack could not start checkout."},502);
  }
  return reply({authorization_url:result.data.authorization_url,reference:ref});
 }
 if(body.action==="verify"){
  const reference=String(body.reference||"").trim();
  if(!reference)return reply({error:"Payment reference is required."},400);
  const {data:invoice,error}=await admin.from("pastor_invoices").select("*").eq("paystack_reference",reference).eq("submission_id",account.submission_id).maybeSingle();
  if(error||!invoice)return reply({error:"No matching invoice was found for this account."},404);
  if(invoice.status==="paid")return reply({ok:true,status:"paid",reference});
  const transaction=await paystackVerify(reference);
  if(transaction.status!=="success"||Number(transaction.amount)!==Math.round(Number(invoice.amount)*100)||transaction.currency!=="NGN")return reply({error:"Paystack has not confirmed the full invoice amount yet.",status:transaction.status},409);
  const {error:updateError}=await admin.from("pastor_invoices").update({status:"paid",paid_at:new Date().toISOString()}).eq("id",invoice.id).eq("submission_id",account.submission_id).neq("status","paid");
  if(updateError)return reply({error:"Payment was verified but the invoice record could not be updated. Contact the church office."},500);
  await admin.from("pastor_notifications").insert({submission_id:account.submission_id,title:"Payment received",message:"Your "+invoice.invoice_type.replaceAll("_"," ")+" payment has been verified and receipted. Reference: "+reference,category:"payment"});
  return reply({ok:true,status:"paid",reference});
 }
 return reply({error:"Unknown payment action."},400);
});
