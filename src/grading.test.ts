import { describe, expect, it, vi } from 'vitest'
import { createDemoWorkspace } from './demo'
import type { AnswerPaper } from './documents'
import { paperProgress, rubricIssues, runEvaluation } from './grading'
import type { Attempt, GradingAI, ImageInput, Region, Rubric } from './types'

const imageForPage = (page: number): ImageInput => ({
  page,
  mimeType: 'image/jpeg',
  blob: new Blob(['image evidence'], { type: 'image/jpeg' }),
})

async function gradingFixture() {
  const { repository, ai, sample } = await createDemoWorkspace()
  const [exam] = await repository.listExams()
  const [submission] = await repository.listSubmissions(exam.id)
  const rubric = await repository.getRubric(exam.id, submission.rubricVersionId)
  const renderPage = vi.fn(async (page: number) => imageForPage(page))
  const renderRegion = vi.fn(async (region: Region) => imageForPage(region.page))
  const paper: AnswerPaper = { pageCount: 1, renderPage, renderRegion, async close() {} }
  const loadReference = vi.fn(async () => sample.model)

  async function evaluate(overrides: Partial<Parameters<typeof runEvaluation>[0]> = {}) {
    return runEvaluation({
      repository,
      ai,
      rubric,
      submission: await repository.getSubmission(exam.id, submission.id),
      paper,
      loadReference,
      automatic: false,
      retryInterrupted: false,
      onUpdate: vi.fn(),
      signal: new AbortController().signal,
      ...overrides,
    })
  }

  return {
    repository, ai, sample, exam, rubric, submission, renderPage, loadReference, evaluate,
    attempts: () => repository.listAttempts(exam.id, submission.id),
  }
}

