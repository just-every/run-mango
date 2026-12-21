import { useState } from 'react'
import { requestJson } from '@/core/app/client/lib/api'
import { useResource } from '@/core/app/client/lib/use-resource'

const endpoint = '/api/settings/welcome'
type Limits = { maxContacts:number; dailyAttempts:number; usdCentsPerAttempt:number; allowClicks:boolean }
type Settings = {
  id:string; limits:Limits|null; provider?:string; hasSavedLimits:boolean
  lastRetired:{revision_id:string}|null
  current:{revision_id:string;state:string;version:number}|null
}

type Report = {
  state:string; version:number; ends_at:number; authority_current:boolean; review_state:string|null; operation_id:string
  waiting_confirmations:number; pending_approvals:number
  steps:Array<{position:number; queued:number; handoff_unknown:number; accepted:number; delivered:number; retired:number; suppressed:number}>
}

function RunEvidence({revision}:{revision:string}) {
  const {data,error,reload} = useResource<Report>(endpoint+'?revision_id='+encodeURIComponent(revision))
  return <section>
    <h3>Welcome revision {revision}</h3>
    {error ? <p>Counts unavailable. You can still stop the series.</p> : data ? <>
      <p>{data.state} · version {data.version} · ends {new Date(data.ends_at).toISOString()} ·
        authority {data.authority_current?'current':'held or ended'} · review {data.review_state ?? 'none'}</p>
      <p>Activation operation {data.operation_id}</p>
      <p>{data.waiting_confirmations} waiting confirmations · {data.pending_approvals} pending approvals</p>
      <ul>{data.steps.map(step=><li key={step.position}>Email {step.position} · {step.queued} queued · {step.handoff_unknown} uncertain ·
        {' '}{step.accepted} accepted · {step.delivered} delivered · {step.suppressed} suppressed · {step.retired} retired</li>)}</ul>
      <p>Counts can overlap. Reconcile uncertain handoffs before replacing a series. Never resend to resolve uncertainty.</p>
    </> : <p>Loading welcome counts…</p>}
    <button type="button" onClick={()=>void reload()}>Refresh counts</button>
  </section>
}

function OwnerLimits() {
  const {data,error,reload} = useResource<Settings>(endpoint)
  const [saving,setSaving] = useState(false)
  const [message,setMessage] = useState('')
  if (error) return <p>Welcome settings are unavailable. <button type="button" onClick={()=>void reload()}>Reload settings</button></p>
  if (!data) return <p>Loading welcome settings…</p>
  const {limits,current,provider,id,lastRetired,hasSavedLimits} = data
  async function stop(action:'pause'|'retire') {
    if (!current) return
    setSaving(true)
    setMessage('')
    try {
      const {revision_id,version} = current
      const {status} = await requestJson(endpoint,{method:'POST',body:JSON.stringify({revision_id,version,action})})
      setMessage(status===200 ? action==='pause'?'Series paused.':'Series retired. Delegation unchanged.'
        : status===409?'Series changed. Check the current version.':'Could not stop the series. Check owner access.')
    } catch {
      setMessage('Reply lost. Check the current version before acting again.')
    } finally {
      await reload()
      setSaving(false)
    }
  }
  async function save(next: Limits|null) {
    setSaving(true)
    setMessage('')
    try {
      const {status} = await requestJson(endpoint,{method:'PUT',body:JSON.stringify({expectedId:id,limits:next})})
      setMessage(status===200 ? next ? 'Welcome limits saved.' : 'Delegation withdrawn. Unsent work retired. Check prior handoffs.'
        : status===409 ? 'Authority changed. Check the current limits before trying again.' : 'Could not save. Check owner access and the limits.')
    } catch {
      setMessage('The reply was lost. Check the saved limits before acting again.')
    } finally {
      await reload()
      setSaving(false)
    }
  }
  return <div className="flow-editor">
    <p>{limits?'Delegated':hasSavedLimits?'Saved limits inactive':'Disabled'} · {provider ?? 'No provider selected'}
      {current ? ' · '+current.state+' (version '+current.version+')' : ' · No active welcome'}</p>
    <button type="button" disabled={saving} onClick={()=>void reload()}>Reload settings</button>
    {current ? <>
      <RunEvidence key={current.revision_id+':'+current.version} revision={current.revision_id}/>
      <p>Credential expiry does not stop sending. Pause keeps the queue and deadlines. Retirement permanently cancels unsent work.
        Both leave delegation unchanged.</p>
      <div className="flow-toolbar">
        {current.state==='live'?<button type="button" disabled={saving} onClick={()=>void stop('pause')}>Pause series</button>:null}
        <button type="button" disabled={saving} onClick={()=>void stop('retire')}>Retire series permanently</button>
      </div>
    </> : lastRetired ? <RunEvidence key={lastRetired.revision_id} revision={lastRetired.revision_id}/> : null}
    <p>Allow a paired Business manager to activate one welcome series for up to 30 days.
      Changing limits or withdrawing permission permanently stops the current series. Mail already handed off cannot be recalled.</p>
    <form className="flow-editor" key={id} onSubmit={event=>{
      event.preventDefault()
      const values = new FormData(event.currentTarget)
      void save({maxContacts:Number(values.get('contacts')),dailyAttempts:Number(values.get('daily')),
        usdCentsPerAttempt:Number(values.get('price')),allowClicks:values.has('clicks')})
    }}>
      <fieldset disabled={saving}>
        <legend>Welcome sending limits</legend>
        <label>New subscribers per series<input required type="number" min={1} max={10000} name="contacts" defaultValue={limits?.maxContacts}/></label>
        <label>Attempts per UTC day across all series<input required type="number" min={1} max={40000} name="daily" defaultValue={limits?.dailyAttempts}/></label>
        <label>Maximum USD cents per attempt<input required type="number" min={0} max={10000} name="price" defaultValue={limits?.usdCentsPerAttempt}/></label>
        <p>Check your provider terms. Enter zero only for a no-charge connection. Mango reserves up to six attempts per email for policy review. Leave delegation off if the cost is unknown.</p>
        <label className="flow-connection"><input type="checkbox" name="clicks" defaultChecked={limits?.allowClicks}/>Allow click tracking when requested</label>
        <div className="flow-toolbar">
          <button type="submit" className="primary-action">{limits?'Save welcome limits':'Delegate welcome sending'}</button>
          {hasSavedLimits || current ? <button type="button" className="secondary-action" onClick={()=>void save(null)}>Withdraw and retire</button> : null}
        </div>
      </fieldset>
    </form>
    {message ? <p role="status">{message}</p> : null}
  </div>
}

export function WelcomePanel() {
  const [open,setOpen] = useState(false)
  return <details className="panel" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>Delegate welcome sending · Inspect or stop a series</summary>
    {open ? <OwnerLimits/> : null}
  </details>
}
