import { demoSockets } from './src/vendor/base/demo/vite.mjs';
import { cloudflare } from '@cloudflare/vite-plugin';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';
import { existsSync } from 'node:fs';
import {dirname,join} from 'node:path';
import { defineConfig, type UserConfig } from 'vite';
import { archiveOutputGuard } from '@runeditrun/rer/archive-output';
import { docsSite } from './src/core/features/docs/build/plugin.ts';
import { excludeLocalVariables } from '@runeditrun/rer/local-variables-output';
import { privatePreloads } from './vite/private-preloads.ts';
// Only normal app development loads the local-only entry and checkout dev key.
// Explicit fixture/review configs and builds/preview retain their configured entry.
const local = (name: string) => process.env[name] ? {[name]: process.env[name]} : {};
export default defineConfig(async ({command, isPreview}): Promise<UserConfig> => {
 const authoringConfig = process.env.MANGO_AUTHORING_TEST_CONFIG;
 // Concurrent fixture installations must not replace each other's optimized dependencies.
 const cacheDir = authoringConfig ? join(dirname(authoringConfig),'vite-cache') : fileURLToPath(new URL('./.cache/vite',import.meta.url));
 const runtime = authoringConfig !== undefined ? 'authoring' : process.env.MANGO_SYNTHETIC_REVIEW === '1' ? 'review' : 'app';
 const appDev = runtime === 'app' && command === 'serve' && !isPreview;
 // rer verify resolves the development config on a clean checkout before setup.
 if (appDev && !existsSync('wrangler.toml')) {
  // @ts-expect-error The generator is a Node-only ESM build script.
  await import('./scripts/generate-local-wrangler-config.mjs');
 }
 // The installer preview builds the local Worker into its own output folder.
 // Ordinary production builds use a separate config, keeping local dev and
 // migration settings untouched throughout the build.
 const productionBuild = runtime === 'app' && command === 'build' && !process.env.MANGO_PREVIEW_OUT;
 // Export's unserved-directory check loads this config in build mode after an
 // upgrade, before the first build has generated the production config.
 if (productionBuild && !existsSync('wrangler.production.toml')) {
  // @ts-expect-error The generator is a Node-only ESM build script.
  await import('./scripts/generate-production-wrangler-config.mjs');
 }
 // Only explicit fixture and review workers load files under tests/.
 const fixtureSources = runtime === 'app' ? [] : ['tests'];
 return {
 cacheDir,
 plugins: [demoSockets(), cloudflare({
  inspectorPort: false,
  configPath: authoringConfig ?? (runtime === 'review' ? 'wrangler.review.toml' : productionBuild ? 'wrangler.production.toml' : 'wrangler.toml'),
  persistState: {path: process.env.RER_STATE_DIR ?? process.env.MANGO_AUTHORING_TEST_STATE ?? (runtime === 'review' ? '.seed/review-state' : '.wrangler/state')},
  ...(appDev ? {config: {main: './src/core/app/worker.dev.ts', vars: {...local('RER_DEV_ORIGIN'), ...local('RER_DEV_KEY'), ...local('RER_DEV_IDENTITY'), ...local('RER_DEMO'), ...local('RER_DEMO_EXPIRES')}}} : process.env.RER_DEV_ORIGIN ? {config: {vars: {RER_DEV_ORIGIN: process.env.RER_DEV_ORIGIN}}} : {}),
  viteEnvironment: {name: 'ssr'},
 }), docsSite(), privatePreloads(), tanstackStart({prerender: {enabled: false, autoStaticPathsDiscovery: false, crawlLinks: false}}), react(), tailwindcss(), excludeLocalVariables(), archiveOutputGuard()],
 ...(process.env.MANGO_PREVIEW_OUT ? {environments: {client: {build: {outDir: `${process.env.MANGO_PREVIEW_OUT}/client`}}, ssr: {build: {outDir: `${process.env.MANGO_PREVIEW_OUT}/server`}}}} : {}),
 resolve: {alias: {'@': fileURLToPath(new URL('./src', import.meta.url))}},
 server: {host: '127.0.0.1', port: 15660, strictPort: true, allowedHosts: true,
  // Browser fixtures boot from a fixed checkout. Polling its sources in every
  // isolated Vite process competes with the other fixtures for startup time.
  ...(runtime === 'authoring' ? {watch: null} : {}),
  fs: {
  // The Worker reads the public release version and guarded synthetic demo data.
  allow: ['src', 'public', 'node_modules', 'package.json', 'seed.json', 'sample-data/initial.json', ...fixtureSources, ...(authoringConfig ? [cacheDir] : [])],
  // An explicit deny list replaces Vite's defaults; retain its sensitive-file
  // patterns as well as the checkout's private state and exports.
  deny: ['.env', '.env.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**', '**/.rer/**', '**/.seed/**', '**/exports/**', '**/*.rer'],
 }},
 };
});
