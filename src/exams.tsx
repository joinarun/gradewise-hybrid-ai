import { useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowRight, BookOpen, CheckCircle2, ChevronRight, ClipboardList, Cloud, Cpu, Download, FileCheck2, FileText, Plus, Sparkles, Trash2, Upload } from 'lucide-react'
import { recordAttempt, rubricIssues } from './grading'
import { AttemptList, Back, Empty, Loading, Modal, Notice, PageHeader, Status, downloadBlob, errorMessage, formatDate, useData } from './ui'
import type { ChoiceGroup, Exam, RubricDraft, RubricQuestion } from './types'
import type { Workspace } from './workspace'

export function Exams({ workspace }: { workspace: Workspace }) {
  const { data, error } = useData(async () => {
    const exams = await workspace.repository.listExams()
    const records = await Promise.all(exams.map(async exam => ({
      exam, papers: exam.maintenance ? [] : await workspace.repository.listSubmissions(exam.id),
    })))
    return records
  }, workspace.teacher.uid)
  const papers = data?.flatMap(row => row.papers.filter(paper => !paper.maintenance)) ?? []
  const onDevice = papers.reduce((sum, paper) => sum + Object.entries(paper.results).filter(([id, result]) =>
    result.source === 'device' && paper.mappings[id]?.status !== 'excluded').length, 0)
  return <>
    <PageHeader title="Exams" description="Create rubrics, grade handwritten papers, and review results."
      action={<a className="button primary" href="#/exams/new"><Plus size={19} /> New exam</a>} />
    {error ? <Notice tone="error">{error}</Notice> : !data ? <Loading /> : <>
      <section className="stat-grid" aria-label="Workspace totals">
        <div className="panel stat"><div className="stat-label">Exams <span className="icon-tile"><BookOpen size={20} /></span></div><strong>{data.length}</strong><p>{data.filter(row => row.exam.rubricVersionId && !row.exam.maintenance).length} with approved rubrics</p></div>
        <div className="panel stat"><div className="stat-label">Finalized papers <span className="icon-tile teal"><FileCheck2 size={20} /></span></div><strong>{papers.filter(paper => paper.status === 'finalized').length}</strong><p>{papers.length} {papers.length === 1 ? 'paper' : 'papers'} uploaded</p></div>
        <div className="panel stat"><div className="stat-label">On-device grades <span className="icon-tile amber"><Cpu size={20} /></span></div><strong>{onDevice}</strong><p>Questions graded in the browser</p></div>
      </section>
      <section className="panel">
        <div className="panel-heading"><div><h2>All exams</h2><p>Open an exam to manage its rubric and student papers.</p></div></div>
        {data.length ? <div className="table-scroll"><table>
          <thead><tr><th>Exam</th><th>Rubric</th><th>Papers</th><th>Created</th><th><span className="sr-only">Open exam</span></th></tr></thead>
          <tbody>{data.map(({ exam, papers: examPapers }) => <tr key={exam.id}>
            <td><a className="item-link" href={'#/exams/' + exam.id}><span className="icon-tile small"><ClipboardList size={18} /></span>{exam.title}</a></td>
            <td><span className={exam.rubricVersionId && !exam.maintenance ? 'chip good' : 'chip'}>{exam.maintenance
              ? (exam.maintenance === 'uploading' ? 'Uploading' : 'Needs cleanup')
              : exam.rubricVersionId ? <><CheckCircle2 size={13} /> Approved</> : 'Needs rubric'}</span></td>
            <td>{examPapers.length}</td><td>{formatDate(exam.createdAt)}</td>
            <td><a className="icon-button" href={'#/exams/' + exam.id} aria-label={'Open ' + exam.title}><ChevronRight size={19} /></a></td>
          </tr>)}</tbody>
        </table></div> : <Empty title="Create your first exam" description="Add the question paper and model answers to draft a grading rubric."><a className="button secondary" href="#/exams/new"><Plus size={17} /> New exam</a></Empty>}
      </section>
      {workspace.sample && <div className="sample-callout"><span className="icon-tile"><Sparkles size={21} /></span><div><strong>Try a full grading run</strong><p>Open the biology assessment and evaluate its sample paper to see the marks, corrected PDF, and AI usage.</p></div>
        {data.length > 0 && <a className="button secondary" href={'#/exams/' + data[0].exam.id}>Open sample <ArrowRight size={16} /></a>}
      </div>}
    </>}
  </>
}

