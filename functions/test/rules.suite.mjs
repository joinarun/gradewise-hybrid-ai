import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, runTransaction, setDoc, Timestamp, updateDoc } from 'firebase/firestore';
import { getBytes, ref, uploadBytes } from 'firebase/storage';

const projectId = 'demo-gradewise';
const filename = 'teachers/teacher-1/exams/exam-1';
const studentPath = `${filename}/submissions/paper-1`;
const verifiedPassword = { schoolTeacher: true, email_verified: true, firebase: { sign_in_provider: 'password' } };
const otherProvider = (signInProvider) => ({ ...verifiedPassword, firebase: { sign_in_provider: signInProvider } });
const wordMime = 'application/msword';
const pdfMime = 'application/pdf';
const binary = new Uint8Array([37, 80, 68, 70]);
const file = (path, mimeType = pdfMime, size = binary.length) => ({ name: 'test.pdf', mimeType, path, size });
let environment;

before(async () => {
  environment = await initializeTestEnvironment({
    projectId,
    firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') },
    storage: { rules: readFileSync(new URL('../../storage.rules', import.meta.url), 'utf8') },
  });
});
after(async () => { await environment?.cleanup(); });
beforeEach(async () => {
  await environment.clearFirestore();
  await environment.clearStorage();
});

function context(uid = 'teacher-1', claims = verifiedPassword) {
  return environment.authenticatedContext(uid, claims);
}

function newExam() {
  return {
    id: 'exam-1', title: 'Biology', createdAt: Date.now(),
    questionFile: file(`${filename}/question`, wordMime), modelFile: file(`${filename}/model`),
    lifecycle: 'uploading', uploadExpiresAt: Timestamp.fromMillis(Date.now() + 600_000),
  };
}

function submission() {
  return {
    id: 'paper-1', examId: 'exam-1', studentReference: 'S1', createdAt: Date.now(), updatedAt: Date.now(),
    rubricVersionId: 'r1', paper: file(`${studentPath}/paper`), pageCount: 1, status: 'ready',
    mappings: {}, results: {}, completedPages: [], layoutReviewPages: [], masks: [], excludedPages: [],
    lifecycle: 'uploading', uploadExpiresAt: Timestamp.fromMillis(Date.now() + 600_000),
  };
}

async function seedActiveExam() {
  await environment.withSecurityRulesDisabled(async (admin) => {
    await setDoc(doc(admin.firestore(), filename), { ...newExam(), lifecycle: 'active', uploadExpiresAt: null, rubricVersionId: 'r1' });
  });
}

test('school claims, verified password sign-in, and record ownership protect metadata', async () => {
  await seedActiveExam();
  await assertSucceeds(getDoc(doc(context().firestore(), filename)));
  await assertFails(getDoc(doc(context('teacher-2').firestore(), filename)));
  await assertFails(getDocs(collection(context('teacher-2').firestore(), 'teachers/teacher-1/exams')));
  await assertFails(getDoc(doc(context('teacher-1', { ...verifiedPassword, schoolTeacher: false }).firestore(), filename)));
  await assertFails(getDoc(doc(context('teacher-1', { ...verifiedPassword, email_verified: false }).firestore(), filename)));
  for (const provider of ['google.com', 'anonymous', 'custom']) {
    await assertFails(getDoc(doc(context('teacher-1', otherProvider(provider)).firestore(), filename)));
  }
  await assertFails(getDoc(doc(environment.unauthenticatedContext().firestore(), filename)));
});

test('only declared, owner-scoped and immutable files may be uploaded or read', async () => {
  const owner = context();
  const db = owner.firestore();
  const store = owner.storage();
  const question = ref(store, `${filename}/question`);
  const exam = doc(db, filename);
  await assertFails(uploadBytes(question, binary, { contentType: wordMime }));
  await assertFails(setDoc(exam, { ...newExam(), questionFile: file(`${filename}/question`, wordMime, 12 * 1024 * 1024) }));
  await assertSucceeds(setDoc(exam, newExam()));
  await assertFails(uploadBytes(question, binary, { contentType: pdfMime }));
  await assertFails(uploadBytes(ref(context('teacher-2').storage(), question.fullPath), binary, { contentType: wordMime }));
  await assertFails(uploadBytes(ref(context('teacher-1', otherProvider('google.com')).storage(), question.fullPath), binary, { contentType: wordMime }));
  await assertSucceeds(uploadBytes(question, binary, { contentType: wordMime }));
  await assertFails(getBytes(question));
  await assertSucceeds(updateDoc(exam, { lifecycle: 'active', uploadExpiresAt: null }));
  const bytes = await assertSucceeds(getBytes(question));
  assert.equal(bytes.byteLength, binary.length);
  await assertFails(getBytes(ref(context('teacher-2').storage(), question.fullPath)));
  await assertFails(getBytes(ref(context('teacher-1', {}).storage(), question.fullPath)));
  await assertFails(getBytes(ref(context('teacher-1', { ...verifiedPassword, email_verified: false }).storage(), question.fullPath)));
  for (const provider of ['google.com', 'anonymous', 'custom']) {
    await assertFails(getBytes(ref(context('teacher-1', otherProvider(provider)).storage(), question.fullPath)));
  }
  await assertFails(uploadBytes(question, binary, { contentType: wordMime }));
});

