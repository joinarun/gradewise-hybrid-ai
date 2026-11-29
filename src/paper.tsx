import { useEffect, useRef, useState } from 'react'
import type { FormEvent, PointerEvent } from 'react'
import {
  ArrowLeft, ArrowRight, Check, ChevronLeft, ChevronRight, Cloud, Cpu, Crop, Download, EyeOff, FileCheck2,
  FileText, Pencil, ScanLine, Sparkles, Trash2, UserRound, X,
} from 'lucide-react'
import { exportCorrectedPdf, openAnswerPaper } from './documents'
import type { AnswerPaper } from './documents'
import { buildCorrectedReport, needsCloudRetry, paperProgress, questionMarks, resolveStatus, runEvaluation, teacherResult, validBox } from './grading'
import { availablePage, matchedPages, paperReview, QuestionChoices, ReviewQueue } from './review'
import { AttemptList, Back, Loading, Modal, Notice, PageHeader, SourceMix, Status, downloadBlob, errorMessage, useData } from './ui'
import type { AnswerMapping, Attempt, Box, ChoiceGroup, DeviceStatus, Exam, QuestionResult, Region, Rubric, RubricQuestion, Submission, SubmissionPatch } from './types'
import type { Workspace } from './workspace'

const fullPage: Box = { x: 0, y: 0, width: 1, height: 1 }
const emptyMapping: AnswerMapping = { status: 'review', regions: [] }

