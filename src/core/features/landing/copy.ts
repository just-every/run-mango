import type { IconName } from './icons/iconPaths';

// Every sentence of the landing's prose. Each claim is true of Mango's default newsletter profile; change the words
// freely, but keep them to what the deployment actually does (CONTRACT.md HOME-002). Sample names, addresses, counts
// and dates live in the drawings (drawings/sample.ts) and are pictures, never records.

export type Feature = { icon: IconName; title: string; text: string };

// The one line that says what Mango replaces, for search and for people who need to know. It names products
// (nominative use) and makes no comparison; the owner approved these exact words on 12 October 2026. The sentence is
// built here once: the meta description uses it as plain text and the hero shows the two product names in bold.
const replacedProducts = ['Mailchimp', 'Klaviyo'] as const;
const replaces = `100% free, open source alternative to ${replacedProducts[0]} and ${replacedProducts[1]}`;
const lead = 'Write it, approve the exact version that goes out, and send it only to people whose yes is on record.';

export const copy = {
  meta: {
    title: 'Mango — Newsletters people are glad to get',
    description: `${lead} ${replaces}.`,
  },
  hero: {
    title: 'Newsletters people are glad to get.',
    lead,
    replaces,
    replacedProducts,
    primary: 'Start your newsletter',
    // The run site's primary action (run-mango.com), to its Run page.
    run: 'Run Mango',
    secondary: 'Read the docs',
    // The run site only: everything Mango needs from someone else before it can send, beside the first thing to press.
    needs: 'Try it on your own computer first; nothing is sent from there. To send, put it online with a Cloudflare account, your own web domain and a SendGrid or Resend account. Those services may charge you.',
    // The scene drops the audience list on a phone (hero-phone.css), so each layout has its own description.
    art: {
      wide: 'A newsletter on its way: a draft in the editor, a card saying it was approved by Ana, the envelope stamped with a mango and postmarked APPROVED, the contact record of a subscribed reader, an audience of four readers, and 1,204 letters delivered as confirmed by the mail provider.',
      phone: 'A newsletter on its way: a draft in the editor, a card saying it was approved by Ana, the envelope stamped with a mango and postmarked APPROVED, the contact record of a subscribed reader, and 1,204 letters delivered as confirmed by the mail provider.',
    },
  },
  how: {
    title: 'How a letter leaves Mango.',
    sub: 'Five calm steps, from the first signup to the delivery report.',
    steps: [
      { title: 'Collect', text: 'Readers join on your own signup page and, by default, confirm by email first.' },
      { title: 'Write', text: 'Start from a template or a blank page, choose who receives it, and preview it at desktop and phone widths.' },
      { title: 'Schedule', text: 'Pick the date and time. The calendar shows what is planned for the week or the month.' },
      { title: 'Approve', text: 'Someone on your team approves the saved version and its time together. That version is the one that goes.' },
      { title: 'Deliver', text: 'Once Mango is online, it hands each letter to your mail provider and records what the provider reports.' },
    ],
  },
  consent: {
    title: 'Every reader has a yes on record.',
    sub: 'Newsletters go only to people who signed up, or whose consent you vouch for when you add them.',
    features: [
      { icon: 'userPlus', title: "A signup page that's ready", text: 'Share the page or place the form on your own website. Insights counts views, signups and confirmations.' },
      { icon: 'consent', title: 'Consent on record', text: 'For every signup, Mango keeps when and how the reader agreed, and the exact words they agreed to.' },
      { icon: 'upload', title: 'Bring the list you have', text: 'Import a CSV file, or an export from Mailchimp or Klaviyo. You can undo an import, and people who opted out stay opted out.' },
      { icon: 'unsubscribe', title: 'Readers can always leave', text: 'Every newsletter carries an unsubscribe link. With SendGrid or Resend, a second link lets readers ask for fewer letters or pause for 30, 60 or 90 days.' },
    ] satisfies Feature[],
    art: 'A signup card with a ticked consent box and a Request confirmation button, the confirmation email it sends, and the consent evidence kept once the reader confirms.',
  },
  approval: {
    title: 'Approve the exact letter.',
    sub: 'The version you approve is the version that goes out.',
    features: [
      { icon: 'send', title: 'Test it first', text: 'Send a test to yourself and your team before anyone approves.' },
      { icon: 'checks', title: 'Checks before approval', text: 'Mango blocks approval until the sender, postal address, unsubscribe link, other links and audience are in order.' },
      { icon: 'recorded', title: 'Approval is recorded', text: 'Mango records who approved which version, and when. The owner can require a second person, and decides whether a connected AI agent may approve or schedule at all.' },
      { icon: 'lock', title: 'Locked once approved', text: 'An approved version and its list of readers can’t be changed; anyone who unsubscribes is still left out. Until sending starts, you can edit a copy to replace it and approve that.' },
    ] satisfies Feature[],
    art: 'The same letter twice: a draft with a pencil beside it, and the approved version, locked, marked approved by Ana, carrying the mango stamp and an APPROVED postmark.',
  },
  schedule: {
    title: 'Send it when you mean to.',
    sub: 'Choose the date and time; Mango starts sending then.',
    features: [
      { icon: 'clock', title: 'Your time zone, a steady pace', text: 'You pick the time in your newsletter’s time zone. Mango sends ten letters a minute unless whoever installs it raises the limit; letters still waiting at your deadline are skipped.' },
      { icon: 'history', title: 'Every step in view', text: 'The calendar shows what is due. Each campaign’s schedule page shows the state of every step and what happened to its letters.' },
      { icon: 'pause', title: 'Stop what can still stop', text: 'Pause a campaign and resume it later, or cancel what is still waiting. Pausing doesn’t move the deadline, and a letter already sent can’t be recalled.' },
    ] satisfies Feature[],
    art: 'A campaign schedule with its times shown in London time: one step on 13 October 2026 at 9:00 am, marked scheduled, with 1,212 letters queued and buttons to pause or cancel, and a letter bearing the mango stamp tucked behind it.',
  },
  delivery: {
    title: 'Know what was delivered.',
    sub: 'Reports show what your mail provider confirmed.',
    features: [
      { icon: 'delivered', title: 'Delivered means delivered', text: 'A letter counts as delivered only when SendGrid or Resend reports it, once you connect that reporting. So far this is tested with replayed reports only, so compare your first send with your provider’s own count.' },
      { icon: 'bounce', title: 'Bounces and complaints handled', text: 'After a hard bounce or a spam complaint, Mango stops sending to that address.' },
      { icon: 'eye', title: 'Unknown stays unknown', text: 'If Mango can’t tell whether a letter went out, it says so and never sends it twice. Open counts and forecasts are labelled as estimates.' },
      { icon: 'click', title: 'See what readers click', text: 'With click tracking on, Mango counts clicks without the known automatic scanners, and can test two or more subject lines on part of your list.' },
    ] satisfies Feature[],
    art: 'Delivery results: 2 accepted, 1,204 delivered, 6 bounced and 1 complaint, with a slip counting 402 human clicks from 318 people.',
  },
  own: {
    title: 'Your list stays yours.',
    sub: 'Host Mango yourself and your list lives in your own Cloudflare account.',
    features: [
      { icon: 'account', title: 'Your readers, your data', text: 'Your readers, letters and history stay in your own database. SendGrid or Resend sees only the letters it delivers and who they go to.' },
      { icon: 'download', title: 'Export any time', text: 'Owners and admins can download the audience as a CSV file, with its consent history.' },
      { icon: 'team', title: 'Roles for your team', text: 'The owner gives each person on the team one of six roles, and approvals and cancellations record who made them.' },
      { icon: 'code', title: 'Yours to change', text: 'The source is MIT licensed: you, your developer or your coding agent can change it.' },
    ] satisfies Feature[],
    art: 'Your account, stamped with a mango, holding readers and consent, letters and results, and images, with a CSV sheet of readers, their email status and consent dates sliding out as an export.',
  },
  closing: {
    title: 'Write the first one today.',
    line: 'Set up Mango and send a newsletter people are glad to get.',
    // The run site's visitor has no Mango yet.
    runLine: 'One line in a terminal starts Mango on your computer. Put it online when you are ready to send.',
  },
} as const;
