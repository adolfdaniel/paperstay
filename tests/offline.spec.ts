import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

const fixture = (name: string) => resolve('tests/fixtures', name)
const python = process.env.PDF_TEST_PYTHON ??
  (existsSync('.toolchains/pdf-tests/bin/python') ? '.toolchains/pdf-tests/bin/python' : 'python3')

test.setTimeout(180_000)

async function open(page: Page) {
  await page.goto('/')
  await expect(page.locator('#engine-status')).toContainText('engine ready')
}

async function prepare(page: Page) {
  await page.getByRole('button', { name: 'Prepare offline', exact: true }).click()
  await expect(page.locator('#offline-status')).toContainText('Ready offline', { timeout: 120_000 })
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
}

async function inventory(page: Page) {
  return page.evaluate(async () => {
    const result: { cache: string; url: string; sha256: string }[] = []
    for (const name of await caches.keys()) {
      const cache = await caches.open(name)
      for (const request of await cache.keys()) {
        const response = await cache.match(request)
        const bytes = await response!.arrayBuffer()
        const hash = await crypto.subtle.digest('SHA-256', bytes)
        result.push({
          cache: name, url: request.url,
          sha256: Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join(''),
        })
      }
    }
    return result.sort((a, b) => a.url.localeCompare(b.url))
  })
}

test('offers a browser installation prompt only after offline preparation', async ({ page }) => {
  await open(page)
  await expect(page.getByRole('button', { name: 'Install app', exact: true })).toBeHidden()
  await page.evaluate(() => {
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: async () => { document.documentElement.dataset.installPrompted = 'true' },
      userChoice: Promise.resolve({ outcome: 'accepted' }),
    })
    window.dispatchEvent(event)
  })
  await expect(page.getByRole('button', { name: 'Install app', exact: true })).toBeDisabled()
  await prepare(page)
  await page.getByRole('button', { name: 'Install app', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-install-prompted', 'true')
  await expect(page.getByRole('button', { name: 'Install app', exact: true })).toBeHidden()
})

test('explicit preparation survives an offline reload and every tool without storing documents', async ({
  page, context,
}, testInfo) => {
  await open(page)
  expect(await page.evaluate(async () => await caches.keys())).toEqual([])
  expect(await page.evaluate(async () => await navigator.serviceWorker.getRegistrations())).toEqual([])
  await prepare(page)
  const before = await inventory(page)
  expect(before.some((entry) => entry.url.endsWith('/wasm/pdf_core_bg.wasm'))).toBe(true)
  expect(before.some((entry) => entry.url.includes('/pdfjs/'))).toBe(true)
  expect(before.some((entry) => entry.url.endsWith('/__offline_ready__'))).toBe(true)
  await context.setOffline(true)
  await page.reload()
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await expect(page.locator('#offline-status')).toContainText('Ready offline')
  expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  const requests: string[] = []
  context.on('request', (request) => {
    if (/^https?:/.test(request.url())) requests.push(request.url())
  })

  for (const [tool, label, name] of [
    ['merge', 'Merge selected pages', 'merged.pdf'],
    ['extract', 'Extract selected pages', 'extracted.pdf'],
    ['split', 'Split selected pages', 'split.zip'],
    ['organize', 'Export organized PDF', 'organized.pdf'],
    ['images', 'Convert images to PDF', 'images.pdf'],
    ['raster', 'Export page images', 'page.png'],
  ] as const) {
    await page.getByLabel('Tool', { exact: true }).selectOption(tool)
    await page.locator('#files').setInputFiles(fixture(tool === 'images' ? 'oriented.jpg' : 'mixed.pdf'))
    await expect(page.locator('#documents > li')).toHaveCount(1)
    await expect(page.getByRole('button', { name: 'Prepare offline', exact: true })).toBeDisabled()
    if (tool === 'extract' || tool === 'raster') await page.getByLabel('Pages (for example 1-3, 5)').fill('2')
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: label, exact: true }).click()
    const link = page.locator('#download')
    await expect(link).toBeVisible()
    const pending = page.waitForEvent('download')
    await link.click()
    const output = testInfo.outputPath(name)
    await (await pending).saveAs(output)
    const args = tool === 'split' ? ['--split', output, fixture('mixed.pdf'), '0', '1']
      : tool === 'images' ? ['--image-pdf', output, 'image', 'portrait', fixture('oriented.jpg')]
        : tool === 'raster' ? ['--raster', output, fixture('mixed.pdf'), '1', '150', 'PNG']
          : [output, ...(tool === 'extract' ? [1] : [0, 1]).map((index) => `${fixture('mixed.pdf')}:${index}`)]
    execFileSync(python, ['tests/check_pdf.py', ...args])
    await page.getByRole('button', { name: 'Clear session', exact: true }).click()
  }
  expect(requests).toEqual([])
  expect(await inventory(page)).toEqual(before)
  expect(await page.evaluate(async () => ({
    local: Object.keys(localStorage), session: Object.keys(sessionStorage),
    databases: await indexedDB.databases(),
  }))).toEqual({ local: [], session: [], databases: [] })
})

