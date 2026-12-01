import {useResource} from '@/core/app/client/lib/use-resource';
import {usePermissions} from './permissions';

type InboxEntry = {href:string;name:string;requester:string|null};

export function ApprovalInbox() {
  const {can} = usePermissions();
  return can('campaign.approve') ? <ReviewerInbox /> : null;
}

function ReviewerInbox() {
  const resource = useResource<{requests:InboxEntry[]}>('/api/campaign-approval-requests');
  if (resource.error) return <p className="inline-error" role="alert">Approval requests could not load. <button type="button" onClick={() => void resource.reload()}>Try again</button></p>;
  if (!resource.data?.requests.length) return null;
  return <section className="panel" aria-labelledby="approval-inbox-title">
    <h2 id="approval-inbox-title">Campaigns requested for your approval</h2>
    <ul>
      {resource.data.requests.map(request => <li key={request.href}>
        <a href={request.href}>{request.name}</a>{request.requester ? ` · Requested by ${request.requester}` : null}
      </li>)}
    </ul>
  </section>;
}
