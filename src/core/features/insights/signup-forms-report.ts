import { withoutRelayRequest } from '../audience/relay-evidence';
import { signupCopyTest, type SignupCopyVariant } from '../audience/signup-copy';
import { samplePerVariant, signupCopyResults } from './signup-copy-results';

type Funnel = {views:number; submissions:number; captures:number; confirmationRequests:number; confirmations:number; resubscriptions:number};
type Breakdown = Funnel & {device:string; page:string; source:string; refusals:number; purchasers:number};
type Variant = Funnel & {variant:SignupCopyVariant};
type Refusal = {hour:number; device:string; page:string; source:string; reason:string; refusals:number};
type Sample = Parameters<typeof signupCopyResults>[0][number];

export async function signupFormsReport(db: D1Database, now = Date.now()) {
  const window = signupCopyTest.outcomeDays * 86_400_000;
  const results = await db.batch([
    db.prepare(`SELECT device,page,source,SUM(views) views,SUM(submissions) submissions,SUM(captures) captures,
      SUM(requests) confirmationRequests,SUM(confirmations) confirmations,SUM(resubscriptions) resubscriptions,
      SUM(refusals) refusals,SUM(purchasers) purchasers
      FROM (
        SELECT device,page,source,COUNT(*) views,0 submissions,0 captures,0 requests,0 confirmations,0 resubscriptions,0 refusals,0 purchasers
        FROM signup_form_views GROUP BY device,page,source
        UNION ALL
        SELECT device,page,source,0,SUM(CASE WHEN kind='submission' THEN count ELSE 0 END),0,0,0,0,
          SUM(CASE WHEN kind<>'submission' THEN count ELSE 0 END),0
        FROM signup_form_events GROUP BY device,page,source
        UNION ALL
        SELECT c.device,c.page,c.source,0,0,COUNT(*),SUM(c.confirmation_required),
          COUNT(CASE WHEN c.confirmation_required=1 AND ${withoutRelayRequest()} THEN c.confirmed_at END),
          COUNT(CASE WHEN c.resubscribe=1 AND ${withoutRelayRequest()} THEN c.confirmed_at END),0,
          COUNT(DISTINCT CASE WHEN ${withoutRelayRequest()} AND EXISTS(
            SELECT 1 FROM commerce_orders o JOIN commerce_order_amounts a USING(provider_order_id)
            WHERE o.contact_id=e.contact_id AND o.purchased_at>c.confirmed_at AND o.purchased_at<=?
              AND o.qualifying=1 AND o.cancelled_at IS NULL AND o.financial_status<>'VOIDED'
              AND o.gross_amount_minor>a.reversed_minor
          ) THEN e.contact_id END)
        FROM signup_form_captures c LEFT JOIN consent_evidence e ON e.id=c.evidence_id
        GROUP BY c.device,c.page,c.source
      ) GROUP BY device,page,source ORDER BY page,device,source`).bind(now),
    db.prepare(`SELECT v.variant,COUNT(DISTINCT v.id) views,COUNT(c.id) captures,COALESCE(SUM(c.confirmation_required),0) confirmationRequests,
      COUNT(CASE WHEN c.confirmation_required=1 AND ${withoutRelayRequest()} THEN c.confirmed_at END) confirmations,
      COUNT(CASE WHEN c.resubscribe=1 AND ${withoutRelayRequest()} THEN c.confirmed_at END) resubscriptions,
      COALESCE((SELECT SUM(count) FROM signup_form_events e WHERE e.experiment=v.experiment
        AND e.variant=v.variant AND e.kind='submission'),0) submissions
      FROM signup_form_views v LEFT JOIN signup_form_captures c ON c.view_id=v.id
      LEFT JOIN consent_evidence e ON e.id=c.evidence_id
      WHERE v.experiment=? GROUP BY v.variant ORDER BY v.variant`).bind(signupCopyTest.id),
    db.prepare(`SELECT hour,device,page,source,kind reason,SUM(count) refusals FROM signup_form_events
      WHERE kind<>'submission' AND hour>=? GROUP BY hour,device,page,source,kind ORDER BY hour DESC,page,device,source,kind`)
      .bind(Math.floor(now/3_600_000)-167),
    db.prepare(`SELECT EXISTS(SELECT 1 FROM commerce_orders) available`),
    db.prepare(`SELECT v.variant,COUNT(*) n,MAX(v.viewed_at) lastView,
      COUNT(CASE WHEN EXISTS(SELECT 1 FROM signup_form_captures c LEFT JOIN consent_evidence e ON e.id=c.evidence_id
        WHERE c.view_id=v.id AND ${withoutRelayRequest()}
        AND c.confirmed_at BETWEEN v.viewed_at AND v.viewed_at+?) THEN 1 END) conversions
      FROM (
        SELECT id,variant,viewed_at FROM (
          SELECT id,variant,viewed_at FROM signup_form_views WHERE experiment=? AND variant='a' ORDER BY id LIMIT ?
        )
        UNION ALL
        SELECT id,variant,viewed_at FROM (
          SELECT id,variant,viewed_at FROM signup_form_views WHERE experiment=? AND variant='b' ORDER BY id LIMIT ?
        )
      ) v GROUP BY v.variant`)
      .bind(window,signupCopyTest.id,samplePerVariant,signupCopyTest.id,samplePerVariant),
  ]);
  const [breakdown,variants,refusals,orders,sample] = results;
  const totals = {views:0,submissions:0,captures:0,confirmationRequests:0,confirmations:0,resubscriptions:0};
  const variantRows = variants.results as Variant[];
  const experiment = {
    ...signupCopyTest,
    samplePerVariant,
    variants: (['a','b'] as const).map(variant => variantRows.find(row => row.variant === variant) ?? {variant,...totals}),
    result:signupCopyResults(sample.results as Sample[],now),
  };
  return {
    breakdown:breakdown.results as Breakdown[],
    refusals:(refusals.results as Refusal[]).map(row => ({...row,hourStart:new Date(row.hour*3_600_000).toISOString()})),
    ordersAvailable:Boolean((orders.results[0] as {available:number}|undefined)?.available),
    experiment,
  };
}

export type SignupFormsReport = Awaited<ReturnType<typeof signupFormsReport>>;
