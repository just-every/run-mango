import {useResource} from '@/core/app/client/lib/use-resource';
import { useDateFormatter } from '@/core/app/client/lib/use-date-formatter';

type Report={refusedLastHour:number;popupVerificationUnavailable:boolean;hours:Array<{hour:number;form:string;reason:string;refusals:number}>};

export function SignupRefusalAlert() {
  const {data}=useResource<Report>('/api/audience/signup/refusals');
  if(!data)return null;
  return <>{data.popupVerificationUnavailable ? <section className="notice-warning desk-attention__line" role="alert" aria-label="Signup popup verification">
    <div className="desk-attention__row"><span>The signup popup needs both Turnstile keys before it can accept signups.</span><a className="text-link" href="/app/audience">Signup settings</a></div>
  </section> : null}{data.refusedLastHour?<section className="notice-warning desk-attention__line" role="alert" aria-label="Signup rate limit">
    <div className="desk-attention__row">
      <span>{data.refusedLastHour} signups refused by rate limit in the last hour</span>
      <span className="desk-attention__actions"><a className="text-link" href="/subscribe">Open form</a><a className="text-link" href="/app/settings#signup-allowances">Signup allowances</a></span>
    </div>
  </section>:null}</>;
}

export function SignupRefusalReport() {
  const formatDate = useDateFormatter();
  const {data,error}=useResource<Report>('/api/audience/signup/refusals');
  return <section className="panel" id="signup-refusals" aria-labelledby="signup-refusals-title">
    <h2 id="signup-refusals-title">Signup refusals</h2>
    <p>Counts by form, reason and UTC hour. No visitor addresses are included.</p>
    {error?<p role="alert">{error}</p>:!data?<p>Loading refusals…</p>:data.hours.length?<ul>{data.hours.map(row=><li key={`${row.hour}:${row.form}:${row.reason}`}>
      <time>{formatDate(row.hour*3600000)}</time> · {row.form} · {row.reason.replaceAll('-',' ')}: {row.refusals}
    </li>)}</ul>:<p>No refusals recorded.</p>}
  </section>;
}
