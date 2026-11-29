import {
  collection, doc, getDocFromServer, getDocsFromServer, runTransaction, setDoc, Timestamp,
  type DocumentReference, type Firestore, type Transaction,
} from 'firebase/firestore';
import { httpsCallable, type Functions } from 'firebase/functions';
import { getBlob, ref, uploadBytes, type FirebaseStorage } from 'firebase/storage';
import type {
  Attempt, Exam, InputDocument, RecordMaintenance, Rubric, RubricDraft, StoredFile, Submission, SubmissionUpdate,
  WorkspaceRepository,
} from './types';

const PDF = 'application/pdf';
const DOC = 'application/msword';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MAX_EXAM_BYTES = 12 * 1024 * 1024;
const MAX_PAPER_BYTES = 30 * 1024 * 1024;
const LEASE_DURATION_MS = 5 * 60 * 1000;
const UPLOAD_WINDOW_MS = 10 * 60 * 1000;

type Lifecycle = 'active' | RecordMaintenance;
interface RecordMetadata {
  lifecycle: Lifecycle;
  uploadExpiresAt?: Timestamp | null;
}
interface Lease {
  id: string;
  expiresAt: Timestamp;
}
type ExamRecord = Exam & RecordMetadata;
type SubmissionRecord = Submission & RecordMetadata & { lease?: Lease | null };

function makeFile(input: InputDocument, path: string, acceptWord = false): StoredFile {
  if (input.mimeType !== PDF && !(acceptWord && (input.mimeType === DOC || input.mimeType === DOCX))) {
    throw new Error(acceptWord ? 'Choose a PDF, DOC, or DOCX file.' : 'Choose a PDF file.');
  }
  if (input.blob.size === 0 || input.blob.size > (acceptWord ? MAX_EXAM_BYTES : MAX_PAPER_BYTES)) {
    throw new Error(`Choose a nonempty file up to ${acceptWord ? '12' : '30'} MiB.`);
  }
  return { name: input.name.slice(0, 250), mimeType: input.mimeType, path, size: input.blob.size };
}

function requireActive<T extends RecordMetadata>(value: T | undefined): T {
  if (!value || value.lifecycle !== 'active') {
    throw new Error('This record is unavailable. If an upload or deletion was interrupted, retry Delete.');
  }
  return value;
}

function hasLiveLease(lease: Lease | null | undefined): lease is Lease {
  return Boolean(lease && lease.expiresAt.toMillis() > Date.now());
}

function verifyLease(record: SubmissionRecord, leaseId?: string): void {
  const lease = record.lease;
  if (leaseId) {
    if (!hasLiveLease(lease) || lease.id !== leaseId) {
      throw new Error('This evaluation session expired. Reopen the submission to resume grading.');
    }
    return;
  }
  if (hasLiveLease(lease)) throw new Error('This submission is being evaluated in another session.');
}

function publicExam(record: ExamRecord): Exam {
  const { lifecycle, uploadExpiresAt: _uploadExpiresAt, ...exam } = record;
  return lifecycle === 'active' ? exam : { ...exam, maintenance: lifecycle };
}

function publicSubmission(record: SubmissionRecord): Submission {
  const { lifecycle, uploadExpiresAt: _uploadExpiresAt, lease: _lease, ...submission } = record;
  return lifecycle === 'active' ? submission : { ...submission, maintenance: lifecycle };
}

export class FirebaseWorkspaceRepository implements WorkspaceRepository {
  private readonly deleteRecords;

  constructor(
    private readonly db: Firestore,
    private readonly storage: FirebaseStorage,
    functions: Functions,
    private readonly getTeacherUid: () => string,
  ) {
    this.deleteRecords = httpsCallable<{ examId: string; submissionId?: string }, { deleted: true }>(
      functions, 'deleteWorkspaceRecord', { timeout: 180_000 },
    );
  }

