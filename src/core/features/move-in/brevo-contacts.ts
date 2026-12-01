// Brevo's Email campaigns subscriptions filter supplies the state for each
// export. A blocklist may contain opt-outs, complaints or hard bounces.
export const brevoPresets = {
  'brevo-subscribed': 'subscribed',
  'brevo-blocklisted': 'suppressed',
} as const;
export const brevoSourceNames: Record<keyof typeof brevoPresets, string> = {
  'brevo-subscribed': 'Brevo (filtered to Subscribed)',
  'brevo-blocklisted': 'Brevo (filtered to Blocklisted)',
};

export function isBrevoPreset(preset: string): preset is keyof typeof brevoPresets {
  return Object.hasOwn(brevoPresets, preset);
}

export function brevoCsvSeparator(csv: string): ',' | ';' {
  let quoted = false;
  for (const character of csv) {
    if (character === '"') quoted = !quoted;
    else if (!quoted) {
      if (character === ',' || character === ';') return character;
      if (character === '\n' || character === '\r') break;
    }
  }
  return ',';
}

export function brevoContactRow(preset: keyof typeof brevoPresets, raw: Record<string, string>, mapped: Record<string, string>) {
  if (!raw.email?.trim()) throw new Error('An address in the Brevo EMAIL column is required.');

  // Creation and modification dates are retained as attributes. When Brevo
  // holds the consent evidence, Mango can record the attested export time with
  // unknown consent time instead of treating a profile edit as an opt-in.
  return {
    status: brevoPresets[preset],
    unknown: false,
    warnings: [],
    values: {
      ...mapped,
      email: raw.email,
      phone: '',
      sms_status: '',
      last_changed: '',
      source_status: preset === 'brevo-blocklisted' ? 'Blocklisted' : 'Subscribed',
      source_properties_json: JSON.stringify(raw),
    },
  };
}
