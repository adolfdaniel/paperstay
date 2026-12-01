import { createHash } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const version = '7.0.0'
const destination = new URL(`../public/ocr/${version}/`, import.meta.url)
const sources = {}
for (const [name, expected] of [
  ['tesseract.js', version],
  ['tesseract.js-core', version],
  ['@tesseract.js-data/eng', '1.0.0'],
]) {
  const path = require.resolve(`${name}/package.json`)
  if (require(path).version !== expected) throw new Error(`Unexpected ${name} version; review OCR assets and notices.`)
  sources[name] = dirname(path)
}

const assets = [
  ['worker', 'tesseract.js', 'dist/worker.min.js', 'worker.min.js'],
  ['core', 'tesseract.js-core', 'tesseract-core-lstm.wasm.js', 'tesseract-core-lstm.wasm.js'],
  ['wasm', 'tesseract.js-core', 'tesseract-core-lstm.wasm', 'tesseract-core-lstm.wasm'],
  // Avoid automatic HTTP gzip decoding; the worker receives these exact compressed bytes.
  ['english', '@tesseract.js-data/eng', '4.0.0_best_int/eng.traineddata.gz', 'eng.traineddata.bin'],
]
// Read every source before replacing a previous successful preparation.
const contents = await Promise.all(assets.map(([, name, path]) => readFile(join(sources[name], path))))
await mkdir(destination, { recursive: true })
await rm(new URL('eng.traineddata.gz', destination), { force: true })
const files = {}
for (const [index, [kind, , , path]] of assets.entries()) {
  const bytes = contents[index]
  await writeFile(new URL(path, destination), bytes)
  files[kind] = { path, sha256: createHash('sha256').update(bytes).digest('hex') }
}
await writeFile(new URL('manifest.json', destination), `${JSON.stringify({ version, files }, null, 2)}\n`)
console.log(`Prepared ${assets.length} OCR ${version} assets (${contents.reduce((size, bytes) => size + bytes.length, 0)} bytes).`)
