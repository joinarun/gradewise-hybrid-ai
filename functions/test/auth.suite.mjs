import assert from 'node:assert/strict';
import test from 'node:test';
import { approveTeacherSignIn, deleteWorkspaceRecord, restrictAccountCreation } from '../index.js';

const teacherEmail = 'teacher@school.example';
const judgeEmail = 'judge-fixture@gradewise-tests.invalid';
const organizerEmail = 'organizer-fixture@gradewise-tests.invalid';
process.env.SCHOOL_ALLOWED_EMAILS = `Teacher@school.example, ${judgeEmail}, ${organizerEmail},`;

function event(email, provider = 'password', emailVerified = true) {
  return {
    eventType: `providers/cloud.auth/eventTypes/user.beforeSignIn:${provider}`,
    data: { email, emailVerified },
  };
}

test('self-service registration is denied regardless of roster or provider', async () => {
  for (const address of [teacherEmail, judgeEmail, 'student@school.example']) {
    for (const provider of ['password', 'google.com']) {
      const request = {
        eventType: `providers/cloud.auth/eventTypes/user.beforeCreate:${provider}`,
        data: { email: address, emailVerified: true },
      };
      await assert.rejects(async () => restrictAccountCreation.run(request), { code: 'permission-denied' });
    }
  }
});

test('only verified password sign-ins on the exact roster receive teacher access', async () => {
  const teacher = event(teacherEmail);
  for (const approved of [teacher, event(judgeEmail)]) {
    assert.deepEqual(await approveTeacherSignIn.run(approved), { customClaims: { schoolTeacher: true } });
  }
  for (const denied of [
    event('student@school.example'), event(`${teacherEmail}.invalid`), event(''),
    event(teacherEmail, 'password', false), event(teacherEmail, 'google.com'), event(teacherEmail, 'emailLink'),
    { data: teacher.data, credential: { providerId: 'password' } },
    { ...teacher, eventType: 'providers/cloud.auth/eventTypes/user.beforeCreate:password' },
  ]) {
    await assert.rejects(async () => approveTeacherSignIn.run(denied), { code: 'permission-denied' });
  }
});

test('record deletion requires the current roster and a verified password teacher token', async () => {
  const token = { email: teacherEmail, email_verified: true, schoolTeacher: true, firebase: { sign_in_provider: 'password' } };
  const auth = (claims) => ({ uid: 'teacher', token: claims });
  await assert.rejects(deleteWorkspaceRecord.run({ auth: auth(token) }), { code: 'invalid-argument' });
  for (const denied of [
    undefined,
    auth({ ...token, email: 'student@school.example' }),
    auth({ ...token, email_verified: false }),
    auth({ ...token, schoolTeacher: false }),
    auth({ ...token, firebase: { sign_in_provider: 'google.com' } }),
    auth({ ...token, firebase: { sign_in_provider: 'custom' } }),
  ]) {
    await assert.rejects(deleteWorkspaceRecord.run({ auth: denied }), { code: 'permission-denied' });
  }
});

test('sign-in preserves only an already provisioned boolean organizer claim', async () => {
  const organizer = event(organizerEmail);
  organizer.data.customClaims = { workspaceOrganizer: true, unrelatedRole: true };
  assert.deepEqual(await approveTeacherSignIn.run(organizer), {
    customClaims: { schoolTeacher: true, workspaceOrganizer: true },
  });
  organizer.data.customClaims.workspaceOrganizer = 'true';
  assert.deepEqual(await approveTeacherSignIn.run(organizer), { customClaims: { schoolTeacher: true } });
});
