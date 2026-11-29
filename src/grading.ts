import type {
  AIResponse, AIRoute, AnswerMapping, Attempt, GradeDraft, GradingAI,
  ImageInput, InputDocument, QuestionResult, Rubric, RubricDraft,
  RubricQuestion, Submission, SubmissionStatus, Teacher, TokenUsage, WorkspaceRepository,
} from './types'
import type { AnswerPaper, CorrectedReport } from './documents'
import { questionKey, validateLayout } from './layout'
export { validBox, validateLayout } from './layout'

const questionKinds = new Set(['prose', 'equation', 'diagram', 'other'])
const decimalMarks = (marks: number) => Number.isFinite(marks) && Math.abs(marks * 100 - Math.round(marks * 100)) < 1e-7
const sumMarks = (marks: number[]) => marks.reduce((total, mark) => total + Math.round(mark * 100), 0) / 100
const validId = (value: string) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(value) && !Object.hasOwn(Object.prototype, value)
const hasText = (value: string, limit: number) => typeof value === 'string' && value.trim().length > 0 && value.length <= limit
const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

export function rubricIssues(draft: RubricDraft): string[] {
  if (!draft || !Array.isArray(draft.questions) || draft.questions.length < 1 || draft.questions.length > 60) {
    return ['Include between 1 and 60 questions or subparts.']
  }
  const issues: string[] = []
  const ids = new Set<string>()
  const labels = new Set<string>()
  for (const [index, question] of draft.questions.entries()) {
    const label = question?.label || 'Question ' + (index + 1)
    if (!question || !validId(question.id) || ids.has(question.id) || !hasText(question.label, 48) ||
        !questionKey(question.label) || labels.has(questionKey(question.label))) {
      issues.push(label + ' needs a unique label and ID.')
      continue
    }
    ids.add(question.id)
    labels.add(questionKey(question.label))
    if (!hasText(question.prompt, 2400) || !hasText(question.modelAnswer, 5000) || !questionKinds.has(question.kind) ||
        /\[verify from source\]/i.test(question.prompt) || /\[verify from source\]/i.test(question.modelAnswer)) {
      issues.push(label + ' needs a question, model answer, and answer type.')
    }
    if (!decimalMarks(question.maxMarks) || question.maxMarks <= 0 || question.maxMarks > 1000 ||
        !Array.isArray(question.criteria) || question.criteria.length < 1 || question.criteria.length > 12) {
      issues.push(label + ' needs a positive maximum and 1 to 12 criteria.')
      continue
    }
    const criterionIds = new Set<string>()
    if (question.criteria.some(criterion => {
      if (!criterion || !validId(criterion.id) || criterionIds.has(criterion.id) ||
          !hasText(criterion.description, 900) || !decimalMarks(criterion.maxMarks) || criterion.maxMarks <= 0) return true
      criterionIds.add(criterion.id)
      return false
    }) || sumMarks(question.criteria.map(criterion => criterion.maxMarks)) !== question.maxMarks) {
      issues.push(label + ' needs valid criteria whose marks add up to its maximum.')
    }
  }
  if (!Array.isArray(draft.choiceGroups)) return [...issues, 'Review the exam choice rules.']
  const grouped = new Set<string>()
  const groupIds = new Set<string>()
  for (const group of draft.choiceGroups) {
    if (!group || !validId(group.id) || groupIds.has(group.id) || !hasText(group.instruction, 600) ||
        !Array.isArray(group.questionIds) || !Number.isInteger(group.requiredCount) ||
        group.requiredCount < 1 || group.requiredCount >= group.questionIds.length ||
        group.questionIds.some(id => {
          if (!ids.has(id) || grouped.has(id)) return true
          grouped.add(id)
          return false
        })) {
      issues.push('Each choice rule needs distinct questions, an instruction, and a valid required count.')
    } else {
      groupIds.add(group.id)
      const members = draft.questions.filter(question => group.questionIds.includes(question.id))
      if (members.some(question => question.maxMarks !== members[0]?.maxMarks)) {
        issues.push('Questions in one choice group must have the same maximum marks.')
      }
    }
  }
  return issues
}

