import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Modal } from '@/core/app/client/ui/modal';
import type { Revision } from '@/core/app/client/lib/types';
import { authoredBody, derivedTextLayout, htmlToText } from '../authoring-content';
import { toDraftComposition, type DraftComposition } from './draft-composition';
import type { BlockChoice } from './draft-placement';
import { proposedPlainText, type DraftReview } from './draft-review';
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

function Wording({draft, saved = false, text}: {draft: DraftComposition; saved?: boolean; text: string}) {
  const body = saved ? draft.emailBody : authoredBody(draft.emailBody);
  return <>
    <dl className="checked-draft">
      <dt>Campaign name</dt><dd>{draft.name || '—'}</dd>
      <dt>Email subject</dt><dd>{draft.emailSubject || '—'}</dd>
      <dt>Preheader</dt><dd>{draft.preheader || '—'}</dd>
    </dl>
    <DraftSource label={saved ? 'Saved email body (HTML)' : 'Your email body (HTML)'} text={body} />
    <DraftSource label={saved ? 'Plain text in Mango' : 'Plain text from your body'} text={text} open />
  </>;
}

export type EarlierCopy = {number: number; draft: DraftComposition};

function EarlierWording({draft}: {draft: DraftComposition}) {
  const text = useMemo(() => proposedPlainText(draft.emailBody, draft.links) ?? htmlToText(draft.emailBody), [draft]);
  return <>
    <Wording draft={draft} text={text} />
    {text !== draft.emailText
      ? <DraftSource label="Earlier plain text from this tab" text={draft.emailText} open /> : null}
  </>;
}

export function EarlierEdits({copies, onDismiss}: {copies: EarlierCopy[]; onDismiss: (copy: EarlierCopy) => void}) {
  return <section className="panel draft-recovery" aria-label="Earlier edits from this tab">
    <h2>Earlier edits from this tab</h2>
    <p>Copy the words you want into Edit draft. Another comparison or block insert keeps these copies here.
      Saving the full draft or leaving this page clears them all.</p>
    <div className="draft-comparison">
      {copies.map(copy => <section key={copy.number}>
        <h3>Copy {copy.number}</h3>
        <EarlierWording draft={copy.draft} />
        <button type="button" className="text-link" onClick={() => onDismiss(copy)}>
          {copies.length === 1 ? 'Dismiss earlier edits' : `Dismiss copy ${copy.number}`}
        </button>
      </section>)}
    </div>
  </section>;
}

export function ReplacePlainText({previous, next, onCancel, onConfirm}: {
  previous: string; next: string; onCancel: () => void; onConfirm: () => void;
}) {
  return <Modal open onClose={onCancel} title="Replace separate plain text?"
    description="Saving generates plain text from the email body, even for a subject change. Check both greetings, including the fallback for a missing name.">
    <div className="draft-recovery">
      <DraftSource label="Saved plain text" text={previous} open />
      <DraftSource label="Plain text after saving" text={next} open />
      <p>To keep the saved wording, choose Keep editing and put it in the body first.</p>
      <div className="detail-actions">
        <button type="button" className="secondary-action" onClick={onCancel}>Keep editing</button>
        <button type="button" className="danger-action--line" onClick={onConfirm}>Replace plain text and save</button>
      </div>
    </div>
  </Modal>;
}

function settings({name, emailSubject, preheader, emailBody, emailText, ...other}: DraftComposition) {
  return JSON.stringify(other);
}

