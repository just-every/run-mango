import { Hono } from 'hono'
import type { AuthVariables } from '@/core/features/auth/routes'
import type { Platform } from '@/core/shared/platform'
import { createArchiveService } from '../move-in/archive-service'
import { newsletterCopiesPath } from '../move-in/outside-overlap'
import { archivesWithCopies, outsideLoad, removeLoad, type NewLoad } from './loads'
import { instant, OutsideFileRefused, readNewsletterCopies, readOutsideCsv, zoneOffset } from './outside-rows'
import { switchOnReport } from './report'

const maxBytes = 12 * 1024 * 1024
export const periods = [7, 14, 30, 90]

/** Owner and Admin only (permissions.ts). Nothing here reaches approval, scheduling, consent or dispatch. */
export function switchOnRoutes(platform: Platform) {
  const db = platform.database.$client
  const routes = new Hono<{ Variables: AuthVariables }>()
  const save = async (input: NewLoad) => {
    const load = await outsideLoad(db, platform.config.contactHashSalt, input, Date.now())
    await db.batch(load.statements)
    return load.result
  }
  routes.get('/switch-on', async context => {
    const days = Number(context.req.query('days') ?? 30)
    if (!periods.includes(days)) return context.json({ error: 'invalid_request' }, 400)
    const now = Date.now()
    return context.json(await switchOnReport(db, { from: now - days * 86_400_000 }, now))
  })
  routes.post('/switch-on/loads', async context => {
    const refused = (detail: string, status: 400 | 413 = 400) => context.json({ error: 'load_refused', detail }, status)
    if (Number(context.req.header('content-length') ?? 0) > maxBytes + 65_536) return refused('This file is over 12 MB. Split it by date.', 413)
    const form = await context.req.raw.formData().catch(() => null)
    const file = form?.get('file'), text = (name: string) => { const value = form?.get(name); return typeof value === 'string' ? value.trim() : '' }
    if (!(file instanceof File) || !file.size) return refused('Choose a CSV or JSON file of what your scripts sent.')
    if (file.size > maxBytes) return refused('This file is over 12 MB. Split it by date.', 413)
    const source = text('source').slice(0, 120), offset = text('offset')
    if (!source) return refused('Name the script or tool this file came from.')
    if (offset && !zoneOffset.test(offset)) return refused('Write the time zone as an offset, such as +10:00.')
    const complete = text('complete') === 'yes', period = [text('from'), text('to')].map(value => value ? instant(value) : null)
    if (period.some(value => typeof value === 'string')) return refused('Choose the dates again.')
    const [from, to] = period as Array<number | null>
    if (from !== null && to !== null && from! >= to!) return refused('The first date must be before the last.')
    if (complete && (from === null || to === null)) return refused('Give the first and last date this file covers.')
    try {
      const content = await file.text(), now = Date.now()
      const rows = /^\s*\[/.test(content) ? readNewsletterCopies(content, { now }) : readOutsideCsv(content, { now, ...(offset ? { offset } : {}) })
      return context.json(await save({ source, fileName: file.name.slice(0, 200), loadedBy: context.get('operator').id, from: from!, to: to === null ? null : Math.min(to!, now), complete, file: rows }), 201)
    } catch (error) {
      if (error instanceof OutsideFileRefused) return refused(error.message)
      throw error
    }
  })
  /** The copy report inside an archive import. It speaks for one outside campaign, never for everything sent. */
  routes.post('/switch-on/archives/:id', async context => {
    const listed = (await archivesWithCopies(db)).find(archive => archive.id === context.req.param('id'))
    const service = createArchiveService(platform), archive = listed && await service.read(listed.id)
    const entry = archive && await service.originalReport(archive, newsletterCopiesPath, listed.ordinal).catch(() => null)
    if (!entry?.text) return context.json({ error: 'load_refused', detail: 'This import no longer holds its copy report. Load a fresh file.' }, 409)
    try {
      const rows = readNewsletterCopies(entry.text, { now: Date.now() })
      return context.json(await save({ source: listed!.name, fileName: listed!.name, loadedBy: context.get('operator').id, archiveId: listed!.id, from: null, to: null, complete: false, file: rows }), 201)
    } catch (error) {
      if (error instanceof OutsideFileRefused) return context.json({ error: 'load_refused', detail: error.message }, 400)
      throw error
    }
  })
  routes.delete('/switch-on/loads/:id', async context => {
    const { meta } = await removeLoad(db, context.req.param('id')).run()
    return meta.changes ? context.json({ removed: true }) : context.json({ error: 'not_found' }, 404)
  })
  return routes
}
