import {z} from 'zod';
import {contrastRatio} from '../campaigns/email-contrast';
import {emailFontStack} from '../campaigns/email-style-declarations';

export const brandColor = z.string().trim().regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i).transform(value =>
  value.length === 4 ? '#' + [...value.slice(1).toLowerCase()].map(digit => digit.repeat(2)).join('') : value.toLowerCase(),
);

export function publicBrandUrl(value: string) {
  if (!/^https:\/\//i.test(value) || /[{}\\\s\u0000-\u001f\u007f]/.test(value)) return;
  try {
    const url = new URL(value);
    const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/i;
    if (!domain.test(url.hostname) || url.hostname.length > 253 || url.username || url.password || url.port
      || /\.(?:localhost|local|internal|onion|home\.arpa)$/i.test(url.hostname)) return;
    return url;
  } catch { return; }
}

const httpsUrl = z.string().trim().max(2048).transform(value => publicBrandUrl(value)?.href ?? '')
  .pipe(z.string().min(1,'Use a public HTTPS URL.').max(2048));
export const storefrontUrl = httpsUrl.refine(value => !/[?#]/.test(value), 'Use a page URL without a query string or fragment.');
const font = z.string().trim().max(120).transform(value => emailFontStack(value) ?? '').pipe(z.string().min(1, 'Choose an email font with a generic fallback.'));
const plainText = (max: number) => z.string().trim().max(max).refine(value => !/[{}]/.test(value), 'Use plain text without template tokens.');

export const brandKitSchema = z.object({
  website: storefrontUrl.or(z.literal('')),
  logo: httpsUrl.or(z.literal('')),
  logoWidth: z.number().int().min(2).max(320).default(160),
  logoHeight: z.number().int().min(2).max(320).default(64),
  primaryColor: brandColor,
  secondaryColor: brandColor,
  headingFont: font,
  bodyFont: font,
  linkColor: brandColor.refine(value => contrastRatio(value, '#ffffff') >= 4.5, 'Choose a link color with at least 4.5:1 contrast against white.'),
  buttonStyle: z.enum(['square','rounded']),
  footer: plainText(500),
  socialLinks: z.array(z.object({label: plainText(40).pipe(z.string().min(1)), url: httpsUrl}).strict()).max(5),
}).strict();

export type BrandKit = z.infer<typeof brandKitSchema>;
export type BrandKitSettings = {kit: BrandKit | null; version: number};
export const emptyBrandKit: BrandKit = {
  website: '', logo: '', logoWidth:160, logoHeight:64, primaryColor: '#293e34', secondaryColor: '#e8eee9',
  headingFont: 'georgia, times new roman, serif', bodyFont: 'arial, helvetica, sans-serif',
  linkColor: '#204c38', buttonStyle: 'rounded', footer: '', socialLinks: [],
};
