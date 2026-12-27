import { allowedEmailAttribute, emailTags, escapeHtml } from '../email-html-policy';
import { protectAuthoringTokens } from '../authoring-tokens';

export function authoredHtmlTemplate(html: string) {
  const tokens = protectAuthoringTokens(html);
  const template = document.createElement('template');
  template.innerHTML = tokens.restore(tokens.html, escapeHtml);
  return template;
}
/** Editor retains allowed authored structure and hrefs; unsafe input remains visible in HTML mode.
 * `demoOrigin` keeps a demo's links to its own pages (demo-links.ts). */
export function editorHtml(html: string, demoOrigin?: string) {
  const tokens = protectAuthoringTokens(html);
  const template = document.createElement('template'); template.innerHTML = tokens.html;
  const clean = (root: DocumentFragment | Element) => {
    for (const element of [...root.children]) {
      if (!emailTags.has(element.localName) || element.namespaceURI !== 'http://www.w3.org/1999/xhtml') { element.remove(); continue; }
      for (const attribute of [...element.attributes]) {
        // DOM attributes are entity-decoded, as the policy reads them.
        const value = tokens.restore(attribute.value);
        if (!allowedEmailAttribute(element.localName, attribute.name, value, undefined, demoOrigin)) element.removeAttribute(attribute.name);
      }
      clean(element);
    }
  };
  clean(template.content); return tokens.restore(template.innerHTML, escapeHtml);
}

// Enter in a new contenteditable leaves the first line outside the following
// <div> or list. Plain text breaks at the end of a block, so give that loose
// line its own block on the copy. Leave the live selection and undo stack alone.
function preserveRichLines(copy: HTMLDivElement) {
  for (const block of copy.querySelectorAll('div, p, ul, ol')) {
    let start: Node = block;
    while (start.previousSibling) {
      const node = start.previousSibling;
      if (node.nodeType !== Node.TEXT_NODE && !(node instanceof Element && node.matches('a, b, em, i, s, span, strong, u'))) break;
      start = node;
    }
    if (start === block) continue;
    const line = document.createRange();
    line.setStartBefore(start);
    line.setEndBefore(block);
    if (line.toString().trim()) line.surroundContents(document.createElement('div'));
  }
}

/** Serialize tokens from semantic DOM text, while leaving the surrounding HTML escaped.
 * A toolbar may split a token across inline elements. Replace its entire text range
 * on a detached clone so inline formatting cannot become part of its fallback value.
 */
export function authoredEditorHtml(editor: HTMLElement) {
  const copy = editor.cloneNode(true) as HTMLElement;
  if (copy instanceof HTMLDivElement) preserveRichLines(copy);
  const walker = document.createTreeWalker(copy instanceof HTMLTemplateElement ? copy.content : copy, NodeFilter.SHOW_TEXT);
  const nodes: {node: Text; start: number; end: number}[] = [];
  let text = '', node: Node | null;
  while ((node = walker.nextNode())) {
    const start = text.length;
    text += node.textContent;
    nodes.push({node: node as Text, start, end: text.length});
  }
  let prefix = '\uE000mango-editor';
  while (copy.innerHTML.includes(prefix)) prefix += 'x';
  const tokens = [...text.matchAll(/\{\{[\s\S]*?\}\}/g)];
  for (let index = tokens.length - 1; index >= 0; index--) {
    const match = tokens[index], start = match.index!, end = start + match[0].length;
    const first = nodes.find(entry => entry.end > start)!;
    const last = nodes.find(entry => entry.end >= end)!;
    const range = document.createRange();
    range.setStart(first.node, start - first.start);
    range.setEnd(last.node, end - last.start);
    range.deleteContents();
    range.insertNode(document.createTextNode(`${prefix}${index}\uE001`));
  }
  return tokens.reduce((html, token, index) => html.replaceAll(`${prefix}${index}\uE001`, () => token[0]), copy.innerHTML);
}
