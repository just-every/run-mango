export function timestamp(value: string | undefined) {
  if (!value?.trim()) return null;
  value=value.trim();
  // Treat timezone-less CSV timestamps as UTC, never in the server timezone.
  const normalized = /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/.test(value) ? value.replace(' ', 'T') + 'Z' : value;
  const time = Date.parse(normalized);
  if (!Number.isFinite(time)) throw new Error(`Invalid timestamp: ${value}`);
  return time;
}
