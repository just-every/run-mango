import {useState} from 'react';

import {requestJson} from '@/core/app/client/lib/api';
import {useResource} from '@/core/app/client/lib/use-resource';

const path = '/api/settings/campaign-approval';
type Delegation = {subjectTests:boolean; retrospective:boolean};
type Setting = {enabled:boolean; delegation:Delegation & {id:string}};

export function CampaignApprovalSetting() {
  const setting = useResource<Setting>(path);
  const [pending,setPending] = useState(false);
  const [notice,setNotice] = useState('');
  const [failed,setFailed] = useState(false);

  async function save(change: {enabled:boolean} | {delegation:Delegation;expectedId:string}) {
    setPending(true);
    setNotice('');
    setFailed(false);
    try {
      const result = await requestJson<Setting>(path,{method:'PUT',body:JSON.stringify(change)});
      if (result.status >= 300) throw new Error('Setting unavailable');
      setting.replace(result.data);
      setNotice('Campaign approval setting saved.');
    } catch {
      setFailed(true);
      setNotice('The setting could not be saved. Reload Settings and try again.');
    } finally {
      setPending(false);
    }
  }

  return <div>
    <label>
      <input type="checkbox" checked={setting.data?.enabled??false} disabled={!setting.data||pending}
        onChange={event => void save({enabled:event.target.checked})} />
      Require two-person campaign approval
    </label>
    <p className="muted-copy">Another eligible operator must approve each saved campaign revision. Reviewers see requests on their Decision Desk and get email through your connected sending provider.</p>
    <fieldset disabled={!setting.data || pending}>
      <legend>Delegated email scheduling</legend>
      <p>For a paired Business, grant campaigns:delegate separately. Existing sends and reviews keep their original requirements. Two-person approval always requires native review.</p>
      {(['subjectTests','retrospective'] as const).map(option => <label key={option}>
        <input type="checkbox" checked={setting.data?.delegation[option] ?? false}
          onChange={event => setting.data && void save({expectedId:setting.data.delegation.id, delegation:{
            subjectTests: !!setting.data?.delegation.subjectTests, retrospective: !!setting.data?.delegation.retrospective,
            [option]:event.target.checked,
          }})} />
        {option === 'subjectTests' ? 'Allow fixed-time subject tests' : 'Allow retrospective review without a pre-send mark'}
      </label>)}
      <p>Policy approval still waits for sign-off. A review normally waits for a mark at <a href="/agents">Agents</a>.
        Retrospective review lets delegated mail leave immediately. Review or flag it there.
        Changing either option stops unfinished delegated schedules. Cancel and reconcile them before replacing.</p>
    </fieldset>
    {setting.error ? <p className="inline-error" role="alert">Campaign approval settings could not load. <button type="button" onClick={() => void setting.reload()}>Try again</button></p> : null}
    {notice ? <p className={failed?'inline-error':'action-notice'} role={failed?'alert':'status'}>{notice}</p> : null}
  </div>;
}
