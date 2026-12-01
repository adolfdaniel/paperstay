import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

async function verifyOfflineOcr(page: Page) {
  await page.getByRole('button', { name: 'Clear session', exact: true }).click()
  await page.getByLabel('Tool', { exact: true }).selectOption('ocr')
  await page.locator('#files').setInputFiles(resolve('tests/fixtures/ocr-scanned.pdf'))
  await page.getByLabel('Pages (for example 1-3, 5)').fill('2')
  await page.locator('#acknowledge').check()
  await page.getByRole('button', { name: 'Recognize English text', exact: true }).click()
  await expect(page.locator('#download')).toBeVisible()
  await expect(page.locator('#ocr-text')).toHaveValue(/SECOND SCANNED PAGE/)
}

test('the documented restrictive policy permits real local WASM and PDF.js workers', async ({ page, context }) => {
  const headers = readFileSync('scripts/static-headers.example', 'utf8')
  const policy = headers.match(/^\s*Content-Security-Policy: (.+)$/m)![1]
  await context.route('**/*', async (route) => {
    if (route.request().resourceType() !== 'document') return route.continue()
    const response = await route.fetch()
    await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': policy } })
  })
  await page.goto('/')
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await page.getByRole('button', { name: 'Prepare offline', exact: true }).click()
  await expect(page.locator('#offline-status')).toContainText('Ready offline', { timeout: 120_000 })
  await context.setOffline(true)
  await page.getByLabel('Add PDF files').setInputFiles(resolve('tests/fixtures/mixed.pdf'))
  await expect(page.locator('#documents > li')).toHaveCount(1)
  await page.getByRole('button', { name: 'Preview pages: mixed.pdf', exact: true }).click()
  await expect(page.locator('#thumbnail-grid canvas').first()).toBeVisible()
  await page.locator('#acknowledge').check()
  await page.getByRole('button', { name: 'Merge selected pages', exact: true }).click()
  await expect(page.locator('#download')).toBeVisible()
  await verifyOfflineOcr(page)
})

test('a configured subpath serves offline engines and exports without root-path assets', async ({ page, context }) => {
  const base = process.env.LOCAL_PDF_BASE
  test.skip(!base || base === '/', 'Run with LOCAL_PDF_BASE=/tools/pdf/ against its matching build.')
  await page.goto(base!)
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await page.getByRole('button', { name: 'Prepare offline', exact: true }).click()
  await expect(page.locator('#offline-status')).toContainText('Ready offline', { timeout: 120_000 })
  await context.setOffline(true)
  await page.reload()
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await expect(page.locator('#offline-status')).toContainText('Ready offline')
  const noticeUrls = await page.getByRole('link', { name: /MIT license|Third-party notices/ })
    .evaluateAll((links) => links.map((link) => (link as HTMLAnchorElement).href))
  const notices = await page.evaluate(async (urls) => Promise.all(urls.map(async (url) => {
    const response = await fetch(url)
    return { status: response.status, text: await response.text() }
  })), noticeUrls)
  expect(notices).toHaveLength(2)
  expect(notices.every((notice) => notice.status === 200 && notice.text.includes('MIT License'))).toBe(true)
  for (const marker of ['OCR distribution provenance', '--- ocr-tessdata-best-LICENSE ---',
    '--- ocr-tesseract-LICENSE ---', '--- ocr-emscripten-LICENSE ---']) {
    expect(notices.some((notice) => notice.text.includes(marker)), `Offline notices contain ${marker}`).toBe(true)
  }
  await page.getByLabel('Tool', { exact: true }).selectOption('images')
  await page.locator('#files').setInputFiles(resolve('tests/fixtures/transparent.png'))
  await expect(page.locator('#documents > li')).toHaveCount(1)
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Convert images to PDF', exact: true }).click()
  await expect(page.locator('#download')).toBeVisible()
  await verifyOfflineOcr(page)
})
