import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import type {
  Attempt, Exam, GradingAI, InputDocument, Rubric, RubricDraft, StoredFile,
  Submission, SubmissionUpdate, Teacher, WorkspaceRepository,
} from './types'

const rubric: RubricDraft = {
  questions: [
    { id: 'q1', label: '1', kind: 'prose', prompt: 'Explain the role of sunlight in photosynthesis.',
      modelAnswer: 'Chlorophyll absorbs light energy. Plants use it to convert water and carbon dioxide into glucose, releasing oxygen.',
      maxMarks: 4, criteria: [{ id: 'energy', description: 'Identifies light as the energy source.', maxMarks: 2 },
        { id: 'products', description: 'Explains how that energy is used to produce glucose.', maxMarks: 2 }] },
    { id: 'q2', label: '2', kind: 'prose', prompt: 'Explain two ways roots support a plant.',
      modelAnswer: 'Roots anchor plants in the soil and absorb water and mineral nutrients.',
      maxMarks: 4, criteria: [{ id: 'anchor', description: 'Explains that roots anchor the plant.', maxMarks: 2 },
        { id: 'absorb', description: 'Explains how roots absorb water and minerals.', maxMarks: 2 }] },
    { id: 'q3', label: '3', kind: 'equation', prompt: 'Write the word equation for photosynthesis.',
      modelAnswer: 'Carbon dioxide + water → glucose + oxygen, in the presence of light and chlorophyll.',
      maxMarks: 4, criteria: [{ id: 'reactants', description: 'Names both reactants.', maxMarks: 2 },
        { id: 'products', description: 'Names both products.', maxMarks: 2 }] },
  ],
  choiceGroups: [],
}

const samples = [
  ['1. The plant takes energy from sunlight.', 'It uses the energy to make glucose from water and carbon dioxide.'],
  ['2. Roots keep the plant fixed in the soil.', 'They also take in water.'],
  ['3. carbon dioxide + water', '     -> glucose + oxygen'],
]

const demoAI: GradingAI = {
  async deviceStatus() { return 'ready' },
  async prepareDevice(onProgress) { onProgress(1) },
  async generateRubric() { return { source: 'cloud', value: structuredClone(rubric), tokens: { total: 618 } } },
  async locate(route) {
    return {
      source: route,
      value: { uncertain: false, regions: samples.map((_, index) => ({
        label: String(index + 1), anchor: String(index + 1), continuation: false, readable: true,
        box: { x: 0.11, y: 0.18 + index * 0.2, width: 0.79, height: 0.13 },
      })) },
    }
  },
  async grade(route, question) {
    const lines = samples[Number(question.label) - 1] ?? samples[0]
    const partial = question.id === 'q2'
    return {
      source: route,
      value: {
        readability: 'clear', uncertain: false, transcript: lines.join(' '),
        comment: partial ? 'Good explanation of anchoring. Mention mineral uptake as well as water.' : 'The response covers the required points.',
        criteria: question.criteria.map((criterion, index) => ({
          criterionId: criterion.id, page: 1, evidence: lines[index % 2],
          marks: partial && index === 1 ? criterion.maxMarks / 2 : criterion.maxMarks,
          feedback: partial && index === 1 ? 'Include how roots absorb mineral nutrients.' : 'The answer supports this criterion.',
        })),
      },
      ...(route === 'cloud' ? { tokens: { total: 428 } } : {}),
    }
  },
}

const teacher: Teacher = { uid: 'sample', name: 'Sample Teacher', email: 'Demo workspace' }

async function makePdf(name: string, content: string[][], handwriting = false): Promise<InputDocument> {
  const doc = await PDFDocument.create()
  const page = doc.addPage([612, 792])
  const body = await doc.embedFont(handwriting ? StandardFonts.TimesRomanItalic : StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  page.drawText(handwriting ? 'BIOLOGY  /  PRACTICE ANSWER SHEET' : 'GRADEWISE  /  SAMPLE MATERIAL', { x: 70, y: 733, size: 10, font: bold, color: rgb(0.32, 0.38, 0.51) })
  if (handwriting) {
    for (let y = 665; y > 95; y -= 32) page.drawLine({ start: { x: 65, y }, end: { x: 550, y }, color: rgb(0.86, 0.9, 0.96), thickness: 0.6 })
  }
  content.forEach((lines, row) => lines.forEach((line, index) => {
    page.drawText(line.replace('→', '->'), {
      x: 70 + index * 12, y: 625 - row * 158 - index * 32, size: handwriting ? 16 : 13, font: body, color: rgb(0.09, 0.17, 0.4),
    })
  }))
  const bytes = await doc.save()
  return { name, mimeType: 'application/pdf', blob: new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }) }
}

