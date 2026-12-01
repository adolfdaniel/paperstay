import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

const fixture = (name: string) => resolve('tests/fixtures', name)
async function ready(page: Page) {
  await page.goto('/')
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await page.getByLabel('Tool', { exact: true }).selectOption('ocr')
  await expect(page.locator('#ocr-engine-status')).toContainText('English OCR engine ready')
}
async function recognize(page: Page) {
  await page.locator('#acknowledge').check()
  await page.getByRole('button', { name: 'Recognize English text', exact: true }).click()
}

test('recognizes selected image-only pages offline and downloads UTF-8 text without persistence', async ({
  page, context,
}, info) => {
  await ready(page)
  const requests: string[] = []
  context.on('request', (request) => { if (/^https?:/.test(request.url())) requests.push(request.url()) })
  await context.setOffline(true)
  await page.locator('#files').setInputFiles(fixture('ocr-scanned.pdf'))
  await expect(page.locator('#documents > li')).toHaveCount(1)
  await page.getByLabel('Pages (for example 1-3, 5)').fill('2')
  await page.getByLabel('Output filename').fill('transcript.txt')
  await recognize(page)
  await expect(page.locator('#download')).toBeVisible()
  const text = await page.locator('#ocr-text').inputValue()
  expect(text).toContain('--- Page 2 ---')
  expect(text).toContain('SECOND SCANNED PAGE')
  expect(text).toContain('Keep this text local')
  expect(text).not.toContain('PAPERSTAY PRIVATE OCR')
  await expect(page.locator('#result-next')).toBeHidden()
  const pending = page.waitForEvent('download')
  await page.locator('#download').click()
  const download = await pending
  expect(download.suggestedFilename()).toBe('transcript.txt')
  const output = info.outputPath('recognized.txt')
  await download.saveAs(output)
  expect(readFileSync(output, 'utf8')).toBe(text)
  expect(requests).toEqual([])
  expect(await page.evaluate(async () => ({
    local: Object.keys(localStorage), session: Object.keys(sessionStorage),
    caches: await caches.keys(), databases: await indexedDB.databases(),
  }))).toEqual({ local: [], session: [], caches: [], databases: [] })
  await page.getByLabel('Pages (for example 1-3, 5)').fill('1')
  await expect(page.locator('#download')).toBeHidden()
  await expect(page.locator('#ocr-result')).toBeHidden()
  await expect(page.locator('#ocr-text')).toHaveValue('')
})

test('recognition works after preparing the application and reloading fully offline', async ({ page, context }) => {
  await ready(page)
  await page.getByRole('button', { name: 'Prepare offline', exact: true }).click()
  await expect(page.locator('#offline-status')).toContainText('Ready offline', { timeout: 120_000 })
  await context.setOffline(true)
  await page.reload()
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  const before = await page.evaluate(async () => {
    const names = await caches.keys()
    return Promise.all(names.map(async (name) => ({ name, urls: (await (await caches.open(name)).keys()).map((key) => key.url).sort() })))
  })
  await page.getByLabel('Tool', { exact: true }).selectOption('ocr')
  await page.locator('#files').setInputFiles(fixture('ocr-scanned.pdf'))
  await page.getByLabel('Pages (for example 1-3, 5)').fill('1')
  await recognize(page)
  await expect(page.locator('#download')).toBeVisible()
  await expect(page.locator('#ocr-text')).toHaveValue(/PAPERSTAY PRIVATE OCR/)
  expect(await page.evaluate(async () => {
    const names = await caches.keys()
    return Promise.all(names.map(async (name) => ({ name, urls: (await (await caches.open(name)).keys()).map((key) => key.url).sort() })))
  })).toEqual(before)
  expect(await page.evaluate(async () => indexedDB.databases())).toEqual([])
})

test('continues a generated PDF directly into OCR', async ({ page, context }) => {
  await ready(page)
  await context.setOffline(true)
  await page.getByLabel('Tool', { exact: true }).selectOption('merge')
  await page.locator('#files').setInputFiles(fixture('ocr-scanned.pdf'))
  await page.getByLabel('Pages (for example 1-3, 5)').fill('1')
  await page.locator('#acknowledge').check()
  await page.getByRole('button', { name: 'Merge selected pages', exact: true }).click()
  await expect(page.locator('#download')).toBeVisible()
  await page.getByLabel('Use this result in', { exact: true }).selectOption('ocr')
  await page.getByRole('button', { name: 'Continue with this PDF', exact: true }).click()
  await expect(page.getByLabel('Tool', { exact: true })).toHaveValue('ocr')
  await expect(page.locator('#documents')).toContainText('merged.pdf')
  await recognize(page)
  await expect(page.locator('#ocr-text')).toHaveValue(/Invoice total 12345/)
  await page.getByRole('button', { name: 'Back to previous step', exact: true }).click()
  await expect(page.getByLabel('Tool', { exact: true })).toHaveValue('merge')
  await expect(page.locator('#ocr-text')).toHaveValue('')
})

