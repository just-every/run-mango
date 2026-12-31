import { createServerFn } from '@tanstack/react-start';
import { redirect } from '@tanstack/react-router';

// Reuse admission only during the same authenticated document request. Every
// standalone private server-function request authenticates through native auth.
async function operatorState({setup = false, pathname = ''} = {}) {
  const [{getRequest}, {createAppServices}, {currentPlatform, documentAdmission}, {loadSenderSettings, senderSetupComplete}, {newsletterTimeZone}] = await Promise.all([
    import('@tanstack/react-start/server'), import('./app'), import('./request-platform'),
    import('@/core/features/settings/sender-persistence'), import('@/core/features/settings/newsletter-time-zone'),
  ]);
  const platform = currentPlatform();
  const admitted = documentAdmission.getStore();
  const operator = admitted?.operator ?? await createAppServices(platform).authService.authenticate(getRequest());
  if (!operator) {
    if (setup) throw redirect({href: '/signin?reason=session-required&returnTo=%2Fsetup'});
    throw new Error('unauthenticated');
  }
  const identity = admitted ? platform.config.mailSender : await loadSenderSettings(platform);
  // Optional modules shown in navigation and on the desk only when this installation enables them.
  const modules = {store: Boolean(platform.commerce), ai: Boolean(platform.ai), sms: Boolean(platform.sms)};
  // Signup confirmations can use a separate mailer even when campaign sending is blocked.
  const showConfirmationStatus = pathname !== '/app/audience/import'
    && /^\/app\/(?:audience\/[^/]+|campaigns\/[^/]+(?:\/review)?)\/?$/.test(pathname);
  const [setupComplete, newsletterZone, confirmationMail] = await Promise.all([
    senderSetupComplete(platform),
    newsletterTimeZone(platform.database.$client),
    showConfirmationStatus
      ? (platform.confirmationMailer ?? platform.mailer).capabilities().catch(() => undefined)
      : undefined,
  ]);
  return {operator, displayName: operator.displayName, email: operator.email, identity, modules, setupComplete, newsletterZone, confirmationEmailOff: confirmationMail?.configured === false};
}
export const loadOperator = createServerFn({method: 'GET'}).validator((value: unknown) => {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || !('pathname' in value) || !('search' in value)
    || typeof value.pathname !== 'string' || value.pathname.length > 2048
    || typeof value.search !== 'string' || value.search.length > 4096) throw new Error('Invalid page location.');
  return {pathname: value.pathname, search: value.search};
}).handler(async ({data}) => {
  const state = await operatorState({pathname: data?.pathname});
  if (!state.setupComplete) throw redirect({to: '/setup'});
  if(state.operator.role==='support'&&data?.pathname==='/app')throw redirect({href:'/app/audience'});
  if(state.operator.role==='analyst'&&data?.pathname==='/app')throw redirect({href:'/app/insights'});
  const {readPageResources} = await import('./page-resources');
  // Stream the head and its route assets while the fresh page reads finish.
  // The page's Suspense boundary resolves only with the complete snapshot.
  const resources = data ? readPageResources(data, state.operator) : Promise.resolve({});
  return {displayName: state.displayName, email: state.email, role: state.operator.role, unmaskedContacts: state.operator.unmaskedContacts, modules: state.modules, newsletterZone: state.newsletterZone,
    confirmationEmailOff: state.confirmationEmailOff, locationKey: data ? data.pathname + data.search : '', resources};
});
export const loadSetup = createServerFn({method: 'GET'}).handler(async () => {
  const state = await operatorState({setup: true});
  if (state.setupComplete) throw redirect({to: '/app'});
  // The owner's own address is the natural sender and reply-to until they say otherwise.
  return {identity: state.identity, ownerEmail: state.email, newsletterZone: state.newsletterZone};
});

/** The sign-in page's providers and the name it greets with: the business's saved sender name, as its newsletters say. */
export const loadSignInProviders = createServerFn({method: 'GET'}).handler(async () => {
  const [{requestApi, currentPlatform}, {loadSenderSettings}] = await Promise.all([import('./request-platform'), import('@/core/features/settings/sender-persistence')]);
  const [response, sender] = await Promise.all([requestApi.getStore()?.('/auth/signin/providers'), loadSenderSettings(currentPlatform())]);
  const providers = response?.ok ? await response.json() as Array<{label: string; startPath: string}> : [];
  return {providers, name: sender.displayName};
});