  private examCollection(uid: string) {
    return collection(this.db, 'teachers', uid, 'exams');
  }

  private examRef(uid: string, examId: string) {
    return doc(this.examCollection(uid), examId);
  }

  private submissionRef(exam: DocumentReference, submissionId: string) {
    return doc(collection(exam, 'submissions'), submissionId);
  }

  private async upload(file: StoredFile, input: InputDocument): Promise<void> {
    await uploadBytes(ref(this.storage, file.path), input.blob, { contentType: file.mimeType });
  }

  private async completeUpload(record: DocumentReference): Promise<void> {
    await runTransaction(this.db, async (transaction) => {
      const snapshot = await transaction.get(record);
      if (snapshot.data()?.lifecycle !== 'uploading') throw new Error('This upload was closed.');
      transaction.update(record, { lifecycle: 'active', uploadExpiresAt: null });
    });
  }

  private async cleanFailedUpload(record: DocumentReference, examId: string, submissionId?: string): Promise<void> {
    try {
      const needsCleanup = await runTransaction(this.db, async (transaction) => {
        const snapshot = await transaction.get(record);
        const lifecycle = snapshot.data()?.lifecycle;
        if (lifecycle === 'uploading') {
          transaction.update(record, { lifecycle: 'upload_failed', uploadExpiresAt: null });
        }
        return lifecycle === 'uploading' || lifecycle === 'upload_failed';
      });
      if (needsCleanup && record.path.startsWith(`teachers/${this.getTeacherUid()}/exams/`)) {
        await this.deleteRecords({ examId, ...(submissionId ? { submissionId } : {}) });
      }
    } catch {
      // The record remains visible to its owner, who can retry deletion.
    }
  }

  async listExams(): Promise<Exam[]> {
    const snapshot = await getDocsFromServer(this.examCollection(this.getTeacherUid()));
    return snapshot.docs.map((item) => item.data() as ExamRecord)
      .filter((item) => item.title)
      .map(publicExam).sort((left, right) => right.createdAt - left.createdAt);
  }

  async getExam(examId: string): Promise<Exam> {
    const snapshot = await getDocFromServer(this.examRef(this.getTeacherUid(), examId));
    const exam = snapshot.data() as ExamRecord | undefined;
    if (!exam?.title) throw new Error('This exam could not be found.');
    return publicExam(exam);
  }

  async createExam(title: string, question: InputDocument, model: InputDocument): Promise<Exam> {
    const uid = this.getTeacherUid();
    const record = doc(this.examCollection(uid));
    const exam: Exam = {
      id: record.id,
      title: title.trim(),
      createdAt: Date.now(),
      questionFile: makeFile(question, `${record.path}/question`, true),
      modelFile: makeFile(model, `${record.path}/model`, true),
    };
    if (!exam.title || exam.title.length > 200) throw new Error('Enter an exam name up to 200 characters.');
    if (exam.questionFile.size + exam.modelFile.size > MAX_EXAM_BYTES) {
      throw new Error('The question and model answer files can be up to 12 MiB combined.');
    }
    await setDoc(record, {
      ...exam, lifecycle: 'uploading', uploadExpiresAt: Timestamp.fromMillis(Date.now() + UPLOAD_WINDOW_MS),
    });
    try {
      const uploads = await Promise.allSettled([this.upload(exam.questionFile, question), this.upload(exam.modelFile, model)]);
      const failure = uploads.find((upload) => upload.status === 'rejected');
      if (failure) throw failure.reason;
      await this.completeUpload(record);
      return exam;
    } catch (error) {
      await this.cleanFailedUpload(record, record.id);
      throw error;
    }
  }

  async getRubric(examId: string, versionId: string): Promise<Rubric> {
    const exam = this.examRef(this.getTeacherUid(), examId);
    const snapshot = await getDocFromServer(doc(collection(exam, 'rubrics'), versionId));
    if (!snapshot.exists()) throw new Error('The approved rubric is missing.');
    return snapshot.data() as Rubric;
  }

