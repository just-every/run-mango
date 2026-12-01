import {useResource} from '@/core/app/client/lib/use-resource';
import {audienceRuleFields} from '../audience-rule-labels';
import {parseEditableRules} from '../authoring-rules';
import {completeConditionalRule, conditionalFields, type ConditionalRule} from '../conditional-email';
import {blockTextHtml, type EditorBlock} from '../email-blocks';
import {protectAuthoringTokens} from '../authoring-tokens';
import {parseFragment} from 'parse5';
import {AudienceGroupEditor} from './audience-group-editor';
import {newPredicate} from './audience-predicate-fields';
import {summarizeAudienceRules} from '../audience-summary';
import type {SavedSegment} from '@/core/features/audience/segments';

const fields = audienceRuleFields.filter(([source, field]) => source === 'contact' && conditionalFields.includes(field));
const newRule = (): ConditionalRule => ({inclusion:{version:1, operator:'all', predicates:[newPredicate()]}, exclusions:[]});

export function ConditionalBlockFields({block, busy, onChange}: {
  block: EditorBlock; busy:boolean; onChange:(block: EditorBlock)=>void;
}) {
  const condition = block.condition;
  const segments = useResource<{segments:SavedSegment[]}>('/api/audience/segments');
  const choices = segments.data?.segments.map(segment => {
    const parsed = parseEditableRules(segment.inclusionRuleJson, segment.exclusionRulesJson);
    const rule = parsed.ok ? {inclusion:parsed.inclusion,exclusions:parsed.exclusions} : undefined;
    return {id:segment.id,name:segment.name,rule:completeConditionalRule(rule) ? rule : undefined};
  }) ?? [];
  return <fieldset disabled={busy}>
    <legend>Block audience</legend>
    <label><input type="checkbox" checked={Boolean(condition)} onChange={event=>onChange({
      ...block, condition:event.target.checked ? newRule() : undefined, fallback:undefined,
    })}/>Show only when audience rules match</label>
    {condition ? <>
      {segments.error ? <p role="alert">Saved segments could not be read.</p> : null}
      {choices.length ? <label>Copy rules from a saved segment<select value="" onChange={event=>{
        const choice=choices.find(row=>row.id===event.target.value);
        if(choice?.rule) onChange({...block,condition:choice.rule});
      }}><option value="">Choose a segment</option>{choices.map(row=><option key={row.id} value={row.id} disabled={!row.rule}>{row.name}{row.rule ? '' : ' (uses unsupported conditions)'}</option>)}</select></label> : null}
      <AudienceGroupEditor label="Block condition" availableFields={fields} group={condition.inclusion}
        onChange={group=>onChange({...block,condition:{...condition,inclusion:{...group,version:1}}})}/>
      {condition.exclusions.length ? <>
        <p>{summarizeAudienceRules(JSON.stringify(condition.inclusion),JSON.stringify(condition.exclusions))}</p>
        <button type="button" className="text-link" onClick={()=>onChange({...block,condition:{...condition,exclusions:[]}})}>Remove copied exclusions</button>
      </> : null}
      <label>Fallback text (optional)<textarea aria-label="Fallback text (optional)" rows={3} value={fallbackText(block.fallback)} onChange={event=>{
        const text=event.target.value;
        onChange({...block,fallback:text?'<div>'+blockTextHtml(text)+'</div>':undefined});
      }}/></label>
      <p>The fallback appears when the rules do not match. Leave it empty to hide the block.</p>
    </> : null}
  </fieldset>;
}

function fallbackText(html: string | undefined) {
  if (!html) return '';
  const tokens = protectAuthoringTokens(html);
  const block = parseFragment(tokens.html).childNodes[0];
  if (!block || !('tagName' in block)) return '';
  return tokens.restore(block.childNodes.map(node => 'value' in node ? node.value : node.nodeName === 'br' ? '\n' : '').join(''));
}