export function PaperDetail({ workspace, examId, paperId }: { workspace: Workspace; examId: string; paperId: string }) {
  const { repository, ai, teacher, autoFinalize } = workspace
  const { data, error, setData } = useData<{
    exam: Exam; submission: Submission; rubric?: Rubric; blob?: Blob; attempts: Attempt[];
  }>(async () => {
    const [exam, submission] = await Promise.all([
      repository.getExam(examId), repository.getSubmission(examId, paperId),
    ])
    if (submission.maintenance) return { exam, submission, rubric: undefined, blob: undefined, attempts: [] }
    const [rubric, blob, attempts] = await Promise.all([
      repository.getRubric(examId, submission.rubricVersionId), repository.readFile(submission.paper), repository.listAttempts(examId, paperId),
    ])
    return { exam, rubric, submission, attempts, blob }
  }, examId + '/' + paperId)
  const [paper, setPaper] = useState<AnswerPaper | null>(null)
  const [page, setPage] = useState(1)
  const [selectedId, setSelectedId] = useState('')
  const [mode, setMode] = useState<'answer' | 'mask' | null>(null)
  const [tab, setTab] = useState<'paper' | 'usage'>('paper')
  const [progressMessage, setProgressMessage] = useState('')
  const [busy, setBusy] = useState('')
  const [deviceStatus, setDeviceStatus] = useState<DeviceStatus | null>(null)
  const [failure, setFailure] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [editing, setEditing] = useState<RubricQuestion | null>(null)
  const controller = useRef<AbortController | null>(null)
  const scanHeading = useRef<HTMLHeadingElement>(null)
  const questionHeading = useRef<HTMLHeadingElement>(null)
  const submission = data?.submission
  const rubric = data?.rubric
  const currentQuestion = rubric?.questions.find(question => question.id === selectedId) ?? rubric?.questions[0]
  const lockScan = Boolean(submission?.completedPages.length || data?.attempts.length)
  const blob = data?.blob

  useEffect(() => {
    if (!blob) return
    let cancel = false
    let loaded: AnswerPaper | undefined
    void openAnswerPaper(blob).then(value => {
      loaded = value
      if (cancel) return value.close()
      setPaper(value)
    }).catch(problem => { if (!cancel) setFailure(errorMessage(problem)) })
    return () => { cancel = true; void loaded?.close().catch(() => undefined) }
  }, [blob])

  useEffect(() => () => { controller.current?.abort() }, [])
  useEffect(() => {
    let current = true
    void ai.deviceStatus().catch(() => 'unavailable' as const).then(status => { if (current) setDeviceStatus(status) })
    return () => { current = false }
  }, [ai])

  async function action(label: string, task: () => Promise<void>) {
    if (busy) return false
    setBusy(label)
    setFailure('')
    try {
      await task()
      return true
    } catch (problem) {
      setFailure(errorMessage(problem))
      return false
    }
    finally { setBusy('') }
  }

  function updateInView(updated: Submission) {
    setData(previous => previous ? { ...previous, submission: updated } : null)
  }

  async function mutate(label: string, apply: (existing: Submission) => SubmissionPatch, wantFinalize = false) {
    if (!rubric) return false
    return action(label, async () => {
      const updated = await repository.updateSubmission(examId, paperId, existing => {
        const patch = apply(existing)
        if (existing.status === 'finalized' && Object.keys(patch).some(key => key !== 'results')) {
          throw new Error('Only marks and comments can be changed after finalization.')
        }
        const merged = { ...existing, ...patch }
        if (wantFinalize && !paperProgress(rubric, merged).complete) throw new Error('Resolve the remaining answers before approving the paper.')
        return { ...patch, status: resolveStatus(rubric, merged, autoFinalize || wantFinalize) }
      })
      updateInView(updated)
    })
  }

  async function evaluate(retryInterrupted: boolean, retryFlaggedPages = false) {
    if (!data || !paper || !rubric) return
    const active = new AbortController()
    controller.current = active
    setMode(null)
    await action('Evaluating', async () => {
      try {
        if (deviceStatus === 'ready') await ai.prepareDevice(() => undefined).catch(() => undefined)
        const updated = await runEvaluation({
          repository, ai, rubric, paper, submission: data.submission, automatic: autoFinalize, retryInterrupted, retryFlaggedPages,
          loadReference: async () => ({ ...data.exam.modelFile, blob: await repository.readFile(data.exam.modelFile) }),
          onUpdate: (value, message) => { updateInView(value); setProgressMessage(message) },
          signal: active.signal,
        })
        updateInView(updated)
      } catch (problem) {
        if (!active.signal.aborted) throw problem
      } finally {
        setProgressMessage('')
        const attempts = await repository.listAttempts(examId, paperId)
        setData(previous => previous ? { ...previous, attempts } : null)
      }
    })
  }

  function select(question: RubricQuestion) {
    setMode(null)
    setSelectedId(question.id)
    if (!submission) return
    const first = submission.mappings[question.id]?.regions.find(region => availablePage(submission, region.page))
    if (first) setPage(first.page)
    else if (!availablePage(submission, page)) {
      const firstAvailable = Array.from({ length: submission.pageCount }, (_, index) => index + 1)
        .find(candidate => availablePage(submission, candidate))
      if (firstAvailable) setPage(firstAvailable)
    }
  }

  function reviewPageOnScan(targetPage: number) {
    if (!submission || !availablePage(submission, targetPage)) return
    setMode(null)
    setPage(targetPage)
    scanHeading.current?.focus()
  }

  function reviewQuestion(question: RubricQuestion) {
    select(question)
    questionHeading.current?.focus()
  }

  async function saveChoices(group: ChoiceGroup, selected: Set<string>) {
    if (selected.size !== group.requiredCount || [...selected].some(id => !group.questionIds.includes(id))) return
    await mutate('Saving question choices…', existing => {
      const mappings = { ...existing.mappings }
      for (const id of group.questionIds) {
        const mapping = mappings[id] ?? emptyMapping
        if (selected.has(id)) {
          if (mapping.status === 'excluded') {
            const { statusBeforeExclusion, ...previous } = mapping
            const status = statusBeforeExclusion ?? (mapping.regions.length ? 'mapped' : 'review')
            mappings[id] = status === 'review' ? { ...previous, status, confirmed: false } : { ...previous, status }
          }
        } else if (mapping.status !== 'excluded') {
          mappings[id] = { ...mapping, status: 'excluded', statusBeforeExclusion: mapping.status, confirmed: true }
        } else if (!mapping.confirmed) {
          mappings[id] = { ...mapping, confirmed: true }
        }
      }
      return { mappings }
    })
  }

  async function setMapping(question: RubricQuestion, mapping: AnswerMapping, confirmedBlank = false) {
    await mutate('Saving page match…', existing => {
      const results = { ...existing.results }
      const previous = results[question.id]
      if (confirmedBlank) {
        results[question.id] = teacherResult(teacher, question, question.criteria.map(() => 0),
          question.criteria.map(() => 'No answer was submitted.'), 'Teacher confirmed this question was left blank.', mapping, previous)
      } else if (mapping.status !== 'excluded') {
        delete results[question.id]
      }
      return { mappings: { ...existing.mappings, [question.id]: mapping }, results }
    })
  }

  async function addRegion(box: Box) {
    if (!submission || !mode || !validBox(box)) return
    if (mode === 'mask') await mutate('Saving mask…', existing => {
      if (existing.completedPages.length) throw new Error('Mask identifiers before evaluation starts.')
      return { masks: [...existing.masks, { page, box }] }
    })
    else if (currentQuestion) {
      const existing = submission.mappings[currentQuestion.id] ?? emptyMapping
      await setMapping(currentQuestion, { status: 'mapped', confirmed: true, regions: [...existing.regions.filter(region => region.page !== page), { page, box }] })
    }
    setMode(null)
  }

  function deleteControls() {
    return <>
      <div className="danger-footer"><button className="button text-danger" disabled={Boolean(busy)} onClick={() => setDeleting(true)}><Trash2 size={16} /> {submission?.maintenance === 'deleting' ? 'Retry deletion' : 'Delete paper'}</button></div>
      {deleting && <Modal title="Delete this paper?" onClose={() => { if (!busy) setDeleting(false) }}>
        <p>GradeWise will remove the uploaded PDF, question marks, feedback, and per-paper usage history.</p>
        {failure && <Notice tone="error">{failure}</Notice>}
        <div className="form-actions"><button className="button secondary" disabled={Boolean(busy)} onClick={() => setDeleting(false)}>Cancel</button>
          <button className="button danger" disabled={Boolean(busy)} onClick={() => action('Deleting paper…', async () => {
            await repository.deleteSubmission(examId, paperId)
            window.location.hash = '/exams/' + examId
          })}>{busy || 'Delete paper'}</button></div>
      </Modal>}
    </>
  }

  if (error) return <><Back href={'#/exams/' + examId}>Back to exam</Back><Notice tone="error">{error}</Notice></>
  if (!data || !submission) return <Loading label="Opening answer paper…" />
  if (submission.maintenance) return <>
    <Back href={'#/exams/' + examId}>{data.exam.title}</Back>
    <PageHeader title={submission.studentReference} description={submission.paper.name} />
    <Notice tone="warning">{submission.maintenance === 'uploading'
      ? 'The file is still uploading. If the upload was interrupted, delete the paper after its 10-minute upload window.'
      : 'Cleanup is incomplete. Retry deletion to remove this paper and its results.'}</Notice>
    {deleteControls()}
  </>
  if (!rubric || !blob) return <Loading label="Opening answer paper…" />

  const progress = paperProgress(rubric, submission)
  const results = progress.included.flatMap(id => submission.results[id] ? [submission.results[id]] : [])
  const review = paperReview(rubric, submission, progress.included)
  const mapping = currentQuestion ? submission.mappings[currentQuestion.id] ?? emptyMapping : emptyMapping
  const currentResult = currentQuestion ? submission.results[currentQuestion.id] : undefined
  const currentMatch = matchedPages(submission, mapping).length > 0
  const reviewPage = review.flaggedPages.includes(page)
  const excluded = submission.excludedPages.includes(page)
  const interrupted = data.attempts.some(attempt => needsCloudRetry(attempt, submission))
  const isFinal = submission.status === 'finalized'
  const hasFlags = review.flaggedPages.length > 0
  const canGrade = Boolean(paper && !isFinal && submission.status !== 'needs_approval' &&
    (submission.status === 'ready' || submission.status === 'grading' || hasFlags || interrupted || review.unscannedPages.length || review.needsMarks.length))
  let evaluateLabel = submission.completedPages.length ? 'Evaluate remaining answers' : 'Evaluate paper'
  if (submission.status === 'grading') evaluateLabel = 'Resume evaluation'
  if (interrupted) evaluateLabel = 'Retry interrupted requests'
  if (hasFlags) evaluateLabel = 'Retry flagged pages'
  const report = isFinal && progress.complete ? buildCorrectedReport(data.exam.title, rubric, submission) : null
  return <>
    <Back href={'#/exams/' + examId}>{data.exam.title}</Back>
    <PageHeader title={submission.studentReference} description={submission.paper.name + ' · ' + submission.pageCount + (submission.pageCount === 1 ? ' page' : ' pages')}
      action={<div className="button-group">
        {canGrade && <button className="button primary" disabled={Boolean(busy)} onClick={() => evaluate(interrupted, hasFlags)}>
          <Sparkles size={17} />{evaluateLabel}</button>}
        {canGrade && hasFlags && !interrupted && review.needsMarks.length > 0 &&
          <button className="button secondary" disabled={Boolean(busy)} onClick={() => evaluate(false)}>Evaluate remaining answers</button>}
        {submission.status === 'needs_approval' && <button className="button primary" disabled={Boolean(busy)} onClick={() => mutate('Approving marks…', () => ({}), true)}><Check size={17} /> Approve final marks</button>}
        {report && <button className="button primary" disabled={Boolean(busy)} onClick={() => action('Preparing corrected PDF…', async () =>
          downloadBlob(await exportCorrectedPdf(blob, report), 'corrected-' + submission.studentReference.replace(/[^a-z0-9_-]/gi, '-') + '.pdf'))}>
          <Download size={17} /> Corrected PDF</button>}
      </div>} />
    {failure && <Notice tone="error">{failure}</Notice>}
    {!workspace.sample && canGrade && !busy && deviceStatus && deviceStatus !== 'ready' && <Notice>
      {deviceStatus === 'unavailable' ? 'The browser model is unavailable. Evaluation uses cloud AI.' : <>
        Prepare the browser model to grade eligible answers on-device, or evaluate now using cloud AI.
        <div className="prepare-device"><button className="button secondary compact" onClick={() => action('Preparing browser model…', async () => {
          try { await ai.prepareDevice(value => setProgressMessage('Preparing browser model · ' + Math.round(value * 100) + '%')) }
          finally {
            setDeviceStatus(await ai.deviceStatus().catch(() => 'unavailable' as const))
            setProgressMessage('')
          }
        })}><Cpu size={15} /> Prepare browser model</button></div>
      </>}
    </Notice>}
    {busy && <div className="inline-progress"><Loading label={progressMessage || (busy === 'Evaluating' ? 'Evaluating…' : busy)} />
      {busy === 'Evaluating' && <button className="button secondary" onClick={() => controller.current?.abort()}>Pause after current request</button>}</div>}
    <div className="score-strip panel">
      <div><span className="muted">{isFinal ? 'Final mark' : 'Provisional mark'}</span><strong>{progress.total}<span> / {progress.maximum}</span></strong></div>
      <div><span className="muted">Questions resolved</span><strong>{progress.resolved.length}<span> / {rubric.questions.length - rubric.choiceGroups.reduce((sum, group) => sum + group.questionIds.length - group.requiredCount, 0)}</span></strong></div>
      <div><span className="muted">Paper status</span><Status status={submission.status} /></div>
    </div>
    <div className="tabs" aria-label="Paper sections">
      <button className={tab === 'paper' ? 'active' : ''} aria-pressed={tab === 'paper'} onClick={() => setTab('paper')}>Answer paper</button>
      <button className={tab === 'usage' ? 'active' : ''} aria-pressed={tab === 'usage'} onClick={() => setTab('usage')}>AI usage</button>
    </div>
    {tab === 'usage' ? <div className="stack">
      {workspace.sample && <Notice>Sample usage is simulated.</Notice>}
      <section className="panel padded"><h2>Question grades by source</h2>
        <SourceMix device={results.filter(result => result.source === 'device').length} cloud={results.filter(result => result.source === 'cloud').length}
          teacher={results.filter(result => result.source === 'teacher').length} />
      </section>
      <section className="panel padded"><h2>Evaluation requests</h2><p className="muted">Confirmed responses include rejected results and fallbacks. Cloud token totals use reported values.</p>
        <AttemptList attempts={data.attempts} />
        {data.attempts.some(attempt => attempt.status === 'rejected' || attempt.status === 'failed') && <details className="attempt-details">
          <summary>Review failed or rejected requests</summary><ul>{data.attempts.filter(attempt => attempt.status === 'rejected' || attempt.status === 'failed').map(attempt =>
            <li key={attempt.id}>{attempt.route === 'device' ? 'On-device' : 'Cloud'} · {attempt.stage}{attempt.page ? ' · page ' + attempt.page : ''} · {attempt.reason}</li>)}</ul>
        </details>}
      </section>
    </div> : <>
      {submission.status === 'needs_review' && <ReviewQueue review={review} choicePending={progress.choicePending} onPage={reviewPageOnScan} onQuestion={reviewQuestion} />}
      {(submission.status === 'needs_review' || submission.status === 'needs_approval') && !review.unscannedPages.length && rubric.choiceGroups.length > 0 &&
        <QuestionChoices rubric={rubric} submission={submission} busy={Boolean(busy)} collapsed={!progress.choicePending} onSave={saveChoices} />}
      {submission.status === 'needs_approval' && <Notice>All answers are resolved. Approve the final marks to enable the PDF download.</Notice>}
      <div className="paper-grid">
        <section className="panel scan-panel">
          <div className="panel-heading"><div><h2 tabIndex={-1} ref={scanHeading}>Handwritten scan</h2><p>Page {page} of {submission.pageCount}{excluded ? ' · excluded from AI' : ''}</p></div>
            <div className="button-group">
              <button className="icon-button" aria-label="Previous page" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={19} /></button>
              <button className="icon-button" aria-label="Next page" disabled={page >= submission.pageCount} onClick={() => setPage(page + 1)}><ChevronRight size={19} /></button>
            </div>
          </div>
          <Scan paper={paper} page={page} masks={submission.masks} regions={mapping.regions} mode={mode} onBox={addRegion} />
          <div className="scan-tools">
            {mode && <button className="button secondary compact" onClick={() => setMode(null)}><X size={15} /> Cancel selection</button>}
            {!lockScan && !mode && <>
              <button className="button secondary compact" disabled={Boolean(busy) || excluded} onClick={() => setMode('mask')}><EyeOff size={15} /> Mask identifiers</button>
              <button className="button secondary compact" disabled={Boolean(busy) || !submission.masks.some(mask => mask.page === page)} onClick={() => mutate('Clearing masks…', existing => ({
                masks: existing.masks.filter(mask => mask.page !== page),
              }))}>Clear page masks</button>
              <button className="button secondary compact" disabled={Boolean(busy)} onClick={() => mutate('Saving page setting…', existing => ({
                excludedPages: excluded ? existing.excludedPages.filter(item => item !== page) : [...existing.excludedPages, page],
              }))}>{excluded ? 'Include page' : 'Exclude page'}</button>
            </>}
          </div>
          {reviewPage && <div className="scan-review">
            <p className="muted">Check that each visible answer is matched to its question. Evaluate the matched answers to assign marks.</p>
            <button className="button secondary compact" disabled={Boolean(busy) || Boolean(mode)} onClick={() => mutate('Confirming page matches…', existing => ({
              layoutReviewPages: (existing.layoutReviewPages ?? []).filter(item => item !== page),
            }))}><Check size={15} /> Confirm page matches</button>
          </div>}
        </section>
        <section className="panel question-panel">
          <div className="panel-heading"><div><h2 tabIndex={-1} ref={questionHeading}>Question marks</h2><p>Open an answer to review its evidence and feedback.</p></div></div>
          <div className="question-picker">{rubric.questions.map(question => <button key={question.id} aria-pressed={question.id === currentQuestion?.id}
            className={question.id === currentQuestion?.id ? 'active' : ''} onClick={() => select(question)}>
            {question.label}{submission.results[question.id] && submission.mappings[question.id]?.status !== 'excluded' && <Check size={12} />}</button>)}</div>
          {currentQuestion && <div className="question-content">
            <div className="question-heading"><div><span className="muted">Question {currentQuestion.label}</span><h3>{currentQuestion.prompt}</h3></div>
              <strong>{currentResult && mapping.status !== 'excluded' ? questionMarks(currentResult) : '—'} / {currentQuestion.maxMarks}</strong></div>
            <details className="model-answer"><summary>Model answer and rubric</summary><p>{currentQuestion.modelAnswer}</p><ul>{currentQuestion.criteria.map(criterion =>
              <li key={criterion.id}>{criterion.description} ({criterion.maxMarks})</li>)}</ul></details>
            {mapping.status !== 'excluded' && <div className="region-line"><span className="muted">Matched pages</span>
              {mapping.regions.some(region => availablePage(submission, region.page)) ? mapping.regions.map((region, index) => availablePage(submission, region.page) && <div className="region-tag" key={index}>
                <button className="chip" onClick={() => reviewPageOnScan(region.page)}>Page {region.page}</button>
                {!isFinal && <button className="icon-button compact" aria-label={'Remove match on page ' + region.page} disabled={Boolean(busy)} onClick={() => {
                  const regions = mapping.regions.filter((_, i) => i !== index)
                  void setMapping(currentQuestion, { status: regions.length ? 'mapped' : 'review', regions, confirmed: true })
                }}><X size={14} /></button>}
              </div>) : <span className="muted">{mapping.status === 'blank' ? 'Confirmed blank' : 'Awaiting an answer match'}</span>}
            </div>}
            {!isFinal && mapping.status !== 'excluded' && !currentResult && <div className="button-group question-controls">
              <button className="button secondary compact" disabled={Boolean(busy) || excluded || !paper || Boolean(mode)} onClick={() => { setMode('answer'); scanHeading.current?.focus() }}><Crop size={15} /> Select answer region</button>
              <button className="button secondary compact" disabled={Boolean(busy) || excluded || !paper || Boolean(mode)} onClick={() =>
                setMapping(currentQuestion, { status: 'mapped', confirmed: true, regions: [...mapping.regions.filter(region => region.page !== page), { page, box: fullPage }] })}>Use page {page}</button>
              {!currentMatch && <button className="button secondary compact" disabled={Boolean(busy)} onClick={() =>
                setMapping(currentQuestion, { status: 'blank', confirmed: true, regions: [] }, true)}>Confirm blank</button>}
            </div>}
            {mapping.status === 'excluded' ? <p className="muted">Excluded by the exam’s choice rule.</p> : <>
              {currentResult && <GradeComments result={currentResult} question={currentQuestion} />}
              {(currentResult || currentMatch) && <button className="button secondary compact" disabled={Boolean(busy)} onClick={() => setEditing(currentQuestion)}><Pencil size={15} />
                {currentResult ? 'Edit marks and comments' : 'Enter marks manually'}</button>}
            </>}
          </div>}
          <div className="question-nav">
            <button aria-label="Previous question" className="icon-button" disabled={rubric.questions.indexOf(currentQuestion!) <= 0} onClick={() => select(rubric.questions[rubric.questions.indexOf(currentQuestion!) - 1])}><ArrowLeft size={17} /></button>
            <button aria-label="Next question" className="icon-button" disabled={rubric.questions.indexOf(currentQuestion!) >= rubric.questions.length - 1} onClick={() => select(rubric.questions[rubric.questions.indexOf(currentQuestion!) + 1])}><ArrowRight size={17} /></button>
          </div>
        </section>
      </div>
      {report && <div className="feedback-grid">
        <section className="panel padded"><h2>Strengths</h2>{report.strengths.length ? <ul>{report.strengths.map((line, i) => <li key={i}>{line}</li>)}</ul> : <p className="muted">No full-credit criteria to highlight.</p>}</section>
        <section className="panel padded"><h2>Areas to improve</h2>{report.improvements.length ? <ul>{report.improvements.map((line, i) => <li key={i}>{line}</li>)}</ul> : <p className="muted">All criteria received full marks.</p>}</section>
      </div>}
    </>}
    {deleteControls()}
    {editing && <MarkEditor key={editing.id} question={editing} result={submission.results[editing.id]} busy={Boolean(busy)} failure={failure}
      onClose={() => { if (!busy) setEditing(null) }}
      onSave={async (marks, feedback, comment) => {
        const saved = await mutate('Saving marks…', existing => {
          const edited = teacherResult(teacher, editing, marks, feedback, comment, existing.mappings[editing.id] ?? emptyMapping, existing.results[editing.id])
          return { results: { ...existing.results, [editing.id]: edited } }
        })
        if (saved) setEditing(null)
      }} />}
  </>
}