  async approveRubric(examId: string, draft: RubricDraft): Promise<Rubric> {
    const exam = this.examRef(this.getTeacherUid(), examId);
    const reference = doc(collection(exam, 'rubrics'));
    const rubric: Rubric = { questions: draft.questions, choiceGroups: draft.choiceGroups, versionId: reference.id, createdAt: Date.now() };
    await runTransaction(this.db, async (transaction) => {
      this.checkExam(await transaction.get(exam));
      transaction.set(reference, rubric);
      transaction.update(exam, { rubricVersionId: rubric.versionId });
    });
    return rubric;
  }

  async readFile(file: StoredFile): Promise<Blob> {
    const uid = this.getTeacherUid();
    if (!file.path.startsWith(`teachers/${uid}/exams/`)) throw new Error('This file is outside your workspace.');
    const blob = await getBlob(ref(this.storage, file.path), MAX_PAPER_BYTES);
    if (blob.size !== file.size) throw new Error('The stored file is incomplete.');
    return blob;
  }

  async listSubmissions(examId: string): Promise<Submission[]> {
    const exam = this.examRef(this.getTeacherUid(), examId);
    const snapshot = await getDocsFromServer(collection(exam, 'submissions'));
    return snapshot.docs.map((item) => item.data() as SubmissionRecord)
      .filter((item) => item.paper)
      .map(publicSubmission).sort((left, right) => right.createdAt - left.createdAt);
  }

  async getSubmission(examId: string, submissionId: string): Promise<Submission> {
    const exam = this.examRef(this.getTeacherUid(), examId);
    const snapshot = await getDocFromServer(this.submissionRef(exam, submissionId));
    const submission = snapshot.data() as SubmissionRecord | undefined;
    if (!submission?.paper) throw new Error('This submission could not be found.');
    return publicSubmission(submission);
  }

