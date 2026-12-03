import { pastorHandleAuthCallback, pastorClaim } from './pastor-portal-auth.js';
const title=document.querySelector('#callback-title');
const message=document.querySelector('#callback-message');
const link=document.querySelector('#callback-link');

async function completeSignIn(){
 try{
  await pastorHandleAuthCallback();
  await pastorClaim();
  title.textContent='Sign-in successful';
  message.textContent='Your Pastor Portal is ready. Redirecting to your dashboard…';
  location.replace('./pastor-dashboard.html');
 }catch(error){
  title.textContent='We could not complete sign-in';
  message.textContent=error.message||'This sign-in link may have expired. Request a new one.';
  link.hidden=false;
 }
}
completeSignIn();
