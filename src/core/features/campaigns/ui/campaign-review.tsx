import { SubjectTestSummary } from './subject-test-summary';
import { CampaignRecurrence } from './campaign-recurrence';
import {CatalogCounts} from './catalog-counts';
import {DormancyControls} from './dormancy-controls';
import { BlockedLinkHosts } from './blocked-link-hosts';
import { CampaignAttributionSummary } from './campaign-attribution';
import {ApprovalRequests} from '@/core/features/auth/ui/approval-requests';
import {usePermissions} from '@/core/features/auth/ui/permissions';
import {TestSendHistory,type TestSendAccess} from './test-send-history';
import {FollowupParent} from './campaign-followup';
import { DuplicateCampaign, SaveCampaignTemplate } from './campaign-reuse';
import { Modal } from '@/core/app/client/ui/modal';
import { Disclosure } from '@/core/app/client/ui/disclosure';
import { Field, ValidationForm } from '@/core/app/client/ui/validation-form';
import { type FieldErrors } from '@/core/app/client/ui/field-errors';
import { compositionFieldErrors } from './composition-field-errors';
import { approvalFieldErrors } from './approval-field-errors';
import { summarizeAudienceRules } from '../audience-summary';
import { Link, useParams, useBlocker, useLoaderData, useLocation, useNavigate } from '@tanstack/react-router';
import { useContext, useEffect, useRef, useState } from 'react';
import { ResourceSnapshot } from '@/core/app/client/lib/resource-snapshot';
import type { SavedSegment } from '@/core/features/audience/segments';

import { requestJson } from '@/core/app/client/lib/api';
import type { ApprovalBlocker, CampaignDetail, Check, Revision } from '@/core/app/client/lib/types';
import { useResource } from '@/core/app/client/lib/use-resource';
import { LoadState } from '@/core/app/client/ui/layout';
import { CampaignStatusPill } from './campaign-status-pill';

import { ApprovalCheckList, approvalFindingDescription } from './approval-check-list';
import { AudienceSnapshot, savedAudienceExclusions } from './audience-snapshot';
import { CampaignCompositionEditor } from './composition-editor';
import { DeliveryPlan } from './delivery-plan';
import { toDraftComposition, type DraftComposition } from './draft-composition';
import { RevisionPreviews } from './revision-previews';

type ReviewData = CampaignDetail & { blockers: ApprovalBlocker[]; secondPersonApproval:boolean; approvalRestriction?:string };
type RecipientLocalReview = {digest: string; checks: ApprovalBlocker[]};