export function validateGrade(value: GradeDraft, question: RubricQuestion, pages: number[]): string | null {
  if (!value || value.readability !== 'clear' || value.uncertain !== false || !hasText(value.transcript, 12000) || /\[(?:illegible|unreadable)\]/i.test(value.transcript)) {
    return 'The answer could not be read with enough certainty.'
  }
  if (!Array.isArray(value.criteria) || value.criteria.length !== question.criteria.length || !hasText(value.comment, 1000)) {
    return 'The grading response did not cover the approved criteria.'
  }
  const transcript = ' ' + normalize(value.transcript) + ' '
  const seen = new Set<string>()
  for (const grade of value.criteria) {
    const criterion = question.criteria.find(item => item.id === grade?.criterionId)
    if (!criterion || seen.has(criterion.id) || !decimalMarks(grade.marks) ||
        grade.marks < 0 || grade.marks > criterion.maxMarks || !pages.includes(grade.page) ||
        !hasText(grade.feedback, 600) || !hasText(grade.evidence, 400)) {
      return 'A criterion had invalid marks or lacked a valid page reference.'
    }
    const quote = normalize(grade.evidence)
    if (!quote || !transcript.includes(' ' + quote + ' ')) return 'A criterion quote could not be matched to the transcription.'
    seen.add(criterion.id)
  }
  return null
}

export function questionMarks(result?: QuestionResult): number {
  return sumMarks(result?.criteria.map(criterion => criterion.marks) ?? [])
}

export function paperProgress(rubric: Rubric, submission: Submission) {
  const grouped = new Set(rubric.choiceGroups.flatMap(group => group.questionIds))
  const required = rubric.questions.filter(question => !grouped.has(question.id))
  const included = [...required.map(question => question.id)]
  let maximum = sumMarks(required.map(question => question.maxMarks))
  let choicePending = false
  for (const group of rubric.choiceGroups) {
    const members = rubric.questions.filter(question => group.questionIds.includes(question.id))
    const choices = members.filter(question => submission.mappings[question.id]?.status !== 'excluded')
    if (choices.length !== group.requiredCount) choicePending = true
    else included.push(...choices.map(question => question.id))
    maximum = sumMarks([maximum, ...Array(group.requiredCount).fill(members[0]?.maxMarks ?? 0)])
  }
  const resolved = included.filter(id => submission.results[id])
  const total = sumMarks(resolved.map(id => questionMarks(submission.results[id])))
  const complete = !choicePending && resolved.length === included.length &&
    (submission.layoutReviewPages ?? []).length === 0 &&
    new Set([...submission.completedPages, ...submission.excludedPages]).size === submission.pageCount
  return { maximum, total, complete, included, resolved, choicePending }
}

export function resolveStatus(rubric: Rubric, submission: Submission, automatic: boolean): SubmissionStatus {
  if (!paperProgress(rubric, submission).complete) return 'needs_review'
  return automatic || submission.status === 'finalized' ? 'finalized' : 'needs_approval'
}

export function buildCorrectedReport(examTitle: string, rubric: Rubric, submission: Submission): CorrectedReport {
  const progress = paperProgress(rubric, submission)
  if (!progress.complete || submission.status !== 'finalized') throw new Error('Finalize this paper before downloading its corrected PDF.')
  const met: string[] = []
  const missing: { text: string; gap: number }[] = []
  const questions = rubric.questions.filter(question => progress.included.includes(question.id)).map(question => {
    const result = submission.results[question.id]
    const criteria = question.criteria.map(criterion => {
      const grade = result.criteria.find(candidate => candidate.criterionId === criterion.id)!
      if (grade.marks === criterion.maxMarks) met.push(question.label + ' · ' + criterion.description)
      else missing.push({ text: question.label + ' · ' + grade.feedback, gap: criterion.maxMarks - grade.marks })
      return { description: criterion.description, marks: grade.marks, maxMarks: criterion.maxMarks, feedback: grade.feedback }
    })
    return {
      label: question.label, marks: questionMarks(result), maxMarks: question.maxMarks, comment: result.comment,
      pages: [...new Set(submission.mappings[question.id]?.regions.map(region => region.page) ?? [])],
      criteria,
    }
  })
  return {
    examTitle, studentReference: submission.studentReference, totalMarks: progress.total, maxMarks: progress.maximum,
    questions, strengths: met.slice(0, 4), improvements: missing.sort((a, b) => b.gap - a.gap).slice(0, 4).map(item => item.text),
  }
}

