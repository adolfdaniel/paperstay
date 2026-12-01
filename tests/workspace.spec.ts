import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page, TestInfo } from '@playwright/test'

const fixture = (name: string) => resolve('tests/fixtures', name)
const python = process.env.PDF_TEST_PYTHON ??
  (existsSync('.toolchains/pdf-tests/bin/python') ? '.toolchains/pdf-tests/bin/python' : 'python3')

async function exportPdf(page: Page, info: TestInfo, action: string, name: string) {
  await page.locator('#acknowledge').check()
  await page.getByRole('button', { name: action, exact: true }).click()
  await expect(page.locator('#download')).toBeVisible()
  const pending = page.waitForEvent('download')
  await page.locator('#download').click()
  const output = info.outputPath(name)
  await (await pending).saveAs(output)
  return output
}

test('tool navigation and the compact picker stay in sync without discarding files or names', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await page.locator('#files').setInputFiles(resolve('tests/fixtures/mixed.pdf'))
  await expect(page.locator('#documents > li')).toHaveCount(1)
  await page.getByLabel('Output filename').fill('my-document.pdf')
  await page.locator('#acknowledge').check()
  await page.getByRole('button', { name: 'Merge selected pages', exact: true }).click()
  await expect(page.locator('#download')).toBeVisible()
  const output = await page.locator('#download').getAttribute('href')
  await page.getByRole('button', { name: 'Preview pages: mixed.pdf', exact: true }).click()
  await expect(page.locator('#thumbnail-grid canvas').first()).toBeVisible()
  await page.getByRole('button', { name: 'Use Merge PDFs', exact: true }).click()
  await expect(page.locator('#previews')).toBeVisible()
  await expect(page.locator('#download')).toHaveAttribute('href', output!)
  await expect(page.locator('#acknowledge')).toBeChecked()
  const extract = page.getByRole('button', { name: 'Use Extract pages', exact: true })
  await extract.focus()
  await page.keyboard.press('Enter')
  await expect(extract).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByLabel('Tool', { exact: true })).toHaveValue('extract')
  await expect(page.getByRole('heading', { name: 'Extract pages', exact: true })).toBeVisible()
  await expect(page.locator('#documents > li')).toHaveCount(1)
  await expect(page.getByLabel('Output filename')).toHaveValue('my-document.pdf')
  await page.getByLabel('Tool', { exact: true }).selectOption('split')
  await expect(page.getByRole('button', { name: 'Use Split PDF', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(extract).toHaveAttribute('aria-pressed', 'false')
})

test('keeps long filenames, editing controls, and export usable on narrow screens', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  const name = `${'a-long-document-name-'.repeat(8)}.pdf`
  await page.getByLabel('Tool', { exact: true }).selectOption('organize')
  await page.locator('#files').setInputFiles({
    name, mimeType: 'application/pdf', buffer: readFileSync(resolve('tests/fixtures/mixed.pdf')),
  })
  await expect(page.locator('#documents > li')).toHaveCount(1)
  await expect(page.getByText('Text page controls', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: `Preview pages: ${name}`, exact: true }).click()
  await expect(page.locator('#thumbnail-grid canvas').first()).toBeVisible()
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await expect(page.getByRole('button', { name: 'Export organized PDF', exact: true })).toBeVisible()
  }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(page.locator('#workspace')).toHaveCSS('animation-name', 'none')
})

