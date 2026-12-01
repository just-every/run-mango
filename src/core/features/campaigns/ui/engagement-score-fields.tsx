import { useEffect, useState } from 'react';
import { Field } from '@/core/app/client/ui/validation-form';
import { engagementKinds, engagementLabels, maxEngagementDays, maxEngagementWeight } from '@/core/features/audience/engagement-score';
import type { Predicate } from './audience-predicate-fields';

function ScoreNumber({label,value,min,max,onChange}:{label:string;value:number;min:number;max:number;onChange:(value:number)=>void}) {
  const [text,setText]=useState(String(value));
  useEffect(()=>setText(String(value)),[value]);
  return <label>{label}<Field name={label} label={label} required>
    <input type="number" min={min} max={max} value={text} onChange={event=>{
      const input=event.target.value,number=event.target.valueAsNumber;
      setText(input);
      if(Number.isSafeInteger(number)&&number>=min&&number<=max)onChange(number);
    }}/>
  </Field></label>;
}

export function EngagementScoreFields({predicate,onChange,label}:{predicate:Predicate;onChange:(value:Predicate)=>void;label:string}) {
  const settings=predicate.engagementScore!;
  return <fieldset className="rule-editor-group">
    <legend>Engagement scoring</legend>
    <div className="rule-editor-row">
      <ScoreNumber label={`${label} minimum score`} min={0} max={Number.MAX_SAFE_INTEGER} value={Number(predicate.value)}
        onChange={value=>onChange({...predicate,value})}/>
      <ScoreNumber label={`${label} decay window (days)`} min={1} max={maxEngagementDays} value={settings.decayDays}
        onChange={decayDays=>onChange({...predicate,engagementScore:{...settings,decayDays}})}/>
      {engagementKinds.map(kind=><ScoreNumber key={kind} label={`${label} ${engagementLabels[kind].toLowerCase()} points`}
        min={0} max={maxEngagementWeight} value={settings.weights[kind]}
        onChange={weight=>onChange({...predicate,engagementScore:{...settings,weights:{...settings.weights,[kind]:weight}}})}/>)}
    </div>
    <p className="muted-copy">Set points per event. Each event stops earning points when it reaches the decay age. Email opens earn zero points.</p>
  </fieldset>;
}
