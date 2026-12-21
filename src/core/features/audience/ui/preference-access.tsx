import { useState } from 'react'
import { getJson, requestJson } from '@/core/app/client/lib/api'
import type { ContactConsentEvidence } from './contact-consent-evidence'

type Agent = { id: string; name: string; revoked: boolean; sponsor: { name: string } }
type Choice = { revision: string; continued: boolean; selection?: string; sender: string; category: string }
type Reply = Pick<Choice, 'revision' | 'continued'> & { list_ref?: string; subscriber_ref?: string }

export function PreferenceAccess({ contact, evidence }: { contact: string; evidence: ContactConsentEvidence }) {
  const [agents, setAgents] = useState<Agent[]>()
  const [agent, setAgent] = useState('')
  const [choice, setChoice] = useState<Choice>()
  const [decision, setDecision] = useState('')
  const [handoff, setHandoff] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const path = '/api/contacts/' + encodeURIComponent(contact) + '/preference-access/' + encodeURIComponent(evidence.id)
  function clear() {
    setChoice(undefined)
    setHandoff('')
    setMessage('')
    setDecision('')
  }
  async function inspect(id: string) {
    clear()
    setAgent(id)
    setBusy(true)
    try {
      if (!id) {
        const { agents } = await getJson<{ agents: Agent[] }>('/agents/api/agents')
        setAgents(agents.filter(item => !item.revoked))
      } else {
        const result = await getJson<Choice>(path + '?agent_id=' + encodeURIComponent(id))
        if (result.sender !== evidence.brandOrLegalSender || result.category !== evidence.messageCategory) throw new Error()
        setChoice(result)
      }
    } catch {
      setMessage('Cannot verify this choice. Reload the contact and check the agent’s sponsor.')
    } finally { setBusy(false) }
  }
  async function change(current: Choice) {
    setBusy(true)
    setMessage('')
    const body = current.continued ? { action: 'withdraw', revision: current.revision }
      : { action: 'continue', selection: current.selection, revision: current.revision, decision_id: decision.trim() }
    try {
      const response = await requestJson<Reply>(path + '?agent_id=' + encodeURIComponent(agent),
        { method: 'POST', body: JSON.stringify(body) })
      if (response.status !== 200) throw new Error()
      const { continued, revision, list_ref, subscriber_ref } = response.data
      clear()
      if (continued) {
        setChoice({ ...current, continued, revision, selection: undefined })
        setHandoff(JSON.stringify({ list_ref, subscriber_ref }))
      } else setMessage('Continued access withdrawn. Ordinary pairs keep their original expiry.')
    } catch {
      setMessage('Change unconfirmed. Retry unchanged for a lost reply, or close and check the current choice again.')
    } finally { setBusy(false) }
  }
  return <div>
    {!agents ? <button type="button" className="secondary-action" disabled={busy}
      onClick={() => void inspect('')}>Manage continued preference access</button> : <>
      <p>Ordinary pairs expire after 24 hours. Continued access lets this agent check this email preference
        again until withdrawn. Each read needs current Business access and follows company policy. No sending or consent changes.</p>
      <label>Company agent and sponsor
        <select style={{ maxWidth: '100%' }} disabled={busy} value={agent} onChange={event => void inspect(event.target.value)}>
          <option value="">{agents.length ? 'Choose an agent' : 'No active agents'}</option>
          {agents.map(item => <option key={item.id} value={item.id}>{item.name} · {item.sponsor.name} · {item.id}</option>)}
        </select>
      </label>
      {choice && <>
        <p>{choice.sender} · {choice.category} · Continued access {choice.continued ? 'on' : 'off'}</p>
        {!choice.continued && <label>Decision ID from this agent’s recent preference read
          <input autoComplete="off" disabled={busy} value={decision} onChange={event => setDecision(event.target.value)} />
        </label>}
        {handoff && <label>Share privately with this agent only. Closing clears this pair.
          <textarea readOnly spellCheck={false} autoComplete="off" rows={4} value={handoff} />
        </label>}
        <button type="button" className="secondary-action" disabled={busy || (!choice.continued && !decision.trim())}
          onClick={() => void change(choice)}>{choice.continued ? 'Withdraw continued access' : 'Allow continued access for this record'}</button>
      </>}
      <button type="button" className="secondary-action" disabled={busy}
        onClick={() => { clear(); setAgents(undefined); setAgent('') }}>Close</button>
    </>}
    <p role="status">{message}</p>
  </div>
}
