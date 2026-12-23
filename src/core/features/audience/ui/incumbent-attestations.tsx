import {attestationKeys,attestationWording,type AttestationInput,type AttestationScope} from '../../move-in/incumbent-policy';

type Source={sourceKey:string;sourceName:string;accepted:boolean;reason?:string;/** People the file calls subscribed, those of them who need the export time, and those who get nothing as the answers stand, where that is known. */people?:number;undated?:number;waiting?:number};
/** What the current answers mean, for the owner's own file and for one an agent sent. */
const outcome=({people,waiting}:Source)=>people===undefined||waiting===undefined?'':waiting?` As the answers stand, ${waiting.toLocaleString('en-US')} of the ${people.toLocaleString('en-US')} ${people===1?'person':'people'} this file calls subscribed ${waiting===1?'gets':'get'} no mail.`:'';
/** Said above both kinds of preview: people who would lose the mail they get now. */
export const StopsMail=({people}:{people?:number})=>people?<p className="notice-warning" role="alert"><strong>{people.toLocaleString('en-US')}</strong> {people===1?'person who gets':'people who get'} your emails now would stop getting them. If you do not want that, check the consent answers and the export time, which is in UTC, and preview again before you start.</p>:null;
type Props={sources:Source[];scope:AttestationScope;values:AttestationInput[];onChange:(value:AttestationInput)=>void;disabled:boolean;title?:string;
  /** What happens to a changed answer. */ after?:string;
  /** Where a page shows more than one of these. */ id?:string};
/** Every statement starts unanswered; source consent is never inferred from a file. */
export function IncumbentAttestations({sources,scope,values,onChange,disabled,title='Mailchimp-held consent',after='Preview again after changing answers.',id='incumbent-title'}:Props) {
  return <section className="panel audience-import-panel" aria-labelledby={id}>
    <h2 id={id}>{title}</h2>
    <p>Review each moved audience separately. An unanswered statement or “not sure” keeps its rows non-subscribed. Restrictions always win. This records your attestation and sends no confirmation message.</p>
    {sources.map((source,index)=>{
      const wording=attestationWording(scope,source.sourceName.includes(' — ')?source.sourceName.split(' — ')[0]:'Mailchimp');
      const value=values.find(row=>row.sourceKey===source.sourceKey);
      const update=(change:Partial<AttestationInput>)=>onChange({...value??{nonce:crypto.randomUUID(),sourceKey:source.sourceKey,typedSource:'',answers:{brand:'',category:'',frequency:'',jurisdiction:'',wording:'',notPurchased:''}},...change});
      return <fieldset className="audience-import-mapping-file" key={source.sourceKey} disabled={disabled}><legend>{source.sourceName}</legend>
        {attestationKeys.map(key=><fieldset key={key}><legend>{wording[key]}</legend>
          <label><input type="radio" name={`attest-${id}-${index}-${key}`} checked={value?.answers[key]==='yes'} onChange={()=>update({answers:{brand:'',category:'',frequency:'',jurisdiction:'',wording:'',notPurchased:'',...value?.answers,[key]:'yes'}})}/> I attest</label>{' '}
          <label><input type="radio" name={`attest-${id}-${index}-${key}`} checked={value?.answers[key]==='not-sure'} onChange={()=>update({answers:{brand:'',category:'',frequency:'',jurisdiction:'',wording:'',notPurchased:'',...value?.answers,[key]:'not-sure'}})}/> Not sure</label>
        </fieldset>)}
        <div className="audience-import-consent-grid">
          <label>Type the source name to confirm: {source.sourceName}<input value={value?.typedSource??''} onChange={event=>update({typedSource:event.currentTarget.value})}/></label>
          <label>Export creation time (UTC, {source.undated?`needed for ${source.undated.toLocaleString('en-US')} ${source.undated===1?'person':'people'}`:'for rows'} with no recorded time)<input type="datetime-local" value={value?.exportCreatedAt?.slice(0,16)??''} onChange={event=>update({exportCreatedAt:event.currentTarget.value?event.currentTarget.value+':00Z':undefined})}/></label>
        </div>
        <p className="quiet-caption">{source.accepted?source.reason==='source-evidence-time-in-future'?'The export creation time is later than now, so nobody is subscribed. Enter it in UTC, not local time.'
          :source.reason==='source-export-creation-time-missing'?'Rows with no recorded time stay non-subscribed until you enter the export creation time.':'Attestation affirmed in the current preview.':`Preview reason: ${source.reason??'attestation-missing'}.`}{outcome(source)} {after}</p>
      </fieldset>;
    })}
  </section>;
}
