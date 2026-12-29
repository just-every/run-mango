import {EmailBlockEditor} from './email-block-editor';
import { Field } from '@/core/app/client/ui/validation-form';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { MessageLinkTool } from './message-link-tool';
import { requiresHtmlEditing } from '../email-presentation';
import { authoredBody, derivedTextLayout, htmlToText } from '../authoring-content';
import { authoredEditorHtml, editorHtml } from './editor-html';
import { InsertImage } from '@/core/features/campaign-assets/ui/insert-image';
import { useDemoOrigin } from '@/core/app/client/lib/demo-origin';

export function RichEmailEditor({value, onChange, busy, designImport, campaignId, savedEmailBody, savedEmailText}: {
  campaignId?: string; value: string; busy: boolean; onChange: (value: string) => void; designImport?: ReactNode;
  savedEmailBody: string; savedEmailText: string;
}) {
  const [mode,setMode] = useState<'rich'|'html'|'blocks'>('rich');
  const editor = useRef<HTMLDivElement>(null), caret = useRef<number>(undefined);
  const plainHint = useId();
  const demoOrigin = useDemoOrigin();
  const body = authoredBody(value);
  // Body edits only change the working HTML. The stored plain part stays
  // separate until save, even when the editor's wording now matches it.
  const separateText = useMemo(() => !derivedTextLayout(savedEmailBody, savedEmailText), [savedEmailBody, savedEmailText]);
  const htmlOnly = requiresHtmlEditing(body);
  const htmlMode = mode==='html' || htmlOnly;
  useEffect(() => { if (editor.current && authoredEditorHtml(editor.current) !== body) editor.current.innerHTML = editorHtml(body, demoOrigin); }, [body,mode,demoOrigin]);
  const paste = (event: React.ClipboardEvent<HTMLDivElement>) => {
    event.preventDefault();
    const html=event.clipboardData.getData('text/html');
    if (requiresHtmlEditing(html)) {setMode('html');onChange(body+html);return;}
    if(html) document.execCommand('insertHTML',false,editorHtml(html,demoOrigin));
    else document.execCommand('insertText',false,event.clipboardData.getData('text/plain'));
    if(editor.current)onChange(authoredEditorHtml(editor.current));
  };
  // At the HTML cursor, or at the end when the cursor is unknown or sits inside a tag.
  const insertHtml = (html: string) => {
    let at = Math.min(caret.current ?? body.length, body.length);
    const before = body.slice(0, at);
    if (before.lastIndexOf('<') > before.lastIndexOf('>')) at = body.length;
    caret.current = at + html.length;
    onChange(body.slice(0, at) + html + body.slice(at));
  };
  const format = (command:string) => { editor.current?.focus(); document.execCommand(command); if (editor.current) onChange(authoredEditorHtml(editor.current)); };
  // Blurring an empty body can insert a validation summary above the editor.
  // Move focus on click so the button doesn't move out from under the pointer.
  const chooseMode = (next: typeof mode) => ({
    onMouseDown: (event: React.MouseEvent<HTMLButtonElement>) => { if (event.button === 0) event.preventDefault(); },
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
      event.currentTarget.focus({preventScroll: true});
      setMode(next);
    },
  });
  return <fieldset className="composition-fieldset rich-email-fieldset"><legend>Email body (required for approval)</legend>
    {separateText ? <p className="notice-note">
      This draft has separate plain text. Mango will ask before replacing it. <a href="#saved-plain-text" onClick={event => {
        // A hash navigation would trigger the unsaved-changes guard.
        event.preventDefault();
        document.getElementById('saved-plain-text')?.focus();
      }}>Compare the saved plain text</a> and put any wording you want to keep in the body first.
    </p> : null}
    <div className="detail-actions editor-mode">
      <button type="button" className="secondary-action" disabled={htmlOnly} aria-pressed={mode!=='blocks'&&!htmlMode} {...chooseMode('rich')}>Rich text</button>
      <button type="button" className="secondary-action" aria-pressed={mode!=='blocks'&&htmlMode} {...chooseMode('html')}>HTML mode</button>
    </div>
    <button type="button" className="secondary-action" disabled={busy} aria-pressed={mode==='blocks'} {...chooseMode('blocks')}>Block builder</button>
    {designImport}
    {htmlOnly&&mode!=='blocks'?<p className="muted-copy">This email contains images or styling. Edit its HTML to keep that markup exactly, without loading remote images.</p>:null}
    {mode==='blocks'?<EmailBlockEditor campaignId={campaignId} value={body} onChange={onChange} busy={busy}/>:htmlMode ? <>
      <div className="detail-actions"><InsertImage disabled={busy} onInsert={insertHtml} /></div>
      <label>HTML email body<Field name="emailBody" label="Email body" required advisory validate={() => htmlToText(body).trim() ? undefined : "Write the email body."}><textarea aria-label="Email body" value={body} onChange={event=>onChange(event.target.value)} onSelect={event=>{caret.current=event.currentTarget.selectionEnd;}} rows={9}/></Field></label>
    </> : <>
      <div className="detail-actions rich-email-toolbar" aria-label="Text formatting">{[['bold','Bold'],['italic','Italic'],['insertUnorderedList','Bullet list']].map(([command,label])=><button key={command} type="button" className="secondary-action" onMouseDown={event=>event.preventDefault()} onClick={()=>format(command)}>{label}</button>)}</div>
      <Field name="emailBody" label="Email body" advisory validate={() => htmlToText(body).trim() ? undefined : "Write the email body."}><div ref={editor} contentEditable={!busy} aria-disabled={busy} suppressContentEditableWarning role="textbox" aria-label="Email body" aria-required="true" aria-multiline="true" className="rich-email-editor" onPaste={paste} onDrop={event=>event.preventDefault()} onClick={event=>{if ((event.target as Element).closest('a')) event.preventDefault();}} onInput={event=>onChange(authoredEditorHtml(event.currentTarget))} /></Field>
    </>}
    <p className="muted-copy">Personalise with <code>{'{{displayName | fallback: there}}'}</code>. Every token needs fallback text; other property names use their saved fallback.</p>
    <MessageLinkTool disabled={busy} onInsert={html => onChange(body + html)} />
    <p className="muted-copy">Unsubscribe and your postal address are added automatically when saved. Plain text is generated with the same destination links.</p>
    <label>Plain-text email
      <span className="muted-copy" id={plainHint}>Working copy. This read-only text follows the body as you edit. It shows the wording before names are filled in.</span>
      <textarea aria-label="Plain-text email" aria-describedby={plainHint} readOnly value={htmlToText(body)} rows={5}/>
    </label>
  </fieldset>;
}