test('eviction blocks a document job locally and explicit preparation repairs it', async ({ page, context }) => {
  await open(page)
  await prepare(page)
  await page.reload()
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await expect(page.locator('#offline-status')).toContainText('Ready offline')
  await page.getByLabel('Add PDF files').setInputFiles(fixture('mixed.pdf'))
  await expect(page.locator('#documents li')).toHaveCount(1)
  await page.evaluate(async () => {
    for (const name of await caches.keys()) {
      const cache = await caches.open(name)
      for (const request of await cache.keys()) {
        if (request.url.endsWith('/wasm/pdf_core_bg.wasm')) await cache.delete(request)
      }
    }
  })
  const requests: string[] = []
  context.on('request', (request) => { requests.push(request.url()) })
  await context.setOffline(true)
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Merge selected pages', exact: true }).click()
  await expect(page.locator('#offline-status')).toContainText('missing or incomplete')
  await expect(page.locator('#job-status')).toContainText('Prepare offline')
  await expect(page.locator('#download')).toBeHidden()
  expect(requests).toEqual([])
  await page.getByRole('button', { name: 'Clear session', exact: true }).click()
  await context.setOffline(false)
  await prepare(page)
  await context.setOffline(true)
  await page.reload()
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await expect(page.locator('#offline-status')).toContainText('Ready offline')
})

test('an interrupted initial installation never publishes readiness and can be retried', async ({ page, context }) => {
  await open(page)
  // Initial in-memory engine loading is complete; fail only the explicit worker installation.
  await context.route('**/wasm/pdf_core_bg.wasm', (route) => route.abort())
  await page.getByRole('button', { name: 'Prepare offline', exact: true }).click()
  await expect(page.locator('#offline-status')).toContainText('missing or incomplete', { timeout: 120_000 })
  expect((await inventory(page)).some((entry) => entry.url.endsWith('/__offline_ready__'))).toBe(false)
  await context.unroute('**/wasm/pdf_core_bg.wasm')
  await prepare(page)
  await context.setOffline(true)
  await page.reload()
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await expect(page.locator('#offline-status')).toContainText('Ready offline')
})

test('controlled asset misses fail closed without a network fallback', async ({ page, context }) => {
  await open(page)
  await prepare(page)
  await page.reload()
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await expect(page.locator('#offline-status')).toContainText('Ready offline')
  const missing = await page.evaluate(async () => {
    for (const name of await caches.keys()) {
      const cache = await caches.open(name)
      for (const request of await cache.keys()) {
        if (request.url.endsWith('/wasm/pdf_core_bg.wasm')) {
          await cache.put(request, new Response('corrupt application asset'))
          return request.url
        }
      }
    }
    throw new Error('Missing fixture cache')
  })
  const network: string[] = []
  await context.route('**/wasm/pdf_core_bg.wasm', (route) => {
    network.push(route.request().url())
    return route.abort()
  })
  expect(await page.evaluate(async (url) => (await fetch(url)).status, missing)).toBe(503)
  expect(network).toEqual([])
  await expect(page.locator('#offline-status')).toContainText('missing or incomplete')
})

