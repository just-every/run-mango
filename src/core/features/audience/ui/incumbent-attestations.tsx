import {useId} from 'react';
import {useDateFormatter} from '@/core/app/client/lib/use-date-formatter';
import {attestationKeys,attestationWording,plainPreset,type AttestationInput,type AttestationScope,type LastAnswers} from '../../move-in/incumbent-policy';

type Source={sourceKey:string;sourceName:string;accepted:boolean;reason?:string;/** People the file calls subscribed, those of them who need the export time, and those who get nothing as the answers stand, where that is known. */people?:number;undated?:number;waiting?:number;
  /** What the owner answered last time for the same list. */last?:LastAnswers};
/** What the current answers mean, for the owner's own file and for one an agent sent. */
const outcome=({people,waiting}:Source)=>people===undefined||waiting===undefined?'':waiting?` As the answers stand, ${waiting.toLocaleString('en-US')} of the ${people.toLocaleString('en-US')} ${people===1?'person':'people'} this file calls subscribed ${waiting===1?'gets':'get'} no mail.`:'';
/** Said above both kinds of preview: people who would lose the mail they get now. */
export const StopsMail=({people}:{people?:number})=>people?<p className="notice-warning" role="alert"><strong>{people.toLocaleString('en-US')}</strong> {people===1?'person who gets':'people who get'} your emails now would stop getting them. If you do not want that, check the consent answers and the export time, which is in UTC, and preview again before you start.</p>:null;
const choices=[['yes','I attest'],['no','No'],['not-sure','Not sure']] as const;
const said={...Object.fromEntries(choices),'':'No answer'} as Record<AttestationInput['answers'][keyof AttestationInput['answers']],string>;
const unanswered:AttestationInput['answers']={brand:'',category:'',frequency:'',jurisdiction:'',wording:'',notPurchased:''};
type Props={sources:Source[];scope:AttestationScope;values:AttestationInput[];onChange:(value:AttestationInput)=>void;disabled:boolean;title?:string;
  /** Takes over the details the last answers were about, before the answers themselves. */ onScope?:(scope:AttestationScope)=>void;
  /** What the owner does once the last answers are taken over. */ then?:string;
  /** What happens to a changed answer. */ after?:string;
  /** Where a page shows more than one of these. */ id?:string};
/** Every statement starts unanswered; source consent is never inferred from a file. */
export function IncumbentAttestations({sources,scope,values,onChange,onScope,disabled,title='Mailchimp-held consent',then='preview again',after='Preview again after changing answers.',id='incumbent-title'}:Props) {
  return <section className="panel audience-import-panel" aria-labelledby={id}>
    <h2 id={id}>{title}</h2>
    <p>Review each moved audience separately. A “no”, a “not sure” or an unanswered statement keeps its rows non-subscribed. Restrictions always win. This records your attestation and sends no confirmation message.</p>
    {sources.map((source,index)=>{
      const plain=source.sourceKey.startsWith(plainPreset+':');
      const value=values.find(row=>row.sourceKey===source.sourceKey),last=plain?undefined:source.last;
      const wording=attestationWording(scope,source.sourceName.includes(' — ')?source.sourceName.split(' — ')[0]:'Mailchimp',plain,value?.requireConfirmation);
      const update=(change:Partial<AttestationInput>)=>onChange({...value??{nonce:crypto.randomUUID(),sourceKey:source.sourceKey,typedSource:'',answers:unanswered},...change});
      return <fieldset className="audience-import-mapping-file" key={source.sourceKey} disabled={disabled}><legend>{source.sourceName}</legend>
        {plain?<div className="notice-note">
          <p>Only explicit email opt-ins with their original date, method and disclosure can use your statement. Mango records who attested and when. A separate confirmation in the file keeps its own date.</p>
          <label><input type="checkbox" checked={value?.requireConfirmation??false} onChange={event=>update({requireConfirmation:event.currentTarget.checked, answers:{...value?.answers??unanswered,wording:''}})}/> Require a separate confirmation for every email opt-in in this file</label>
          <p className="quiet-caption">With this option, people without a second record stay off the list. No email will be sent.</p>
        </div>:null}
        {last&&onScope?<LastTime last={last} scope={scope} answers={value?.answers} then={then} onUse={()=>{onScope(last.scope);update({nonce:crypto.randomUUID(),answers:last.answers});}}/>:null}
        {attestationKeys.map(key=><fieldset key={key}><legend>{wording[key]}</legend>
          {choices.map(([answer,label])=><label key={answer}><input type="radio" name={`attest-${id}-${index}-${key}`} checked={value?.answers[key]===answer} onChange={()=>update({answers:{...unanswered,...value?.answers,[key]:answer}})}/> {label}{' '}</label>)}
        </fieldset>)}
        <div className="audience-import-consent-grid">
          <label>Type the source name to confirm: {source.sourceName}<input value={value?.typedSource??''} onChange={event=>update({typedSource:event.currentTarget.value})}/></label>
          {!plain?<label>Export creation time (UTC, {source.undated?`needed for ${source.undated.toLocaleString('en-US')} ${source.undated===1?'person':'people'}`:'for rows'} with no recorded time)<input type="datetime-local" value={value?.exportCreatedAt?.slice(0,16)??''} onChange={event=>update({exportCreatedAt:event.currentTarget.value?event.currentTarget.value+':00Z':undefined})}/></label>:null}
        </div>
        <p className="quiet-caption">{source.accepted?source.reason==='source-evidence-time-in-future'?'The export creation time is later than now, so nobody is subscribed. Enter it in UTC, not local time.'
          :source.reason==='source-export-creation-time-missing'?'Rows with no recorded time stay non-subscribed until you enter the export creation time.':'Attestation affirmed in the current preview.'
          :source.reason==='attestation-answered-no'?'You answered no, so this file subscribes nobody.'
          :source.reason==='attestation-wording-missing'?'Enter the original consent text and its version.'
          :source.reason==='attestation-missing'?'Answer each statement and type the source name above.':`Preview reason: ${source.reason??'attestation-missing'}.`}{outcome(source)} {after}</p>
      </fieldset>;
    })}
  </section>;
}

/** Last time's answers, shown beside the questions. They fill in nothing until the owner takes them over. */
function LastTime({last,scope,answers,then,onUse}:{last:LastAnswers;scope:AttestationScope;answers?:AttestationInput['answers'];then:string;onUse:()=>void}) {
  const title=useId(),formatDate=useDateFormatter();
  // An answer is about the statement as it read. Details that say something else now make it another statement.
  const same=Object.entries(last.scope).every(([field,value])=>{const now=scope[field as keyof AttestationScope].trim();return !now||now===value;});
  const taken=attestationKeys.every(key=>answers?.[key]===last.answers[key]);
  return <div className="notice-note audience-import-last-answers" role="group" aria-labelledby={title}>
    <p id={title}><strong>Your last answers</strong>, given <time dateTime={new Date(last.at).toISOString()}>{formatDate(last.at)}</time> for {last.sourceName}</p>
    <ul>{attestationKeys.map(key=><li key={key}>{last.statements[key]} <strong>{said[last.answers[key]]}</strong></li>)}</ul>
    {same?<><p>They do not count for this file yet. If they are still true, use them. This also fills in the consent details above that are empty. You then type the source name and {then}.</p>
      <button className="secondary-action" type="button" onClick={onUse}>Use these answers</button></>
      :<p>The consent details above are not the ones you answered for, so these answers do not fit. Answer the statements below.</p>}
    <p role="status">{same&&taken?'The answers below are the same as these.':''}</p>
  </div>;
}
