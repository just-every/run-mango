import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import type { MessageField } from '../site/message-forms';
import { invalidLink, messagePage, tooManyRequests } from './message-response';
import { pauseEndWords, type createPreferenceCenter, type PreferenceForm } from './preference-center';
import { preferenceDisplayNameLimit, preferenceFrequencies } from './preference-options';
import { preferencePath } from './preference-path';

const action = z.object({ revision: z.string().max(26), settingsRevision: z.string().max(26), action: z.enum(['save', 'unsubscribe']) });
const pause = z.enum(['-1', '0', '30', '60', '90']).transform(Number);
const frequency = z.enum(['0', '7', '30']).transform(Number);
const fieldText = z.string().max(2000);
const topicName = z.string().min(1).max(2000);
const validToken = z.string().min(16).max(512);
type Ready = Extract<Awaited<ReturnType<ReturnType<typeof createPreferenceCenter>['read']>>, { kind: 'ready' }>;

function readForm(raw: string): PreferenceForm | undefined {
  const form = new URLSearchParams(raw);
  const fields: Record<string, string> = Object.create(null);
  const topics: Record<string, boolean> = Object.create(null);
  const base = action.safeParse(Object.fromEntries(form));
  if (!base.success || new Set(form.keys()).size !== form.size) return;
  if (base.data.action === 'unsubscribe') return { ...base.data, action: 'unsubscribe' };
  for (const [key, value] of form) {
    if (key.startsWith('topic:')) {
      let name: string;
      try { name = decodeURIComponent(key.slice(6)); } catch { return; }
      if (!topicName.safeParse(name).success || Object.hasOwn(topics, name) || !['yes', 'no'].includes(value)) return;
      topics[name] = value === 'yes';
    }
    if (key.startsWith('field:')) {
      const parsed = fieldText.safeParse(value.replaceAll('\r\n', '\n'));
      if (!parsed.success || key.length > 106) return;
      fields[key.slice(6)] = parsed.data;
    }
  }
  const days = pause.safeParse(form.get('pause'));
  const interval = frequency.optional().safeParse(form.get('frequency') || undefined);
  if (!days.success || !interval.success) return;
  return { ...base.data, action: 'save', topics, fields, pause: days.data, frequency: interval.data, displayName: form.get('displayName')?.trim() };
}

function preferencePage(page: Ready, token: string) {
  const action = preferencePath(token);
  const hidden: MessageField[] = [
    { kind: 'hidden', name: 'revision', value: page.contact.revision },
    { kind: 'hidden', name: 'settingsRevision', value: page.settings.revision },
  ];
  const fields: MessageField[] = [...hidden, ...page.topics.map(({ name, checked }): MessageField => ({
    kind: 'select', name: `topic:${encodeURIComponent(name)}`, label: `Email topic: ${name}`, value: checked ? 'yes' : 'no',
    options: [{ value: 'yes', label: 'Receive this topic' }, { value: 'no', label: 'Skip this topic' }],
  }))];
  const offered = page.settings.options.frequencies;
  if (offered.length || page.frequency) fields.push({
    kind: 'select', name: 'frequency', label: 'Email frequency', value: offered.some(value => value === page.frequency) ? String(page.frequency) : page.frequency ? '' : '0',
    options: [
      ...(page.frequency && !offered.some(value => value === page.frequency) ? [{ value: '', label: `Keep current limit of ${page.frequency} days` }] : []),
      { value: '0', label: 'Regular sending schedule' },
      ...offered.map(value => ({ value: String(value), label: preferenceFrequencies[value] })),
    ],
  });
  fields.push({
    kind: 'select', name: 'pause', label: 'Pause marketing', value: '-1', options: [
      { value: '-1', label: 'Keep current setting' }, { value: '0', label: 'No pause' },
      ...[30, 60, 90].map(days => ({ value: String(days), label: `Pause for ${days} days` })),
    ],
  });
  if (page.displayName !== undefined) fields.push({ kind: 'text', name: 'displayName', label: 'Display name', value: page.displayName, maxLength: preferenceDisplayNameLimit, autocomplete: 'name' });
  for (const field of page.fields) fields.push({ kind: 'textarea', name: `field:${field.key}`, label: field.label, value: field.value, maxLength: 2000 });
  return {
    title: 'Marketing preferences', heading: 'Marketing preferences',
    text: `Email settings for ${page.contact.destination}.${page.pausedUntil > Date.now() ? ` Marketing is paused until ${pauseEndWords(page.pausedUntil, page.timeZone)}.` : ''}`,
    form: { action, fields, button: 'Confirm changes', submit: { name: 'action', value: 'save' } },
    extraForm: {
      action, fields: hidden, heading: 'Unsubscribe from all marketing',
      text: 'Stop marketing email and text messages for this subscription.',
      button: 'Confirm unsubscribe from all', submit: { name: 'action', value: 'unsubscribe' },
    },
  };
}

export function registerPreferenceRoutes(routes: Hono, center: ReturnType<typeof createPreferenceCenter>) {
  routes.get('/preferences/:token', async context => {
    const token = validToken.safeParse(context.req.param('token'));
    if (!token.success) return invalidLink(context);
    const result = await center.read(token.data, new Date());
    if (result.kind === 'rate-limited') return tooManyRequests(context);
    if (result.kind !== 'ready') return invalidLink(context);
    return messagePage(context, 200, preferencePage(result, token.data));
  });

  routes.post('/preferences/:token', bodyLimit({ maxSize: 2 * 1024 * 1024 }), async context => {
    const token = validToken.safeParse(context.req.param('token'));
    if (!token.success) return invalidLink(context);
    // A no-referrer HTML form navigation can send Origin: null. Fetch
    // Metadata still distinguishes a submit from our page and another site.
    const site = context.req.header('Sec-Fetch-Site');
    const origin = context.req.header('Origin');
    if (site ? site !== 'same-origin' : origin && origin !== new URL(context.req.url).origin) {
      return context.json({ error: 'invalid_origin' }, 403);
    }
    const mediaType = context.req.header('Content-Type')?.split(';')[0].trim().toLowerCase();
    const form = mediaType === 'application/x-www-form-urlencoded' ? readForm(await context.req.text()) : undefined;
    if (!form) return context.json({ error: 'invalid_request' }, 400);
    const result = await center.confirm(token.data, form, new Date());
    if (result.kind === 'rate-limited') return tooManyRequests(context);
    if (result.kind === 'invalid') return invalidLink(context);
    if (result.kind === 'unsubscribed') return messagePage(context, 200, {
      title: 'Unsubscribed', heading: 'You are unsubscribed', text: 'Your marketing email and text messages have stopped.',
    });
    const links = [{ href: preferencePath(token.data), label: 'Back to marketing preferences' }];
    if (result.kind === 'stale' || result.kind === 'invalid-input') return messagePage(context, result.kind === 'stale' ? 409 : 400, {
      title: 'Review marketing preferences', heading: 'Review your choices', text: 'Open your current preferences and submit your choices again.', links,
    });
    return messagePage(context, 200, { title: 'Preferences saved', heading: 'Preferences saved', text: 'Your marketing preferences have been updated.', links });
  });
}