function Scan({ paper, page, masks, regions, mode, onBox }: {
  paper: AnswerPaper | null; page: number; masks: Region[]; regions: Region[];
  mode: 'answer' | 'mask' | null; onBox: (box: Box) => void;
}) {
  const [image, setImage] = useState('')
  const [error, setError] = useState('')
  const [draw, setDraw] = useState<Box | null>(null)
  const start = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => {
    if (!paper) return
    let current = true
    let url: string | undefined
    setImage('')
    setError('')
    void paper.renderPage(page, masks).then(result => {
      if (!current) return
      url = URL.createObjectURL(result.blob)
      setImage(url)
    }, problem => { if (current) setError(errorMessage(problem)) })
    return () => { current = false; if (url) URL.revokeObjectURL(url) }
  }, [paper, page, masks])
  const boxAt = (event: PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect()
    const clamp = (value: number) => Math.max(0, Math.min(1, value))
    return { x: clamp((event.clientX - bounds.left) / bounds.width), y: clamp((event.clientY - bounds.top) / bounds.height) }
  }
  const area = (event: PointerEvent<HTMLDivElement>): Box | null => {
    if (!start.current) return null
    const end = boxAt(event)
    return { x: Math.min(start.current.x, end.x), y: Math.min(start.current.y, end.y),
      width: Math.abs(end.x - start.current.x), height: Math.abs(end.y - start.current.y) }
  }
  const position = (box: Box) => ({ left: box.x * 100 + '%', top: box.y * 100 + '%', width: box.width * 100 + '%', height: box.height * 100 + '%' })
  return <div className="scan-area">
    {mode && <p className="scan-instruction"><ScanLine size={16} />{mode === 'mask' ? 'Drag a rectangle over the identifier to mask.' : 'Drag a rectangle around this question’s answer.'}</p>}
    {error ? <Notice tone="error">{error}</Notice> : !image ? <Loading label="Rendering page…" /> : <div className={mode ? 'scan-image selecting' : 'scan-image'}
      onPointerDown={event => {
        if (!mode || event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        start.current = boxAt(event)
      }} onPointerMove={event => { if (mode && start.current) setDraw(area(event)) }}
      onPointerUp={event => { const target = area(event); start.current = null; setDraw(null); if (mode && target && validBox(target)) onBox(target) }}
      onPointerCancel={() => { start.current = null; setDraw(null) }}>
      <img draggable={false} src={image} alt={'Handwritten answer sheet page ' + page} />
      {regions.filter(region => region.page === page).map((region, i) => <span key={i} className="scan-highlight" style={position(region.box)} />)}
      {draw && <span className={'scan-highlight drawing ' + (mode === 'mask' ? 'masking' : '')} style={position(draw)} />}
    </div>}
  </div>
}

