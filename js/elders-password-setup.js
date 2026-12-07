location.replace('./portals-disabled.html');
throw new Error('Lightbearer portals are temporarily unavailable.');
// Temporary church-wide portal pause: preserve public pages and all stored records.
if (typeof window !== 'undefined' && /^(admin|elders|pastor)/i.test(location.pathname.split('/').pop() || '')) {
  location.replace("./portals-disabled.html");
  throw new Error('Lightbearer portals are temporarily unavailable.');
}
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from '../admin/config.js';
const base=String(SUPABASE_URL||'').replace(/\/+$/),hash=new URLSearchParams(location.hash.replace(/^#/,''));
const token=hash.get('access_token')||new URLSearchParams(location.search).get('access_token');
const form=document.querySelector('#setup-form'),message=document.querySelector('#setup-message');
function say(t,kind){message.textContent=t;message.className='pp-message show '+kind}
form.addEventListener('submit',async e=>{e.preventDefault();const password=document.querySelector('#password').value,confirm=document.querySelector('#confirm').value;if(password!==confirm)return say('The passwords do not match.','error');if(!token)return say('This invitation link is invalid or expired. Ask the Elders super administrator to send a new invitation.','error');try{const r=await fetch(base+'/auth/v1/user',{method:'PUT',headers:{apikey:SUPABASE_PUBLISHABLE_KEY,Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({password})});const d=await r.json();if(!r.ok)throw new Error(d.msg||d.message||'Password could not be set.');say('Your Elders Portal password is ready. You can now sign in.','ok');form.reset();setTimeout(()=>location.replace('./elders-login.html'),1500)}catch(err){say(err.message,'error')}});
if(!token)say('The invitation link is missing or expired.','error');
