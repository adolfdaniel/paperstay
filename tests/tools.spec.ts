import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { unzipSync } from 'fflate'
import { expect, test } from '@playwright/test'
import type { Page, TestInfo } from '@playwright/test'

const fixture = (name: string) => resolve('tests/fixtures', name)
const python = process.env.PDF_TEST_PYTHON ??
  (existsSync('.toolchains/pdf-tests/bin/python') ? '.toolchains/pdf-tests/bin/python' : 'python3')
const check = (...args: string[]) => execFileSync(python, ['tests/check_pdf.py', ...args])

async function ready(page: Page, tool: string) {
  await page.goto('/')
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await page.getByLabel('Tool', { exact: true }).selectOption(tool)
}

async function exportFile(page: Page, action: string, info: TestInfo, name: string) {
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: action, exact: true }).click()
  await expect(page.locator('#download')).toBeVisible()
  const pending = page.waitForEvent('download')
  await page.locator('#download').click()
  const download = await pending
  const output = info.outputPath(name)
  await download.saveAs(output)
  return { output, filename: download.suggestedFilename() }
}

test('splits overlapping ranges into a complete, safely named ZIP without network or storage', async ({
  page, context,
}, info) => {
  await ready(page, 'split')
  const requests: string[] = []
  context.on('request', (request) => { if (/^https?:/.test(request.url())) requests.push(request.url()) })
  await context.setOffline(true)
  await page.locator('#files').setInputFiles(fixture('mixed.pdf'))
  await expect(page.locator('#documents > li')).toHaveCount(1)
  await page.getByLabel('Pages (for example 1-3, 5)').fill('2, 1-2, 2')
  await page.getByLabel('Output filename').fill('../my:pages')
  const { output, filename } = await exportFile(page, 'Split selected pages', info, 'split.zip')
  expect(filename).toBe('_my_pages.zip')
  check('--split', output, fixture('mixed.pdf'), '0', '1')
  expect(requests).toEqual([])
  expect(await page.evaluate(async () => ({
    local: Object.keys(localStorage), session: Object.keys(sessionStorage),
    caches: await caches.keys(), databases: await indexedDB.databases(),
  }))).toEqual({ local: [], session: [], caches: [], databases: [] })
})

test('split failure after an earlier page never exposes a partial archive', async ({ page }) => {
  await ready(page, 'split')
  await page.locator('#files').setInputFiles(fixture('late-page-reference.pdf'))
  await expect(page.locator('#documents > li')).toHaveCount(1)
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Split selected pages', exact: true }).click()
  await expect(page.locator('#job-status')).toContainText('cannot safely preserve')
  await expect(page.locator('#download')).toBeHidden()
  await page.getByRole('button', { name: 'Clear session', exact: true }).click()
  await expect(page.locator('#documents > li')).toHaveCount(0)
})

