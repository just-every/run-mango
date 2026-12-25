import type { SchedulerObservation } from '@/core/features/lifecycle/scheduler-observation';
import { useDateFormatter } from '@/core/app/client/lib/use-date-formatter';

export function SchedulerReadiness({scheduler,expired}:{scheduler:SchedulerObservation;expired:boolean}) {
  const formatDate = useDateFormatter();
  return <section className="panel" aria-labelledby="scheduler-readiness-title" data-scheduler-state={scheduler.state} data-scheduler-outcome={scheduler.outcome ?? undefined}>
    <h2 id="scheduler-readiness-title">Sending schedule</h2>
    {expired ? <p>The send windows have expired. Unsent messages cannot be sent after their deadline.</p> : null}
    {scheduler.state==='not-observed'
      ? <p>Cloudflare has not run this Worker's every-minute schedule yet; a new deployment can take a while. Letters due within 12 hours of approval were also queued for their exact time, so they do not wait for it.</p>
      : scheduler.state==='overdue'
        ? <p>Mango has stopped looking for letters to send. A letter that has begun can go on for a while, but others may not start until it runs again. Tell whoever put Mango online to check the Worker schedule in Cloudflare.</p>
        : <p>Cloudflare's schedule has been observed. Each due send still requires the approved revision and current eligibility checks.</p>}
    <p>Last actual scheduled tick: {scheduler.lastTickAt ? <time dateTime={scheduler.lastTickAt}>{formatDate(scheduler.lastTickAt)}</time> : 'Not yet observed'}.</p>
    {scheduler.outcome==='running' ? <p>The latest tick entered Mango; its completion has not been recorded.</p> : null}
    {scheduler.outcome==='completed' ? <p>The latest tick completed its scheduling checks. Provider acceptance and delivery are reported separately below.</p> : null}
    {scheduler.outcome==='failed' ? <p className="inline-error">The latest tick failed. Check Worker logs; its work is not confirmed complete.</p> : null}
    {scheduler.outcome==='blocked-restore' ? <p>Restore maintenance blocked the latest tick. Sending remains paused during restore.</p> : null}
    {scheduler.outcome==='blocked-erasure' ? <p>Contact erasure blocked sending during the latest tick. Erasure must finish before sends resume.</p> : null}
  </section>;
}
