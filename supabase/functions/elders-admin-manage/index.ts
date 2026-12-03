import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
const url=Deno.env.get("SUPABASE_URL")!;
const keys=Deno.env.get("SUPABASE_SECRET_KEYS");
const serviceKey=keys?JSON.parse(keys).default:Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const admin=createClient(url,serviceKey||"",{auth:{persistSession:false,autoRefreshToken:false}});
const cors={"Access-Control-Allow-Origin":"https://consolationministry.github.io","Access-Control-Allow-Headers":"authorization, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Content-Type":"application/json"};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:cors});
const allowed=["pastor_submissions","programmes","reports","payments","manage_admins"];
function cleanPermissions(value:any,actorIsSuper:boolean){
 const out:any={};for(const k of allowed)out[k]=Boolean(value?.[k]);
 if(!actorIsSuper)out.manage_admins=false;
 return out;
}
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return reply({error:"Method not allowed."},405);
 if(!serviceKey)return reply({error:"Administrator service credentials are not configured."},503);
 const token=(req.headers.get("Authorization")||"").replace(/^Bearer\s+/i,"");
 if(!token)return reply({error:"Sign in with an Elders administrator account."},401);
 const {data:userData,error:userError}=await admin.auth.getUser(token);
 if(userError||!userData.user)return reply({error:"Your administrator session is invalid."},401);
 const actorId=userData.user.id;
 const {data:actor}=await admin.from("elders_admin_users").select("role,permissions,email").eq("user_id",actorId).maybeSingle();
 if(!actor)return reply({error:"Elders administrator access is required."},403);
 const isSuper=actor.role==="super_admin";
 const canManage=isSuper||actor.permissions?.manage_admins===true;
 if(!canManage)return reply({error:"You do not have permission to manage Elders administrator accounts."},403);
 let body:any;try{body=await req.json()}catch{return reply({error:"Invalid request body."},400)}
 const action=String(body.action||"");
 if(action==="audit"){
  const {data,error}=await admin.from("pastor_admin_audit").select("id,actor_user_id,submission_id,entity_type,entity_id,action,note,created_at").order("created_at",{ascending:false}).limit(100);
  if(error)return reply({error:"Could not load administrator activity."},500);
  const ids=[...new Set((data||[]).map(x=>x.actor_user_id).filter(Boolean))];
  const {data:users}=ids.length?await admin.from("elders_admin_users").select("user_id,email").in("user_id",ids):{data:[]};
  const emails=new Map((users||[]).map(x=>[x.user_id,x.email]));
  return reply({activity:(data||[]).map(x=>({...x,actor_email:emails.get(x.actor_user_id)||"Former administrator"}))});
 }
 if(action==="list"){
  const {data,error}=await admin.from("elders_admin_users").select("user_id,email,role,permissions,created_at").order("created_at",{ascending:true});
  if(error)return reply({error:"Could not load administrator accounts."},500);
  return reply({admins:data||[]});
 }
 if(action==="invite"){
  const email=String(body.email||"").trim().toLowerCase();
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return reply({error:"Enter a valid administrator email address."},400);
  const role=String(body.role||"administrator");
  if(!["administrator","reviewer","super_admin"].includes(role))return reply({error:"Choose a valid administrator role."},400);
  if(role==="super_admin"&&!isSuper)return reply({error:"Only a super administrator can invite another super administrator."},403);
  const permissions=cleanPermissions(body.permissions,isSuper);
  if(role==="super_admin")for(const k of allowed)permissions[k]=true;
  const redirectTo="https://consolationministry.github.io/lightbearer/elders-password-setup.html";
  const {data:invited,error:inviteError}=await admin.auth.admin.inviteUserByEmail(email,{redirectTo});
  if(inviteError||!invited.user)return reply({error:inviteError?.message||"The invitation could not be sent."},400);
  const {error:insertError}=await admin.from("elders_admin_users").insert({user_id:invited.user.id,email,role,permissions,created_by:actorId});
  if(insertError){await admin.auth.admin.deleteUser(invited.user.id);return reply({error:"Invitation was sent but the administrator membership could not be created. Contact support."},500)}
  await admin.from("pastor_admin_audit").insert({actor_user_id:actorId,entity_type:"elders_admin",entity_id:invited.user.id,action:"invited",note:email});
  return reply({ok:true,message:"Invitation sent. The new administrator must accept the email and set a password.",admin:{user_id:invited.user.id,email,role,permissions}});
 }
 if(action==="update"){
  const id=String(body.user_id||"");
  if(!/^[0-9a-f-]{36}$/i.test(id))return reply({error:"A valid administrator ID is required."},400);
  const {data:target}=await admin.from("elders_admin_users").select("role,permissions,email").eq("user_id",id).maybeSingle();
  if(!target)return reply({error:"Administrator account not found."},404);
  const role=String(body.role||target.role);
  if(!["administrator","reviewer","super_admin"].includes(role))return reply({error:"Choose a valid administrator role."},400);
  if((role==="super_admin"||target.role==="super_admin")&&!isSuper)return reply({error:"Only a super administrator can change super administrator roles."},403);
  if(target.role==="super_admin"&&role!=="super_admin"){
   const {count}=await admin.from("elders_admin_users").select("*",{count:"exact",head:true}).eq("role","super_admin");
   if((count||0)<=1)return reply({error:"The last super administrator cannot be demoted."},409);
  }
  const permissions=cleanPermissions(body.permissions,isSuper);
  if(role==="super_admin")for(const k of allowed)permissions[k]=true;
  const {error}=await admin.from("elders_admin_users").update({role,permissions}).eq("user_id",id);
  if(error)return reply({error:"Administrator permissions could not be updated."},500);
  await admin.from("pastor_admin_audit").insert({actor_user_id:actorId,entity_type:"elders_admin",entity_id:id,action:"permissions_updated",note:JSON.stringify({role,permissions})});
  return reply({ok:true,message:"Administrator permissions updated."});
 }
 if(action==="remove"){
  const id=String(body.user_id||"");
  if(!isSuper)return reply({error:"Only a super administrator can remove administrator access."},403);
  if(id===actorId)return reply({error:"You cannot remove your own super administrator access."},400);
  const {data:target}=await admin.from("elders_admin_users").select("role,email").eq("user_id",id).maybeSingle();
  if(!target)return reply({error:"Administrator account not found."},404);
  if(target.role==="super_admin"){
   const {count}=await admin.from("elders_admin_users").select("*",{count:"exact",head:true}).eq("role","super_admin");
   if((count||0)<=1)return reply({error:"The last super administrator cannot be removed."},409);
  }
  const {error}=await admin.from("elders_admin_users").delete().eq("user_id",id);
  if(error)return reply({error:"Administrator access could not be removed."},500);
  await admin.from("pastor_admin_audit").insert({actor_user_id:actorId,entity_type:"elders_admin",entity_id:id,action:"access_removed",note:target.email});
  return reply({ok:true,message:"Elders administrator access removed. The Auth account itself was not deleted."});
 }
 return reply({error:"Unknown administrator action."},400);
});
