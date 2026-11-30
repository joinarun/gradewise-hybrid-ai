import assert from 'node:assert/strict';
import test from 'node:test';
import { validateActivityRequest } from '../activity.js';

const organizer = {
  uid: 'organizer', token: {
    workspaceOrganizer: true, schoolTeacher: true, email_verified: true, firebase: { sign_in_provider: 'password' },
  },
};

test('Activity is limited to verified password organizers', () => {
  assert.equal(validateActivityRequest(organizer), '24h');
  assert.equal(validateActivityRequest(organizer, { period: '7d' }), '7d');
  for (const auth of [undefined, { ...organizer, token: { ...organizer.token, workspaceOrganizer: false } },
    { ...organizer, token: { ...organizer.token, email_verified: false } },
    { ...organizer, token: { ...organizer.token, firebase: { sign_in_provider: 'google.com' } } }]) {
    assert.throws(() => validateActivityRequest(auth), { code: 'permission-denied' });
  }
});

test('Activity accepts only supported reporting windows', () => {
  for (const period of ['7y', '__proto__', {}]) {
    assert.throws(() => validateActivityRequest(organizer, { period }), { code: 'invalid-argument' });
  }
});
