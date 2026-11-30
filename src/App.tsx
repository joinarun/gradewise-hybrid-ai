import { lazy, Suspense, useEffect, useMemo, useState, type FormEvent } from 'react'
import { Activity, BookOpen, Check, ChevronDown, Cloud, Cpu, FileCheck2, GraduationCap, LayoutGrid, LogOut, Plus, Settings2, ShieldCheck, UsersRound } from 'lucide-react'
import { ActivityMonitor } from './activity'
import { createGradingAI } from './ai'
import { initializePlatform, signInErrorMessage, signInTeacher, watchTeacher } from './firebase'
import { Exams, ExamDetail, NewExam } from './exams'
import { AttemptList, Loading, Notice, PageHeader, SourceMix, errorMessage, useData } from './ui'
import type { DeviceStatus, Teacher } from './types'
import type { Workspace } from './workspace'

const PaperDetail = lazy(() => import('./paper').then(module => ({ default: module.PaperDetail })))
const getRoute = () => window.location.hash.slice(1) || '/exams'
const isMobileBuild = import.meta.env.MODE === 'mobile'
const platform = initializePlatform()
let sample: Promise<Workspace> | undefined

function Brand() {
  return <a className="brand" href="#/exams" aria-label="GradeWise home">
    <span className="brand-mark"><GraduationCap size={25} strokeWidth={2.1} /></span><span>GradeWise</span>
  </a>
}

