import { useRef, useState, type FormEvent } from 'react'
import { useTimeZone } from '@/core/app/client/lib/time-zone'
import { useDateFormatter } from '@/core/app/client/lib/use-date-formatter'
import { resolveRecurringLocalInstant } from '@/core/features/lifecycle/schedule'
import type { SwitchOnReport } from '../report'
import { count } from './cards'

type Load = SwitchOnReport['loads'][number]
const next = (day: string) => new Date(Date.parse(day + 'T00:00:00Z') + 86_400_000).toISOString().slice(0, 10)

function LoadItem({ load, busy, onRemove }: { load: Load; busy: boolean; onRemove: () => void }) {
  const formatDate = useDateFormatter()
  return <li>
    <div className="switch-on-load__head"><strong>{load.source}</strong><button className="danger-action--line" type="button" disabled={busy} onClick={onRemove} aria-label={`Remove the load from ${load.source}, ${formatDate(load.loadedAt)}`}>Remove</button></div>
    <p>{load.undone ? 'Not counted: the archive import it came from was undone. ' : ''}{count(load.read, 'row')} read, {load.kept.toLocaleString('en-AU')} kept{load.repeated ? `, ${load.repeated.toLocaleString('en-AU')} repeated` : ''}{load.badRows ? `, ${load.badRows.toLocaleString('en-AU')} not readable` : ''}.
      {load.from !== null && load.to !== null ? ` Covers ${formatDate(load.from)} to ${formatDate(load.to)}, ${load.complete ? 'marked complete' : 'not marked complete'}.` : ' No dates given, so gaps are unknown.'}</p>
    {load.bad.length ? <div className="notice-warning"><p>These rows are not in the totals:</p><ul>{load.bad.map(item => <li key={item.reason}>{item.reason}: {item.rows.length === 1 && item.count === 1 ? 'row' : 'rows'} {item.rows.join(', ')}{item.count > item.rows.length ? ` and ${(item.count - item.rows.length).toLocaleString('en-AU')} more` : ''}</li>)}</ul></div> : null}
    {load.notes.map(note => <p key={note} className="muted-copy">{note}</p>)}
    <p className="muted-copy">Loaded {formatDate(load.loadedAt)} by {load.byManager ? 'your manager' : 'an operator'}{load.fileName ? ` from ${load.fileName}` : ''}{load.notInMango ? `. ${count(load.notInMango, 'address', 'addresses')} not held by Mango, counted but not kept` : ''}</p>
  </li>
}

export function Loads({ report, onChange }: { report: SwitchOnReport; onChange: () => Promise<void> }) {
  const timeZone = useTimeZone(), form = useRef<HTMLFormElement>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState<string>(), [notice, setNotice] = useState<string>()
  const send = async (path: string, init: RequestInit, done: (data: { rows_kept?: number; rows_bad?: number }) => string) => {
    setBusy(true); setError(undefined); setNotice(undefined)
    try {
      const response = await fetch(path, { ...init, headers: { Accept: 'application/json' } })
      if (response.status === 401) window.dispatchEvent(new Event('mango-session-lost'))
      const data = await response.json().catch(() => ({})) as { detail?: string; rows_kept?: number; rows_bad?: number }
      if (!response.ok) { setError(data.detail ?? 'That did not work. Nothing was changed.'); return false }
      await onChange()
      setNotice(done(data))
      return true
    } catch { setError('Mango could not be reached. Check the list below before you try again.'); return false }
    finally { setBusy(false) }
  }
  const loaded = (data: { rows_kept?: number; rows_bad?: number }) => `${count(data.rows_kept ?? 0, 'email')} loaded.${data.rows_bad ? ` ${count(data.rows_bad, 'row')} could not be read and ${data.rows_bad === 1 ? 'is' : 'are'} listed below.` : ''}`
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const body = new FormData(event.currentTarget)
    // Whole days in the time zone the rest of the page uses.
    for (const [name, day] of [['from', String(body.get('from'))], ['to', body.get('to') ? next(String(body.get('to'))) : '']] as const) {
      const at = day ? resolveRecurringLocalInstant(day + 'T00:00', timeZone) : undefined
      body.set(name, at === undefined ? '' : new Date(at).toISOString())
    }
    if (await send('/api/switch-on/loads', { method: 'POST', body }, loaded)) form.current?.reset()
  }
  return <section className="panel" aria-labelledby="switch-on-loads">
    <div className="section-heading"><h2 id="switch-on-loads">What your scripts sent</h2></div>
    <p>Load a log from the scripts on your computer, or ask your manager to load it. It adds no contacts and changes nobody’s consent.</p>
    <form ref={form} className="switch-on-form" onSubmit={event => void submit(event)}>
      <label className="switch-on-form__wide">File<input name="file" type="file" accept=".csv,.json,text/csv,application/json" required /><small>A CSV with email and sent_at columns. Subject, campaign, status and id columns help.</small></label>
      <label>Script or tool<input name="source" maxLength={120} required placeholder="Weekly digest script" /></label>
      <label>Time zone, if the times have none<input name="offset" pattern="[+\-][0-9]{2}:[0-9]{2}" placeholder="+10:00" /></label>
      <label>First day it covers<input name="from" type="date" /></label>
      <label>Last day it covers<input name="to" type="date" /></label>
      <label className="switch-on-form__wide"><input name="complete" type="checkbox" value="yes" /><span>This file has every email my scripts sent to subscribers on those days</span></label>
      <div className="detail-actions switch-on-form__wide"><button className="primary-action" type="submit" disabled={busy}>{busy ? 'Working…' : 'Load past sends'}</button></div>
    </form>
    {error ? <p className="inline-error" role="alert">{error}</p> : null}
    {notice ? <p className="action-notice" role="status">{notice}</p> : null}
    {report.archives.length ? <div className="switch-on-archives"><h3>From your archive imports</h3><ul>{report.archives.map(archive => <li key={archive.id}><span>{archive.name} holds a record of past sends.</span>
      <button className="secondary-action" type="button" disabled={busy} onClick={() => void send(`/api/switch-on/archives/${archive.id}`, { method: 'POST' }, loaded)}>Use it here</button></li>)}</ul></div> : null}
    {report.loads.length ? <ul className="switch-on-loads" aria-label="Loaded files">{report.loads.map(load => <LoadItem key={load.id} load={load} busy={busy}
      onRemove={() => void send(`/api/switch-on/loads/${load.id}`, { method: 'DELETE' }, () => 'Removed. Its emails no longer count here.')} />)}</ul> : null}
  </section>
}
