import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { zip, type ZipEntry } from '../archive';

/*
 * THE COMPANY. A cookware shop and cooking school in Hobart, with a pop-up in Launceston. It sells knives, pans and
 * classes, about A$1.4m a year, four people:
 *   Imogen Vale   owns it. Signs in to Mailchimp and the domain, pays the bills, answers for consent.
 *   Tomas Reyes   writes the letter on Wednesday night on his phone, from last week's copy ("Replicate").
 *   Priyanka Rao  runs classes. After each class she tags everyone "class-goer" by hand from a paper list.
 *   Col Tapsell   does wholesale, and looks after the "VIP" and "Wholesale" tags.
 *
 * IN USE: Mailchimp Standard, one audience of 9,012 since 2016, two questions as groups, a sign-up form on the site
 * footer and on a QR code at the till, a three-email welcome flow, four templates, a letter every Thursday at 10:00.
 *
 * HABITS NOBODY WROTE DOWN
 *   - "needs reply - T" means Tomas owes that person an answer. He finds them by the tag each Friday.
 *   - Clicks decide who gets the sharpening offer: Imogen filters member rating 4 and 5.
 *   - Every December Tomas opens last year's gift guide and starts from what people clicked.
 *   - The till box says "raffle". 240 cards from Christmas 2021 were typed in as subscribers. Nobody kept the wording.
 *   - Couples share one address book: some phone numbers appear twice, most are typed the local way (0400 ...).
 *
 * OPEN WORK ON MOVE DAY, Tuesday 15 December 2026
 *   - "Quince time" is scheduled in Mailchimp for Thursday 17 December at 10:00.
 *   - 31 people are inside the welcome flow, some between emails one and two, some between two and three.
 *   - The old form keeps collecting until the web person changes the footer; the QR code is printed on cards.
 *   - Old letters keep their unsubscribe links, so opt-outs keep arriving at Mailchimp.
 *   - One template is an empty copy nobody dares to delete.
 */
// Larch & Kettle is invented, and so is everyone in it. All addresses are reserved.
// The files follow Mailchimp's help pages as read on 2026-12-22 (neither page states a date of its own):
//   https://mailchimp.com/help/view-export-contacts/  the audience export, its column names and "What's not included"
//   https://mailchimp.com/help/export-back-up-data/   the account export ZIP and its folders
// Those pages do not print file names inside the ZIP, the unsubscribe and clean columns, how the
// TAGS cell is quoted, or the emails CSV header. Those four follow the shape customers commonly
// see and are marked "assumed" below. No real account or export was used.
export const audienceName = 'Larch & Kettle Letter';
export const asOf = Date.UTC(2026, 11, 14, 22, 40); // Tuesday morning in Hobart, the day of the move
const day = 86_400_000;

