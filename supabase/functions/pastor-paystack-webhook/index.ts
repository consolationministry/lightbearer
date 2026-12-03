import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
const url=Deno.env.get("SUPABASE_URL")!;
const secretKeys=Deno.env.get("SUPABASE_SECRET_KEYS");
const serviceKey=secretKeys?JSON.parse(secretKeys).default:Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const paystackKey=Deno.env.get("PAYSTACK_SECRET_KEY");
const admin=createClient(url,serviceKey||"",{auth:{persistSession:false,autoRefreshToken:false}});
function hex(bytes:Uint8Array){return Array.from(bytes).map(b=>b.toString(16).padStart(2,"0")).join("")}
async function signature(raw:string,key:string){const cryptoKey=await crypto.subtle.importKey("raw",new TextEncoder().encode(key),{name:"HMAC",hash:"SHA-512"},false,["sign"]);return hex(new Uint8Array(await crypto.subtle.sign("HMAC",cryptoKey,new TextEncoder().encode(raw))))}
Deno.serve(async req=>{
 if(req.method!=="POST")return new Response("Method not allowed",{status:405});
 if(!serviceKey||!paystackKey)return new Response("Not configured",{status:503});
 const raw=await req.text();
 const expected=await signature(raw,paystackKey);
 const received=req.headers.get("x-paystack-signature")||"";
 if(!received||received.length!==expected.length||!crypto.subtle.timingSafeEqual) {
  // Compare HMAC values without accepting an absent signature.
  if(received!==expected)return new Response("Invalid signature",{status:401});
 } else if(received!==expected)return new Response("Invalid signature",{status:401});
 let event:any;try{event=JSON.parse(raw)}catch{return new Response("Invalid payload",{status:400})}
 if(event.event!=="charge.success")return new Response("Ignored",{status:200});
 const reference=String(event.data?.reference||"");
 if(!reference)return new Response("Missing reference",{status:400});
 const verify=await fetch("https://api.paystack.co/transaction/verify/"+encodeURIComponent(reference),{headers:{Authorization:"Bearer "+paystackKey}});
 const result=await verify.json();
 if(!verify.ok||!result.status||result.data?.status!=="success")return new Response("Unverified",{status:409});
 const {data:invoice}=await admin.from("pastor_invoices").select("*").eq("paystack_reference",reference).maybeSingle();
 if(!invoice)return new Response("Invoice not found",{status:404});
 if(Number(result.data.amount)!==Math.round(Number(invoice.amount)*100)||result.data.currency!=="NGN")return new Response("Amount mismatch",{status:409});
 if(invoice.status!=="paid"){
  await admin.from("pastor_invoices").update({status:"paid",paid_at:new Date().toISOString()}).eq("id",invoice.id).neq("status","paid");
  await admin.from("pastor_notifications").insert({submission_id:invoice.submission_id,title:"Payment received",message:"Your "+invoice.invoice_type.replaceAll("_"," ")+" payment has been verified and receipted. Reference: "+reference,category:"payment"});
 }
 return new Response("OK",{status:200});
});
