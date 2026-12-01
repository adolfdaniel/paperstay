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
  await expect(page.locator('#documents > li')).toHaveCount(1)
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

test('selects extraction pages visually, exports that selection, and synchronizes edited ranges', async ({
  page, context,
}, info) => {
  await ready(page)
  await page.getByLabel('Tool', { exact: true }).selectOption('extract')
  const requests: string[] = []
  context.on('request', (request) => { if (/^https?:/.test(request.url())) requests.push(request.url()) })
  await context.setOffline(true)
  await show(page, 'mixed.pdf')
  const range = page.getByLabel('Pages (for example 1-3, 5)')
  await page.getByRole('button', { name: 'Clear page selection', exact: true }).click()
  await expect(page.locator('#page-edit-status')).toContainText('0 of 2 pages selected')
  await expect(range).toHaveValue('')
  await page.getByRole('checkbox', { name: 'Select page 2', exact: true }).check()
  await expect(range).toHaveValue('2')
  await page.locator('#acknowledge').check()
  await page.getByRole('button', { name: 'Extract selected pages', exact: true }).click()
  await expect(page.locator('#download')).toBeVisible()
  const pending = page.waitForEvent('download')
  await page.locator('#download').click()
  const output = info.outputPath('visual-extraction.pdf')
  await (await pending).saveAs(output)
  execFileSync(python, ['tests/check_pdf.py', output, `${fixture('mixed.pdf')}:1`])
  await page.getByRole('button', { name: 'Preview pages: mixed.pdf', exact: true }).click()
  await page.getByRole('checkbox', { name: 'Select page 1', exact: true }).check()
  await expect(range).toHaveValue('1-2')
  await expect(page.locator('#download')).toBeHidden()
  await expect(page.locator('#acknowledge')).not.toBeChecked()
  await range.fill('2')
  await expect(page.getByRole('checkbox', { name: 'Select page 1', exact: true })).not.toBeChecked()
  await expect(page.getByRole('checkbox', { name: 'Select page 2', exact: true })).toBeChecked()
  await range.fill('3')
  await expect(page.locator('#page-edit-status')).toContainText('valid page ranges')
  await page.getByRole('button', { name: 'Select all pages', exact: true }).click()
  await expect(range).toHaveValue('1-2')
  await expect(page.locator('#page-edit-status')).toContainText('2 of 2 pages selected')
  expect(requests).toEqual([])
  expect(await page.evaluate(async () => ({
    local: Object.keys(localStorage), session: Object.keys(sessionStorage),
    caches: await caches.keys(), databases: await indexedDB.databases(),
  }))).toEqual({ local: [], session: [], caches: [], databases: [] })
})

test('keeps visual page selection available in merge, split, and raster tools', async ({ page }) => {
  await ready(page)
  await page.getByLabel('Add PDF files').setInputFiles(fixture('mixed.pdf'))
  await expect(page.locator('#documents > li')).toHaveCount(1)
  for (const tool of ['merge', 'split', 'raster']) {
    await page.getByLabel('Tool', { exact: true }).selectOption(tool)
    await page.getByRole('button', { name: 'Preview pages: mixed.pdf', exact: true }).click()
    await expect(page.locator('#thumbnail-grid canvas').first()).toBeVisible()
    await page.getByRole('button', { name: 'Clear page selection', exact: true }).click()
    await page.getByRole('checkbox', { name: 'Select page 2', exact: true }).check()
    await expect(page.getByLabel('Pages (for example 1-3, 5)')).toHaveValue('2')
    await page.getByLabel('Pages (for example 1-3, 5)').fill('1')
    await expect(page.getByRole('checkbox', { name: 'Select page 1', exact: true })).toBeChecked()
    await expect(page.getByRole('checkbox', { name: 'Select page 2', exact: true })).not.toBeChecked()
  }
})

