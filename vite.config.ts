import { defineConfig } from 'vite'
import { offlineBuild } from './scripts/offline-build.mjs'

// Example: LOCAL_PDF_BASE=/tools/pdf/ npm run build
const base = process.env.LOCAL_PDF_BASE ?? '/'
if (
  !base.startsWith('/') || !base.endsWith('/') || /[?#\\]/.test(base) ||
  new URL(base, 'https://local.invalid').href !== `https://local.invalid${base}`
) {
  throw new Error('LOCAL_PDF_BASE must be an absolute URL path ending in /')
}

export default defineConfig({
  base,
  plugins: [offlineBuild(base)],
})
