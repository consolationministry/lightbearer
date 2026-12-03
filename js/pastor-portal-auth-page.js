import { pastorRequestLogin, pastorSession, pastorClaim } from './pastor-portal-auth.js';

const form=document.querySelector('#pastor-auth-form');
const button=document.querySelector('#auth-submit');
const message=document.querySelector('#auth-message');
let busy=false;

function say(text,kind='info'){message.textContent=text;message.className='pp-message show '+kind}

form.addEventListener('submit',async event=>{
 event.preventDefault();
 if(busy)return;
 const identifier=document.querySelector('#pastor-identifier').value.trim();
 if(!identifier){say('Enter your registered email address or surname.','error');return}
 busy=true;button.disabled=true;button.textContent='Sending secure link…';
 try{
  const result=await pastorRequestLogin(identifier);
  say(result.message||'If the details match an eligible registration, a secure sign-in link has been sent to the registered email address.','ok');
  button.textContent='Send another sign-in link';
 }catch(error){
  say(error.message||'We could not request a sign-in link. Please try again.','error');
  button.textContent='Send secure sign-in link';
 }finally{busy=false;button.disabled=false}
});

pastorSession().then(async user=>{
 if(!user?.id)return;
 try{await pastorClaim();location.replace('./pastor-dashboard.html')}
 catch{say('You are signed in, but this email is not linked to an eligible pastor registration. Contact the church office for help.','error')}
});
