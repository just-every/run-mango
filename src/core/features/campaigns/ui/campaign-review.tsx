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
import type { ApprovalBlocker, Check } from '@/core/app/client/lib/types';
import { useResource } from '@/core/app/client/lib/use-resource';
import { LoadState } from '@/core/app/client/ui/layout';
import { CampaignStatusPill } from './campaign-status-pill';

import { ApprovalCheckList, approvalFindingDescription } from './approval-check-list';
import { AudienceSnapshot, savedAudienceExclusions } from './audience-snapshot';
import { CampaignCompositionEditor } from './composition-editor';
import { DeliveryPlan } from './delivery-plan';
import { toDraftComposition, type DraftComposition } from './draft-composition';
import { DraftPlacement, hasPlacementList, placeDraftBlock, withSavedBody, type BlockChoice } from './draft-placement';
import { RevisionPreviews } from './revision-previews';
import { EarlierEdits, ReplacePlainText, SavedDraftCheck, type EarlierCopy, type SaveProblem } from './saved-draft-check';
import { useDraftTime } from './draft-time';

import { isDraftReview, plainTextReplacement, sameDraft, useDraftReads, type DraftReview, type ReviewData, type SaveReply } from './draft-review';

type RecipientLocalReview = {digest: string; checks: ApprovalBlocker[]};

export function CampaignReviewPage() {
  const { id } = useParams({ from: '/app/campaigns_/$id_/review' });
  // Never carry a comparison or a working copy into another campaign.
  return <CampaignReview key={id} id={id} />;
}

