import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from '../admin/config.js';

const BASE = String(SUPABASE_URL || '').replace(/\\/+$/, '');
const STORE = 'lightbearer-pastor-session-v1';

function sessionRead(){try{return JSON.parse(localStorage.getItem(STORE)||'null')}catch{return null}}
function sessionSave(value){localStorage.setItem(STORE,JSON.stringify(value))}
function sessionClear(){localStorage.removeItem(STORE)}
function headers(token){return {apikey:SUPABASE_PUBLISHABLE_KEY,Authorization:'Bearer '+(token||SUPABASE_PUBLISHABLE_KEY),'Content-Type':'application/json'}}
async function parse(res){const raw=await res.text();let data=null;try{data=raw?JSON.parse(raw):null}catch{}if(!res.ok)throw new Error((data&&(data.msg||data.message||data.error_description||data.error))||'The request could not be completed.');return data}
async function rpc(name,args={},token=sessionRead()?.access_token){const res=await fetch(BASE+'/rest/v1/rpc/'+name,{method:'POST',headers:headers(token),body:JSON.stringify(args)});return parse(res)}
function normalizeSession(data){const expiresIn=Number(data.expires_in||3600);return {...data,expires_in:expiresIn,expires_at:Number(data.expires_at||Math.floor(Date.now()/1000)+expiresIn)}}

export async function pastorRequestLogin(identifier, action='lookup', password=''){
 const value=String(identifier||'').trim();
 if(value.length<2)throw new Error('Enter your registered email address or surname.');
 const response=await fetch(BASE+'/functions/v1/pastor-passwordless-login',{
  method:'POST',headers:headers(),body:JSON.stringify({identifier:value,action,password})
 });
 return parse(response);
}
export function pastorStoreSession(data){
 if(!data?.access_token||!data?.refresh_token)throw new Error('The login service did not return a valid session. Please try again.');
 const session=normalizeSession(data);
 sessionSave(session);
 return session;
}
export async function pastorHandleAuthCallback(){
 const hash=new URLSearchParams(location.hash.replace(/^#/,''));const error=hash.get('error_description')||new URLSearchParams(location.search).get('error_description');
 if(error)throw new Error(decodeURIComponent(error.replace(/\\+/g,' ')));
 const accessToken=hash.get('access_token');const refreshToken=hash.get('refresh_token');
 if(!accessToken||!refreshToken)throw new Error('This sign-in link is incomplete or has expired. Return to Pastor Portal login.');
 const tokenData=normalizeSession({access_token:accessToken,refresh_token:refreshToken,expires_in:hash.get('expires_in'),token_type:hash.get('token_type')||'bearer'});
 const response=await fetch(BASE+'/auth/v1/user',{headers:headers(accessToken)});const user=await parse(response);tokenData.user=user;sessionSave(tokenData);history.replaceState(null,'',location.pathname+location.search);return user;
}
async function refresh(session){
 if(!session?.refresh_token)return null;
 const response=await fetch(BASE+'/auth/v1/token?grant_type=refresh_token',{method:'POST',headers:headers(),body:JSON.stringify({refresh_token:session.refresh_token})});
 if(!response.ok)return null;const next=normalizeSession(await parse(response));sessionSave(next);return next;
}
export async function pastorSession(){
 let session=sessionRead();if(!session)return null;
 if(!session.access_token||!session.expires_at||session.expires_at*1000<Date.now()+30000)session=await refresh(session);
 if(!session?.access_token){sessionClear();return null}
 try{const response=await fetch(BASE+'/auth/v1/user',{headers:headers(session.access_token)});const user=await parse(response);session.user=user;sessionSave(session);return user}catch{sessionClear();return null}
}
export async function pastorClaim(){return rpc('pastor_claim_account',{})}
export async function pastorDashboard(){return rpc('pastor_portal_dashboard',{})}
export async function pastorRpc(name,args){return rpc(name,args)}
export function pastorClearSession(){sessionClear()}
export async function pastorSignOut(){const session=sessionRead();try{if(session?.access_token)await fetch(BASE+'/auth/v1/logout',{method:'POST',headers:headers(session.access_token)})}finally{sessionClear();location.replace('./pastor-login.html')}}
export function pastorEmail(){return sessionRead()?.user?.email||''}
export async function pastorUploadFile(file, submissionId, category) {
 const session=sessionRead();if(!session?.access_token)throw new Error('Your session has expired. Sign in again.');
 if(!file||!submissionId)throw new Error('Choose a file to upload.');
 const allowed=category==='gallery'?['image/jpeg','image/png','image/webp']:['application/pdf','image/jpeg','image/png','image/webp','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','text/plain'];
 if(!allowed.includes(file.type))throw new Error('This file type is not supported for this upload.');
 if(file.size>15*1024*1024)throw new Error('Each upload must be 15 MB or smaller.');
 const safe=String(file.name||'file').normalize('NFKD').replace(/[^a-zA-Z0-9._-]+/g,'-').slice(-90)||'file';
 const path=[session.user?.id||'',submissionId,category,crypto.randomUUID()+'-'+safe].join('/');
 const response=await fetch(BASE+'/storage/v1/object/pastor-portal-private/'+path.split('/').map(encodeURIComponent).join('/'),{method:'POST',headers:{...headers(session.access_token),'Content-Type':file.type,'x-upsert':'false','cache-control':'3600'},body:file});
 return parse(response).then(()=>path);
}
export async function pastorSignedFileUrl(path,expiresIn=3600) {
 const session=sessionRead();if(!session?.access_token)throw new Error('Your session has expired.');
 const response=await fetch(BASE+'/storage/v1/object/sign/pastor-portal-private/'+String(path).split('/').map(encodeURIComponent).join('/'),{method:'POST',headers:headers(session.access_token),body:JSON.stringify({expiresIn})});
 const data=await parse(response);const signed=data.signedURL||data.signedUrl||'';if(signed.startsWith('https://')||signed.startsWith('http://'))return signed;return BASE+(signed.startsWith('/storage/v1/')?signed:'/storage/v1'+(signed.startsWith('/')?signed:'/'+signed));
}
export function pastorAccessToken(){return sessionRead()?.access_token||''}
