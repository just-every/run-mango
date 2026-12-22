import { Field } from '@/core/app/client/ui/validation-form';
import { useLoaderData } from '@tanstack/react-router';
import { resolveLocalInstant, defaultSendByLocalTime } from '@/core/features/lifecycle/schedule';
import { localDateTime, useHydrated, zoneList } from '@/core/app/client/lib/time-zone';
import { productConfig } from '@/ext/config';
import type { DraftComposition, DraftStep } from './draft-composition';

export function CompositionStepFields({steps, setSteps}: {steps:DraftComposition['steps'];setSteps:(steps:DraftStep[])=>void}) {
  const hydrated = useHydrated();
  const { modules, newsletterZone: { timeZone: newsletterZone } } = useLoaderData({ from: '/app' });
  const update = (index:number, changes:Partial<DraftStep>) => setSteps(steps.map((step,i)=>i===index?{...step,...changes}:step));
  const localChange = (index:number, step:DraftStep, local:string, deadline=false) => {
    const resolved = resolveLocalInstant(local,step.timezone);
    if (deadline) update(index,{localSendByAt:local,sendByAt:resolved.status==='resolved'?resolved.instant:'',usesDefaultDeadline:false});
    else {
      const previousSend=step.localScheduledAt ?? localDateTime(step.scheduledAt,step.timezone);
      const previousDeadline=step.localSendByAt ?? localDateTime(step.sendByAt,step.timezone);
      const cutoff = productConfig.defaultSendByLocalTime ?? defaultSendByLocalTime;
      const usesDefaultDeadline = productConfig.defaultSendByLocalTime
        ? step.usesDefaultDeadline ?? !previousDeadline
        : !previousDeadline || previousDeadline === `${previousSend.slice(0,10)}T${cutoff}`;
      const end = usesDefaultDeadline ? (local ? `${local.slice(0,10)}T${cutoff}` : '') : previousDeadline;
      const endResolved=resolveLocalInstant(end,step.timezone);
      update(index,{localScheduledAt:local,scheduledAt:resolved.status==='resolved'?resolved.instant:'',localSendByAt:end,sendByAt:endResolved.status==='resolved'?endResolved.instant:'',usesDefaultDeadline});
    }
  };
  // The document can hydrate before this streamed editor subtree. Native edits
  // must wait until this component has attached its change handlers.
  return <fieldset className="composition-fieldset" disabled={!hydrated}><legend>Selected channel steps (required for approval)</legend>
    {steps.map((step,index)=> {
      const local = step.localScheduledAt ?? localDateTime(step.scheduledAt,step.timezone), deadline = step.localSendByAt ?? localDateTime(step.sendByAt,step.timezone);
      const resolution = resolveLocalInstant(local,step.timezone), end = resolveLocalInstant(deadline,step.timezone);
      const recipientLocal = step.channel === 'email' && step.scheduleMode === 'recipient-local';
      const changeZone = (timezone: string, changes: Partial<DraftStep> = {}) => {
        const send = resolveLocalInstant(local, timezone), until = resolveLocalInstant(deadline, timezone);
        update(index, {...changes, timezone, localScheduledAt:local, localSendByAt:deadline,
          scheduledAt:send.status==='resolved'?send.instant:'', sendByAt:until.status==='resolved'?until.instant:''});
      };
      // A saved explicit instant still identifies one side of a repeated local time.
      const sendError = resolution.status === 'resolved' || (resolution.status === 'ambiguous'
        && step.localScheduledAt === undefined && resolution.choices.includes(step.scheduledAt)) ? undefined : `${resolution.detail} Choose another local time.`;
      const endError = end.status === 'resolved' || (end.status === 'ambiguous'
        && step.localSendByAt === undefined && end.choices.includes(step.sendByAt)) ? undefined : `${end.detail} Choose another local time.`;
      return <div className="composition-step" key={index}><p>Step {index+1}</p>
        <label>Channel<select value={step.channel} onChange={event=>update(index,{channel:event.target.value as DraftStep['channel'],scheduleMode:'fixed'})}><option value="email">Email</option>{modules.sms || step.channel === 'sms' ? <option value="sms" disabled={!modules.sms}>{modules.sms ? 'SMS' : 'SMS (disabled)'}</option> : null}</select></label>
        {step.channel === 'email' ? <label>Delivery time basis
          <Field name={`steps.${index}.scheduleMode`} label={`Step ${index+1} delivery time basis`}>
            <select aria-label="Delivery time basis" value={recipientLocal ? 'recipient-local' : 'fixed'} onChange={event=>{
              const scheduleMode = event.target.value as DraftStep['scheduleMode'];
              changeZone(scheduleMode === 'recipient-local' ? newsletterZone : step.timezone, {scheduleMode});
            }}>
              <option value="fixed">One time zone</option>
              <option value="recipient-local">Each recipient's time zone</option>
            </select>
          </Field>
        </label> : null}
        {recipientLocal ? <p>Use the same local send time and deadline for each recipient. Newsletter fallback zone is {step.timezone}.</p> :
          <label>Time zone<Field name={`steps.${index}.timezone`} label={`Step ${index+1} time zone`} required live validate={() => {try {new Intl.DateTimeFormat("en", {timeZone:step.timezone});return undefined;} catch {return "Choose a time zone.";}}}><select aria-label="Time zone" value={step.timezone} onChange={event=>changeZone(event.target.value)}>{zoneList(hydrated,step.timezone).map(name=><option key={name} value={name}>{name.replaceAll('_',' ')}</option>)}</select></Field></label>}
        {step.timezone === newsletterZone ? null : <p className="muted-copy">This step keeps its own time zone, {step.timezone}. The newsletter time zone is {newsletterZone}. <button type="button" className="text-link" onClick={()=>changeZone(newsletterZone)}>Read these local times in {newsletterZone}</button></p>}
        <label>Local send date and time (required)<Field name={`steps.${index}.scheduledAt`} label={`Step ${index+1} send time`} required live validate={() => sendError}><input aria-label="Local send date and time" type="datetime-local" value={local} onChange={event=>localChange(index,step,event.target.value)} required /></Field></label>
        <label>Local send-by date and time (required)<Field name={`steps.${index}.sendByAt`} label={`Step ${index+1} deadline`} required live validate={() => endError ?? (Date.parse(step.sendByAt) <= Date.parse(step.scheduledAt) ? "Choose a deadline after the send time." : undefined)}><input aria-label="Local send-by date and time" type="datetime-local" value={deadline} onChange={event=>localChange(index,step,event.target.value,true)} required /></Field></label>
        <label>Why this time (required)<Field name={`steps.${index}.whyThisTime`} label={`Step ${index+1} timing reason`} required><textarea aria-label="Why this time" value={step.whyThisTime} onChange={event=>update(index,{whyThisTime:event.target.value})} rows={2}/></Field></label>
        <button type="button" className="text-link edit-action" onClick={()=>setSteps(steps.filter((_,i)=>i!==index))}>Remove step {index+1}</button>
      </div>;
    })}
    <Field name="steps" label="Channel steps" advisory validate={() => steps.length ? undefined : "Add a channel step before approval."}><button type="button" className="text-link edit-action edit-action--add" onClick={()=>setSteps([...steps,{channel:'email',timezone:newsletterZone,scheduledAt:'',sendByAt:'',localScheduledAt:'',localSendByAt:'',whyThisTime:'Selected by the operator.'}])}>Add email step</button></Field>
  </fieldset>;
}