export function CampaignReviewPage() {
  const {can}=usePermissions();
  const { id } = useParams({ from: '/app/campaigns_/$id_/review' });
  const { modules } = useLoaderData({ from: '/app' });
  const navigate = useNavigate();
  const search = new URLSearchParams(useLocation({select:location => location.searchStr}));
  const { data, error, loading, reload, replace } = useResource<ReviewData>(`/api/campaigns/${id}/review`);
  const audiences = useContext(ResourceSnapshot)['/api/audience/segments'] as { segments: SavedSegment[] } | undefined;
  const testAccess=useResource<TestSendAccess>(`/api/campaigns/${id}/test-sends`);
  const [draft, setDraft] = useState<DraftComposition | undefined>(() => data?.revision ? toDraftComposition(data.revision, data.links, data.steps) : undefined);
  const [notice, setNotice] = useState<string>();
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const [focusRefusal, setFocusRefusal] = useState(false);
  useEffect(() => {
    if (!focusRefusal || !notice) return;
    // Let mounted fields render their feedback and retain their existing focus.
    const frame = requestAnimationFrame(() => {
      if (!document.querySelector('#campaign-composer .field-error')) noticeRef.current?.focus();
      setFocusRefusal(false);
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRefusal, notice]);
  const [noticeKind, setNoticeKind] = useState<'saved'|'success'|'error'>('error');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [validationRequest, setValidationRequest] = useState(0);
  const [testErrors, setTestErrors] = useState<FieldErrors>({});
  const [actionBlockers, setActionBlockers] = useState<ApprovalBlocker[]>();
  const [busy, setBusy] = useState<'save' | 'approve' | 'test' | 'reload' | 'acknowledge' | 'discard' | undefined>();
  const [needsCanonicalRead, setNeedsCanonicalRead] = useState(false);
  const [testChannel, setTestChannel] = useState<'email' | 'sms'>('email');
  const [testDestination, setTestDestination] = useState('');
  const [confirmingApproval, setConfirmingApproval] = useState(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const [recipientLocalReview, setRecipientLocalReview] = useState<RecipientLocalReview>();
  useEffect(()=>{
    if (!testAccess.data) return;
    const delay=Math.max(0,Date.parse(testAccess.data.allowance.resetsAt)-Date.now());
    const timer=setTimeout(()=>void testAccess.reload(),Math.min(delay+100,2147483647));
    return ()=>clearTimeout(timer);
  },[testAccess.data?.allowance.resetsAt]);
  const savedDraft = data?.revision ? toDraftComposition(data.revision, data.links, data.steps) : undefined;
  const savedComposition = savedDraft && JSON.stringify(savedDraft);

  useEffect(() => {
    // Repeated reads of the same saved composition must not overwrite edits made while they were in flight.
    if (savedComposition) setDraft(JSON.parse(savedComposition));
  }, [data?.revision?.id, savedComposition]);

  const dirty = Boolean(draft && savedComposition && JSON.stringify(draft) !== savedComposition);
  const navigation = useBlocker({shouldBlockFn: () => dirty, enableBeforeUnload: dirty, withResolver: true});

  if (loading && !data) return <LoadState />;
  if (!data || !data.revision) return <LoadState error={error ?? 'This review could not find a saved revision.'} />;
  if (!draft || !savedDraft) return <LoadState />;
  const revision = data.revision;
  const savedAt = Date.parse(revision.updatedAt);
  const linkedRevision = search.get('revisionId'), linkedSave = search.get('savedAt');
  if ((linkedRevision !== null || linkedSave !== null)
      && (linkedRevision !== revision.id || linkedSave !== String(savedAt) || revision.state !== 'draft')) {
    return <section className="panel" aria-labelledby="stale-review-title">
      <h1 id="stale-review-title">This saved revision is no longer awaiting approval</h1>
      <p>The campaign changed after the request. Open the campaign to review its current saved revision.</p>
      <Link to="/app/campaigns/$id/review" params={{id}}>Open current campaign review</Link>
    </section>;
  }
  const editable = revision.state === 'draft' && ['draft','scheduled'].includes(data.campaign.state) && can('draft.write');
  const sourceSegment = editable && !revision.audienceMasked && revision.draftAudienceId
    ? audiences?.segments.find(segment => segment.id === revision.draftAudienceId)
    : undefined;
  const discarded = revision.state === 'discarded';
  const canDiscard = editable && data.campaign.state === 'draft' && !revision.hasSponsorship;
  const pendingText = [
    draft.name !== savedDraft.name && 'campaign name',
    draft.emailSubject !== savedDraft.emailSubject && 'subject',
    draft.preheader !== savedDraft.preheader && 'preheader',
    draft.emailBody !== savedDraft.emailBody && 'body',
  ].filter(Boolean).join(', ');
  const previewState = busy === 'save' ? 'saving' : needsCanonicalRead ? 'reload' : dirty ? {pendingText} : undefined;
  const findings = [...(actionBlockers ?? data.blockers), ...(data.checks ?? [])].filter((check, index, all) =>
    all.findIndex(other => other.kind === check.kind && other.detail === check.detail && other.status === check.status && other.blocking === check.blocking) === index);
  const blockingFindings = findings.filter(check => check.blocking);
  const approvalBlocked = needsCanonicalRead || Boolean(data.approvalRestriction) || blockingFindings.length > 0;
  const sourceBlocked = blockingFindings.some(check => check.kind === 'audience.source-freshness');

  const recipientLocal = data.steps.some(step => step.scheduleMode === 'recipient-local');
  const recheck = async (confirm = false) => {
    if (busy || dirty || needsCanonicalRead) return;
    setBusy('reload'); setNotice(undefined); setNoticeKind('error');
    try {
      const response = await requestJson<{blockers: ApprovalBlocker[]; checks: ApprovalBlocker[]; recipientLocalReviewDigest?: string}>(`/api/campaigns/${id}/checks`, {
        method: 'POST', body: JSON.stringify({revisionId: revision.id}),
      });
      if (response.status >= 300) {setNotice('Checks could not be refreshed. Reload the saved revision and try again.'); return;}
      await reload(); setActionBlockers(undefined);
      if (confirm && !response.data.blockers.length && response.data.recipientLocalReviewDigest) {
        setRecipientLocalReview({
          digest: response.data.recipientLocalReviewDigest,
          checks: response.data.checks.filter(check => check.kind === 'schedule.recipient-local-cutoff' || check.kind === 'schedule.recipient-local-fallback'),
        });
        setConfirmingApproval(true);
      }
    } catch {setNotice('Checks could not be refreshed. Check your connection and try again.');}
    finally {setBusy(undefined);}
  };

  const action = async (kind: 'approve' | 'test') => {
    if (busy) return;
    setNoticeKind('error');
    if (needsCanonicalRead) {setNotice('Reload the saved revision before approving or sending a test.'); return;}
    if (dirty) {setNotice('Save or discard your changes before using the saved revision.'); return;}
    if (kind === 'approve' && approvalBlocked) {setNotice('Resolve the blocking approval checks before scheduling.'); return;}
    if (kind === 'test' && !testDestination.trim()) {
      setNotice('Enter an operator-approved test destination before requesting a test send.');
      return;
    }
    setBusy(kind);
    setNotice(undefined);
    setActionBlockers(undefined);
    try {
    const response = await requestJson<{ status?: string; blockers?: ApprovalBlocker[]; error?: string; detail?:string; disposition?: 'accepted' | 'handoff-unknown'; results?: Array<{to:string}> }>(
      `/api/campaigns/${id}/${kind === 'test' ? 'test-send' : 'approve'}`,
      {
        method: 'POST',
        body: JSON.stringify(kind === 'test'
          ? { revisionId: revision.id, channel: testChannel, to: testAccess.data?.canType ? testDestination.split(',').map(value=>value.trim()).filter(Boolean) : testDestination }
          : { revisionId: revision.id, savedAt, idempotencyKey: crypto.randomUUID(), recipientLocalReviewDigest: recipientLocalReview?.digest }),
      },
    );
    if (response.status === 409 && response.data.blockers) {
      setActionBlockers(response.data.blockers);
      setFieldErrors(approvalFieldErrors(response.data.blockers, draft));
      if (kind === 'approve') setValidationRequest(request => request + 1);
      setNotice(kind === 'test' ? `${response.data.results?.length ? 'Tests already handed to the provider for '+response.data.results.map(item=>item.to).join(', ')+'. ' : ''}Test stopped. Resolve the blockers below before trying again.` : 'Not approved. Resolve the blockers below and try again.');
      return;
    }
    if (response.status === 409 && response.data.error === 'recipient_local_review_changed') {
      setNotice('Recipient-local timing or its cutoff warning changed. Review the updated checks and approve again.');
      await reload();
      return;
    }
    if (response.status < 300 && response.data.status === 'scheduled') {
      setNoticeKind('success');
      setNotice('The exact saved revision is approved and scheduled.');
      if (linkedRevision) await navigate({to:'/app/campaigns/$id/scheduled',params:{id}});
      else await reload();
      return;
    }
    if (response.status < 300 && response.data.status === 'test-sent') {
      setNoticeKind('success');
      setNotice(response.data.disposition === 'accepted'
        ? 'The test send was accepted by the provider.'
        : 'The test send has an unknown provider outcome and will be reconciled.');
      await reload();
      return;
    }
    if (kind === 'approve' && response.data.error === 'approval_conflict' && response.data.detail) {
      setNotice(response.data.detail);
      return;
    }
    if (kind === 'test') setTestErrors({destination: response.data.error === 'test_destination_not_allowed' ? 'Use a destination approved by your operator in the test allowlist.' : 'Check the approved destination and sender in Settings before sending a test.'});
    setNotice('This action is unavailable. Check the approval checks and sending configuration, then try again.');
    } catch {setNotice('The result could not be confirmed. Reload this campaign before trying again.');}
    finally {setBusy(undefined);if(kind==='test')void testAccess.reload();}
  };

  const acknowledge = async (check: Check) => {
    if (busy || dirty || needsCanonicalRead || !check.findingIdentity) return;
    setBusy('acknowledge');
    setNotice(undefined);
    setNoticeKind('error');
    try {
      const response = await requestJson<{error?: string}>(`/api/campaigns/${id}/checks/${check.id}/acknowledge`, {
        method: 'POST', body: JSON.stringify({revisionId: revision.id, findingIdentity: check.findingIdentity}),
      });
      const saved = await reload();
      if (response.status >= 300) {
        setNotice('The advisory changed or is no longer available. Review the saved findings before acknowledging.');
      } else if (!saved?.revision) {
        setNotice('Acknowledgement saved, but review could not be reloaded. Reload to see its record.');
      } else {
        setNoticeKind('success');
        setNotice('Advisory acknowledged. All approval checks still apply.');
      }
    } catch {setNotice('Acknowledgement could not be confirmed. Reload this campaign to check its record.');}
    finally {setBusy(undefined);}
  };

  const save = async () => {
    if (busy) return;
    setBusy('save');
    setNoticeKind('error');
    // A write may change the same revision ID. Local edits/discard cannot re-authorize its old preview.
    setNeedsCanonicalRead(true);
    setActionBlockers(undefined);
    try {
    setNotice(undefined);
    const response = await requestJson<{ revision?: Pick<Revision, 'id' | 'campaignId'>; review?: ReviewData; checksRefreshed?: boolean; error?: string; detail?:string; fields?: unknown; fieldErrors?: unknown; issues?: unknown }>(
      `/api/campaign-revisions/${revision.id}?review=true`,
      { method: 'PATCH', body: JSON.stringify({...draft,steps:draft.steps.map(({usesDefaultDeadline: _, ...step})=>({...step,scheduledAt:step.scheduledAt||undefined,sendByAt:step.sendByAt||undefined}))}) },
    );
    if (response.status < 300 && response.data.revision) {
      const saved = response.data.review;
      if (!saved?.revision) {
        setNotice('Draft saved, but the saved revision could not be reloaded. Reload this campaign before approving.');
        return;
      }
      replace(saved);
      // Explicit acknowledgement also reconciles editor-only fields when normalization saved identical bytes.
      setDraft(toDraftComposition(saved.revision, saved.links, saved.steps));
      setFieldErrors({});
      setValidationRequest(request => request + 1);
      setNeedsCanonicalRead(false);
      setNoticeKind('saved');
      setNotice(response.data.checksRefreshed ? 'Draft saved. Preview and checks are up to date.' : 'Full draft saved. Review checks could not be refreshed; approval will check the saved revision again.');
      setBusy(undefined);
      return;
    }
    setBusy(undefined);
    setFocusRefusal(true);
    setFieldErrors(compositionFieldErrors(response.data.fields ?? response.data.fieldErrors, response.data.issues, draft));
    if(response.data.error==='catalog_unavailable' && response.data.detail) {setNotice(response.data.detail);return;}
    if(response.data.error==='email_too_large') {setNotice(response.data.detail ?? 'Email is too large. Your changes are still here.');return;}
    if (response.data.detail && ['sponsor_link_conflict', 'sponsorship_tracking_required', 'sponsorship_email_required'].includes(response.data.error ?? '')) {
      setNotice(response.data.detail);
      return;
    }
    if (response.data.error === 'stale_revision') {setNotice('Another operator changed this draft. Your edits are still here. Copy any changes you want to keep, then discard your edits and reload the saved revision before editing again.'); return;}
    setNotice(response.data.error === 'revision_not_draft' ? 'Only draft revisions can be changed.' : 'Draft was not saved. Your changes are still here.');
    } catch {setNotice('Save could not be confirmed. Your changes are still here; reload to check the saved revision.');}
    finally {setBusy(undefined);}
  };

  const recover = async () => {
    if (busy || dirty) return;
    setBusy('reload');
    try {
      const saved = await reload();
      if (!saved?.revision) return;
      setDraft(toDraftComposition(saved.revision, saved.links, saved.steps));
      setNeedsCanonicalRead(false);
      setActionBlockers(undefined);
      setNoticeKind('success');
      setNotice('Saved revision reloaded. Review its content and checks before approving or sending a test.');
    } finally {setBusy(undefined);}
  };

  const discard = async () => {
    if (busy || !canDiscard) return;
    setBusy('discard');
    setNotice(undefined);
    setNoticeKind('error');
    try {
      const response = await requestJson<{status?: string; detail?: string}>(`/api/campaigns/${id}/discard`, {
        method: 'POST', body: JSON.stringify({revisionId: revision.id, savedAt}),
      });
      if (response.data.status !== 'discarded') {
        setNotice(response.data.detail ?? 'Mango could not discard this draft. Reload the campaign before trying again.');
      } else {
        setDraft(savedDraft);
        replace({...data, campaign: {...data.campaign, state: 'cancelled'}, revision: {...revision, state: 'discarded'}});
        setNeedsCanonicalRead(false);
        void reload();
      }
    } catch {
      setNotice('Mango could not confirm the discard. Reload the campaign before trying again.');
    } finally {
      setConfirmingDiscard(false);
      setBusy(undefined);
    }
  };

  return (
    <div className="page-flow review-page">
      <FollowupParent campaignId={id} />
      <ApprovalRequests key={`${revision.id}:${savedAt}`} campaignId={id} revisionId={revision.id} savedAt={savedAt} editable={editable}
        dirty={dirty||needsCanonicalRead||Boolean(busy)} secondPerson={data.secondPersonApproval} restriction={data.approvalRestriction}/>
      <Modal open={navigation.status === 'blocked'} onClose={() => {if (navigation.status === 'blocked') navigation.reset();}} title="Leave without saving?" description="Your changes to this draft will be discarded.">
        <div className="detail-actions"><button className="secondary-action" type="button" onClick={() => {if (navigation.status === 'blocked') navigation.reset();}}>Keep editing</button><button className="danger-action--line" type="button" onClick={() => {if (navigation.status === 'blocked') navigation.proceed();}}>Discard and leave</button></div>
      </Modal>
      <Modal open={confirmingApproval} onClose={() => setConfirmingApproval(false)} title="Approve and schedule?" description={revision.subjectTest
        ? `Mango will start the approved subject-line test for revision ${revision.version} at the scheduled time. The rest of the audience will wait for the winning or default subject.`
        : `Mango will send revision ${revision.version} exactly as saved to its eligible contacts ${recipientLocal ? 'at their scheduled local times' : 'at the scheduled time'}. Until it sends, you can cancel it from the campaign page.`}>
        {recipientLocal ? recipientLocalReview?.checks.map(check => <p key={check.detail}>{check.detail}</p>) : null}
        <div className="detail-actions"><button className="secondary-action" type="button" onClick={() => setConfirmingApproval(false)}>Keep reviewing</button><button className="primary-action" type="button" disabled={Boolean(busy) || dirty || approvalBlocked} onClick={() => {setConfirmingApproval(false); void action('approve');}}>Approve &amp; schedule</button></div>
      </Modal>
      <Modal open={confirmingDiscard} onClose={() => {if (!busy) setConfirmingDiscard(false);}} title="Discard this draft?"
        description={`Mango will remove “${revision.name}” from Waiting for approval and keep the saved draft in Campaigns history.${dirty ? ' Your unsaved changes will be lost.' : ''}`}>
        <div className="detail-actions">
          <button className="secondary-action" type="button" disabled={Boolean(busy)} onClick={() => setConfirmingDiscard(false)}>Keep draft</button>
          <button className="danger-action--line" type="button" disabled={Boolean(busy)} onClick={() => void discard()}>{busy === 'discard' ? 'Discarding…' : 'Discard draft'}</button>
        </div>
      </Modal>
      <header className="page-head review-heading">
        <div className="page-head__text">
          <Link className="back-link" to="/app/campaigns">
            ← Back to campaigns
          </Link>
          <p className="eyebrow">Review campaign</p>
          <h1>{revision.name}</h1>
          <p className="page-head__meta review-heading__meta"><span>Revision {revision.version}</span> · <CampaignStatusPill state={data.campaign.state} results={data.results} flow={revision.flow} /></p>
        </div>
        {<div className="page-head__actions review-heading__actions">
          <DuplicateCampaign campaignId={id} disabled={dirty||Boolean(busy)}/>
          {canDiscard ? <button className="danger-action--line" type="button" disabled={Boolean(busy) || needsCanonicalRead} onClick={() => setConfirmingDiscard(true)}>Discard draft</button> : null}
          {editable ? <button className="secondary-action" type="button" disabled={Boolean(busy) || dirty || needsCanonicalRead} onClick={() => void recheck()}>{busy === 'reload' ? 'Checking…' : sourceBlocked ? 'Recheck sources' : 'Refresh audience and checks'}</button> : null}
          {editable ? <button className="primary-action" type="button" aria-describedby={!dirty && blockingFindings.length ? 'approval-blocked-reason' : undefined} onClick={() => dirty ? (document.getElementById('campaign-composer') as HTMLFormElement | null)?.requestSubmit() : recipientLocal ? void recheck(true) : setConfirmingApproval(true)} disabled={Boolean(busy) || (!dirty && (approvalBlocked || !can('campaign.approve')))}>
            {busy === 'save' ? 'Saving…' : busy === 'approve' ? 'Checking…' : dirty ? 'Save changes' : can('campaign.approve') ? 'Approve & schedule' : 'Save changes'}
          </button> : null}
          {data.results ? <Link className="primary-action" to="/app/campaigns/$id/scheduled" params={{id}}>View schedule and results</Link> : null}
        </div>}
      </header>
      {discarded ? <p className="action-notice" role="status">Draft discarded. The saved draft is in Campaigns history.</p> : null}
      <CampaignAttributionSummary attribution={data.attribution} version={revision.version}/>
      {data.draftReceipts?.length ? <details>
        <summary>Agent draft receipts ({data.draftReceipts.length})</summary>
        <p>Compared with the saved draft. These receipts do not show approval or who could receive it.</p>
        <ul>{data.draftReceipts.map(receipt => <li key={receipt.id}>
          {new Date(receipt.saved_at).toISOString()} · {receipt.status} · <code>{receipt.id}</code>
        </li>)}</ul>
      </details> : null}
      {editable && blockingFindings.length ? <p id="approval-blocked-reason" className="notice-note" role="status">Approval blocked: {approvalFindingDescription(blockingFindings[0])}{blockingFindings.length > 1 ? ` Review all ${blockingFindings.length} blocking checks below.` : ''}</p> : null}
      {dirty ? <div className="unsaved-notice" role="status"><span>Unsaved changes. Save before approving.</span><button type="button" className="text-link" disabled={Boolean(busy)} onClick={() => {setDraft(savedDraft); setNotice(undefined);}}>Discard changes</button></div> : null}
      {notice ? <p ref={noticeRef} tabIndex={-1} className={noticeKind === 'error' ? 'inline-error' : 'action-notice'} role={noticeKind === 'error' ? 'alert' : 'status'}>{notice}</p> : null}
      {needsCanonicalRead && busy !== 'save' ? <section className="panel" role="region" aria-labelledby="canonical-read-title">
        <p className="eyebrow" id="canonical-read-title">Saved revision needs reloading</p>
        <p>The displayed saved preview and checks are out of date. Approval and test sends are unavailable until the saved revision is reloaded.</p>
        <p>{dirty ? 'Your edits are still here. Save them, or discard them before reloading the saved revision.' : 'Reload the saved revision, then review its content and checks.'}</p>
        <button className="secondary-action" type="button" onClick={() => void recover()} disabled={Boolean(busy) || dirty}>Reload saved revision</button>
      </section> : null}
      {editable && revision.subjectTest && <SubjectTestSummary test={revision.subjectTest} />}
      {!discarded && <ApprovalCheckList checks={findings} onAcknowledge={can('campaign.approve') ? check => void acknowledge(check) : undefined} acknowledgementDisabled={Boolean(busy) || dirty || needsCanonicalRead} title="Approval checks" eyebrow="Saved revision" emptyMessage="Approval will check this saved revision and current consent." />}
      {!discarded && <BlockedLinkHosts campaignId={id} blockedHosts={data.blockedHosts} findings={findings} links={data.links} canAllow={can('campaign.approve')} disabled={Boolean(busy) || dirty || needsCanonicalRead} onAllowed={async () => {await reload(); setActionBlockers(undefined);}} />}
      <p className="saved-audience-summary notice-note">
        <strong>Saved audience:</strong>{' '}
        {sourceSegment && <>Copied from <strong><bdi>{sourceSegment.name}</bdi></strong>.<br /></>}
        {revision.audienceMasked ? 'Audience conditions are restricted by your role.' : summarizeAudienceRules(revision.inclusionRuleJson, revision.exclusionRulesJson, revision.flow)}
      </p>
      <SaveCampaignTemplate key={revision.id} revisionId={revision.id} name={revision.name} disabled={dirty||needsCanonicalRead||Boolean(busy)}/>
      <CampaignRecurrence campaignId={id} revision={revision} steps={data.steps} disabled={dirty||needsCanonicalRead||Boolean(busy)} />
      <CatalogCounts summary={data.catalogSummary}/>
      <div className="review-layout">
        {editable
          ? <CampaignCompositionEditor campaignId={id} draft={draft} savedEmailBody={revision.emailBody} hasSponsorship={revision.hasSponsorship} mediaOrigin={data.mediaOrigin} busy={Boolean(busy)}
              onChange={next => {setDraft(next); if (noticeKind === 'saved') setNotice(undefined);}}
              serverErrors={fieldErrors} validationRequest={validationRequest} onSave={() => void save()} />
          : <RevisionPreviews revision={revision} links={data.links} mediaOrigin={data.mediaOrigin} smsPreview={data.smsPreview} />}
        <div className="review-facts">
          {editable ? <section className="review-previews">
            <div className="section-heading">
              <div>
                <p className="eyebrow">Previews</p>
                <h2>Saved revision content</h2>
              </div>
            </div>
            <RevisionPreviews revision={revision} links={data.links} mediaOrigin={data.mediaOrigin} smsPreview={data.smsPreview} editor={previewState} />
          </section> : null}
          {editable && can('campaign.test') ? <Disclosure className="panel test-send-panel" title="Send a test">
            <p className="muted-copy">{testAccess.data?.canType ? 'Up to five email addresses, separated by commas.' : 'Choose a test destination.'}</p>
            {testChannel === 'email' && revision.subjectTest && <p>Test emails use the saved default subject line.</p>}
            {testChannel === 'email' && testAccess.data?.footerByRelay && <p>The mail service adds your postal address and the unsubscribe link to each reader’s copy. A test can arrive without them.</p>}
            {testAccess.data ? <p role="status" aria-label="Daily test allowance">{testAccess.data.allowance.remaining} of {testAccess.data.allowance.limit} test messages left today.</p> : <LoadState error={testAccess.error} />}

            {!testDestination.trim() ? <p>Enter a test destination to send a test.</p> : null}
            {!revision.fromEmail || !revision.senderName ? <p>Email tests are unavailable until you save a sender identity in Settings and update this draft.</p> : null}
            {dirty ? <p>Save your changes before sending a test of this revision.</p> : null}
            <ValidationForm className="test-send-fields" aria-label="Send a test" serverErrors={testErrors} onValidSubmit={() => void action('test')}>
              <label>Test channel<select aria-label="Test channel" value={testChannel} onChange={event => setTestChannel(event.target.value as 'email' | 'sms')}><option value="email">Email</option>{modules.sms ? <option value="sms">SMS</option> : null}</select></label>
              {testAccess.data?.canType ? <label>Test destination (required)<Field name="destination" label="Test destination" required validate={() => {const values=testDestination.split(',').map(value=>value.trim()).filter(Boolean);return values.length>5?'Enter at most five destinations.':values.some(value=>testChannel==='sms'?!/^\+[1-9]\d{6,14}$/.test(value):!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))?'Enter valid email addresses, or SMS numbers with their country code.':undefined;}}><input aria-label="Test destination" type="text" inputMode={testChannel === 'email' ? 'email' : 'tel'} value={testDestination} onChange={event => setTestDestination(event.target.value)} /></Field></label> : <label>Configured test destination<select aria-label="Configured test destination" value={testDestination} required onChange={event=>setTestDestination(event.target.value)}><option value="">Choose a destination</option>{testAccess.data?.destinations[testChannel].map(to=><option key={to} value={to}>{to}</option>)}</select></label>}
              <button className="secondary-action" type="submit" disabled={!testAccess.data || Boolean(busy) || dirty || needsCanonicalRead || !revision.fromEmail || !revision.senderName}>{busy === 'test' ? 'Checking…' : 'Send test'}</button>
            </ValidationForm>
            <TestSendHistory tests={testAccess.data?.tests??[]} />
          </Disclosure> : null}
          {data.campaign.state==='draft'&&can('campaign.approve')?<DormancyControls campaignId={id} revisionId={revision.id} policyJson={revision.dormancyPolicyJson} disabled={Boolean(busy)||dirty||needsCanonicalRead} onSaved={async()=>{await reload();setActionBlockers(undefined);}}/>:null}
          <AudienceSnapshot draft={editable} revision={revision} audience={data.audience} channelCounts={data.audienceChannelCounts} {...savedAudienceExclusions(data.audience)} />
          <DeliveryPlan steps={data.steps} flow={revision.flow} />
        </div>
      </div>
    </div>
  );
}
