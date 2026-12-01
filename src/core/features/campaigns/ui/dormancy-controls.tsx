import {useState} from 'react';
import {requestJson} from '@/core/app/client/lib/api';
import {engagementWindowDays,readCampaignInactivityPolicy,type CampaignInactivityPolicy} from '@/core/features/audience/dormancy-policy';
export function DormancyControls({campaignId,revisionId,expectedUpdatedAt,policyJson,disabled,onSaving,onSaved}:{campaignId:string;revisionId:string;expectedUpdatedAt:string;policyJson?:string;disabled:boolean;onSaving:(saving:boolean)=>void;onSaved:()=>Promise<void>}) {
  const [pending,setPending]=useState<CampaignInactivityPolicy|null>(null);
  const policy=pending??readCampaignInactivityPolicy(policyJson),[error,setError]=useState('');
  const save=async(next:typeof policy)=>{
    setPending(next);onSaving(true);setError('');
    try{
      const result=await requestJson(`/api/campaigns/${campaignId}/dormancy`,{method:'PUT',body:JSON.stringify({revisionId,expectedUpdatedAt,policy:next})});
      if(result.status>=300){setError('Inactivity policy could not be saved. Reload and try again.');return;}
      const checks=await requestJson(`/api/campaigns/${campaignId}/checks`,{method:'POST',body:JSON.stringify({revisionId})});
      await onSaved();
      if(checks.status>=300)setError('Inactivity policy saved, but checks could not be refreshed.');
    }catch{setError('Inactivity policy could not be confirmed. Reload before approving.');}finally{setPending(null);onSaving(false);}
  };
  return <fieldset className="composition-fieldset dormancy-controls"><legend>Inactivity for this campaign</legend>
    <p>Dormant means no activity for {policy.windowDays} days.</p>
    <label><input type="checkbox" checked={policy.enabled} disabled={disabled} onChange={e=>void save({...policy,enabled:e.target.checked})}/> Exclude dormant contacts</label>
    <button className="secondary-action" type="button" disabled={disabled||!policy.enabled||policy.includeOpenOnly} onClick={()=>void save({...policy,includeOpenOnly:true})}>{policy.includeOpenOnly?'Open-only contacts included':'Include open-only contacts'}</button>
    <label><input type="checkbox" checked={policy.engagedOnly} disabled={disabled} aria-describedby="engaged-only-description" onChange={e=>void save({...policy,engagedOnly:e.target.checked})}/> Engaged only</label>
    <p id="engaged-only-description">Exclude contacts after {engagementWindowDays} days without a human click, order, SMS reply or form submission. Opens do not count.</p>
    {error?<p className="inline-error" role="alert">{error}</p>:null}
  </fieldset>;
}