export function NewExam({ workspace }: { workspace: Workspace }) {
  const [title, setTitle] = useState('')
  const [question, setQuestion] = useState<File>()
  const [model, setModel] = useState<File>()
  const [sample, setSample] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function create(event: FormEvent) {
    event.preventDefault()
    if (!title.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      const { validateExamDocuments } = await import('./documents')
      const files = workspace.sample && sample ? [workspace.sample.question, workspace.sample.model] as const
        : question && model ? await validateExamDocuments(question, model)
        : null
      if (!files) throw new Error('Choose both exam documents.')
      const exam = await workspace.repository.createExam(title.trim(), ...files)
      window.location.hash = '/exams/' + exam.id
    } catch (failure) { setError(errorMessage(failure)) }
    finally { setBusy(false) }
  }
  return <>
    <Back href="#/exams">All exams</Back>
    <PageHeader title="New exam" description="Add the materials GradeWise will use to draft a rubric." />
    <form className="panel padded form-stack narrow" onSubmit={create}>
      <label>Exam title<input autoFocus required value={title} maxLength={160} onChange={event => setTitle(event.target.value)} placeholder="e.g. Biology midterm" /></label>
      {workspace.sample && <button type="button" className="button secondary" onClick={() => { setSample(true); setTitle(value => value || 'Biology practice assessment') }}><FileText size={17} /> Use sample documents</button>}
      <div className="upload-grid">
        <FileField label="Question paper" accept=".pdf,.doc,.docx" fileName={sample ? workspace.sample?.question.name : question?.name} onFile={setQuestion} disabled={Boolean(workspace.sample)} />
        <FileField label="Model answer paper" accept=".pdf,.doc,.docx" fileName={sample ? workspace.sample?.model.name : model?.name} onFile={setModel} disabled={Boolean(workspace.sample)} />
      </div>
      <p className="muted">PDF, DOC, and DOCX · 12 MiB combined</p>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="form-actions"><a className="button secondary" href="#/exams">Cancel</a><button className="button primary" disabled={busy || !title.trim() || !(sample || question && model)}>{busy ? 'Creating exam…' : 'Create exam'}</button></div>
    </form>
  </>
}

export function FileField({ label, accept, fileName, onFile, disabled }: {
  label: string; accept: string; fileName?: string; onFile: (file: File | undefined) => void; disabled?: boolean
}) {
  return <label className={'file-field' + (disabled ? ' file-disabled' : '')}>
    <span className="icon-tile"><Upload size={19} /></span>
    <span>{label}<small>{fileName || (disabled ? 'Select the sample file' : 'Choose a file')}</small></span>
    <input aria-label={label} type="file" accept={accept} onChange={event => onFile(event.target.files?.[0])} disabled={disabled} />
  </label>
}

const text = (value: unknown) => typeof value === 'string' ? value : ''
function editableRubric(value: RubricDraft): RubricDraft {
  const safeId = (id: unknown, fallback: string) => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(id) &&
    !Object.hasOwn(Object.prototype, id) ? id : fallback
  const questions = Array.isArray(value?.questions) ? value.questions.slice(0, 60).map((question, index) => ({
    id: safeId(question?.id, 'question-' + (index + 1)), label: text(question?.label),
    prompt: text(question?.prompt), modelAnswer: text(question?.modelAnswer), maxMarks: Number(question?.maxMarks) || 0,
    kind: question?.kind === 'prose' || question?.kind === 'diagram' || question?.kind === 'equation' ? question.kind : 'other' as const,
    criteria: Array.isArray(question?.criteria) ? question.criteria.slice(0, 12).map((criterion, i) => ({
      id: safeId(criterion?.id, 'criterion-' + (i + 1)), description: text(criterion?.description), maxMarks: Number(criterion?.maxMarks) || 0,
    })) : [],
  })) : []
  const choiceGroups = Array.isArray(value?.choiceGroups) ? value.choiceGroups.filter(group => group && Array.isArray(group.questionIds)).map((group, index) => ({
    id: safeId(group.id, 'group-' + (index + 1)), requiredCount: Number(group.requiredCount) || 1, questionIds: group.questionIds.filter(id => typeof id === 'string'),
    instruction: text(group.instruction),
  })) : []
  return { questions, choiceGroups, issues: Array.isArray(value?.issues) ? value.issues.filter(issue => typeof issue === 'string').slice(0, 20) : [] }
}

