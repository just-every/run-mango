import { z } from 'zod';
import { ulid } from '@/core/shared/ids';
import { signupCopyTest, type SignupCopyVariant } from './signup-copy';
import { embedOrigin } from './signup-settings';

const receiptSchema = z.uuid();
const sourceByMedium = new Map([
  ['email', 'Email'], ['newsletter', 'Email'], ['social', 'Social'],
  ['organic', 'Search'], ['search', 'Search'], ['referral', 'Referral'],
  ['paid', 'Paid'], ['cpc', 'Paid'], ['ppc', 'Paid'], ['paid_social', 'Paid'],
]);

type Dimensions = {device:string; page:string; source:string};
type FormView = Dimensions & {id:number; experiment:string; variant:SignupCopyVariant};
export type SignupFormAttribution = Dimensions & {view?:FormView};

export const signupViewSchema = z.strictObject({
  embedded: z.boolean(),
  medium: z.string().max(32).optional(),
  referrerOrigin: embedOrigin.optional(),
});

function dimensions(request: Request, view?: z.infer<typeof signupViewSchema>): Dimensions {
  const agent = request.headers.get('User-Agent') ?? '';
  const mobile = request.headers.get('Sec-CH-UA-Mobile');
  const device = /iPad|Tablet|Android(?!.*Mobile)/i.test(agent) ? 'Tablet'
    : mobile === '?1' || /Mobile|iPhone|iPod/i.test(agent) ? 'Mobile'
    : mobile === '?0' || agent ? 'Desktop' : 'Unknown';
  const page = view?.embedded ? 'Embedded /subscribe' : '/subscribe';
  const medium = sourceByMedium.get(view?.medium?.toLowerCase() ?? '');
  const origin = new URL(request.url).origin;
  const referrer = view ? view.referrerOrigin : URL.parse(request.headers.get('Referer') ?? '')?.origin;
  const source = medium ?? (view?.embedded ? 'Embed' : !referrer ? 'Direct' : referrer === origin ? 'Mango' : 'Referral');
  return {device, page, source};
}

/** Randomize the order within each pair. D1 serializes the allocation and the
 * insert, so concurrent views cannot both take the same slot in a pair. */
export async function recordSignupFormView(db: D1Database, request: Request, context: z.infer<typeof signupViewSchema>, customHeading?: string) {
  const {device, page, source} = dimensions(request, context);
  const receipt = crypto.randomUUID();
  const experiment = customHeading ? '' : signupCopyTest.id;
  const view = await db.prepare(`INSERT INTO signup_form_views(receipt,experiment,ordinal,variant,device,page,source,viewed_at)
    SELECT ?,?,COALESCE(last.ordinal,0)+1,
      CASE WHEN ? = '' THEN 'a' WHEN last.ordinal % 2 = 1 THEN CASE last.variant WHEN 'a' THEN 'b' ELSE 'a' END
           WHEN (random() & 1)=0 THEN 'a' ELSE 'b' END,?,?,?,?
    FROM (SELECT 1) LEFT JOIN (
      SELECT ordinal,variant FROM signup_form_views WHERE experiment=? ORDER BY ordinal DESC LIMIT 1
    ) last ON 1=1 RETURNING variant`)
    .bind(receipt,experiment,experiment,device,page,source,Date.now(),experiment).first<{variant:SignupCopyVariant}>();
  return view ? {receipt, headline:customHeading ?? signupCopyTest.headlines[view.variant]} : undefined;
}

export async function signupFormAttribution(db: D1Database, request: Request, receipt: unknown): Promise<SignupFormAttribution> {
  const parsed = receiptSchema.safeParse(receipt);
  const view = parsed.success ? await db.prepare(`SELECT id,experiment,variant,device,page,source
    FROM signup_form_views WHERE receipt=?`).bind(parsed.data).first<FormView>() : null;
  return view ? {device:view.device,page:view.page,source:view.source,view} : dimensions(request);
}

export function signupFormEvent(db: D1Database, attribution: SignupFormAttribution, kind: string, now = Date.now()) {
  const {device,page,source,view} = attribution;
  return db.prepare(`INSERT INTO signup_form_events(hour,device,page,source,experiment,variant,kind,count)
    VALUES(?,?,?,?,?,?,?,1) ON CONFLICT(hour,device,page,source,experiment,variant,kind)
    DO UPDATE SET count=count+1`).bind(Math.floor(now/3_600_000),device,page,source,view?.experiment ?? '',view?.variant ?? '',kind);
}

/** Record one POST that named a view and can still answer 202 or capture.
 * A counted submission commits with its hourly event so a trace can detect
 * view-attributed POSTs that an earlier Worker left unrecorded. */
export function signupFormUse(db: D1Database, attribution: SignupFormAttribution, now: number, submission: boolean) {
  const use = attribution.view ? [db.prepare('INSERT INTO signup_form_uses(view_id,hour,submission) VALUES(?,?,?)')
    .bind(attribution.view.id, Math.floor(now/3_600_000), submission ? 1 : 0)] : [];
  return submission ? [signupFormEvent(db, attribution, 'submission', now), ...use] : use;
}

export function signupFormCapture(db: D1Database, attribution: SignupFormAttribution, evidenceId: string, now: number) {
  return db.prepare(`INSERT INTO signup_form_captures(id,evidence_id,view_id,device,page,source,confirmed_at,confirmation_required,resubscribe)
    SELECT ?,e.id,?,?,?,?,e.confirmed_at,e.confirmation_required,
      EXISTS(SELECT 1 FROM contact_history WHERE id=e.id||'_resubscribe' AND kind='resubscribe-request')
    FROM consent_evidence e WHERE e.id=? AND changes()=1 ON CONFLICT(evidence_id) DO NOTHING`)
    .bind(ulid(now),attribution.view?.id ?? null,attribution.device,attribution.page,attribution.source,evidenceId);
}
