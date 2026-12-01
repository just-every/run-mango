import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useResource } from '@/core/app/client/lib/use-resource';
import { Modal } from '@/core/app/client/ui/modal';
import type { SavedSegment, SegmentMemberPage } from '../segments';

export function SegmentMembers({ segment, onClose }: { segment: SavedSegment; onClose: () => void }) {
  const [offset, setOffset] = useState(0);
  const { data, error, loading, reload } = useResource<SegmentMemberPage>(
    `/api/audience/segments/${encodeURIComponent(segment.id)}/members?offset=${offset}`,
  );

  return <Modal open role="dialog" title={`Members of ${segment.name}`} onClose={onClose}>
    <div className="edit-actions">
      <button className="secondary-action" type="button" onClick={onClose}>Close</button>
      <button className="secondary-action" type="button" disabled={loading} onClick={() => {
        if (offset) setOffset(0);
        else void reload();
      }}>Refresh members</button>
    </div>
    {loading ? <p role="status">Loading segment members…</p> : null}
    {!loading && error ? <p role="alert">{error}</p> : null}
    {!loading && !error && data?.status === 'unavailable' ? <div role="status">
      <p>Segment membership unavailable</p>
      <p>{data.detail}</p>
    </div> : null}
    {!loading && !error && data?.status === 'available' ? <>
      <p role="status">{data.total === 0 ? 'No contacts currently match.' : `${data.total.toLocaleString()} matching ${data.total === 1 ? 'contact' : 'contacts'}`}</p>
      {data.members.length ? <ul>
        {data.members.map(member => <li key={member.id}>
          <Link className="text-link" to="/app/audience/$id" params={{ id: member.id }}>{member.displayName}</Link>
          {member.email ? <> · {member.email}</> : null}
        </li>)}
      </ul> : null}
      <div className="edit-actions">
        {data.previousOffset !== null ? <button className="text-link" type="button" onClick={() => setOffset(data.previousOffset!)}>Previous</button> : null}
        {data.nextOffset !== null ? <button className="text-link" type="button" onClick={() => setOffset(data.nextOffset!)}>Next</button> : null}
      </div>
    </> : null}
  </Modal>;
}
