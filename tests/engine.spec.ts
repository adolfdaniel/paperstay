import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

const dropPdf = (page: Page) => page.evaluate(() => {
  const data = new DataTransfer()
  data.items.add(new File(['%PDF-'], 'early.pdf', { type: 'application/pdf' }))
  document.querySelector('main')!.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }))
})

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

for (const outcome of ['ready', 'failed'] as const) {
  test(`explains files dropped while the engine is preparing, then reports ${outcome}`, async ({ context, page }) => {
    let release!: () => void
    const paused = new Promise<void>((resolve) => { release = resolve })
    await context.route('**/wasm/pdf_core.js', async (route) => {
      await paused
      if (outcome === 'ready') await route.continue()
      else await route.fulfill({ status: 404, body: 'Not found' })
    })
    const message = page.locator('#file-message')
    const status = page.locator('#job-status')
    try {
      await page.goto('/')
      await expect(message).toHaveText('Getting your PDF tools ready. You can add files in a moment.')
      await dropPdf(page)
      await expect(message).toContainText('Your files were not added because the PDF tools are still getting ready.')
      await expect(status).toContainText('Your files were not added')
    } finally { release() }
    const text = outcome === 'ready' ? 'Ready. Add or drop your files again.'
      : 'The PDF tools could not start. Reload this page to add files.'
    await expect(message).toHaveText(text)
    await expect(status).toHaveText(text)
    if (outcome === 'failed') {
      await dropPdf(page)
      await expect(message).toHaveText(text)
    }
    await expect(page.locator('#documents > li')).toHaveCount(0)
  })
}