test('complete cache eviction exposes explicit recovery instead of trapping navigation', async ({ page }) => {
  await open(page)
  await prepare(page)
  await page.reload()
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await page.evaluate(async () => {
    for (const name of await caches.keys()) await caches.delete(name)
  })
  await page.reload()
  await expect(page.getByRole('button', { name: 'Repair offline application', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Repair offline application', exact: true }).click()
  await expect(page.locator('#engine-status')).toContainText('engine ready', { timeout: 120_000 })
  await expect(page.locator('#offline-status')).toContainText('Ready offline')
})

test('a root installation does not hijack unrelated pages on a shared origin', async ({ page, context }) => {
  await open(page)
  await prepare(page)
  await page.reload()
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await context.route('**/other-page-script.js', (route) => route.fulfill({
    contentType: 'text/javascript', body: 'document.documentElement.dataset.otherPageLoaded = "true"',
  }))
  await context.route('**/unrelated-site-page', (route) => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><h1>Other page</h1><script src="/other-page-script.js"></script>',
  }))
  const response = await page.goto('/unrelated-site-page')
  expect(response!.status()).toBe(200)
  await expect(page.getByRole('heading', { name: 'Other page', exact: true })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-other-page-loaded', 'true')
})

test('does not query an unrelated service worker as if it were the app installation', async ({ page, context }) => {
  await context.route('**/unrelated-worker.js', (route) => route.fulfill({
    contentType: 'text/javascript', body: 'self.addEventListener("fetch", () => {})',
  }))
  await open(page)
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/unrelated-worker.js', { scope: '/' })
    await navigator.serviceWorker.ready
  })
  await page.reload()
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await expect(page.locator('#offline-status')).toContainText('Not prepared')
  expect(await page.evaluate(async () => await caches.keys())).toEqual([])
})

test('a replacement worker waits while jobs run in two old-worker tabs', async ({ page, context }) => {
  await context.addInitScript(() => {
    const original = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (
      message: { job?: { type: string } }, transfer: Transferable[],
    ) {
      if (message.job?.type === 'merge') return
      original.call(this, message, transfer)
    }
  })
  await open(page)
  await prepare(page)
  await page.reload()
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await expect(page.locator('#offline-status')).toContainText('Ready offline')
  const second = await context.newPage()
  await open(second)
  const originalController = await page.evaluate(() => navigator.serviceWorker.controller!.scriptURL)
  for (const tab of [page, second]) {
    await tab.getByLabel('Add PDF files').setInputFiles(fixture('mixed.pdf'))
    await expect(tab.locator('#documents li')).toHaveCount(1)
    await tab.getByRole('checkbox').check()
    await tab.getByRole('button', { name: 'Merge selected pages', exact: true }).click()
    await expect(tab.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled()
  }
  // A distinct script URL forces the real replacement lifecycle without a second build.
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.register('/sw.js?replacement-test=1', {
      scope: '/', updateViaCache: 'none',
    })
    const worker = registration.installing ?? registration.waiting
    if (!worker) throw new Error('Replacement worker was not created')
    if (worker.state !== 'installed' && worker.state !== 'activated') {
      await new Promise<void>((resolve, reject) => {
        worker.addEventListener('statechange', () => {
          if (worker.state === 'installed' || worker.state === 'activated') resolve()
          if (worker.state === 'redundant') reject(new Error('Replacement installation failed'))
        })
      })
    }
  })
  for (const tab of [page, second]) {
    expect(await tab.evaluate(() => navigator.serviceWorker.controller!.scriptURL)).toBe(originalController)
    expect(await tab.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration())?.waiting))).toBe(true)
    await expect(tab.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled()
    await expect(tab.locator('#documents li')).toHaveCount(1)
    await tab.getByRole('button', { name: 'Clear session', exact: true }).click()
  }
  expect(await page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration())?.waiting))).toBe(true)
})
