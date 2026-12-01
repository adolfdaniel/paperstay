import { execFileSync } from 'node:child_process'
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

for (const name of ['pdfjs-dist', 'fflate']) {
  const directory = name === 'fflate'
    ? dirname(dirname(require.resolve(name))) : dirname(require.resolve(`${name}/package.json`))
  const pkg = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
  notices.push(`\n${'='.repeat(72)}\n${name} ${pkg.version}\nLicense: ${pkg.license}\n${await readFile(join(directory, 'LICENSE'), 'utf8')}`)
  if (name === 'pdfjs-dist') {
    for (const folder of ['cmaps', 'standard_fonts', 'wasm']) {
      for (const file of (await readdir(join(directory, folder))).filter((file) => /license/i.test(file)).sort()) {
        notices.push(`\n--- ${name}/${folder}/${file} ---\n${await readFile(join(directory, folder, file), 'utf8')}`)
      }
    }
  }
  inventory.push({ name, version: pkg.version, license: pkg.license })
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
