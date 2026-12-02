import {useResource} from '@/core/app/client/lib/use-resource';
import type {FlowGraph} from './graph';
import type {FlowStarterLibrary} from './starters';

export function FlowStarterLibraryPanel({canEdit, busy, onLoad}: {
  canEdit: boolean;
  busy: boolean;
  onLoad: (graph: FlowGraph) => void;
}) {
  const {data, error, loading, reload} = useResource<FlowStarterLibrary>('/api/flow-drafts/starters');
  return <section className="panel" aria-labelledby="flow-starters-heading">
    <h2 id="flow-starters-heading">Starter automations</h2>
    {loading && !data ? <p role="status">Loading starter automations…</p> : null}
    {error ? <p role="alert">Starter automations are unavailable. <button type="button" className="secondary-action" onClick={() => void reload()}>Try again</button></p> : null}
    {data && !error ? <>
      <p>Estimates use activity from this installation over the last {data.lookbackDays} days. Actual enrollment would depend on eligibility.</p>
      <div className="flow-starters">
        {data.starters.map(starter => <article key={starter.id} aria-labelledby={`flow-starter-${starter.id}`}>
          <h3 id={`flow-starter-${starter.id}`}>{starter.graph.name}</h3>
          <p>{starter.timing}</p>
          <p><strong>Estimated weekly enrollments: {starter.weeklyEnrollments.toLocaleString('en-US')}</strong> from {starter.basis}.</p>
          {canEdit ? <button type="button" className="secondary-action" disabled={busy} onClick={() => onLoad(starter.graph)}>Load {starter.graph.name.toLowerCase()} starter</button> : null}
        </article>)}
      </div>
    </> : null}
  </section>;
}
