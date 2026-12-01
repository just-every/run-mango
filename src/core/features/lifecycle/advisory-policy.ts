/** Advisory policy only; safety findings never enter this acknowledgement allowlist. */
export function emailSubjectAdvisory(subject: string, variant?: number) {
  const length = [...subject.trim()].length;
  return length > 80 ? {
    kind: variant === undefined ? 'message.email-subject-length' : `message.email-subject-length.variant.${variant}`,
    status: 'advisory' as const, blocking: false,
    detail: `${variant === undefined ? 'Email subject' : `Subject line ${variant + 1}`} is ${length} characters. Some inboxes may truncate it; review the opening words.`,
  } : undefined;
}

const acknowledgableKinds = new Set([
  'message.email-subject-length', 'message.email-image-alt', 'message.email-heading-order',
  'message.email-link-text', 'message.email-spam-wording', 'message.email-size-advisory',
]);
export function isAcknowledgableFinding(check: {kind: string; status: string; blocking: boolean}) {
  return (acknowledgableKinds.has(check.kind) || /^message\.email-subject-length\.variant\.[0-7]$/.test(check.kind))
    && check.status === 'advisory' && !check.blocking;
}
