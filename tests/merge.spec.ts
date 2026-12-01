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
}

test('merges chosen pages in visible order with independent fidelity and privacy checks', async ({
  page, context,
}, testInfo) => {
  await ready(page)
  const requests: string[] = []
  context.on('request', (request) => {
    if (/^https?:/.test(request.url())) requests.push(request.url())
  })
  await context.setOffline(true)
  await page.getByLabel('Add PDF files').setInputFiles([
    fixture('mixed.pdf'), fixture('inherited.pdf'),
  ])
  await expect(page.locator('#documents li')).toHaveCount(2)
  await page.getByRole('button', { name: 'Move up: inherited.pdf', exact: true }).click()
  await page.locator('#documents li').nth(0).getByRole('textbox').fill('1')
  await page.locator('#documents li').nth(1).getByRole('textbox').fill('1, 1-2')
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Merge selected pages', exact: true }).click()
  const link = page.getByRole('link', { name: 'Download merged PDF' })
  await expect(link).toBeVisible()
  const pending = page.waitForEvent('download')
  await link.click()
  const download = await pending
  const output = testInfo.outputPath('merged.pdf')
  await download.saveAs(output)
  execFileSync(python, [
    'tests/check_pdf.py', output,
    `${fixture('inherited.pdf')}:0`,
    `${fixture('mixed.pdf')}:0`,
    `${fixture('mixed.pdf')}:1`,
  ])
  expect(requests).toEqual([])
  const storage = await page.evaluate(async () => ({
    local: Object.keys(localStorage),
    session: Object.keys(sessionStorage),
    caches: await caches.keys(),
    databases: await indexedDB.databases(),
  }))
  expect(storage).toEqual({ local: [], session: [], caches: [], databases: [] })
  await page.getByRole('button', { name: 'Clear session' }).click()
  await expect(page.locator('#documents li')).toHaveCount(0)
  await expect(link).toBeHidden()
  await expect(page.getByRole('checkbox')).not.toBeChecked()
})

test('bulk-transfers a PDF near the provisional input limit', async ({ page }) => {
  await ready(page)
  await page.getByLabel('Add PDF files').setInputFiles(fixture('large.pdf'))
  await expect(page.locator('#documents li')).toHaveCount(1)
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Merge selected pages', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Download merged PDF' })).toBeVisible({
    timeout: 30_000,
  })
})

test('merges object/xref streams in the browser with independent output checks', async ({
  page,
}, testInfo) => {
  await ready(page)
  await page.getByLabel('Add PDF files').setInputFiles(fixture('object-streams.pdf'))
  await expect(page.locator('#documents li')).toHaveCount(1)
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Merge selected pages', exact: true }).click()
  const link = page.getByRole('link', { name: 'Download merged PDF' })
  await expect(link).toBeVisible()
  const pending = page.waitForEvent('download')
  await link.click()
  const download = await pending
  const output = testInfo.outputPath('object-streams-merged.pdf')
  await download.saveAs(output)
  execFileSync(python, [
    'tests/check_pdf.py', output,
    `${fixture('object-streams.pdf')}:0`,
    `${fixture('object-streams.pdf')}:1`,
  ])
})

test('identifies the failing input when copying fails after inspection', async ({ page }) => {
  await ready(page)
  await page.getByLabel('Add PDF files').setInputFiles([
    fixture('mixed.pdf'), fixture('page-reference.pdf'),
  ])
  await expect(page.locator('#documents li')).toHaveCount(2)
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Merge selected pages', exact: true }).click()
  await expect(page.locator('#job-status')).toContainText(
    'page-reference.pdf: This PDF contains features this tool cannot safely preserve.',
  )
  await expect(page.getByRole('link', { name: 'Download merged PDF' })).toBeHidden()
})

test('rejects empty files as invalid and identifies the filename', async ({ page }) => {
  await ready(page)
  await page.getByLabel('Add PDF files').setInputFiles({
    name: 'empty.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(0),
  })
  await expect(page.locator('#job-status')).toContainText('empty.pdf: This PDF is malformed')
})

for (const [file, message] of [
  ['encrypted.pdf', 'Encrypted PDFs'],
  ['empty-password.pdf', 'Encrypted PDFs'],
  ['linked.pdf', 'cannot safely preserve'],
  ['actions.pdf', 'cannot safely preserve'],
  ['malformed.pdf', 'malformed'],
] as const) {
  test(`rejects ${file} without adding a partial input`, async ({ page }) => {
    await ready(page)
    await page.getByLabel('Add PDF files').setInputFiles([fixture('mixed.pdf'), fixture(file)])
    await expect(page.locator('#job-status')).toContainText(message)
    await expect(page.locator('#job-status')).toContainText(file)
    await expect(page.locator('#documents li')).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Download merged PDF' })).toBeHidden()
    // A failed worker must not poison the next job.
    await page.getByLabel('Add PDF files').setInputFiles(fixture('mixed.pdf'))
    await expect(page.locator('#documents li')).toHaveCount(1)
  })
}

test('rejects invalid ranges and invalidates acknowledgments on edits', async ({ page }) => {
  await ready(page)
  await page.getByLabel('Add PDF files').setInputFiles(fixture('mixed.pdf'))
  await expect(page.locator('#documents li')).toHaveCount(1)
  const range = page.getByLabel('Pages (for example 1-3, 5)')
  for (const value of ['0', '3', '2-1', '', '1,', '1e2']) {
    await range.fill(value)
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Merge selected pages', exact: true }).click()
    await expect(page.locator('#job-status')).toContainText('valid page ranges')
  }
  await range.fill('1')
  await expect(page.getByRole('checkbox')).not.toBeChecked()
  await expect(page.getByRole('button', { name: 'Merge selected pages', exact: true })).toBeDisabled()
})

test('cancels a pending worker and allows retry', async ({ page }) => {
  await page.addInitScript(() => {
    const original = Worker.prototype.postMessage
    let delay = true
    Worker.prototype.postMessage = function (
      message: { job?: { type: string } },
      transfer: Transferable[],
    ) {
      if (message.job?.type === 'merge' && delay) {
        delay = false
        // Simulate a worker which has not yet replied; production still terminates it.
        return
      }
      original.call(this, message, transfer)
    }
  })

  await ready(page)
  await page.getByLabel('Add PDF files').setInputFiles(fixture('mixed.pdf'))
  await expect(page.locator('#documents li')).toHaveCount(1)
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Merge selected pages', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Use Extract pages', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Use Extract pages', exact: true })).toBeEnabled()
  await expect(page.locator('#job-status')).toContainText('Cancelled')
  await page.getByRole('button', { name: 'Merge selected pages', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Download merged PDF' })).toBeVisible()
})

test('times out a nonresponsive worker and can clear the session', async ({ page }) => {
  await page.addInitScript(() => {
    const original = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (
      message: { job?: { type: string } },
      transfer: Transferable[],
    ) {
      if (message.job?.type === 'merge') {
        document.documentElement.dataset.mergePosted = 'true'
        return
      }
      original.call(this, message, transfer)
    }
  })
  await ready(page)
  await page.getByLabel('Add PDF files').setInputFiles(fixture('mixed.pdf'))
  await expect(page.locator('#documents li')).toHaveCount(1)
  await page.clock.install()
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Merge selected pages', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-merge-posted', 'true')
  await page.clock.runFor(30_001)
  await expect(page.locator('#job-status')).toContainText('Processing timed out')
  await page.getByRole('button', { name: 'Clear session' }).click()
  await expect(page.locator('#documents li')).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Download merged PDF' })).toBeHidden()
})
