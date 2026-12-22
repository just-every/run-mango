import { useDateFormatter } from '@/core/app/client/lib/use-date-formatter'
import type { SwitchOnReport } from '../report'

export const count = (n: number, one: string, many = one + 's') => `${n.toLocaleString('en-AU')} ${n === 1 ? one : many}`
export const copies = (n: number) => count(n, 'email')
type Proposal = SwitchOnReport['proposals'][number]

function Collision({ collision }: Pick<Proposal, 'collision'>) {
  const formatDate = useDateFormatter()
  if (collision.state === 'clear') return <p className="audience-import-status audience-import-status--good">Nobody written to twice within a day</p>
  return <div className="switch-on-collision">
    <p className={`audience-import-status audience-import-status--${collision.state === 'overlap' ? 'alert' : 'pending'}`}>{collision.state === 'overlap' ? 'Collision' : 'Collisions unknown'}</p>
    {collision.state === 'overlap' ? <p>{count(collision.people, 'person', 'people')} would have been written to twice.</p> : null}
    {collision.with.length ? <ul>{collision.with.map((hit, index) => <li key={index}>
      {hit.origin === 'plan' ? <>{count(hit.people, 'person', 'people')} would also get “{hit.subject}” from your manager, {formatDate(hit.first)}</> : <>{hit.people ? count(hit.people, 'person', 'people') : `Perhaps ${count(hit.possible, 'person', 'people')}`} got “{hit.subject || hit.campaign || 'no subject given'}” from {hit.origin === 'mango' ? 'Mango' : hit.source}, {formatDate(hit.first)}</>}</li>)}</ul> : null}
    {collision.reasons.length ? <p className="muted-copy">{collision.state === 'overlap' ? 'There may be more. ' : ''}{collision.reasons.join(' ')}</p> : null}
  </div>
}

export function ProposalCard(row: Proposal) {
  const formatDate = useDateFormatter()
  return <article className="switch-on-card">
    <h4>{row.subject}</h4>
    <p>{row.kind === 'welcome' ? `Welcome mail to each new signup, ${formatDate(row.from)} to ${formatDate(row.to)}` : formatDate(row.from)}</p>
    <p>{row.audience} · {row.people === null ? 'people not counted' : count(row.people, 'person', 'people')}{row.people !== null && !row.counted ? ' (your manager’s number)' : ''}</p>
    <Collision collision={row.collision} />
    {row.note ? <p className="switch-on-note">{row.note}</p> : null}
    <details><summary>Read the words</summary><pre className="switch-on-words">{row.words}</pre></details>
    <p className="muted-copy">{row.campaignId ? <><a className="text-link" href={`/app/campaigns/${encodeURIComponent(row.campaignId)}`}>Open the draft</a> · </> : null}Recorded by {row.agent}, {formatDate(row.recordedAt)}</p>
  </article>
}

export function SentCard(row: { name: string; from: string; first: number; last: number; sent: number; refused: number; unknown: number; notInMango: number; collides: boolean }) {
  const formatDate = useDateFormatter()
  return <article className="switch-on-card switch-on-card--went">
    <h4>{row.name || 'No subject given'}</h4>
    <p>{row.from} · {formatDate(row.first)}{row.last - row.first > 60_000 ? ` to ${formatDate(row.last)}` : ''}</p>
    <p>{copies(row.sent)} sent{row.refused ? `, ${row.refused.toLocaleString('en-AU')} not accepted` : ''}{row.unknown ? `, ${row.unknown.toLocaleString('en-AU')} unclear` : ''}</p>
    {row.collides ? <p className="audience-import-status audience-import-status--alert">Collision</p> : null}
    {row.notInMango ? <p className="muted-copy">{row.notInMango.toLocaleString('en-AU')} went to addresses Mango does not hold.</p> : null}
  </article>
}
