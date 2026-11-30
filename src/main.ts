import './style.css'
import {
  MAX_FILES,
  MAX_INPUT_BYTES,
  outputName,
  prepareProcessor,
  ProcessingError,
  readInputs,
  selectPages,
} from './processing'
import type { Processor } from './processing'
import { PreviewError, preparePreviews } from './preview-engine'
import { Previews } from './previews'
import type { PreviewEditing } from './previews'
import { imagePixels, inspectImages, rasterize } from './image-tools'
import { initOffline, OfflineError } from './offline'

const tools = {
  merge: { title: 'Merge PDFs', action: 'Merge selected pages', download: 'Download merged PDF', base: 'merged', ext: 'pdf', single: false },
  extract: { title: 'Extract pages', action: 'Extract selected pages', download: 'Download extracted PDF', base: 'extracted', ext: 'pdf', single: true },
  split: { title: 'Split PDF', action: 'Split selected pages', download: 'Download split ZIP', base: 'split', ext: 'zip', single: true },
  organize: { title: 'Organize pages', action: 'Export organized PDF', download: 'Download organized PDF', base: 'organized', ext: 'pdf', single: true },
  images: { title: 'Images to PDF', action: 'Convert images to PDF', download: 'Download image PDF', base: 'images', ext: 'pdf', single: false },
  raster: { title: 'PDF to images', action: 'Export page images', download: 'Download page images', base: 'pages', ext: 'zip', single: true },
} as const
type Tool = keyof typeof tools

document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <main>
    <p class="eyebrow">LOCAL PDF / EXPERIMENTAL RUST + WASM</p>
    <h1>Your documents.<br>Your device.</h1>
    <p class="intro">PDF tools that run on your device. Your documents are not uploaded.</p>
    <section aria-labelledby="engine-heading">
      <h2 id="engine-heading">Processing engine</h2>
      <p id="engine-status" role="status">Preparing the WebAssembly engine...</p>
      <div id="offline"></div>
    </section>
    <section aria-labelledby="merge-heading">
      <h2 id="merge-heading">Merge PDFs</h2>
      <label for="tool">Tool</label>
      <select id="tool" disabled>
        <option value="merge">Merge PDFs</option>
        <option value="extract">Extract pages</option>
        <option value="split">Split PDF</option>
        <option value="organize">Organize pages</option>
        <option value="images">Images to PDF</option>
        <option value="raster">PDF to images</option>
      </select>
      <p id="tool-description" class="note"></p>
      <p class="note">
        Early compatibility prototype: simple PDFs only. Files with annotations,
        links, forms, bookmarks, layers, signatures, or encryption are rejected.
        Previews show source files, not exported results. Compatibility remains experimental.
      </p>
      <p class="note">Provisional limits: 20 files, 20 MiB combined, 200 output pages,
        30 seconds per processing job. These are not guarantees against browser memory exhaustion.</p>
      <label for="files">Add PDF files (or drop them here)</label>
      <input id="files" type="file" accept=".pdf,application/pdf" multiple disabled />
      <ol id="documents" aria-label="PDF merge order"></ol>
      <div id="previews" class="preview-panel" aria-labelledby="preview-heading" hidden></div>
      <div id="image-options" hidden>
        <label for="page-size">Image PDF page size</label>
        <select id="page-size"><option value="image">Image-sized (1 pixel = 1 PDF point)</option>
          <option value="a4">A4</option><option value="letter">Letter</option></select>
        <label for="orientation">Fixed page orientation</label>
        <select id="orientation"><option value="portrait">Portrait</option><option value="landscape">Landscape</option></select>
        <p class="note">Images are fitted without cropping, oriented from JPEG EXIF, and composited
          onto white. Decoding to RGB strips source metadata and can change color/quality.
          8-bit non-interlaced PNG and baseline/progressive grayscale/RGB JPEG only;
          ICC profiles, CMYK, animated PNG, and PNG EXIF are rejected. Maximum 16 million pixels combined.</p>
      </div>
      <div id="raster-options" hidden>
        <label for="image-format">Image format</label>
        <select id="image-format"><option value="png">PNG (lossless)</option><option value="jpeg">JPEG (lossy)</option></select>
        <label for="image-dpi">Image DPI</label>
        <select id="image-dpi"><option value="72">72</option><option value="150" selected>150</option><option value="300">300</option></select>
        <label for="image-quality">JPEG quality (%)</label>
        <input id="image-quality" type="number" min="10" max="100" value="85" />
        <p class="note">Images do not retain searchable text or PDF accessibility structure.
          Pages use their visible crop and rotation on white. One image downloads directly;
          multiple images form one ZIP. Maximum 16 million pixels per page and 40 MiB output.</p>
      </div>
      <label for="output-name">Output filename</label>
      <input id="output-name" type="text" value="merged.pdf" maxlength="120" />
      <label class="acknowledgment">
        <input id="acknowledge" type="checkbox" />
        I understand this experimental tool may not preserve every PDF feature.
        Document-level metadata is not retained. Modifications generally invalidate
        digital signatures. This is not a sanitizer.
      </label>
      <div class="actions">
        <button id="merge" disabled>Merge selected pages</button>
        <button id="cancel" disabled>Cancel</button>
        <button id="clear" disabled>Clear session</button>
      </div>
      <p id="job-status" role="status"></p>
      <a id="download" hidden>Download merged PDF</a>
    </section>
  </main>
