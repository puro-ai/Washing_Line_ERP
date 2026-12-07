// ADMINISTRATOR MODULE — User Management and Audit Log
function statusPill(status){return status==='active'?'<span class="pill ok">Active</span>':status==='pending'?'<span class="pill warn">Pending Approval</span>':status==='deleted'?'<span class="pill bad">Deleted</span>':'<span class="pill bad">Disabled</span>'}
function passwordStatusPill(status) {
  if (status === 'expired') return '<span class="pill bad">Temporary Password Expired</span>';
  if (status === 'must_change') return '<span class="pill warn">Must Change Password</span>';
  return '<span class="pill ok">Normal</span>';
}

const managedRoles = {
  production: 'Production',
  store: 'Store / Delivery',
  qc: 'QC',
  supervisor: 'Supervisor',
  admin: 'Admin'
};

async function loadUsers() {
  const currentUserId = currentProfile?.id;
  if (!currentUserId) return;
  const profiles = await cloud.from('profiles').select('id,email,full_name,role,status,last_login_at,created_at')
    .order('created_at', { ascending: false });
  if (currentProfile?.id !== currentUserId) return;
  const table = $('userManagementTable');
  if (profiles.error) {
    table.innerHTML = `<div class="notice bad">${esc(profiles.error.message)}</div>`;
    return;
  }
  const users = profiles.data || [];
  if (!users.length) {
    table.innerHTML = '<div class="empty">No users found.</div>';
    return;
  }
  const passwords = await cloud.rpc('fgms_password_statuses', { target_users: users.map(user => user.id) });
  if (currentProfile?.id !== currentUserId) return;
  if (passwords.error) {
    table.innerHTML = `<div class="notice bad">${esc(passwords.error.message)}</div>`;
    return;
  }
  const statuses = new Map((passwords.data || []).map(row => [row.user_id, row.password_status]));
  const rows = users.map(user => {
    const id = esc(user.id);
    const self = user.id === currentUserId;
    const options = Object.entries(managedRoles).map(([role, label]) =>
      `<option value="${role}" ${user.role === role ? 'selected' : ''}>${label}</option>`).join('');
    let actions;
    if (user.status === 'pending') {
      actions = `<button class="icon-btn" onclick="approveUser('${id}')">Approve</button>
        <button class="icon-btn" onclick="rejectUser('${id}')">Reject</button>`;
    } else if (user.status === 'deleted') {
      actions = `<button class="icon-btn" onclick="restoreUser('${id}')">Restore</button>`;
    } else if (self) {
      actions = '<span class="muted">Current account</span>';
    } else {
      const active = user.status === 'active';
      actions = `<button class="icon-btn" onclick="saveUserRole('${id}')">Save Role</button>
        <button class="icon-btn" onclick="toggleUserStatus('${id}',${active})">${active ? 'Disable' : 'Enable'}</button>
        <button class="icon-btn" data-delete-user="${id}">Delete</button>`;
      if (user.role !== 'admin') actions += `<button class="icon-btn" data-reset-password="${id}">Reset Password</button>`;
    }
    return `<tr><td><strong>${esc(user.full_name || '-')}</strong></td><td>${esc(user.email)}</td>
      <td><select id="role-${id}" ${self ? 'disabled' : ''}>${options}</select></td><td>${statusPill(user.status)}</td>
      <td>${passwordStatusPill(statuses.get(user.id))}</td>
      <td>${user.last_login_at ? new Date(user.last_login_at).toLocaleString('en-MY') : 'Never'}</td>
      <td><div class="row-actions">${actions}</div></td></tr>`;
  }).join('');
  table.innerHTML = `<div class="table-wrap"><table style="min-width:1200px">
    <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Password Status</th><th>Last Login</th><th>Actions</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
  const byId = new Map(users.map(user => [user.id, user]));
  for (const button of table.querySelectorAll('[data-delete-user]')) {
    const user = byId.get(button.dataset.deleteUser);
    button.onclick = () => deleteUserAccount(user.id, user.full_name || user.email);
  }
  for (const button of table.querySelectorAll('[data-reset-password]')) {
    button.onclick = () => openPasswordDialog({ target: byId.get(button.dataset.resetPassword) });
  }
}
window.approveUser=async id=>{const role=$(`role-${id}`).value;if(!confirm(`Approve this user as ${role}?`))return;try{await adminManageUser('approve',id,role);showUserMessage('User approved and activated.','ok');await loadUsers();await loadAudit()}catch(e){showUserMessage(e.message,'bad')}}
window.rejectUser=async id=>{if(!confirm('Reject and soft delete this registration?'))return;try{await adminManageUser('delete',id);showUserMessage('Registration rejected.','ok');await loadUsers();await loadAudit()}catch(e){showUserMessage(e.message,'bad')}}
window.saveUserRole=async id=>{const role=$(`role-${id}`).value;if(!confirm(`Change this user to ${role}?`))return;try{await adminManageUser('change_role',id,role);showUserMessage('Role updated.','ok');await loadUsers();await loadAudit()}catch(e){showUserMessage(e.message,'bad');await loadUsers()}}
window.toggleUserStatus=async(id,isActive)=>{if(!confirm(isActive?'Disable this user account?':'Enable this user account?'))return;try{await adminManageUser(isActive?'disable':'enable',id);showUserMessage(isActive?'User disabled.':'User enabled.','ok');await loadUsers();await loadAudit()}catch(e){showUserMessage(e.message,'bad')}}
window.deleteUserAccount=async(id,name)=>{if(!confirm(`Soft delete ${name}? The account cannot sign in, but all history will remain.`))return;try{await adminManageUser('delete',id);showUserMessage('User account deleted.','ok');await loadUsers();await loadAudit()}catch(e){showUserMessage(e.message,'bad')}}
window.restoreUser=async id=>{if(!confirm('Restore this account as Disabled? You can then choose a role and enable it.'))return;try{await adminManageUser('restore',id);showUserMessage('User restored as Disabled.','ok');await loadUsers();await loadAudit()}catch(e){showUserMessage(e.message,'bad')}}
function showUserMessage(message,type){$('userActionMessage').innerHTML=`<div class="notice ${type}">${esc(message)}</div>`;setTimeout(()=>{$('userActionMessage').innerHTML=''},6000)}
async function loadAudit(){
 const queries = [
   cloud.from('audit_logs').select('created_at,actor_name,actor_email,actor_role,action,module,record_number'),
   cloud.rpc('fgms_password_audit')
 ];
 const from=$('auditFrom')?.value,to=$('auditTo')?.value,user=$('auditUser')?.value.trim(),role=$('auditRole')?.value,module=$('auditModule')?.value.trim(),action=$('auditAction')?.value.trim(),record=$('auditRecord')?.value.trim();
 const results = await Promise.all(queries.map(query => {
   let q = query.order('created_at', { ascending: false }).limit(1000);
   if (from) q = q.gte('created_at', from + 'T00:00:00');
   if (to) q = q.lte('created_at', to + 'T23:59:59.999');
   if (role) q = q.eq('actor_role', role);
   if (module) q = q.ilike('module', '%' + module + '%');
   if (action) q = q.ilike('action', '%' + action + '%');
   if (record) q = q.ilike('record_number', '%' + record + '%');
   return q;
 }));
 const error = results.find(result => result.error)?.error;
 let rows = results.flatMap(result => result.data || [])
   .sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 1000);
 if (user) {
   const search = user.toLowerCase();
   rows = rows.filter(row => [row.actor_name, row.actor_email].some(value => value?.toLowerCase().includes(search)));
 }

 $('auditTable').innerHTML=error?`<div class="notice bad">${esc(error.message)}</div>`:`<div class="table-wrap"><table><thead><tr><th>Time</th><th>User</th><th>Role</th><th>Action</th><th>Module</th><th>Record</th></tr></thead><tbody>${rows.map(a=>`<tr><td>${new Date(a.created_at).toLocaleString('en-MY')}</td><td><strong>${esc(a.actor_name||a.actor_email||'-')}</strong></td><td>${esc(a.actor_role||'-')}</td><td>${esc(a.action)}</td><td>${esc(a.module)}</td><td>${esc(a.record_number||'-')}</td></tr>`).join('')}</tbody></table></div>`}

function initAdministratorModule(){
  ['auditApply','auditRefresh'].forEach(id=>{
    const el=$(id);
    if(el) el.onclick=()=>currentProfile?.role==='admin'&&loadAudit();
  });
  if($('auditClear')) $('auditClear').onclick=()=>{
    ['auditFrom','auditTo','auditUser','auditRole','auditModule','auditAction','auditRecord'].forEach(id=>{if($(id))$(id).value=''});
    loadAudit();
  };
}
