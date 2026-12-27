import { TemplateLibrary } from './campaign-reuse';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useRouter } from '@tanstack/react-router';
import { requestJson } from '@/core/app/client/lib/api';
import { useResource } from '@/core/app/client/lib/use-resource';
import type { CampaignCollection, CampaignListEntry, DecisionDesk } from '@/core/app/client/lib/types';
import { DraftRevision, isIssueDraft } from './campaign-calendar';
import { useDraftTime } from './draft-time';

type StartedDraft = { campaignId: string; revisionId?: string };
type StartResult = StartedDraft | { previousList: CampaignListEntry[] | undefined };

const hasId = (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim());

// A failed document load may replace Campaigns with the browser's error
// page. Back can recover the confirmed IDs on this entry, never any wording.
function rememberStart(draft?: StartedDraft) {
  try {
    // Only annotate this entry. The router wraps history.replaceState and
    // starts another list load just as the editor document opens.
    History.prototype.replaceState.call(window.history, {...window.history.state, mangoDraft: draft}, '');
  } catch { /* The link on the current page still works without history. */ }
}

function CheckDrafts({previousList}: {previousList?: CampaignListEntry[]}) {
  const [added, setAdded] = useState<CampaignListEntry[]>();
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const draftTime = useDraftTime();
  const check = async () => {
    setChecking(true);
    setFailed(false);
    setAdded(undefined);
    try {
      const response = await requestJson<CampaignCollection>('/api/campaigns?state=draft', {cache: 'no-store'});
      if (response.status !== 200 || !Array.isArray(response.data?.campaigns)
        || response.data.campaigns.some(row => row?.state !== 'draft' || !hasId(row.id)
          || typeof row.createdAt !== 'string' || !Number.isFinite(Date.parse(row.createdAt))
          || (row.name !== null && typeof row.name !== 'string') || (row.activeRevisionId !== null && !hasId(row.activeRevisionId)))) {
        setFailed(true);
        return;
      }
      const seen = new Set(previousList?.map(row => row.id));
      const drafts = response.data.campaigns.filter(row => isIssueDraft(row) && !seen.has(row.id));
      setAdded(drafts);
    } catch {
      setFailed(true);
    } finally {
      setChecking(false);
    }
  };

  return <>
    <h2>Check for a saved draft</h2>
    <p className="notice-warning" role="alert">We couldn’t confirm whether Mango created the draft. The list below may be out of date. Check before starting another to avoid a duplicate.</p>
    <div className="detail-actions">
      <button type="button" className="secondary-action" disabled={checking} onClick={() => void check()}>
        {checking ? 'Checking…' : added || failed ? 'Check again' : 'Check saved drafts'}
      </button>
      <a className="text-link" href="/app/campaigns?state=draft">View all drafts</a>
    </div>
    {failed ? <p role="alert">Mango couldn’t load the saved drafts. Check again when you’re connected.</p> : null}
    {added ? <p role="status">{added.length
      ? `${previousList ? 'Drafts added to the list' : 'Saved newsletter drafts'} (${added.length}). Mango can’t identify your draft from the list alone. Check the creation time and open a draft to compare.`
      : `${previousList ? 'No additional drafts' : 'No newsletter drafts'} are visible yet. The request could still finish. Check again before starting another.`}</p> : null}
    {added?.length ? <ul className="starter-list">{added.map(row => <li key={row.id}>
      <Link className="text-link" to="/app/campaigns/$id/review" params={{id: row.id}} reloadDocument
        aria-describedby={`draft-id-${row.id}`}>
        <span><bdi>{row.name || 'Untitled campaign'}</bdi> · Created <time dateTime={row.createdAt} title={row.createdAt}>{draftTime(row.createdAt)}</time></span>
      </Link>
      <span id={`draft-id-${row.id}`}><DraftRevision campaign={row} /></span>
    </li>)}</ul> : null}
  </>;
}

