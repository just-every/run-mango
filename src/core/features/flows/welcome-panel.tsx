import { useState } from 'react'
import { requestJson } from '@/core/app/client/lib/api'
import { useResource } from '@/core/app/client/lib/use-resource'

const endpoint = '/api/settings/welcome'
type Limits = { maxContacts:number; dailyAttempts:number; usdCentsPerAttempt:number; allowClicks:boolean; runDays?:number }
type Settings = { id:string; limits:Limits|null; provider?:string; current:{revision_id:string;state:string;version:number}|null }

function OwnerLimits() {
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
    <p>Set how much your agent may send. Nothing goes out yet: the agent then asks to start one welcome series, and unless your company policy already allows that, you see its letters and say yes. A series stops by itself after the number of days you set, and readers partway through get no more of it.
      Changing limits or withdrawing permission permanently stops the current series. Mail already handed off cannot be recalled.</p>
    <form className="flow-editor" key={id} onSubmit={event=>{
      event.preventDefault()
      const values = new FormData(event.currentTarget)
      void save({maxContacts:Number(values.get('contacts')),dailyAttempts:Number(values.get('daily')),
        usdCentsPerAttempt:Number(values.get('price')),allowClicks:values.has('clicks'),
        runDays:Number(values.get('days'))})
    }}>
      <fieldset disabled={saving}>
        <legend>Welcome sending limits</legend>
        <label>New subscribers per series<input required type="number" min={1} max={10000} name="contacts" defaultValue={limits?.maxContacts}/></label>
        <label>Days one series runs, waits included<input required type="number" min={1} max={365} name="days" defaultValue={limits?.runDays ?? 30}/></label>
        <label>Attempts per UTC day across all series<input required type="number" min={1} max={40000} name="daily" defaultValue={limits?.dailyAttempts}/></label>
        <label>Maximum USD cents per attempt<input required type="number" min={0} max={10000} name="price" defaultValue={limits?.usdCentsPerAttempt}/></label>
        <p>An attempt is one try to send one email. Check your mail provider’s terms for its price, and enter zero only when mail costs nothing there. For the cost shown to you Mango counts up to six tries per email. Leave this off if you do not know the cost.</p>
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

export function WelcomePanel() {
  const [open,setOpen] = useState(false)
  return <details className="panel" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>Delegate welcome sending</summary>
    {open ? <OwnerLimits/> : null}
  </details>
}