test('follows system appearance, remembers an override, and leaves PDF colors unchanged', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/')
  const appearance = page.getByLabel('Appearance', { exact: true })
  await expect(appearance).toHaveValue('system')
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(17, 26, 23)')
  await appearance.selectOption('light')
  await page.reload()
  await expect(appearance).toHaveValue('light')
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(245, 244, 238)')
  await appearance.selectOption('system')
  expect(await page.evaluate(() => localStorage.getItem('paperstay-appearance'))).toBeNull()
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(17, 26, 23)')
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(245, 244, 238)')
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await page.locator('#files').setInputFiles(fixture('mixed.pdf'))
  await page.getByRole('button', { name: 'Preview pages: mixed.pdf', exact: true }).click()
  const canvas = page.locator('#thumbnail-grid canvas').first()
  await expect(canvas).toBeVisible()
  const before = await canvas.evaluate((surface: HTMLCanvasElement) => surface.toDataURL())
  await appearance.selectOption('dark')
  await expect(canvas).toHaveCSS('filter', 'none')
  expect(await canvas.evaluate((surface: HTMLCanvasElement) => surface.toDataURL())).toBe(before)
  await expect(page.getByRole('checkbox', { name: 'Select page 1', exact: true })).toBeVisible()
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await expect(appearance).toBeVisible()
  }
})

test('applies saved appearance before the application bundle finishes downloading', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.addInitScript(() => localStorage.setItem('paperstay-appearance', 'light'))
  let release!: () => void
  const paused = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/assets/index-*.js', async (route) => {
    await paused
    await route.continue()
  })
  try {
    await page.goto('/', { waitUntil: 'commit' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(245, 244, 238)')
    await expect(page.getByText('Opening your local workspace...', { exact: true })).toBeVisible()
  } finally { release() }
  await expect(page.locator('#engine-status')).toContainText('engine ready')
})

test('appearance remains usable when browser storage is blocked', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() { throw new DOMException('Storage blocked', 'SecurityError') },
    })
  })
  await page.goto('/')
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await page.getByLabel('Appearance', { exact: true }).selectOption('dark')
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(17, 26, 23)')
  await page.getByLabel('Appearance', { exact: true }).selectOption('light')
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(245, 244, 238)')
})

test('chains actual PDF results offline, preserves edits, and retains only one previous step', async ({
  page, context,
}, info) => {
  await page.goto('/')
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await page.getByLabel('Appearance', { exact: true }).selectOption('dark')
  const requests: string[] = []
  context.on('request', (request) => { if (/^https?:/.test(request.url())) requests.push(request.url()) })
  await context.setOffline(true)
  await page.locator('#files').setInputFiles([fixture('mixed.pdf'), fixture('inherited.pdf')])
  await expect(page.locator('#documents > li')).toHaveCount(2)
  const ranges = page.getByLabel('Pages (for example 1-3, 5)')
  await ranges.nth(0).fill('2')
  await ranges.nth(1).fill('1')
  await page.getByLabel('Output filename').fill('working.pdf')
  const merged = await exportPdf(page, info, 'Merge selected pages', 'merged.pdf')
  execFileSync(python, ['tests/check_pdf.py', merged, `${fixture('mixed.pdf')}:1`, `${fixture('inherited.pdf')}:0`])
  await page.getByLabel('Use this result in', { exact: true }).selectOption('organize')
  await page.getByRole('button', { name: 'Continue with this PDF', exact: true }).click()
  await expect(page.getByLabel('Tool', { exact: true })).toHaveValue('organize')
  await expect(page.locator('#documents > li')).toHaveCount(1)
  await expect(page.locator('#documents')).toContainText('working.pdf')
  await expect(page.locator('#download')).toBeHidden()
  await expect(page.locator('#acknowledge')).not.toBeChecked()
  await expect(page.locator('#thumbnail-grid .page-card')).toHaveCount(2)
  const grid = page.locator('#thumbnail-grid')
  await grid.getByRole('button', { name: 'Rotate clockwise: page 1', exact: true }).click()
  await grid.getByRole('button', { name: 'Delete: page 2', exact: true }).click()
  const organized = await exportPdf(page, info, 'Export organized PDF', 'organized.pdf')
  execFileSync(python, ['tests/check_pdf.py', '--organized', organized, merged, '0:90'])
  await page.getByLabel('Use this result in', { exact: true }).selectOption('extract')
  await page.getByRole('button', { name: 'Continue with this PDF', exact: true }).click()
  await expect(page.getByLabel('Tool', { exact: true })).toHaveValue('extract')
  await expect(page.locator('#documents')).toContainText('organized.pdf')
  await expect(page.getByLabel('Pages (for example 1-3, 5)')).toHaveValue('1-1')
  const extracted = await exportPdf(page, info, 'Extract selected pages', 'extracted.pdf')
  execFileSync(python, ['tests/check_pdf.py', extracted, `${organized}:0`])
  await page.getByRole('button', { name: 'Back to previous step', exact: true }).click()
  await expect(page.getByLabel('Tool', { exact: true })).toHaveValue('organize')
  await expect(page.getByLabel('Output filename')).toHaveValue('organized.pdf')
  await expect(page.locator('#documents')).toContainText('working.pdf')
  await page.getByText('Text page controls', { exact: true }).click()
  const plan = page.getByRole('list', { name: 'Working page order' }).getByRole('listitem')
  await expect(plan).toHaveCount(1)
  await expect(plan).toContainText('Page 1 (+90 degrees)')
  await expect(page.getByRole('button', { name: 'Back to previous step', exact: true })).toBeHidden()
  expect(requests).toEqual([])
  expect(await page.evaluate(async () => ({
    local: Object.fromEntries(Object.entries(localStorage)), session: Object.keys(sessionStorage),
    caches: await caches.keys(), databases: await indexedDB.databases(),
  }))).toEqual({ local: { 'paperstay-appearance': 'dark' }, session: [], caches: [], databases: [] })
  await page.getByRole('button', { name: 'Clear session', exact: true }).click()
  await expect(page.locator('#documents > li')).toHaveCount(0)
  await expect(page.locator('#result-next')).toBeHidden()
})