test('an approved rubric version and the submission rubric snapshot stay immutable', async () => {
  const db = context().firestore();
  const exam = doc(db, filename);
  const rubric = doc(db, `${filename}/rubrics/r1`);
  await assertSucceeds(setDoc(exam, newExam()));
  await assertSucceeds(updateDoc(exam, { lifecycle: 'active', uploadExpiresAt: null }));
  const draft = { versionId: 'r1', createdAt: Date.now(), questions: [{}], choiceGroups: [] };
  await assertFails(setDoc(rubric, draft));
  await assertSucceeds(runTransaction(db, async (transaction) => {
    transaction.set(rubric, draft);
    transaction.update(exam, { rubricVersionId: 'r1' });
  }));
  await assertFails(updateDoc(rubric, { questions: [{ label: 'Changed' }] }));
  const paper = doc(db, studentPath);
  await assertFails(setDoc(paper, { ...submission(), pageCount: 31 }));
  await assertSucceeds(setDoc(paper, submission()));
  await assertSucceeds(updateDoc(paper, { lifecycle: 'active', uploadExpiresAt: null }));
  await assertFails(updateDoc(paper, { rubricVersionId: 'r2' }));
  await assertSucceeds(updateDoc(paper, {
    mappings: { Q1: { status: 'mapped', regions: [], confirmed: true, requiresCloud: false } },
    layoutReviewPages: [1], updatedAt: Date.now(),
  }));
});

test('model attempts can finish once and deletion blocks new writes', async () => {
  await seedActiveExam();
  const db = context().firestore();
  const paper = doc(db, studentPath);
  await setDoc(paper, submission());
  await updateDoc(paper, { lifecycle: 'active', uploadExpiresAt: null });
  const attempt = doc(db, `${studentPath}/attempts/attempt-1`);
  await assertSucceeds(setDoc(attempt, { id: 'attempt-1', stage: 'grading', route: 'device', status: 'started', createdAt: Date.now() }));
  await assertFails(updateDoc(attempt, { route: 'cloud', status: 'accepted' }));
  await assertSucceeds(updateDoc(attempt, { status: 'accepted', source: 'device' }));
  await assertFails(updateDoc(attempt, { status: 'failed' }));
  await environment.withSecurityRulesDisabled(async (admin) => {
    await updateDoc(doc(admin.firestore(), filename), { lifecycle: 'deleting' });
  });
  await assertFails(updateDoc(paper, { status: 'grading' }));
  await assertFails(getBytes(ref(context().storage(), `${studentPath}/paper`)));
});

test('a live grading lease cannot be replaced by another evaluator', async () => {
  await seedActiveExam();
  const paper = doc(context().firestore(), studentPath);
  await setDoc(paper, submission());
  await updateDoc(paper, { lifecycle: 'active', uploadExpiresAt: null });
  const lease = { id: 'tab-1', expiresAt: Timestamp.fromMillis(Date.now() + 300_000) };
  await assertSucceeds(updateDoc(paper, { lease }));
  await assertFails(updateDoc(paper, { lease: { ...lease, id: 'tab-2' } }));
  await assertSucceeds(updateDoc(paper, { lease: { ...lease, expiresAt: Timestamp.fromMillis(Date.now() + 300_000) } }));
  await assertSucceeds(updateDoc(paper, { lease: null }));
  await assertSucceeds(updateDoc(paper, { lease: { ...lease, id: 'tab-2' } }));
});

test('a deletion retry removes the owned paper, its metadata, and nested attempts', async () => {
  const bucketName = `${projectId}.appspot.com`;
  assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? '', /^(127\.0\.0\.1|localhost):/);
  assert.match(process.env.FIREBASE_STORAGE_EMULATOR_HOST ?? '', /^(127\.0\.0\.1|localhost):/);
  process.env.FIREBASE_CONFIG = JSON.stringify({ projectId, storageBucket: bucketName });
  process.env.SCHOOL_ALLOWED_EMAILS = 'one@school.example,two@school.example';
  const { deleteWorkspaceRecord } = await import('../index.js');
  const { getFirestore } = await import('firebase-admin/firestore');
  const { getStorage } = await import('firebase-admin/storage');
  const admin = getFirestore();
  const bucket = getStorage().bucket();
  await seedActiveExam();
  const owner = context();
  const paper = doc(owner.firestore(), studentPath);
  const object = ref(owner.storage(`gs://${bucketName}`), `${studentPath}/paper`);
  await setDoc(paper, submission());
  await uploadBytes(object, binary, { contentType: pdfMime });
  await updateDoc(paper, { lifecycle: 'active', uploadExpiresAt: null });
  const attemptPath = `${studentPath}/attempts/attempt-1`;
  await setDoc(doc(owner.firestore(), attemptPath), { id: 'attempt-1', stage: 'grading', route: 'device', status: 'started', createdAt: Date.now() });
  const data = { examId: 'exam-1', submissionId: 'paper-1' };
  await deleteWorkspaceRecord.run({ auth: { uid: 'teacher-2', token: { ...verifiedPassword, email: 'two@school.example' } }, data });
  assert.equal((await admin.doc(studentPath).get()).exists, true);
  assert.equal((await bucket.file(object.fullPath).exists())[0], true);
  await admin.doc(studentPath).update({ lifecycle: 'deleting', uploadExpiresAt: null });
  const request = { auth: { uid: 'teacher-1', token: { ...verifiedPassword, email: 'one@school.example' } }, data };
  await deleteWorkspaceRecord.run(request);
  await deleteWorkspaceRecord.run(request);
  assert.equal((await admin.doc(studentPath).get()).exists, false);
  assert.equal((await admin.doc(attemptPath).get()).exists, false);
  assert.equal((await bucket.file(object.fullPath).exists())[0], false);
  assert.equal((await admin.doc(filename).get()).exists, true);
  await admin.terminate();
});
