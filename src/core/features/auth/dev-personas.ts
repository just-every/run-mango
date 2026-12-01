import type { DevPersona } from '@/vendor/base/operator-auth/dev/index.mjs';
// Dev personas use native local sessions. Mango projects a Base member to
// Author unless the installation owner has assigned that operator a product role.
export function devPersonas(): DevPersona[] {
  return [
    { as: 'teammate', role: 'owner', displayName: 'Dev teammate' },
    { as: 'author', role: 'member', displayName: 'Dev author' },
  ];
}
