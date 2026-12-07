const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { readFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const { join, resolve } = require('node:path');
const { test } = require('node:test');
const playwright = require('playwright-core');

const root = resolve(__dirname, '..');
const project = 'kzwuycfgvztlvyfbkimh.supabase.co';
const userId = 'c039479d-9a74-4ab2-8d35-a14bbbac2e58';
const operator = { id: '4a2c1a41-c92d-4771-a921-79d240bea9f9', full_name: 'Operator Fixture',
  email: 'operator@example.test', status: 'active', role: 'production' };
const actor = { id: userId, full_name: 'Test Actor', email: 'actor@example.test', status: 'active' };
const user = { id: userId, email: actor.email, role: 'authenticated', aud: 'authenticated',
  app_metadata: { provider: 'email' }, user_metadata: {} };
const expires = Math.floor(Date.now() / 1000) + 3600;
const bearer = ['eyJhbGciOiJIUzI1NiJ9', Buffer.from(JSON.stringify({ sub: userId, exp: expires })).toString('base64url'),
  'fixture-signature'].join('.');
const assets = new Map();

async function browserFixture(t, { passwordStatus = 'normal', role = 'production', accountStatus = 'active' } = {}) {
  const html = await readFile(join(root, 'index.html'), 'utf8');
  for (const [, url] of html.matchAll(/src="(https:\/\/cdn\.jsdelivr\.net\/[^"]+)"/g)) {
    if (!assets.has(url)) {
      assets.set(url, execFileSync('curl', ['-fsSL', '--max-time', '20', url], { maxBuffer: 3 * 1024 * 1024 }));
    }
  }
  const files = new Set([...html.matchAll(/(?:href|src)="([a-z-]+\.(?:js|css|json))(?:\?[^"]+)?"/g)].map(match => match[1]));
  const server = createServer(async (request, response) => {
    const file = new URL(request.url, 'http://localhost').pathname.slice(1);
    if (!file) return response.writeHead(200, { 'Content-Type': 'text/html' }).end(html);
    if (!files.has(file)) return response.writeHead(404).end();
    const type = file.endsWith('.js') ? 'application/javascript' : file.endsWith('.css') ? 'text/css' : 'application/json';
    response.writeHead(200, { 'Content-Type': type }).end(await readFile(join(root, file)));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const engine = process.env.FGMS_BROWSER_ENGINE || 'chromium';
  const browser = await playwright[engine].launch({
    executablePath: process.env.FGMS_BROWSER_EXECUTABLE || undefined
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 820, height: 1180 }, hasTouch: true });
  page.setDefaultTimeout(5000);
  const workspaceCalls = [];
  const passwordCalls = [];
  const pageErrors = [];
  const origin = `http://127.0.0.1:${server.address().port}`;
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.routeWebSocket('**/*', socket => socket.close());
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    if (assets.has(url.href)) return route.fulfill({ body: assets.get(url.href), contentType: 'application/javascript' });
    if (url.hostname !== project) return route.abort();
    const path = url.pathname;
    let result = [];
    if (path === '/auth/v1/token') {
      result = { user, access_token: bearer, refresh_token: 'fixture-refresh', expires_at: expires, expires_in: 3600 };
    } else if (path === '/auth/v1/user') {
      result = user;
    } else if (path === '/auth/v1/logout') {
      return route.fulfill({ status: 204 });
    } else if (path === '/rest/v1/rpc/fgms_password_session') {
      result = { account_status: accountStatus, password_status: passwordStatus };
    } else if (path === '/functions/v1/password-management') {
      passwordCalls.push(route.request().postDataJSON());
      result = { ok: true };
    } else {
      workspaceCalls.push(path);
      const profile = { ...actor, role };
      if (path === '/rest/v1/profiles') {
        result = url.searchParams.has('id') ? profile : [profile, operator, {
          ...operator, id: '3780d422-980c-4895-b49c-911a8ece7f85', full_name: 'Other Administrator', role: 'admin'
        }];
      }
      if (path === '/rest/v1/rpc/fgms_password_statuses') {
        result = [{ user_id: operator.id, password_status: 'expired' }];
      }
      if (path === '/rest/v1/customers') result = [{ id: 'customer', name: 'Fixture Customer' }];
      if (path === '/rest/v1/weight_presets') result = [{ id: 'weight', weight_kg: 20 }];
      const stock = { customer_id: 'customer', weight_id: 'weight' };
      if (path === '/rest/v1/production_records') {
        result = [{ ...stock, id: 'production', production_date: '2026-12-01', pass_bags: 10, fail_bags: 6 }];
      }
      if (path === '/rest/v1/resort_transactions') {
        result = [{ ...stock, id: 'resort', bags: 4, actual_output_bags: 3 }];
      }
      if (path === '/rest/v1/delivery_records') result = [{ ...stock, id: 'delivery', bags: 2 }];
    }
    return route.fulfill({ status: 200, json: result });
  });
  await page.goto(origin);
  t.after(() => assert.deepEqual(pageErrors, []));
  async function signIn() {
    await page.locator('#loginEmail').fill(actor.email);
    await page.locator('#loginPassword').fill('Current-fixture-1');
    await page.locator('#loginButton').click();
  }
  return { page, signIn, passwordCalls, workspaceCalls };
}

