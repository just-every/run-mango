import {useState} from 'react';

import {requestJson} from '@/core/app/client/lib/api';
import {useResource} from '@/core/app/client/lib/use-resource';

const path = '/api/settings/campaign-approval';
type Setting = {enabled:boolean};

export function CampaignApprovalSetting() {
  const setting = useResource<Setting>(path);
  const [pending,setPending] = useState(false);
  const [notice,setNotice] = useState('');
  const [failed,setFailed] = useState(false);

  async function save(enabled: boolean) {
    setPending(true);
    setNotice('');
    setFailed(false);
    try {
      const result = await requestJson<Setting>(path,{method:'PUT',body:JSON.stringify({enabled})});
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
        onChange={event => void save(event.target.checked)} />
      Require two-person campaign approval
    </label>
    <p className="muted-copy">Another eligible operator must approve each saved campaign revision. Reviewers see requests on their Decision Desk and get email through your connected sending provider.</p>
    {setting.error ? <p className="inline-error" role="alert">Campaign approval settings could not load. <button type="button" onClick={() => void setting.reload()}>Try again</button></p> : null}
    {notice ? <p className={failed?'inline-error':'action-notice'} role={failed?'alert':'status'}>{notice}</p> : null}
  </div>;
}