test('drags, rotates, and deletes working thumbnails with independently checked PDF output', async ({
  page, context,
}, info) => {
  await ready(page)
  await page.getByLabel('Tool', { exact: true }).selectOption('organize')
  await context.setOffline(true)
  await show(page, 'mixed.pdf')
  const grid = page.locator('#thumbnail-grid')
  await grid.getByRole('button', { name: 'Drag to reorder page 2', exact: true })
    .dragTo(grid.getByRole('button', { name: 'Preview page 1', exact: true }))
  await expect(grid.locator('.page-card').first()).toHaveAttribute('data-page', '2')
  await page.getByText('Text page controls', { exact: true }).click()
  await expect(page.getByRole('list', { name: 'Working page order' }).getByRole('listitem').first())
    .toContainText('Page 2')
  await grid.getByRole('button', { name: 'Rotate clockwise: page 2', exact: true }).click()
  await expect(grid.locator('[data-page="2"] .thumbnail-image')).toHaveCSS('transform', 'matrix(0, 1, -1, 0, 0, 0)')
  await page.locator('#acknowledge').check()
  await page.getByRole('button', { name: 'Export organized PDF', exact: true }).click()
  await expect(page.locator('#download')).toBeVisible()
  const pending = page.waitForEvent('download')
  await page.locator('#download').click()
  const output = info.outputPath('visual-order.pdf')
  await (await pending).saveAs(output)
  execFileSync(python, ['tests/check_pdf.py', '--organized', output, fixture('mixed.pdf'), '1:90', '0:0'])
  await page.getByRole('button', { name: 'Preview pages: mixed.pdf', exact: true }).click()
  await grid.getByRole('button', { name: 'Delete: page 1', exact: true }).click()
  await expect(grid.locator('.page-card')).toHaveCount(1)
  await expect(page.locator('#download')).toBeHidden()
  await expect(page.locator('#acknowledge')).not.toBeChecked()
  await grid.getByRole('button', { name: 'Delete: page 2', exact: true }).click()
  await expect(grid.locator('.page-card')).toHaveCount(0)
  await expect(grid).toBeFocused()
  await page.locator('#acknowledge').check()
  await expect(page.getByRole('button', { name: 'Export organized PDF', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Restore original pages', exact: true }).click()
  await expect(grid.locator('.page-card')).toHaveCount(2)
  await expect(grid.locator('.page-card').first()).toHaveAttribute('data-page', '1')
  await expect(grid.locator('[data-page="2"] .page-caption')).toContainText('+0 degrees')
})

test('supports keyboard reordering and cancels an unfinished drag without changing the plan', async ({ page }) => {
  await ready(page)
  await page.getByLabel('Tool', { exact: true }).selectOption('organize')
  await show(page, 'mixed.pdf')
  const grid = page.locator('#thumbnail-grid')
  const earlier = grid.getByRole('button', { name: 'Move earlier: page 2', exact: true })
  await earlier.focus()
  await page.keyboard.press('Enter')
  await expect(grid.locator('.page-card').first()).toHaveAttribute('data-page', '2')
  await expect(earlier).toBeDisabled()
  await expect(grid.getByRole('button', { name: 'Move later: page 2', exact: true })).toBeFocused()
  const handle = grid.getByRole('button', { name: 'Drag to reorder page 2', exact: true })
  await handle.scrollIntoViewIfNeeded()
  const source = (await handle.boundingBox())!
  const target = (await grid.getByRole('button', { name: 'Preview page 1', exact: true }).boundingBox())!
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2)
  await page.mouse.down()
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 5 })
  await expect(grid.locator('.is-dragging')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(grid.locator('.is-dragging, .is-drop-target')).toHaveCount(0)
  await expect(grid.locator('.page-card').first()).toHaveAttribute('data-page', '2')
  await handle.dragTo(page.getByRole('heading', { name: 'Organize pages', exact: true }))
  await expect(grid.locator('.page-card').first()).toHaveAttribute('data-page', '2')
})

test('reorders thumbnails using actual touch pointer events', async ({ browser, browserName, baseURL }) => {
  test.skip(browserName !== 'chromium', 'Touch input is driven through the Chromium protocol.')
  const context = await browser.newContext({ baseURL, hasTouch: true, isMobile: true, viewport: { width: 700, height: 1100 } })
  try {
    const page = await context.newPage()
    await ready(page)
    await page.getByLabel('Tool', { exact: true }).selectOption('organize')
    await show(page, 'mixed.pdf')
    const grid = page.locator('#thumbnail-grid')
    const handle = grid.getByRole('button', { name: 'Drag to reorder page 2', exact: true })
    await handle.scrollIntoViewIfNeeded()
    const source = (await handle.boundingBox())!
    const target = (await grid.getByRole('button', { name: 'Preview page 1', exact: true }).boundingBox())!
    const session = await context.newCDPSession(page)
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchStart', touchPoints: [{ x: source.x + source.width / 2, y: source.y + source.height / 2 }],
    })
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchMove', touchPoints: [{ x: target.x + target.width / 2, y: target.y + target.height / 2 }],
    })
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect(grid.locator('.page-card').first()).toHaveAttribute('data-page', '2')
    await expect(page.locator('#page-edit-status')).toContainText('Moved page 2 to position 1')
    await page.setViewportSize({ width: 390, height: 844 })
    await grid.scrollIntoViewIfNeeded()
    await handle.scrollIntoViewIfNeeded()
    const narrowSource = (await handle.boundingBox())!
    const bounds = (await grid.boundingBox())!
    const scrollBefore = await grid.evaluate((element) => element.scrollTop)
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchStart', touchPoints: [{ x: narrowSource.x + narrowSource.width / 2, y: narrowSource.y + narrowSource.height / 2 }],
    })
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchMove', touchPoints: [{ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height + 16 }],
    })
    await expect.poll(() => grid.evaluate((element) => element.scrollTop)).toBeGreaterThan(scrollBefore)
    const destination = grid.getByRole('button', { name: 'Preview page 1', exact: true })
    await expect.poll(() => destination.evaluate((element) => {
      const bounds = element.closest('#thumbnail-grid')!.getBoundingClientRect()
      const target = element.getBoundingClientRect()
      const center = target.y + target.height / 2
      return center > Math.max(bounds.top + 32, 32) && center < Math.min(bounds.bottom - 32, innerHeight - 32)
    })).toBe(true)
    const narrowTarget = (await destination.boundingBox())!
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchMove', touchPoints: [{ x: narrowTarget.x + narrowTarget.width / 2, y: narrowTarget.y + narrowTarget.height / 2 }],
    })
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect(grid.locator('.page-card').first()).toHaveAttribute('data-page', '1')
  } finally {
    await context.close()
  }
})

test('keeps long and disjoint thumbnail selections readable as compact ranges', async ({ page }) => {
  await ready(page)
  await show(page, 'many-pages.pdf')
  await page.getByRole('button', { name: 'Clear page selection', exact: true }).click()
  for (const number of [1, 2, 4]) {
    await page.getByRole('checkbox', { name: `Select page ${number}`, exact: true }).check()
  }
  await expect(page.getByLabel('Pages (for example 1-3, 5)')).toHaveValue('1-2, 4')
  await page.getByRole('button', { name: 'Select all pages', exact: true }).click()
  await expect(page.getByLabel('Pages (for example 1-3, 5)')).toHaveValue('1-45')
})