export default function App() {
  const [route, setRoute] = useState(getRoute)
  const [teacher, setTeacher] = useState<Teacher | null>(null)
  const [authLoading, setAuthLoading] = useState(Boolean(platform))
  const [isSample, setIsSample] = useState(!platform)
  const [sampleWorkspace, setSampleWorkspace] = useState<Workspace | null>(null)
  const [error, setError] = useState('')
  const [signingIn, setSigningIn] = useState(false)
  const [profileMenu, setProfileMenu] = useState(false)
  const [offlineReady, setOfflineReady] = useState(false)

  useEffect(() => {
    if (import.meta.env.MODE !== 'pages' || !import.meta.env.PROD || !('serviceWorker' in navigator)) return
    const serviceWorkers = navigator.serviceWorker
    const base = new URL(import.meta.env.BASE_URL, window.location.origin)
    const worker = new URL('service-worker.js', base)
    const updateStatus = () => setOfflineReady(serviceWorkers.controller?.scriptURL === worker.href)
    serviceWorkers.addEventListener('controllerchange', updateStatus)
    updateStatus()
    void serviceWorkers.register(worker, { updateViaCache: 'none' }).catch(updateStatus)
    return () => serviceWorkers.removeEventListener('controllerchange', updateStatus)
  }, [])
  useEffect(() => {
    const navigate = () => { setRoute(getRoute()); setProfileMenu(false); window.scrollTo(0, 0) }
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  }, [])
  useEffect(() => platform ? watchTeacher(platform, user => { setTeacher(user); setAuthLoading(false) }) : undefined, [])
  useEffect(() => {
    if (!isSample) return
    let active = true
    sample ??= import('./demo').then(module => module.createDemoWorkspace())
    void sample.then(workspace => { if (active) setSampleWorkspace(workspace) }, failure => { if (active) setError(errorMessage(failure)) })
    return () => { active = false }
  }, [isSample])
  const workspace = useMemo<Workspace | null>(() => {
    if (isSample) return sampleWorkspace
    if (!platform || !teacher) return null
    const service = platform.ai()
    const gradeAI = createGradingAI(service, import.meta.env.VITE_GRADE_MODEL)
    const rubricAI = createGradingAI(service, import.meta.env.VITE_RUBRIC_MODEL)
    return { repository: platform.repository, ai: { ...gradeAI, generateRubric: rubricAI.generateRubric }, teacher, autoFinalize: platform.autoFinalize }
  }, [isSample, sampleWorkspace, teacher])

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!platform || signingIn) return
    const fields = new FormData(event.currentTarget)
    setError('')
    setSigningIn(true)
    try { await signInTeacher(platform, String(fields.get('identifier') ?? ''), String(fields.get('password') ?? '')) }
    catch (failure) { setError(signInErrorMessage(failure)) }
    finally { setSigningIn(false) }
  }

  if (authLoading && !isSample || isSample && !workspace && !error) return <main className="welcome"><Loading /></main>
  if (!workspace) return <main className="welcome"><div className="welcome-card">
    <Brand />
    <h1>Grade with a rubric you trust.</h1>
    <p>Review AI-generated rubrics, evaluate handwritten work, and see where on-device and cloud AI contributed.</p>
    {error && <Notice tone="error">{error}</Notice>}
    {platform && <form className="welcome-sign-in" method="post" onSubmit={signIn} aria-label="Sign in to GradeWise" aria-busy={signingIn}>
      <label>Username or email<input name="identifier" type="text" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={254} required disabled={signingIn} /></label>
      <label>Password<input name="password" type="password" autoComplete="current-password" required disabled={signingIn} /></label>
      <button className="button primary" type="submit" disabled={signingIn}>{signingIn ? 'Signing in…' : 'Sign in'}</button>
    </form>}
    <button className="button secondary" onClick={() => { setError(''); setIsSample(true) }}>Open sample workspace</button>
  </div></main>

  const [, section, examId, paperSegment, paperId] = route.split('/')
  const canViewActivity = Boolean(platform && !workspace.sample && workspace.teacher.canViewActivity === true)
  const screen = section === 'activity' ? 'activity' : section === 'usage' ? 'usage' : section === 'settings' ? 'settings' : 'exams'
  const initials = workspace.teacher.name.split(' ').slice(0, 2).map(name => name[0]).join('').toUpperCase()
  return <div className="shell">
    <aside className="sidebar">
      <Brand />
      <span className="rail-label">Teacher workspace</span>
      <nav aria-label="Workspace">
        <a href="#/exams" className={screen === 'exams' ? 'active' : ''} aria-current={screen === 'exams' ? 'page' : undefined}><LayoutGrid size={19} />Exams</a>
        <a href="#/usage" className={screen === 'usage' ? 'active' : ''} aria-current={screen === 'usage' ? 'page' : undefined}><Activity size={19} />AI usage</a>
        {canViewActivity && <a href="#/activity" className={screen === 'activity' ? 'active' : ''} aria-current={screen === 'activity' ? 'page' : undefined}><UsersRound size={19} />Activity</a>}
        <a href="#/settings" className={screen === 'settings' ? 'active' : ''} aria-current={screen === 'settings' ? 'page' : undefined}><Settings2 size={19} />Settings</a>
      </nav>
      <div className="rail-bottom"><ShieldCheck size={17} />{workspace.sample ? 'Synthetic sample data' : 'Private teacher records'}</div>
    </aside>
    <div className="workspace">
      <header className="topbar">
        <div className="top-location"><BookOpen size={17} /><span>GradeWise</span><span className="top-divider">/</span><strong>{screen === 'exams' ? 'Exams' : screen === 'usage' ? 'AI usage' : screen === 'activity' ? 'Activity' : 'Settings'}</strong></div>
        <div className="top-actions">
          {workspace.sample ? <span className="sample-label"><span />Sample workspace</span> : <span className="production-label"><ShieldCheck size={14} /> School workspace</span>}
          {(offlineReady || isMobileBuild) && <span className="production-label" role="status"><Check size={14} />Offline ready</span>}
          <div className="profile-wrap"><button className="profile" onClick={() => setProfileMenu(value => !value)} aria-expanded={profileMenu} aria-label="Account options">
            <span className="avatar">{initials}</span><span>{workspace.teacher.name}</span><ChevronDown size={14} />
          </button>
          {profileMenu && <div className="profile-menu">
            <span>{workspace.teacher.email}</span>
            {platform && <button onClick={() => {
              setProfileMenu(false)
              if (isSample) { setIsSample(false); window.location.hash = '/exams' }
              else void platform.auth.signOut().catch(failure => setError(errorMessage(failure)))
            }}><LogOut size={15} />{isSample ? 'Return to school sign-in' : 'Sign out'}</button>}
          </div>}</div>
        </div>
      </header>
      <main className="content" key={route + workspace.teacher.uid}>
        {screen === 'activity' ? (canViewActivity && platform ? <ActivityMonitor platform={platform} />
          : <><PageHeader title="Activity" /><Notice>This page is available to workspace organizers.</Notice></>)
          : screen === 'usage' ? <Usage workspace={workspace} />
          : screen === 'settings' ? <Settings workspace={workspace} />
          : examId === 'new' ? <NewExam workspace={workspace} />
          : examId && paperSegment === 'papers' && paperId ? <Suspense fallback={<Loading label="Opening answer paper…" />}><PaperDetail workspace={workspace} examId={examId} paperId={paperId} /></Suspense>
          : examId ? <ExamDetail workspace={workspace} examId={examId} />
          : <Exams workspace={workspace} />}
      </main>
    </div>
  </div>
}

