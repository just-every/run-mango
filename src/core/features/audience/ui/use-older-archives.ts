import { useRef, useState } from 'react';

import { requestJson, type ApiResponse } from '@/core/app/client/lib/api';
import type { ArchiveImport } from './archive-client';

export type ArchivePage = { archives: ArchiveImport[]; nextCursor?: string | null };
type Older = { boundary: string; rows: ArchiveImport[]; cursor: string | null };

/** Older archive imports behind the newest page, read with its continuation cursor.
 * Older rows belong to the newest page they continued from; when that page changes
 * (a new import or a withdrawal), they are dropped and paging starts again. */
export function useOlderArchives(newest: ArchivePage | undefined, reloadNewest: () => Promise<unknown>) {
  const [older, setOlder] = useState<Older>();
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string>();
  const reading = useRef(false);
  const boundary = newest ? newest.archives.map(archive => archive.id).join(' ') : '';
  const current = older?.boundary === boundary ? older : undefined;
  const cursor = current ? current.cursor : newest?.nextCursor ?? null;

  async function more() {
    if (!cursor || reading.current) return;
    reading.current = true; setLoading(true); setMessage(undefined);
    const rows: ArchiveImport[] = [];
    let next: string | null = cursor;
    try {
      // A page can be empty when erasure withdrew every import on it; keep going until one shows.
      while (next && !rows.length) {
        const response: ApiResponse<ArchivePage> = await requestJson<ArchivePage>(`/api/audience/archives?cursor=${encodeURIComponent(next)}`);
        if (response.status === 400) {
          setOlder(undefined);
          setMessage('The older list expired, so it starts again from the newest imports.');
          await reloadNewest();
          return;
        }
        if (response.status >= 300 || !response.data.archives) { setMessage('Older imports could not be loaded. Try again.'); break; }
        rows.push(...response.data.archives);
        next = response.data.nextCursor ?? null;
      }
      setOlder({ boundary, rows: [...(current?.rows ?? []), ...rows], cursor: next });
    } finally { reading.current = false; setLoading(false); }
  }

  /** Re-read one older row after an action on it, keeping the reader's place. */
  async function refresh(id: string) {
    if (!current?.rows.some(row => row.id === id)) return;
    const response = await requestJson<{ archive?: ArchiveImport }>(`/api/audience/archives/${encodeURIComponent(id)}`);
    if (response.status >= 300 && response.status !== 404) return;
    const archive = response.data.archive;
    setOlder(state => state && state.boundary === current.boundary
      ? { ...state, rows: state.rows.flatMap(row => row.id !== id ? [row] : archive ? [archive] : []) } : state);
  }

  return { rows: current?.rows ?? [], hasMore: Boolean(cursor), shown: Boolean(current), loading, message, more, refresh };
}
