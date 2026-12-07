import assert from 'node:assert/strict';
import { test } from 'node:test';
import { passwordRequest, sessionId } from '../supabase/functions/password-management/validation.ts';

test('password requests reject malformed targets and confirmation mismatches', () => {
  assert.equal(passwordRequest(null).ok, false);
  assert.equal(passwordRequest({ action: 'reset', newPassword: 'Temporary', confirmation: 'different' }).ok, false);
  assert.equal(passwordRequest({ action: 'reset', newPassword: 'Temporary', confirmation: 'Temporary' }).ok, false);
  const targetId = crypto.randomUUID();
  assert.deepEqual(passwordRequest({ action: 'reset', newPassword: 'Temporary', confirmation: 'Temporary', targetId }),
    { ok: true, action: 'reset', newPassword: 'Temporary', targetId });
});

test('password length is measured in characters and bcrypt byte limits are enforced', () => {
  const change = (currentPassword, newPassword) => passwordRequest({
    action: 'change', currentPassword, newPassword, confirmation: newPassword
  });
  assert.equal(change('Old-password', '🦋'.repeat(7)).ok, false);
  assert.equal(change('Old-password', '🦋'.repeat(8)).ok, true);
  assert.equal(change('Old-password', '🦋'.repeat(18)).ok, true);
  assert.equal(change('Old-password', '🦋'.repeat(19)).ok, false);
  assert.equal(change('x'.repeat(73), 'x'.repeat(72)).ok, false);
  assert.equal(change('', 'New-password').ok, false);
  assert.equal(change('same-password', 'same-password').ok, false);
});

test('session claims require a UUID and malformed tokens are rejected', () => {
  const id = crypto.randomUUID();
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  assert.equal(sessionId(`header.${encode({ session_id: id })}.signature`), id);
  assert.equal(sessionId(`header.${encode({ session_id: 'malformed' })}.signature`), null);
  assert.equal(sessionId('malformed'), null);
});
