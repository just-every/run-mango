import type {Database} from '@/core/platform/db/client';
import {createAudienceRepository} from '@/core/features/audience/repository';
import {createRuleMatcher} from '@/core/features/audience/rule-matcher';
import {selectedChannel} from '@/core/features/audience/eligibility';
import {createStoreRepository} from '@/core/features/store/repository';
import {createStoreReader} from '@/core/features/store/service';
import {audienceRuleFreshness,readAudienceRules} from '@/core/features/audience/audience-rule-sources';

export type SizeAudience = {campaignId?:string;inclusionRuleJson?:string;exclusionRulesJson?:string};
/** Bound all selected members, including temporarily ineligible ones. A later
 * consent/frequency change cannot silently enlarge this saved selection bound.
 * Use the same rule evaluator as review, including segment and follow-up facts. */
export async function sizeAudience(database:Database,revision:SizeAudience){
  if(!revision.inclusionRuleJson?.trim())return undefined;
  const repository=createAudienceRepository(database);
  const rules=await readAudienceRules(repository,revision.inclusionRuleJson,revision.exclusionRulesJson??'[]');
  // An unfinished/unavailable selection must keep the deployment-wide bound.
  if(!rules.ok)return undefined;
  const store=createStoreReader(createStoreRepository(database)),now=new Date();
  const matcher=createRuleMatcher(repository,store,now,
    (id,channel)=>selectedChannel(repository,id,channel,now,async()=>false),revision.campaignId);
  // New follow-up cohorts are inserted beside the draft, after its size check.
  // Until that authority exists, an empty match is not a known empty audience.
  if (await matcher.campaignRuleIssue(rules.inclusion, rules.exclusions)) return undefined;
  if ((await audienceRuleFreshness(repository,store,rules,now)).length) return undefined;
  const members:string[]=[];
  for(const contact of await repository.listContacts()){
    if(!await matcher.groupMatches(contact.id,rules.inclusion,contact))continue;
    let excluded=false;
    for(const rule of rules.exclusions)if(await matcher.predicateMatches(contact.id,rule.predicate,contact)){excluded=true;break;}
    if(!excluded)members.push(contact.id);
  }
  return members;
}
