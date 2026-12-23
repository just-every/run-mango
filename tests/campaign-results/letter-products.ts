import { chromium, expect, type Page, type TestInfo } from '@playwright/test'
import { launchOptions } from '../support/browser.mjs'
import { catalogBlockContent } from '../../src/core/features/campaigns/catalog-blocks'
import { chosenCatalogEdge } from '../go-live/chosen-catalog-edge'
import { png } from '../support/images'
import { commit, newsletter } from './agent-newsletter'

const item = (n: number) => ({ productId: `gid://shopify/Product/${n}`, variantId: `gid://shopify/ProductVariant/${n * 10 + 1}` })
const block = (products: number[], empty: 'hide' | 'skip' = 'hide') => catalogBlockContent({ version: 1, provider: 'shopify',
  layout: products.length === 1 ? 'product' : 'product-grid', empty, items: products.map(item) })
const hostile = '<script>alert(1)</script> {{unsubscribe_url}} & "figs"'
const signing = { id: 'sign', class: 'commitment', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }

/** Every product a page or an email shows, in order: its picture, name, price and link. */
const products = () => [...document.querySelectorAll('h3')].filter(heading => heading.previousElementSibling?.tagName === 'IMG').map(heading => {
  const picture = heading.previousElementSibling!, price = heading.nextElementSibling!, link = price.nextElementSibling!.querySelector('a')!
  return { picture: picture.getAttribute('src'), size: [picture.getAttribute('width'), picture.getAttribute('height')], alt: picture.getAttribute('alt'),
    name: heading.textContent, price: price.textContent, link: link.getAttribute('href') ?? link.title }
})

/** An owner reads the letter with its products where the agent's request waits, and that same form leaves after the yes. */
export async function letterProducts(info: TestInfo) {
  // A frame in a process of its own asks for its pictures before the test can answer for the shop's picture host.
  const browser = await chromium.launch({ ...launchOptions, args: [...launchOptions.args, '--disable-features=IsolateSandboxedIframes'] })
  try { await readAndSend(await browser.newPage({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Australia/Brisbane' }), info) } finally { await browser.close() }
}

async function readAndSend(page: Page, info: TestInfo) {
  const shop = chosenCatalogEdge({ six: true })
  shop.title(162, hostile); shop.price(1601, '24.00')
  shop.delete(163); shop.unpublish(164); shop.stock(1651, 0)
  await newsletter(['reader@example.test'], async site => {
    await page.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.hostname === 'cdn.shopify.com') return route.fulfill({ contentType: 'image/png', body: Buffer.from(png(300, 240, url.pathname.length)) })
      if (url.origin !== site.origin) return route.abort()
      const response = await site.read(url.pathname + url.search)
      return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) })
    })
    const db = await site.database('DB')
    const { results: tables } = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf%' ESCAPE '\\'").all()
    const rows = async () => Object.fromEntries((await Promise.all(tables.map(async ({ name }) => [name, (await db.prepare(`SELECT count(*) n FROM "${name}"`).first()).n]))))
    const held = async (body: string) => {
      const args = commit(await site.draft({ body_html: body })), answer = await site.send(args)
      expect(answer.result.resultType).toBe('input_required')
      return { args, answer, id: answer.result._meta['com.runeditrun/approval'].id as string }
    }
    const open = async (id: string) => {
      expect((await page.goto(`${site.origin}/agents/approvals/${id}`))!.status()).toBe(200)
      return page.locator('[data-letter]').first().frameLocator('iframe')
    }
    await site.policy([{ id: 'all', class: '*', do: 'autonomous' }, signing])
    const request = await held(`<p>Hello {{displayName | fallback:"there"}}, this week’s basket:</p>${block([160])}<p>And the rest:</p>${block([161, 162, 163, 164, 165])}${block([163])}<p>See you Saturday.</p>`)
    expect(JSON.stringify(request.answer)).not.toMatch(/synthetic-mango|figs|MANGO_CATALOG/)

    const before = await rows(), sends = site.edge.sends.length, letter = await open(request.id)
    await expect(letter.locator('img')).toHaveCount(3)
    for (const picture of await letter.locator('img').all()) await expect(picture).toHaveJSProperty('naturalWidth', 300)
    const shown = await letter.locator('body').evaluate(products)
    expect(shown.map(({ name, price }) => [name, price])).toEqual([['synthetic-mango-160', 'AUD 24.00 AUD 30.00'], ['synthetic-mango-161', 'AUD 24.00 AUD 30.00'], [hostile, 'AUD 24.00 AUD 30.00']])
    for (const note of ['Left out: a product you chose. It, or the version of it that belongs here, is no longer in your shop.', 'Left out: synthetic-mango-164. It is not published in your shop.',
      'Left out: synthetic-mango-165. It is out of stock.', 'The letter goes out without this part.']) {
      await expect(letter.locator('body')).toContainText(note)
      await expect(page.locator('[data-approval-words]')).toContainText(note)
    }
    await expect(page.locator('[data-approval-words]')).toContainText('https://myshop.com/products/product-160')
    await expect(page.locator('[data-letter-read]')).toContainText('prices and stock are read again for each email')
    await expect(page.locator('main')).not.toContainText('MANGO_CATALOG')
    expect(await page.locator('main script').count()).toBe(0)
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await page.screenshot({ path: info.outputPath(`letter-${width}.png`), fullPage: true })
    }
    await page.goto(site.origin + '/agents')
    await expect(page.locator('main')).toContainText('[5 products from your shop, shown when you open this request in Mango]')
    // Reading writes nothing, sends nothing and asks the shop only for these products.
    expect(await rows()).toEqual(before)
    expect(site.edge.sends).toHaveLength(sends)

    // A new price alone never fails the yes. The letter leaves in the form that was shown, with the price of that moment.
    shop.price(1601, '36.00')
    expect((await site.decide(request.answer)).body.approval.state).toBe('executed')
    await site.tick()
    await expect.poll(() => site.marketing().length, { timeout: 30000 }).toBe(1)
    const sent = site.marketing()[0].body.content.find(part => part.type === 'text/html').value
    await page.goto('about:blank')
    await page.setContent(sent)
    const delivered = await page.evaluate(products)
    expect(delivered.map(product => ({ ...product, link: null }))).toEqual(shown.map((product, index) => ({ ...product, link: null, ...(index ? {} : { price: 'AUD 36.00 AUD 30.00' }) })))
    expect(sent).not.toMatch(/Note for you|synthetic-mango-16[45]/)

    const skipped = await held(`<p>Only these.</p>${block([164], 'skip')}`)
    await open(skipped.id)
    await expect(page.locator('[data-letter-stop]')).toContainText('no reader gets this letter')
    shop.fail()
    const silent = await open(skipped.id)
    await expect(silent.locator('body')).toContainText('Mango could not read them from your shop just now')
    await expect(page.locator('[data-letter-stop]')).toContainText('Mango could not read your shop just now')
    await page.screenshot({ path: info.outputPath('letter-shop-silent.png'), fullPage: true })
    // Nor does a shop that answers too slowly keep the owner from deciding.
    shop.slow(0)
    const long = await held(`<p>All of these.</p>${block([160, 161, 162])}${block([161, 162, 160])}`)
    shop.slow(5000)
    const opened = Date.now()
    await open(long.id)
    expect(Date.now() - opened).toBeLessThan(20000)
    await expect(page.locator('[data-letter-stop]').first()).toContainText('Mango could not read your shop just now')
  }, { shop })
}
