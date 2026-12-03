import { pastorCompletePasswordReset } from './pastor-portal-auth.js';
const params=new URLSearchParams(location.hash.replace(/^#/,''));
const accessToken=params.get('access_token')||new URLSearchParams(location.search).get('access_token')||'';
const form=document.querySelector('#reset-form'),message=document.querySelector('#reset-message'),button=document.querySelector('#reset-submit');
function say(t,kind){message.textContent=t;message.className='pp-message show '+kind}
form.addEventListener('submit',async e=>{e.preventDefault();const a=document.querySelector('#new-password').value,b=document.querySelector('#confirm-password').value;if(a!==b){say('The two passwords do not match.','error');return}button.disabled=true;try{await pastorCompletePasswordReset(accessToken,a);say('Your password has been updated. You can now sign in.','ok');form.reset();setTimeout(()=>location.replace('./pastor-login.html'),1400)}catch(err){say(err.message,'error')}finally{button.disabled=false}});
if(!accessToken)say('The reset link is missing or expired. Request another reset link from the sign-in page.','error');
