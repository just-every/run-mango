import { useState } from 'react';
import { useLocation } from '@tanstack/react-router';

import { requestJson } from '@/core/app/client/lib/api';
import { useResource } from '@/core/app/client/lib/use-resource';
import type { AttestationInput, LastAnswers } from '../../move-in/incumbent-policy';
import type { ImportConsent, ImportPreview } from './audience-import-types';
import { AudienceImportPreview } from './audience-import-preview';
import { ImportConsentFields } from './import-consent-fields';
import { IncumbentAttestations, StopsMail } from './incumbent-attestations';

type Plan = {
  id: string; agent: string; state: 'planned' | 'applying' | 'applied' | 'undoing' | 'undone' | 'cancelled'; done: number; total: number;
  files: string[]; counts: Record<string, number>; readAgain: boolean; canWithdraw: boolean; withdrawnBy: 'owner' | 'agent' | null;
  groups: Array<{ sourceKey: string; sourceName: string; people: number; accepted: boolean; reason?: string; undated?: number; waiting?: number; last?: LastAnswers }>; stopsMail?: number;
  answers: { id?: string; consent: ImportConsent; attestations: AttestationInput[] } | null;
  standalone?: boolean; canInspect: boolean; evidence?: Record<string, number>;
};

const none: ImportConsent = { brandOrLegalSender: '', messageCategory: '', frequencyDisclosure: '', destinationJurisdiction: '', consentText: '', consentVersion: '' };
const number = (value: number) => value.toLocaleString('en-US');

const savedFor = (plan: Plan, group: Plan['groups'][number]) => plan.answers?.attestations.find(row => row.sourceKey === group.sourceKey);
/** The export time their people cannot do without is not there yet: left out, or not in the past. */
const timeAhead = (saved?: AttestationInput) => Boolean(saved?.exportCreatedAt && Date.parse(saved.exportCreatedAt) > Date.now());
const untimed = (plan: Plan) => plan.groups.filter(group => {
  const saved = savedFor(plan, group);
  return Boolean(group.undated && saved && (!saved.exportCreatedAt || timeAhead(saved)) && Object.values(saved.answers).every(answer => answer === 'yes'));
});
const timeFault = (saved?: AttestationInput) => timeAhead(saved) ? 'the export creation time is later than now; enter it in UTC, not local time' : 'the export creation time is missing';

/** No old tool holds the wording of a plain CSV, so its people need the consent text and version from the owner. */
const plain = (group: Plan['groups'][number]) => group.sourceKey.startsWith('csv-');

/** Groups that stay off the list as the owner's saved answers stand. */
const unaffirmed = (plan: Plan) => plan.groups.filter(group => {
  const saved = plan.answers?.attestations.find(row => row.sourceKey === group.sourceKey), consent = plan.answers?.consent;
  return !(consent?.brandOrLegalSender && consent.messageCategory && consent.frequencyDisclosure && consent.destinationJurisdiction
    && (!plain(group) || consent.consentText.trim() && consent.consentVersion.trim()) && saved?.typedSource === group.sourceName && Object.values(saved.answers).every(answer => answer === 'yes'));
});

function standing(plan: Plan) {
  if (plan.withdrawnBy) return `${plan.withdrawnBy === 'owner' ? 'You' : 'Your agent'} withdrew this import before it started. Nobody was imported, and the files are deleted.`;
  const waiting = untimed(plan).reduce((sum, group) => sum + (group.undated ?? 0), 0), ahead = untimed(plan).some(group => timeAhead(savedFor(plan, group)));
  if (plan.state === 'planned' && waiting) return `Your answers are saved, but the export creation time is ${ahead ? 'later than now. It is asked for in UTC, not local time' : 'missing'}. Without it ${waiting === 1 ? '1 person comes in as not subscribed' : `${number(waiting)} people come in as not subscribed`}. Add it below and save again.`;
  const off = plan.answers ? unaffirmed(plan).reduce((sum, group) => sum + group.people, 0) : 0;
  if (plan.state === 'planned' && plan.readAgain && off) return `Your answers are saved. As they stand, ${off === 1 ? '1 person comes in as not subscribed' : `${number(off)} people come in as not subscribed`}, because an answer is “no”, “not sure”, empty or not as shown. Change it below and save again, or ask your agent to go on.`;
  if (plan.state === 'planned') return plan.readAgain ?'Your answers are saved. Ask your agent to go on: it reads the files again and shows you the new numbers. Compare them before you say yes to the import.' : 'Nobody is imported yet.';
  if (plan.state === 'applying') return `Your agent is importing: ${number(plan.done)} of ${number(plan.total)} people are in.`;
  if (plan.state === 'undoing') return 'Your agent is taking this import back.';
  if (plan.state !== 'applied') return 'Taken back. Every opt-out stays.';
  return plan.readAgain ? 'Imported. Your newer answers are saved: ask your agent to send the same files once more, and they are used.' : 'Imported.';
}