export async function createDemoWorkspace() {
  const [question, model, paper] = await Promise.all([
    makePdf('biology-questions.pdf', rubric.questions.map(item => [item.label + '. ' + item.prompt])),
    makePdf('biology-model-answers.pdf', rubric.questions.map(item => item.modelAnswer.replace(', ', ',|').split('|'))),
    makePdf('handwritten-sample.pdf', samples, true),
  ])
  const exams = new Map<string, Exam>()
  const rubrics = new Map<string, Rubric>()
  const submissions = new Map<string, Submission>()
  const files = new Map<string, Blob>()
  const attempts = new Map<string, Map<string, Attempt>>()
  const leases = new Map<string, string>()
  const createFile = (input: InputDocument): StoredFile => {
    const path = crypto.randomUUID()
    files.set(path, input.blob)
    return { name: input.name, mimeType: input.mimeType, path, size: input.blob.size }
  }
  const getExam = (id: string) => {
    const exam = exams.get(id)
    if (!exam) throw new Error('Exam could not be found.')
    return exam
  }
  const getSubmission = (examId: string, id: string) => {
    const submission = submissions.get(id)
    if (!submission || submission.examId !== examId) throw new Error('Paper could not be found.')
    return submission
  }
  const repository: WorkspaceRepository = {
    async listExams() { return [...exams.values()].sort((a, b) => b.createdAt - a.createdAt) },
    async getExam(id) { return { ...getExam(id) } },
    async createExam(title, questionFile, modelFile) {
      const exam: Exam = { id: crypto.randomUUID(), title, createdAt: Date.now(), questionFile: createFile(questionFile), modelFile: createFile(modelFile) }
      exams.set(exam.id, exam)
      return exam
    },
    async getRubric(_examId, id) {
      const value = rubrics.get(id)
      if (!value) throw new Error('Rubric could not be found.')
      return structuredClone(value)
    },
    async approveRubric(examId, draft) {
      const approved = { ...structuredClone(draft), versionId: crypto.randomUUID(), createdAt: Date.now() }
      rubrics.set(approved.versionId, approved)
      exams.set(examId, { ...getExam(examId), rubricVersionId: approved.versionId })
      return approved
    },
    async readFile(file) {
      const blob = files.get(file.path)
      if (!blob) throw new Error('PDF could not be found.')
      return blob
    },
    async listSubmissions(examId) { return [...submissions.values()].filter(item => item.examId === examId).sort((a, b) => b.createdAt - a.createdAt) },
    async getSubmission(examId, id) { return structuredClone(getSubmission(examId, id)) },
    async createSubmission(exam, studentReference, input, pageCount) {
      if (!exam.rubricVersionId) throw new Error('Approve the rubric first.')
      const now = Date.now()
      const submission: Submission = {
        id: crypto.randomUUID(), examId: exam.id, studentReference, pageCount, rubricVersionId: exam.rubricVersionId,
        createdAt: now, updatedAt: now, paper: createFile(input), status: 'ready', masks: [], excludedPages: [],
        mappings: {}, results: {}, completedPages: [], layoutReviewPages: [],
      }
      submissions.set(submission.id, submission)
      return structuredClone(submission)
    },
    async updateSubmission(examId, id, patch: SubmissionUpdate, leaseId) {
      if (leases.get(id) !== leaseId) throw new Error('Another tab is evaluating this paper.')
      const current = getSubmission(examId, id)
      const changes = typeof patch === 'function' ? patch(structuredClone(current)) : patch
      const updated = { ...current, ...structuredClone(changes), updatedAt: Date.now() }
      submissions.set(id, updated)
      return structuredClone(updated)
    },
    async acquireLease(examId, id) {
      getSubmission(examId, id)
      if (leases.has(id)) throw new Error('This paper is already being evaluated.')
      const lease = crypto.randomUUID()
      leases.set(id, lease)
      return lease
    },
    async renewLease(_examId, id, leaseId) {
      if (leases.get(id) !== leaseId) throw new Error('Evaluation lease expired.')
    },
    async releaseLease(_examId, id, leaseId) {
      if (leases.get(id) === leaseId) leases.delete(id)
    },
    async listAttempts(examId, id) { return [...(attempts.get(id ?? examId)?.values() ?? [])] },
    async saveAttempt(examId, id, attempt, leaseId) {
      if (id && leases.get(id) !== leaseId) throw new Error('Evaluation lease expired.')
      const key = id ?? examId
      const records = attempts.get(key) ?? new Map<string, Attempt>()
      records.set(attempt.id, attempt)
      attempts.set(key, records)
    },
    async deleteSubmission(examId, id) {
      files.delete(getSubmission(examId, id).paper.path)
      attempts.delete(id)
      submissions.delete(id)
    },
    async deleteExam(id) {
      const exam = getExam(id)
      files.delete(exam.questionFile.path)
      files.delete(exam.modelFile.path)
      for (const submission of await repository.listSubmissions(id)) await repository.deleteSubmission(id, submission.id)
      exams.delete(id)
    },
  }

  const exam = await repository.createExam('Biology practice assessment', question, model)
  const approved = await repository.approveRubric(exam.id, rubric)
  await repository.createSubmission({ ...exam, rubricVersionId: approved.versionId }, 'DEMO-1024', paper, 1)
  return { repository, ai: demoAI, teacher, autoFinalize: true, sample: { question, model, paper } }
}