function GradeComments({ question, result }: { question: RubricQuestion; result: QuestionResult }) {
  const Icon = result.source === 'device' ? Cpu : result.source === 'cloud' ? Cloud : UserRound
  return <div className="grade-comments">
    <span className="chip good"><Icon size={14} /> {result.source === 'device' ? 'On-device AI' : result.source === 'cloud' ? 'Cloud AI' : 'Teacher'}</span>
    <p>{result.comment}</p>
    <ul>{result.criteria.map(grade => <li key={grade.criterionId}>
      <strong>{grade.marks} / {question.criteria.find(criterion => criterion.id === grade.criterionId)?.maxMarks}</strong>
      <span>{grade.feedback}{grade.evidence && <small>Page {grade.page} · “{grade.evidence}”</small>}</span>
    </li>)}</ul>
  </div>
}

function MarkEditor({ question, result, busy, failure, onSave, onClose }: {
  question: RubricQuestion; result?: QuestionResult; busy: boolean; failure: string;
  onSave: (marks: number[], feedback: string[], comment: string) => void; onClose: () => void;
}) {
  const existing = (criterionId: string) => result?.criteria.find(item => item.criterionId === criterionId)
  const [marks, setMarks] = useState(question.criteria.map(criterion => String(existing(criterion.id)?.marks ?? '')))
  const [feedback, setFeedback] = useState(question.criteria.map(criterion => existing(criterion.id)?.feedback ?? ''))
  const [comment, setComment] = useState(result?.comment ?? '')
  function submit(event: FormEvent) {
    event.preventDefault()
    if (marks.every(mark => mark !== '')) onSave(marks.map(Number), feedback, comment)
  }
  return <Modal title={'Edit marks · Question ' + question.label} onClose={onClose}>
    <form className="form-stack" onSubmit={submit}>
      {question.criteria.map((criterion, index) => <div key={criterion.id} className="manual-criterion">
        <p>{criterion.description}</p><div className="field-row">
          <label>Marks out of {criterion.maxMarks}<input required type="number" min="0" max={criterion.maxMarks} step=".01" value={marks[index]}
            onChange={event => setMarks(values => values.map((value, i) => i === index ? event.target.value : value))} /></label>
          <label>Criterion feedback<input maxLength={600} value={feedback[index]}
            onChange={event => setFeedback(values => values.map((value, i) => i === index ? event.target.value : value))} /></label></div>
      </div>)}
      <label>Overall comment<textarea required maxLength={1000} value={comment} onChange={event => setComment(event.target.value)} /></label>
      {failure && <Notice tone="error">{failure}</Notice>}
      <div className="form-actions"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="button primary" disabled={busy || !comment.trim()}><FileCheck2 size={16} /> Save marks</button></div>
    </form>
  </Modal>
}
