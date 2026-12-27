import { useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { usePermissions } from '@/core/features/auth/ui/permissions';
import { localDateTime } from '@/core/features/lifecycle/schedule';
import type { CampaignListEntry } from '@/core/app/client/lib/types';
import { requestJson } from '@/core/app/client/lib/api';
import { useResource } from '@/core/app/client/lib/use-resource';
import { LoadState } from '@/core/app/client/ui/layout';
import { Modal } from '@/core/app/client/ui/modal';
import { calendarDay, calendarPeriod, campaignCalendarPath, isCalendarDate, type CalendarStep, type CalendarView, type CampaignCalendar } from '../calendar';
import type { CampaignFilters } from '../result-model';
import { CampaignStatusPill } from './campaign-status-pill';

const dayHeading = new Intl.DateTimeFormat('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const monthHeading = new Intl.DateTimeFormat('en-AU', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const weekHeading = new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium', timeZone: 'UTC' });
const civilDate = (day: string) => new Date(`${day}T00:00:00Z`);

// The collection describes the active revision only. A flow has no fixed issue date.
export const isIssueDraft = (campaign: CampaignListEntry) => campaign.state === 'draft' && !campaign.flow;

// After a clock change two different proposals can have the same local hour and minute.
export function draftTimeFormat(timeZone: string, includeDate = false) {
  return new Intl.DateTimeFormat('en-AU', {
    timeZone, hour: 'numeric', minute: '2-digit', timeZoneName: 'shortOffset',
    ...(includeDate && { day: 'numeric', month: 'short', year: 'numeric' } as const),
  });
}

export function DraftRevision({ campaign }: { campaign: CampaignListEntry }) {
  return <small className="draft-revision">{campaign.activeRevisionId
    ? <>Revision ID <bdi>{campaign.activeRevisionId}</bdi></>
    : 'Revision unavailable'}</small>;
}

type DatedDraft = CampaignListEntry & { plannedAt: string };

export function hasPlannedTime(draft: CampaignListEntry): draft is DatedDraft {
  return Boolean(draft.plannedAt && Number.isFinite(Date.parse(draft.plannedAt)));
}

function draftPlans(campaigns: CampaignListEntry[], timezone: string, start: string, end: string) {
  const byDay = new Map<string, DatedDraft[]>();
  const undated: CampaignListEntry[] = [];
  let shown = 0, elsewhere = 0;
  for (const draft of campaigns) {
    if (!isIssueDraft(draft)) continue;
    if (!hasPlannedTime(draft)) {
      undated.push(draft);
      continue;
    }
    const day = localDateTime(draft.plannedAt, timezone).slice(0, 10);
    if (day < start || day >= end) {
      elsewhere++;
    } else {
      const entries = byDay.get(day) ?? [];
      entries.push(draft);
      byDay.set(day, entries);
      shown++;
    }
  }
  // Keep the collection's order for ties without reordering List itself.
  for (const entries of byDay.values()) entries.sort((a, b) => Date.parse(a.plannedAt) - Date.parse(b.plannedAt));
  return { byDay, undated, shown, elsewhere };
}

function DraftList({ drafts, time }: { drafts: CampaignListEntry[]; time: Intl.DateTimeFormat }) {
  return <ul className="campaign-calendar__drafts">
    {drafts.map(draft => <li key={draft.id}>
      {hasPlannedTime(draft) ? <time dateTime={draft.plannedAt}>{time.format(new Date(draft.plannedAt))}</time> : null}
      <strong><bdi>{draft.name?.trim() || 'Untitled campaign'}</bdi></strong>
      <DraftRevision campaign={draft} />
    </li>)}
  </ul>;
}

type CalendarProps = { view: CalendarView; date?: string; campaigns: CampaignListEntry[]; filters: CampaignFilters };

