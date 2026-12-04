import {editorLeaf} from '@/core/features/editor/client';
import { createFileRoute } from '@tanstack/react-router';
import { SignInPage } from '@/core/app/client/public-pages';
import { loadSignInProviders } from '@/core/app/loaders';
import '@/core/app/client/ui/materials';
export const Route = createFileRoute('/signin')({
  loader: () => loadSignInProviders(),
  component: editorLeaf(SignInRoute),
});

function SignInRoute() {
  return <SignInPage providers={Route.useLoaderData()} />;
}
