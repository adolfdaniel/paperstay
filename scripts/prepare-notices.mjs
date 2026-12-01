import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const destination = new URL('../public/notices/', import.meta.url)
const require = createRequire(import.meta.url)
const run = (command, args) => execFileSync(command, args, { cwd: root, encoding: 'utf8' }).trim()
const metadata = JSON.parse(run('cargo', [
  'metadata', '--format-version', '1', '--locked', '--offline', '--filter-platform', 'wasm32-unknown-unknown',
]))
const resolved = new Set(metadata.resolve.nodes.map((node) => node.id))
const packages = metadata.packages.filter((pkg) =>
  resolved.has(pkg.id) && !metadata.workspace_members.includes(pkg.id),
).sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
const notices = [
  'Paperstay third-party notices',
  'This inventory includes the resolved Rust build dependency graph, not just code linked into the WASM output.',
  'Rust standard-library notices are distributed separately in Rust-COPYRIGHT-library.html.',
  'PDF.js font/CMap/decoder notices are also distributed with their corresponding assets.',
  'OCR notices include the installed JavaScript dependency graph, embedded browser-worker modules, native core libraries, system runtime, and English model.',
]
const inventory = []

for (const pkg of packages) {
  const directory = dirname(pkg.manifest_path)
  const files = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && /^(licen[cs]e|copying|copyright|notice|unlicense)(?:[._-]|$)/i.test(entry.name))
    .map((entry) => join(directory, entry.name)).sort()
  if (pkg.license_file) {
    const path = resolve(directory, pkg.license_file)
    if (relative(directory, path).startsWith('..')) throw new Error(`License outside package: ${pkg.name}`)
    if (!files.includes(path)) files.push(path)
  }
  // This crate omits its notice. Its upstream repository licenses the workspace:
  // github.com/dropbox/rust-alloc-no-stdlib/blob/ae42d22078b98549e987d2f03d12df7b984fde47/LICENSE
  if (pkg.name === 'alloc-stdlib' && pkg.version === '0.2.4' && !files.length) {
    files.push(fileURLToPath(new URL('./licenses/alloc-stdlib-0.2.4-LICENSE', import.meta.url)))
  }
  if (!pkg.license || !files.length) throw new Error(`Missing license/notice for ${pkg.name} ${pkg.version}`)
  notices.push(`\n${'='.repeat(72)}\n${pkg.name} ${pkg.version}\nLicense: ${pkg.license}`)
  for (const file of files) notices.push(`\n--- ${basename(file)} ---\n${await readFile(file, 'utf8')}`)
  inventory.push({ name: pkg.name, version: pkg.version, license: pkg.license, repository: pkg.repository })
}

const ocrSources = JSON.parse(await readFile(new URL('./licenses/ocr-sources.json', import.meta.url), 'utf8'))
for (const [name, version] of Object.entries(ocrSources.packages)) {
  const pkg = JSON.parse(await readFile(require.resolve(`${name}/package.json`), 'utf8'))
  if (pkg.version !== version) throw new Error(`Review OCR distribution notices for ${name} ${pkg.version}.`)
}
const englishDirectory = dirname(require.resolve('@tesseract.js-data/eng/package.json'))
const english = await readFile(join(englishDirectory, '4.0.0_best_int/eng.traineddata.gz'))
const modelBlob = createHash('sha1').update(`blob ${english.length}\0`).update(english).digest('hex')
if (modelBlob !== '730a6a59010b9440e38dd85f9fe6b6bf0637e6eb') {
  throw new Error('English model differs from its verified upstream source; review its provenance and license.')
}

const npmPackages = new Map()
async function visitNpm(name, from = require) {
  const path = from.resolve(`${name}/package.json`)
  if (npmPackages.has(path)) return
  const pkg = JSON.parse(await readFile(path, 'utf8'))
  npmPackages.set(path, { directory: dirname(path), pkg })
  const nested = createRequire(path)
  for (const dependency of Object.keys(pkg.dependencies ?? {}).sort()) await visitNpm(dependency, nested)
}
for (const name of ['pdfjs-dist', 'fflate', 'tesseract.js']) await visitNpm(name)

