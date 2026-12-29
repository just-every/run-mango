import { PredicateFields, newPredicate } from './audience-predicate-fields';
import { AudienceGroupEditor } from './audience-group-editor';
import { summarizeAudienceRules } from '../audience-summary';
import { Field } from '@/core/app/client/ui/validation-form';
import { parseEditableRules } from '../authoring-rules';
import { useEffect, useState } from 'react';
import { titleCase } from '@/core/app/client/lib/format';
import { requestJson } from '@/core/app/client/lib/api';
import type { Audience } from '@/core/app/client/lib/types';
import type { InclusionRule, ExclusionRule } from '@/core/features/lifecycle/rules';
export type AudienceRuleDraft = {messageCategory?:string;senderName?:string;inclusionRuleJson:string;exclusionRulesJson:string;steps:{channel:'email'|'sms'}[]};

type AudienceTotals = Pick<Audience, 'candidateCount' | 'eligibleCount' | 'excludedCount'>;
export type NewsletterAudience = {lastCheck?: AudienceTotals};
type Estimate = (AudienceTotals & {
  status: 'ok';
  channelCounts: {channel: 'email' | 'sms'; stepCount: number; eligibleContactCount: number; recipientStepCount: number}[];
  exclusions: {reason: string; count: number}[];
}) | {status: 'unavailable' | 'stale'; detail: string};

function totals({candidateCount, eligibleCount, excludedCount}: AudienceTotals) {
  return `${candidateCount} candidate${candidateCount === 1 ? '' : 's'} · ${eligibleCount} eligible contact${eligibleCount === 1 ? '' : 's'} · ${excludedCount} excluded contact${excludedCount === 1 ? '' : 's'}`;
}

export function AudienceRuleEditor<T extends AudienceRuleDraft>({draft, onChange, campaignId, rechecking, newsletter}: {
  draft: T; onChange: (draft: T) => void; campaignId?: string; rechecking?: boolean; newsletter?: NewsletterAudience;
}) {
  const rules = parseEditableRules(draft.inclusionRuleJson,draft.exclusionRulesJson);
  // A newsletter can have readers before it has a delivery plan.
  const emailEstimate = newsletter && !draft.steps.length;
  const channels = emailEstimate ? ['email'] : [...new Set(draft.steps.map(step => step.channel))];
  const request = {
    campaignId, messageCategory: draft.messageCategory || undefined, senderName: draft.senderName || undefined,
    inclusionRuleJson: draft.inclusionRuleJson, exclusionRulesJson: draft.exclusionRulesJson, channels,
    ...(emailEstimate ? {readersOnly: true} : {stepCounts: {
      email: draft.steps.filter(step => step.channel === 'email').length,
      sms: draft.steps.filter(step => step.channel === 'sms').length,
    }}),
  };
  const key = JSON.stringify(request);
  const [live, setLive] = useState<Estimate & {key: string}>();
  useEffect(() => {
    if (rechecking) { setLive(undefined); return; }
    if (!channels.length) {
      setLive({key, status: 'unavailable', detail: 'Add a channel step to review its audience.'});
      return;
    }
    let active = true;
    const unavailable = {key, status: 'unavailable' as const, detail: 'Audience could not be checked. Try again after saving.'};
    const timer = setTimeout(() => {
      void requestJson<Estimate>('/api/campaign-authoring/audience', {method: 'POST', body: key})
        .then(result => {
          if (active) setLive(result.status < 300 && result.data?.status ? {...result.data, key} : unavailable);
        })
        .catch(() => { if (active) setLive(unavailable); });
    }, 200);
    return () => { active = false; clearTimeout(timer); };
  }, [key, rechecking]);

  const previous = newsletter?.lastCheck;
  const changed = previous && live?.status === 'ok' && (previous.candidateCount !== live.candidateCount
    || previous.eligibleCount !== live.eligibleCount || previous.excludedCount !== live.excludedCount);
  const changeRules = (inclusion:InclusionRule,exclusions:ExclusionRule[])=>onChange({...draft,inclusionRuleJson:JSON.stringify(inclusion),exclusionRulesJson:JSON.stringify(exclusions)});
  return <fieldset className="composition-fieldset"><legend>Who should receive this?</legend>
    <p className="muted-copy">Consent, suppression and frequency protections always apply. These controls change the actual audience.</p>
    {!rules.ok?<p className="inline-error" role="alert">This draft has invalid audience rules. <Field name="inclusionRuleJson" label="Audience conditions" validate={() => "Replace these invalid audience conditions before saving."}><button type="button" onClick={()=>changeRules({version:1,operator:'all',predicates:[newPredicate()]},[])}>Use subscribed email contacts</button></Field></p>:<>
      <AudienceGroupEditor group={rules.inclusion} label="Include" onChange={group=>changeRules({...group,version:1},rules.exclusions)}/>
      {rules.exclusions.map((rule,index)=><div className="rule-editor-group" key={index}><PredicateFields predicate={rule.predicate} label={`Exclude ${index+1}`} onChange={predicate=>changeRules(rules.inclusion,rules.exclusions.map((item,i)=>i===index?{...item,predicate}:item))}/><button type="button" className="text-link edit-action" onClick={()=>changeRules(rules.inclusion,rules.exclusions.filter((_,i)=>i!==index))}>Remove exclusion {index+1}</button></div>)}
      <div className="edit-actions">
        <button type="button" className="text-link edit-action edit-action--add" onClick={()=>changeRules(rules.inclusion,[...rules.exclusions,{version:1,reason:`operator-exclusion-${rules.exclusions.length+1}`,predicate:{sourceType:'contact',field:'email',comparator:'contains',value:''}}])}>Add exclusion</button>
      </div>
    </>}
    <p className="audience-rule-summary" aria-label="Audience conditions summary">{summarizeAudienceRules(draft.inclusionRuleJson,draft.exclusionRulesJson)}</p>
    <div className="audience-estimate" id={newsletter ? 'current-audience' : undefined} tabIndex={-1} aria-label="Live audience estimate" aria-live="polite">
      {rechecking || live?.key !== key ? <p>Checking current audience…</p> : live.status === 'ok' ? <>
        {newsletter ? <strong>{emailEstimate ? 'Current email estimate' : 'Current estimate'}</strong> : null}
        <p>{totals(live)}</p>
        {emailEstimate ? <p>0 messages planned. Add an email step to choose a send time.</p> : live.channelCounts?.map(count =>
          <p key={count.channel}>{count.channel==='email'?'Email':'SMS'}: {count.eligibleContactCount} eligible contact{count.eligibleContactCount === 1 ? '' : 's'} · {count.recipientStepCount} message{count.recipientStepCount === 1 ? '' : 's'} across {count.stepCount} {count.stepCount===1?'step':'steps'}</p>)}
        {live.exclusions?.map(item => <p key={item.reason}>{titleCase(item.reason)} · {item.count} excluded</p>)}
        {changed ? <p className="muted-copy"><a className="text-link" href="#saved-audience">Last check of the saved draft</a><br />{totals(previous)}</p> : null}
        <p className="muted-copy">Based on current eligibility. Every step rechecks consent, frequency and store evidence before sending. A contact can have more than one exclusion reason.</p>
      </> : <p className="inline-error" role="alert">Audience blocked: {live.detail} Counts unavailable.</p>}
    </div>
  </fieldset>;
}
