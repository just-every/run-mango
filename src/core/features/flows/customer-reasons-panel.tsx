import { useState } from 'react'
import { requestJson } from '@/core/app/client/lib/api'
import { useResource } from '@/core/app/client/lib/use-resource'

const endpoint = '/api/settings/customer-reasons'
type Limits = { maxContacts: number; dailyAttempts: number; usdCentsPerAttempt: number; allowClicks: boolean }
type Reason = { id: string; words: string; covers: string; shown: string; kind: 'service' | 'marketing'; triggers: string[]; limits: Limits
  provider: string; recordedAt: number; state: 'usable' | 'stopped' | 'connection_changed' | 'withdrawn' }
type Data = { provider: string | null; reasons: Reason[]; known: { events: { name: string }[]; dates: { property: string; label: string }[] }
  flows: { revision_id: string; reason_id: string; name: string; state: string; version: number }[] }

const usual = [['trial.started', 'Trial started'], ['trial.ending', 'Trial ending'], ['job.completed', 'Job completed'], ['subscription.canceled', 'Subscription cancelled']]
const kinds = { service: 'Service message', marketing: 'Marketing to customers' }
const states = { usable: 'In force', stopped: 'Held by Stop', connection_changed: 'Held. The sending connection changed', withdrawn: 'Withdrawn' }

function Reasons() {
  const { data, error, reload } = useResource<Data>(endpoint)
  const [saving, setSaving] = useState(false), [message, setMessage] = useState(''), [round, setRound] = useState(0)
  if (error) return <p>Reasons are unavailable. <button type="button" onClick={() => void reload()}>Reload reasons</button></p>
  if (!data) return <p>Loading reasons…</p>
  async function send(path: string, method: 'POST' | 'PUT', body: unknown, done: string) {
    setSaving(true)
    setMessage('')
    try {
      const { status } = await requestJson(path, { method, body: JSON.stringify(body) })
      const saved = status < 300
      setMessage(saved ? done : status === 409 ? 'Authority or this reason changed. Check it before trying again.'
        : status === 400 ? 'Fill in every field, with whole numbers and at least one trigger. The sentence in the message takes no links or markup.' : 'Could not save. Check owner access.')
      if (saved && method === 'POST') setRound(round + 1)
    } catch {
      setMessage('The reply was lost. Check the list before acting again.')
    } finally {
      await reload()
      setSaving(false)
    }
  }
  const triggers = [...usual, ...data.known.events.filter(event => !usual.some(([name]) => name === event.name)).map(event => [event.name, event.name]),
    ...data.known.dates.map(date => ['date:' + date.property, 'Date: ' + date.label])]
  const change = (reason: Reason, action: 'withdraw' | 'confirm-connection', done: string) => send(`${endpoint}/${reason.id}`, 'PUT', { action }, done)
  return <div className="flow-editor">
    <p>Record why your company may write to customers who did not join the newsletter. A paired Business manager can then run flows that start from what a customer did or from a date you hold.
      It never adds anyone to the newsletter. Every message is traced to the reason below. A reason cannot be edited. Withdraw it and record another.</p>
    {data.reasons.length ? <ul>{data.reasons.map(reason => <li key={reason.id} className="flow-editor">
      <p><strong>{kinds[reason.kind]}</strong> · {states[reason.state]} · {new Date(reason.recordedAt).toLocaleDateString()}</p>
      <p>{reason.words}</p>
      <p>Covers: {reason.covers}. Starts from {reason.triggers.join(', ')}. Shown in every message: {reason.shown}</p>
      <p>Up to {reason.limits.maxContacts} people per flow, {reason.limits.dailyAttempts} attempts per UTC day, {reason.limits.usdCentsPerAttempt} USD cents per attempt, clicks {reason.limits.allowClicks ? 'allowed' : 'not allowed'}.</p>
      {reason.kind === 'service' ? <p>Also reaches customers who left the newsletter before the event. It stops for anyone suppressed, bounced or erased, or who unsubscribes from one of these messages.</p> : null}
      {data.flows.filter(flow => flow.reason_id === reason.id).map(flow => <p key={flow.revision_id}>{flow.name} · {flow.state} · version {flow.version}</p>)}
      {reason.state === 'withdrawn' ? null : <div className="flow-toolbar">
        {reason.state === 'connection_changed' && data.provider ? <button type="button" className="primary-action" disabled={saving}
          onClick={() => void change(reason, 'confirm-connection', 'Connection confirmed.')}>Confirm sending through {data.provider}</button> : null}
        <button type="button" className="secondary-action" disabled={saving}
          onClick={() => void change(reason, 'withdraw', 'Reason withdrawn. Its flows have stopped for good.')}>Withdraw and stop its flows</button>
      </div>}
    </li>)}</ul> : <p>No reason recorded yet.</p>}
    <form className="flow-editor" key={round} onSubmit={event => {
      event.preventDefault()
      const values = new FormData(event.currentTarget), number = (name: string) => Number(values.get(name))
      void send(endpoint, 'POST', { words: values.get('words'), covers: values.get('covers'), shown: values.get('shown'), kind: values.get('kind'), triggers: values.getAll('trigger'),
        limits: { maxContacts: number('contacts'), dailyAttempts: number('daily'), usdCentsPerAttempt: number('price'), allowClicks: values.has('clicks') } }, 'Reason recorded.')
    }}>
      <fieldset disabled={saving}>
        <legend>Record a reason</legend>
        <label>Why you may write to these people, in your words<textarea required name="words" minLength={3} maxLength={1000} rows={3} /></label>
        <label>Who it covers<input required name="covers" minLength={3} maxLength={500} /></label>
        <label>One sentence every message shows them<input required name="shown" minLength={3} maxLength={300} placeholder="You get this because you had a trial with us." /></label>
        <label>Kind of message<select required name="kind" defaultValue=""><option value="" disabled>Choose a kind</option>
          <option value="marketing">Marketing to an existing customer</option><option value="service">Service message about something they bought</option></select></label>
        <p>Choose marketing for offers, win-backs and reminders to buy again. A newsletter opt-out stops it. Choose service only where the law lets you write about something they bought even after a newsletter opt-out. If unsure, choose marketing.</p>
        <p>What may start a flow</p>
        {triggers.map(([name, label]) => <label key={name} className="flow-connection"><input type="checkbox" name="trigger" value={name} />{label}</label>)}
        <label>People per flow<input required type="number" min={1} max={10000} name="contacts" /></label>
        <label>Attempts per UTC day under this reason<input required type="number" min={1} max={40000} name="daily" /></label>
        <label>Maximum USD cents per attempt<input required type="number" min={0} max={10000} name="price" /></label>
        <p>Enter zero only for a no-charge connection. Mango reserves up to six attempts per email for policy review.</p>
        <label className="flow-connection"><input type="checkbox" name="clicks" />Allow click tracking when requested</label>
        <div className="flow-toolbar"><button type="submit" className="primary-action">Record reason</button></div>
      </fieldset>
    </form>
    {message ? <p role="status">{message}</p> : null}
  </div>
}

export function CustomerReasonsPanel() {
  const [open, setOpen] = useState(false)
  return <details className="panel" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Reasons to write to customers</summary>
    {open ? <Reasons /> : null}
  </details>
}
