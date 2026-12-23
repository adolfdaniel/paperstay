import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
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

type ReadControl = {
  names: string[]
  held: string[]
  hold: boolean
  progress(name: string, loaded: number): void
  finish(name: string): void
  fail(name: string): void
}
type ReadWindow = Window & { reads: ReadControl }

async function openWithHeldReads(page: Page, tool = 'merge') {
  await page.addInitScript(() => {
    const { readAsArrayBuffer, abort } = FileReader.prototype
    const held = new Map<string, { reader: FileReader; blob: Blob; aborted: boolean }>()
    const reads: ReadControl = {
      names: [], held: [], hold: false,
      progress: (name, loaded) => {
        const { reader, blob } = held.get(name)!
        reader.dispatchEvent(new ProgressEvent('progress', { lengthComputable: true, loaded, total: blob.size }))
      },
      finish: (name) => readAsArrayBuffer.call(held.get(name)!.reader, held.get(name)!.blob),
      fail: (name) => { held.get(name)!.reader.dispatchEvent(new ProgressEvent('error')) },
    }
    ;(window as unknown as ReadWindow).reads = reads
    FileReader.prototype.readAsArrayBuffer = function (blob) {
      const { name } = blob as File
      reads.names.push(name)
      if (!reads.hold) return readAsArrayBuffer.call(this, blob)
      reads.held.push(name)
      held.set(name, { reader: this, blob, aborted: false })
    }
    FileReader.prototype.abort = function () {
      const entry = [...held.values()].find(({ reader }) => reader === this)
      if (!entry || this.readyState !== FileReader.EMPTY) return abort.call(this)
      if (!entry.aborted) this.dispatchEvent(new ProgressEvent('abort'))
      entry.aborted = true
    }
    const post = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (message: { job?: { type: string } }, transfer: Transferable[]) {
      if (message.job?.type === 'inspect' && document.documentElement.dataset.holdInspection) {
        document.documentElement.dataset.inspectionPosted = 'true'
        return
      }
      post.call(this, message, transfer)
    }
  })
  await page.goto('/')
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await page.getByLabel('Tool', { exact: true }).selectOption(tool)
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') })
  await page.clock.pauseAt(new Date('2026-01-01T01:00:00Z'))
}

const holdReads = (page: Page, hold: boolean) =>
  page.evaluate((value) => { (window as unknown as ReadWindow).reads.hold = value }, hold)
const heldReads = (page: Page) => page.evaluate(() => (window as unknown as ReadWindow).reads.held)
const readCount = (page: Page, name: string) => page.evaluate((wanted) =>
  (window as unknown as ReadWindow).reads.names.filter((entry) => entry === wanted).length, name)
const readProgress = (page: Page, name: string, loaded: number) => page.evaluate(([target, bytes]) =>
  (window as unknown as ReadWindow).reads.progress(target, bytes), [name, loaded] as const)
const finishRead = (page: Page, name: string) =>
  page.evaluate((target) => (window as unknown as ReadWindow).reads.finish(target), name)
const failRead = (page: Page, name: string) =>
  page.evaluate((target) => (window as unknown as ReadWindow).reads.fail(target), name)

