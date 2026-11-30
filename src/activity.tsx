import { useEffect, useState } from 'react'
import { getFunctions, httpsCallable } from 'firebase/functions'
import { Activity, LogIn, RefreshCw } from 'lucide-react'
import type { Platform } from './firebase'
import { Loading, Notice, PageHeader } from './ui'
import './activity.css'

type Period = '24h' | '7d'
type CountField = 'pageRequests' | 'approvedSignIns'

interface ActivityRow {
  startTime: number
  pageRequests: number | null
  approvedSignIns: number | null
}

interface ActivityReport {
  period: Period
  asOf: number
  rows: ActivityRow[]
}

function activityTotal(rows: ActivityRow[], field: CountField) {
  return rows.some(row => row[field] === null)
    ? null
    : rows.reduce((sum, row) => sum + (row[field] ?? 0), 0)
}

export function ActivityMonitor({ platform }: { platform: Platform }) {
  const [period, setPeriod] = useState<Period>('24h')
  const [refresh, setRefresh] = useState(0)
  const [report, setReport] = useState<ActivityReport>()
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let active = true
    setFailed(false)
    setReport(undefined)
    const functions = getFunctions(platform.auth.app, import.meta.env.VITE_FIREBASE_FUNCTIONS_REGION?.trim() || 'us-central1')
    const load = httpsCallable<{ period: Period }, ActivityReport>(functions, 'getWorkspaceActivity', { timeout: 22_000 })
    void load({ period }).then(({ data }) => {
      if (active) setReport(data)
    }, () => {
      if (active) setFailed(true)
    })
    return () => { active = false }
  }, [platform, period, refresh])

  const requests = report ? activityTotal(report.rows, 'pageRequests') : null
  const signIns = report ? activityTotal(report.rows, 'approvedSignIns') : null
  const formatInterval = new Intl.DateTimeFormat(undefined, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  })
  const lastActivity = report?.rows.filter(row => (row.pageRequests ?? 0) > 0 || (row.approvedSignIns ?? 0) > 0).at(-1)

  return <>
    <PageHeader title="Activity" description="Monitor visits to the hosted workspace and approved sign-ins." />
    <div className="activity-toolbar">
      <label htmlFor="activity-period">Time range</label>
      <select id="activity-period" value={period} onChange={event => setPeriod(event.target.value as Period)}>
        <option value="24h">Past 24 hours</option>
        <option value="7d">Past 7 days</option>
      </select>
      <button className="button secondary" disabled={!report && !failed} onClick={() => setRefresh(value => value + 1)}>
        <RefreshCw size={16} /> Refresh
      </button>
    </div>
    {failed ? <Notice tone="warning">Could not load activity. Please refresh to try again.</Notice>
      : !report ? <Loading label="Loading workspace activity…" /> : <>
        <div className="activity-summary">
          <section className="panel padded activity-stat" aria-label="Page requests">
            <Activity size={22} />
            <div><h2>Page requests</h2><strong>{requests?.toLocaleString() ?? 'Unavailable'}</strong>
              <p className="muted">Requests for the hosted app, including repeat visits.</p></div>
          </section>
          <section className="panel padded activity-stat" aria-label="Approved sign-ins">
            <LogIn size={22} />
            <div><h2>Approved sign-ins</h2><strong>{signIns?.toLocaleString() ?? 'Unavailable'}</strong>
              <p className="muted">Workspace sign-ins approved by the access checks.</p></div>
          </section>
        </div>
        <section className="panel padded">
          <h2 className="section-title">Traffic over time</h2>
          <p className="muted activity-detail">Times use {formatInterval.resolvedOptions().timeZone}. Hosting and sign-in events can appear with a delay.
            {lastActivity && <> Latest recorded activity window began {formatInterval.format(lastActivity.startTime)}.</>}
          </p>
          <div className="table-scroll"><table className="activity-table">
            <thead><tr><th scope="col">{period === '24h' ? 'Hour starting' : 'Day starting'}</th><th scope="col">Page requests</th><th scope="col">Approved sign-ins</th></tr></thead>
            <tbody>{[...report.rows].reverse().map(row => <tr key={row.startTime}>
              <td>{formatInterval.format(row.startTime)}</td>
              <td>{row.pageRequests?.toLocaleString() ?? '—'}</td>
              <td>{row.approvedSignIns?.toLocaleString() ?? '—'}</td>
            </tr>)}</tbody>
          </table></div>
        </section>
      </>}
  </>
}
