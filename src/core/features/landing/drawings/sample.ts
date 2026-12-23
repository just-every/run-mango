// The sample content written inside the drawings: example.com addresses, first names, counts and dates. Pictures only;
// nothing here is read from the deployment. Labels, states and buttons are the ones Mango's own screens use.
export const sample = {
  hero: {
    editor: 'Write your newsletter',
    approved: 'Approved by Ana',
    contact: { title: 'Contact record', email: 'reader@example.com', status: 'Subscribed' },
    audience: { title: 'Audience', emails: ['reader@example.com', 'friend@example.com', 'team@example.com', 'writer@example.com'] },
    delivered: { count: '1,204 delivered', note: 'confirmed by your provider' },
    postmark: 'APPROVED',
  },
  steps: {
    collect: { title: 'Audience', rows: [['Ana', true], ['Ben', true], ['Cleo', false], ['Dev', true]] as const, waiting: 'pending' },
    write: 'Spring letter',
    approve: { title: 'Spring letter', status: 'Approved by Ana' },
    // Five Monday-first weeks from 28 September 2026: the sixteenth day is Tuesday 13 October.
    schedule: { title: 'October 2026', days: 35, picked: 15 },
  },
  consent: {
    signup: { title: 'Join the newsletter', email: 'you@example.com', agree: 'I agree to receive email newsletters. I can unsubscribe at any time.', button: 'Request confirmation' },
    record: { title: 'Consent evidence', rows: [['Captured', '9 Oct 2026'], ['Confirmed', '9 Oct 2026'], ['Capture source', 'Signup page']] as const },
  },
  approval: {
    subject: 'Spring letter',
    draft: 'Draft',
    approved: 'Approved by Ana',
    postmark: 'APPROVED',
  },
  schedule: {
    title: 'Spring letter',
    zone: 'Times shown in Europe/London',
    step: { when: '13 Oct 2026, 9:00 am', state: 'Scheduled' },
    facts: [['Send window closes at', '11:59 pm'], ['Queued', '1,212']],
    actions: ['Pause campaign', 'Cancel campaign'],
  },
  delivery: {
    title: 'Spring letter · results',
    rows: [
      { kind: 'accepted', label: 'Accepted', value: '2' },
      { kind: 'delivered', label: 'Delivered', value: '1,204' },
      { kind: 'bounced', label: 'Bounced', value: '6' },
      { kind: 'complaint', label: 'Complaints', value: '1' },
    ] as const,
    clicks: ['402 human clicks', '318 unique people'],
  },
  own: {
    account: 'Your account',
    rows: ['Readers and consent', 'Letters and results', 'Images'],
    csv: { name: 'audience.csv', head: ['email', 'email_status', 'consent_timestamp'], rows: [['ana@example.com', 'subscribed', '2026-10-09'], ['ben@example.com', 'subscribed', '2026-10-02'], ['cleo@example.com', 'unsubscribed', '2026-09-28']] },
  },
} as const;
