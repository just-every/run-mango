import { useState } from 'react'
import { requestJson } from '@/core/app/client/lib/api'
import { useResource } from '@/core/app/client/lib/use-resource'

type Proposal = { decisionId: string; agent: string; name: string; at: string; edit: number; draft: number }
type Change = { id: string; action: string; at: number; owner: string; agent: string; revision: string }
type Setting = {
  revision: string; creator: string; expectedId: string; active: boolean
  proposals: Proposal[]; history: Change[]
}

export function SegmentHandover() {
  const { data, error } = useResource<{ segments: { id: string; name: string }[] }>('/api/audience/segments')
  const [segment, select] = useState('')
  return <fieldset>
    <legend>Newsletter segment handover</legend>
    <p>Choose an agent-created segment you sponsor. A handover keeps its creator and existing drafts intact. It grants no delivery rights.</p>
    <label>Saved segment
      <select value={segment} onChange={event => select(event.target.value)}>
        <option value="">Choose a segment</option>
        {data?.segments.map(row => <option key={row.id} value={row.id}>{row.name} · {row.id}</option>)}
      </select>
    </label>
    {error && <p role="alert">{error}</p>}
    {segment && <HandoverChoice key={segment} segment={segment} />}
  </fieldset>
}

function HandoverChoice({ segment }: { segment: string }) {
  const path = '/api/settings/segment-handover/' + encodeURIComponent(segment)
  const { data, loading, error, reload, replace } = useResource<Setting>(path)
  const [selection, select] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  async function save(decisionId: string | null) {
    if (!data) return
    setBusy(true)
    setNotice('')
    try {
      const { revision, expectedId } = data
      const response = await requestJson<Setting>(path, { method: 'PUT',
        body: JSON.stringify({ list: 'newsletter', revision, expectedId, decisionId }) })
      if (response.status !== 200) throw new Error()
      replace(response.data)
      select('')
      setNotice(decisionId ? 'Handover recorded. Share the segment and handover IDs privately.' : 'Handover withdrawn.')
    } catch {
      setNotice('Could not confirm the change. Refresh and check the latest decision before continuing.')
    } finally { setBusy(false) }
  }
  return <div>
    {error && <p role="alert">Unavailable. Check sponsorship, retirement or a staff edit.</p>}
    <button type="button" disabled={busy || loading} onClick={() => { select(''); setNotice(''); void reload() }}>Refresh handover</button>
    {data && !error && <fieldset disabled={busy || loading}>
      <legend>{data.active ? 'Active handover' : 'No active handover'}</legend>
      <p>Creator {data.creator} · Revision {data.revision}</p>
      {data.history[0]?.action === 'segment.delegated' && <p>
        Agent {data.history[0].agent} · Handover ID {data.expectedId}{' '}
        <button type="button" onClick={() => void save(null)}>Withdraw handover</button>
      </p>}
      <p>Ask the new agent to preview a proposed definition. Match its decision ID at <a href="/agents">Agents</a>.
        The latest 30 eligible proposals appear here. A new handover replaces the previous one.</p>
      <label>Agent and proposal
        <select value={selection} onChange={event => select(event.target.value)}>
          <option value="">Choose a decision</option>
          {data.proposals.map(row => <option key={row.decisionId} value={row.decisionId}>
            {row.name} · {row.agent} · {row.decisionId} · Inspect{row.edit ? ', edit' : ''}{row.draft ? ', private draft' : ''}
          </option>)}
        </select>
      </label>
      <button type="button" disabled={!selection} onClick={() => void save(selection)}>Delegate this revision</button>
      <details><summary>Recent owner decisions</summary>
        <ol>{data.history.map(row => <li key={row.id}>{new Date(row.at).toISOString()} · {row.owner} · {row.action} · Agent {row.agent} · Revision {row.revision}</li>)}</ol>
      </details>
    </fieldset>}
    {notice && <p role="status">{notice}</p>}
  </div>
}
