import { pastorRequestLogin, pastorSession, pastorClaim, pastorClearSession, pastorStoreSession } from './pastor-portal-auth.js';

const form=document.querySelector('#pastor-auth-form');
const button=document.querySelector('#auth-submit');
const message=document.querySelector('#auth-message');
const credentialFields=document.querySelector('#credential-fields');
const passwordInput=document.querySelector('#pastor-password');
const confirmInput=document.querySelector('#pastor-password-confirm');
const passwordLabel=document.querySelector('#password-label');
const confirmWrap=document.querySelector('#confirm-wrap');
const help=document.querySelector('#credential-help');
const intro=document.querySelector('#auth-intro');
let mode='identify';
let busy=false;

function say(text,kind='info'){message.textContent=text;message.className='pp-message show '+kind}
function setMode(next){
 mode=next;credentialFields.hidden=false;
 if(next==='setup'){
  passwordLabel.firstChild.textContent='Create password';
  passwordInput.autocomplete='new-password';
  passwordInput.placeholder='Create a password (at least 8 characters)';
  confirmWrap.hidden=false;help.textContent='Choose a password with at least 8 characters and enter it again to confirm.';
  button.textContent='Save password and login';
  intro.textContent='This is your first login. Create a password now; you will use it with your email address or surname next time.';
 }else{
  passwordLabel.firstChild.textContent='Password';
  passwordInput.autocomplete='current-password';
  passwordInput.placeholder='Enter your password';
  confirmWrap.hidden=true;confirmInput.value='';
  help.textContent='Enter the password you created for your Pastor Portal.';
  button.textContent='Login';
  intro.textContent='Enter your password to open your Pastor Portal.';
 }
 passwordInput.required=true;passwordInput.focus();
}
async function enterPortal(){
 await pastorClaim();
 say('Login successful. Opening your Pastor Portal…','ok');
 location.replace('./pastor-dashboard.html');
}
form.addEventListener('submit',async event=>{
 event.preventDefault();if(busy)return;
 const identifier=document.querySelector('#pastor-identifier').value.trim();
 if(!identifier){say('Enter your registered email address or surname.','error');return}
 busy=true;button.disabled=true;
 try{
  if(mode==='identify'){
   button.textContent='Checking…';
   const result=await pastorRequestLogin(identifier,'lookup');
   setMode(result.needs_password_setup?'setup':'login');
   say(result.needs_password_setup?'First login detected. Create your password below.':'Account found. Enter your password to continue.','info');
   return;
  }
  const password=passwordInput.value;
  if(password.length<8){say('Use a password with at least 8 characters.','error');return}
  if(mode==='setup'&&password!==confirmInput.value){say('The passwords do not match. Enter them again.','error');return}
  button.textContent=mode==='setup'?'Saving password…':'Signing in…';
  const result=await pastorRequestLogin(identifier,mode,password);
  pastorStoreSession(result.session);
  await enterPortal();
 }catch(error){
  if(mode==='identify'){credentialFields.hidden=true;mode='identify';}
  say(error.message||'Pastor Portal login could not be completed. Please try again.','error');
 }finally{
  busy=false;button.disabled=false;
  if(mode==='identify')button.textContent='Continue';
  else button.textContent=mode==='setup'?'Save password and login':'Login';
 }
});

pastorSession().then(async user=>{
 if(!user?.id)return;
 try{await pastorClaim();location.replace('./pastor-dashboard.html')}
 catch{pastorClearSession();say('Your session is not linked to an active pastor registration. Please sign in again or contact the church office.','error')}
});
