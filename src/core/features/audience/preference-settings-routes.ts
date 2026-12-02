import { Hono } from 'hono';
import type { AuthVariables } from '@/core/features/auth/routes';
import { SenderAuthorityChanged } from '@/core/features/settings/sender-authority';
import type { Platform } from '@/core/shared/platform';
import { preferenceOptions } from './preference-options';
import { loadPreferenceSettings, preferenceTextFields, savePreferenceSettings } from './preference-settings';

export function createPreferenceSettingsRoutes(platform: Platform) {
  const routes = new Hono<{ Variables: AuthVariables }>();
  routes.get('/settings/subscriber-preferences', async context => {
    const db = platform.database.$client;
    const [{ options }, textFields] = await Promise.all([loadPreferenceSettings(db), preferenceTextFields(db)]);
    return context.json({ options, textFields: textFields.map(({ key, label }) => ({ key, label })) });
  });
  routes.put('/settings/subscriber-preferences', async context => {
    const parsed = preferenceOptions.safeParse(await context.req.json().catch(() => undefined));
    if (!parsed.success) return context.json({ error: 'invalid_preference_settings' }, 400);
    try {
      if (await savePreferenceSettings(platform, context.req.raw, context.get('operator').id, parsed.data)) {
        return context.json({ options: parsed.data });
      }
    } catch (error) {
      if (!(error instanceof SenderAuthorityChanged)) throw error;
    }
    return context.json({ error: 'preference_settings_changed' }, 409);
  });
  return routes;
}