test('shows byte progress for each file and explains a stalled cloud read', async ({ page }) => {
  await openWithHeldReads(page)
  await holdReads(page, true)
  await page.locator('#files').setInputFiles([fixture('mixed.pdf'), fixture('inherited.pdf')])
  await expect.poll(() => heldReads(page)).toEqual(['mixed.pdf'])
  const loading = page.locator('#file-loading')
  const progress = page.getByRole('progressbar')
  const detail = page.locator('#file-loading-detail')
  await page.clock.runFor(199)
  await expect(loading).toBeHidden()
  await page.clock.runFor(1)
  await expect(loading).toBeVisible()
  await expect(progress).toHaveAccessibleName('Loading mixed.pdf (1 of 2)')
  await expect(progress).not.toHaveAttribute('value')
  await page.clock.runFor(1_300)
  await expect(detail).toContainText('it may still be downloading')
  await expect(page.locator('#job-status')).toContainText('it may still be downloading')
  await expect(progress).not.toHaveAttribute('value')

  const { size } = statSync(fixture('mixed.pdf'))
  await readProgress(page, 'mixed.pdf', 10_240)
  await expect(progress).toHaveJSProperty('value', 10_240)
  await expect(progress).toHaveJSProperty('max', size)
  await expect(detail).toHaveText(`10 KiB of ${Math.round(size / 1024)} KiB`)
  await page.clock.runFor(1_500)
  await expect(detail).toContainText('Waiting for file data.')
  await expect(progress).toHaveJSProperty('value', 10_240)
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
    await page.setViewportSize({ width: 320, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }

  await finishRead(page, 'mixed.pdf')
  await expect(progress).toHaveAccessibleName('Loading inherited.pdf (2 of 2)')
  await expect(progress).not.toHaveAttribute('value')
  await expect(progress).toHaveCSS('animation-name', 'none')
  await finishRead(page, 'inherited.pdf')
  await expect(page.locator('#documents > li')).toHaveCount(2)
  await expect(loading).toBeHidden()
  await expect(page.locator('#job-status')).toContainText('Files added.')
})

test('waits for slow cloud data, and times out only after five minutes without any', async ({ page }) => {
  await openWithHeldReads(page)
  await holdReads(page, true)
  await page.locator('#files').setInputFiles(fixture('mixed.pdf'))
  await expect.poll(() => heldReads(page)).toEqual(['mixed.pdf'])
  await page.clock.runFor(31_000)
  await expect(page.locator('#file-loading')).toBeVisible()
  await page.clock.runFor(200_000)
  await readProgress(page, 'mixed.pdf', 10_240)
  await page.clock.runFor(299_000)
  await expect(page.locator('#file-loading')).toBeVisible()
  await page.clock.runFor(1_000)
  const text = 'mixed.pdf: No file data arrived for 5 minutes. If it is in iCloud Drive or another cloud folder, download it to this device, then add it again.'
  await expect(page.locator('#file-message')).toHaveText(text)
  await expect(page.locator('#job-status')).toHaveText(text)
  await expect(page.locator('#file-loading')).toBeHidden()
  await holdReads(page, false)
  await page.locator('#files').setInputFiles(fixture('inherited.pdf'))
  await expect(page.locator('#documents > li')).toHaveCount(1)
  await expect(page.locator('#file-message')).toBeEmpty()
})

test('loads slow images once, and ignores events from cancelled or cleared reads', async ({ page }) => {
  await openWithHeldReads(page, 'images')
  await page.locator('#files').setInputFiles(fixture('transparent.png'))
  await expect(page.locator('#documents > li')).toHaveCount(1)
  await holdReads(page, true)
  await page.locator('#files').setInputFiles(fixture('progressive.jpg'))
  await expect.poll(() => heldReads(page)).toEqual(['progressive.jpg'])
  await page.clock.runFor(31_000)
  await holdReads(page, false)
  await finishRead(page, 'progressive.jpg')
  await expect(page.locator('#documents > li')).toHaveCount(2)
  expect(await readCount(page, 'progressive.jpg')).toBe(1)

  await holdReads(page, true)
  await page.locator('#files').setInputFiles(fixture('oriented.jpg'))
  await expect.poll(() => heldReads(page)).toEqual(['progressive.jpg', 'oriented.jpg'])
  await page.clock.runFor(200)
  await page.getByRole('button', { name: 'Cancel loading', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('#file-message')).toHaveText('Cancelled. Your input files are unchanged.')
  await expect(page.locator('#file-loading')).toBeHidden()
  await expect(page.locator('#files')).toBeFocused()
  await expect(page.locator('#documents > li')).toHaveCount(2)

  await page.locator('#files').setInputFiles(fixture('oriented.jpg'))
  await expect.poll(async () => (await heldReads(page)).length).toBe(3)
  await page.getByRole('button', { name: 'Clear session', exact: true }).click()
  await page.locator('#files').setInputFiles(fixture('transparent.png'))
  await expect.poll(async () => (await heldReads(page)).length).toBe(4)
  await page.clock.runFor(200)
  await readProgress(page, 'oriented.jpg', 400)
  await finishRead(page, 'oriented.jpg')
  await page.clock.runFor(31_000)
  const progress = page.getByRole('progressbar')
  await expect(progress).toHaveAccessibleName('Loading transparent.png (1 of 1)')
  await expect(progress).not.toHaveAttribute('value')
  await finishRead(page, 'transparent.png')
  await expect(page.locator('#documents > li')).toHaveCount(1)
  await expect(page.locator('#documents')).toContainText('transparent.png')
})

test('still stops a stuck inspection after 30 seconds', async ({ page }) => {
  await openWithHeldReads(page)
  await page.evaluate(() => { document.documentElement.dataset.holdInspection = 'true' })
  await page.locator('#files').setInputFiles(fixture('mixed.pdf'))
  await expect(page.locator('html')).toHaveAttribute('data-inspection-posted', 'true')
  await page.clock.runFor(29_000)
  await expect(page.locator('#file-loading-detail')).toHaveText('Checking your files locally...')
  await expect(page.locator('#file-loading')).toBeVisible()
  await page.clock.runFor(1_000)
  await expect(page.locator('#file-message')).toHaveText('Processing timed out. Try fewer or smaller documents.')
  await expect(page.locator('#documents > li')).toHaveCount(0)
})

test('explains cloud downloads while the file picker is open', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  const picker = page.locator('#files')
  const message = page.locator('#file-message')
  const hint = 'Files in iCloud Drive or another cloud folder may take a moment to download before they appear here.'
  await expect(message).toBeEmpty()
  const open = async () => {
    const chooser = page.waitForEvent('filechooser')
    await picker.click()
    return chooser
  }
  await open()
  await expect(message).toHaveText(hint)
  await picker.dispatchEvent('cancel')
  await expect(message).toBeEmpty()
  const chooser = await open()
  await expect(message).toHaveText(hint)
  await chooser.setFiles(fixture('mixed.pdf'))
  await expect(page.locator('#documents > li')).toHaveCount(1)
  await expect(message).toBeEmpty()
})

test('names the right image when a read or a check fails', async ({ page }) => {
  await openWithHeldReads(page, 'images')
  await page.locator('#files').setInputFiles(fixture('transparent.png'))
  await expect(page.locator('#documents > li')).toHaveCount(1)
  await holdReads(page, true)
  await page.locator('#files').setInputFiles([fixture('progressive.jpg'), fixture('oriented.jpg')])
  await expect.poll(() => heldReads(page)).toEqual(['progressive.jpg'])
  await finishRead(page, 'progressive.jpg')
  await expect.poll(() => heldReads(page)).toEqual(['progressive.jpg', 'oriented.jpg'])
  await failRead(page, 'oriented.jpg')
  await expect(page.locator('#file-message')).toHaveText('oriented.jpg: This file could not be read. If it is in iCloud Drive or another cloud folder, download it to this device, then add it again.')
  await holdReads(page, false)
  await page.locator('#files').setInputFiles([
    { name: 'good.jpg', mimeType: 'image/jpeg', buffer: readFileSync(fixture('progressive.jpg')) },
    { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('not an image') },
  ])
  await expect(page.locator('#file-message')).toHaveText('broken.png: This image is malformed or cannot be read.')
  await page.locator('#files').setInputFiles({ name: 'empty.png', mimeType: 'image/png', buffer: Buffer.alloc(0) })
  await expect(page.locator('#file-message')).toHaveText('empty.png: This image is malformed or cannot be read.')
  await expect(page.locator('#documents > li')).toHaveCount(1)
})
