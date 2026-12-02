import { createHash, randomUUID } from 'node:crypto'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')

export function offlineBuild(base) {
  const version = randomUUID()
  let output
  return {
    name: 'local-pdf-offline',
    apply: 'build',
    config() {
      return { define: { __OFFLINE_VERSION__: JSON.stringify(version) } }
    },
    configResolved(config) {
      output = resolve(config.root, config.build.outDir)
    },
    async transformIndexHtml() {
      const headers = await readFile(new URL('./static-headers.example', import.meta.url), 'utf8')
      const policy = headers.match(/^\s*Content-Security-Policy: (.+)$/m)[1]
        .replace("; frame-ancestors 'none'", '')
      return [
        { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' },
        { tag: 'meta', attrs: { name: 'referrer', content: 'no-referrer' }, injectTo: 'head' },
        { tag: 'link', attrs: { rel: 'manifest', href: `${base}manifest.webmanifest` }, injectTo: 'head' },
        { tag: 'link', attrs: { rel: 'icon', href: `${base}icons/app-icon.svg`, type: 'image/svg+xml' }, injectTo: 'head' },
        { tag: 'link', attrs: { rel: 'apple-touch-icon', href: `${base}icons/apple-touch-icon.png`, sizes: '180x180' }, injectTo: 'head' },
        { tag: 'meta', attrs: { name: 'theme-color', content: '#18332f' }, injectTo: 'head' },
      ]
    },
    async closeBundle() {
      const entries = []
      async function inventory(directory, relative = '') {
        for (const item of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
          if (item.name.startsWith('.')) continue
          const path = `${relative}${item.name}`
          if (item.isDirectory()) await inventory(join(directory, item.name), `${path}/`)
          else if (item.isFile() && path !== 'sw.js') {
            entries.push({
              url: `${base}${path.split('/').map(encodeURIComponent).join('/')}`,
              sha256: digest(await readFile(join(directory, item.name))),
            })
          }
        }
      }
      await inventory(output)
      const template = await readFile(new URL('./service-worker.js', import.meta.url), 'utf8')
      await writeFile(join(output, 'sw.js'), template
        .replace('/* BUILD_MANIFEST */ null', JSON.stringify({ version, base, entries })))
    },
  }
}
