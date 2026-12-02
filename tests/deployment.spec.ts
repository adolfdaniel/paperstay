import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

test('launcher artwork stays legible at taskbar sizes and preserves maskable safe zones offline', async ({ page, context }) => {
  await page.goto(process.env.LOCAL_PDF_BASE || '/')
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await page.getByRole('button', { name: 'Prepare offline', exact: true }).click()
  await expect(page.locator('#offline-status')).toContainText('Ready offline', { timeout: 120_000 })
  await context.setOffline(true)
  await page.reload()
  await expect(page.locator('#engine-status')).toContainText('engine ready')
  await page.locator('header img').evaluate((image: HTMLImageElement) => image.decode())
  const icons = await page.evaluate(async () => {
    const manifestUrl = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')!.href
    const manifest = await (await fetch(manifestUrl)).json() as {
      icons: { src: string; type: string; purpose?: string }[]
    }
    const measure = async (url: string, size: number) => {
      const image = new Image()
      image.src = url
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = size
      const context = canvas.getContext('2d')!
      context.drawImage(image, 0, 0, size, size)
      const { data } = context.getImageData(0, 0, size, size)
      let left = size, top = size, right = -1, bottom = -1, opaque = true, safe = true
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const offset = (y * size + x) * 4
        if (data[offset + 3] !== 255) opaque = false
        if (data[offset + 3] < 128 || Math.min(data[offset], data[offset + 1], data[offset + 2]) < 180) continue
        left = Math.min(left, x); right = Math.max(right, x)
        top = Math.min(top, y); bottom = Math.max(bottom, y)
        if (Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) > size * 0.4) safe = false
      }
      return { width: right - left + 1, height: bottom - top + 1, nativeWidth: image.naturalWidth, opaque, safe }
    }
    const normal = await Promise.all(manifest.icons.filter((icon) =>
      !icon.purpose || icon.purpose.split(' ').includes('any')).map(async (icon) => ({
        ...icon, ...await measure(new URL(icon.src, manifestUrl).href, 32),
      })))
    const maskable = await Promise.all(manifest.icons.filter((icon) => icon.purpose === 'maskable')
      .map((icon) => measure(new URL(icon.src, manifestUrl).href, 512)))
    const touch = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]')
    return { normal, maskable, touch: touch ? await measure(touch.href, 180) : null }
  })
  expect(icons.normal.length).toBeGreaterThan(0)
  for (const icon of icons.normal) {
    expect(icon.width, `${icon.src}: paper width at 32px`).toBeGreaterThanOrEqual(18)
    expect(icon.height, `${icon.src}: paper height at 32px`).toBeGreaterThanOrEqual(24)
    expect(icon.purpose).toBe('any')
  }
  expect(icons.normal.filter((icon) => icon.type === 'image/png').map((icon) => icon.nativeWidth).sort())
    .toEqual([192, 512])
  expect(icons.maskable).toHaveLength(1)
  expect(icons.maskable[0]).toMatchObject({ nativeWidth: 512, opaque: true, safe: true })
  expect(icons.touch).toMatchObject({ nativeWidth: 180, opaque: true })
})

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
