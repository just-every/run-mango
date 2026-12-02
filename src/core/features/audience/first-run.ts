import { z } from 'zod';
import { withFirstRun } from '@runeditrun/rer/modules/first-run';
import firstRun from '../../../first-run.json';
import type { AppBindings } from '@/core/shared/platform';
import { senderDisplayName, senderEmail, senderPostalAddress } from '@/core/features/settings/sender-validation';

const companyContent = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  listName: z.string().trim().min(1).max(160).optional(),
  senderName: senderDisplayName.optional(),
  replyToEmail: senderEmail.optional(),
  email: z.string().optional(),
  address: z.string().optional(),
});

async function applyFirstRun(env: AppBindings, content: Record<string, unknown>) {
  const company = companyContent.parse(content);
  if (!company.listName && !company.name) return;
  await env.DB.prepare(`INSERT INTO newsletter_first_content
    (id,list_name,sender_name,reply_to_email,physical_address,created_by)
    SELECT 'newsletter',?,?,?,?,'installer'
    WHERE NOT EXISTS (SELECT 1 FROM sender_settings)
      AND NOT EXISTS (SELECT 1 FROM signup_settings)
      AND NOT EXISTS (SELECT 1 FROM campaigns)
    ON CONFLICT(id) DO NOTHING`)
    .bind(company.listName ?? company.name,
      company.senderName ?? senderDisplayName.safeParse(company.name).data ?? null,
      company.replyToEmail ?? senderEmail.safeParse(company.email).data ?? null,
      senderPostalAddress.safeParse(company.address).data ?? null).run();
}

export function withNewsletterFirstRun<Handler extends ExportedHandler<AppBindings>>(worker: Handler) {
  return withFirstRun<AppBindings, Handler>(worker, {content: Reflect.get(firstRun, 'content'), apply: applyFirstRun});
}