test('temporary password blocks the workspace before loading ERP data and requires a fresh sign-in', async t => {
  const { page, signIn, passwordCalls, workspaceCalls } = await browserFixture(t, { passwordStatus: 'must_change' });
  await signIn();
  await page.locator('#passwordDialog[open]').waitFor();
  assert.equal(await page.locator('#erpApp').isVisible(), false);
  assert.deepEqual(workspaceCalls, []);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#passwordDialog').isVisible(), true);
  await page.locator('#currentPassword').fill('Current-fixture-1');
  await page.locator('#newPassword').fill('New-fixture-2');
  await page.locator('#confirmNewPassword').fill('Mismatched-fixture');
  await page.locator('#passwordSubmit').click();
  assert.equal(await page.locator('#passwordMessage').textContent(), 'Passwords do not match.');
  assert.deepEqual(passwordCalls, []);
  await page.locator('#confirmNewPassword').fill('New-fixture-2');
  await page.locator('#showPasswords').check();
  assert.equal(await page.locator('#currentPassword').getAttribute('type'), 'text');
  await Promise.all([page.waitForEvent('load'), page.locator('#passwordSubmit').click()]);
  assert.deepEqual(passwordCalls, [{ action: 'change', currentPassword: 'Current-fixture-1',
    newPassword: 'New-fixture-2', confirmation: 'New-fixture-2' }]);
  assert.equal(await page.locator('#erpApp').isVisible(), false);
  assert.equal(await page.locator('#loginError').textContent(), 'Password changed. Sign in with your new password.');
});

test('expired accounts get administrator assistance and pending registration retains approval', async t => {
  const expired = await browserFixture(t, { passwordStatus: 'expired' });
  await expired.signIn();
  await expired.page.getByText('Your temporary password has expired. Contact an Administrator.').waitFor();
  assert.deepEqual(expired.workspaceCalls, []);
  const pending = await browserFixture(t, { accountStatus: 'pending' });
  await pending.signIn();
  await pending.page.getByText('Your account is waiting for Admin approval.').waitFor();
  assert.deepEqual(pending.workspaceCalls, []);
  assert.equal(await pending.page.getByText('Forgot password', { exact: false }).count(), 0);
});

test('the account action is available and inventory retains production, Re-sort and delivery arithmetic', async t => {
  const { page, signIn } = await browserFixture(t);
  await signIn();
  await page.locator('#erpApp').waitFor();
  const totals = await page.evaluate(() => inventoryRows().map(({ available, remainingFail }) => [available, remainingFail]));
  assert.deepEqual(totals, [[11, 2]]);
  await page.locator('#changeMyPassword').click();
  await page.getByRole('heading', { name: 'Change My Password' }).waitFor();
  await page.locator('#passwordCancel').click();
  assert.equal(await page.locator('#passwordDialog').isVisible(), false);
});

test('admin sees password status and can issue a generated password only to a non-admin account', async t => {
  const { page, signIn, passwordCalls } = await browserFixture(t, { role: 'admin' });
  await signIn();
  await page.locator('#erpApp').waitFor();
  await page.locator('[data-tab="users"]').click();
  const row = page.getByRole('row').filter({ hasText: 'Operator Fixture' });
  await row.getByText('Temporary Password Expired').waitFor();
  assert.equal(await page.getByRole('row').filter({ hasText: 'Other Administrator' })
    .getByRole('button', { name: 'Reset Password' }).count(), 0);
  await row.getByRole('button', { name: 'Reset Password' }).click();
  await page.locator('#generatePassword').click();
  const generated = await page.locator('#newPassword').inputValue();
  assert.match(generated, /^[A-Za-z0-9_-]{24}$/);
  assert.equal(await page.locator('#confirmNewPassword').inputValue(), generated);
  await page.locator('#passwordSubmit').click();
  await page.getByRole('heading', { name: 'Temporary Password Set' }).waitFor();
  assert.equal(await page.locator('#issuedTemporaryPassword').inputValue(), generated);
  await page.locator('#passwordDone').click();
  assert.equal(await page.locator('#issuedTemporaryPassword').inputValue(), '');
  assert.deepEqual(passwordCalls, [{ action: 'reset', targetId: operator.id,
    newPassword: generated, confirmation: generated }]);
});


test('the account still signs out after five minutes of inactivity', async t => {
  const { page, signIn } = await browserFixture(t);
  await page.clock.install();
  await signIn();
  await page.locator('#erpApp').waitFor();
  await page.clock.fastForward(4 * 60 * 1000 + 31 * 1000);
  await page.locator('#sessionWarning').waitFor();
  await page.clock.fastForward(30 * 1000);
  await page.locator('#erpApp').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#loginForm').isVisible(), true);
});