/** The same files on every run: no clock and no Math.random. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const stamp = (at: number) => new Date(at).toISOString().slice(0, 19).replace('T', ' ');
const cell = (value: unknown) => { const text = String(value ?? ''); return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text; };
export const csv = (rows: unknown[][]) => rows.map(row => row.map(cell).join(',')).join('\n') + '\n';

const first = ['Ana', 'Björn', 'Chloé', 'Dmitri', '恵', 'Fionn', 'Gülşen', 'Hana', 'Isla', 'José', 'Kahu', 'Léa', 'Mia', 'Ngọc', 'Oskar', 'Priya', '小燕', 'Rosa', 'Søren', 'Tama', 'Uma', 'Vik', 'Wiremu', 'Zoë', ''];
const last = ["O'Dell", 'Åkesson', 'van der Berg', 'Smith', '田中', 'Müller', 'García-López', 'Nguyễn', 'Brown "Bro"', 'Tapsell', 'Li', 'Rossi', 'Walker, Jr', ''];
const cooks = ['Bread', 'Preserves', 'Weeknight dinners', 'Cakes\\, pastry'], classes = ['Hobart studio', 'Launceston pop-up', 'Online'];
// The habits: "VIP" is the shop's hand-made list, "class-goer" is typed in by hand after each class.
const tags = ['VIP', 'class-goer', 'Wholesale', 'Gift buyer, Christmas', 'needs reply - T'];
const mergeColumns = ['Email Address', 'First Name', 'Last Name', 'Address', 'Phone Number', 'Birthday', 'Postcode (old)', 'DO NOT USE - shop id', 'What do you cook?', 'Classes near me'];
const systemColumns = ['MEMBER_RATING', 'OPTIN_TIME', 'OPTIN_IP', 'CONFIRM_TIME', 'CONFIRM_IP', 'LATITUDE', 'LONGITUDE', 'GMTOFF', 'DSTOFF', 'TIMEZONE', 'CC', 'REGION', 'LAST_CHANGED', 'LEID', 'EUID', 'NOTES', 'TAGS'];

export type Person = { email: string; tags: string[]; cooks: string[]; country: string; raffle: boolean; kind: 'subscribed' | 'unsubscribed' | 'nonsubscribed' | 'cleaned'; optin: number | null; confirm: number | null; row: unknown[] };
export const sizes = { subscribed: 7_400, unsubscribed: 1_050, nonsubscribed: 380, cleaned: 182 };

/** `scale` 0.1 gives the same company at a tenth of the size, for a quick look. */
export function people(scale = 1) {
  const next = random(20261222), pick = <T>(list: T[]) => list[Math.floor(next() * list.length)], all: Person[] = [];
  let n = 0;
  for (const kind of ['subscribed', 'unsubscribed', 'nonsubscribed', 'cleaned'] as const) for (let index = 0; index < Math.round(sizes[kind] * scale); index++) {
    n++;
    const given = pick(first), family = pick(last), joined = asOf - Math.floor((20 + next() * 1_900) * day);
    // Three origins, as in real accounts: the double opt-in form since 2023, the older single opt-in
    // form, and 800 people carried over from the old till in 2021, for whom Mailchimp holds no signup time.
    const origin = kind !== 'subscribed' ? 'form' : index < 4_900 * scale ? 'double' : index < 6_600 * scale ? 'form' : 'till';
    // 240 of the till people only put a card in a Christmas raffle box. Nobody knows what the card said.
    const raffle = origin === 'till' && index >= 7_160 * scale;
    const local = `${['reader', 'kitchen', 'home', 'post'][n % 4]}.${n}${n % 97 === 0 ? '+letter' : ''}`;
    const email = `${n % 53 === 0 ? local.toUpperCase() : local}@${pick(['example.com', 'example.net', 'example.org', 'mail.example.test'])}`;
    const country = next() < 0.86 ? 'AU' : next() < 0.75 ? 'NZ' : next() < 0.4 ? '' : pick(['US', 'JP', 'GB']);
    const mine = tags.filter((_tag, at) => next() < [0.04, 0.11, 0.015, 0.2, 0.01][at]);
    if (raffle) mine.push('Xmas raffle 2021');
    const cooking = cooks.filter(() => next() < 0.3), near = classes.filter(() => next() < 0.12);
    const optin = origin === 'till' ? null : joined, confirm = origin === 'double' ? joined + 240_000 : null;
    const note = n % 211 === 0 ? 'Rang about the "large" kettle,\nTomas to call back' : n % 317 === 0 ? 'allergic to walnuts' : '';
    const zone = country === 'NZ' ? ['12', '13', 'Pacific/Auckland'] : country === 'AU' ? ['10', '11', 'Australia/Hobart'] : ['', '', ''];
    const birthday = next() < 0.2 ? `${String(1 + Math.floor(next() * 12)).padStart(2, '0')}/${String(1 + Math.floor(next() * 28)).padStart(2, '0')}` : '';
    // Typed however people type them; every 400th is a couple sharing one number.
    const phone = n % 400 < 2 && n > 2 ? `+6140000${String(1000 + Math.floor(n / 400)).padStart(4, '0')}` : n % 9 === 0 ? `0400 000 ${String(n % 1000).padStart(3, '0')}` : '';
    const row = [email, given, family, next() < 0.1 ? '4 Quay St  Hobart  TAS  7000  AU' : '', phone, birthday,
      next() < 0.3 ? String(7000 + Math.floor(next() * 300)) : '', '', cooking.join(', '), near.join(', '),
      1 + Math.floor(next() * 5), optin ? stamp(optin) : '', optin ? `192.0.2.${n % 250}` : '', confirm ? stamp(confirm) : '', confirm ? `192.0.2.${n % 250}` : '',
      '', '', ...zone, country, '', stamp(Math.min(asOf, joined + Math.floor(next() * 200 * day))), 41_000_000 + n, (0xabc000 + n).toString(16),
      note, mine.map(tag => `"${tag}"`).join(',')]; // TAGS quoting: assumed
    all.push({ email, tags: mine, cooks: cooking, country, raffle, kind, optin, confirm, row });
  }
  return all;
}

