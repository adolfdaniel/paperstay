import { copyFile, mkdir, readdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const packagePath = require.resolve('pdfjs-dist/package.json')
const { version } = require(packagePath)
const source = dirname(packagePath)
const destination = new URL(`../public/pdfjs/${version}/`, import.meta.url)
const files = []

for (const [kind, folder, extension] of [
  ['cMapUrl', 'cmaps', '.bcmap'],
  ['standardFontDataUrl', 'standard_fonts', /\.(?:pfb|ttf)$/],
  ['wasmUrl', 'wasm', /^(?:openjpeg|jbig2)\.wasm$/],
]) {
  const target = new URL(`${folder}/`, destination)
  await mkdir(target, { recursive: true })
  for (const filename of (await readdir(join(source, folder))).sort()) {
    const asset = typeof extension === 'string'
      ? filename.endsWith(extension)
      : extension.test(filename)
    if (asset || /license/i.test(filename)) {
      await copyFile(join(source, folder, filename), new URL(filename, target))
    }
    if (asset) files.push({ kind, filename, path: `${folder}/${filename}` })
  }
}

await copyFile(join(source, 'LICENSE'), new URL('LICENSE', destination))
await writeFile(
  new URL('manifest.json', destination),
  `${JSON.stringify({ version, files }, null, 2)}\n`,
)
const notices = new URL('../public/notices/', import.meta.url)
await mkdir(notices, { recursive: true })
await copyFile(new URL('../LICENSE', import.meta.url), new URL('Paperstay-LICENSE.txt', notices))
await copyFile(join(dirname(dirname(require.resolve('fflate'))), 'LICENSE'), new URL('fflate-LICENSE.txt', notices))
console.log(`Prepared ${files.length} PDF.js ${version} assets and license notices.`)