test('organizes pages with relative rotation, deletion, keyboard order, and restore', async ({ page, context }, info) => {
  await ready(page, 'organize')
  await context.setOffline(true)
  await page.locator('#files').setInputFiles(fixture('mixed.pdf'))
  await page.getByText('Text page controls', { exact: true }).click()
  await expect(page.getByRole('list', { name: 'Working page order' }).getByRole('listitem')).toHaveCount(2)
  const move = page.getByRole('button', { name: 'Move up: page 2', exact: true })
  await move.focus()
  await page.keyboard.press('Enter')
  await expect(move).toBeDisabled()
  await page.getByRole('button', { name: 'Rotate clockwise: page 2', exact: true }).click()
  let exported = await exportFile(page, 'Export organized PDF', info, 'organized.pdf')
  check('--organized', exported.output, fixture('mixed.pdf'), '1:90', '0:0')
  await page.getByRole('button', { name: 'Delete: page 1', exact: true }).click()
  await expect(page.locator('#download')).toBeHidden()
  await expect(page.getByRole('checkbox')).not.toBeChecked()
  exported = await exportFile(page, 'Export organized PDF', info, 'deleted.pdf')
  check('--organized', exported.output, fixture('mixed.pdf'), '1:90')
  await page.getByRole('button', { name: 'Delete: page 2', exact: true }).click()
  await page.getByRole('checkbox').check()
  await expect(page.getByRole('button', { name: 'Export organized PDF', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Restore original pages', exact: true }).click()
  exported = await exportFile(page, 'Export organized PDF', info, 'restored.pdf')
  check('--organized', exported.output, fixture('mixed.pdf'), '0:0', '1:0')
})

for (const size of ['image', 'a4', 'letter']) {
  test(`converts oriented JPEG and transparent PNG to ${size} pages without source metadata`, async ({
    page, context,
  }, info) => {
    await ready(page, 'images')
    const requests: string[] = []
    context.on('request', (request) => { if (/^https?:/.test(request.url())) requests.push(request.url()) })
    await context.setOffline(true)
    await page.locator('#files').setInputFiles([fixture('transparent.png'), fixture('oriented.jpg')])
    await expect(page.locator('#documents > li')).toHaveCount(2)
    await page.getByRole('button', { name: 'Move up: oriented.jpg', exact: true }).click()
    await page.getByLabel('Image PDF page size').selectOption(size)
    await page.getByLabel('Fixed page orientation').selectOption('landscape')
    const { output } = await exportFile(page, 'Convert images to PDF', info, 'images.pdf')
    check('--image-pdf', output, size, 'landscape', fixture('oriented.jpg'), fixture('transparent.png'))
    expect(requests).toEqual([])
  })
}

test('detects image content independently of Unicode filenames and extensions', async ({ page }, info) => {
  await ready(page, 'images')
  await page.locator('#files').setInputFiles({
    name: '\u753b\u50cf.not-png', mimeType: 'application/octet-stream',
    buffer: readFileSync(fixture('transparent.png')),
  })
  await expect(page.locator('#documents > li')).toHaveCount(1)
  await page.getByLabel('Output filename').fill('\u753b\u50cf.pdf')
  const { output, filename } = await exportFile(page, 'Convert images to PDF', info, 'unicode.pdf')
  expect(filename).toBe('\u753b\u50cf.pdf')
  check('--image-pdf', output, 'image', 'portrait', fixture('transparent.png'))
})

for (const [file, error] of [
  ['oversized.png', 'resource limits'], ['cmyk.jpg', 'supported RGB'],
  ['sixteen-bit.png', 'supported RGB'], ['malformed.pdf', 'malformed'],
]) {
  test(`rejects unsupported image ${file} and leaves no partial input`, async ({ page }) => {
    await ready(page, 'images')
    await page.locator('#files').setInputFiles([fixture('transparent.png'), fixture(file)])
    await expect(page.locator('#job-status')).toContainText(error)
    await expect(page.locator('#job-status')).toContainText(file)
    await expect(page.locator('#documents > li')).toHaveCount(0)
    await expect(page.locator('#download')).toBeHidden()
    await page.locator('#files').setInputFiles(fixture('progressive.jpg'))
    await expect(page.locator('#documents > li')).toHaveCount(1)
  })
}

for (const [format, dpi] of [['png', '72'], ['jpeg', '150'], ['png', '300']] as const) {
  test(`renders a cropped rotated page as ${format} at ${dpi} DPI`, async ({ page, context }, info) => {
    await ready(page, 'raster')
    await context.setOffline(true)
    await page.locator('#files').setInputFiles(fixture('mixed.pdf'))
    await expect(page.locator('#documents > li')).toHaveCount(1)
    await page.getByLabel('Pages (for example 1-3, 5)').fill('2')
    await page.getByLabel('Image format', { exact: true }).selectOption(format)
    await page.getByLabel('Image DPI', { exact: true }).selectOption(dpi)
    const { output, filename } = await exportFile(page, 'Export page images', info, `page.${format}`)
    expect(filename).toBe(format === 'png' ? 'pages.png' : 'pages.jpg')
    check('--raster', output, fixture('mixed.pdf'), '1', dpi, format === 'png' ? 'PNG' : 'JPEG')
  })
}

test('exports multiple rendered pages only as one complete ZIP', async ({ page }, info) => {
  await ready(page, 'raster')
  await page.locator('#files').setInputFiles(fixture('mixed.pdf'))
  await expect(page.locator('#documents > li')).toHaveCount(1)
  const { output, filename } = await exportFile(page, 'Export page images', info, 'images.zip')
  expect(filename).toBe('pages.zip')
  const images = unzipSync(readFileSync(output))
  expect(Object.keys(images)).toEqual(['page-0001.png', 'page-0002.png'])
  for (const [index, bytes] of Object.values(images).entries()) {
    const image = info.outputPath(`page-${index}.png`)
    writeFileSync(image, bytes)
    check('--raster', image, fixture('mixed.pdf'), String(index), '150', 'PNG')
  }
})

test('rejects excessive raster pixels, then succeeds at a lower DPI', async ({ page }, info) => {
  await ready(page, 'raster')
  await page.locator('#files').setInputFiles(fixture('large-page.pdf'))
  await expect(page.locator('#documents > li')).toHaveCount(1)
  await page.getByLabel('Pages (for example 1-3, 5)').fill('1')
  await page.getByLabel('Image DPI', { exact: true }).selectOption('300')
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Export page images', exact: true }).click()
  await expect(page.locator('#job-status')).toContainText('pixel limit')
  await expect(page.locator('#download')).toBeHidden()
  await page.getByLabel('Image DPI', { exact: true }).selectOption('72')
  await expect(page.locator('#download')).toBeHidden()
  await expect(page.getByRole('checkbox')).not.toBeChecked()
  await exportFile(page, 'Export page images', info, 'lower-dpi.png')
})

for (const [mode, file, action, stop] of [
  ['split', 'mixed.pdf', 'Split selected pages', 'Cancel'],
  ['images', 'transparent.png', 'Convert images to PDF', 'Cancel'],
  ['raster', 'mixed.pdf', 'Export page images', 'Cancel'],
  ['raster', 'mixed.pdf', 'Export page images', 'Clear session'],
]) {
  test(`${stop} during ${mode} discards partial work and permits another job`, async ({ page }, info) => {
    await page.addInitScript((mode) => {
      const original = Worker.prototype.postMessage
      let stalled = false
      Worker.prototype.postMessage = function (
        message: { action?: string; job?: { type: string } }, transfer: Transferable[],
      ) {
        if (!stalled && (mode === 'raster' ? message.action === 'GetOperatorList' : message.job?.type === mode)) {
          stalled = true
          document.documentElement.dataset.exportStalled = 'true'
          return
        }

        original.call(this, message, transfer)
      }
    }, mode)
    await ready(page, mode)
    await page.locator('#files').setInputFiles(fixture(file))
    await expect(page.locator('#documents > li')).toHaveCount(1)
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: action, exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-export-stalled', 'true')
    await page.getByRole('button', { name: stop, exact: true }).click()
    await expect(page.locator('#download')).toBeHidden()
    if (stop === 'Clear session') {
      await expect(page.locator('#documents > li')).toHaveCount(0)
      await page.locator('#files').setInputFiles(fixture(file))
      await expect(page.locator('#documents > li')).toHaveCount(1)
    } else {
      await expect(page.locator('#job-status')).toContainText('Cancelled')
    }
    await exportFile(page, action, info, 'retry-output')
  })
}

for (const [mode, file, action] of [
  ['images', 'transparent.png', 'Convert images to PDF'],
  ['raster', 'mixed.pdf', 'Export page images'],
]) {
  test(`detects altered canvas readback before ${mode} can publish changed pixels`, async ({ page }) => {
    await page.addInitScript(() => {
      const original = CanvasRenderingContext2D.prototype.getImageData
      CanvasRenderingContext2D.prototype.getImageData = function (x, y, width, height) {
        const image = original.call(this, x, y, width, height)
        image.data[0] ^= 1
        return image
      }
    })
    await ready(page, mode)
    await page.locator('#files').setInputFiles(fixture(file))
    await expect(page.locator('#documents > li')).toHaveCount(1)
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: action, exact: true }).click()
    await expect(page.locator('#job-status')).toContainText('browser privacy protection')
    await expect(page.locator('#download')).toBeHidden()
  })
}
