import { execFileSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

const fixture = (name: string) => resolve('tests/fixtures', name)
const python = process.env.PDF_TEST_PYTHON ??
  (existsSync('.toolchains/pdf-tests/bin/python') ? '.toolchains/pdf-tests/bin/python' : 'python3')

async function ready(page: Page) {
  await page.goto('/')
  await expect(page.locator('#engine-status')).toContainText('engine ready')
}

async function show(page: Page, name: string) {
  await page.getByLabel('Add PDF files').setInputFiles(fixture(name))
  await expect(page.locator('#documents li')).toHaveCount(1)
  await page.getByRole('button', { name: `Preview pages: ${name}`, exact: true }).click()
  await expect(page.locator('#thumbnail-grid canvas').first()).toBeVisible()
}

async function trackWorkers(page: Page, stallOnce: false | 'load' | 'render' = false) {
  await page.addInitScript((stallOnce) => {
    let active = 0
    let stalled = false
    const NativeWorker = window.Worker
    const update = () => { document.documentElement.dataset.activeWorkers = String(active) }
    window.Worker = class extends NativeWorker {
      private stopped = false
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options)
        active++
        update()
      }
      terminate() {
        if (!this.stopped) {
          this.stopped = true
          active--
          update()
        }
        super.terminate()
      }
      postMessage(message: { action?: string }, transfer: Transferable[]) {
        const action = stallOnce === 'render' ? 'GetOperatorList' : 'GetDocRequest'
        if (stallOnce && !stalled && message.action === action) {
          stalled = true
          document.documentElement.dataset.previewStalled = 'true'
          return
        }
        if (stallOnce === 'render' && message.action === 'Terminate') {
          document.documentElement.dataset.terminationStalled = 'true'
          return
        }
        super.postMessage(message, transfer)
      }
    }
  }, stallOnce)
}

test('previews cropped/rotated pages locally, supports keyboard close, and preserves merge selection', async ({
  page, context,
}, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await trackWorkers(page)
  await ready(page)
  const requests: string[] = []
  context.on('request', (request) => {
    if (/^https?:/.test(request.url())) requests.push(request.url())
  })
  await context.setOffline(true)
  await show(page, 'mixed.pdf')
  await expect(page.locator('#thumbnail-grid canvas')).toHaveCount(2)
  const range = page.getByLabel('Pages (for example 1-3, 5)')
  await range.fill('1')
  await page.getByRole('button', { name: 'Preview page 2', exact: true }).click()
  await expect(page.locator('#page-preview-status')).toHaveText('Page preview ready.')
  const canvas = page.locator('#page-preview-surface canvas')
  const pixels = await canvas.evaluate((element) => {
    const canvas = element as HTMLCanvasElement
    return { width: canvas.width, height: canvas.height, png: canvas.toDataURL().split(',')[1] }
  })
  expect(pixels.width * pixels.height).toBeLessThanOrEqual(2_000_000)
  expect(pixels.width).toBeLessThan(pixels.height)
  const output = testInfo.outputPath('preview.png')
  writeFileSync(output, Buffer.from(pixels.png, 'base64'))
  execFileSync(python, ['tests/check_pdf.py', '--preview', output, fixture('mixed.pdf'), '1'])
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await expect(page.getByRole('button', { name: 'Preview page 2', exact: true })).toBeFocused()
  await expect(range).toHaveValue('1')
  await page.getByRole('button', { name: 'Clear session', exact: true }).click()
  await expect(page.locator('#previews')).toBeHidden()
  await expect(page.locator('#previews canvas')).toHaveCount(0)
  await expect(page.locator('html')).toHaveAttribute('data-active-workers', '0')
  expect(requests).toEqual([])
  expect(errors).toEqual([])
  expect(await page.evaluate(async () => ({
    local: Object.keys(localStorage), session: Object.keys(sessionStorage),
    caches: await caches.keys(), databases: await indexedDB.databases(),
  }))).toEqual({ local: [], session: [], caches: [], databases: [] })
})