export function SavedDraftCheck({problem, previous, working, saved, checking, block, keepOtherEdits, onCheck, onUse, onKeep}: {
  problem: SaveProblem;
  block?: BlockChoice;
  keepOtherEdits?: boolean;
  previous: Revision;
  working: DraftComposition;
  saved?: DraftReview | null;
  checking: boolean;
  onCheck: () => void;
  onUse: () => void;
  onKeep?: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (problem !== 'refused' || saved !== undefined) panel.current?.focus();
  }, [problem, saved]);
  const format = useDraftTime();
  const copy = saved && toDraftComposition(saved.revision, saved.links, saved.steps);
  const copies = block && saved?.revision.reusableBlockIds?.filter(id => id === block.id).length;
  const before = block && previous.reusableBlockIds?.filter(id => id === block.id).length;
  const workingText = useMemo(() => saved ? proposedPlainText(working.emailBody, working.links) ?? htmlToText(working.emailBody) : '',
    [saved, working.emailBody, working.links]);
  const separateText = useMemo(() => saved && !derivedTextLayout(saved.revision.emailBody, saved.revision.emailText), [saved]);
  const replacedText = useMemo(() => saved && previous.emailText !== saved.revision.emailText
    && !derivedTextLayout(previous.emailBody, previous.emailText), [previous, saved]);
  const differences = copy ? [
    copy.name !== working.name && 'campaign name',
    copy.emailSubject !== working.emailSubject && 'subject',
    copy.preheader !== working.preheader && 'preheader',
    authoredBody(copy.emailBody) !== authoredBody(working.emailBody) && 'body',
    copy.emailText !== workingText && 'plain text',
    settings(copy) !== settings(working) && 'other draft settings',
  ].filter((field): field is string => Boolean(field)) : [];

  return <section className="panel draft-recovery" ref={panel} tabIndex={-1} aria-labelledby="canonical-read-title">
    <h2 id="canonical-read-title">Check the saved draft</h2>
    {problem === 'uncertain' ? <p className="notice-warning" role="alert">{block
      ? 'We couldn’t confirm the insert. The block may already be linked. Keep this tab open and check the saved draft.'
      : 'We couldn’t confirm the save. Mango may already have your changes. Keep this tab open and compare before saving again.'}</p>
      : problem === 'changed' ? <p className="notice-warning" role="alert">The saved draft changed. Your edits are still here. Compare the words before continuing.</p> : null}
    {block && !saved ? <p>Compare the wording and the number of linked copies of “{block.name}” before inserting again.</p> : null}
    <p>Checking keeps your edits here. The previews further down still show the earlier copy.</p>
    <div className="detail-actions">
      <button className="secondary-action" type="button" onClick={onCheck} disabled={checking}>
        {checking ? 'Checking…' : saved === undefined ? 'Check saved draft' : 'Check again'}
      </button>
      <Link className="text-link" to="/app/campaigns/$id/review" params={{id:previous.campaignId}} target="_blank" rel="noopener">Open saved draft in a new tab</Link>
    </div>
    {saved === null ? <p className="inline-error" role="alert">Couldn’t read this saved revision. Your edits are still here. Check again or open the campaign in a new tab.</p> : null}
    {saved && copy ? <>
      <p role="status">Saved <time dateTime={saved.revision.updatedAt} title={saved.revision.updatedAt}>{format(saved.revision.updatedAt)}</time> · Revision ID <bdi>{saved.revision.id}</bdi></p>
      {block && copies !== undefined ? <p role="status">This saved draft has <strong>{copies} linked {copies === 1 ? 'copy' : 'copies'} of “{block.name}”</strong>.
        {before !== undefined && <> Your earlier draft had {before}.</>}
        {copies > 0 && ' Inserting again adds another copy.'}</p> : null}
      {saved.revision.updatedAt === previous.updatedAt && problem !== 'refused'
        ? <p>The save time hasn’t changed. A delayed save could still arrive.</p> : null}
      <p>{differences.length ? <>The copies differ in the <strong>{new Intl.ListFormat('en').format(differences)}</strong>.</>
        : 'The saved wording matches your edits.'} A revision ID can stay the same across saves.</p>
      <div className="draft-comparison">
        <section>
          <h3>Saved in Mango</h3>
          <Wording draft={copy} saved text={copy.emailText} />
          {separateText ? <p className="notice-warning">The saved plain text differs from the body. Check both greetings before saving.</p> : null}
        </section>
        <section>
          <h3>Your edits in this tab</h3>
          <Wording draft={working} text={workingText} />
          {replacedText ? <DraftSource label="Earlier plain text from this tab" text={previous.emailText} open /> : null}
        </section>
      </div>
      <p>{keepOtherEdits ? 'Use the saved draft to load its body and links. Your other edits will stay in the editor.' : 'Use the saved draft to start from Mango’s copy.'} You can copy your earlier wording into it. No changes are saved by this choice.</p>
      <div className="detail-actions">
        <button type="button" className="secondary-action" disabled={checking} onClick={() => setConfirming(true)}>Use saved draft</button>
        {onKeep ? <button type="button" className="secondary-action" disabled={checking} onClick={onKeep}>Continue with my edits</button> : null}
        <button type="button" className="text-link" onClick={() => document.getElementById('campaign-composer')?.focus()}>Go to my edits</button>
      </div>
      <Modal open={confirming} onClose={() => setConfirming(false)} title="Replace your edits?"
        description={keepOtherEdits ? 'Mango will check again before loading the saved body and links. Your other edits will stay in the editor. This tab keeps your current wording alongside earlier copies.'
          : 'Mango will check again before loading this draft. This tab keeps your current wording alongside earlier copies. Copy any other settings you need first.'}>
        <div className="detail-actions">
          <button type="button" className="secondary-action" onClick={() => setConfirming(false)}>Keep editing</button>
          <button type="button" className="danger-action--line" onClick={() => {setConfirming(false); onUse();}}>Replace edits with saved draft</button>
        </div>
      </Modal>
    </> : null}
  </section>;
}
