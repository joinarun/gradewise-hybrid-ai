import assert from 'node:assert/strict';
import test from 'node:test';
import { approveTeacherSignIn, restrictAccountCreation } from '../index.js';

process.env.SCHOOL_ALLOWED_EMAILS = 'Teacher@school.example, colleague@school.example';

function event(email, providerId = 'google.com', emailVerified = true) {
  return { data: { email, emailVerified }, credential: { providerId } };
}

test('only a verified Google identity on the exact school roster receives access', async () => {
  const teacher = event('teacher@school.example');
  await restrictAccountCreation.run(teacher);
  assert.deepEqual(await approveTeacherSignIn.run(teacher), { customClaims: { schoolTeacher: true } });
  for (const denied of [
    event('student@school.example'), event('teacher@school.example.invalid'), event('teacher@school.example', 'password'),
    event('teacher@school.example', 'google.com', false), { data: teacher.data },
  ]) {
    await assert.rejects(async () => restrictAccountCreation.run(denied), { code: 'permission-denied' });
    await assert.rejects(async () => approveTeacherSignIn.run(denied), { code: 'permission-denied' });
  }
});
