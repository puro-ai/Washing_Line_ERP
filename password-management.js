const passwordDialog = $('passwordDialog');
const passwordForm = $('passwordForm');
const passwordInputs = ['currentPassword', 'newPassword', 'confirmNewPassword'];
let passwordResetTarget = null;
let passwordChangeRequired = false;
let passwordRequestPending = false;

function setPasswordVisibility() {
  for (const id of passwordInputs) $(id).type = $('showPasswords').checked ? 'text' : 'password';
}

function clearPasswordDialog() {
  passwordForm.reset();
  setPasswordVisibility();
  $('passwordMessage').textContent = '';
  $('issuedTemporaryPassword').value = '';
  $('issuedTemporaryPassword').type = 'password';
  $('showIssuedPassword').checked = false;
  $('passwordResetComplete').hidden = true;
  passwordForm.hidden = false;
  passwordResetTarget = null;
  passwordChangeRequired = false;
  if (passwordDialog.open) passwordDialog.close();
}

function openPasswordDialog({ target = null, required = false } = {}) {
  if (passwordRequestPending) return;
  clearPasswordDialog();
  passwordResetTarget = target;
  passwordChangeRequired = required;
  $('passwordTitle').textContent = target ? 'Reset Password' : required ? 'Change Your Temporary Password' : 'Change My Password';
  $('passwordInstructions').textContent = target
    ? `Set a temporary password for ${target.full_name || target.email}. Share it securely. It expires in 24 hours.`
    : 'Enter your current password. You will sign in again after the change.';
  $('currentPasswordField').hidden = Boolean(target);
  $('currentPassword').required = !target;
  $('generatePassword').hidden = !target;
  $('newPasswordLabel').textContent = target ? 'Temporary password' : 'New password';
  $('passwordSubmit').textContent = target ? 'Reset password' : 'Change password';
  $('passwordCancel').textContent = required ? 'Sign out' : 'Cancel';
  passwordDialog.showModal();
}

function generateTemporaryPassword() {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => alphabet[byte & 63]).join('');
}

$('changeMyPassword').onclick = () => openPasswordDialog();
$('showPasswords').onchange = setPasswordVisibility;
$('passwordDone').onclick = clearPasswordDialog;
$('showIssuedPassword').onchange = () => {
  $('issuedTemporaryPassword').type = $('showIssuedPassword').checked ? 'text' : 'password';
};
$('generatePassword').onclick = () => {
  const password = generateTemporaryPassword();
  $('newPassword').value = password;
  $('confirmNewPassword').value = password;
  $('showPasswords').checked = true;
  setPasswordVisibility();
};
$('passwordCancel').onclick = async () => {
  if (!passwordChangeRequired) return clearPasswordDialog();
  clearPasswordDialog();
  await cloud.auth.signOut({ scope: 'local' });
};
passwordDialog.addEventListener('cancel', event => {
  event.preventDefault();
  if (!passwordChangeRequired && !passwordRequestPending) clearPasswordDialog();
});

passwordForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (passwordRequestPending) return;
  const target = passwordResetTarget;
  const newPassword = $('newPassword').value;
  const confirmation = $('confirmNewPassword').value;
  const currentPassword = $('currentPassword').value;
  const message = $('passwordMessage');
  message.textContent = '';
  if ([...newPassword].length < 8 || new TextEncoder().encode(newPassword).length > 72) {
    message.textContent = 'Use at least 8 characters and at most 72 UTF-8 bytes.';
    return;
  }
  if (confirmation !== newPassword) {
    message.textContent = 'Passwords do not match.';
    return;
  }
  if (!target && currentPassword === newPassword) {
    message.textContent = 'New password must differ from the current password.';
    return;
  }

  passwordRequestPending = true;
  $('passwordSubmit').disabled = true;
  $('passwordCancel').disabled = true;
  try {
    const { data, error } = await cloud.functions.invoke('password-management', {
      body: target
        ? { action: 'reset', targetId: target.id, newPassword, confirmation }
        : { action: 'change', currentPassword, newPassword, confirmation }
    });
    if (error || !data?.ok) {
      const detail = await error?.context?.json?.().catch(() => null);
      throw new Error(detail?.error || 'The password update could not be confirmed. Try signing in before retrying.');
    }
    if (!passwordDialog.open) return;
    if (target) {
      passwordForm.reset();
      setPasswordVisibility();
      passwordForm.hidden = true;
      $('passwordTitle').textContent = 'Temporary Password Set';
      $('passwordInstructions').textContent = 'Share the password securely before closing this dialog. It expires in 24 hours.';
      $('issuedTemporaryPassword').value = newPassword;
      $('passwordResetComplete').hidden = false;
      $('passwordDone').focus();
      showUserMessage('Temporary password set. The user must change it before entering the workspace.', 'ok');
      await Promise.all([loadUsers(), loadAudit()]);
    } else {
      clearPasswordDialog();
      try { sessionStorage.setItem('fgmsPasswordChanged', '1'); } catch {}
      // The Auth admin update has revoked sessions, including the current session.
      await cloud.auth.signOut({ scope: 'local' });
      location.reload();
    }
  } catch (error) {
    if (passwordDialog.open) message.textContent = error.message;
  } finally {
    passwordRequestPending = false;
    $('passwordSubmit').disabled = false;
    $('passwordCancel').disabled = false;
  }
});