export function ExamDetail({ workspace, examId }: { workspace: Workspace; examId: string }) {
  const { repository, ai } = workspace
  const { data, error, refresh } = useData(async () => {
    const exam = await repository.getExam(examId)
    if (exam.maintenance) return { exam, papers: [], rubric: undefined, attempts: [] }
    const [papers, attempts] = await Promise.all([
      repository.listSubmissions(examId), repository.listAttempts(examId),
    ])
    const rubric = exam.rubricVersionId ? await repository.getRubric(examId, exam.rubricVersionId) : undefined
    return { exam, papers, rubric, attempts }
  }, examId)
  const [tab, setTab] = useState<'rubric' | 'papers' | 'usage'>('papers')
  const [draft, setDraft] = useState<RubricDraft | null>(null)
  const [busy, setBusy] = useState('')
  const [failure, setFailure] = useState('')
  const [upload, setUpload] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const exam = data?.exam
  async function action(name: string, task: () => Promise<void>) {
    if (busy) return
    setFailure('')
    setBusy(name)
    try { await task() }
    catch (caught) { setFailure(errorMessage(caught)) }
    finally { setBusy('') }
  }
  async function generate() {
    if (!exam) return
    setTab('rubric')
    await action('Generating rubric…', async () => {
      const [questionBlob, modelBlob] = await Promise.all([repository.readFile(exam.questionFile), repository.readFile(exam.modelFile)])
      const response = await recordAttempt(repository, examId, undefined, { stage: 'rubric', route: 'cloud' },
        () => ai.generateRubric({ ...exam.questionFile, blob: questionBlob }, { ...exam.modelFile, blob: modelBlob }),
        value => rubricIssues(value)[0] ?? null)
      if (!response || response.source !== 'cloud') throw new Error('The cloud model could not draft the rubric. Try again.')
      setDraft(editableRubric(response.value))
      refresh()
    })
  }
  const activeTab = !data?.rubric && tab === 'papers' ? 'rubric' : tab
  return <>
    <Back href="#/exams">All exams</Back>
    <PageHeader title={exam?.title ?? 'Exam'} description={exam ? 'Created ' + formatDate(exam.createdAt) : undefined}
      action={data?.rubric && <button className="button primary" onClick={() => setUpload(true)}><Upload size={17} /> Upload paper</button>} />
    {error && <Notice tone="error">{error}</Notice>}
    {failure && <Notice tone="error">{failure}</Notice>}
    {busy && <Loading label={busy} />}
    {data && exam && <>
      {exam.maintenance ? <Notice tone="warning">{exam.maintenance === 'uploading'
        ? 'The files are still uploading. If the upload was interrupted, delete the exam after its 10-minute upload window.'
        : 'Cleanup is incomplete. Retry deletion to remove this exam and its files.'}</Notice> : <>
      <div className="tabs" aria-label="Exam sections">{(['papers', 'rubric', 'usage'] as const).map(id =>
        <button key={id} className={activeTab === id ? 'active' : ''} aria-pressed={activeTab === id} disabled={id === 'papers' && !data.rubric} onClick={() => setTab(id)}>
          {id === 'papers' ? 'Student papers' : id === 'rubric' ? 'Rubric' : 'Rubric usage'}</button>)}</div>
      {activeTab === 'papers' && <section className="panel">
        <div className="panel-heading"><div><h2>Student papers</h2><p>Each submission is graded with the rubric approved at upload.</p></div></div>
        {data.papers.length ? <div className="table-scroll"><table>
          <thead><tr><th>Student reference</th><th>Status</th><th>Pages</th><th>Uploaded</th><th><span className="sr-only">Open paper</span></th></tr></thead>
          <tbody>{data.papers.map(paper => <tr key={paper.id}>
            <td><a className="item-link" href={'#/exams/' + exam.id + '/papers/' + paper.id}><span className="icon-tile small"><FileText size={17} /></span>{paper.studentReference}</a></td>
            <td>{paper.maintenance ? <span className="chip">{paper.maintenance === 'uploading' ? 'Uploading' : 'Needs cleanup'}</span> : <Status status={paper.status} />}</td><td>{paper.pageCount}</td><td>{formatDate(paper.createdAt)}</td>
            <td><a className="icon-button" href={'#/exams/' + exam.id + '/papers/' + paper.id} aria-label={'Open paper ' + paper.studentReference}><ChevronRight size={19} /></a></td>
          </tr>)}</tbody>
        </table></div> : <Empty title="No papers uploaded" description="Upload a handwritten PDF to evaluate it against the approved rubric."><button className="button secondary" onClick={() => setUpload(true)}><Upload size={17} /> Upload paper</button></Empty>}
      </section>}
      {activeTab === 'rubric' && <div className="stack">
        {draft ? <RubricEditor initial={draft} busy={Boolean(busy)} onCancel={() => setDraft(null)} onSave={next =>
          action('Saving rubric…', async () => {
            await repository.approveRubric(examId, { questions: next.questions, choiceGroups: next.choiceGroups })
            setDraft(null)
            setTab('papers')
            refresh()
          })} /> : data.rubric ? <section className="panel padded">
          <div className="panel-top"><div><h2>Approved rubric</h2><p className="muted">Approved {formatDate(data.rubric.createdAt)}</p></div>
            <button className="button secondary" onClick={() => setDraft(editableRubric(data.rubric!))}>Edit rubric</button></div>
          <div className="question-summary">{data.rubric.questions.map(question => <details key={question.id}>
            <summary><span>{question.label} · {question.prompt}</span><span>{question.maxMarks} marks</span></summary>
            <p>{question.modelAnswer}</p><ul>{question.criteria.map(criterion => <li key={criterion.id}>{criterion.description} ({criterion.maxMarks})</li>)}</ul>
          </details>)}</div>
        </section> : <section className="panel"><Empty title="Create a grading rubric" description="Generate a draft from the exam documents, then review the questions and mark allocations.">
          <button className="button primary" disabled={Boolean(busy)} onClick={generate}><Sparkles size={17} /> Generate rubric</button>
        </Empty></section>}
        <section className="panel padded"><h2>Exam documents</h2><div className="button-group">{[exam.questionFile, exam.modelFile].map(file =>
          <button key={file.path} className="button secondary" disabled={Boolean(busy)}
            onClick={() => action('Downloading…', async () => downloadBlob(await repository.readFile(file), file.name))}><Download size={16} /> {file.name}</button>)}</div></section>
      </div>}
      {activeTab === 'usage' && <section className="panel padded"><div className="panel-top"><h2>Rubric requests</h2><Cloud size={20} /></div><AttemptList attempts={data.attempts} /></section>}
      {upload && <UploadPaper workspace={workspace} exam={exam} onClose={() => setUpload(false)} />}
      </>}
      <div className="danger-footer"><button className="button text-danger" disabled={Boolean(busy)} onClick={() => setDeleting(true)}><Trash2 size={16} /> {exam.maintenance === 'deleting' ? 'Retry deletion' : 'Delete exam'}</button></div>
      {deleting && <Modal title="Delete this exam?" onClose={() => { if (!busy) setDeleting(false) }}>
        <p>GradeWise will remove the exam documents, rubrics, and all student papers and results for this exam.</p>
        {failure && <Notice tone="error">{failure}</Notice>}
        <div className="form-actions"><button className="button secondary" disabled={Boolean(busy)} onClick={() => setDeleting(false)}>Cancel</button><button className="button danger" disabled={Boolean(busy)} onClick={() => action('Deleting exam…', async () => {
          await repository.deleteExam(exam.id)
          window.location.hash = '/exams'
        })}>{busy || 'Delete exam'}</button></div>
      </Modal>}
    </>}
  </>
}