for (const { directory, pkg } of [...npmPackages.values()].sort((a, b) =>
  a.pkg.name.localeCompare(b.pkg.name) || a.pkg.version.localeCompare(b.pkg.version),
)) {
  const { name, version } = pkg
  const files = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && /^(licen[cs]e|copying|copyright|notice|unlicense)(?:[._-]|$)/i.test(entry.name))
    .map((entry) => entry.name).sort()
  const supplemental = ocrSources.components.find((component) => component.name === name && component.version === version)
  const license = supplemental?.license ?? pkg.license
  if (!license || (!files.length && !supplemental)) throw new Error(`Missing license/notice for ${name} ${version}`)
  notices.push(`\n${'='.repeat(72)}\n${name} ${version}\nLicense: ${license}`)
  for (const file of files) notices.push(`\n--- ${name}/${file} ---\n${await readFile(join(directory, file), 'utf8')}`)
  if (name === 'pdfjs-dist') {
    for (const folder of ['cmaps', 'standard_fonts', 'wasm']) {
      for (const file of (await readdir(join(directory, folder))).filter((file) => /license/i.test(file)).sort()) {
        notices.push(`\n--- ${name}/${folder}/${file} ---\n${await readFile(join(directory, folder, file), 'utf8')}`)
      }
    }
  }
  if (name === 'tesseract.js') {
    for (const file of ['worker.min.js.LICENSE.txt', 'tesseract.min.js.LICENSE.txt']) {
      notices.push(`\n--- ${name}/dist/${file} ---\n${await readFile(join(directory, 'dist', file), 'utf8')}`)
    }
  }
  inventory.push({ name, version, license, repository: pkg.repository })
}

notices.push(`\n${'='.repeat(72)}\nOCR distribution provenance\n\n${ocrSources.provenance.join('\n\n')}`)
inventory.push({
  name: '@tesseract.js-data/eng', version: '1.0.0', license: 'Apache-2.0',
  packageDeclaredLicense: 'MIT',
  packageFiles: ['4.0.0_best_int/eng.traineddata.gz'],
  distributedFiles: ['ocr/7.0.0/eng.traineddata.bin'],
  repository: 'https://github.com/naptha/tessdata',
  revision: 'b86746569320a6103cea84cc2b8d9ee74f0f45d3',
  note: 'Model license follows tessdata_best, not the package wrapper metadata. See OCR distribution provenance.',
})
for (const component of ocrSources.components) {
  const revision = component.revision ?? component.version
  if (!component.license || !component.files.length || !/^[a-f0-9]{40}$/.test(revision)) {
    throw new Error(`Incomplete OCR notice provenance: ${component.name}`)
  }
  const sources = []
  notices.push(`\n${'='.repeat(72)}\n${component.name} ${component.version}\nLicense: ${component.license}\nRepository: ${component.repository}\nRevision: ${revision}`)
  for (const file of component.files) {
    if (basename(file.file) !== file.file) throw new Error(`Invalid OCR notice filename: ${file.file}`)
    const url = file.url ?? (component.repository.startsWith('https://gitlab.com/')
      ? `${component.repository}/-/raw/${revision}/${file.path}`
      : `${component.repository.replace('https://github.com/', 'https://raw.githubusercontent.com/')}/${revision}/${file.path}`)
    const text = await readFile(new URL(`./licenses/${file.file}`, import.meta.url), 'utf8')
    if (!text.trim() || /<!doctype html|<html\b/i.test(text)) throw new Error(`Invalid OCR notice: ${file.file}`)
    notices.push(`\n--- ${file.file} ---\nSource: ${url}${file.extract ? `\nExcerpt: ${file.extract}` : ''}\n\n${text}`)
    sources.push({ path: file.path, url, sha256: createHash('sha256').update(text).digest('hex') })
  }
  const item = {
    name: component.name, version: component.version, license: component.license,
    repository: component.repository, revision, sources,
  }
  const existing = inventory.find((entry) => entry.name === item.name && entry.version === item.version)
  if (existing) Object.assign(existing, item)
  else inventory.push(item)
}

await mkdir(destination, { recursive: true })
await writeFile(new URL('THIRD-PARTY-NOTICES.txt', destination), `${notices.join('\n')}\n`)
await writeFile(new URL('dependencies.json', destination), `${JSON.stringify(inventory, null, 2)}\n`)
const sysroot = run('rustc', ['--print', 'sysroot'])
const standardLibrary = join(sysroot, 'share/doc/rust/COPYRIGHT-library.html')
const html = await readFile(standardLibrary, 'utf8')
if (/<(?:script|iframe|img|link)\b|http-equiv\s*=/i.test(html)) {
  throw new Error('Review active content in the Rust standard-library notice before distribution.')
}
await copyFile(standardLibrary, new URL('Rust-COPYRIGHT-library.html', destination))
console.log(`Prepared license inventory and notices for ${inventory.length} dependencies and the Rust standard library.`)
