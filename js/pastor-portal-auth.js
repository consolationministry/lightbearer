import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from '../admin/config.js';
const BASE = String(SUPABASE_URL || '').replace(/\/+$/, '');
const STORE = 'lightbearer-pastor-session-v1';
function sessionRead(){try{return JSON.parse(localStorage.getItem(STORE)||'null')}catch{return null}}
function sessionSave(v){localStorage.setItem(STORE,JSON.stringify(v))}
function sessionClear(){localStorage.removeItem(STORE)}
function headers(token){return {apikey:SUPABASE_PUBLISHABLE_KEY,Authorization:'Bearer '+(token||SUPABASE_PUBLISHABLE_KEY),'Content-Type':'application/json'}}
async function parse(res){const raw=await res.text();let data=null;try{data=raw?JSON.parse(raw):null}catch{}if(!res.ok)throw new Error((data&&(data.msg||data.message||data.error_description||data.error))||'The request could not be completed.');return data}
async function rpc(name,args={},token=sessionRead()?.access_token){const res=await fetch(BASE+'/rest/v1/rpc/'+name,{method:'POST',headers:headers(token),body:JSON.stringify(args)});return parse(res)}
async function refresh(s){if(!s?.refresh_token)return null;const r=await fetch(BASE+'/auth/v1/token?grant_type=refresh_token',{method:'POST',headers:headers(),body:JSON.stringify({refresh_token:s.refresh_token})});if(!r.ok)return null;const next=await parse(r);sessionSave(next);return next}
export async function pastorSignUp(email,password){const r=await fetch(BASE+'/auth/v1/signup',{method:'POST',headers:headers(),body:JSON.stringify({email:String(email).trim().toLowerCase(),password})});const data=await parse(r);if(data?.access_token)sessionSave(data);return data}
export async function pastorSignIn(email,password){const r=await fetch(BASE+'/auth/v1/token?grant_type=password',{method:'POST',headers:headers(),body:JSON.stringify({email:String(email).trim().toLowerCase(),password})});const data=await parse(r);sessionSave(data);return data}
export async function pastorSession(){let s=sessionRead();if(!s)return null;if(!s.access_token||!s.expires_at||s.expires_at*1000<Date.now()+30000)s=await refresh(s);if(!s?.access_token){sessionClear();return null}try{const r=await fetch(BASE+'/auth/v1/user',{headers:headers(s.access_token)});return await parse(r)}catch{sessionClear();return null}}
export async function pastorClaim(){return rpc('pastor_claim_account',{})}
export async function pastorDashboard(){return rpc('pastor_portal_dashboard',{})}
export async function pastorRpc(name,args){return rpc(name,args)}
export async function pastorSignOut(){const s=sessionRead();try{if(s?.access_token)await fetch(BASE+'/auth/v1/logout',{method:'POST',headers:headers(s.access_token)})}finally{sessionClear();location.replace('./pastor-login.html')}}
export function pastorEmail(){return sessionRead()?.user?.email||''}

export async function pastorUploadFile(file, submissionId, category) {
  const session=sessionRead();
  if(!session?.access_token) throw new Error('Your session has expired. Sign in again.');
  if(!file||!submissionId) throw new Error('Choose a file to upload.');
  const allowed = category==='gallery'
    ? ['image/jpeg','image/png','image/webp']
    : ['application/pdf','image/jpeg','image/png','image/webp','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','text/plain'];
  if(!allowed.includes(file.type)) throw new Error('This file type is not supported for this upload.');
  if(file.size>15*1024*1024) throw new Error('Each upload must be 15 MB or smaller.');
  const safe=String(file.name||'file').normalize('NFKD').replace(/[^a-zA-Z0-9._-]+/g,'-').slice(-90)||'file';
  const path=[session.user?.id||'',submissionId,category,crypto.randomUUID()+'-'+safe].join('/');
  const response=await fetch(BASE+'/storage/v1/object/pastor-portal-private/'+path.split('/').map(encodeURIComponent).join('/'),{
    method:'POST',headers:{...headers(session.access_token),'Content-Type':file.type,'x-upsert':'false','cache-control':'3600'},body:file
  });
  return parse(response).then(()=>path);
}
export async function pastorSignedFileUrl(path,expiresIn=3600) {
  const session=sessionRead();
  if(!session?.access_token) throw new Error('Your session has expired.');
  const response=await fetch(BASE+'/storage/v1/object/sign/pastor-portal-private/'+String(path).split('/').map(encodeURIComponent).join('/'),{
    method:'POST',headers:headers(session.access_token),body:JSON.stringify({expiresIn})
  });
  const data=await parse(response);
  const signed=data.signedURL||data.signedUrl||'';if(signed.startsWith('https://')||signed.startsWith('http://'))return signed;return BASE+(signed.startsWith('/storage/v1/')?signed:'/storage/v1'+(signed.startsWith('/')?signed:'/'+signed));
}

export function pastorAccessToken(){return sessionRead()?.access_token||''}

export async function pastorChangePassword(password){
 const s=sessionRead();if(!s?.access_token)throw new Error('Sign in again before changing your password.');
 if(String(password||'').length<8)throw new Error('Use at least 8 characters for your new password.');
 const r=await fetch(BASE+'/auth/v1/user',{method:'PUT',headers:headers(s.access_token),body:JSON.stringify({password})});
 return parse(r);
}
export async function pastorSendPasswordReset(email,redirectTo){
 const r=await fetch(BASE+'/auth/v1/recover?redirect_to='+encodeURIComponent(redirectTo),{method:'POST',headers:headers(),body:JSON.stringify({email:String(email||'').trim().toLowerCase()})});
 return parse(r);
}
export async function pastorCompletePasswordReset(accessToken,password){
 if(!accessToken)throw new Error('The password reset link is invalid or expired. Request a new link.');
 if(String(password||'').length<8)throw new Error('Use at least 8 characters for your new password.');
 const r=await fetch(BASE+'/auth/v1/user',{method:'PUT',headers:headers(accessToken),body:JSON.stringify({password})});
 return parse(r);
}
