import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

const fixture = (name: string) => resolve('tests/fixtures', name)
const python = process.env.PDF_TEST_PYTHON ??
  (existsSync('.toolchains/pdf-tests/bin/python') ? '.toolchains/pdf-tests/bin/python' : 'python3')

async function ready(page: Page) {
  await page.goto('/')
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await page.getByLabel('Tool', { exact: true }).selectOption('extract')
}

for (const [file, range, pages] of [
  ['mixed.pdf', '2', [1]],
  ['inherited.pdf', '1', [0]],
  ['object-streams.pdf', '2, 1-2, 2', [0, 1]],
] as const) {
  test(`extracts ${range} from ${file} with independent fidelity and privacy checks`, async ({
    page, context,
  }, testInfo) => {
    await ready(page)
    const requests: string[] = []
    context.on('request', (request) => {
      if (/^https?:/.test(request.url())) requests.push(request.url())
    })
    await context.setOffline(true)
    await page.getByLabel('Add PDF files').setInputFiles(fixture(file))
    await expect(page.locator('#documents li')).toHaveCount(1)
    await page.getByLabel('Pages (for example 1-3, 5)').fill(range)
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Extract selected pages', exact: true }).click()
    const link = page.getByRole('link', { name: 'Download extracted PDF', exact: true })
    await expect(link).toBeVisible()
    const pending = page.waitForEvent('download')
    await link.click()
    const download = await pending
    expect(download.suggestedFilename()).toBe('extracted.pdf')
    const output = testInfo.outputPath('extracted.pdf')
    await download.saveAs(output)
    execFileSync(python, [
      'tests/check_pdf.py', output, ...pages.map((number) => `${fixture(file)}:${number}`),
    ])
    expect(requests).toEqual([])
    expect(await page.evaluate(async () => ({
      local: Object.keys(localStorage), session: Object.keys(sessionStorage),
      caches: await caches.keys(), databases: await indexedDB.databases(),
    }))).toEqual({ local: [], session: [], caches: [], databases: [] })
    await page.getByRole('button', { name: 'Clear session', exact: true }).click()
    await expect(page.locator('#documents li')).toHaveCount(0)
    await expect(link).toBeHidden()
    await expect(page.getByRole('checkbox')).not.toBeChecked()
    await expect(page.getByLabel('Output filename')).toHaveValue('extracted.pdf')
  })
}

test('rejects invalid extraction ranges, invalidates stale output, and permits retry', async ({ page }) => {
  await ready(page)
  await page.getByLabel('Add PDF files').setInputFiles(fixture('mixed.pdf'))
  await expect(page.locator('#documents li')).toHaveCount(1)
  const range = page.getByLabel('Pages (for example 1-3, 5)')
  const extract = page.getByRole('button', { name: 'Extract selected pages', exact: true })
  const link = page.getByRole('link', { name: 'Download extracted PDF', exact: true })
  await range.fill('2')
  await page.getByLabel('Output filename').fill('..')
  await page.getByRole('checkbox').check()
  await extract.click()
  await expect(link).toBeVisible()
  await expect(link).toHaveAttribute('download', 'extracted.pdf')
  for (const value of ['3', '']) {
    await range.fill(value)
    await expect(link).toBeHidden()
    await expect(page.getByRole('checkbox')).not.toBeChecked()
    await page.getByRole('checkbox').check()
    await extract.click()
    await expect(page.locator('#job-status')).toContainText('valid page ranges')
    await expect(link).toBeHidden()
  }
  await range.fill('1')
  await page.getByRole('checkbox').check()
  await extract.click()
  await expect(link).toBeVisible()
})