/** The campaign starters the page's "New campaign" button opens. Starters load with the page, so opening is instant. */
export function NewCampaign({ open, commerceEnabled, aiEnabled, previousList }: { open: boolean; commerceEnabled:boolean; aiEnabled:boolean; previousList?: CampaignListEntry[] }) {
  const [busy,setBusy]=useState(false), [error,setError]=useState('');
  const [result, setResult] = useState<StartResult>();
  const [returned, setReturned] = useState<StartedDraft>();
  useEffect(() => {
    const receipt = window.history.state?.mangoDraft;
    if (hasId(receipt?.campaignId) && hasId(receipt?.revisionId)) setReturned(receipt);
  }, []);
  const recovery = useRef<HTMLElement>(null);
  useEffect(() => { if (result && open) recovery.current?.focus(); }, [result, open]);
  const navigate=useNavigate();
  const router=useRouter();
  // Opening the starter chooser expresses intent to enter the editor. Fetch
  // its code while the operator chooses; data and authorization stay live.
  useEffect(() => {
    if (open) void router.loadRouteChunk(router.routesById['/app/campaigns_/$id_/review'])?.catch(() => {});
  }, [open, router]);
  const signals=useResource<{starters:{id:string;title:string;evidence:string;available:boolean;detail:string}[];detail:string}>('/api/campaign-starters');
  const suggestions=useResource<DecisionDesk>('/api/decision-desk');
  const create=async (proposalId?:string,starterSourceId?:string)=>{
    if (busy || result) return;
    if (returned) {
      rememberStart();
      setReturned(undefined);
    }
    setBusy(true);setError('');
    let started: StartResult;
    try {
      const body = proposalId ? {} : starterSourceId ? { starterSourceId } : { mode: 'blank' };
      const path = proposalId ? `/api/proposals/${proposalId}/adopt` : '/api/campaigns';
      const {status, data} = await requestJson<{campaignId?:string;revisionId?:string;detail?:string;error?:string}>(path, {
        method: 'POST', body: JSON.stringify(body),
      });
      const {campaignId, revisionId, detail} = data;
      if (status >= 400 && status < 500 && !campaignId && typeof detail === 'string' && detail) {
        setError(detail);
        return;
      }
      // Compare with the list seen at the start, even if it refreshes later.
      started = status === (proposalId ? 200 : 201) && !data.error && hasId(campaignId) && (proposalId || hasId(revisionId))
        ? {campaignId, revisionId: proposalId ? undefined : revisionId} : {previousList};
    } catch {
      started = {previousList};
    } finally {
      setBusy(false);
    }
    setResult(started);
    if (!('campaignId' in started)) return;
    if (started.revisionId) rememberStart(started);
    // Document navigation can be stopped without rejecting the promise.
    // Leave the confirmed destination on this page in either case.
    await navigate({to:'/app/campaigns/$id/review', params:{id:started.campaignId}, reloadDocument:true}).catch(() => {});
  };
  if (!open) {
    if (!returned) return null;
    const found = previousList?.find(row => isIssueDraft(row)
      && row.id === returned.campaignId && row.activeRevisionId === returned.revisionId);
    if (previousList && !found) return null;
    return <aside className="notice-note draft-recovery" aria-label="Draft started here">
      {found ? <>
        <p>You started “<bdi>{found.name || 'Untitled campaign'}</bdi>” from this page.</p>
        <DraftRevision campaign={found} />
      </> : <p>Mango confirmed a draft started here. Your filters may hide it from the list.</p>}
      <Link className="secondary-action" to="/app/campaigns/$id/review" params={{id:returned.campaignId}} reloadDocument>Open saved draft</Link>
    </aside>;
  }
  if (result) return <section id="campaign-starters" className="panel draft-recovery" aria-label="Find your draft" ref={recovery} tabIndex={-1}>
    {'campaignId' in result ? <>
      <h2>Draft confirmed</h2>
      <p role="status">If the editor didn’t open, continue with this draft.</p>
      <Link className="secondary-action" to="/app/campaigns/$id/review" params={{id:result.campaignId}} reloadDocument>Open saved draft</Link>
      {result.revisionId ? <p className="draft-revision">Revision ID <bdi>{result.revisionId}</bdi></p> : null}
    </> : <CheckDrafts previousList={result.previousList} />}
  </section>;
  const current = suggestions.data?.proposals.filter(entry=>entry.proposal.state==='proposed'&&Date.parse(entry.proposal.sendByAt)>Date.now()) ?? [];
  return <section id="campaign-starters" className="panel new-campaign-panel" aria-label="Choose a campaign starter"><h2>Start a campaign</h2>
    <div className="starter-grid">
      <div className="starter-group"><h3>From scratch</h3><button type="button" className="secondary-action" disabled={busy} onClick={()=>void create()}>Blank newsletter</button><p className="muted-copy">Write your own email. No AI or store connection needed.</p></div>
      {commerceEnabled ? <div className="starter-group"><h3>From store signals</h3>
        {signals.data?.starters.length ? <ul className="starter-list">{signals.data.starters.map(source=><li key={source.id}><button type="button" className="secondary-action" disabled={busy||!source.available} onClick={()=>void create(undefined,source.id)}>{source.title}</button><p>{source.evidence}</p>{source.detail?<p>{source.detail}</p>:null}</li>)}</ul> : null}
        {signals.data?.detail?<p className="starter-note">{signals.data.detail}</p>:null}
      </div> : null}
      {commerceEnabled && aiEnabled ? <div className="starter-group"><h3>Saved suggestions</h3>
        {current.length ? <ul className="starter-list">{current.map(entry=><li key={entry.proposal.id}><button type="button" className="secondary-action" disabled={busy} onClick={()=>void create(entry.proposal.id)}>{entry.proposal.title}</button></li>)}</ul>
          : <p className="starter-note">No current store suggestions. Generate one from the Decision Desk when evidence and AI are configured.</p>}
      </div> : null}
    </div>
    <TemplateLibrary/>
    {error?<p className="inline-error" role="alert">{error}</p>:null}</section>;
}