/** An import the owner's agent prepared through the agent door. Consent is the owner's word, so it is asked here. */
export function AgentImports({ categories }: { categories: string[] }) {
  const selected = new URLSearchParams(useLocation({ select: location => location.searchStr })).get('plan');
  const { data, reload, loading, error } = useResource<{ plans: Plan[] }>('/api/audience/import-plans' + (selected === null ? '' : '?plan=' + encodeURIComponent(selected)));
  if (selected !== null && !loading && (error || !data?.plans.length)) return <p role="alert">This import could not be found for this owner. Check you are signed in as the owner and ask your agent for the current review link.</p>;
  return data?.plans.map(plan => <AgentImport key={`${plan.id}:${plan.answers?.id ?? plan.state}`} plan={plan} categories={categories} onSaved={reload} />) ?? null;
}

function PreparedRows({ id }: { id: string }) {
  const { data, error } = useResource<ImportPreview>(`/api/audience/import-plans/${id}/preview`);
  if (!data) return <p>{error ? 'These files are no longer available. Ask your agent to prepare them again.' : 'Reading the files…'}</p>;
  return <><p>This preview uses your last saved answers. Save any changes to review their effect.</p>
    <AudienceImportPreview preview={data} isCurrent /></>;
}

function AgentImport({ plan, categories, onSaved }: { plan: Plan; categories: string[]; onSaved: () => Promise<unknown> }) {
  const [consent, setConsent] = useState<ImportConsent>(plan.answers?.consent ?? none), [attestations, setAttestations] = useState<AttestationInput[]>(plan.answers?.attestations ?? []);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string>(), [confirming, setConfirming] = useState(false);
  const [inspect, setInspect] = useState(false), [dirty, setDirty] = useState(false);
  const withdraw = async () => {
    setBusy(true); setError(undefined);
    const response = await requestJson<{ detail?: string }>(`/api/audience/import-plans/${plan.id}/withdraw`, { method: 'POST' }).catch(() => undefined);
    setBusy(false); setConfirming(false);
    if (response?.status !== 200) setError(response?.data.detail ?? 'The import could not be withdrawn. Reload the page and try again.');
    await onSaved();
  };
  const canAnswer = plan.standalone ? plan.canInspect
    : plan.state === 'planned' || plan.state === 'applied' && plan.groups.some(group => !group.accepted);
  const asks = plan.groups.length > 0 && canAnswer;
  const canSave = asks || plan.standalone && plan.canInspect && !plan.answers;
  const changeScope = (value: ImportConsent) => {
    if (Object.entries(value).every(([field, next]) => consent[field as keyof ImportConsent] === next)) return;
    setConsent(value); setAttestations([]); setDirty(true);
  };
  const save = async () => {
    setBusy(true); setError(undefined);
    // Each save is one statement by the owner, with its own reference.
    const body = JSON.stringify({ consent, attestations: attestations.map(item => ({ ...item, nonce: crypto.randomUUID() })) });
    const response = await requestJson<{ detail?: string }>(`/api/audience/import-plans/${plan.id}/answers`, { method: 'PUT', body }).catch(() => undefined);
    setBusy(false);
    if (response?.status !== 200) { setError(response?.data.detail ?? 'Your answers could not be saved. Reload the page and try again.'); return; }
    await onSaved();
  };
  return (
    <section className="panel audience-import-panel" aria-label={`Import prepared by ${plan.agent}`}>
      <p className="eyebrow">Prepared by your agent</p>
      <h2>{plan.agent} read {plan.files.length === 1 ? 'one file' : `${plan.files.length} files`}</h2>
      <p className="muted-copy">{plan.files.join(', ')}</p>
      <p className="muted-copy">Plan {plan.id.slice(0, 12)} · Last read by {plan.agent}</p>
      <p>{number(plan.counts.created)} new people, {number(plan.counts.updated)} already in Mango and updated, {number(plan.counts.unchanged)} unchanged, {number(plan.counts.rejected)} rows left out. {number(plan.counts.unsubscribed)} unsubscribed and {number(plan.counts.suppressed)} suppressed addresses stay that way.</p>
      {plan.state === 'planned' && !plan.readAgain ? <StopsMail people={plan.stopsMail} /> : null}
      <p role="status">{dirty ? 'These changes are not saved yet. Save them before asking your agent to continue.' : standing(plan)}</p>
      {plan.canInspect ? <>
        <p>Check the files and columns before you decide. Saving lets {plan.agent} use these answers for this import only. Nobody is mailed by an import.</p>
        {plan.answers && !dirty ? <p>Ask {plan.agent} to read this plan again with <code>mango.data.import_plan</code> and the same <code>plan_id</code>. Compare the new counts before continuing with <code>mango.data.import_apply</code>.</p> : null}
        {!plan.readAgain && plan.evidence ? <p>{Object.entries(plan.evidence).map(([kind, total]) => number(total) + ' ' + (kind === 'none' ? 'no new permission' : kind.replaceAll('-', ' '))).join(' · ')}</p> : null}
        <button className="secondary-action" type="button" aria-expanded={inspect} onClick={() => setInspect(!inspect)}>{inspect ? 'Hide rows and mapping' : 'Review rows and mapping'}</button>
        {inspect ? <PreparedRows id={plan.id} /> : null}
      </> : null}
      {asks ? <>
        <p>Your agent cannot answer for you. {plan.groups.map(group => `${group.sourceName}: ${number(group.people)} people`).join('; ')}. Without your answers these rows grant no email permission.</p>
        <ImportConsentFields held={!plan.groups.some(plain)} consent={consent} categories={categories} disabled={busy} onChange={(field, value) => changeScope({ ...consent, [field]: value })} />
        <IncumbentAttestations id={`attest-${plan.id}`} title="Your word about their consent" sources={plan.readAgain ? plan.groups.map(group => ({ ...group, waiting: undefined, accepted: false, reason: untimed(plan).includes(group) ? timeFault(savedFor(plan, group)) : 'your saved answers wait until your agent reads the files again' })) : plan.groups} scope={consent} values={attestations} disabled={busy} onScope={changeScope} then="save your answers" after={plan.readAgain && !untimed(plan).length ? 'Ask your agent to go on.' : 'Save your answers, then ask your agent to go on.'}
          onChange={value => { setDirty(true); setAttestations(rows => [...rows.filter(row => row.sourceKey !== value.sourceKey), value]); }} />
      </> : null}
      {error ? <p className="inline-error" role="alert">{error}</p> : null}
      {canSave || plan.canWithdraw && !confirming ? <div className="audience-import-job__actions">
        {canSave ? <button className="primary-action" type="button" onClick={() => void save()} disabled={busy}>{busy && !confirming ? 'Saving…' : asks ? 'Save answers for your agent' : 'Allow this import'}</button> : null}
        {plan.canWithdraw && !confirming ? <button className="danger-action--line" type="button" onClick={() => setConfirming(true)} disabled={busy}>Withdraw import</button> : null}
      </div> : null}
      {plan.canWithdraw && confirming ? <div className="audience-import-undo-confirm notice-warning" role="group" aria-label={`Confirm withdrawal of the import prepared by ${plan.agent}`}>
        <p>Withdraw this import? It cannot start any more, and the files your agent sent are deleted. Nobody in Mango changes.</p>
        <button className="danger-action" type="button" onClick={() => void withdraw()} disabled={busy}>Confirm withdrawal</button>
        <button className="secondary-action" type="button" onClick={() => setConfirming(false)} disabled={busy}>Keep import</button>
      </div> : null}
    </section>
  );
}
