import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizePath, type Plugin } from 'vite';

const brandingPath = normalizePath(fileURLToPath(new URL('../src/branding.json', import.meta.url)));
const firstRunPath = normalizePath(fileURLToPath(new URL('../src/first-run.json', import.meta.url)));
const publicBrandingId = '\0mango:public-branding.json';
const privateBrandingId = '\0mango:private-branding.json';
const firstRunId = '\0mango:private-first-run.json';

export function companyInput(): Plugin {
  return {
    name: 'mango-company-input',
    enforce: 'pre',
    resolveId(source, importer) {
      const client = this.environment.config.consumer === 'client';
      const path = source.startsWith('.') && importer && isAbsolute(importer)
        ? normalizePath(resolve(dirname(importer), source)) : source;
      if (path === brandingPath || path === '@/branding.json') return client ? publicBrandingId : privateBrandingId;
      if (!client && (path === firstRunPath || path === '@/first-run.json')) return firstRunId;
    },
    async load(id) {
      const client = this.environment.config.consumer === 'client';
      if (id === publicBrandingId) {
        this.addWatchFile(brandingPath);
        // RER stores company contact details alongside the fields shared with the client.
        const { name, timeZone } = JSON.parse(await readFile(brandingPath, 'utf8'));
        return JSON.stringify({ name, timeZone });
      }
      // The source JSON files are denied by the dev server. Only Worker modules
      // can load the virtual versions that retain all installation data.
      if (!client && (id === privateBrandingId || id === firstRunId)) {
        const path = id === privateBrandingId ? brandingPath : firstRunPath;
        this.addWatchFile(path);
        return readFile(path, 'utf8');
      }
    },
  };
}
