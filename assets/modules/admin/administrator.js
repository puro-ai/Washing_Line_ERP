// ADMINISTRATOR MODULE — User Management and Audit Log
function statusPill(status){return status==='active'?'<span class="pill ok">Active</span>':status==='pending'?'<span class="pill warn">Pending Approval</span>':status==='deleted'?'<span class="pill bad">Deleted</span>':'<span class="pill bad">Disabled</span>'}
async function loadUsers(){
  const admin = currentProfile;
  if(admin?.role !== 'admin') return;
  const {data, error} = await cloud.from('profiles')
    .select('id,email,full_name,employee_id,role,status,last_login_at,created_at')
    .order('created_at', {ascending:false});
  if(currentProfile !== admin) return;
  const table = $('userManagementTable');
  if(error){
    table.innerHTML = `<div class="notice bad">${esc(error.message)}</div>`;
    return;
  }

  table.innerHTML = data.length
    ? `<div class="table-wrap"><table style="min-width:1050px"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Last Login</th><th>Actions</th></tr></thead><tbody>${data.map(user => renderUserRow(user, admin.id)).join('')}</tbody></table></div>`
    : '<div class="empty">No users found.</div>';
}

function renderUserRow(user, adminId){
  const {id, email, full_name, role, status, last_login_at} = user;
  const self = id === adminId;
  const roles = {production:'Production',store:'Store / Delivery',qc:'QC',supervisor:'Supervisor',admin:'Admin'};
  const options = Object.entries(roles).map(([value, label]) =>
    `<option value="${value}" ${value === role ? 'selected' : ''}>${label}</option>`).join('');
  const roleSelect = `<select id="role-${id}" ${self ? 'disabled' : ''}>${options}</select>`;

  let actions;
  if(self){
    actions = '<span class="muted">Current account</span>';
  }else if(status === 'pending'){
    actions = `<button class="icon-btn" onclick="approveUser('${id}')">Approve</button><button class="icon-btn" onclick="rejectUser('${id}')">Reject</button>`;
  }else if(status === 'deleted'){
    actions = `<button class="icon-btn" onclick="restoreUser('${id}')">Restore</button>`;
  }else{
    const active = status === 'active';
    actions = `<button class="icon-btn" onclick="saveUserRole('${id}')">Save Role</button><button class="icon-btn" onclick="toggleUserStatus('${id}',${active})">${active ? 'Disable' : 'Enable'}</button>`;
  }
  if(!self){
    actions += `<button class="icon-btn" type="button" data-delete-user="${id}" data-user-name="${esc(full_name || email)}" data-user-email="${esc(email)}">Delete Permanently</button>`;
  }

  return `<tr><td><strong>${esc(full_name || '-')}</strong></td><td>${esc(email)}</td><td>${roleSelect}</td><td>${statusPill(status)}</td><td>${last_login_at ? new Date(last_login_at).toLocaleString('en-MY') : 'Never'}</td><td><div class="row-actions">${actions}</div></td></tr>`;
}
window.approveUser=async id=>{const role=$(`role-${id}`).value;if(!confirm(`Approve this user as ${role}?`))return;try{await adminManageUser('approve',id,role);showUserMessage('User approved and activated.','ok');await loadUsers();await loadAudit()}catch(e){showUserMessage(e.message,'bad')}}
window.rejectUser=async id=>{if(!confirm('Reject and soft delete this registration?'))return;try{await adminManageUser('delete',id);showUserMessage('Registration rejected.','ok');await loadUsers();await loadAudit()}catch(e){showUserMessage(e.message,'bad')}}
window.saveUserRole=async id=>{const role=$(`role-${id}`).value;if(!confirm(`Change this user to ${role}?`))return;try{await adminManageUser('change_role',id,role);showUserMessage('Role updated.','ok');await loadUsers();await loadAudit()}catch(e){showUserMessage(e.message,'bad');await loadUsers()}}
window.toggleUserStatus=async(id,isActive)=>{if(!confirm(isActive?'Disable this user account?':'Enable this user account?'))return;try{await adminManageUser(isActive?'disable':'enable',id);showUserMessage(isActive?'User disabled.':'User enabled.','ok');await loadUsers();await loadAudit()}catch(e){showUserMessage(e.message,'bad')}}
async function deleteUserAccount(button){
  const admin = currentProfile;
  const {deleteUser: id, userName: name, userEmail: email} = button.dataset;
  if(admin?.role !== 'admin' || admin.id === id || button.disabled) return;

  const summary = `Permanently delete ${name} (${email})?\n\nThe sign-in account and profile will be removed, and all sessions will be revoked. Production, Delivery, Re-sort, QC and Audit Log records will be kept.`;
  if(!confirm(summary)) return;

  const confirmedEmail = prompt(`Type ${email} to confirm permanent deletion.`, '');
  if(confirmedEmail === null) return;
  if(confirmedEmail.trim().toLowerCase() !== email.toLowerCase()){
    showUserMessage('The email did not match. Permanent deletion was cancelled.', 'bad');
    return;
  }

  button.disabled = true;
  try{
    await adminManageUser('permanent_delete', id);
    if(currentProfile !== admin) return;
    showUserMessage('Account permanently deleted and sessions revoked.', 'ok');
    await Promise.all([loadUsers(), loadAudit()]);
  }catch(error){
    if(currentProfile === admin) showUserMessage(error.message, 'bad');
  }finally{
    button.disabled = false;
  }
}
window.restoreUser=async id=>{if(!confirm('Restore this account as Disabled? You can then choose a role and enable it.'))return;try{await adminManageUser('restore',id);showUserMessage('User restored as Disabled.','ok');await loadUsers();await loadAudit()}catch(e){showUserMessage(e.message,'bad')}}
function showUserMessage(message,type){$('userActionMessage').innerHTML=`<div class="notice ${type}">${esc(message)}</div>`;setTimeout(()=>{$('userActionMessage').innerHTML=''},6000)}
async function loadAudit(){
 const admin=currentProfile;
 if(admin?.role!=='admin')return;
 let q=cloud.from('audit_logs').select('created_at,actor_name,actor_email,actor_role,action,module,record_number,target_name:old_data->>full_name,target_email:old_data->>email,target_role:old_data->>role').order('created_at',{ascending:false}).limit(1000);
 const from=$('auditFrom')?.value,to=$('auditTo')?.value,user=$('auditUser')?.value.trim(),role=$('auditRole')?.value,module=$('auditModule')?.value.trim(),action=$('auditAction')?.value.trim(),record=$('auditRecord')?.value.trim();
 if(from)q=q.gte('created_at',from+'T00:00:00'); if(to)q=q.lte('created_at',to+'T23:59:59.999'); if(role)q=q.eq('actor_role',role); if(module)q=q.ilike('module','%'+module+'%'); if(action)q=q.ilike('action','%'+action+'%'); if(record)q=q.ilike('record_number','%'+record+'%');
 const {data,error}=await q; if(currentProfile!==admin)return; let rows=data||[]; if(user){const u=user.toLowerCase();rows=rows.filter(a=>(a.actor_name||'').toLowerCase().includes(u)||(a.actor_email||'').toLowerCase().includes(u))}
 $('auditTable').innerHTML=error?`<div class="notice bad">${esc(error.message)}</div>`:`<div class="table-wrap"><table><thead><tr><th>Time</th><th>User</th><th>Role</th><th>Action</th><th>Module</th><th>Record</th></tr></thead><tbody>${rows.map(a=>`<tr><td>${new Date(a.created_at).toLocaleString('en-MY')}</td><td><strong>${esc(a.actor_name||a.actor_email||'-')}</strong></td><td>${esc(a.actor_role||'-')}</td><td>${esc(a.action)}</td><td>${esc(a.module)}</td><td>${renderAuditRecord(a)}</td></tr>`).join('')}</tbody></table></div>`}

function renderAuditRecord(entry){
  if(entry.action !== 'PERMANENT DELETE USER') return esc(entry.record_number || '-');
  return `<strong>${esc(entry.target_name || entry.target_email || '-')}</strong><br><span class="muted">${esc(entry.target_email || '-')} · ${esc(entry.target_role || '-')}</span>`;
}

function initAdministratorModule(){
  $('userManagementTable').addEventListener('click', event => {
    const button = event.target.closest('button[data-delete-user]');
    if(button) void deleteUserAccount(button);
  });
  ['auditApply','auditRefresh'].forEach(id=>{
    const el=$(id);
    if(el) el.onclick=()=>currentProfile?.role==='admin'&&loadAudit();
  });
  if($('auditClear')) $('auditClear').onclick=()=>{
    ['auditFrom','auditTo','auditUser','auditRole','auditModule','auditAction','auditRecord'].forEach(id=>{if($(id))$(id).value=''});
    loadAudit();
  };
}
