import { useState } from 'react';
import { useDateFormatter } from '@/core/app/client/lib/use-date-formatter';
import { engagementLabels } from '../engagement-score';
import type { ContactEngagementScore } from '../contact-profile';

function ScoreHistory({score}:{score:ContactEngagementScore}) {
  const formatDate=useDateFormatter();
  const [visible,setVisible]=useState(40);
  const sources:Record<string,string>={'hosted-signup-form':'Hosted signup form','embedded-signup-form':'Embedded signup form',kiosk:'Kiosk form'};
  return <details>
    <summary>{score.segmentName} · {score.total} points</summary>
    <p>Condition {score.condition} ({score.excluded?'exclude':'include'}) · Minimum {score.minimum} · Decay after {score.settings.decayDays} days</p>
    {score.events.length?<ol>{score.events.slice(0,visible).map(event=>{
      const occurredAt=new Date(event.occurredAt).toISOString();
      return <li key={event.id}>
        <strong>{engagementLabels[event.kind]}</strong> · {sources[event.source]??event.source} · {event.points} {event.points===1?'point':'points'}{event.points===0?' (expired)':''}<br/>
        <time dateTime={occurredAt} title={occurredAt}>{formatDate(occurredAt)}</time>
      </li>;
    })}</ol>:<p>No weighted activity recorded.</p>}
    {score.events.length>visible?<button className="secondary-action" type="button" onClick={()=>setVisible(count=>count+40)}>Show more score history</button>:null}
  </details>;
}

export function ContactEngagement({scores}:{scores:ContactEngagementScore[]}) {
  return <section className="panel" aria-label="Engagement scores">
    <h2>Engagement scores</h2>
    {scores.length?scores.map(score=><ScoreHistory key={`${score.segmentId}:${score.condition}`} score={score}/>)
      :<p>Save a segment with an engagement score to see its points here.</p>}
  </section>;
}
