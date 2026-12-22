import { createFileRoute } from '@tanstack/react-router';
import { StandaloneFrame } from '@/core/app/client/ui/standalone-frame';
import { loadLandingSignup } from '@/core/features/audience/landing-pages/loader';
import { NewsletterSubscribePage } from '@/core/features/audience/ui/subscribe-page';
import '@/core/app/client/ui/materials';

export const Route = createFileRoute('/join/$slug')({
  loader: ({ params }) => loadLandingSignup({ data: { slug: params.slug } }),
  head: ({ loaderData }) => {
    if (loaderData?.kind === 'closed') return { meta: [{ title: 'Closed for the moment' }] };
    if (loaderData?.kind !== 'page') return {};
    const { page } = loaderData;
    return { meta: [
      { title: page.title },
      { name: 'description', content: page.description },
      { property: 'og:type', content: 'website' },
      { property: 'og:title', content: page.title },
      { property: 'og:description', content: page.description },
      { property: 'og:url', content: page.url },
      ...(page.imageUrl ? [{ property: 'og:image', content: page.imageUrl }] : []),
    ] };
  },
  component: LandingSignupRoute,
});

function LandingSignupRoute() {
  const data = Route.useLoaderData();
  if (data.kind === 'rate-limited') return <StandaloneFrame className="subscribe-page" card={{ w: 576, h: 360, seed: 67, children:
    <section className="message-card"><h1>Too many requests</h1><p>Wait a minute, then try again.</p></section>,
  }} />;
  if (data.kind === 'closed') return <StandaloneFrame className="subscribe-page" card={{ w: 576, h: 360, seed: 67, children:
    <section className="message-card"><h1>Closed for the moment</h1><p>This signup page is not taking signups right now. Please come back later.</p></section>,
  }} />;
  return <NewsletterSubscribePage key={data.page.slug} landing={data.page} info={data.info} />;
}