function CampaignReview({id}: {id: string}) {
  const {can}=usePermissions();
  const draftTime = useDraftTime();
  const { modules } = useLoaderData({ from: '/app' });
  const navigate = useNavigate();
  const search = new URLSearchParams(useLocation({select:location => location.searchStr}));
  const { data: loaded, error, loading, reload, replace } = useResource<ReviewData>(`/api/campaigns/${id}/review`);
  const audiences = useContext(ResourceSnapshot)['/api/audience/segments'] as { segments: SavedSegment[] } | undefined;
  const testAccess=useResource<TestSendAccess>(`/api/campaigns/${id}/test-sends`);
  // Pin edits to the review they came from. A background or navigation read
  // must neither reset the form nor advance the stamp under an older edit.
  const [edits, setEdits] = useState<{base: DraftReview; draft: DraftComposition}>();
  const data = edits?.base ?? loaded;
  const [earlierEdits, setEarlierEdits] = useState<EarlierCopy[]>([]);
  const [recovered, setRecovered] = useState(false);
  const [replacement, setReplacement] = useState<string>();
  const saving = useRef(false);
  const {readSavedDraft, notifySave} = useDraftReads(id);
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
  const [noticeKind, setNoticeKind] = useState<'saved'|'success'|'error'|'oversize'>('error');
  const errorNotice = noticeKind === 'error' || noticeKind === 'oversize';
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [validationRequest, setValidationRequest] = useState(0);
  const [testErrors, setTestErrors] = useState<FieldErrors>({});
  const [actionBlockers, setActionBlockers] = useState<ApprovalBlocker[]>();
  const [busy, setBusy] = useState<'save' | 'approve' | 'test' | 'reload' | 'compare' | 'acknowledge' | 'discard' | undefined>();
  const [saveProblem, setSaveProblem] = useState<SaveProblem>();
  const [blockToCheck, setBlockToCheck] = useState<BlockChoice>();
  const [checked, setChecked] = useState<DraftReview | null>();
  // A later response must not move back behind a copy the operator has already seen.
  const lastCheckedAt = useRef(0);
  const needsCanonicalRead = busy === 'save' || Boolean(saveProblem);
  const comparing = saveProblem === 'uncertain' || saveProblem === 'changed';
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

  const draft = edits?.draft ?? savedDraft;
  const dirty = Boolean(edits && JSON.stringify(edits.draft) !== savedComposition);
  // Comparing is never consent to retry. This guard also runs on form submit.
  const checkBeforeSaving = comparing || (recovered && !dirty);
  const protectEdits = dirty || earlierEdits.length > 0 || comparing || busy === 'save';
  const navigation = useBlocker({shouldBlockFn: () => protectEdits, enableBeforeUnload: protectEdits, withResolver: true});

  if (loading && !data) return <LoadState />;
  if (!data || !data.revision) return <LoadState error={error ?? 'This review could not find a saved revision.'} />;
  if (!draft || !savedDraft) return <LoadState />;
  const revision = data.revision;
  const base: DraftReview = {...data, revision};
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

  const clearDraftNotice = () => {
    // A size refusal describes the submitted copy. Keep the recovery guard
    // when the operator edits or discards that copy, but retire its byte counts.
    if (noticeKind === 'oversize') {
      setFieldErrors({});
      setNoticeKind('error');
    }
    setNotice(undefined);
  };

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

  const save = async (replacePlainText = false) => {
    if (busy || saving.current || checkBeforeSaving || replacePlainText !== (replacement !== undefined)) return;
    setEdits({base, draft});
    if (!replacePlainText) {
      const next = plainTextReplacement(revision, draft);
      if (next !== undefined) {
        setReplacement(next);
        return;
      }
    }
    saving.current = true;
    setReplacement(undefined);
    setBusy('save');
    setNoticeKind('error');
    setNotice(undefined);
    setChecked(undefined);
    setSaveProblem(undefined);
    setActionBlockers(undefined);
    try {
      const {status, data: reply} = await requestJson<SaveReply>(`/api/campaign-revisions/${revision.id}?review=true`, {
        method: 'PATCH', signal: AbortSignal.timeout(60_000),
        body: JSON.stringify({...draft, savedAt, replacePlainText: replacePlainText || undefined, steps: draft.steps.map(({usesDefaultDeadline: _, ...step}) => ({
          ...step, scheduledAt: step.scheduledAt || undefined, sendByAt: step.sendByAt || undefined,
        }))}),
      }).finally(notifySave);
      const saved = reply?.review;
      // The reply can wait in transit while another editor finishes a save.
      // Compare a new read to the stamp of our write, not just its later review.
      if (status === 200 && !reply?.error && typeof reply?.checksRefreshed === 'boolean'
        && reply.revision?.id === revision.id && reply.revision.campaignId === id
        && typeof reply.savedAt === 'number' && Number.isSafeInteger(reply.savedAt)
        && reply.savedAt > Math.max(savedAt, lastCheckedAt.current)
        && isDraftReview(saved, revision, data.campaign) && Date.parse(saved.revision.updatedAt) >= reply.savedAt) {
        lastCheckedAt.current = Date.parse(saved.revision.updatedAt);
        const current = await readSavedDraft(base, lastCheckedAt.current);
        if (!current) {
          setSaveProblem('uncertain');
          return;
        }
        lastCheckedAt.current = Date.parse(current.revision.updatedAt);
        if (lastCheckedAt.current !== reply.savedAt || !sameDraft(saved, current)) {
          setChecked(current);
          setSaveProblem('changed');
          return;
        }
        replace(current);
        setEdits(undefined);
        setEarlierEdits([]);
        setRecovered(false);
        setFieldErrors({});
        setValidationRequest(request => request + 1);
        setNoticeKind('saved');
        setNotice(reply.checksRefreshed ? 'Draft saved. Preview and checks are up to date.' : 'Full draft saved. Review checks could not be refreshed; approval will check the saved revision again.');
        return;
      }
      if (![400, 404, 409].includes(status) || !reply?.error || typeof reply.error !== 'string'
        || reply.revision || reply.review || (reply.detail !== undefined && typeof reply.detail !== 'string')) {
        setSaveProblem('uncertain');
        return;
      }
      if (['stale_revision', 'separate_plain_text', 'revision_not_draft', 'not_found'].includes(reply.error)) {
        setSaveProblem('changed');
        return;
      }
      setSaveProblem('refused');
      setFocusRefusal(true);
      setFieldErrors(compositionFieldErrors(reply.fields ?? reply.fieldErrors, reply.issues, draft));
      if (reply.detail && ['catalog_unavailable', 'sponsor_link_conflict', 'sponsorship_tracking_required', 'sponsorship_email_required'].includes(reply.error)) {
        setNotice(reply.detail);
      } else if (reply.error === 'email_too_large') {
        setNoticeKind('oversize');
        setNotice(reply.detail ?? 'Email is too large. Your changes are still here.');
      } else {
        setNotice('Draft was not saved. Your changes are still here.');
      }
    } catch {
      setSaveProblem('uncertain');
    } finally {
      saving.current = false;
      setBusy(undefined);
    }
  };

  const loadDraft = (current: DraftReview, working?: DraftComposition) => {
    const saved = toDraftComposition(current.revision, current.links, current.steps);
    replace(current);
    setEdits(working && JSON.stringify(working) !== JSON.stringify(saved) ? {base: current, draft: working} : undefined);
  };

  const insertBlock = async (block: BlockChoice) => {
    if (busy || saving.current || comparing || replacement !== undefined) return;
    // Pin the working copy even for an insert with no other pending edits.
    setEdits({base, draft});
    saving.current = true;
    setBusy('save');
    setNotice(undefined);
    setChecked(undefined);
    setSaveProblem(undefined);
    const compare = (problem: 'changed' | 'uncertain') => {
      setBlockToCheck(block);
      setSaveProblem(problem);
    };
    try {
      const reply = await placeDraftBlock(block, revision, draft.emailBody).finally(notifySave);
      if (reply.kind === 'refused') {
        if (!dirty) setEdits(undefined);
        return {error: reply.detail};
      }
      if (reply.kind !== 'written') {
        compare(reply.kind);
        return;
      }
      // A 200 can arrive after another edit. Confirm both the exact write
      // and its link before updating either the preview or the editor's base.
      lastCheckedAt.current = Math.max(reply.savedAt, lastCheckedAt.current);
      const current = await readSavedDraft(base, lastCheckedAt.current);
      if (!current || !hasPlacementList(current)) {
        compare('uncertain');
        return;
      }
      lastCheckedAt.current = Date.parse(current.revision.updatedAt);
      const next = withSavedBody(savedDraft, draft, current);
      if (!next || lastCheckedAt.current !== reply.savedAt || current.revision.emailBody !== reply.emailBody
          || current.revision.reusableBlockIds?.at(-1) !== block.id) {
        setChecked(current);
        compare('changed');
        return;
      }
      loadDraft(current, next);
      setActionBlockers(undefined);
      setFieldErrors({});
      setRecovered(false);
      return {saved: true as const};
    } catch {
      compare('uncertain');
    } finally {
      saving.current = false;
      setBusy(undefined);
    }
  };

  const sameCopy = (left: DraftReview, right: DraftReview) => sameDraft(left, right)
    && (!blockToCheck || JSON.stringify(left.revision.reusableBlockIds) === JSON.stringify(right.revision.reusableBlockIds));
  const canContinue = !!checked && sameCopy(base, checked);
  const checkedBody = blockToCheck && checked ? withSavedBody(savedDraft, draft, checked) : undefined;
  const checkSavedDraft = async (choice?: 'use' | 'keep') => {
    if (busy || saving.current || (choice && !checked) || (choice === 'keep' && !canContinue)) return;
    saving.current = true;
    setBusy('compare');
    try {
      const current = await readSavedDraft(base, lastCheckedAt.current);
      if (!current || (blockToCheck && !hasPlacementList(current))) {
        setChecked(null);
        return;
      }
      lastCheckedAt.current = Date.parse(current.revision.updatedAt);
      // Confirm only the exact copy shown. If it changed, offer a new
      // comparison without discarding edits or advancing their write stamp.
      if (!choice || !checked || !sameCopy(checked, current)) {
        setChecked(current);
        if (choice || (saveProblem === 'refused' && !sameDraft(base, current))) setSaveProblem('changed');
        return;
      }
      if (choice === 'use') {
        if (JSON.stringify(draft) !== JSON.stringify(toDraftComposition(current.revision, current.links, current.steps))) {
          // A second conflict can arrive halfway through copying corrections
          // from the first. Keep each reference until dismissal or a full save.
          setEarlierEdits(copies => [...copies, {number: (copies.at(-1)?.number ?? 0) + 1, draft}]);
        }
        loadDraft(current, checkedBody);
      }
      setChecked(undefined);
      setBlockToCheck(undefined);
      setFieldErrors({});
      setSaveProblem(undefined);
      setActionBlockers(undefined);
      setRecovered(true);
      setNoticeKind('saved');
      setNotice(choice === 'use' ? 'Saved draft loaded. Review the subject, body and plain text.'
        : 'Your edits are still here. Review them before saving.');
      requestAnimationFrame(() => noticeRef.current?.focus());
    } catch {
      setChecked(null);
    } finally {
      saving.current = false;
      setBusy(undefined);
    }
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
        setEdits(undefined);
        replace({...data, campaign: {...data.campaign, state: 'cancelled'}, revision: {...revision, state: 'discarded'}});
        setSaveProblem(undefined);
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
      <Modal open={navigation.status === 'blocked'} onClose={() => {if (navigation.status === 'blocked') navigation.reset();}} title="Leave without saving?"
        description={earlierEdits.length ? 'Leaving will discard the earlier copies in this tab and any unsaved edits. Copy out the wording you need first.'
          : comparing ? 'You’ll lose any wording held only in this tab. Check what Mango saved before leaving.' : 'Your changes to this draft will be discarded.'}>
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
          {revision.state === 'draft' && data.campaign.state === 'draft' && !revision.flow ? <p className="draft-revision">
            Created <time dateTime={data.campaign.createdAt} title={data.campaign.createdAt}>{draftTime(data.campaign.createdAt)}</time> · Revision ID <bdi>{revision.id}</bdi>
          </p> : null}
        </div>
        {<div className="page-head__actions review-heading__actions">
          <DuplicateCampaign campaignId={id} disabled={dirty||needsCanonicalRead||Boolean(busy)}/>
          {canDiscard ? <button className="danger-action--line" type="button" disabled={Boolean(busy) || needsCanonicalRead} onClick={() => setConfirmingDiscard(true)}>Discard draft</button> : null}
          {editable ? <button className="secondary-action" type="button" disabled={Boolean(busy) || dirty || needsCanonicalRead} onClick={() => void recheck()}>{busy === 'reload' ? 'Checking…' : sourceBlocked ? 'Recheck sources' : 'Refresh audience and checks'}</button> : null}
          {editable ? <button className="primary-action" type="button" aria-describedby={!dirty && blockingFindings.length ? 'approval-blocked-reason' : undefined} onClick={() => dirty ? (document.getElementById('campaign-composer') as HTMLFormElement | null)?.requestSubmit() : recipientLocal ? void recheck(true) : setConfirmingApproval(true)} disabled={Boolean(busy) || comparing || (!dirty && (approvalBlocked || !can('campaign.approve')))}>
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
      {dirty && !comparing ? <div className="unsaved-notice" role="status"><span>Unsaved changes. Save before approving.</span><button type="button" className="text-link" disabled={Boolean(busy)} onClick={() => {setEdits(undefined); clearDraftNotice();}}>Discard changes</button></div> : null}
      {notice ? <p ref={noticeRef} tabIndex={-1} className={errorNotice ? 'inline-error' : 'action-notice'} role={errorNotice ? 'alert' : 'status'}>{notice}</p> : null}
      {replacement !== undefined ? <ReplacePlainText previous={revision.emailText} next={replacement}
        onCancel={() => setReplacement(undefined)} onConfirm={() => void save(true)} /> : null}
      {saveProblem ? <SavedDraftCheck problem={saveProblem} previous={revision} working={draft}
        block={blockToCheck} keepOtherEdits={!!checkedBody}
        saved={checked} checking={busy === 'compare'} onCheck={() => void checkSavedDraft()}
        onKeep={canContinue && dirty ? () => void checkSavedDraft('keep') : undefined}
        onUse={() => void checkSavedDraft('use')} /> : null}
      {earlierEdits.length ? <EarlierEdits copies={earlierEdits}
        onDismiss={copy => setEarlierEdits(copies => copies.filter(item => item !== copy))} /> : null}
      {editable && revision.subjectTest && <SubjectTestSummary test={revision.subjectTest} />}
      {!discarded && <ApprovalCheckList checks={findings} onAcknowledge={can('campaign.approve') ? check => void acknowledge(check) : undefined} acknowledgementDisabled={Boolean(busy) || dirty || needsCanonicalRead} title="Approval checks" eyebrow="Saved revision" emptyMessage="Approval will check this saved revision and current consent." />}
      {!discarded && <BlockedLinkHosts campaignId={id} blockedHosts={data.blockedHosts} findings={findings} links={data.links} canAllow={can('campaign.approve')} disabled={Boolean(busy) || dirty || needsCanonicalRead} onAllowed={async () => {await reload(); setActionBlockers(undefined);}} />}
      <p className="saved-audience-summary notice-note">
        <strong>Saved audience:</strong>{' '}
        {sourceSegment && <>Copied from <strong><bdi>{sourceSegment.name}</bdi></strong>.<br /></>}
        {revision.audienceMasked ? 'Audience conditions are restricted by your role.' : summarizeAudienceRules(revision.inclusionRuleJson, revision.exclusionRulesJson, revision.flow)}
        {editable && !revision.flow ? <><br />
          <a className="text-link" href="#current-audience">Current estimate</a>
          {data.audience ? <> · <a className="text-link" href="#saved-audience">Last check and exclusions</a></> : null}
        </> : null}
      </p>
      <SaveCampaignTemplate key={revision.id} revisionId={revision.id} name={revision.name} disabled={dirty||needsCanonicalRead||Boolean(busy)}/>
      <CampaignRecurrence campaignId={id} revision={revision} steps={data.steps} disabled={dirty||needsCanonicalRead||Boolean(busy)} />
      <CatalogCounts summary={data.catalogSummary}/>
      <div className="review-layout">
        {editable
          ? <DraftPlacement.Provider value={{blocked: comparing, insert: insertBlock}}>
            <CampaignCompositionEditor campaignId={id} draft={draft} savedEmailBody={revision.emailBody} hasSponsorship={revision.hasSponsorship} mediaOrigin={data.mediaOrigin} busy={Boolean(busy)} checkBeforeSaving={checkBeforeSaving}
              rechecking={busy === 'reload' || (busy === 'save' && !revision.flow && !draft.steps.length)}
              newsletter={revision.flow ? undefined : {lastCheck: data.audience}}
              onChange={next => {
                setReplacement(undefined);
                setEdits(!needsCanonicalRead && JSON.stringify(next) === savedComposition ? undefined : {base, draft: next});
                if (noticeKind === 'saved' || noticeKind === 'oversize') clearDraftNotice();
              }}
              serverErrors={fieldErrors} validationRequest={validationRequest} onSave={() => void save()} />
            </DraftPlacement.Provider>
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
          <AudienceSnapshot revision={revision} steps={data.steps} audience={data.audience} channelCounts={data.audienceChannelCounts} {...savedAudienceExclusions(data.audience)} />
          <DeliveryPlan steps={data.steps} flow={revision.flow} />
        </div>
      </div>
    </div>
  );
}
