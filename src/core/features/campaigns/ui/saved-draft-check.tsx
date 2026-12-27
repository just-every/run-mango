import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Modal } from '@/core/app/client/ui/modal';
import type { Revision } from '@/core/app/client/lib/types';
import { authoredBody, htmlToText } from '../authoring-content';
import type { DraftComposition } from './draft-composition';
import { useDraftTime } from './draft-time';

export type SaveProblem = 'uncertain' | 'changed' | 'refused';

function DraftSource({label, text, open}: {label: string; text: string; open?: boolean}) {
  return <details open={open}>
    <summary>{label}</summary>
    <pre tabIndex={0} onKeyDown={event => {
      // Chromium can lose the next jump while the previous scroll is finishing.
      const source = event.currentTarget;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || source.scrollHeight <= source.clientHeight) return;
      if (event.key !== 'Home' && event.key !== 'End') return;
      event.preventDefault();
      source.scrollTop = event.key === 'Home' ? 0 : source.scrollHeight;
    }}>{text}</pre>
  </details>;
}

export function SavedDraftCheck({problem, previous, working, saved, checking, onCheck, onUse}: {
  problem: SaveProblem;
  previous: Revision;
  working: DraftComposition;
  saved?: Revision | null;
  checking: boolean;
  onCheck: () => void;
  onUse: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => { if (problem === 'uncertain') panel.current?.focus(); }, [problem]);
  const format = useDraftTime();
  const separateText = useMemo(() => saved && htmlToText(saved.emailBody) !== saved.emailText, [saved]);
  const replacedText = useMemo(() => saved && previous.emailText !== saved.emailText
    && htmlToText(previous.emailBody) !== previous.emailText, [previous, saved]);
  const differences = saved ? [
    saved.name !== working.name && 'campaign name',
    saved.emailSubject !== working.emailSubject && 'subject',
    saved.preheader !== working.preheader && 'preheader',
    authoredBody(saved.emailBody) !== authoredBody(working.emailBody) && 'body',
  ].filter((field): field is string => Boolean(field)) : [];

  return <section className="panel draft-recovery" ref={panel} tabIndex={-1} aria-labelledby="canonical-read-title">
    <h2 id="canonical-read-title">Check the saved draft</h2>
    {problem === 'uncertain' ? <p className="notice-warning" role="alert">We couldn’t confirm the save. Mango may already have your changes. Keep this tab open and compare before saving again.</p>
      : problem === 'changed' ? <p className="notice-warning">The saved draft changed. Check it before saving again.</p> : null}
    <p>Checking keeps your edits here. The previews further down still show the earlier copy.</p>
    <div className="detail-actions">
      <button className="secondary-action" type="button" onClick={onCheck} disabled={checking}>
        {checking ? 'Checking…' : saved === undefined ? 'Check saved draft' : 'Check again'}
      </button>
      <Link className="text-link" to="/app/campaigns/$id/review" params={{id:previous.campaignId}} target="_blank" rel="noopener">Open saved draft in a new tab</Link>
    </div>
    {saved === null ? <p className="inline-error" role="alert">Couldn’t read this saved revision. Your edits are still here. Check again or open the campaign in a new tab.</p> : null}
    {saved ? <>
      <h3>Saved in Mango</h3>
      <p role="status">Saved <time dateTime={saved.updatedAt} title={saved.updatedAt}>{format(saved.updatedAt)}</time> · Revision ID <bdi>{saved.id}</bdi></p>
      {saved.updatedAt === previous.updatedAt && problem !== 'refused'
        ? <p>The save time hasn’t changed. A delayed save could still arrive. Check again before making another change.</p> : null}
      <p>{differences.length
        ? <>Your edits differ in the <strong>{new Intl.ListFormat('en').format(differences)}</strong>.</>
        : 'The name, subject, preheader and body match your editor.'} Check the plain text separately. A revision ID can stay the same across saves.</p>
      <dl className="checked-draft">
        <dt>Campaign name</dt><dd>{saved.name || '—'}</dd>
        <dt>Email subject</dt><dd>{saved.emailSubject || '—'}</dd>
        <dt>Preheader</dt><dd>{saved.preheader || '—'}</dd>
      </dl>
      <DraftSource label="Saved email body (HTML)" text={saved.emailBody} />
      {separateText ? <p className="notice-warning">This draft has separate plain text. Any save replaces it. Put the words you want to keep in the body first.</p> : null}
      <DraftSource label="Plain text in Mango" text={saved.emailText} open />
      {replacedText ? <>
        <p className="notice-warning">The earlier plain text changed. Copy any wording you still need into the body before you save again.</p>
        <DraftSource label="Earlier plain text from this tab" text={previous.emailText} open />
      </> : null}
      <p>If Mango has everything you need, load this copy without saving again. Otherwise, keep editing below.</p>
      <div className="detail-actions">
        <button type="button" className="secondary-action" onClick={() => setConfirming(true)}>Use saved draft</button>
        <button type="button" className="text-link" onClick={() => document.getElementById('campaign-composer')?.focus()}>Go to my edits</button>
      </div>
      <Modal open={confirming} onClose={() => setConfirming(false)} title="Replace your edits?"
        description="This loads the copy you just checked. You’ll lose any other edits and earlier plain text in this tab. Copy out any wording you need first.">
        <div className="detail-actions">
          <button type="button" className="secondary-action" onClick={() => setConfirming(false)}>Keep editing</button>
          <button type="button" className="danger-action--line" onClick={onUse}>Replace edits with saved draft</button>
        </div>
      </Modal>
    </> : null}
  </section>;
}
