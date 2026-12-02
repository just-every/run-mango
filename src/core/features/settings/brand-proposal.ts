import {parse, type DefaultTreeAdapterTypes} from 'parse5';
import {readStorefrontPage} from '@/core/platform/link-inspector';
import {emailFontStack} from '../campaigns/email-style-declarations';
import {brandColor, publicBrandUrl, type BrandKit} from './brand-kit';

type Proposal = Pick<BrandKit,'website'> & Partial<Pick<BrandKit,'logo'|'logoWidth'|'logoHeight'|'primaryColor'|'secondaryColor'|'bodyFont'|'headingFont'>>;

function proposedFont(value: string) {
  const families = value.split(',').map(font => font.trim().toLowerCase().replace(/^(['"])(.*)\1$/, '$2'));
  const fallbacks = families.includes('monospace') ? 'courier new, monospace'
    : families.includes('serif') || families.some(font => ['georgia','times new roman','garamond','baskerville','palatino','cambria','merriweather','playfair display'].includes(font))
      ? 'georgia, times new roman, serif' : 'arial, helvetica, sans-serif';
  const fallback = fallbacks.split(', ').at(-1)!;
  const supported = families.filter(font => !['serif','sans-serif','monospace'].includes(font) && emailFontStack(font + ', ' + fallback));
  if (!supported.length && !families.includes(fallback)) return;
  return [...new Set([...supported.slice(0, 3), ...fallbacks.split(', ')])].join(', ');
}

function logoUrl(value: string, website: URL) {
  if (!value.trim()) return;
  try {
    const url = new URL(value, website);
    if (url.href.length <= 2048 && publicBrandUrl(url.href)) return url.href;
  } catch { return; }
}

export async function proposeBrandKit(website: URL): Promise<Proposal> {
  const html = await readStorefrontPage(website);
  const proposal: Proposal = {website:website.href};
  const colors = new Set<string>();
  let themeColor: string | undefined, markedLogo: string | undefined;
  let image: {logo:string;width:string;height:string} | undefined;

  function declarations(css: string, useFont?: (font: string) => void) {
    for (const declaration of css.split(';')) {
      const colon = declaration.indexOf(':');
      if (colon === -1) continue;
      const property = declaration.slice(0, colon).trim().toLowerCase();
      const value = declaration.slice(colon + 1).trim().replace(/\s*!important$/i, '');
      if (property === 'font-family' && useFont) {
        const font = proposedFont(value);
        if (font) useFont(font);
      }
      if (property.startsWith('--') || /(?:^|-)color$|^background$/.test(property)) {
        for (const match of value.matchAll(/#[a-f0-9]{6}\b|#[a-f0-9]{3}\b/gi)) colors.add(brandColor.parse(match[0]));
      }
    }
  }

  function readStyle(selector: string, css: string) {
    const heading = /(?:^|[\s,>])h[1-6](?:$|[\s,.#:])/i.test(selector);
    const body = /(?:^|[\s,>])(?:body|html|p|:root)(?:$|[\s,.#:])/i.test(selector);
    declarations(css, font => {
      if (heading) proposal.headingFont ??= font;
      if (body) proposal.bodyFont ??= font;
    });
  }

  // Walk the parsed document without executing page code or loading referenced assets.
  const pending: DefaultTreeAdapterTypes.Node[] = [parse(html)];
  while (pending.length) {
    const node = pending.pop()!;
    if ('attrs' in node) {
      const attr = Object.fromEntries(node.attrs.map(({name,value}) => [name,value]));
      if (node.tagName === 'meta') {
        if (attr.name?.toLowerCase() === 'theme-color') {
          const color = brandColor.safeParse(attr.content);
          if (color.success) themeColor ??= color.data;
        }
        if (['og:logo','logo'].includes((attr.property ?? attr.itemprop ?? '').toLowerCase())) {
          markedLogo ??= logoUrl(attr.content ?? '', website);
        }
      }
      if (node.tagName === 'link' && attr.itemprop === 'logo') markedLogo ??= logoUrl(attr.href ?? '', website);
      if (node.tagName === 'img' && /(?:^|[^a-z])logo(?:[^a-z]|$)/i.test([attr.id,attr.class,attr.alt,attr.src].join(' '))) {
        const logo = logoUrl(attr.src ?? '', website);
        if (logo) image ??= {logo,width:attr.width ?? '',height:attr.height ?? ''};
      }
      if (attr.style) readStyle(node.tagName, attr.style);
      if (node.tagName === 'style') {
        for (const child of node.childNodes) {
          if (!('value' in child)) continue;
          for (const rule of child.value.split('}')) {
            const brace = rule.lastIndexOf('{');
            if (brace !== -1) readStyle(rule.slice(0,brace), rule.slice(brace + 1));
          }
        }
      }
    }
    if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) pending.push(node.childNodes[i]);
    }
  }

  const candidates = [...colors].filter(color => color !== '#000000' && color !== '#ffffff');
  const [primaryColor, secondaryColor] = [...new Set([...(themeColor ? [themeColor] : []), ...candidates, ...colors])];
  const logo = markedLogo ?? image?.logo;
  if (logo) proposal.logo = logo;
  if (image && image.logo === logo && /^\d{1,5}$/.test(image.width) && /^\d{1,5}$/.test(image.height)) {
    const width = Number(image.width), height = Number(image.height);
    if (width >= 2 && height >= 2) {
      const scale = Math.min(1,160 / Math.max(width,height));
      proposal.logoWidth = Math.max(2,Math.round(width * scale));
      proposal.logoHeight = Math.max(2,Math.round(height * scale));
    }
  }
  if (primaryColor) proposal.primaryColor = primaryColor;
  if (secondaryColor) proposal.secondaryColor = secondaryColor;
  return proposal;
}