test('continues an image PDF as a PDF and restores the original image workspace', async ({ page }, info) => {
  await page.goto('/')
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await page.getByLabel('Tool', { exact: true }).selectOption('images')
  await page.locator('#files').setInputFiles(fixture('transparent.png'))
  await page.getByLabel('Image PDF page size', { exact: true }).selectOption('a4')
  await page.getByLabel('Output filename').fill('photos.pdf')
  const imagePdf = await exportPdf(page, info, 'Convert images to PDF', 'images.pdf')
  await page.getByLabel('Use this result in', { exact: true }).selectOption('extract')
  await page.getByRole('button', { name: 'Continue with this PDF', exact: true }).click()
  await expect(page.getByLabel('Tool', { exact: true })).toHaveValue('extract')
  await expect(page.locator('#documents')).toContainText('photos.pdf')
  const extracted = await exportPdf(page, info, 'Extract selected pages', 'extracted-image.pdf')
  execFileSync(python, ['tests/check_pdf.py', extracted, `${imagePdf}:0`])
  await page.getByRole('button', { name: 'Back to previous step', exact: true }).click()
  await expect(page.getByLabel('Tool', { exact: true })).toHaveValue('images')
  await expect(page.locator('#documents')).toContainText('transparent.png')
  await expect(page.getByLabel('Image PDF page size', { exact: true })).toHaveValue('a4')
  await expect(page.getByLabel('Output filename')).toHaveValue('photos.pdf')
})

test('Clear session releases a retained previous step even after its active result is removed', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await page.locator('#files').setInputFiles(fixture('mixed.pdf'))
  await page.locator('#acknowledge').check()
  await page.getByRole('button', { name: 'Merge selected pages', exact: true }).click()
  await expect(page.locator('#download')).toBeVisible()
  await page.getByRole('button', { name: 'Continue with this PDF', exact: true }).click()
  await expect(page.getByLabel('Tool', { exact: true })).toHaveValue('organize')
  await page.getByRole('button', { name: 'Remove: merged.pdf', exact: true }).click()
  await expect(page.locator('#documents > li')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Back to previous step', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Prepare offline', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Clear session', exact: true }).click()
  await expect(page.locator('#previous-step')).toBeHidden()
  await expect(page.locator('#documents > li')).toHaveCount(0)
  await expect(page.locator('#download')).toBeHidden()
  await expect(page.getByRole('button', { name: 'Prepare offline', exact: true })).toBeEnabled()
})

