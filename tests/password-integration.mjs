import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { test } from 'node:test';

const { FGMS_TEST_AUTH_URL: auth, FGMS_TEST_REST_URL: rest,
  FGMS_TEST_JWT_SECRET: secret, FGMS_TEST_DB: database } = process.env;
assert.match(auth, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.match(rest, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.match(database, /^fgms-password-test-\d+-db$/);

const base64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
function jwt(role) {
  const unsigned = `${base64({ alg: 'HS256', typ: 'JWT' })}.${base64({ role, exp: 2000000000 })}`;
  return `${unsigned}.${createHmac('sha256', secret).update(unsigned).digest('base64url')}`;
}
const serviceKey = jwt('service_role');
function sql(command) {
  return execFileSync('docker', ['exec', database, 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1',
    '-U', 'postgres', '-c', command], { encoding: 'utf8' }).trim();
}
async function request(url, token, body, method = body ? 'POST' : 'GET') {
  const response = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body && JSON.stringify(body)
  });
  return { status: response.status, data: await response.json().catch(() => null) };
}
function authRequest(path, token, body, method) {
  return request(auth + path, token, body, method);
}
function api(path, token, body) {
  return request(rest + path, token, body);
}
function rpc(name, token, body = {}) {
  return api('/rpc/' + name, token, body);
}
const priorPassword = 'Original-test-7';
const temporaryPassword = 'Temporary-test-8';
const newPassword = 'Replacement-test-9';

async function createUser(name, role, status = 'active') {
  const email = `${name}@example.test`;
  const response = await authRequest('/admin/users', serviceKey, {
    email, password: priorPassword, email_confirm: true
  });
  assert.equal(response.status, 200, JSON.stringify(response.data));
  const { id } = response.data;
  assert.match(id, /^[\da-f-]{36}$/);
  sql(`update public.profiles set role='${role}', status='${status}' where id='${id}'`);
  return { email, id };
}
async function signIn(user, password = priorPassword) {
  const response = await authRequest('/token?grant_type=password', jwt('anon'), { email: user.email, password });
  assert.equal(response.status, 200, JSON.stringify(response.data));
  return response.data;
}
function directCount(session, table) {
  const claims = JSON.stringify(JSON.parse(Buffer.from(session.access_token.split('.')[1], 'base64url')));
  return sql(`begin; set local role authenticated; set local request.jwt.claims = '${claims}';
    select count(*) from public.${table}; rollback;`);
}

async function startEdge(t) {
  const gateway = createServer(async (incoming, outgoing) => {
    try {
      const isAuth = incoming.url.startsWith('/auth/v1/');
      const base = isAuth ? auth : rest;
      const path = incoming.url.replace(/^\/(auth|rest)\/v1/, '');
      const body = ['GET', 'HEAD'].includes(incoming.method) ? undefined : incoming;
      const { host, connection, ...headers } = incoming.headers;
      const response = await fetch(base + path, { method: incoming.method, headers, body, duplex: 'half' });
      // Node's fetch decompresses responses.
      const copy = new Headers(response.headers);
      copy.delete('content-encoding');
      copy.delete('content-length');
      outgoing.writeHead(response.status, Object.fromEntries(copy));
      if (response.body) Readable.fromWeb(response.body).pipe(outgoing);
      else outgoing.end();
    } catch {
      outgoing.writeHead(502).end();
    }
  });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => gateway.close());
  const edge = spawn('deno', ['run', '--allow-env', '--allow-net', 'supabase/functions/password-management/index.ts'], {
    env: {
      ...process.env, FGMS_LOCAL_TEST_PORT: '0',
      SUPABASE_URL: `http://127.0.0.1:${gateway.address().port}`,
      SUPABASE_ANON_KEY: jwt('anon'), SUPABASE_SERVICE_ROLE_KEY: serviceKey
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  t.after(() => edge.kill());
  const edgeUrl = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('Edge startup timed out. ' + output)), 40000);
    const record = chunk => {
      output += chunk.toString();
      const listening = output.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (listening) {
        clearTimeout(timer);
        resolve(listening[0]);
      }
    };
    edge.stdout.on('data', record);
    edge.stderr.on('data', record);
    edge.on('error', reject);
    edge.on('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Edge exited with ${code}. ${output}`));
    });
  });
  return (token, body) => request(edgeUrl, token, body);
}

