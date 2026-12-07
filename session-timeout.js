(() => {
  const LIMIT_MS = 5 * 60 * 1000;
  const WARNING_MS = 30 * 1000;
  let lastActivity = Date.now();
  let tick;
  let signingOut = false;
  const warning = $('sessionWarning');
  const dialogWarning = $('passwordIdleWarning');

  function hideWarning() {
    warning.classList.remove('show');
    dialogWarning.hidden = true;
  }

  function reset() {
    if (!currentProfile && !passwordChangeRequired) return;
    lastActivity = Date.now();
    hideWarning();
  }

  async function expire() {
    if (signingOut) return;
    signingOut = true;
    try {
      for (const id of ['loginPassword', 'registerPassword', 'registerConfirm']) $(id).value = '';
      hideWarning();
      await handleSession(null);
      await cloud.auth.signOut();
    } finally {
      signingOut = false;
    }
  }

  function check() {
    if (!currentProfile && !passwordChangeRequired) return;
    const remaining = LIMIT_MS - (Date.now() - lastActivity);
    if (remaining <= 0) {
      expire().catch(() => {});
      return;
    }
    const show = remaining <= WARNING_MS;
    warning.classList.toggle('show', show && !passwordDialog.open);
    dialogWarning.hidden = !show || !passwordDialog.open;
    if (show) $('sessionCountdown').textContent = Math.ceil(remaining / 1000);
  }

  function start() {
    reset();
    clearInterval(tick);
    tick = setInterval(check, 1000);
  }

  // Only clicks/taps and keyboard input count as user activity.
  document.addEventListener('click', reset, true);
  document.addEventListener('keydown', reset, true);
  window.addEventListener('fgms:profile', start);
  window.addEventListener('fgms:password-required', start);
  $('staySignedIn').onclick = reset;
})();
