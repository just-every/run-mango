import { useEffect, useState } from 'react';
import { requestJson } from '@/core/app/client/lib/api';
import { useDemoOrigin } from '@/core/app/client/lib/demo-origin';
import { safeEmailLink } from '../contact-links';
import type { DraftComposition } from './draft-composition';
import type { EmailSize } from '../email-size';

type Totals = Pick<EmailSize, 'htmlBytes' | 'textBytes' | 'limitBytes' | 'exceedsLimit'>;
type SizeReply = Partial<Totals> & {error?: string; detail?: string};
const unavailable = 'Email size could not be measured. Save will check it again.';

// An unreadable response can arrive as an empty object, even with status 200.
function hasTotals(value: SizeReply | null): value is Totals {
  if (!value || value.error) return false;
  const {htmlBytes, textBytes, limitBytes, exceedsLimit} = value;
  return typeof htmlBytes === 'number' && Number.isSafeInteger(htmlBytes) && htmlBytes >= 0
    && typeof textBytes === 'number' && Number.isSafeInteger(textBytes) && textBytes >= 0
    && typeof limitBytes === 'number' && Number.isSafeInteger(limitBytes) && limitBytes > 0
    && exceedsLimit === (htmlBytes > limitBytes || textBytes > limitBytes);
}

function describeSize({htmlBytes, textBytes, limitBytes, exceedsLimit}: Totals) {
  const parts = `Email size: up to ${(htmlBytes / 1024).toFixed(1)} KB HTML (${htmlBytes} bytes) · ${(textBytes / 1024).toFixed(1)} KB plain text (${textBytes} bytes).`;
  const limit = `${(limitBytes / 1024).toFixed(0)} KB`;
  if (!exceedsLimit) return `${parts} Both parts fit the ${limit} limit.`;
  const excess = Math.max(htmlBytes, textBytes) - limitBytes;
  return `${parts} Limit ${limit} per part. Reduce the email by at least ${excess} ${excess === 1 ? 'byte' : 'bytes'} before saving.`;
}

export function EmailSizeMeter({draft, campaignId, busy}: {draft: DraftComposition; campaignId?: string; busy: boolean}) {
  const [reading, setReading] = useState<{input: string; report?: Totals; error?: string}>();
  const demoOrigin = useDemoOrigin();
  const {name, emailSubject, emailBody, preheader, physicalAddress, trackingEnabled, inclusionRuleJson, exclusionRulesJson, links} = draft;
  // Save appends destinations which are not yet anchors in the body.
  const input = links.every(link => link.label.trim() && safeEmailLink(link.destinationUrl, false, demoOrigin))
    ? JSON.stringify({campaignId, name, emailSubject, emailBody, preheader, physicalAddress, trackingEnabled, inclusionRuleJson, exclusionRulesJson, links})
    : undefined;
  useEffect(() => {
    // A save or source recheck can change the bound without changing any field.
    // Retire the old request while the editor is busy and measure again afterwards.
    setReading(undefined);
    if (!input || busy) return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const {status, data} = await requestJson<SizeReply>('/api/campaign-authoring/email-size', {
          method: 'POST', body: input, signal: AbortSignal.timeout(30_000),
        });
        if (!current) return;
        if (status === 200 && hasTotals(data)) setReading({input, report: data});
        else if (status === 400 && data?.error === 'campaign_analytics_name_requires_static_default' && typeof data.detail === 'string' && data.detail.trim()) {
          setReading({input, error: data.detail});
        } else setReading({input, error: unavailable});
      } catch {
        if (current) setReading({input, error: unavailable});
      }
    }, 400);
    return () => { current = false; clearTimeout(timer); };
  }, [input, busy]);
  const result = !busy && reading?.input === input ? reading : undefined;
  const report = result?.report;
  return <p className={report?.exceedsLimit?'inline-error':'muted-copy'} role="status" aria-label="Email sent size" aria-busy={!!input && !result}>
    {!input ? 'Complete each saved link to measure the email.' : report ? describeSize(report)
      : result?.error ?? 'Measuring email size…'}
  </p>;
}