test('password management through GoTrue, PostgREST, and the Edge Function', async t => {
  const edge = await startEdge(t);
  const [admin, otherAdmin, operator, pending, disabled] = await Promise.all([
    createUser('admin', 'admin'),
    createUser('other-admin', 'admin'),
    createUser('operator', 'production'),
    createUser('pending', 'store', 'pending'),
    createUser('disabled-admin', 'admin', 'disabled')
  ]);
  const signup = await authRequest('/signup', jwt('anon'), {
    email: 'new-registration@example.test', password: priorPassword, data: { role: 'admin' }
  });
  assert.equal(signup.status, 200, JSON.stringify(signup.data));
  const newlyRegistered = await signIn({ email: 'new-registration@example.test' });
  assert.deepEqual((await rpc('fgms_password_session', newlyRegistered.access_token)).data,
    { account_status: 'pending', password_status: 'normal' });
  assert.equal((await rpc('fixture_erp_rpc', newlyRegistered.access_token)).status, 403);
  assert.equal((await rpc('fixture_erp_rpc', jwt('anon'))).status, 401);
  assert.equal(sql("select pubinsert and pubupdate and not pubdelete from pg_publication where pubname='supabase_realtime'"), 't');
  const adminSession = await signIn(admin);
  const disabledSession = await signIn(disabled);
  const original = await signIn(operator);
  const adminToken = adminSession.access_token;
  const originalToken = original.access_token;
  const reset = targetId => ({ action: 'reset', targetId, newPassword: temporaryPassword, confirmation: temporaryPassword });
  const change = (currentPassword, replacement = newPassword) => ({
    action: 'change', currentPassword, newPassword: replacement, confirmation: replacement
  });

  assert.equal((await edge('invalid', reset(operator.id))).status, 401);
  assert.equal((await edge(originalToken, reset(operator.id))).status, 403);
  assert.equal((await edge(disabledSession.access_token, reset(operator.id))).status, 403);
  assert.equal((await edge(adminToken, reset(admin.id))).status, 403);
  assert.equal((await edge(adminToken, reset(otherAdmin.id))).status, 403);
  assert.equal((await edge(adminToken, reset(pending.id))).status, 403);
  assert.equal((await rpc('fgms_prepare_password_operation', originalToken, {
    actor: operator.id, actor_session: crypto.randomUUID(), target: operator.id,
    operation: 'PASSWORD_CHANGED', operation_id: crypto.randomUUID()
  })).status >= 400, true);
  assert.equal((await edge(originalToken, change('wrong-password'))).status, 403);
  assert.equal((await edge(originalToken, change(priorPassword, priorPassword))).status, 400);
  assert.equal((await edge(originalToken, change(priorPassword, 'short'))).status, 400);
  assert.equal((await edge(originalToken, { ...change(priorPassword), confirmation: 'wrong-confirmation' })).status, 400);

  const pendingSession = await signIn(pending);
  assert.deepEqual((await rpc('fgms_password_session', pendingSession.access_token)).data,
    { account_status: 'pending', password_status: 'normal' });
  assert.deepEqual((await rpc('fgms_password_session', originalToken)).data,
    { account_status: 'active', password_status: 'normal' });
  assert.equal((await rpc('fixture_erp_rpc', originalToken)).data, 27);
  assert.equal((await request(rest + '/production_records?id=eq.1', originalToken, { id: 1 }, 'PATCH')).status, 204);
  assert.equal((await authRequest('/user', originalToken, { password: newPassword }, 'PUT')).status >= 400, true);

  // The ordinary Auth update cannot commit even with a legitimate reset reserved.
  const operationId = crypto.randomUUID();
  const sessionClaims = JSON.parse(Buffer.from(adminToken.split('.')[1], 'base64url'));
  const reservation = await rpc('fgms_prepare_password_operation', serviceKey, {
    actor: admin.id, actor_session: sessionClaims.session_id, target: operator.id,
    operation: 'ADMIN_PASSWORD_RESET', operation_id: operationId
  });
  assert.equal(reservation.data, true);
  assert.equal((await edge(adminToken, reset(operator.id))).status, 409);
  assert.equal((await authRequest('/user', originalToken, { password: newPassword }, 'PUT')).status >= 400, true);
  assert.equal((await rpc('fixture_erp_rpc', originalToken)).data, 27);
  await rpc('fgms_cancel_password_operation', serviceKey, { operation_id: operationId });

  // Queue the password update and then a sign-in with the old password behind a row lock.
  const lock = spawn('docker', ['exec', database, 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1',
    '-U', 'postgres', '-c',
    `begin; select id from auth.users where id='${operator.id}' for no key update; select pg_sleep(5); commit;`],
  { stdio: 'ignore' });
  const unlocked = once(lock, 'exit');
  async function waitForQuery(pattern) {
    for (let attempt = 0; attempt < 40; attempt++) {
      if (sql(`select count(*) from pg_stat_activity where pid <> pg_backend_pid()
        and wait_event is not null and query ~* '${pattern}'`) !== '0') return;
      await delay(50);
    }
    assert.fail('Expected a blocked database operation: ' + pattern);
  }
  await waitForQuery('for no key update.*pg_sleep');
  const resetting = edge(adminToken, reset(operator.id));
  resetting.catch(() => {});
  await waitForQuery('update.*users.*encrypted_password');
  const racingSignIn = authRequest('/token?grant_type=password', jwt('anon'), {
    email: operator.email, password: priorPassword
  });
  await waitForQuery('select.*encrypted_password.*for no key update');
  assert.deepEqual(await unlocked, [0, null]);
  const resetResult = await resetting;
  assert.ok((await racingSignIn).status >= 400, 'A concurrent sign-in cannot use the previous password');
  assert.equal(resetResult.status, 200, JSON.stringify(resetResult.data));
  assert.equal((await authRequest('/token?grant_type=refresh_token', jwt('anon'), {
    refresh_token: original.refresh_token
  })).status >= 400, true);
  assert.equal((await api('/production_records', originalToken)).status, 403);
  assert.equal((await rpc('fixture_erp_rpc', originalToken)).status, 403);
  assert.equal(directCount(original, 'production_records'), '0');
  const temporary = await signIn(operator, temporaryPassword);
  const temporaryToken = temporary.access_token;
  assert.deepEqual((await rpc('fgms_password_session', temporaryToken)).data,
    { account_status: 'active', password_status: 'must_change' });
  assert.deepEqual((await rpc('fgms_password_statuses', adminToken, { target_users: [operator.id] })).data,
    [{ user_id: operator.id, password_status: 'must_change' }]);
  for (const table of ['production_records', 'delivery_records', 'resort_transactions', 'qc_files', 'profiles']) {
    assert.equal((await api('/' + table, temporaryToken)).status, 403);
    assert.equal(directCount(temporary, table), '0');
  }
  assert.equal((await rpc('fixture_erp_rpc', temporaryToken)).status, 403);
  assert.equal((await request(rest + '/production_records?id=eq.1', temporaryToken, { id: 1 }, 'PATCH')).status, 403);
  assert.equal((await authRequest('/user', temporaryToken, { password: newPassword }, 'PUT')).status >= 400, true);

  sql(`update fgms_security.password_state set temporary_until=now()-interval '1 second' where user_id='${operator.id}'`);
  assert.equal((await rpc('fgms_password_session', temporaryToken)).data.password_status, 'expired');
  assert.equal((await rpc('fgms_password_statuses', adminToken, { target_users: [operator.id] })).data[0].password_status, 'expired');
  const expiredSignIn = await authRequest('/token?grant_type=password', jwt('anon'), {
    email: operator.email, password: temporaryPassword
  });
  assert.ok(expiredSignIn.status >= 400);
  assert.equal(expiredSignIn.data.access_token, undefined);
  assert.match(sql(`select public.fgms_password_verification(
    jsonb_build_object('valid', true, 'user_id', '${operator.id}'))->>'decision'`), /^reject$/);
  assert.equal((await edge(temporaryToken, change(temporaryPassword))).status, 403);
  assert.equal((await rpc('fixture_erp_rpc', temporaryToken)).status, 403);

  const repeatedReset = await edge(adminToken, reset(operator.id));
  assert.equal(repeatedReset.status, 200, JSON.stringify(repeatedReset.data));
  const renewed = await signIn(operator, temporaryPassword);
  const previous = await signIn(operator, temporaryPassword);
  const changed = await edge(renewed.access_token, change(temporaryPassword));
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  assert.equal((await rpc('fixture_erp_rpc', renewed.access_token)).status, 403);
  assert.equal((await rpc('fixture_erp_rpc', previous.access_token)).status, 403);
  assert.equal((await authRequest('/token?grant_type=refresh_token', jwt('anon'), {
    refresh_token: renewed.refresh_token
  })).status >= 400, true);
  const fresh = await signIn(operator, newPassword);
  assert.equal((await rpc('fixture_erp_rpc', fresh.access_token)).data, 27);
  assert.equal((await rpc('fgms_password_session', fresh.access_token)).data.password_status, 'normal');
  assert.deepEqual((await rpc('fgms_password_statuses', adminToken, { target_users: [operator.id] })).data, []);
  assert.deepEqual((await rpc('fgms_password_audit', fresh.access_token)).data, []);
  const audit = (await rpc('fgms_password_audit', adminToken)).data;
  assert.equal(audit.length, 3);
  for (const event of audit) {
    assert.equal(event.target_id, operator.id);
    assert.ok(event.created_at);
    assert.equal(event.actor_id, event.action === 'ADMIN_PASSWORD_RESET' ? admin.id : operator.id);
  }
  assert.ok(!JSON.stringify(audit).includes(temporaryPassword));
  assert.ok(!JSON.stringify(audit).includes(newPassword));
  assert.equal(sql(`select raw_app_meta_data ? 'fgms_password_operation' from auth.users where id='${operator.id}'`), 'f');
});
