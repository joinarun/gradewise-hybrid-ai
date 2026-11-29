import { useEffect, useRef, useState } from 'react'
import { AlertCircle, ArrowLeft, Cloud, Cpu, FileText, LoaderCircle } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Attempt, SubmissionStatus } from './types'

export const statusText: Record<SubmissionStatus, string> = {
  ready: 'Ready to evaluate',
  grading: 'In progress',
  needs_review: 'Needs review',
  needs_approval: 'Ready to approve',
  finalized: 'Finalized',
}

export function useData<T>(load: () => Promise<T>, key: string) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const [version, setVersion] = useState(0)
  useEffect(() => {
    let current = true
    setData(null)
    setError('')
    void load().then(
      value => { if (current) setData(value) },
      failure => { if (current) setError(errorMessage(failure)) },
    )
    return () => { current = false }
  }, [key, version])
  return { data, error, refresh: () => setVersion(value => value + 1), setData }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong. Try again.'
}

export function Notice({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'error' | 'warning' }) {
  return <div className={'notice notice-' + tone} role={tone === 'error' ? 'alert' : undefined}>
    <AlertCircle size={17} /><div>{children}</div>
  </div>
}

export function Status({ status }: { status: SubmissionStatus }) {
  return <span className={'status status-' + status}><span />{statusText[status]}</span>
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return <div className="loading" role="status"><LoaderCircle className="spin" size={19} />{label}</div>
}

export function Back({ href, children }: { href: string; children: ReactNode }) {
  return <a className="back" href={href}><ArrowLeft size={16} />{children}</a>
}

export function PageHeader({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return <div className="page-heading"><div><h1>{title}</h1>{description && <p>{description}</p>}</div>{action}</div>
}

export function Empty({ title, description, children }: { title: string; description: string; children?: ReactNode }) {
  return <div className="empty"><div className="icon-tile"><FileText size={22} /></div><h3>{title}</h3><p>{description}</p>{children}</div>
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLElement>(null)
  const focusable = () => Array.from(dialog.current?.querySelectorAll<HTMLElement>(
    'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href]',
  ) ?? [])
  useEffect(() => {
    const previous = document.activeElement
    const first = focusable()[0] ?? dialog.current
    first?.focus()
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus() }
  }, [])
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
      if (event.key !== 'Tab') return
      const controls = focusable()
      const first = controls[0]
      const last = controls.at(-1)
      if (!first || !last) { event.preventDefault(); return }
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [onClose])
  return <div className="modal-overlay" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <section className="modal" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={dialog}>
      <h2>{title}</h2>{children}
    </section>
  </div>
}

export function formatDate(timestamp: number) {
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(timestamp)
}

export async function downloadBlob(blob: Blob, fileName: string) {
  if (import.meta.env.MODE === 'mobile' && blob.type === 'application/pdf') {
    const host = window as Window & {
      GradeWiseAndroid?: { postMessage(message: string): void; onmessage: ((event: MessageEvent<string>) => void) | null }
      webkit?: { messageHandlers: { gradeWiseExport?: { postMessage(message: { filename: string; base64: string }): void } } }
    }
    const android = host.GradeWiseAndroid
    const ios = host.webkit?.messageHandlers?.gradeWiseExport
    if (android || ios) {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onerror = () => reject(reader.error)
        reader.onload = () => {
          const encoded = String(reader.result).split(',')[1]
          if (encoded) resolve(encoded)
          else reject(new Error('The PDF could not be prepared for export.'))
        }
        reader.readAsDataURL(blob)
      })
      const message = { filename: fileName, base64 }
      if (android) {
        await new Promise<void>((resolve, reject) => {
          android.onmessage = event => {
            android.onmessage = null
            try {
              const result = JSON.parse(event.data) as { status: string; message?: string }
              if (result.status === 'saved' || result.status === 'cancelled') resolve()
              else reject(new Error(result.message || 'The PDF could not be saved.'))
            } catch {
              reject(new Error('The PDF save result could not be read.'))
            }
          }
          try { android.postMessage(JSON.stringify(message)) }
          catch (error) {
            android.onmessage = null
            reject(error)
          }
        })
      } else ios?.postMessage(message)
      return
    }
  }
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function AttemptList({ attempts }: { attempts: Attempt[] }) {
  if (!attempts.length) return <p className="muted">Usage appears after the first AI request.</p>
  const grouped = ['rubric', 'layout', 'grading'].map(stage => ({ stage, items: attempts.filter(attempt => attempt.stage === stage) })).filter(item => item.items.length)
  return <div className="table-scroll"><table className="attempt-table">
    <thead><tr><th>Stage</th><th>On-device</th><th>Cloud</th><th>Unconfirmed</th><th>Cloud tokens</th></tr></thead>
    <tbody>{grouped.map(({ stage, items }) => {
      const device = items.filter(item => item.source === 'device')
      const cloud = items.filter(item => item.source === 'cloud')
      const known = cloud.filter(item => typeof item.tokens?.total === 'number')
      return <tr key={stage}>
        <td className="emphasis">{stage === 'rubric' ? 'Rubric generation' : stage === 'layout' ? 'Answer matching' : 'Answer grading'}</td>
        <td><span className="inline-icon"><Cpu size={15} />{device.length}</span><small>{items.filter(item => item.route === 'device').length} attempts</small></td>
        <td><span className="inline-icon"><Cloud size={15} />{cloud.length}</span><small>{items.filter(item => item.route === 'cloud').length} attempts</small></td>
        <td>{items.length - device.length - cloud.length}</td>
        <td>{known.length ? known.reduce((sum, item) => sum + (item.tokens?.total ?? 0), 0).toLocaleString() : '—'}</td>
      </tr>
    })}</tbody>
  </table></div>
}

export function SourceMix({ device, cloud, teacher }: { device: number; cloud: number; teacher: number }) {
  const total = device + cloud + teacher
  const sources = [
    { label: 'On-device', value: device, type: 'device' },
    { label: 'Cloud AI', value: cloud, type: 'cloud' },
    { label: 'Teacher', value: teacher, type: 'teacher' },
  ]
  return <div className="mix">
    <div className="mix-bar" aria-hidden="true">{sources.filter(source => source.value > 0).map(source =>
      <span key={source.type} className={'mix-' + source.type} style={{ width: 100 * source.value / total + '%' }} />)}</div>
    <div className="mix-labels">{sources.map(source =>
      <div key={source.type}><span className={'mix-dot mix-' + source.type} />{source.label}<strong>{source.value} <small>({total ? Math.round(100 * source.value / total) : 0}%)</small></strong></div>)}</div>
  </div>
}
