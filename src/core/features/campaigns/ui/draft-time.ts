import { useMemo } from 'react';
import { useHydrated, useTimeZone } from '@/core/app/client/lib/time-zone';

// Several untitled drafts or corrections can fall in the same minute.
export function useDraftTime() {
  const timeZone = useTimeZone();
  const hydrated = useHydrated();
  return useMemo(() => {
    const format = new Intl.DateTimeFormat('en-AU', {timeZone, dateStyle: 'medium', timeStyle: 'medium'});
    return (value: string) => {
      if (!hydrated) return '…';
      return Number.isFinite(Date.parse(value)) ? format.format(new Date(value)) : 'Not recorded';
    };
  }, [hydrated, timeZone]);
}