for (const action of ['Cancel', 'Clear session', 'timeout'] as const) {
  test(`${action} stops a stalled OCR worker and never publishes partial text`, async ({ page }) => {
    await page.addInitScript(() => {
      const Original = Worker
      let active = 0
      window.Worker = class extends Original {
        private stopped = false
        constructor(url: string | URL, options?: WorkerOptions) {
          super(url, options)
          document.documentElement.dataset.activeWorkers = String(++active)
        }
        terminate() {
          if (!this.stopped) {
            this.stopped = true
            document.documentElement.dataset.activeWorkers = String(--active)
          }
          super.terminate()
        }
        postMessage(message: { action?: string }, transfer: Transferable[]) {
          if (message.action === 'recognize' && !document.documentElement.dataset.allowOcr) {
            document.documentElement.dataset.ocrPosted = 'true'
            return
          }
          super.postMessage(message, transfer)
        }
      }
    })
    await ready(page)
    await page.locator('#files').setInputFiles(fixture('ocr-scanned.pdf'))
    await page.getByLabel('Pages (for example 1-3, 5)').fill('1')
    if (action === 'timeout') await page.clock.install()
    await recognize(page)
    await expect(page.locator('html')).toHaveAttribute('data-ocr-posted', 'true')
    if (action === 'timeout') await page.clock.runFor(120_001)
    else await page.getByRole('button', { name: action, exact: true }).click()
    await expect(page.locator('#job-status')).toContainText(action === 'Clear session' ? 'Session cleared'
      : action === 'timeout' ? 'timed out' : 'Cancelled')
    await expect(page.locator('html')).toHaveAttribute('data-active-workers', '0')
    await expect(page.locator('#download')).toBeHidden()
    await expect(page.locator('#ocr-text')).toHaveValue('')
    if (action === 'Clear session') await page.locator('#files').setInputFiles(fixture('ocr-scanned.pdf'))
    await page.evaluate(() => { document.documentElement.dataset.allowOcr = 'true' })
    await page.getByLabel('Pages (for example 1-3, 5)').fill('1')
    await recognize(page)
    await expect(page.locator('#ocr-text')).toHaveValue(/PAPERSTAY PRIVATE OCR/)
    await expect(page.locator('html')).toHaveAttribute('data-active-workers', '0')
  })
}

test('rejects excessive page counts and raster dimensions without an output', async ({ page }) => {
  await ready(page)
  await page.locator('#files').setInputFiles(fixture('many-pages.pdf'))
  await page.getByLabel('Pages (for example 1-3, 5)').fill('1-6')
  await recognize(page)
  await expect(page.locator('#job-status')).toContainText('up to 5 selected pages')
  await expect(page.locator('#download')).toBeHidden()
  await page.getByRole('button', { name: 'Clear session', exact: true }).click()
  await page.locator('#files').setInputFiles(fixture('large-page.pdf'))
  await recognize(page)
  await expect(page.locator('#job-status')).toContainText('pixel limit')
  await expect(page.locator('#download')).toBeHidden()
})

test('explains empty recognition and permits another scan', async ({ page }) => {
  await ready(page)
  await page.locator('#files').setInputFiles(fixture('ocr-blank.pdf'))
  await recognize(page)
  await expect(page.locator('#job-status')).toContainText('No text was recognized')
  await expect(page.locator('#download')).toBeHidden()
  await page.getByRole('button', { name: 'Clear session', exact: true }).click()
  await page.locator('#files').setInputFiles(fixture('ocr-scanned.pdf'))
  await page.getByLabel('Pages (for example 1-3, 5)').fill('1')
  await recognize(page)
  await expect(page.locator('#ocr-text')).toHaveValue(/Invoice total 12345/)
})

test('a stalled model download does not delay other tools and enables OCR when it completes', async ({ page }) => {
  let release!: () => void
  const paused = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/ocr/7.0.0/eng.traineddata.bin', async (route) => {
    await paused
    await route.continue()
  })
  try {
    await page.goto('/')
    await expect(page.locator('#engine-status')).toContainText('engine ready', { timeout: 5000 })
    await page.locator('#files').setInputFiles(fixture('ocr-scanned.pdf'))
    await page.getByLabel('Pages (for example 1-3, 5)').fill('1')
    await page.locator('#acknowledge').check()
    await page.getByRole('button', { name: 'Merge selected pages', exact: true }).click()
    await expect(page.locator('#download')).toBeVisible()
    await page.getByLabel('Tool', { exact: true }).selectOption('ocr')
    await expect(page.locator('#ocr-engine-status')).toContainText('Preparing')
    await expect(page.getByRole('button', { name: 'Recognize English text', exact: true })).toBeDisabled()
  } finally { release() }
  await expect(page.locator('#ocr-engine-status')).toContainText('English OCR engine ready')
  await recognize(page)
  await expect(page.locator('#ocr-text')).toHaveValue(/PAPERSTAY PRIVATE OCR/)
})

for (const problem of ['missing', 'corrupt']) {
  test(`${problem} OCR assets disable OCR without breaking existing PDF tools`, async ({ page }) => {
    await page.route('**/ocr/7.0.0/eng.traineddata.bin', (route) => route.fulfill({
      status: problem === 'missing' ? 404 : 200, body: 'not the pinned English model',
    }))
    await page.goto('/')
    await expect(page.locator('#engine-status')).toContainText('engine ready')
    await page.getByLabel('Tool', { exact: true }).selectOption('ocr')
    await expect(page.locator('#ocr-engine-status')).toContainText('unavailable')
    await page.locator('#files').setInputFiles(fixture('ocr-scanned.pdf'))
    await page.locator('#acknowledge').check()
    await expect(page.getByRole('button', { name: 'Recognize English text', exact: true })).toBeDisabled()
    await page.getByLabel('Tool', { exact: true }).selectOption('merge')
    await page.locator('#acknowledge').check()
    await page.getByRole('button', { name: 'Merge selected pages', exact: true }).click()
    await expect(page.locator('#download')).toBeVisible()
  })
}
