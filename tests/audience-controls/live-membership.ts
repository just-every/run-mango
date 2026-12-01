import { expect, type Page } from '@playwright/test';
import type { ContactTimelineEntry } from '../../src/core/features/audience/contact-timeline';
import type { AudiencePredicate } from '../../src/core/features/lifecycle/rules';
import { performanceCommerce } from '../campaign-results/performance-fixture';
import { providerEdge } from '../go-live/edge';
import { confirmedContact, installation, json, sender } from '../go-live/harness';
import { eventSigner } from '../go-live/sendgrid-events';
import { syncSource } from '../go-live/source-edge';
import { customer, id, order, page as shopifyPage } from '../shopify/fixtures';
import { openPage } from '../support/navigation';

export async function liveMembershipJourney(page: Page) {
  const commerce = performanceCommerce();
  let orderSyncBroken = false;
  const edge = await providerEdge({ commerce: request =>
    orderSyncBroken && String(request.query).includes('orders(first:')
      ? { errors: [{ message: 'Synthetic order sync unavailable' }] }
      : commerce.commerce(request) });
  const site = await installation(edge, eventSigner(), { commerce: true });
  try {
    const cookie = await site.open();
    const read = async (path: string, status = 200) => json(await site.call(path, { cookie }), status);
    await json(await site.call('/api/settings/sender', { method: 'PUT', cookie, body: sender }), 200);
    await site.control('/_golive/sender-evidence');
    await confirmedContact(site, edge, cookie, customer.email, 'Garden buyer');
    const minute = 60_000, hour = 60 * minute;
    const { now } = await site.control('/_golive/clock', { hold: true });
    const start = now + hour - now % hour + minute;
    async function advanceTo(at: number) {
      const clock = await site.control('/_golive/clock');
      await site.control('/_golive/clock', { advanceMs: at - clock.now });
    }
    await advanceTo(start);
    const contact = (await read('/api/audience')).contacts.find((row: { email: string }) => row.email === customer.email);
    const detail = () => read(`/api/contacts/${contact.id}`);
    async function transitions(segmentName = 'Repeat buyers'): Promise<ContactTimelineEntry[]> {
      return (await detail()).timeline.filter((event: ContactTimelineEntry) => event.source === 'Saved segment' && event.detail === segmentName);
    }
    async function createSegment(name: string, predicate: AudiencePredicate) {
      return (await json(await site.call('/api/audience/segments', { method: 'POST', cookie, body: {
        name, inclusionRuleJson: JSON.stringify({ version: 1, operator: 'all', predicates: [predicate] }), exclusionRulesJson: '[]',
      } }), 201)).segment;
    }
    function addOrder(number: number, purchasedAt: number, observedAt: number) {
      const purchased = new Date(purchasedAt).toISOString();
      const record = {
        ...structuredClone(order), id: id('Order', number), createdAt: purchased, processedAt: purchased,
        updatedAt: new Date(observedAt).toISOString(), displayFinancialStatus: 'PAID', refunds: [], returns: shopifyPage([]),
        customer: { ...customer, phone: null } as typeof customer,
      };
      commerce.orders.set(record.id, record);
    }
    const firstOrderAt = start - 12 * hour;
    addOrder(701, firstOrderAt, start);
    await syncSource(site, cookie, 'order');
    const segment = await createSegment('Repeat buyers', { sourceType: 'order', field: 'count', comparator: 'gte', value: 2, lookbackDays: 2 });
    const membersPath = `/api/audience/segments/${segment.id}/members`;
    const searchPath = `/api/audience/search?field=segment&value=${segment.id}`;
    expect((await site.call(membersPath)).status).toBe(401);
    expect(await read(membersPath)).toMatchObject({ status: 'available', total: 0, members: [] });
    expect(await transitions()).toEqual([]);

    // Exercise the real scheduler at one-minute intervals, including overlap
    // with its own store sync jobs, within the clause's five-minute window.
    async function tickUntil(at: number, kind: string, segmentName?: string) {
      for (let elapsed = minute; elapsed <= 5 * minute; elapsed += minute) {
        await advanceTo(at + elapsed);
        await site.control('/_golive/cron');
        if ((await transitions(segmentName))[0]?.kind === kind) return;
      }
      expect((await transitions(segmentName))[0]?.kind).toBe(kind);
    }
    const qualifiedAt = start + minute;
    await advanceTo(qualifiedAt);
    addOrder(702, qualifiedAt, qualifiedAt);
    await syncSource(site, cookie, 'order');
    expect(await read(membersPath)).toMatchObject({ status: 'available', total: 1, members: [{ id: contact.id }] });
    expect((await read(searchPath)).contacts.map((row: { id: string }) => row.id)).toEqual([contact.id]);
    expect(await transitions()).toEqual([]); // A read does not record a transition.
    await tickUntil(qualifiedAt, 'segment-joined');
    const joined = await transitions();
    expect(joined).toEqual([expect.objectContaining({ kind: 'segment-joined', detail: segment.name })]);
    const analystId = 'segment-analyst';
    const analyst = await site.open('segment-analyst@example.test', analystId);
    await json(await site.call(`/api/operators/${analystId}/role`, { method: 'PUT', cookie, body: { role: 'analyst' } }), 200);
    expect((await site.call(membersPath, { cookie: analyst })).status).toBe(403);
    expect((await site.call(searchPath, { cookie: analyst })).status).toBe(403);
    const masked = await json(await site.call(`/api/contacts/${contact.id}`, { cookie: analyst }), 200);
    expect(masked.masked).toBe(true);
    expect(masked.timeline.map((event: ContactTimelineEntry) => event.detail)).not.toContain(segment.name);
    await syncSource(site, cookie, 'order'); // Replay the same provider order IDs.
    await site.control('/_golive/clock', { advanceMs: minute });
    await Promise.all([site.control('/_golive/cron'), site.control('/_golive/cron')]);
    expect(await transitions()).toEqual(joined);

    await page.context().addCookies([{ name: cookie.split('=')[0], value: cookie.split('=')[1], url: site.runtime.url }]);
    await openPage(page, site.runtime.url + '/app/audience');
    await page.getByRole('button', { name: 'View members of Repeat buyers' }).click();
    const memberDialog = page.getByRole('dialog', { name: 'Members of Repeat buyers' });
    const memberLink = memberDialog.locator(`a[href="/app/audience/${contact.id}"]`);
    await expect(memberDialog.getByText('1 matching contact')).toBeVisible();
    await expect(memberLink).toBeVisible();

    await advanceTo(start + 25 * hour);
    expect(await read(membersPath)).toMatchObject({ status: 'unavailable', total: null, detail: expect.stringMatching(/older than/) });
    expect(await read(searchPath, 409)).toMatchObject({ detail: expect.stringMatching(/unavailable/i) });
    expect((await detail()).profile.segments).toContainEqual({ id: segment.id, name: segment.name, state: 'unavailable' });
    await memberDialog.getByRole('button', { name: 'Refresh members' }).click();
    await expect(memberDialog.getByText('Segment membership unavailable')).toBeVisible();
    await expect(memberLink).toHaveCount(0);
    orderSyncBroken = true;
    try {
      await site.control('/_golive/cron');
      // Let any hourly source attempt settle before the operator retries.
      await expect.poll(async () => (await read('/api/store')).syncRuns
        .some((run: { sourceType: string; state: string; id: string }) =>
          run.sourceType === 'order' && run.id.startsWith('source-sync:order:') && run.state === 'failed')).toBe(true);
      expect(await read(membersPath)).toMatchObject({ status: 'unavailable', total: null });
      expect(await transitions()).toEqual(joined);
    } finally { orderSyncBroken = false; }
    await syncSource(site, cookie, 'order');

    const boundary = firstOrderAt + 48 * hour;
    await advanceTo(boundary);
    expect(await read(membersPath)).toMatchObject({ status: 'available', total: 1 });
    await tickUntil(boundary, 'segment-left');
    await site.control('/_golive/cron');
    expect(await read(membersPath)).toMatchObject({ status: 'available', total: 0, members: [] });
    expect(await transitions()).toEqual([
      expect.objectContaining({ kind: 'segment-left', detail: segment.name }), ...joined,
    ]);
    await memberDialog.getByRole('button', { name: 'Refresh members' }).click();
    await expect(memberDialog.getByText('No contacts currently match.')).toBeVisible();
    await openPage(page, `${site.runtime.url}/app/audience/${contact.id}`);
    for (const kind of ['segment-joined', 'segment-left']) {
      await expect(page.locator(`[data-timeline-kind="${kind}"]`).getByText(segment.name)).toBeVisible();
    }

    await json(await site.call('/api/settings/properties', { method: 'POST', cookie, body: {
      key: 'garden_rank', label: 'Garden rank', type: 'number',
    } }), 201);
    const byProperty = await createSegment('Garden members', {
      sourceType: 'contact', field: 'property', property: 'garden_rank', comparator: 'gte', value: 2,
    });
    const propertyMembers = `/api/audience/segments/${byProperty.id}/members`;
    const updateRank = async (rank: number) => {
      await json(await site.call(`/api/contacts/${contact.id}/properties`, { method: 'PUT', cookie, body: { fields: { garden_rank: rank } } }), 200);
      return (await site.control('/_golive/clock')).now as number;
    };
    expect(await read(propertyMembers)).toMatchObject({ status: 'available', total: 0 });
    const enteredAt = await updateRank(2);
    expect(await read(propertyMembers)).toMatchObject({ status: 'available', members: [{ id: contact.id }], total: 1 });
    await tickUntil(enteredAt, 'segment-joined', byProperty.name);
    const leftAt = await updateRank(1);
    await tickUntil(leftAt, 'segment-left', byProperty.name);
    expect(await read(propertyMembers)).toMatchObject({ status: 'available', total: 0 });
    expect((await transitions(byProperty.name)).map(event => event.kind)).toEqual(['segment-left', 'segment-joined']);
  } finally {
    try { await site.runtime.close(); }
    finally { await edge.close(); }
  }
}