const reasons = ['NORMAL', 'INAPPROPRIATE', 'SPAM', 'OTHER'];
/** Extra columns on the unsubscribed and cleaned files: assumed. */
function audienceFile(kind: Person['kind'], everyone: Person[], extra: Person[] = []) {
  const chosen = [...everyone.filter(person => person.kind === kind), ...extra];
  const header = kind === 'unsubscribed' ? ['UNSUB_TIME', 'UNSUB_CAMPAIGN_TITLE', 'UNSUB_CAMPAIGN_ID', 'UNSUB_REASON', 'UNSUB_REASON_OTHER']
    : kind === 'cleaned' ? ['CLEAN_TIME', 'CLEAN_CAMPAIGN_TITLE', 'CLEAN_CAMPAIGN_ID'] : [];
  return csv([[...mergeColumns, ...systemColumns, ...header], ...chosen.map((person, index) => {
    const when = stamp(asOf - (index % 700) * day);
    return [...person.row, ...(kind === 'unsubscribed' ? [when, 'Weekly letter', 'a1b2c3', reasons[index % 4], index % 4 === 3 ? 'moved, thanks!' : '']
      : kind === 'cleaned' ? [when, 'Weekly letter', 'a1b2c3'] : [])];
  })]);
}

export type Campaign = { id: string; title: string; subject: string; sent: number; delivered: number; opens: number; clicks: number; unsubs: number };
export function campaigns(): Campaign[] {
  const next = random(77), list: Campaign[] = [];
  for (let week = 1; week <= 104; week++) {
    // Every Thursday at 10:00 in Hobart, which daylight saving moves in UTC.
    const at = Date.UTC(2026, 11, 16, 23) - week * 7 * day, month = new Date(at).getUTCMonth(), delivered = 7_390 - week * 22 - Math.floor(next() * 40);
    const christmas = week === 54, opens = Math.floor(delivered * (0.31 + next() * 0.09)), clicks = christmas ? 611 : Math.floor(delivered * (0.02 + next() * 0.025));
    list.push({ id: `c${(9_000_000 + week * 7_919).toString(36)}`, title: christmas ? 'Gift guide 2025' : `Weekly letter ${105 - week}`,
      subject: christmas ? 'Twelve presents for people who cook 🎁' : ['Quince time', 'Stock, slowly', 'What to do with 3 kg of plums', "Tomas's bread notes", 'Sharp knives, cool heads'][week % 5] + (month === 11 ? ' (and Christmas hours)' : ''),
      sent: at, delivered, opens, clicks, unsubs: 2 + Math.floor(next() * 14) });
  }
  return list;
}
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** The emails CSV shows account-local times without a zone: assumed. */
const listed = (at: number) => {
  const local = new Date(at + 11 * 3_600_000), hour = local.getUTCHours();
  return `${months[local.getUTCMonth()]} ${String(local.getUTCDate()).padStart(2, '0')}, ${local.getUTCFullYear()} ${String(hour % 12 || 12).padStart(2, '0')}:00 ${hour < 12 ? 'am' : 'pm'}`;
};
const percent = (part: number, whole: number) => `${(100 * part / whole).toFixed(2)}%`;
function emailsCsv(list: Campaign[]) {
  const header = ['Title', 'Subject', 'List', 'Send Date', 'Send Weekday', 'Total Recipients', 'Successful Deliveries', 'Soft Bounces', 'Hard Bounces', 'Total Bounces', 'Times Forwarded', 'Forwarded Opens',
    'Unique Opens', 'Open Rate', 'Total Opens', 'Unique Clicks', 'Click Rate', 'Total Clicks', 'Unsubscribes', 'Abuse Complaints', 'Times Liked on Facebook', 'Folder Id', 'Unique Id', 'Total Orders', 'Total Gross Sales', 'Total Revenue'];
  return csv([header, ...list.map(item => [item.title, item.subject, audienceName, listed(item.sent), 'Thursday', item.delivered + 9, item.delivered, 6, 3, 9, 0, 0,
    item.opens, percent(item.opens, item.delivered), Math.floor(item.opens * 1.7), item.clicks, percent(item.clicks, item.delivered), Math.floor(item.clicks * 1.4), item.unsubs, item.unsubs % 7 === 0 ? 1 : 0, 0, '', item.id, 0, 0, 0])]);
}
/** The shape of a drag-and-drop Mailchimp email: tables, a long style block, a preview span and merge tags. */
const letter = (item: { title: string; subject: string }, words: string) => `<!doctype html><html><head><title>*|MC:SUBJECT|*</title><style>${Array.from({ length: 260 }, (_, n) => `.mcnTextContent${n}{color:#202020;font-family:Georgia;padding-top:${n % 18}px;line-height:150%}`).join('\n')}</style></head>
<body><span class="mcnPreviewText" style="display:none">${item.title}</span><table width="100%"><tr><td class="mcnTextContent"><h1>${item.subject}</h1><p>Hello *|FNAME|*,</p>${words}
<p><a href="https://shop.example.test/letters">See the shop</a></p><p><a href="*|UNSUB|*">unsubscribe from this list</a> · *|LIST:ADDRESS|*</p></td></tr></table></body></html>`;
const templates = [
  ['Weekly letter', letter({ title: 'Weekly letter', subject: 'This week' }, '<h2>From the bench</h2><p>…</p><h2>On the stove</h2><p>…</p><h2>Classes with places left</h2><ul><li>…</li></ul>')],
  ['Class announcement', letter({ title: 'Class announcement', subject: 'New class' }, '<p>When, where, how much and what to bring.</p>')],
  ['Gift guide', letter({ title: 'Gift guide', subject: 'Twelve presents' }, '<ol><li>…</li></ol>')],
  ['OLD newsletter 2022 (copy 03)', '<html><head><style>.x{color:red}</style></head><body></body></html>'],
] as const;
export const welcome = [
  { after: 0, subject: 'Welcome to Larch & Kettle', words: 'Thank you for joining. We write once a week, on Thursday.' },
  { after: 3, subject: 'How we choose a knife', words: 'Three questions we ask before we sell anyone a knife.' },
  { after: 7, subject: 'Come and cook with us', words: 'The next classes in Hobart, Launceston and online.' },
];
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** What each step of the move hands over. `delta` is the second audience export, taken five days later. */
export function exports(scale = 1) {
  const everyone = people(scale), sent = campaigns(), folder = `audiences/${audienceName}`;
  const file = (kind: Person['kind'], more?: Person[]) => audienceFile(kind, everyone, more);
  const names: Record<Person['kind'], string> = { subscribed: 'subscribed_email_audience_export_5d1e0c.csv', unsubscribed: 'unsubscribed_email_audience_export_5d1e0c.csv',
    nonsubscribed: 'nonsubscribed_email_audience_export_5d1e0c.csv', cleaned: 'cleaned_email_audience_export_5d1e0c.csv' }; // names: assumed
  const kinds = Object.keys(names) as Person['kind'][];
  const audience = Object.fromEntries(kinds.map(kind => [names[kind], file(kind)]));
  const content: ZipEntry[] = [{ name: 'emails/campaigns.csv', data: emailsCsv(sent) },
    ...sent.flatMap(item => { const words = `<p>${`${item.title}. Notes from the bench, a recipe and the classes with places left. `.repeat(8)}</p>`;
      return [{ name: `emails/campaigns_content/${item.id}.html`, data: letter(item, words) }, { name: `emails/campaigns_content/${item.id}.txt`, data: `${item.subject}\n\nHello *|FNAME|*,\n${item.title}` }]; }),
    ...templates.map(([name, data]) => ({ name: `templates/${name}.html`, data })), { name: 'gallery/kettle.png', data: png },
    { name: 'events/events.csv', data: csv([['Email Address', 'Event Name', 'Timestamp'], ['reader.4@example.com', 'class_booked', stamp(asOf - 9 * day)]]) },
    { name: 'reports/aggregate_activity/activity.csv', data: csv([['campaign_id', 'opens', 'clicks', 'unsubscribes'], ...sent.map(item => [item.id, item.opens, item.clicks, item.unsubs])]) }];
  const account = [...kinds.map(kind => ({ name: `${folder}/${names[kind]}`, data: audience[names[kind]] })), ...content];
  const subscribed = everyone.filter(person => person.kind === 'subscribed'), next = random(5);
  const granular = [['campaign_id', 'email', 'action', 'timestamp', 'url'], ...sent.flatMap(item => Array.from({ length: item.opens + item.clicks }, (_, index) => [item.id, subscribed[Math.floor(next() * subscribed.length)].email.toLowerCase(),
    index < item.opens ? 'open' : 'click', stamp(item.sent + Math.floor(next() * 2 * day)), index < item.opens ? '' : 'https://shop.example.test/letters']))];
  // The five days after the export: 14 signups on the old form, 9 unsubscribes and 2 bounces on Mailchimp's last sends.
  const late = asOf + 5 * day, joined: Person[] = Array.from({ length: 14 }, (_, index) => { const email = `late.${index + 1}@example.com`, at = asOf + (index + 1) * 7 * 3_600_000, row = [...subscribed[index].row];
    row[0] = email; row[11] = stamp(at); row[13] = stamp(at + 180_000); row[20] = 'AU'; row[22] = stamp(at + 180_000); row[23] = 42_000_000 + index; row[25] = ''; row[26] = '';
    return { ...subscribed[index], email, tags: [], raffle: false, optin: at, confirm: at + 180_000, row }; });
  const left = subscribed.slice(100, 109), bounced = subscribed.slice(200, 202), gone = new Set([...left, ...bounced]);
  const delta = { [names.subscribed]: audienceFile('subscribed', everyone.filter(person => !gone.has(person)), joined), [names.unsubscribed]: file('unsubscribed', left), [names.cleaned]: file('cleaned', bounced), [names.nonsubscribed]: file('nonsubscribed') };
  return { everyone, sent, names, audience, delta, late, joined, left, bounced,
    /** Audience → tag "Xmas raffle 2021" → Export: Mailchimp's own export of one tag. */
    raffle: csv([[...mergeColumns, ...systemColumns], ...everyone.filter(person => person.raffle).map(person => person.row)]),
    /** Manage my data with every box ticked, with reports left out, and with only emails and templates ticked. */
    full: () => zip([...account, { name: 'reports/granular_activity/opens_and_clicks.csv', data: csv(granular) }]),
    withoutReports: () => zip(account), contentOnly: () => zip(content),
    /** The same letters exported again later, each with one more click. */
    laterContent: () => zip([{ name: 'emails/campaigns.csv', data: emailsCsv(sent.map(item => ({ ...item, clicks: item.clicks + 1 }))) }, ...content.slice(1)]) };
}

/** Write the files somewhere to look at: MAILCHIMP_FILES=/some/folder on the rehearsal. */
export async function writeExports(directory: string) {
  const files = exports(), out: Record<string, string | Uint8Array> = { 'account-export.zip': files.full(), 'account-export-emails-templates.zip': files.contentOnly(), 'tag-xmas-raffle-2021.csv': files.raffle };
  for (const [name, data] of Object.entries(files.audience)) out[`audience/${name}`] = data;
  for (const [name, data] of Object.entries(files.delta)) out[`audience-five-days-later/${name}`] = data;
  for (const [name, data] of Object.entries(out)) { await mkdir(dirname(join(directory, name)), { recursive: true }); await writeFile(join(directory, name), data); }
}
