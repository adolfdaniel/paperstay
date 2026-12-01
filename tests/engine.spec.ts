import { expect, test } from '@playwright/test'

test('loads the compiled Rust engine in a browser worker', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))

  await page.goto('/')

  await expect(page.locator('#engine-status')).toHaveText(
    'Local processing engine ready.',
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
    'The local processing engine could not start. Reload this page. If it keeps happening, the site may be missing application assets.',
  )
})
