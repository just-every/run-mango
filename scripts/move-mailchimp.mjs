import { readFile } from 'node:fs/promises';
import { readPrivateFile } from '@runeditrun/rer/private-files';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export async function moveMailchimp({ origin, cookie, archive, consent, attestations, apply = false }) {
  const url = new URL(origin);
  if (url.href !== url.origin + '/' || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Error('Supply the Mango HTTPS origin or a loopback HTTP origin.');
  }
  if (typeof cookie !== 'string' || !cookie.trim()) throw new Error('A native Mango session cookie is required.');
  const signal = AbortSignal.timeout(300_000);
  const base = '/api/audience';
  const request = async (path, body) => {
    const response = await fetch(url.origin + path, {
      method: 'POST', headers: { Cookie: cookie, Origin: url.origin, Accept: 'application/json' }, body, signal, redirect: 'error',
    });
    if (!response.ok) {
      const problem = await response.json().catch(() => ({}));
      throw new Error(`${path}: HTTP ${response.status} (${problem.code ?? problem.error ?? 'request failed'})`);
    }
    return response.json();
  };
  const upload = fingerprint => {
    const body = new FormData();
    body.set('archive', archive);
    body.set('consent', JSON.stringify(consent));
    body.set('attestations', JSON.stringify(attestations));
    if (fingerprint) body.set('fingerprint', fingerprint);
    return body;
  };

  const started = performance.now();
  const preview = await request(base + '/archive-preview', upload());
  const previewMs = Math.round(performance.now() - started);
  if (!apply) return { preview, previewMs };

  const result = await request(base + '/archives', upload(preview.fingerprint));
  let current = result.archive;
  const archivePath = base + '/archives/' + encodeURIComponent(current.id);
  let continuationRequests = 0;
  while (current.state === 'applying') {
    current = (await request(archivePath + '/continue')).archive;
    continuationRequests++;
  }
  if (current.state !== 'applied') throw new Error(`Archive ${current.id} is ${current.state}. Check Archive imports before retrying.`);
  return { preview, previewMs, archive: current, repeated: result.repeated, continuationRequests,
    applyMs: Math.round(performance.now() - started - previewMs), reportPath: archivePath + '/report' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({ options: { connection: { type: 'string' }, archive: { type: 'string' }, evidence: { type: 'string' }, apply: { type: 'boolean' } } });
    if (!values.connection || !values.archive || !values.evidence) {
      throw new Error('Usage: node scripts/move-mailchimp.mjs --connection SESSION.json --archive MAILCHIMP.zip --evidence CONSENT.json [--apply]');
    }
    const [connection, bytes, evidence] = await Promise.all([
      readPrivateFile(values.connection).then(JSON.parse), readFile(values.archive), readFile(values.evidence, 'utf8').then(JSON.parse),
    ]);
    const { preview, archive, ...timing } = await moveMailchimp({ origin: connection.origin, cookie: connection.cookie,
      archive: new File([bytes], basename(values.archive), { type: 'application/zip' }),
      consent: evidence.consent, attestations: evidence.attestations, apply: values.apply });
    const { audience, content, engagement, kept, rawCsvCounts, attestationSources } = (archive ?? preview).summary;
    console.log(JSON.stringify({ ...timing, archiveId: archive?.id ?? preview.alreadyImported?.id,
      audience: audience.map(({ path, status, rows, created, updated, duplicatesWithin, duplicatesAcross, rejected, skipped, outcomes, reasons }) =>
        ({ path, status, rows, created, updated, duplicatesWithin, duplicatesAcross, rejected, skipped, outcomes, reasons })),
      content: content.map(({ path, kind, rows, created, duplicates, rejected, skipped }) => ({ path, kind, rows, created, duplicates, rejected, skipped })),
      attestationSources: attestationSources?.map(({ sourceKey, sourceName, accepted, reason }) => ({ sourceKey, sourceName, accepted, reason })),
      engagement, kept, rawCsvCounts }, null, 2));
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'A JSON input could not be read.' : error.message);
    process.exitCode = 1;
  }
}