for (const action of ['Cancel', 'Clear session', 'timeout'] as const) {
  test(`${action} during result admission never partially replaces the workspace`, async ({ page }) => {
    await page.addInitScript(() => {
      const original = Worker.prototype.postMessage
      Worker.prototype.postMessage = function (
        message: { job?: { type: string } }, transfer: Transferable[],
      ) {
        if (message.job?.type === 'inspect' && document.documentElement.dataset.holdInspection) {
          document.documentElement.dataset.inspectionPosted = 'true'
          return
        }
        original.call(this, message, transfer)
      }
    })
    await page.goto('/')
    await expect(page.locator('#engine-status')).toContainText('engine ready')
    await page.locator('#files').setInputFiles(fixture('mixed.pdf'))
    await page.getByLabel('Pages (for example 1-3, 5)').fill('2')
    await page.locator('#acknowledge').check()
    await page.getByRole('button', { name: 'Merge selected pages', exact: true }).click()
    await expect(page.locator('#download')).toBeVisible()
    const url = await page.locator('#download').getAttribute('href')
    await page.evaluate(() => { document.documentElement.dataset.holdInspection = 'true' })
    if (action === 'timeout') await page.clock.install()
    await page.getByRole('button', { name: 'Continue with this PDF', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-inspection-posted', 'true')
    await expect(page.getByRole('button', { name: 'Continue with this PDF', exact: true })).toBeDisabled()
    if (action === 'timeout') await page.clock.runFor(30_001)
    else await page.getByRole('button', { name: action, exact: true }).click()
    if (action === 'Clear session') {
      await expect(page.locator('#documents > li')).toHaveCount(0)
      await expect(page.locator('#download')).toBeHidden()
      await expect(page.locator('#result-next')).toBeHidden()
    } else {
      await expect(page.locator('#job-status')).toContainText('workspace and download are unchanged')
      await expect(page.getByLabel('Tool', { exact: true })).toHaveValue('merge')
      await expect(page.locator('#documents')).toContainText('mixed.pdf')
      await expect(page.getByLabel('Pages (for example 1-3, 5)')).toHaveValue('2')
      await expect(page.locator('#download')).toHaveAttribute('href', url!)
      await expect(page.getByRole('button', { name: 'Continue with this PDF', exact: true })).toBeEnabled()
    }
    await expect(page.getByRole('button', { name: 'Back to previous step', exact: true })).toBeHidden()
  })
}

test('does not offer PDF continuation for a ZIP result', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await page.getByLabel('Tool', { exact: true }).selectOption('split')
  await page.locator('#files').setInputFiles(fixture('mixed.pdf'))
  await page.locator('#acknowledge').check()
  await page.getByRole('button', { name: 'Split selected pages', exact: true }).click()
  await expect(page.locator('#download')).toBeVisible()
  await expect(page.locator('#result-next')).toBeHidden()
})

test('keeps an oversized PDF downloadable without allowing it to bypass the next input limit', async ({ page }) => {
  await page.addInitScript(() => {
    const OriginalBlob = Blob
    window.Blob = class extends OriginalBlob {
      constructor(parts: BlobPart[] = [], options: BlobPropertyBag = {}) {
        super(options.type === 'application/pdf' ? [...parts, new Uint8Array(20 * 1024 * 1024)] : parts, options)
      }
    }
  })
  await page.goto('/')
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await page.locator('#files').setInputFiles(fixture('mixed.pdf'))
  await page.locator('#acknowledge').check()
  await page.getByRole('button', { name: 'Merge selected pages', exact: true }).click()
  await expect(page.locator('#download')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Continue with this PDF', exact: true })).toBeDisabled()
  await expect(page.locator('#continue-note')).toContainText('20 MiB input limit')
  await expect(page.locator('#documents')).toContainText('mixed.pdf')
})