function failedMetadata(error: unknown): { source?: AIRoute; tokens?: TokenUsage } {
  if (!error || typeof error !== 'object') return {}
  const { source, tokens } = error as { source?: AIRoute; tokens?: TokenUsage }
  return { ...(source === 'cloud' || source === 'device' ? { source } : {}), ...(tokens ? { tokens } : {}) }
}

export async function recordAttempt<T>(
  repository: WorkspaceRepository, examId: string, submissionId: string | undefined,
  details: Pick<Attempt, 'stage' | 'route' | 'questionId' | 'page'>,
  invoke: () => Promise<AIResponse<T>>, validate: (value: T) => string | null, leaseId?: string,
): Promise<{ value: T; source: AIRoute; reason: string | null } | null> {
  const attempt: Attempt = { id: crypto.randomUUID(), createdAt: Date.now(), status: 'started', ...details }
  await repository.saveAttempt(examId, submissionId, attempt, leaseId)
  let response: AIResponse<T>
  try {
    response = await invoke()
  } catch (error) {
    const fallback = details.route === 'device' ? 'The browser model could not complete this request.' : 'The cloud model could not complete this request.'
    const reason = error instanceof Error && error.name === 'AIRequestError' ? error.message.slice(0, 300) : fallback
    await repository.saveAttempt(examId, submissionId, { ...attempt, ...failedMetadata(error), status: 'failed', reason }, leaseId)
    return null
  }
  const reason = response.source !== details.route ? 'The response came from an unexpected inference route.' : validate(response.value)
  await repository.saveAttempt(examId, submissionId, {
    ...attempt, source: response.source, status: reason ? 'rejected' : 'accepted',
    ...(reason ? { reason } : {}), ...(response.tokens ? { tokens: response.tokens } : {}),
  }, leaseId)
  return { value: response.value, source: response.source, reason }
}

export function needsCloudRetry(attempt: Attempt, submission: Submission): boolean {
  if (attempt.route !== 'cloud') return false
  if (attempt.status === 'started') return true
  if (attempt.status !== 'accepted' && !(attempt.status === 'failed' && !attempt.source)) return false
  if (attempt.stage === 'layout' && attempt.page) {
    return !submission.completedPages.includes(attempt.page) && !submission.excludedPages.includes(attempt.page)
  }
  if (attempt.stage === 'grading' && attempt.questionId) {
    return !submission.results[attempt.questionId] && submission.mappings[attempt.questionId]?.status !== 'excluded'
  }
  return false
}

