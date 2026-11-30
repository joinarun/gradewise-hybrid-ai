import { initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions';
import { defineString } from 'firebase-functions/params';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { beforeUserCreated, beforeUserSignedIn } from 'firebase-functions/v2/identity';

export { getWorkspaceActivity } from './activity.js';

initializeApp();

const allowedEmails = defineString('SCHOOL_ALLOWED_EMAILS', {
  description: 'Comma-separated verified workspace email addresses allowed to sign in',
});
const authServiceAccount = defineString('TEACHER_AUTH_SERVICE_ACCOUNT', {
  description: 'Service account email for the teacher authentication functions',
});
const deletionServiceAccount = defineString('WORKSPACE_DELETION_SERVICE_ACCOUNT', {
  description: 'Service account email for the workspace deletion function',
});
const REGION = 'us-central1';
const PASSWORD_SIGN_IN_EVENT = 'providers/cloud.auth/eventTypes/user.beforeSignIn:password';

function onRoster(email) {
  return typeof email === 'string' && email.length > 0 && allowedEmails.value()
    .split(',')
    .some((address) => address.trim().toLowerCase() === email.toLowerCase());
}

const authFunctionOptions = { region: REGION, serviceAccount: authServiceAccount };

export const restrictAccountCreation = beforeUserCreated(authFunctionOptions, () => {
  throw new HttpsError('permission-denied', 'Ask your workspace administrator to create your account.');
});

export const approveTeacherSignIn = beforeUserSignedIn(authFunctionOptions, (event) => {
  if (event.eventType !== PASSWORD_SIGN_IN_EVENT || event.data?.emailVerified !== true || !onRoster(event.data.email)) {
    throw new HttpsError('permission-denied', 'Sign in with your approved workspace email and password.');
  }
  const customClaims = { schoolTeacher: true };
  if (event.data.customClaims?.workspaceOrganizer === true) customClaims.workspaceOrganizer = true;
  logger.info('GradeWise password sign-in approved', { event: 'gradewise_password_sign_in' });
  return { customClaims };
});

function requireCallableTeacher(auth) {
  if (!auth || auth.token.schoolTeacher !== true || auth.token.email_verified !== true
      || auth.token.firebase?.sign_in_provider !== 'password' || !onRoster(auth.token.email)) {
    throw new HttpsError('permission-denied', 'Sign in with your approved workspace email and password.');
  }
  return auth.uid;
}

function validId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
}

async function lockForDeletion(db, exam, submissionId) {
  const target = submissionId ? exam.collection('submissions').doc(submissionId) : exam;
  await db.runTransaction(async (transaction) => {
    const examRecord = (await transaction.get(exam)).data();
    if (submissionId && examRecord?.lifecycle === 'deleting') {
      throw new HttpsError('failed-precondition', 'Retry deleting the exam to remove its submissions.');
    }
    const record = submissionId ? (await transaction.get(target)).data() : examRecord;
    const now = Timestamp.now();
    if (record?.lifecycle === 'uploading' && record.uploadExpiresAt?.toMillis() > now.toMillis()) {
      throw new HttpsError('failed-precondition', 'Wait for the upload to finish before deleting this record.');
    }
    if (!submissionId) {
      const uploads = exam.collection('submissions').where('uploadExpiresAt', '>', now).limit(1);
      if (!(await transaction.get(uploads)).empty) {
        throw new HttpsError('failed-precondition', 'Wait for the submission upload to finish before deleting the exam.');
      }
    }
    transaction.set(target, { lifecycle: 'deleting', uploadExpiresAt: null }, { merge: true });
  });
  return target;
}

export const deleteWorkspaceRecord = onCall({
  region: REGION, enforceAppCheck: true, timeoutSeconds: 150, serviceAccount: deletionServiceAccount,
}, async ({ auth, data }) => {
  const uid = requireCallableTeacher(auth);
  const { examId, submissionId } = data ?? {};
  if (!validId(examId) || (submissionId !== undefined && !validId(submissionId))) {
    throw new HttpsError('invalid-argument', 'Choose a valid exam or submission.');
  }

  const db = getFirestore();
  const exam = db.collection('teachers').doc(uid).collection('exams').doc(examId);
  const target = await lockForDeletion(db, exam, submissionId);
  try {
    const [files] = await getStorage().bucket().getFiles({ prefix: `${target.path}/` });
    for (let offset = 0; offset < files.length; offset += 25) {
      const batch = files.slice(offset, offset + 25);
      const deletions = await Promise.allSettled(batch.map((file) => file.delete({ ignoreNotFound: true })));
      if (deletions.some((deletion) => deletion.status === 'rejected')) {
        throw new Error('Incomplete Storage deletion');
      }
    }
    const collections = await target.listCollections();
    for (const collection of collections) await db.recursiveDelete(collection);
    // Keep the deletion marker until all child records and objects are gone so cleanup remains retryable.
    await target.delete();
    return { deleted: true };
  } catch {
    throw new HttpsError('unavailable', 'Deletion was interrupted. Retry Delete to finish it.');
  }
});