describe('hybrid evaluation', () => {
  it('uses cloud for uncertain layout, invalid device grades, and visual questions', async () => {
    const fixture = await gradingFixture()
    const locate = vi.fn<GradingAI['locate']>(async (...args) => {
      const response = await fixture.ai.locate(...args)
      if (args[0] === 'device') response.value.regions[0].anchor = 'another question'
      return response
    })
    const grade = vi.fn<GradingAI['grade']>(async (...args) => {
      const response = await fixture.ai.grade(...args)
      if (args[0] === 'device' && args[1].id === 'q2') response.value.criteria[0].evidence = 'invented quote'
      return response
    })

    const result = await fixture.evaluate({ ai: { ...fixture.ai, locate, grade } })

    expect(result.status).toBe('needs_approval')
    expect(paperProgress(fixture.rubric, result)).toMatchObject({ total: 11, maximum: 12, complete: true })
    expect(Object.values(result.results).map(value => value.source)).toEqual(['device', 'cloud', 'cloud'])
    expect(fixture.loadReference).toHaveBeenCalledOnce()
    expect(grade.mock.calls.map(([route, question, images, reference]) => [route, question.id, images[0].page, reference?.name])).toEqual([
      ['device', 'q1', 1, undefined], ['device', 'q2', 1, undefined], ['cloud', 'q2', 1, undefined],
      ['cloud', 'q3', 1, fixture.sample.model.name],
    ])
    const attempts = await fixture.attempts()
    expect(attempts.map(({ stage, route, source, status }) => [stage, route, source, status])).toEqual([
      ['layout', 'device', 'device', 'rejected'], ['layout', 'cloud', 'cloud', 'accepted'],
      ['grading', 'device', 'device', 'accepted'], ['grading', 'device', 'device', 'rejected'],
      ['grading', 'cloud', 'cloud', 'accepted'], ['grading', 'cloud', 'cloud', 'accepted'],
    ])
    expect(attempts.filter(attempt => attempt.source === 'cloud' && attempt.tokens).map(attempt => attempt.tokens?.total)).toEqual([428, 428])
  })

  it('leaves a cloud grade with an invalid page reference pending teacher review', async () => {
    const fixture = await gradingFixture()
    const grade = vi.fn<GradingAI['grade']>(async (...args) => {
      const response = await fixture.ai.grade(...args)
      response.value.criteria[0].page = 2
      return response
    })
    const ai: GradingAI = { ...fixture.ai, async deviceStatus() { return 'unavailable' }, grade }

    const result = await fixture.evaluate({ ai, automatic: true })

    expect(result.status).toBe('needs_review')
    expect(result.results).toEqual({})
    expect(grade.mock.calls.map(([route]) => route)).toEqual(['cloud', 'cloud', 'cloud'])
    expect(paperProgress(fixture.rubric, result)).toMatchObject({ total: 0, maximum: 12, complete: false })
    expect((await fixture.attempts()).filter(attempt => attempt.stage === 'grading')).toEqual(
      Array.from({ length: 3 }, () => expect.objectContaining({ source: 'cloud', status: 'rejected', tokens: { total: 428 } })),
    )
  })

  it('resumes after cancellation without grading or locating completed work again', async () => {
    const fixture = await gradingFixture()
    const controller = new AbortController()
    const locate = vi.fn(fixture.ai.locate)
    const grade = vi.fn(fixture.ai.grade)
    const ai = { ...fixture.ai, locate, grade }

    await expect(fixture.evaluate({
      ai,
      signal: controller.signal,
      onUpdate(submission) { if (submission.results.q1) controller.abort() },
    })).rejects.toMatchObject({ name: 'AbortError' })

    const result = await fixture.evaluate({ ai, automatic: true })

    expect(result.status).toBe('finalized')
    expect(fixture.renderPage).toHaveBeenCalledOnce()
    expect(locate).toHaveBeenCalledOnce()
    expect(grade.mock.calls.map(([route, question]) => [route, question.id])).toEqual([
      ['device', 'q1'], ['device', 'q2'], ['cloud', 'q3'],
    ])
    expect((await fixture.attempts()).filter(attempt => attempt.status === 'accepted')).toHaveLength(4)
  })

  it('keeps valid matches while overlapping regions wait for review', async () => {
    const fixture = await gradingFixture()
    const locate: GradingAI['locate'] = async (...args) => {
      const response = await fixture.ai.locate(...args)
      response.value.regions[1].box = { ...response.value.regions[0].box }
      return response
    }
    const result = await fixture.evaluate({ ai: { ...fixture.ai, locate }, automatic: true })

    expect(result.status).toBe('needs_review')
    expect(result.layoutReviewPages).toEqual([1])
    expect(Object.keys(result.mappings)).toEqual(['q3'])
    expect(Object.keys(result.results)).toEqual(['q3'])
  })

  it('rescans flagged completed pages and preserves manually confirmed work', async () => {
    const fixture = await gradingFixture()
    const graded = await fixture.evaluate()
    const submission = await fixture.repository.createSubmission(fixture.exam, 'SYNTHETIC-RETRY', fixture.sample.paper, 2)
    const fixedMapping = { ...graded.mappings.q1, confirmed: true }
    await fixture.repository.updateSubmission(fixture.exam.id, submission.id, {
      status: 'needs_review', completedPages: [1, 2], layoutReviewPages: [2],
      mappings: { q1: fixedMapping }, results: { q1: graded.results.q1 },
    })
    const renderPage = vi.fn(async (page: number) => imageForPage(page))
    const paper: AnswerPaper = {
      pageCount: 2, renderPage, renderRegion: async region => imageForPage(region.page), async close() {},
    }
    const locate = vi.fn<GradingAI['locate']>(fixture.ai.locate)
    const grade = vi.fn<GradingAI['grade']>(async (...args) => {
      const result = await fixture.ai.grade(...args)
      result.value.criteria.forEach(criterion => { criterion.page = args[2][0].page })
      return result
    })
    const result = await fixture.evaluate({
      submission, paper, ai: { ...fixture.ai, locate, grade }, retryFlaggedPages: true, automatic: true,
    })

    expect(renderPage.mock.calls.map(([page]) => page)).toEqual([2])
    expect(locate.mock.calls.map(([route, page, , previous]) => [route, page.page, previous])).toEqual([['cloud', 2, ['1']]])
    expect(result.status).toBe('finalized')
    expect(result.completedPages).toEqual([1, 2])
    expect(result.layoutReviewPages).toEqual([])
    expect(result.mappings.q1).toEqual(fixedMapping)
    expect(result.results.q1).toEqual(graded.results.q1)
    expect(grade.mock.calls.map(([, question]) => question.id)).toEqual(['q2', 'q3'])
  })

  it('grades matched optional answers while the choice of answers to count remains open', async () => {
    const fixture = await gradingFixture()
    const rubric: Rubric = {
      ...fixture.rubric,
      choiceGroups: [{ id: 'choose-one', questionIds: ['q2', 'q3'], requiredCount: 1, instruction: 'Choose one.' }],
    }

    const result = await fixture.evaluate({ rubric, automatic: true })

    expect(result.status).toBe('needs_review')
    expect(Object.keys(result.results)).toEqual(['q1', 'q2', 'q3'])
    expect(paperProgress(rubric, result)).toMatchObject({ choicePending: true, total: 4, maximum: 8 })
  })

  it('requires an explicit retry when a cloud response was recorded without its checkpoint', async () => {
    const fixture = await gradingFixture()
    const attempt: Attempt = { id: 'before-checkpoint', stage: 'layout', route: 'cloud', source: 'cloud', status: 'accepted', page: 1, createdAt: 1 }
    const lease = await fixture.repository.acquireLease(fixture.exam.id, fixture.submission.id)
    await fixture.repository.saveAttempt(fixture.exam.id, fixture.submission.id, attempt, lease)
    await fixture.repository.releaseLease(fixture.exam.id, fixture.submission.id, lease)

    await expect(fixture.evaluate()).rejects.toThrow('A cloud request was interrupted')
    await expect(fixture.evaluate({ retryInterrupted: true })).resolves.toMatchObject({ status: 'needs_approval' })
    expect(await fixture.attempts()).toContainEqual(attempt)
  })

  it('requires an explicit retry after an interrupted cloud request and retains its history', async () => {
    const fixture = await gradingFixture()
    const interrupted: Attempt = { id: 'interrupted-layout', stage: 'layout', route: 'cloud', status: 'started', page: 1, createdAt: 1 }
    const lease = await fixture.repository.acquireLease(fixture.exam.id, fixture.submission.id)
    await fixture.repository.saveAttempt(fixture.exam.id, fixture.submission.id, interrupted, lease)
    await fixture.repository.releaseLease(fixture.exam.id, fixture.submission.id, lease)
    const locate = vi.fn(fixture.ai.locate)
    const ai = { ...fixture.ai, locate }

    await expect(fixture.evaluate({ ai })).rejects.toThrow('A cloud request was interrupted')
    expect(locate).not.toHaveBeenCalled()
    expect(await fixture.attempts()).toEqual([interrupted])

    await expect(fixture.evaluate({ ai, retryInterrupted: true })).resolves.toMatchObject({ status: 'needs_approval' })
    expect(locate).toHaveBeenCalledOnce()
    expect((await fixture.attempts()).find(attempt => attempt.id === interrupted.id)).toEqual(expect.objectContaining({
      route: 'cloud', status: 'failed', reason: expect.stringContaining('outcome is unknown'),
    }))
    expect((await fixture.attempts()).find(attempt => attempt.id === interrupted.id)?.source).toBeUndefined()
  })
})

