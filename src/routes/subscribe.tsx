import {editorLeaf} from '@/core/features/editor/client';
import { createFileRoute } from '@tanstack/react-router';

import {PaidSubscribePage} from '@/core/features/audience/ui/paid-subscribe-page';
import { SubscribePage } from '@/core/features/audience/ui/subscribe-page';
import { loadSubscribeInfo, loadPaidSubscribeInfo } from '@/core/features/audience/ui/subscribe-loader';
import '@/core/app/client/ui/materials';

// Keep absent flags absent so existing signup links retain their query.
const flag = (value: unknown) => value === '1' || value === 1 || value === true;

export const Route = createFileRoute('/subscribe')({
  validateSearch: (search: Record<string, unknown>): {paid?: 1; returned?: 1; popup?: string; ref?:string} => ({
    ...(flag(search.paid) ? {paid: 1 as const} : {}),
    ...(flag(search.returned) ? {returned: 1 as const} : {}),
    ...(typeof search.popup === 'string' ? {popup: search.popup} : {}),
    ...(typeof search.ref === 'string' && /^r_[0-9a-f]{32}$/.test(search.ref) ? {ref: search.ref} : {}),
  }),
  loaderDeps: ({search}) => ({paid: search.paid === 1, popup: search.popup}),
  loader: async ({deps}) => deps.paid && !deps.popup
    ? {kind:'paid' as const, info: await loadPaidSubscribeInfo()}
    : {kind:'free' as const, info: await loadSubscribeInfo({data: deps.popup})},
  component: editorLeaf(SubscribeRoute),
});

function SubscribeRoute() {
  const data = Route.useLoaderData(), search = Route.useSearch();
  return data.kind === 'paid' ? <PaidSubscribePage info={data.info} returned={search.returned === 1}/> : <SubscribePage info={data.info} popupOrigin={search.popup} referral={search.ref} />;
}
