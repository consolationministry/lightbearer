import { pastorSession, pastorAccessToken } from './pastor-portal-auth.js';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from '../admin/config.js';
const p=new URLSearchParams(location.search),reference=p.get('reference')||p.get('trxref')||'',base=String(SUPABASE_URL||'').replace(/\/+$/),status=document.querySelector('#payment-status');
function show(t,kind){status.textContent=t;status.className='pp-message show '+kind}
async function main(){
const user=await pastorSession();
if(!user?.id){show('Sign in to the Pastor Portal to confirm this transaction.','error')}
else if(!reference){show('No payment reference was returned by Paystack.','error')}
else{try{const r=await fetch(base+'/functions/v1/pastor-payments',{method:'POST',headers:{apikey:SUPABASE_PUBLISHABLE_KEY,Authorization:'Bearer '+pastorAccessToken(),'Content-Type':'application/json'},body:JSON.stringify({action:'verify',reference})});const d=await r.json();if(!r.ok)throw new Error(d.error||'Payment could not be verified.');document.querySelector('#payment-title').textContent='Payment confirmed';document.querySelector('#payment-message').textContent='Your payment has been verified and the invoice record updated.';show('Payment successful · Reference '+reference,'ok')}catch(e){show(e.message,'error')}}
}
main();
