import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'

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
