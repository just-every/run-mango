import { useState } from 'react'
import { useLoaderData, useLocation } from '@tanstack/react-router'
import { useResource } from '@/core/app/client/lib/use-resource'
import { useTimeZone } from '@/core/app/client/lib/time-zone'
import { useDateFormatter } from '@/core/app/client/lib/use-date-formatter'
import { LoadState } from '@/core/app/client/ui/layout'
import { hasPermission } from '@/core/features/auth/permissions'
import type { SwitchOnReport } from '../report'
import { Loads } from './loads'
import { copies, count, ProposalCard, SentCard } from './cards'
import './styles.css'

const periods = [7, 14, 30, 90]

function Totals({ totals }: { totals: SwitchOnReport['totals'] }) {
  const { proposed, outside, mango, collisions } = totals
  const twice = { overlap: `${collisions.atLeast ? 'At least ' : ''}${collisions.people.toLocaleString('en-AU')}`, unknown: 'Unknown', clear: '0', 'none-recorded': '—' }[collisions.state]
  return <dl className="metric-row switch-on-totals">
    <div><dt>Your manager would have sent</dt><dd>{proposed.messages}</dd><dd className="switch-on-detail">{proposed.messages ? `${copies(proposed.copies)}${proposed.uncounted ? `, and ${proposed.uncounted} not counted` : ''}` : 'Nothing recorded yet'}</dd></div>
    <div><dt>Your scripts sent</dt><dd>{outside.loaded ? outside.messages : 'Unknown'}</dd><dd className="switch-on-detail">{outside.loaded ? `${copies(outside.sent)}${outside.refused ? `, ${outside.refused.toLocaleString('en-AU')} not accepted` : ''}${outside.unknown ? `, ${outside.unknown.toLocaleString('en-AU')} unclear` : ''}` : 'Nothing loaded for this period'}</dd></div>
    <div><dt>Mango sent</dt><dd>{mango.messages}</dd><dd className="switch-on-detail">{copies(mango.sent)}{mango.unknown ? `, ${mango.unknown.toLocaleString('en-AU')} unclear` : ''}</dd></div>
    <div className={`switch-on-twice switch-on-twice--${collisions.state}`}><dt>People written to twice</dt><dd>{twice}</dd><dd className="switch-on-detail">{collisions.state === 'clear' ? 'Every send within a day is loaded and nobody overlaps' : collisions.state === 'none-recorded' ? 'Needs something from your manager to compare' : 'If your manager’s messages had gone out too'}</dd></div>
  </dl>
}

/** One row per day in the reader's own time zone: what would have gone out, beside what did. */
function Comparison({ report }: { report: SwitchOnReport }) {
  const timeZone = useTimeZone()
  const dayOf = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
  const heading = new Intl.DateTimeFormat('en-AU', { timeZone, weekday: 'long', day: 'numeric', month: 'long' })
  const days = new Map<string, { at: number; would: SwitchOnReport['proposals']; went: Array<Parameters<typeof SentCard>[0]> }>()
  const slot = (at: number) => {
    const key = dayOf.format(at), found = days.get(key)
    if (found) return found
    const made = { at, would: [], went: [] }
    days.set(key, made)
    return made
  }
  for (const row of report.proposals) slot(row.from).would.push(row)
  for (const row of report.outside) slot(row.first).went.push({ ...row, name: row.subject || row.campaign, from: row.source })
  for (const row of report.mango) slot(row.first).went.push({ ...row, name: row.subject, from: 'Mango', refused: 0, notInMango: 0 })
  const shown = [...days.entries()].sort(([left], [right]) => right.localeCompare(left))
  return <section className="panel" aria-labelledby="switch-on-days">
    <div className="section-heading"><h2 id="switch-on-days">Day by day</h2></div>
    {!shown.length ? <p>Nothing is recorded or loaded for this period yet.</p> : <>
      <div className="switch-on-columns" aria-hidden="true"><span>Would have sent</span><span>Went out</span></div>
      {shown.map(([key, day]) => <section className="switch-on-day" key={key} aria-label={heading.format(day.at)}>
        <h3>{heading.format(day.at)}</h3>
        <div><p className="switch-on-side">Would have sent</p>{day.would.length ? day.would.map(row => <ProposalCard key={row.id} {...row} />) : <p className="muted-copy">Nothing</p>}</div>
        <div><p className="switch-on-side">Went out</p>{day.went.length ? day.went.sort((a, b) => a.first - b.first).map((row, index) => <SentCard key={index} {...row} />)
          : <p className="muted-copy">{report.totals.outside.loaded ? 'Nothing loaded for this day' : 'Unknown until you load what your scripts sent'}</p>}</div>
      </section>)}
    </>}
  </section>
}

export function SwitchOnPage() {
  const operator = useLoaderData({ from: '/app' })
  // The manager's answer links here with the period it covers.
  const asked = Number(new URLSearchParams(useLocation({ select: location => location.searchStr })).get('days'))
  const [days, setDays] = useState(periods.includes(asked) ? asked : 30)
  if (!hasPermission(operator.role, 'audience.import')) return <LoadState error="Only the owner and admins can open this page." />
  return <Period key={days} days={days} onDays={setDays} />
}

function Period({ days, onDays }: { days: number; onDays: (days: number) => void }) {
  const { data, error, reload } = useResource<SwitchOnReport>(`/api/switch-on?days=${days}`)
  const formatDate = useDateFormatter()
  if (!data) return <LoadState error={error} />
  return <div className="page-flow switch-on">
    <header className="page-head page-head--actions">
      <div className="page-head__text">
        <h1>Before you switch on</h1>
        <p className="page-head__lead">What your manager would have sent to subscribers, beside what actually went out. Nothing on this page sends anything.</p>
      </div>
      <div className="page-head__actions"><label className="switch-on-period">Period<select value={days} onChange={event => onDays(Number(event.target.value))}>
        {periods.map(value => <option key={value} value={value}>Last {value} days</option>)}</select></label></div>
    </header>
    {error ? <p className="inline-error" role="alert">{error}</p> : null}
    <section aria-label="Totals"><Totals totals={data.totals} />
      <p className="muted-copy">Since {formatDate(data.from)}. People are those Mango would allow when your manager recorded this, not on the day. Twice means one person gets your manager’s message and another from your scripts, Mango or your manager within 24 hours, or with the same subject in the 30 days either side, where those sends are loaded. Script emails with the same name count as one message, however often they went out. One that runs past midnight UTC shows once, unless it paused for an hour there or lasted a day or more.</p>
      {data.customerFlows ? <p>{count(data.customerFlows, 'customer flow is', 'customer flows are')} saved on the Flows page. {data.customerFlows === 1 ? 'It writes' : 'They write'} to a person after an event or a date. What {data.customerFlows === 1 ? 'it' : 'they'} would have sent before being turned on is not on this page unless your manager recorded it, so no day here is called clear.</p> : null}</section>
    {data.needs.length ? <section className="notice-note switch-on-needs" aria-labelledby="switch-on-needs"><h2 id="switch-on-needs">{count(data.needs.length, 'thing')} needed from you</h2>
      <ul>{data.needs.map((need, index) => <li key={index}>{need.text} <small>{need.from}</small></li>)}</ul></section> : null}
    <Comparison report={data} />
    <Loads report={data} onChange={async () => { await reload() }} />
  </div>
}
