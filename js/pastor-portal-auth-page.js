import { pastorRequestLogin, pastorSession, pastorClaim, pastorClearSession } from './pastor-portal-auth.js';

const form=document.querySelector('#pastor-auth-form');
const button=document.querySelector('#auth-submit');
const message=document.querySelector('#auth-message');
let busy=false;

function say(text,kind='info'){message.textContent=text;message.className='pp-message show '+kind}
async function enterPortal(){
  await pastorClaim();
  say('Login successful. Opening your Pastor Portal…','ok');
  location.replace('./pastor-dashboard.html');
}
form.addEventListener('submit',async event=>{
 event.preventDefault();
 if(busy)return;
 const identifier=document.querySelector('#pastor-identifier').value.trim();
 if(!identifier){say('Enter your registered email address or surname.','error');return}
 busy=true;button.disabled=true;button.textContent='Signing in…';
 try{
  await pastorRequestLogin(identifier);
  await enterPortal();
 }catch(error){
  pastorClearSession();
  say(error.message||'We could not sign you in. Check your details and try again.','error');
  button.textContent='Login';
 }finally{busy=false;button.disabled=false}
});

pastorSession().then(async user=>{
 if(!user?.id)return;
 try{await pastorClaim();location.replace('./pastor-dashboard.html')}
 catch{say('This device has a session, but it is not linked to an eligible pastor registration. Contact the church office.','error')}
});