for (const name of ['inherited.pdf', 'images.pdf', 'jpeg2000.pdf']) {
  test(`renders ${name} with independent appearance comparison`, async ({ page, context }, testInfo) => {
    await ready(page)
    const requests: string[] = []
    context.on('request', (request) => {
      if (/^https?:/.test(request.url())) requests.push(request.url())
    })
    await context.setOffline(true)
    await show(page, name)
    await page.getByRole('button', { name: 'Preview page 1', exact: true }).click()
    await expect(page.locator('#page-preview-status')).toHaveText('Page preview ready.')
    const png = await page.locator('#page-preview-surface canvas').evaluate(
      (canvas) => (canvas as HTMLCanvasElement).toDataURL().split(',')[1],
    )
    const output = testInfo.outputPath('preview.png')
    writeFileSync(output, Buffer.from(png, 'base64'))
    execFileSync(python, ['tests/check_pdf.py', '--preview', output, fixture(name), '0'])
    expect(requests).toEqual([])
  })
}

test('loads thumbnails lazily, caps retained surfaces, and releases them on remove', async ({ page }) => {
  await trackWorkers(page)
  await ready(page)
  await show(page, 'many-pages.pdf')
  const grid = page.locator('#thumbnail-grid')
  await expect(grid.getByRole('button')).toHaveCount(45)
  expect(await grid.locator('canvas').count()).toBeLessThanOrEqual(12)
  for (const number of [8, 16, 24, 32, 40, 45]) {
    const button = grid.getByRole('button', { name: `Preview page ${number}`, exact: true })
    await button.scrollIntoViewIfNeeded()
    await expect(button.locator('canvas')).toBeVisible()
    expect(await grid.locator('canvas').count()).toBeLessThanOrEqual(12)
  }
  expect(await grid.locator('canvas').evaluateAll((canvases) =>
    canvases.reduce((sum, item) => {
      const canvas = item as HTMLCanvasElement
      return sum + canvas.width * canvas.height
    }, 0),
  )).toBeLessThanOrEqual(12 * 160 * 160)
  await page.getByRole('button', { name: 'Remove: many-pages.pdf', exact: true }).click()
  await expect(page.locator('#previews canvas')).toHaveCount(0)
  await expect(page.locator('html')).toHaveAttribute('data-active-workers', '0')
})

test('can repeatedly preview a reused stencil mask without accumulating scratch surfaces', async ({ page }) => {
  await ready(page)
  await show(page, 'repeated-mask.pdf')
  for (let attempt = 0; attempt < 15; attempt++) {
    await page.getByRole('button', { name: 'Preview page 1', exact: true }).click()
    await expect(page.locator('#page-preview-status')).toHaveText('Page preview ready.')
    await page.getByRole('button', { name: 'Close page preview', exact: true }).click()
    await expect(page.getByRole('dialog')).not.toBeVisible()
  }
})

test('previews a nine-megapixel scan admitted by inspection', async ({ page }) => {
  await ready(page)
  await show(page, 'scan.pdf')
  await page.getByRole('button', { name: 'Preview page 1', exact: true }).click()
  await expect(page.locator('#page-preview-status')).toHaveText('Page preview ready.')
})

test('rejects oversized inline images before allocating preview surfaces', async ({ page }) => {
  await trackWorkers(page)
  await ready(page)
  await page.getByLabel('Add PDF files').setInputFiles(fixture('huge-inline-image.pdf'))
  await expect(page.locator('#documents li')).toHaveCount(1)
  await page.getByRole('button', { name: 'Preview pages: huge-inline-image.pdf', exact: true }).click()
  await expect(page.locator('#preview-status')).toHaveText(
    'This PDF could not be previewed. Remove it and add it again to retry.',
  )
  await expect(page.locator('#previews canvas')).toHaveCount(0)
  await expect(page.locator('html')).toHaveAttribute('data-active-workers', '0')
  await page.getByRole('checkbox').check()
  await expect(page.getByRole('button', { name: 'Merge selected pages', exact: true })).toBeDisabled()
})