function UploadPaper({ workspace, exam, onClose }: { workspace: Workspace; exam: Exam; onClose: () => void }) {
  const [reference, setReference] = useState('')
  const [file, setFile] = useState<File>()
  const [sample, setSample] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function upload(event: FormEvent) {
    event.preventDefault()
    const input = sample ? workspace.sample?.paper : file && { name: file.name, mimeType: 'application/pdf', blob: file }
    if (!input || !reference.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      const { openAnswerPaper } = await import('./documents')
      const paper = await openAnswerPaper(input.blob)
      const pageCount = paper.pageCount
      await paper.close()
      const submission = await workspace.repository.createSubmission(exam, reference.trim(), input, pageCount)
      window.location.hash = '/exams/' + exam.id + '/papers/' + submission.id
    } catch (failure) { setError(errorMessage(failure)) }
    finally { setBusy(false) }
  }
  return <Modal title="Upload handwritten paper" onClose={() => { if (!busy) onClose() }}>
    <form className="form-stack" onSubmit={upload}>
      <label>Student reference<input value={reference} onChange={event => setReference(event.target.value)} maxLength={100} required placeholder="e.g. student ID" /></label>
      {workspace.sample && <button type="button" className="button secondary" onClick={() => { setSample(true); setReference(value => value || 'DEMO-1025') }}><FileText size={16} /> Use sample paper</button>}
      <FileField label="Handwritten answer PDF" accept=".pdf" fileName={sample ? workspace.sample?.paper.name : file?.name} onFile={setFile} disabled={Boolean(workspace.sample)} />
      <p className="muted">PDF · Up to 30 MiB and 30 pages</p>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="form-actions"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>Cancel</button><button className="button primary" disabled={busy || !reference.trim() || !(file || sample)}>{busy ? 'Uploading…' : 'Upload paper'}</button></div>
    </form>
  </Modal>
}

