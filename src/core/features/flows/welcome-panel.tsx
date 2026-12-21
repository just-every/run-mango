import { useState } from 'react'
import { requestJson } from '@/core/app/client/lib/api'
import { useResource } from '@/core/app/client/lib/use-resource'
import { welcomePath } from './welcome-path'
import { legacyWindow, welcomeWindow, type WelcomeWindow, type remaining } from './welcome-window'
import type { FlowGraph } from './graph'

const endpoint = '/api/settings/welcome'
type Limits = { maxContacts:number; dailyAttempts:number; usdCentsPerAttempt:number; allowClicks:boolean; window?:WelcomeWindow }
type Settings = { id:string; limits:Limits|null; provider?:string; current:({revision_id:string;state:string;version:number} & ReturnType<typeof remaining>)|null }

function WindowFields({graph,choice=legacyWindow}:{graph:FlowGraph; choice?:WelcomeWindow}) {
  const [enrollmentHours,setEnrollment] = useState(choice.enrollmentHours)
  const [completionHours,setCompletion] = useState(choice.completionHours)
  const path = welcomePath(graph)
  const timing = path && welcomeWindow(path.map(m=>m.delay),{enrollmentHours,completionHours})
  return <>
    <label>Enrollment hours from activation<input required type="number" min={1} max={720}
      name="enrollment" defaultValue={enrollmentHours} onChange={e=>setEnrollment(e.target.valueAsNumber)}/></label>
    <label>Additional hours authorized for completion only<input required type="number" min={0} max={528}
      name="completion" defaultValue={completionHours} onChange={e=>setCompletion(e.target.valueAsNumber)}/></label>
    <p aria-live="polite">{!timing ? 'Load a linear welcome in the canvas to preview its timing.'
      : !Number.isFinite(timing.last_handoff_hours) ? 'Enter both periods.'
      : <>Canvas timing for {graph.name} · Reserve {timing.required_hours} hours, including waits and six hours per email.
        {' '}{timing.cutoff_hours ? <>Enroll before hour {timing.cutoff_hours}. Last handoff before hour {timing.last_handoff_hours}.
          {' '}{timing.remaining_at_cutoff_hours} hours remain at cutoff.</>
          : 'Too little time to enroll anyone.'}</>}</p>
  </>
}

function OwnerLimits({graph}:{graph:FlowGraph}) {
  const {data,error,reload} = useResource<Settings>(endpoint)
  const [saving,setSaving] = useState(false)
  const [message,setMessage] = useState('')
  if (error) return <p>Welcome settings are unavailable. <button type="button" onClick={()=>void reload()}>Reload settings</button></p>
  if (!data) return <p>Loading welcome settings…</p>
  const {limits,current,provider,id} = data
  async function save(next: Limits|null) {
    setSaving(true)
    setMessage('')
    try {
      const {status} = await requestJson(endpoint,{method:'PUT',body:JSON.stringify({expectedId:id,limits:next})})
      setMessage(status===200 ? next ? 'Welcome limits saved.' : 'Delegation withdrawn. Remaining work has stopped.'
        : status===409 ? 'Authority changed. Check the current limits before trying again.' : 'Could not save. Check owner access and the limits.')
    } catch {
      setMessage('The reply was lost. Check the saved limits before acting again.')
    } finally {
      await reload()
      setSaving(false)
    }
  }
  return <div className="flow-editor">
    <p>{limits?'Delegated':'Disabled'} · {provider ?? 'No provider selected'}
      {current ? ' · '+current.state+' revision '+current.revision_id.slice(0,8)+' (version '+current.version+')' : ' · No active welcome'}</p>
    {current && <p>Enrollment cutoff {new Date(current.cutoff_at).toISOString()} ({Math.ceil(current.enrollment_remaining_ms/60000)} minutes left).
      Last handoff before {new Date(current.last_handoff_at).toISOString()} ({Math.ceil(current.handoff_remaining_ms/60000)} minutes left).
      <button type="button" onClick={()=>void reload()}>Refresh times</button></p>}
    <p>Allow a paired Business manager to activate one welcome series. Limits apply to any eligible welcome.
      Enrollment closes early if needed to fit the full series. Pausing does not extend either deadline.
      Changing limits or withdrawing permission permanently stops the current series. Mail already handed off cannot be recalled.</p>
    <form className="flow-editor" key={id} onSubmit={event=>{
      event.preventDefault()
      const values = new FormData(event.currentTarget)
      const window = {enrollmentHours:Number(values.get('enrollment')),completionHours:Number(values.get('completion'))}
      void save({maxContacts:Number(values.get('contacts')),dailyAttempts:Number(values.get('daily')),
        usdCentsPerAttempt:Number(values.get('price')),allowClicks:values.has('clicks'),
        ...(limits && !limits.window && window.enrollmentHours===720 && !window.completionHours ? {} : {window})})
    }}>
      <fieldset disabled={saving}>
        <legend>Welcome sending limits</legend>
        <WindowFields graph={graph} choice={limits?.window}/>
        <label>New subscribers per series<input required type="number" min={1} max={10000} name="contacts" defaultValue={limits?.maxContacts}/></label>
        <label>Attempts per UTC day across all series<input required type="number" min={1} max={40000} name="daily" defaultValue={limits?.dailyAttempts}/></label>
        <label>Maximum USD cents per attempt<input required type="number" min={0} max={10000} name="price" defaultValue={limits?.usdCentsPerAttempt}/></label>
        <p>Check your provider terms. Enter zero only for a no-charge connection. Mango reserves up to six attempts per email for policy review. Leave delegation off if the cost is unknown.</p>
        <label className="flow-connection"><input type="checkbox" name="clicks" defaultChecked={limits?.allowClicks}/>Allow click tracking when requested</label>
        <div className="flow-toolbar">
          <button type="submit" className="primary-action">{limits?'Save welcome limits':'Delegate welcome sending'}</button>
          {limits || current ? <button type="button" className="secondary-action" onClick={()=>void save(null)}>Withdraw and retire</button> : null}
        </div>
      </fieldset>
    </form>
    {message ? <p role="status">{message}</p> : null}
  </div>
}

export function WelcomePanel({graph}:{graph:FlowGraph}) {
  const [open,setOpen] = useState(false)
  return <details className="panel" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>Delegate welcome sending</summary>
    {open ? <OwnerLimits graph={graph}/> : null}
  </details>
}
