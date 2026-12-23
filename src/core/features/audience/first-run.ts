import { z } from 'zod';
import { withFirstRun } from '@runeditrun/rer/modules/first-run';
import firstRun from '../../../first-run.json';
import type { AppBindings } from '@/core/shared/platform';
import { isIanaTimeZone } from '@/core/features/lifecycle/schedule';
import { senderDisplayName, senderEmail, senderPostalAddress } from '@/core/features/settings/sender-validation';

const companyContent = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  listName: z.string().trim().min(1).max(160).optional(),
  senderName: senderDisplayName.optional(),
  replyToEmail: senderEmail.optional(),
  email: z.string().optional(),
  address: z.string().optional(),
  timeZone: z.string().refine(isIanaTimeZone).optional(),
});

/** Only before the owner has set up a sender, a sign-up form or a letter. */
const untouched = `NOT EXISTS (SELECT 1 FROM sender_settings)
      AND NOT EXISTS (SELECT 1 FROM signup_settings)
      AND NOT EXISTS (SELECT 1 FROM campaigns)`;

async function applyFirstRun(env: AppBindings, content: Record<string, unknown>) {
  const company = companyContent.parse(content);
  if (company.timeZone) {
    // The company's own time zone, instead of the one in src/ext/config.ts. A zone chosen in Settings stays.
    await env.DB.prepare(`INSERT INTO bs_overrides (field,value,actor,changed_at)
      SELECT 'timezone',?,'installer',? WHERE ${untouched} ON CONFLICT(field) DO NOTHING`)
      .bind(JSON.stringify(company.timeZone), new Date().toISOString()).run();
  }
  if (!company.listName && !company.name) return;
  const first = [
    company.listName ?? company.name,
    company.senderName ?? senderDisplayName.safeParse(company.name).data ?? null,
    company.replyToEmail ?? senderEmail.safeParse(company.email).data ?? null,
    senderPostalAddress.safeParse(company.address).data ?? null,
  ];
  await env.DB.prepare(`INSERT INTO newsletter_first_content
    (id,list_name,sender_name,reply_to_email,physical_address,created_by)
    SELECT 'newsletter',?,?,?,?,'installer'
    WHERE ${untouched}
    ON CONFLICT(id) DO NOTHING`)
    .bind(...first).run();
  // Answers corrected before anybody used Mango, such as a postal address added later, replace the first ones.
  await env.DB.prepare(`UPDATE newsletter_first_content
    SET list_name=?,sender_name=?,reply_to_email=?,physical_address=?
    WHERE id='newsletter' AND created_by='installer' AND ${untouched}`)
    .bind(...first).run();
}

export function withNewsletterFirstRun<Handler extends ExportedHandler<AppBindings>>(worker: Handler) {
  return withFirstRun<AppBindings, Handler>(worker, {content: Reflect.get(firstRun, 'content'), apply: applyFirstRun});
}