`

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const picker = element<HTMLInputElement>('files')
const tool = element<HTMLSelectElement>('tool')
const list = element<HTMLOListElement>('documents')
const acknowledgment = element<HTMLInputElement>('acknowledge')
const filename = element<HTMLInputElement>('output-name')
const merge = element<HTMLButtonElement>('merge')
const cancel = element<HTMLButtonElement>('cancel')
const clear = element<HTMLButtonElement>('clear')
const status = element<HTMLParagraphElement>('job-status')
const engineStatus = element<HTMLParagraphElement>('engine-status')
const download = element<HTMLAnchorElement>('download')

type Input = { id: string; file: File; kind: 'pdf' | 'image'; pages: number; range: string;
  plan: { page: number; rotation: number }[]; previewError?: boolean }
let inputs: Input[] = []
let processor: Processor | undefined
let previews: Previews | undefined
let operation: AbortController | undefined
let outputUrl: string | undefined
let outputExtension = 'pdf'
let previewAssets: Awaited<ReturnType<typeof preparePreviews>> | undefined
let offline: { beforeJob(): Promise<void>; refresh(): void } | undefined

function current() { return tools[tool.value as Tool] }
function compatible(input: Input) { return input.kind === (tool.value === 'images' ? 'image' : 'pdf') }
function defaultName() { return `${current().base}.${current().ext}` }

function downloadName(): string {
  return outputName(filename.value.replace(/\.(pdf|zip|png|jpe?g)$/i, ''), current().base)
    .replace(/\.pdf$/, `.${outputExtension}`)
}

function discardOutput(): void {
  if (outputUrl) URL.revokeObjectURL(outputUrl)
  outputUrl = undefined
  download.hidden = true
  download.removeAttribute('href')
}

function invalidate(): void {
  acknowledgment.checked = false
  discardOutput()
}

function pageRange(pages: number[]): string {
  const ranges: string[] = []
  for (let first = 0; first < pages.length;) {
    let last = first
    while (last + 1 < pages.length && pages[last + 1] === pages[last] + 1) last++
    ranges.push(first === last ? String(pages[first]) : `${pages[first]}-${pages[last]}`)
    first = last + 1
  }
  return ranges.join(', ')
}

function previewEditing(input: Input): PreviewEditing {
  if (tool.value === 'organize') {
    return { kind: 'organize', pages: input.plan, change: (pages) => {
      if (operation || !inputs.includes(input)) return
      input.plan = pages
      invalidate()
      status.textContent = `Working plan updated: ${pages.length} pages. Review the page order and rotations before exporting.`
      render()
    } }
  }
  let selected: number[] | undefined
  try { selected = input.range.trim() ? selectPages(input.range, input.pages) : [] } catch { selected = undefined }
  return { kind: 'select', selected, change: (pages) => {
    if (operation || !inputs.includes(input)) return
    input.range = pageRange(pages)
    element<HTMLInputElement>(`range-${input.id}`).value = input.range
    invalidate()
    status.textContent = `Page selection updated: ${pages.length} pages. Review and acknowledge before exporting.`
    update()
  } }
}

function update(): void {
  const busy = Boolean(operation)
  const config = current()
  tool.disabled = busy || !processor
  picker.multiple = !config.single
  picker.accept = tool.value === 'images' ? '.png,.jpg,.jpeg,image/png,image/jpeg' : '.pdf,application/pdf'
  document.querySelector<HTMLLabelElement>('label[for="files"]')!.textContent = tool.value === 'images'
    ? 'Add JPEG/PNG images (or drop them here)' : 'Add PDF files (or drop them here)'
  picker.disabled = busy || !processor
  acknowledgment.disabled = busy
  filename.disabled = busy
  merge.disabled = busy || !processor || !inputs.length || !acknowledgment.checked ||
    inputs.some((input) => input.previewError || !compatible(input)) || (config.single && inputs.length !== 1) ||
    (tool.value === 'organize' && !inputs[0]?.plan.length)
  merge.textContent = config.action
  download.textContent = config.download
  element<HTMLHeadingElement>('merge-heading').textContent = config.title
  element<HTMLParagraphElement>('tool-description').textContent = inputs.some((input) => !compatible(input))
    ? 'This tool needs different input files. Remove incompatible files explicitly; originals are kept.'
    : config.single && inputs.length > 1
      ? `${tool.value === 'extract' ? 'Extract' : config.title} requires exactly one PDF. Remove extra files or switch tools; your files are kept.`
      : tool.value === 'organize'
        ? 'Move, rotate, or delete pages below. Rotations are relative to the original. Deleting every page disables export.'
        : tool.value === 'images'
          ? 'Add JPEG/PNG images and arrange their page order.'
          : tool.value === 'merge'
            ? 'Combine the selected pages from each PDF in the visible file order.'
            : 'Choose one PDF and enter page ranges. Overlaps select each page once, in document order.'
  element('image-options').hidden = tool.value !== 'images'
  element('raster-options').hidden = tool.value !== 'raster'
  for (const id of ['page-size', 'orientation', 'image-format', 'image-dpi', 'image-quality']) {
    element<HTMLInputElement | HTMLSelectElement>(id).disabled = busy
  }
  list.setAttribute('aria-label', tool.value === 'merge' ? 'PDF merge order' : 'Tool input order')
  cancel.disabled = !busy
  clear.disabled = !inputs.length && !busy && !outputUrl
  list.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input,button')
    .forEach((control) => { control.disabled = busy })
  list.querySelectorAll<HTMLButtonElement>('[data-edge="true"]')
    .forEach((button) => { button.disabled = true })
  const previewInput = inputs.find((input) => input.id === previews?.activeId)
  if (previewInput) previews?.sync(previewInput.id, previewEditing(previewInput))
  offline?.refresh()
}

function render(focusId?: string): void {
  list.replaceChildren()
  inputs.forEach((input, index) => {
    const item = document.createElement('li')
    const title = document.createElement('strong')
    title.textContent = input.file.name
    const detail = document.createElement('p')
    detail.textContent = input.kind === 'image' ? 'Image' : `${input.pages} pages`
    if (input.previewError) detail.textContent += ' - Preview failed. Remove and add this file again to retry.'
    const label = document.createElement('label')
    label.htmlFor = `range-${input.id}`
    label.textContent = 'Pages (for example 1-3, 5)'
    const range = document.createElement('input')
    range.id = label.htmlFor
    range.value = input.range
    range.inputMode = 'text'
    range.addEventListener('input', () => {
      input.range = range.value
      invalidate()
      update()
    })
    const controls = document.createElement('div')
    controls.className = 'actions'
    const preview = document.createElement('button')
    preview.id = `preview-${input.id}`
    preview.textContent = 'Preview pages'
    preview.setAttribute('aria-label', `Preview pages: ${input.file.name}`)
    preview.addEventListener('click', () => {
      void (async () => {
        try {
          await offline?.beforeJob()
          if (!operation && inputs.includes(input)) await previews?.show(input, previewEditing(input))
        } catch (error) {
          status.textContent = explain(error)
        }
      })()
    })
    if (input.kind === 'pdf') controls.append(preview)
    const move = (offset: number) => {
      const target = index + offset
      ;[inputs[index], inputs[target]] = [inputs[target], inputs[index]]
      invalidate()
      render(`${offset < 0 ? 'up' : 'down'}-${input.id}`)
    }
    for (const [text, action, edge, kind] of [
      ['Move up', () => move(-1), index === 0, 'up'],
      ['Move down', () => move(1), index === inputs.length - 1, 'down'],
      ['Remove', () => {
        if (previews?.activeId === input.id) previews.clear()
        inputs = inputs.filter((entry) => entry.id !== input.id)
        invalidate()
        render()
        picker.focus()
      }, false, 'remove'],
    ] as const) {
      if (current().single && kind !== 'remove') continue
      const button = document.createElement('button')
      button.textContent = text
      button.id = `${kind}-${input.id}`
      button.dataset.edge = String(edge)
      button.setAttribute('aria-label', `${text}: ${input.file.name}`)
      button.addEventListener('click', action)
      controls.append(button)
    }
    item.append(title, detail)
    if (input.kind === 'pdf' && tool.value !== 'organize') item.append(label, range)
    item.append(controls)
    if (tool.value === 'organize' && compatible(input)) {
      const pages = document.createElement('ol')
      pages.setAttribute('aria-label', 'Working page order')
      input.plan.forEach((entry, position) => {
        const row = document.createElement('li')
        row.textContent = `Page ${entry.page} (+${entry.rotation} degrees) `
        for (const [label, change, edge, action] of [
          ['Move up', () => { [input.plan[position - 1], input.plan[position]] = [entry, input.plan[position - 1]] }, position === 0, 'up'],
          ['Move down', () => { [input.plan[position + 1], input.plan[position]] = [entry, input.plan[position + 1]] }, position === input.plan.length - 1, 'down'],
          ['Rotate clockwise', () => { entry.rotation = (entry.rotation + 90) % 360 }, false, 'rotate'],
          ['Delete', () => { input.plan.splice(position, 1) }, false, 'delete'],
        ] as const) {
          const button = document.createElement('button')
          button.textContent = label
          button.id = `page-${input.id}-${entry.page}-${action}`
          button.dataset.edge = String(edge)
          button.setAttribute('aria-label', `${label}: page ${entry.page}`)
          button.addEventListener('click', () => {
            change()
            invalidate()
            status.textContent = `Working plan updated: ${input.plan.length} pages. Review the page order and rotations before exporting.`
            render(button.id)
          })
          row.append(button)
        }
        pages.append(row)
      })
      const reset = document.createElement('button')
      reset.textContent = 'Restore original pages'
      reset.id = `restore-${input.id}`
      reset.addEventListener('click', () => {
        input.plan = Array.from({ length: input.pages }, (_, index) => ({ page: index + 1, rotation: 0 }))
        invalidate()
        render(reset.id)
      })
      item.append(pages, reset)
    }
    list.append(item)
  })
  update()
  if (focusId) {
    const control = document.getElementById(focusId) as HTMLButtonElement | null
    if (control && !control.disabled) control.focus()
    else list.querySelector<HTMLElement>('input,button')?.focus()
  }
}

function explain(error: unknown, files: File[] = []): string {
  if (error instanceof PreviewError || error instanceof OfflineError) return error.message
  if (!(error instanceof ProcessingError)) return 'Processing failed. No output was created.'
  const messages = {
    invalid: tool.value === 'images' ? 'This image is malformed or cannot be read.' : 'This PDF is malformed or cannot be read in strict mode.',
    encrypted: 'Encrypted PDFs are not supported, including files with empty passwords.',
    unsupported: tool.value === 'images' ? 'Use supported RGB JPEG or PNG without ICC profiles.'
      : 'This PDF contains features the prototype cannot safely preserve.',
    limit: 'The document or job exceeds the provisional resource limits.',
    selection: 'Enter valid page ranges within each document, such as 1-3, 5.',
    cancelled: 'Cancelled. Your input files are unchanged.',
    timeout: 'Processing timed out. Try fewer or smaller documents.',
    engine: 'The engine could not complete this job. Try again or reload the page.',
  }
  const file = error.inputIndex === undefined ? undefined : files[error.inputIndex]
  return `${file ? `${file.name}: ` : ''}${messages[error.code]}`
}

async function addFiles(files: File[]): Promise<void> {
  if (!processor || operation || !files.length) return
  if (current().single && inputs.length + files.length > 1) {
    status.textContent = `${tool.value === 'extract' ? 'Extract' : current().title} requires exactly one PDF. Remove the current file before adding another.`
    return
  }
  if (inputs.some((input) => !compatible(input))) {
    status.textContent = 'Remove incompatible files before adding files for this tool.'
    return
  }
  invalidate()
  previews?.clear()
  const controller = new AbortController()
  let timedOut = false
  const deadline = window.setTimeout(() => { timedOut = true; controller.abort() }, 30_000)
  operation = controller
  update()
  status.textContent = 'Inspecting local PDFs...'
  try {
    await offline?.beforeJob()
    const all = [...inputs.map((input) => input.file), ...files]
    if (all.length > MAX_FILES || all.reduce((n, file) => n + file.size, 0) > MAX_INPUT_BYTES) {
      throw new ProcessingError('limit')
    }
    let counts: number[]
    const imageInput = tool.value === 'images'
    if (imageInput) {
      await inspectImages(all, controller.signal)
      counts = files.map(() => 1)
    } else {
      const bytes = await readInputs(files, controller.signal)
      const result = await processor.run({ type: 'inspect', inputs: bytes }, controller.signal)
      if (result.type !== 'inspect') throw new ProcessingError('engine')
      counts = result.documents.map((document) => document.pages)
    }
    if (operation !== controller) return
    inputs.push(...files.map((file, index) => ({
      id: crypto.randomUUID(),
      file,
      kind: imageInput ? 'image' as const : 'pdf' as const,
      pages: counts[index],
      range: `1-${counts[index]}`,
      plan: Array.from({ length: counts[index] }, (_, page) => ({ page: page + 1, rotation: 0 })),
    })))
    status.textContent = imageInput ? 'Images inspected. Choose their order and page size.' : tool.value === 'extract'
      ? 'File inspected. Choose page ranges to extract.'
      : 'Files inspected. Choose page ranges and merge order.'
  } catch (error) {
    if (operation === controller) status.textContent = explain(
      timedOut ? new ProcessingError('timeout') : controller.signal.aborted ? new ProcessingError('cancelled') : error,
      tool.value === 'images' ? [...inputs.map((input) => input.file), ...files] : files)
  } finally {
    window.clearTimeout(deadline)
    if (operation === controller) {
      operation = undefined
      render()
    }
  }
}

picker.addEventListener('change', () => {
  void addFiles(Array.from(picker.files ?? []))
  picker.value = ''
})

document.querySelector('main')!.addEventListener('dragover', (event) => {
  event.preventDefault()
})
document.querySelector('main')!.addEventListener('drop', (event) => {
  event.preventDefault()
  void addFiles(Array.from((event as DragEvent).dataTransfer?.files ?? []))
})
acknowledgment.addEventListener('change', update)
tool.addEventListener('change', () => {
  previews?.clear()
  invalidate()
  outputExtension = current().ext
  if (Object.values(tools).some((config) => filename.value === `${config.base}.${config.ext}`)) {
    filename.value = defaultName()
  }
  status.textContent = 'Tool changed. Your input files and page ranges are kept; review and acknowledge before exporting.'
  render()
})
for (const id of ['page-size', 'orientation', 'image-format', 'image-dpi', 'image-quality']) {
  element(id).addEventListener(id === 'image-quality' ? 'input' : 'change', () => { invalidate(); update() })
}
filename.addEventListener('input', () => {
  if (outputUrl) download.download = downloadName()
})
cancel.addEventListener('click', () => operation?.abort())
clear.addEventListener('click', () => {
  previews?.clear()
  operation?.abort()
  operation = undefined
  inputs = []
  picker.value = ''
  outputExtension = current().ext
  filename.value = defaultName()
  invalidate()
  status.textContent = 'Session cleared. Local input references and output released.'
  render()
  picker.focus()
})

merge.addEventListener('click', async () => {
  if (!processor || operation || !acknowledgment.checked || inputs.some((input) => input.previewError)) return
  const mode = tool.value as Tool
  if (!inputs.length || inputs.some((input) => !compatible(input)) ||
    (current().single && inputs.length !== 1) || (mode === 'organize' && !inputs[0].plan.length)) return
  previews?.clear()
  discardOutput()
  const controller = new AbortController()
  let timedOut = false
  const deadline = window.setTimeout(() => { timedOut = true; controller.abort() }, 30_000)
  operation = controller
  update()
  status.textContent = `${current().title}: processing locally...`
  try {
    await offline?.beforeJob()
    const selections = mode === 'images' || mode === 'organize' ? [] :
      inputs.map((input) => selectPages(input.range, input.pages))
    if (selections.reduce((count, pages) => count + pages.length, 0) > 200) {
      throw new ProcessingError('limit')
    }
    let output: Uint8Array<ArrayBuffer>
    outputExtension = current().ext
    if (mode === 'raster') {
      if (!previewAssets) throw new ProcessingError('engine')
      const quality = Number(element<HTMLInputElement>('image-quality').value) / 100
      if (!Number.isFinite(quality) || quality < 0.1 || quality > 1) throw new ProcessingError('selection')
      const images = await rasterize(inputs[0].file, inputs[0].pages, selections[0], previewAssets, {
        format: element<HTMLSelectElement>('image-format').value as 'png' | 'jpeg',
        dpi: Number(element<HTMLSelectElement>('image-dpi').value) as 72 | 150 | 300, quality,
      }, controller.signal)
      if (images.inputs.length === 1) {
        output = new Uint8Array(images.inputs[0])
        outputExtension = images.names[0].endsWith('.png') ? 'png' : 'jpg'
      } else {
        const result = await processor.run({ type: 'archive', ...images }, controller.signal)
        if (!('bytes' in result)) throw new ProcessingError('engine')
        output = result.bytes
      }
    } else {
      let result
      if (mode === 'images') {
        const pixels = await imagePixels(inputs.map((input) => input.file), controller.signal)
        result = await processor.run({ type: 'images', ...pixels, options: {
          size: element<HTMLSelectElement>('page-size').value as 'image' | 'a4' | 'letter',
          landscape: element<HTMLSelectElement>('orientation').value === 'landscape',
        } }, controller.signal)
      } else {
        const bytes = await readInputs(inputs.map((input) => input.file), controller.signal)
        result = await processor.run(mode === 'organize'
          ? { type: 'organize', inputs: [bytes[0]], pages: inputs[0].plan }
          : mode === 'merge' ? { type: 'merge', inputs: bytes, selections }
            : { type: mode, inputs: [bytes[0]], selections: [selections[0]] }, controller.signal)
      }
      if (!('bytes' in result) || result.type !== mode) throw new ProcessingError('engine')
      output = result.bytes
    }
    if (operation !== controller) return
    if (controller.signal.aborted) throw new ProcessingError('cancelled')
    const mime = outputExtension === 'pdf' ? 'application/pdf' : outputExtension === 'zip'
      ? 'application/zip' : outputExtension === 'png' ? 'image/png' : 'image/jpeg'
    outputUrl = URL.createObjectURL(new Blob([output], { type: mime }))
    download.href = outputUrl
    download.download = downloadName()
    download.hidden = false
    status.textContent = 'Complete. Download your result.'
    download.focus()
  } catch (error) {
    if (operation === controller) {
      status.textContent = explain(timedOut ? new ProcessingError('timeout') :
        controller.signal.aborted ? new ProcessingError('cancelled') : error, inputs.map((input) => input.file))
    }
  } finally {
    window.clearTimeout(deadline)
    if (operation === controller) {
      operation = undefined
      update()
    }
  }
})

async function start(): Promise<void> {
  const offlineReady = initOffline(element('offline'), () => Boolean(operation || inputs.length))
    .then((state) => { offline = state })
  let prepared: Processor | undefined
  try {
    prepared = await prepareProcessor()
    const assets = await preparePreviews()
    previewAssets = assets
    previews = new Previews(element<HTMLDivElement>('previews'), assets, (id) => {
      const input = inputs.find((entry) => entry.id === id)
      if (!input) return
      input.previewError = true
      invalidate()
      render()
    })
    const result = await prepared.run({ type: 'version' }, new AbortController().signal)
    if (result.type !== 'version') throw new ProcessingError('engine')
    await offlineReady
    processor = prepared
    engineStatus.textContent = `Rust/WASM engine ready (v${result.version}).`
    update()
  } catch (error) {
    prepared?.dispose()
    processor = undefined
    engineStatus.textContent = error instanceof PreviewError
      ? error.message
      : 'Engine unavailable. Run npm run build:wasm, then reload this page.'
  }
}

void start()