function Usage({ workspace }: { workspace: Workspace }) {
  const { repository } = workspace
  const { data, error } = useData(async () => {
    const exams = await repository.listExams()
    const records = await Promise.all(exams.filter(exam => !exam.maintenance).map(async exam => {
      const [attempts, papers] = await Promise.all([repository.listAttempts(exam.id), repository.listSubmissions(exam.id)])
      const paperRecords = await Promise.all(papers.filter(paper => !paper.maintenance).map(async paper => ({ paper, attempts: await repository.listAttempts(exam.id, paper.id) })))
      return { attempts, paperRecords }
    }))
    return {
      attempts: records.flatMap(record => [...record.attempts, ...record.paperRecords.flatMap(paper => paper.attempts)]),
      sources: records.flatMap(record => record.paperRecords.flatMap(({ paper }) =>
        Object.entries(paper.results).filter(([id]) => paper.mappings[id]?.status !== 'excluded').map(([, result]) => result.source))),
    }
  }, workspace.teacher.uid)
  return <>
    <PageHeader title="AI usage" description="See where answers were graded and how many requests each stage used." />
    {workspace.sample && <Notice>Sample usage is simulated.</Notice>}
    {error ? <Notice tone="error">{error}</Notice> : !data ? <Loading /> : <div className="stack">
      <section className="panel padded"><h2>Question grades by source</h2>
        <SourceMix device={data.sources.filter(item => item === 'device').length} cloud={data.sources.filter(item => item === 'cloud').length} teacher={data.sources.filter(item => item === 'teacher').length} />
      </section>
      <section className="panel padded"><h2>Inference requests</h2><p className="muted">Completed responses include results the app rejected. Unconfirmed requests lack a returned inference source.</p><AttemptList attempts={data.attempts} /></section>
    </div>}
  </>
}

function Settings({ workspace }: { workspace: Workspace }) {
  const [status, setStatus] = useState<DeviceStatus | null>(null)
  const [progress, setProgress] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { void workspace.ai.deviceStatus().then(setStatus).catch(() => setStatus('unavailable')) }, [workspace.ai])
  function prepare() {
    setBusy(true)
    setError('')
    void workspace.ai.prepareDevice(setProgress).then(() => workspace.ai.deviceStatus()).then(setStatus)
      .catch(failure => setError(errorMessage(failure))).finally(() => setBusy(false))
  }
  return <>
    <PageHeader title="Settings" description={isMobileBuild ? 'See how grading works in the offline sample.' : 'Manage this browser’s grading capabilities.'} />
    <div className="stack">
      <section className="panel padded settings-row">
        <div className="icon-tile"><Cpu size={23} /></div><div><h2>On-device AI</h2>
          <p className="muted">{workspace.sample ? 'Simulated in this sample workspace.' : status === 'ready' ? 'The browser model is ready.' : status === 'unavailable' ? 'This browser does not currently expose the required Chrome desktop model.' : 'Prepare the browser model to grade eligible answers on this device.'}</p>
          {error && <Notice tone="warning">{error}</Notice>}
        </div>
        {!workspace.sample && <button className="button secondary" disabled={busy || status === 'ready' || status === 'unavailable' || !status} onClick={prepare}>{busy ? 'Preparing ' + Math.round(progress * 100) + '%' : status === 'ready' ? 'Ready' : 'Prepare model'}</button>}
      </section>
      <section className="panel padded settings-row"><div className="icon-tile teal"><Cloud size={23} /></div><div><h2>Cloud fallback</h2><p className="muted">{workspace.sample ? 'Cloud responses are simulated.' : 'GradeWise sends selected answer images to Gemini when the browser cannot confidently grade them.'}</p></div></section>
      <section className="panel padded settings-row"><div className="icon-tile"><FileCheck2 size={23} /></div><div><h2>Automatic finalization</h2><p className="muted">{workspace.autoFinalize ? 'Enabled for papers with resolved marks and page matches.' : 'Teacher approval is required until the grading benchmark is verified for this build.'}</p></div></section>
    </div>
    <a className="button secondary settings-return" href="#/exams"><Plus size={17} /> Go to exams</a>
  </>
}
