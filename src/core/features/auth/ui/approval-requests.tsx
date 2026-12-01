import {useDateFormatter} from '@/core/app/client/lib/use-date-formatter';
import {useState} from 'react';

import {requestJson} from '@/core/app/client/lib/api';
import {useResource} from '@/core/app/client/lib/use-resource';
import {usePermissions} from './permissions';

type ApprovalRequest = {
  revisionId:string;
  savedAt:number;
  operator:string|null;
  requestedAt:number;
  blockedHosts:Array<{host:string}>;
};
type RequestResult = {error?:string;detail?:string;emailPending?:boolean;emailUnconfirmed?:boolean};

export function ApprovalRequests({campaignId,revisionId,savedAt,editable,dirty,secondPerson,restriction}: {
  campaignId:string;revisionId:string;savedAt:number;editable:boolean;dirty:boolean;secondPerson:boolean;restriction?:string;
}) {
  const formatDate = useDateFormatter();
  const {can} = usePermissions();
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState('');
  const query = editable ? `?savedAt=${savedAt}` : '';
  const resource = useResource<{requests:ApprovalRequest[]}>(`/api/campaigns/${campaignId}/approval-requests${query}`);
  const showRequest = editable && can('draft.write') && (secondPerson || !can('campaign.approve'));

  async function request() {
    setBusy(true);
    setNotice('');
    try {
      const result = await requestJson<RequestResult>(`/api/campaigns/${campaignId}/request-approval`,{
        method:'POST',body:JSON.stringify({revisionId,savedAt}),
      });
      if (result.status >= 300) {
        setNotice(result.data.error === 'no_eligible_reviewer' ? 'There is no other active operator eligible to approve. Ask the owner to add a reviewer.'
          : result.data.detail ?? 'Approval could not be requested. Reload and review the current saved draft.');
        return;
      }
      await resource.reload();
      setNotice(result.data.emailUnconfirmed ? 'The request appears on the reviewer’s Decision Desk. Email delivery could not be confirmed.'
        : result.data.emailPending ? 'The request appears on the reviewer’s Decision Desk. Email is queued.'
        : 'Approval requested for the saved revision.');
    } catch {
      setNotice('The request could not be confirmed. Reload before trying again.');
    } finally {
      setBusy(false);
    }
  }

  const latest = resource.data?.requests.find(row => row.revisionId===revisionId && (!editable || row.savedAt===savedAt));
  if (!latest && !showRequest && !notice) return null;
  return <div className="notice-note">
    {latest ? <p>Approval requested by {latest.operator??'an operator'} on {formatDate(new Date(latest.requestedAt).toISOString())}.</p> : null}
    {latest?.blockedHosts.length ? <p>Blocked hosts in this request: {latest.blockedHosts.map(entry=>entry.host).join(', ')}.</p> : null}
    {showRequest ? <>
      <p>{restriction ?? 'A Manager, Admin or Owner can approve the saved revision.'}</p>
      <button type="button" className="secondary-action" disabled={busy||dirty} onClick={() => void request()}>Request approval</button>
      {dirty ? <p>Save changes before requesting approval.</p> : null}
    </> : null}
    {notice ? <p role="status">{notice}</p> : null}
  </div>;
}