  async createSubmission(exam: Exam, studentReference: string, paper: InputDocument, pageCount: number): Promise<Submission> {
    const uid = this.getTeacherUid();
    const examReference = this.examRef(uid, exam.id);
    const reference = doc(collection(examReference, 'submissions'));
    if (!exam.rubricVersionId) throw new Error('Approve a rubric before uploading submissions.');
    const identifier = studentReference.trim();
    if (!identifier || identifier.length > 120) throw new Error('Enter a student reference up to 120 characters.');
    if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > 30) throw new Error('Choose a PDF with 1–30 pages.');
    const now = Date.now();
    const submission: Submission = {
      id: reference.id,
      examId: exam.id,
      studentReference: identifier,
      createdAt: now,
      paper: makeFile(paper, `${reference.path}/paper`),
      rubricVersionId: exam.rubricVersionId,
      pageCount,
      status: 'ready',
      mappings: {},
      results: {},
      completedPages: [],
      layoutReviewPages: [],
      masks: [],
      excludedPages: [],
      updatedAt: now,
    };
    await runTransaction(this.db, async (transaction) => {
      const examRecord = this.checkExam(await transaction.get(examReference));
      if (examRecord.rubricVersionId !== submission.rubricVersionId) {
        throw new Error('The approved rubric changed. Reopen the exam before uploading.');
      }
      transaction.set(reference, {
        ...submission, lifecycle: 'uploading', uploadExpiresAt: Timestamp.fromMillis(Date.now() + UPLOAD_WINDOW_MS),
      });
    });
    try {
      await this.upload(submission.paper, paper);
      await this.completeUpload(reference);
      return submission;
    } catch (error) {
      await this.cleanFailedUpload(reference, exam.id, reference.id);
      throw error;
    }
  }

  private checkExam(snapshot: { data: () => unknown }): ExamRecord {
    return requireActive(snapshot.data() as ExamRecord | undefined);
  }

  private async withSubmission<T>(
    examId: string,
    submissionId: string,
    perform: (transaction: Transaction, reference: DocumentReference, record: SubmissionRecord) => T,
  ): Promise<T> {
    const exam = this.examRef(this.getTeacherUid(), examId);
    const reference = this.submissionRef(exam, submissionId);
    return runTransaction(this.db, async (transaction) => {
      const examSnapshot = await transaction.get(exam);
      this.checkExam(examSnapshot);
      const snapshot = await transaction.get(reference);
      return perform(transaction, reference, requireActive(snapshot.data() as SubmissionRecord | undefined));
    });
  }

  async updateSubmission(examId: string, submissionId: string, patch: SubmissionUpdate, leaseId?: string): Promise<Submission> {
    return this.withSubmission(examId, submissionId, (transaction, reference, record) => {
      verifyLease(record, leaseId);
      const changes = typeof patch === 'function' ? patch(publicSubmission(record)) : patch;
      const updates = { ...changes, updatedAt: Date.now() };
      transaction.update(reference, updates);
      return publicSubmission({ ...record, ...updates });
    });
  }

  async acquireLease(examId: string, submissionId: string): Promise<string> {
    const id = crypto.randomUUID();
    return this.withSubmission(examId, submissionId, (transaction, reference, record) => {
      verifyLease(record);
      if (record.status === 'finalized') throw new Error('This submission is finalized.');
      transaction.update(reference, { lease: { id, expiresAt: Timestamp.fromMillis(Date.now() + LEASE_DURATION_MS) } });
      return id;
    });
  }

  async renewLease(examId: string, submissionId: string, leaseId: string): Promise<void> {
    return this.withSubmission(examId, submissionId, (transaction, reference, record) => {
      verifyLease(record, leaseId);
      transaction.update(reference, { lease: { id: leaseId, expiresAt: Timestamp.fromMillis(Date.now() + LEASE_DURATION_MS) } });
    });
  }

  async releaseLease(examId: string, submissionId: string, leaseId: string): Promise<void> {
    const reference = this.submissionRef(this.examRef(this.getTeacherUid(), examId), submissionId);
    await runTransaction(this.db, async (transaction) => {
      const record = (await transaction.get(reference)).data() as SubmissionRecord | undefined;
      if (record?.lifecycle === 'active' && record.lease?.id === leaseId) {
        transaction.update(reference, { lease: null });
      }
    });
  }

  async listAttempts(examId: string, submissionId?: string): Promise<Attempt[]> {
    const exam = this.examRef(this.getTeacherUid(), examId);
    const target = submissionId ? this.submissionRef(exam, submissionId) : exam;
    const snapshot = await getDocsFromServer(collection(target, 'attempts'));
    return snapshot.docs.map((item) => item.data() as Attempt).sort((left, right) => left.createdAt - right.createdAt);
  }

  async saveAttempt(examId: string, submissionId: string | undefined, attempt: Attempt, leaseId?: string): Promise<void> {
    const exam = this.examRef(this.getTeacherUid(), examId);
    const target = submissionId ? this.submissionRef(exam, submissionId) : exam;
    const reference = doc(collection(target, 'attempts'), attempt.id);
    await runTransaction(this.db, async (transaction) => {
      this.checkExam(await transaction.get(exam));
      if (submissionId) {
        const record = requireActive((await transaction.get(target)).data() as SubmissionRecord | undefined);
        verifyLease(record, leaseId);
      }
      const previous = (await transaction.get(reference)).data() as Attempt | undefined;
      if (previous && (previous.status !== 'started' || attempt.status === 'started')) return;
      transaction.set(reference, attempt);
    });
  }

  async deleteSubmission(examId: string, submissionId: string): Promise<void> {
    this.getTeacherUid();
    await this.deleteRecords({ examId, submissionId });
  }

  async deleteExam(examId: string): Promise<void> {
    this.getTeacherUid();
    await this.deleteRecords({ examId });
  }
}