describe('rubric and totals', () => {
  it('uses the teacher-selected choices for both marks and maximum', async () => {
    const fixture = await gradingFixture()
    const graded = await fixture.evaluate()
    const choiceRubric: Rubric = {
      ...fixture.rubric,
      choiceGroups: [{ id: 'option', questionIds: ['q2', 'q3'], requiredCount: 1, instruction: 'Choose question 2 or 3.' }],
    }

    expect(rubricIssues(choiceRubric)).toEqual([])
    expect(paperProgress(choiceRubric, graded)).toMatchObject({ complete: false, maximum: 8, choicePending: true })
    expect(paperProgress(choiceRubric, {
      ...graded,
      mappings: { ...graded.mappings, q3: { status: 'excluded', regions: [] } },
    })).toMatchObject({ complete: true, total: 7, maximum: 8, included: ['q1', 'q2'], choicePending: false })
  })

  it('rejects criterion over-allocation and choice questions with inconsistent maximums', async () => {
    const { rubric } = await gradingFixture()
    const draft = {
      ...rubric,
      questions: [{ ...rubric.questions[0], maxMarks: 3 }, ...rubric.questions.slice(1)],
      choiceGroups: [{ id: 'option', questionIds: ['q1', 'q2'], requiredCount: 1, instruction: 'Choose one.' }],
    }
    expect(rubricIssues(draft)).toEqual([
      '1 needs valid criteria whose marks add up to its maximum.',
      'Questions in one choice group must have the same maximum marks.',
    ])
  })
})
