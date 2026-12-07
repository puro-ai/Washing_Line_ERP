// Serialize session initialization outside the auth callback.
let sessionQueue=Promise.resolve(), pendingUser=null, pendingTask=null, loadedUser=null;
function queueSession(session){
  const id=session?.user?.id||null;
  if(id && pendingUser===id && pendingTask)return pendingTask;
  if(id && loadedUser===id && $('authScreen').style.display==='none')return Promise.resolve();
  pendingUser=id;
  const task=sessionQueue.catch(()=>{}).then(async()=>{
    if(!id)loadedUser=null;
    if(id && passwordChangeRequired)return;
    if(id && loadedUser===id && $('authScreen').style.display==='none')return;
    if(id)$('loginError').textContent='';
    await handleSession(session);
    loadedUser=id && $('authScreen').style.display==='none'?id:null;
  });
  pendingTask=task;sessionQueue=task;
  task.finally(()=>{if(pendingTask===task){pendingTask=null;pendingUser=null}}).catch(()=>{});
  return task;
}

// APP BOOTSTRAP — navigation, authentication UI, sidebar and module initialization
document.querySelectorAll('.nav button').forEach(btn=>btn.onclick=()=>{
  document.querySelectorAll('.nav button').forEach(b=>b.classList.toggle('active',b===btn));
  document.querySelectorAll('.tab').forEach(t=>t.classList.toggle('active',t.id===btn.dataset.tab));
  if(btn.dataset.tab==='audit'&&currentProfile?.role==='admin')loadAudit();
});

function switchAuth(mode){
  const login=mode==='login';
  $('loginForm').hidden=!login;
  $('registerForm').hidden=login;
  $('showLogin').className=login?'btn primary':'btn ghost';
  $('showRegister').className=login?'btn ghost':'btn primary';
  $('loginError').textContent='';
  $('registerMessage').textContent='';
  $('registerMessage').style.color='var(--bad)';
}
// Notes UI is optional; a missing element must never break Register/Login.
const notesButton=$('developerNotesButton');
const notesDialog=$('developerNotesDialog');
if(notesButton&&notesDialog){
  notesButton.onclick=()=>notesDialog.showModal();
  $('closeDeveloperNotes').onclick=()=>notesDialog.close();
  notesDialog.addEventListener('click',e=>{if(e.target===notesDialog)notesDialog.close()});
}

$('showLogin').onclick=()=>switchAuth('login');
$('showRegister').onclick=()=>switchAuth('register');
try {
  if (sessionStorage.getItem('fgmsPasswordChanged')) {
    sessionStorage.removeItem('fgmsPasswordChanged');
    $('loginError').textContent = 'Password changed. Sign in with your new password.';
  }
} catch {}

$('loginForm').addEventListener('submit',async e=>{
  e.preventDefault();
  $('loginButton').disabled=true;
  $('loginButton').textContent='Signing In…';
  $('loginError').textContent='';
  try {
    const {data,error}=await cloud.auth.signInWithPassword({email:$('loginEmail').value.trim(),password:$('loginPassword').value});
    if(error) {
      if (error.status >= 500) {
        throw new Error('Sign-in could not be completed. If you are using a temporary password, contact an Administrator.');
      }
      throw error;
    }
    if(!data?.session)throw new Error('No login session received.');
    $('loginButton').textContent='Loading workspace…';
    await queueSession(data.session);
    $('loginPassword').value='';
  }catch(err){$('loginError').textContent=err?.message||String(err)}
  finally{$('loginButton').disabled=false;$('loginButton').textContent='Sign In'}
});

$('registerForm').addEventListener('submit',async e=>{
  e.preventDefault();
  const password=$('registerPassword').value;
  if(password!==$('registerConfirm').value){
    $('registerMessage').textContent='Passwords do not match.';
    return;
  }
  const btn=$('registerButton');
  btn.disabled=true;
  btn.textContent='Registering…';
  $('registerMessage').textContent='';
  const email=$('registerEmail').value.trim().toLowerCase();
  const {data,error}=await cloud.auth.signUp({
    email,password,
    options:{data:{full_name:$('registerName').value.trim(),role:$('registerRole').value}}
  });
  if(error){
    $('registerMessage').textContent=error.message;
  }else{
    await cloud.auth.signOut();
    $('registerForm').reset();
    $('registerMessage').style.color='var(--good)';
    $('registerMessage').textContent=data.session
      ?'Registration submitted. Wait for Admin approval before signing in.'
      :'Registration submitted. Check your email if confirmation is enabled, then wait for Admin approval.';
  }
  btn.disabled=false;
  btn.textContent='Register Account';
});

const workspace=document.querySelector('.workspace');
const sidebarToggle=$('sidebarToggle');
function setSidebarCollapsed(collapsed){
  workspace.classList.toggle('sidebar-collapsed',collapsed);
  sidebarToggle.textContent=collapsed?'›':'‹';
  sidebarToggle.title=collapsed?'Expand sidebar':'Collapse sidebar';
  sidebarToggle.setAttribute('aria-label',sidebarToggle.title);
  try{localStorage.setItem('fgmsSidebarCollapsed',collapsed?'1':'0')}catch(e){}
}
try{setSidebarCollapsed(localStorage.getItem('fgmsSidebarCollapsed')==='1')}
catch(e){setSidebarCollapsed(false)}
sidebarToggle.onclick=()=>setSidebarCollapsed(!workspace.classList.contains('sidebar-collapsed'));

$('signOutButton').onclick=async()=>{
  ['loginPassword','registerPassword','registerConfirm'].forEach(id=>{if($(id))$(id).value=''});
  await cloud.auth.signOut();
  ['loginPassword','registerPassword','registerConfirm'].forEach(id=>{if($(id))$(id).value=''});
};

try {
  initProductionModule();
  initDeliveryModule();
  initAdministratorModule();
  $('pDate').value=today();
  $('dDate').value=today();
  renderAll();
}catch(err){
  console.error('Workspace initialization failed:',err);
  $('loginError').textContent='Workspace initialization: '+(err?.message||String(err));
}

cloud.auth.onAuthStateChange((event,session)=>{
  if(event==='TOKEN_REFRESHED'||event==='USER_UPDATED'||event==='PASSWORD_RECOVERY')return;
  setTimeout(()=>queueSession(session).catch(err=>{$('loginError').textContent=err?.message||String(err)}),0);
});
if('serviceWorker' in navigator){
  navigator.serviceWorker.getRegistrations().then(rs=>rs.forEach(r=>r.unregister()));
}
if('caches' in window){
  caches.keys().then(keys=>keys.forEach(k=>caches.delete(k)));
}