function RubricEditor({ initial, busy, onSave, onCancel }: { initial: RubricDraft; busy: boolean; onSave: (draft: RubricDraft) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(initial)
  const [acknowledged, setAcknowledged] = useState(false)
  const [issues, setIssues] = useState<string[]>([])
  const check = (event: FormEvent) => {
    event.preventDefault()
    const problems = rubricIssues(draft)
    setIssues(problems)
    if (!problems.length && (acknowledged || !draft.issues?.length)) onSave(draft)
  }
  const patchQuestion = (index: number, patch: Partial<RubricQuestion>) => setDraft(value => ({ ...value, questions: value.questions.map((question, i) => i === index ? { ...question, ...patch } : question) }))
  const patchGroup = (index: number, patch: Partial<ChoiceGroup>) => setDraft(value => ({ ...value, choiceGroups: value.choiceGroups.map((group, i) => i === index ? { ...group, ...patch } : group) }))
  return <form className="panel padded form-stack" onSubmit={check}>
    <div><h2>Review rubric</h2><p className="muted">Check the model answers and confirm the mark allocations before approving.</p></div>
    {!!draft.issues?.length && <Notice tone="warning"><strong>Check the exam documents</strong><ul>{draft.issues.map((issue, i) => <li key={i}>{issue}</li>)}</ul>
      <label className="check-label"><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} /> I reviewed these source notes.</label></Notice>}
    {draft.questions.map((question, index) => <details key={index} className="rubric-question" open={index === 0 || undefined}>
      <summary><span>Question {question.label || index + 1}</span><span>{question.maxMarks} marks</span></summary>
      <div className="form-stack subform">
        <div className="field-row"><label>Label<input required maxLength={48} value={question.label} onChange={event => patchQuestion(index, { label: event.target.value })} /></label>
          <label>Answer type<select value={question.kind} onChange={event => patchQuestion(index, { kind: event.target.value as RubricQuestion['kind'] })}>
            <option value="prose">Prose</option><option value="equation">Equation</option><option value="diagram">Diagram</option><option value="other">Other</option>
          </select></label>
          <label>Maximum marks<input required type="number" min=".01" max="1000" step=".01" value={question.maxMarks} onChange={event => patchQuestion(index, { maxMarks: Number(event.target.value) })} /></label></div>
        <label>Question<textarea required value={question.prompt} maxLength={2400} onChange={event => patchQuestion(index, { prompt: event.target.value })} /></label>
        <label>Model answer<textarea required value={question.modelAnswer} maxLength={5000} onChange={event => patchQuestion(index, { modelAnswer: event.target.value })} /></label>
        <h3>Scoring criteria</h3>
        {question.criteria.map((criterion, i) => <div key={i} className="criterion-fields">
          <label>Criterion {i + 1}<input required value={criterion.description} maxLength={900} onChange={event => patchQuestion(index, { criteria: question.criteria.map((entry, j) => j === i ? { ...entry, description: event.target.value } : entry) })} /></label>
          <label>Marks<input required type="number" min=".01" step=".01" value={criterion.maxMarks} onChange={event => patchQuestion(index, { criteria: question.criteria.map((entry, j) => j === i ? { ...entry, maxMarks: Number(event.target.value) } : entry) })} /></label>
          <button className="icon-button" type="button" aria-label={'Remove criterion ' + (i + 1)} onClick={() => patchQuestion(index, { criteria: question.criteria.filter((_, j) => i !== j) })}><Trash2 size={16} /></button>
        </div>)}
        <div className="button-group">
          <button className="button secondary" type="button" disabled={question.criteria.length >= 12} onClick={() => patchQuestion(index, { criteria: [...question.criteria, { id: crypto.randomUUID(), description: '', maxMarks: 1 }] })}><Plus size={16} /> Add criterion</button>
          <button className="button text-danger" type="button" onClick={() => setDraft(value => ({
            ...value, questions: value.questions.filter((_, i) => i !== index),
            choiceGroups: value.choiceGroups.map(group => ({ ...group, questionIds: group.questionIds.filter(id => id !== question.id) })),
          }))}><Trash2 size={16} /> Remove question</button>
        </div>
      </div>
    </details>)}
    <div><button type="button" className="button secondary" disabled={draft.questions.length >= 60} onClick={() => setDraft(value => ({ ...value, questions: [...value.questions, {
      id: crypto.randomUUID(), label: String(value.questions.length + 1), kind: 'prose', prompt: '', modelAnswer: '', maxMarks: 1,
      criteria: [{ id: crypto.randomUUID(), description: '', maxMarks: 1 }],
    }] }))}><Plus size={16} /> Add question</button></div>
    <div><h3>Question choice rules</h3><p className="muted">Use a choice rule when students are asked to answer only a subset of questions.</p></div>
    {draft.choiceGroups.map((group, index) => <div className="form-stack choice-form" key={index}>
      <div className="field-row"><label>Exam instruction<input required value={group.instruction} maxLength={600} onChange={event => patchGroup(index, { instruction: event.target.value })} /></label>
        <label>Required answers<input required type="number" min="1" value={group.requiredCount} onChange={event => patchGroup(index, { requiredCount: Number(event.target.value) })} /></label></div>
      <div className="button-group">{draft.questions.map(question => <label className="check-label" key={question.id}>
        <input type="checkbox" checked={group.questionIds.includes(question.id)} onChange={event => patchGroup(index, { questionIds: event.target.checked ? [...group.questionIds, question.id] : group.questionIds.filter(id => id !== question.id) })} /> Question {question.label}</label>)}</div>
      <div><button type="button" className="button text-danger" onClick={() => setDraft(value => ({ ...value, choiceGroups: value.choiceGroups.filter((_, i) => index !== i) }))}><Trash2 size={15} /> Remove rule</button></div>
    </div>)}
    <div><button type="button" className="button secondary" onClick={() => setDraft(value => ({ ...value, choiceGroups: [...value.choiceGroups, { id: crypto.randomUUID(), requiredCount: 1, questionIds: [], instruction: '' }] }))}><Plus size={16} /> Add choice rule</button></div>
    {issues.length > 0 && <Notice tone="error"><ul>{issues.map((issue, i) => <li key={i}>{issue}</li>)}</ul></Notice>}
    <div className="form-actions"><button type="button" className="button secondary" onClick={onCancel} disabled={busy}>Cancel</button><button className="button primary" disabled={busy || Boolean(draft.issues?.length && !acknowledged)}><CheckCircle2 size={16} /> Approve rubric</button></div>
  </form>
}
