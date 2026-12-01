import {editorLeaf} from '@/core/features/editor/client';
import { createFileRoute } from '@tanstack/react-router';
import { campaignStates } from '@/core/features/campaigns/result-model';
import { CampaignsPage } from '@/core/features/campaigns/ui/campaigns-page';
import { isCalendarDate, type CalendarView } from '@/core/features/campaigns/calendar';

type CampaignSearch = { state?: string; channel?: 'email' | 'sms'; view?: CalendarView; date?: string };

export const Route = createFileRoute('/app/campaigns')({
  validateSearch: (search: Record<string, unknown>): CampaignSearch => ({
    state: typeof search.state === 'string' && campaignStates.includes(search.state as typeof campaignStates[number]) ? search.state : undefined,
    channel: search.channel === 'email' || search.channel === 'sms' ? search.channel : undefined,
    view: search.view === 'week' || search.view === 'month' ? search.view : undefined,
    date: isCalendarDate(search.date) ? search.date : undefined,
  }),
  component: editorLeaf(CampaignsPage),
});
