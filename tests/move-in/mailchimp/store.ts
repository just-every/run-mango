import { providerEdge } from '../../go-live/edge';
import { eventSigner } from '../../go-live/sendgrid-events';
import { sender as sample } from '../../go-live/harness';
import { mailchimpEdge } from '../../go-live/mailchimp-edge';
import { agentInstallation } from '../../campaign-results/agent-installation.mjs';

/** Reading 9,000 people takes longer than the 30 s the shared request helper allows on a small machine. */
const timeout = AbortSignal.timeout.bind(AbortSignal);
AbortSignal.timeout = (ms: number) => timeout(Math.max(ms, 300_000));

export type Answer = { status: number; body: any };
const quiet = Boolean(process.env.QUIET);
export type Entry = { at: number; who: string; what: string; ok: boolean; note: string };

export const sender = { ...sample, displayName: 'Larch & Kettle' };

/** The built Worker on an empty local store, with a trace of every call and who made it. */
export async function open(options: { mailchimp?: ReturnType<typeof mailchimpEdge>; challenge?: boolean } = {}) {
  const edge = await providerEdge(options.mailchimp ? { incumbent: options.mailchimp.handle } : {}), site: any = await agentInstallation(edge, eventSigner(), { handoffsPerMinute: 600, challenge: options.challenge } as any);
  const began = Date.now(), trace: Entry[] = [];
  const seconds = () => Math.round((Date.now() - began) / 100) / 10;
  const note = (who: string, what: string, ok: boolean, detail: unknown) => {
    const text = typeof detail === 'string' ? detail : JSON.stringify(detail) ?? '';
    trace.push({ at: seconds(), who, what, ok, note: text.slice(0, 700) });
    if (!quiet) console.log(`${String(seconds()).padStart(6)}s ${who.padEnd(6)} ${ok ? ' ' : '!'} ${what} ${text.slice(0, process.env.LONG ? 3000 : 420)}`);
  };
  const owner = async (path: string, body?: unknown, show?: (body: any) => unknown): Promise<Answer> => {
    const response = await site.ownerForm(path, body instanceof FormData || body === undefined ? body : JSON.stringify(body));
    const type = response.headers.get('content-type') ?? '', answer = { status: response.status, body: type.includes('json') ? await response.json() : await response.text() };
    note('owner', `POST ${path.replace(/[0-9a-f-]{20,}|[0-9A-Z]{26}/g, ':id')}`, response.ok, response.ok && show ? show(answer.body) : response.ok ? '' : answer.body);
    return answer;
  };
  const read = async (path: string) => { const response = await site.read(path); return { status: response.status, body: (response.headers.get('content-type') ?? '').includes('json') ? await response.json() : await response.text() } as Answer; };
  const agent = async (tool: string, args: object, scope: string, show?: (value: any) => unknown) => {
    const answer = await site.call(tool, args, scope), result = answer.result, value = result?.structuredContent;
    const refused = !value || result.isError;
    note('agent', tool, !refused, refused ? result?.content ?? result ?? answer : show ? show(value) : value);
    return { refused, value, answer };
  };
  await site.api('/api/settings/sender', 'PUT', sender);
  return { edge, site, owner, read, agent, note, trace, seconds, rows: async (sql: string) => (await (await site.database('DB')).prepare(sql).all()).results as any[],
    close: async () => { await site.close(); await edge.close(); } };
}
export type Store = Awaited<ReturnType<typeof open>>;

export const scope = { brandOrLegalSender: sender.displayName, messageCategory: 'newsletter', frequencyDisclosure: 'Weekly', destinationJurisdiction: 'AU, NZ, US, JP, GB', consentText: '', consentVersion: '' };
const yes = { brand: 'yes', category: 'yes', frequency: 'yes', jurisdiction: 'yes', wording: 'yes', notPurchased: 'yes' };
/** The owner's own act: six answers and the source's name, typed. */
export const attest = (sourceKey: string, typedSource: string) => ({ nonce: crypto.randomUUID(), sourceKey, typedSource, answers: yes });

/** Preview, start and finish an import the way the Import page does. */
export async function importCsv(store: Store, files: Array<{ name: string; csv: string; preset: string }>) {
  const attestations = files.filter(file => file.preset === 'mailchimp-subscribed').map(file => attest(`${file.preset}:${file.name}`, `Mailchimp — ${file.name}`));
  const preview = await store.owner('/api/audience/import-preview', { files, consent: scope, ...(attestations.length ? { attestations } : {}) }, body => ({ ...body.counts, evidence: body.evidenceKinds }));
  if (preview.status !== 200) return { preview, steps: 0, job: undefined };
  let job = (await store.owner('/api/audience/imports', { fingerprint: preview.body.fingerprint }, body => `${body.job.state} ${body.job.checkpoint}/${body.job.total}`)).body.job, steps = 1;
  while (['queued', 'applying'].includes(job?.state)) { job = (await store.site.ownerForm(`/api/audience/imports/${job.id}/resume`).then((r: Response) => r.json())).job; steps++; if (steps % 20 === 0) store.note('owner', 'import', true, `${job.checkpoint}/${job.total} after ${steps} requests`); }
  store.note('owner', 'import finished', job?.state === 'completed', `${job?.state} ${job?.checkpoint}/${job?.total} in ${steps} requests`);
  return { preview, steps, job };
}
export const archiveForm = (bytes: Uint8Array, fingerprint?: string) => {
  const form = new FormData(); form.set('archive', new File([bytes as any], 'account-export.zip', { type: 'application/zip' })); form.set('consent', JSON.stringify(scope)); form.set('attestations', '[]');
  if (fingerprint) form.set('fingerprint', fingerprint); return form;
};
export async function importArchive(store: Store, bytes: Uint8Array, previewOnly = false) {
  const preview = await store.owner('/api/audience/archive-preview', archiveForm(bytes), body => body.summary.content);
  if (preview.status !== 200 || previewOnly) return { preview, steps: 0, archive: undefined };
  let archive = (await store.owner('/api/audience/archives', archiveForm(bytes, preview.body.fingerprint), body => body.archive.state)).body.archive, steps = 1;
  while (archive.state === 'applying') { archive = (await store.site.ownerForm(`/api/audience/archives/${archive.id}/continue`).then((r: Response) => r.json())).archive; steps++; }
  store.note('owner', 'archive finished', archive.state === 'applied', `${archive.state} in ${steps} requests`);
  return { preview, steps, archive };
}
export const presetOf = (name: string) => `mailchimp-${name.startsWith('nonsub') ? 'non-subscribed' : name.split('_')[0]}`;