test('keeps merge inputs on tool changes and requires exactly one extraction input', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await page.getByLabel('Add PDF files').setInputFiles([fixture('mixed.pdf'), fixture('inherited.pdf')])
  await expect(page.locator('#documents li')).toHaveCount(2)
  await page.locator('#documents li').first().getByRole('textbox').fill('2')
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Merge selected pages', exact: true }).click()
  await expect(page.locator('#download')).toBeVisible()
  await page.getByLabel('Tool', { exact: true }).selectOption('extract')
  await expect(page.locator('#download')).toBeHidden()
  await expect(page.getByRole('checkbox')).not.toBeChecked()
  await expect(page.locator('#documents li')).toHaveCount(2)
  await expect(page.locator('#tool-description')).toContainText('exactly one PDF')
  await page.getByRole('checkbox').check()
  await expect(page.getByRole('button', { name: 'Extract selected pages', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Remove: inherited.pdf', exact: true }).click()
  await expect(page.getByLabel('Pages (for example 1-3, 5)')).toHaveValue('2')
  await page.getByLabel('Add PDF files').setInputFiles(fixture('inherited.pdf'))
  await expect(page.locator('#job-status')).toContainText('exactly one PDF')
  await expect(page.locator('#documents li')).toHaveCount(1)
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Extract selected pages', exact: true }).click()
  await expect(page.locator('#download')).toBeVisible()
  await page.getByLabel('Output filename').fill('chosen-name.pdf')
  await page.getByLabel('Tool', { exact: true }).selectOption('merge')
  await expect(page.locator('#download')).toBeHidden()
  await expect(page.getByRole('checkbox')).not.toBeChecked()
  await expect(page.getByLabel('Output filename')).toHaveValue('chosen-name.pdf')
  await expect(page.getByLabel('Pages (for example 1-3, 5)')).toHaveValue('2')
})

for (const action of ['Cancel', 'Clear session'] as const) {
  test(`${action} stops extraction and leaves the tool reusable`, async ({ page }) => {
    await page.addInitScript(() => {
      const original = Worker.prototype.postMessage
      let stalled = false
      Worker.prototype.postMessage = function (
        message: { job?: { type: string } }, transfer: Transferable[],
      ) {
        if (message.job?.type === 'extract' && !stalled) {
          stalled = true
          document.documentElement.dataset.extractionStalled = 'true'
          return
        }
        original.call(this, message, transfer)
      }
    })
    await ready(page)
    await page.getByLabel('Add PDF files').setInputFiles(fixture('mixed.pdf'))
    await expect(page.locator('#documents li')).toHaveCount(1)
    await page.getByRole('checkbox').check()
    const extract = page.getByRole('button', { name: 'Extract selected pages', exact: true })
    await extract.click()
    await expect(page.locator('html')).toHaveAttribute('data-extraction-stalled', 'true')
    await expect(page.getByLabel('Tool', { exact: true })).toBeDisabled()
    await page.getByRole('button', { name: action, exact: true }).click()
    await expect(page.locator('#download')).toBeHidden()
    await expect(page.getByLabel('Tool', { exact: true })).toBeEnabled()
    if (action === 'Clear session') {
      await expect(page.locator('#documents li')).toHaveCount(0)
      await page.getByLabel('Add PDF files').setInputFiles(fixture('mixed.pdf'))
      await expect(page.locator('#documents li')).toHaveCount(1)
      await page.getByRole('checkbox').check()
    } else {
      await expect(page.locator('#job-status')).toContainText('Cancelled')
    }
    await extract.click()
    await expect(page.getByRole('link', { name: 'Download extracted PDF', exact: true })).toBeVisible()
  })
}

test('rejects encrypted extraction inputs and recovers without partial input', async ({ page }) => {
  await ready(page)
  await page.getByLabel('Add PDF files').setInputFiles(fixture('empty-password.pdf'))
  await expect(page.locator('#job-status')).toContainText('Encrypted PDFs')
  await expect(page.locator('#documents li')).toHaveCount(0)
  await expect(page.locator('#download')).toBeHidden()
  await page.getByLabel('Add PDF files').setInputFiles(fixture('mixed.pdf'))
  await expect(page.locator('#documents li')).toHaveCount(1)
})