export function CampaignCalendarView({ view, date, campaigns, filters }: CalendarProps) {
  const { data, loading, error, reload } = useResource<CampaignCalendar>(campaignCalendarPath(view, date));
  const { can } = usePermissions();
  const navigate = useNavigate({ from: '/app/campaigns' });
  const [dragging, setDragging] = useState<CalendarStep>();
  const [editing, setEditing] = useState<CalendarStep>();
  const [local, setLocal] = useState('');
  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState<{ detail: string; campaignId?: string }>();

  if (loading && !data) return <LoadState />;
  if (!data) return <LoadState error={error} />;
  const { start, end, previous, next } = calendarPeriod(view, data.date);
  // Some runtimes use thin spaces around a cross-month dash. Keep the server and browser text identical.
  const range = weekHeading.formatRange(civilDate(start), civilDate(calendarDay(end, -1))).replace(/\s+/g, ' ');
  const period = view === 'month' ? monthHeading.format(civilDate(data.date)) : range;
  const time = new Intl.DateTimeFormat('en-AU', { timeStyle: 'short', timeZone: data.timezone });
  const draftTime = draftTimeFormat(data.timezone);
  const plans = draftPlans(campaigns, data.timezone, start, end);
  const byDay = new Map<string, CalendarStep[]>();
  for (const step of data.steps) {
    const entries = byDay.get(step.day) ?? [];
    entries.push(step);
    byDay.set(step.day, entries);
  }
  const days: string[] = [];
  for (let day = start; day < end; day = calendarDay(day, 1)) days.push(day);

  const showDate = (date: string) => {
    setMoveError(undefined);
    void navigate({ search: prior => ({ ...prior, date }) });
  };
  const selectStep = (step: CalendarStep) => {
    setMoveError(undefined);
    setLocal(localDateTime(step.at, data.timezone));
    setEditing(step);
  };
  const move = async (step: CalendarStep, localScheduledAt: string) => {
    setMoveError(undefined);
    setMoving(true);
    try {
      const result = await requestJson<{ campaignId?: string; detail?: string; error?: string }>(`/api/campaigns/${step.campaignId}/edit-schedule`, {
        method: 'POST', body: JSON.stringify({ revisionId: step.revisionId, stepId: step.stepId, localScheduledAt }),
      });
      if (result.status !== 201 || !result.data.campaignId) {
        setMoveError({
          detail: result.data.detail ?? 'Unable to open a replacement draft.',
          campaignId: result.data.error === 'replacement_draft_exists' ? step.campaignId : undefined,
        });
        if (result.data.error === 'schedule_changed') await reload();
        return;
      }
      setEditing(undefined);
      await navigate({ to: '/app/campaigns/$id/review', params: { id: result.data.campaignId } });
    } catch {
      setMoveError({ detail: 'The replacement draft could not be confirmed. Check the campaign before trying again.' });
    } finally {
      setMoving(false);
    }
  };

  const moveNotice = moveError ? <p role="alert" className="inline-error">
    {moveError.detail}
    {moveError.campaignId ? <> <Link to="/app/campaigns/$id/review" params={{ id: moveError.campaignId }}>Open replacement draft</Link></> : null}
  </p> : null;

  return <section className="panel campaign-calendar" aria-labelledby="campaign-calendar-period" aria-busy={loading || moving}>
    <div className="campaign-calendar__head">
      <div><h2 id="campaign-calendar-period">{period}</h2><p className="muted-copy">{data.timezone}</p></div>
      <div className="campaign-view-controls" role="group" aria-label="Calendar navigation">
        <button className="secondary-action" type="button" disabled={moving || !isCalendarDate(previous)} onClick={() => showDate(previous)}>Previous {view}</button>
        <button className="secondary-action" type="button" disabled={moving} onClick={() => showDate(data.today)}>Today</button>
        <button className="secondary-action" type="button" disabled={moving || !isCalendarDate(next)} onClick={() => showDate(next)}>Next {view}</button>
      </div>
    </div>
    {!editing ? moveNotice : null}
    {moving && !editing ? <p role="status">Opening replacement draft…</p> : null}
    {filters.state && filters.state !== 'draft'
      ? <p className="muted-copy">The state filter in List hides drafts. Choose All states or Draft to see their plans.</p>
      : filters.channel ? <p className="muted-copy">List filters limit drafts to {filters.channel === 'email' ? 'Email' : 'SMS'}. Choose All channels in List to see all drafts.</p> : null}
    {plans.shown || plans.elsewhere || plans.undated.length ? <div className="campaign-calendar__plans">
      <p><strong>{plans.shown} dated draft{plans.shown === 1 ? '' : 's'} in view</strong>{view === 'month' ? ` (${range})` : ''}
        {plans.elsewhere ? ` · ${plans.elsewhere} on other dates` : ''}
        {plans.undated.length ? ` · ${plans.undated.length} without a date` : ''}</p>
      <p>Drafts need approval. Each dated draft appears once, at its earliest proposed time.</p>
    </div> : !data.steps.length ? <p className="muted-copy">No campaign steps in this period.</p> : null}
    <div className="campaign-calendar__days" data-view={view}>
      {days.map(day => {
        const entries = byDay.get(day) ?? [];
        const drafts = plans.byDay.get(day);
        const dropTarget = dragging && !moving && day !== dragging.day && day >= data.today;
        return <section key={day} className={`campaign-calendar__day${entries.length || drafts ? '' : ' campaign-calendar__day--empty'}`}
          data-drop-target={dropTarget || undefined} data-outside-month={(view === 'month' && day.slice(0, 7) !== data.date.slice(0, 7)) || undefined}
          aria-labelledby={`calendar-day-${day}`} onDragOver={event => {
            if (dropTarget) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; }
          }} onDrop={event => {
            if (!dropTarget || !dragging) return;
            event.preventDefault();
            setDragging(undefined);
            void move(dragging, `${day}${localDateTime(dragging.at, data.timezone).slice(10)}`);
          }}>
          <h3 id={`calendar-day-${day}`}><time dateTime={day} aria-current={day === data.today ? 'date' : undefined}>{dayHeading.format(civilDate(day))}</time></h3>
          {entries.length ? <ul>{entries.map(step => {
            const movable = step.canReschedule && can('draft.write');
            return <li key={step.stepId} draggable={movable && !moving} onDragStart={event => {
              if (!movable || moving) { event.preventDefault(); return; }
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('application/x-mango-calendar-step', 'move');
              setDragging(step);
            }} onDragEnd={() => setDragging(undefined)}>
              <Link to="/app/campaigns/$id/scheduled" className="text-link" params={{ id: step.campaignId }} draggable={false}>{step.name}</Link>
              <small>{step.channel === 'sms' ? 'SMS' : 'Email'} {step.sequence} · <time dateTime={step.at}>{time.format(new Date(step.at))}</time></small>
              <CampaignStatusPill state={step.state} />
              {movable ? <button type="button" className="secondary-action" disabled={moving} onClick={() => selectStep(step)}>Reschedule</button> : null}
            </li>;
          })}</ul> : null}
          {drafts ? <>
            <h4>{drafts.length} draft{drafts.length === 1 ? '' : 's'}{day < data.today ? ' · Date passed' : ''}</h4>
            <DraftList drafts={drafts} time={draftTime} />
          </> : null}
        </section>;
      })}
    </div>
    {plans.undated.length ? <section className="campaign-calendar__undated" aria-labelledby="calendar-undated">
      <h3 id="calendar-undated">Drafts without a date · {plans.undated.length}</h3>
      <DraftList drafts={plans.undated} time={draftTime} />
    </section> : null}
    <Modal open={Boolean(editing)} role="dialog" title="Reschedule campaign step"
      description="The new time goes into a draft for approval. The approved schedule stays active until a replacement is approved."
      onClose={() => { if (!moving) { setEditing(undefined); setMoveError(undefined); } }}>
      <form className="campaign-calendar__form" onSubmit={event => {
        event.preventDefault();
        if (editing && !moving) void move(editing, local);
      }}>
        <label>New send time ({data.timezone})<input type="datetime-local" required value={local} disabled={moving} onChange={event => setLocal(event.target.value)} /></label>
        {moveNotice}
        <button type="submit" className="primary-action" disabled={moving || !local || local === localDateTime(editing?.at ?? '', data.timezone)}>
          {moving ? 'Opening draft…' : 'Open replacement draft'}
        </button>
      </form>
    </Modal>
  </section>;
}
