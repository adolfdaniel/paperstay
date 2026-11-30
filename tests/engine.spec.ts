import { expect, test } from '@playwright/test'

test('loads the compiled Rust engine in a browser worker', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))

  await page.goto('/')

  await expect(page.locator('#engine-status')).toHaveText(
    /Rust\/WASM engine ready \(v.+\)\./,
  )
  expect(errors).toEqual([])
})

test('explains how to recover when engine assets are missing', async ({
  context,
  page,
}) => {
  await context.route('**/wasm/pdf_core.js', (route) =>
    route.fulfill({ status: 404, body: 'Not found' }),
  )

  await page.goto('/')

  await expect(page.locator('#engine-status')).toHaveText(
    'Engine unavailable. Run npm run build:wasm, then reload this page.',
  )
})