export async function runEvaluation(options: {
  repository: WorkspaceRepository
  ai: GradingAI
  rubric: Rubric
  submission: Submission
  paper: AnswerPaper
  loadReference: () => Promise<InputDocument>
  automatic: boolean
  retryInterrupted: boolean
  retryFlaggedPages?: boolean
  onUpdate: (submission: Submission, progress: string) => void
  signal: AbortSignal
}): Promise<Submission> {
  const { repository, rubric, paper, ai, onUpdate, signal } = options
  let current = options.submission
  const { id, examId } = current
  const lease = await repository.acquireLease(examId, id)
  let leaseFailure: unknown
  const heartbeat = setInterval(() => {
    void repository.renewLease(examId, id, lease).catch(error => { leaseFailure = error })
  }, 20_000)
  const check = () => {
    signal.throwIfAborted()
    if (leaseFailure) throw leaseFailure
  }
  const update = async (patch: Parameters<WorkspaceRepository['updateSubmission']>[2], progress: string) => {
    check()
    current = await repository.updateSubmission(examId, id, patch, lease)
    onUpdate(current, progress)
  }
  try {
    current = await repository.getSubmission(examId, id)
    if (current.status === 'finalized') return current
    const history = await repository.listAttempts(examId, id)
    const interrupted = history.filter(attempt => needsCloudRetry(attempt, current))
    if (interrupted.length && !options.retryInterrupted) {
      throw new Error('A cloud request was interrupted. Use Retry interrupted requests to continue.')
    }
    for (const attempt of history.filter(attempt => attempt.status === 'started')) {
      await repository.saveAttempt(examId, id, { ...attempt, status: 'failed', reason: 'The request was interrupted and its outcome is unknown.' }, lease)
    }
    await update({ status: 'grading' }, 'Finding answers in the scan…')
    const deviceReady = await ai.deviceStatus().catch(() => 'unavailable') === 'ready'
    const flaggedPages = new Set(options.retryFlaggedPages ? current.layoutReviewPages ?? [] : [])
    for (let page = 1; page <= paper.pageCount; page++) {
      check()
      const retryPage = flaggedPages.has(page)
      if (current.excludedPages.includes(page) || (options.retryFlaggedPages && !retryPage) ||
          (current.completedPages.includes(page) && !retryPage)) continue
      onUpdate(current, (retryPage ? 'Retrying answer matches' : 'Finding answers') + ' · page ' + page + ' of ' + paper.pageCount)
      const image = await paper.renderPage(page, current.masks)
      const previousPageLabels = rubric.questions.flatMap(question => {
        const mapping = current.mappings[question.id]
        if (mapping?.status !== 'mapped') return []
        return mapping.regions.filter(region => region.page === page - 1).map(region => ({
          label: question.label, bottom: region.box.y + region.box.height,
        }))
      }).sort((a, b) => b.bottom - a.bottom).slice(0, 3).map(item => item.label)
      const inspect = (route: AIRoute) => recordAttempt(repository, examId, id, { stage: 'layout', route, page },
        () => ai.locate(route, image, rubric.questions, previousPageLabels),
        value => validateLayout(value, rubric, current, page).uncertain ? 'Some answer locations need review.' : null, lease)
      const local = deviceReady && !retryPage ? await inspect('device') : null
      check()
      const cloud = !local || local.reason ? await inspect('cloud') : null
      const response = cloud?.source === 'cloud' ? cloud : local?.source === 'device' ? local : null
      const layout = response
        ? validateLayout(response.value, rubric, current, page)
        : { matches: [], uncertain: true }
      const mappings = { ...current.mappings }
      for (const match of layout.matches) {
        const existing = mappings[match.id]
        if (existing?.confirmed || existing?.status === 'excluded' || current.results[match.id]) continue
        const regions = [...(existing?.regions.filter(region => region.page !== page) ?? []), match.region]
          .sort((a, b) => a.page - b.page)
        mappings[match.id] = {
          status: 'mapped', regions,
          requiresCloud: Boolean(existing?.requiresCloud || !match.readable),
        }
      }
      const reviewPages = new Set(current.layoutReviewPages ?? [])
      if (layout.uncertain) reviewPages.add(page)
      else reviewPages.delete(page)
      await update({
        mappings, completedPages: [...new Set([...current.completedPages, page])],
        layoutReviewPages: [...reviewPages].sort((a, b) => a - b),
      }, 'Saving answer matches…')
    }

    const scanned = new Set([...current.completedPages, ...current.excludedPages])
    if (!Array.from({ length: paper.pageCount }, (_, index) => index + 1).every(page => scanned.has(page))) {
      await update({ status: 'needs_review' }, '')
      return current
    }

    if (!current.layoutReviewPages.length) {
      const mappings = { ...current.mappings }
      for (const group of rubric.choiceGroups) {
        const assigned = group.questionIds.filter(questionId => mappings[questionId]?.status === 'mapped')
        if (assigned.length !== group.requiredCount || group.questionIds.some(questionId => mappings[questionId]?.confirmed)) continue
        for (const questionId of group.questionIds) {
          if (!assigned.includes(questionId)) mappings[questionId] = { status: 'excluded', regions: [] }
        }
      }
      await update({ mappings }, 'Checking question choices…')
    }

    // A missing reference is actionable only for visual answers that need it.
    let reference: Promise<InputDocument> | undefined
    for (const question of rubric.questions) {
      check()
      const mapping = current.mappings[question.id]
      if (current.results[question.id] || mapping?.status !== 'mapped' || !mapping.regions.length ||
          mapping.regions.some(region => current.excludedPages.includes(region.page))) continue
      onUpdate(current, 'Grading question ' + question.label + '…')
      const images: ImageInput[] = []
      for (const region of mapping.regions) {
        check()
        images.push(await paper.renderRegion(region, current.masks))
      }
      const pages = images.map(image => image.page)
      const grade = (route: AIRoute) => recordAttempt(
        repository, examId, id, { stage: 'grading', route, questionId: question.id },
        async () => {
          const modelReference = route === 'cloud' && (question.kind === 'diagram' || question.kind === 'equation')
            ? await (reference ??= options.loadReference())
            : undefined
          return ai.grade(route, question, images, modelReference)
        },
        value => validateGrade(value, question, pages), lease,
      )
      const locallyEligible = deviceReady && question.kind === 'prose' && !mapping.requiresCloud &&
        images.length <= 3 && question.prompt.length + question.modelAnswer.length +
        question.criteria.reduce((total, criterion) => total + criterion.description.length, 0) <= 5600
      let response = locallyEligible ? await grade('device') : null
      check()
      if (!response || response.reason) response = await grade('cloud')
      if (!response || response.reason) continue
      const { criteria, comment } = response.value
      const result: QuestionResult = { criteria, comment, source: response.source, updatedAt: Date.now() }
      await update({ results: { ...current.results, [question.id]: result } }, 'Saved question ' + question.label)
    }
    const status = resolveStatus(rubric, current, options.automatic)
    await update({ status }, '')
    return current
  } finally {
    clearInterval(heartbeat)
    await repository.releaseLease(examId, id, lease).catch(() => undefined)
  }
}