test('can close stalled preview loading, start again, and clear the session', async ({ page }) => {
  await trackWorkers(page, 'load')
  await ready(page)
  await page.getByLabel('Add PDF files').setInputFiles(fixture('mixed.pdf'))
  await expect(page.locator('#documents li')).toHaveCount(1)
  await page.getByRole('button', { name: 'Preview pages: mixed.pdf', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-preview-stalled', 'true')
  await page.getByRole('button', { name: 'Close previews', exact: true }).click()
  await expect(page.locator('#previews')).toBeHidden()
  await expect(page.locator('html')).toHaveAttribute('data-active-workers', '0')
  await page.getByRole('button', { name: 'Preview pages: mixed.pdf', exact: true }).click()
  await expect(page.locator('#thumbnail-grid canvas').first()).toBeVisible()
  await page.getByRole('button', { name: 'Clear session', exact: true }).click()
  await expect(page.locator('#previews canvas')).toHaveCount(0)
  await expect(page.locator('html')).toHaveAttribute('data-active-workers', '0')
})

for (const deadline of [false, true]) {
  test(`force-stops a stalled render and destruction after ${deadline ? 'the deadline' : 'closing'}`, async ({ page }) => {
    await trackWorkers(page, 'render')
    await ready(page)
    await page.getByLabel('Add PDF files').setInputFiles(fixture('mixed.pdf'))
    await expect(page.locator('#documents li')).toHaveCount(1)
    await page.clock.install()
    await page.getByRole('button', { name: 'Preview pages: mixed.pdf', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-preview-stalled', 'true')
    if (deadline) {
      await page.clock.runFor(30_001)
      await expect(page.locator('#preview-status')).toContainText('Preview timed out')
      await page.getByRole('checkbox').check()
      await expect(page.getByRole('button', { name: 'Merge selected pages', exact: true })).toBeDisabled()
    } else {
      await page.getByRole('button', { name: 'Close previews', exact: true }).click()
      await expect(page.locator('#previews')).toBeHidden()
    }
    await expect(page.locator('html')).toHaveAttribute('data-termination-stalled', 'true')
    await page.clock.runFor(251)
    await expect(page.locator('html')).toHaveAttribute('data-active-workers', '0')
    await expect(page.locator('#previews canvas')).toHaveCount(0)
  })
}

test('fails preparation clearly when a required local PDF.js asset is missing', async ({ page, context }) => {
  await context.route('**/pdfjs/**/standard_fonts/LiberationSans-Regular.ttf', (route) =>
    route.fulfill({ status: 404, body: 'Not found' }),
  )
  await page.goto('/')
  await expect(page.locator('#engine-status')).toContainText('Preview assets unavailable')
  await expect(page.getByLabel('Add PDF files')).toBeDisabled()
})

test('fails rather than substituting a font missing from the prepared asset map', async ({ page, context }) => {
  await trackWorkers(page)
  await context.route('**/pdfjs/**/manifest.json', async (route) => {
    const response = await route.fetch()
    const manifest = await response.json() as { files: { filename: string }[] }
    manifest.files = manifest.files.filter((file) => file.filename !== 'LiberationSans-Regular.ttf')
    await route.fulfill({ response, json: manifest })
  })
  await ready(page)
  await context.setOffline(true)
  await page.getByLabel('Add PDF files').setInputFiles(fixture('images.pdf'))
  await expect(page.locator('#documents li')).toHaveCount(1)
  await page.getByRole('button', { name: 'Preview pages: images.pdf', exact: true }).click()
  await expect(page.locator('#documents li')).toContainText('Preview failed')
  await expect(page.locator('#previews canvas')).toHaveCount(0)
  await expect(page.locator('html')).toHaveAttribute('data-active-workers', '0')
})

test('rejects oversized image dimensions before preview decoding', async ({ page }) => {
  await ready(page)
  await page.getByLabel('Add PDF files').setInputFiles(fixture('huge-image.pdf'))
  await expect(page.locator('#job-status')).toContainText('exceeds the provisional resource limits')
  await expect(page.locator('#documents li')).toHaveCount(0)
})

test('blocks export after a preview surface failure without retaining a worker', async ({ page }) => {
  await trackWorkers(page)
  await ready(page)
  await page.getByLabel('Add PDF files').setInputFiles(fixture('wide-image.pdf'))
  await expect(page.locator('#documents li')).toHaveCount(1)
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Preview pages: wide-image.pdf', exact: true }).click()
  await expect(page.locator('#preview-status')).toContainText('Preview surface limit exceeded')
  await expect(page.locator('#documents li')).toContainText('Preview failed')
  await expect(page.getByRole('checkbox')).not.toBeChecked()
  await page.getByRole('checkbox').check()
  await expect(page.getByRole('button', { name: 'Merge selected pages', exact: true })).toBeDisabled()
  await expect(page.locator('html')).toHaveAttribute('data-active-workers', '0')
  await expect(page.locator('#previews canvas')).toHaveCount(0)
  await page.getByRole('button', { name: 'Remove: wide-image.pdf', exact: true }).click()
  await expect(page.locator('#previews')).toBeHidden()
})
