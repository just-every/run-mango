const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

export function canonicalEmail(value: string | undefined) {
  if (!value) return undefined;
  const email = value.trim().toLowerCase();
  if (!emailPattern.test(email)) throw new Error('Email must be a valid address.');
  return email;
}

/** The mailbox behind an address: a +tag, and at Gmail a dot, still reaches the same person. It decides referral credit
 * and the day's confirmations, never whose contact or stop something is. */
export function mailbox(email: string) {
  const at = email.lastIndexOf('@'), domain = email.slice(at + 1).toLowerCase().replace(/^googlemail\.com$/, 'gmail.com');
  const name = email.slice(0, at).toLowerCase().replace(/(.)\+.*$/, '$1');
  return `${domain === 'gmail.com' ? name.replaceAll('.', '') : name}@${domain}`;
}

export function canonicalPhone(value: string | undefined) {
  if (!value) return undefined;
  const normalized = value.trim().replace(/[\s().-]/gu, '');
  if (!/^\+[1-9]\d{7,14}$/u.test(normalized)) {
    throw new Error('Phone numbers must be supplied in E.164 form, including the country calling code.');
  }
  return normalized;
}

export function destinationForChannel(channel: 'email' | 'sms', identity: { email?: string; phone?: string }) {
  const destination = channel === 'email' ? identity.email : identity.phone;
  if (!destination) throw new Error(`A ${channel} destination is required.`);
  return destination;
}