export function teacherResult(
  teacher: Teacher, question: RubricQuestion, marks: number[], feedback: string[], comment: string,
  mapping: AnswerMapping, previous?: QuestionResult,
): QuestionResult {
  if (marks.length !== question.criteria.length || marks.some((mark, i) =>
    !decimalMarks(mark) || mark < 0 || mark > question.criteria[i].maxMarks)) {
    throw new Error('Enter a valid mark for each criterion.')
  }
  if (!hasText(comment, 1000) || feedback.some(text => typeof text !== 'string' || text.length > 600)) {
    throw new Error('Add a question comment. Keep each criterion comment under 600 characters.')
  }
  const updatedAt = Date.now()
  const revisions = previous ? [...(previous.revisions ?? []), {
    at: updatedAt, uid: teacher.uid, previousSource: previous.source, previousMarks: questionMarks(previous), previousComment: previous.comment,
  }] : []
  return {
    source: 'teacher', comment, updatedAt, revisions,
    criteria: question.criteria.map((criterion, index) => {
      const prior = previous?.criteria.find(item => item.criterionId === criterion.id)
      const retainEvidence = prior && mapping.regions.some(region => region.page === prior.page)
      return {
        criterionId: criterion.id, marks: marks[index], page: retainEvidence ? prior.page : mapping.regions[0]?.page ?? 0,
        evidence: retainEvidence ? prior.evidence : '', feedback: feedback[index]?.trim() || comment.slice(0, 600),
      }
    }),
  }
}
