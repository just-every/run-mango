import {flattenPredicates,type InclusionRule,type ExclusionRule} from '@/core/features/lifecycle/rules';
import type {createAudienceRepository} from './repository';
import type {SourceFreshnessIssue} from '@/core/features/store/service';
import {hasZip} from './geo';
import {isPredictionField, predictionFields} from '@/core/features/insights/retention/prediction-fields';
import type {createRuleMatcher} from './rule-matcher';
type SegmentIssue = SourceFreshnessIssue & {ruleDetail?:string};
export async function segmentAvailability(repository:ReturnType<typeof createAudienceRepository>,inclusion:InclusionRule,exclusions:ExclusionRule[],predictions:ReturnType<typeof createRuleMatcher>['predictions']):Promise<SegmentIssue[]> {
  const issues:SegmentIssue[]=[];
  const predicates=[...flattenPredicates(inclusion),...exclusions.map(rule=>rule.predicate)];
  const forecastFields = new Set(predicates.filter(p => p.sourceType === 'contact').map(p => p.field).filter(isPredictionField));
  if (forecastFields.size) {
    const forecast = await predictions();
    const details = forecast.status === 'not-enough-history' ? [forecast.detail]
      : [...forecastFields].filter(field => !forecast.availableFields.has(field))
        .map(field => `${predictionFields[field]} needs more qualifying order evidence.`);
    // Only the model's labels and aggregate history counts may be persisted
    // in campaign checks. Other conditions can contain private rule literals.
    for (const detail of details) issues.push({sourceType:'order',reason:'source-unavailable',detail,ruleDetail:detail});
  }
  for(const p of predicates) {
    if(p.sourceType==='contact'&&p.field==='distanceMiles'&&!hasZip(p.originZip!))issues.push({sourceType:'customer',reason:'source-unavailable',detail:`Origin ZIP ${p.originZip} has no Census ZIP-area point; distance is unavailable.`});
    if(p.sourceType==='order'&&(p.field==='boughtCollectionId'||p.field==='boughtCategory')&&!await repository.segmentCatalogCoverage(p.field))issues.push({sourceType:'product',reason:'source-unavailable',detail:`${p.field==='boughtCollectionId'?'Collection':'Category'} purchase conditions require recorded catalog ${p.field==='boughtCollectionId'?'collection IDs':'categories'}; the connected source does not provide complete data.`});
  }
  return issues;
}
