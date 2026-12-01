export function preferencePath(token: string) {
  return `/preferences/${encodeURIComponent(token)}`;
}
