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

document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <main>
    <p class="eyebrow">LOCAL PDF / EXPERIMENTAL RUST + WASM</p>
    <h1>Your documents.<br>Your device.</h1>
    <p class="intro">Merge selected pages locally. Your documents are not uploaded.</p>
    <section aria-labelledby="engine-heading">
      <h2 id="engine-heading">Processing engine</h2>
      <p id="engine-status" role="status">Preparing the WebAssembly engine...</p>
    </section>
    <section aria-labelledby="merge-heading">
      <h2 id="merge-heading">Merge PDFs</h2>
      <p class="note">
        Early compatibility prototype: simple PDFs only. Files with annotations,
        links, forms, bookmarks, layers, signatures, or encryption are rejected.
        No previews, offline installation, or advanced tools yet.
      </p>
      <p class="note">Provisional limits: 20 files, 20 MiB combined, 200 output pages,
        30 seconds per processing job. These are not guarantees against browser memory exhaustion.</p>
      <label for="files">Add PDF files (or drop them here)</label>
      <input id="files" type="file" accept=".pdf,application/pdf" multiple disabled />
      <ol id="documents" aria-label="PDF merge order"></ol>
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
const list = element<HTMLOListElement>('documents')
const acknowledgment = element<HTMLInputElement>('acknowledge')
const filename = element<HTMLInputElement>('output-name')
const merge = element<HTMLButtonElement>('merge')
const cancel = element<HTMLButtonElement>('cancel')
const clear = element<HTMLButtonElement>('clear')
const status = element<HTMLParagraphElement>('job-status')
const engineStatus = element<HTMLParagraphElement>('engine-status')
const download = element<HTMLAnchorElement>('download')

type Input = { id: string; file: File; pages: number; range: string }
let inputs: Input[] = []
let processor: Processor | undefined
let operation: AbortController | undefined
let outputUrl: string | undefined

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

function update(): void {
  const busy = Boolean(operation)
  picker.disabled = busy || !processor
  acknowledgment.disabled = busy
  filename.disabled = busy
  merge.disabled = busy || !processor || !inputs.length || !acknowledgment.checked
  cancel.disabled = !busy
  clear.disabled = !inputs.length && !busy && !outputUrl
  list.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input,button')
    .forEach((control) => { control.disabled = busy })
  list.querySelectorAll<HTMLButtonElement>('[data-edge="true"]')
    .forEach((button) => { button.disabled = true })
}

function render(focusId?: string): void {
  list.replaceChildren()
  inputs.forEach((input, index) => {
    const item = document.createElement('li')
    const title = document.createElement('strong')
    title.textContent = input.file.name
    const detail = document.createElement('p')
    detail.textContent = `${input.pages} pages`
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
        inputs = inputs.filter((entry) => entry.id !== input.id)
        invalidate()
        render()
        picker.focus()
      }, false, 'remove'],
    ] as const) {
      const button = document.createElement('button')
      button.textContent = text
      button.id = `${kind}-${input.id}`
      button.dataset.edge = String(edge)
      button.setAttribute('aria-label', `${text}: ${input.file.name}`)
      button.addEventListener('click', action)
      controls.append(button)
    }
    item.append(title, detail, label, range, controls)
    list.append(item)
  })
  update()
  if (focusId) {
    const control = document.getElementById(focusId) as HTMLButtonElement | null
    if (control && !control.disabled) control.focus()
    else list.querySelector<HTMLInputElement>('input')?.focus()
  }
}

function explain(error: unknown, files: File[] = []): string {
  if (!(error instanceof ProcessingError)) return 'Processing failed. No output was created.'
  const messages = {
    invalid: 'This PDF is malformed or cannot be read in strict mode.',
    encrypted: 'Encrypted PDFs are not supported, including files with empty passwords.',
    unsupported: 'This PDF contains features the prototype cannot safely preserve.',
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
  invalidate()
  const controller = new AbortController()
  operation = controller
  update()
  status.textContent = 'Inspecting local PDFs...'
  try {
    const all = [...inputs.map((input) => input.file), ...files]
    if (all.length > MAX_FILES || all.reduce((n, file) => n + file.size, 0) > MAX_INPUT_BYTES) {
      throw new ProcessingError('limit')
    }
    const bytes = await readInputs(files, controller.signal)
    const result = await processor.run({ type: 'inspect', inputs: bytes }, controller.signal)
    if (result.type !== 'inspect') throw new ProcessingError('engine')
    if (operation !== controller) return
    inputs.push(...files.map((file, index) => ({
      id: crypto.randomUUID(),
      file,
      pages: result.documents[index].pages,
      range: `1-${result.documents[index].pages}`,
    })))
    status.textContent = 'Files inspected. Choose page ranges and merge order.'
  } catch (error) {
    if (operation === controller) status.textContent = explain(error, files)
  } finally {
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
filename.addEventListener('input', () => {
  if (outputUrl) download.download = outputName(filename.value)
})
cancel.addEventListener('click', () => operation?.abort())
clear.addEventListener('click', () => {
  operation?.abort()
  operation = undefined
  inputs = []
  picker.value = ''
  filename.value = 'merged.pdf'
  invalidate()
  status.textContent = 'Session cleared. Local input references and output released.'
  render()
  picker.focus()
})

merge.addEventListener('click', async () => {
  if (!processor || operation || !acknowledgment.checked) return
  discardOutput()
  const controller = new AbortController()
  operation = controller
  update()
  status.textContent = 'Merging locally...'
  try {
    const selections = inputs.map((input) => selectPages(input.range, input.pages))
    if (selections.reduce((count, pages) => count + pages.length, 0) > 200) {
      throw new ProcessingError('limit')
    }
    const bytes = await readInputs(inputs.map((input) => input.file), controller.signal)
    const result = await processor.run(
      { type: 'merge', inputs: bytes, selections },
      controller.signal,
    )
    if (result.type !== 'merge') throw new ProcessingError('engine')
    if (operation !== controller) return
    outputUrl = URL.createObjectURL(new Blob([result.bytes], { type: 'application/pdf' }))
    download.href = outputUrl
    download.download = outputName(filename.value)
    download.hidden = false
    status.textContent = 'Merge complete. Download your PDF.'
    download.focus()
  } catch (error) {
    if (operation === controller) {
      status.textContent = explain(error, inputs.map((input) => input.file))
    }
  } finally {
    if (operation === controller) {
      operation = undefined
      update()
    }
  }
})

async function start(): Promise<void> {
  try {
    processor = await prepareProcessor()
    const result = await processor.run({ type: 'version' }, new AbortController().signal)
    if (result.type !== 'version') throw new ProcessingError('engine')
    engineStatus.textContent = `Rust/WASM engine ready (v${result.version}).`
    update()
  } catch {
    processor?.dispose()
    processor = undefined
    engineStatus.textContent = 'Engine unavailable. Run npm run build:wasm, then reload this page.'
  }
}

void start()
