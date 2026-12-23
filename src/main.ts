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
import { prepareOcr, recognizePdf } from './ocr'

const tools = {
  merge: { title: 'Merge PDFs', action: 'Merge selected pages', download: 'Download merged PDF', base: 'merged', ext: 'pdf', single: false },
  extract: { title: 'Extract pages', action: 'Extract selected pages', download: 'Download extracted PDF', base: 'extracted', ext: 'pdf', single: true },
  split: { title: 'Split PDF', action: 'Split selected pages', download: 'Download split ZIP', base: 'split', ext: 'zip', single: true },
  organize: { title: 'Organize pages', action: 'Export organized PDF', download: 'Download organized PDF', base: 'organized', ext: 'pdf', single: true },
  images: { title: 'Images to PDF', action: 'Convert images to PDF', download: 'Download image PDF', base: 'images', ext: 'pdf', single: false },
  raster: { title: 'PDF to images', action: 'Export page images', download: 'Download page images', base: 'pages', ext: 'zip', single: true },
  ocr: { title: 'Recognize text (OCR)', action: 'Recognize English text', download: 'Download recognized text', base: 'recognized', ext: 'txt', single: true },
} as const
type Tool = keyof typeof tools
const toolDetails: Record<Tool, { hint: string; icon: string }> = {
  merge: { hint: 'Bring documents together', icon: '<path d="M8 3H4v14h4M16 7h4v14h-4M9 12h6m-3-3 3 3-3 3"/>' },
  extract: { hint: 'Keep just the pages you need', icon: '<path d="M13 3H4v18h9M10 12h10m-3-3 3 3-3 3"/>' },
  split: { hint: 'One page, one PDF', icon: '<path d="M12 3v6m0 0-7 6m7-6 7 6M3 15h5v6H3zm13 0h5v6h-5z"/>' },
  organize: { hint: 'A new order for your pages', icon: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 17h7m-3-3 3 3-3 3"/>' },
  images: { hint: 'Turn pictures into pages', icon: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8" cy="8" r="1"/><path d="m3 17 5-5 4 4 3-3 6 6"/>' },
  raster: { hint: 'Take your pages as images', icon: '<path d="M8 3H4v18h16v-4M14 3h7v7m0-7-10 10M8 17h8"/>' },
  ocr: { hint: 'Read text from scanned pages', icon: '<path d="M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5M8 8h8m-4 0v9m-3 0h6"/>' },
}
const icon = (paths: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`

const themeKey = 'paperstay-appearance'
function applyAppearance(value: string): void {
  document.documentElement.dataset.theme = ['light', 'dark'].includes(value) ? value : 'system'
}
try { applyAppearance(localStorage.getItem(themeKey) ?? 'system') } catch { applyAppearance('system') }

document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <div class="app-shell">
    <a class="skip-link" href="#workspace">Skip to workspace</a>
    <header class="app-header">
      <a class="brand" href="#workspace" aria-label="Paperstay workspace">
        <img src="${import.meta.env.BASE_URL}icons/app-icon.svg" width="40" height="40" alt="" />
        <span>paperstay<span class="brand-dot">.</span></span>
      </a>
      <span class="brand-caption">Less paperwork. More peace of mind.</span>
      <span class="privacy-badge">${icon('<rect x="6" y="10" width="12" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>')}Files stay on your device</span>
      <div class="appearance-control">
        <label for="appearance">Appearance</label>
        <select id="appearance">
          <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
        </select>
      </div>
    </header>
    <main class="workspace-layout">
      <aside class="sidebar" aria-label="Workspace controls">
        <nav class="tool-nav" aria-label="PDF tools">
          <p class="eyebrow">A small, useful toolkit</p>
          ${Object.entries(tools).map(([key, config]) => `
            <button type="button" class="tool-choice" data-tool="${key}" aria-label="Use ${config.title}"
              aria-controls="workspace" aria-pressed="${key === 'merge'}" disabled>
              <span class="tool-icon">${icon(toolDetails[key as Tool].icon)}</span>
              <span><span class="tool-name">${config.title}</span><span class="tool-hint">${toolDetails[key as Tool].hint}</span></span>
            </button>`).join('')}
        </nav>
        <section class="runtime-card" aria-labelledby="engine-heading">
          <h2 id="engine-heading">A little more independent.</h2>
          <p class="note">Prepare once. Take your tools offline.</p>
          <p id="engine-status" data-state="loading" role="status">Preparing the WebAssembly engine...</p>
          <div id="offline"></div>
        </section>
      </aside>
      <section id="workspace" class="workspace" aria-labelledby="merge-heading" tabindex="-1">
        <header class="workspace-heading">
          <div>
            <p class="eyebrow">Your local PDF workspace <span class="experimental-badge">Experimental</span></p>
            <h1 id="merge-heading">Merge PDFs</h1>
            <p id="tool-description" class="intro">Bring your PDFs together in the order you choose.</p>
          </div>
          <div class="tool-switcher">
            <label for="tool">Tool</label>
            <select id="tool" disabled>
              ${Object.entries(tools).map(([key, config]) => `<option value="${key}">${config.title}</option>`).join('')}
            </select>
          </div>
        </header>
        <ol class="workflow-steps" aria-label="How it works">
          <li><span>01</span> Add your files</li>
          <li><span>02</span> Make it yours</li>
          <li><span>03</span> Save a fresh copy</li>
        </ol>
        <div class="workspace-body">
          <div id="previous-step" class="previous-step" hidden>
            <strong>Keep going, without starting over.</strong>
            <p>Back replaces the current workspace with your previous step, including its page edits.
              Only one previous step is kept in memory; Clear session releases it.</p>
            <button id="back-step" type="button">Back to previous step</button>
          </div>
          <div class="section-heading">
            <h2>Your files</h2>
            <p id="session-summary">A clean slate. Your originals stay untouched.</p>
          </div>
          <div id="file-drop" class="file-drop">
            <div class="drop-illustration" aria-hidden="true">
              <span class="paper-sheet paper-sheet-back"></span>
              <span class="paper-sheet">${icon('<path d="M12 6v12m-6-6h12"/>')}</span>
            </div>
            <label for="files">Add PDF files (or drop them here)</label>
            <p class="drop-note">No upload. No account. Just your files and your browser.</p>
            <input id="files" type="file" accept=".pdf,application/pdf" multiple disabled />
            <p id="file-message" class="file-message">Getting your PDF tools ready. You can add files in a moment.</p>
            <div id="file-loading" class="file-loading" hidden>
              <p id="file-loading-name"></p>
              <progress id="file-progress" aria-labelledby="file-loading-name"></progress>
              <p id="file-loading-detail"></p>
              <button id="cancel-loading" type="button">Cancel loading</button>
            </div>
          </div>
          <ol id="documents" class="documents" aria-label="PDF merge order"></ol>
          <div id="previews" class="preview-panel" aria-labelledby="preview-heading" hidden></div>
          <div id="image-options" class="tool-options" hidden>
        <h2>A good fit for your images</h2>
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
          <div id="raster-options" class="tool-options" hidden>
        <h2>The right kind of image</h2>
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
          <div id="ocr-options" class="tool-options" hidden>
            <h2>English text, on your device.</h2>
            <p id="ocr-engine-status" class="note" role="status"></p>
            <p class="note">Recognize up to 5 selected pages at 150 DPI, with a 2-minute job limit
              and 2 MiB text limit. Use clear, upright English scans; rotate pages in Organize first if needed.
              Recognition can make mistakes, especially with handwriting, tables, or complex layouts.
              Review the text against your source. This downloads plain text, not a searchable PDF.</p>
          </div>
        </div>
        <div class="export-panel">
          <div class="section-heading">
            <h2>A fresh copy, ready for you.</h2>
            <span class="small-label">Nothing is overwritten</span>
          </div>
          <label for="output-name">Output filename</label>
          <input id="output-name" type="text" value="merged.pdf" maxlength="120" />
          <label class="acknowledgment">
            <input id="acknowledge" type="checkbox" />
            <span>I understand this experimental tool may not preserve every PDF feature.
            Document-level metadata is not retained. Modifications generally invalidate
            digital signatures. This is not a sanitizer.</span>
          </label>
          <div class="actions export-actions">
            <button id="merge" class="primary-action" disabled>Merge selected pages</button>
            <button id="cancel" disabled>Cancel</button>
            <button id="clear" class="quiet-action" disabled>Clear session</button>
          </div>
          <p id="job-status" role="status"></p>
          <a id="download" class="download-action" hidden>Download merged PDF</a>
          <div id="ocr-result" class="ocr-result" hidden>
            <label for="ocr-text">Recognized text (review for mistakes)</label>
            <textarea id="ocr-text" readonly spellcheck="false" autocomplete="off" rows="12"></textarea>
          </div>
          <section id="result-next" class="result-next" aria-labelledby="next-heading" hidden>
            <h3 id="next-heading">One PDF, a few more possibilities.</h3>
            <p id="continue-note">Use this result as the only input for your next step, without downloading
              or adding it again. Your current workspace becomes the previous step.
              Download intermediate copies if you want to keep them.</p>
            <div class="actions">
              <div class="next-tool">
                <label for="continue-tool">Use this result in</label>
                <select id="continue-tool">
                  ${Object.entries(tools).filter(([key]) => key !== 'images').map(([key, config]) =>
                    `<option value="${key}"${key === 'organize' ? ' selected' : ''}>${config.title}</option>`).join('')}
                </select>
              </div>
              <button id="continue-result" type="button" aria-describedby="continue-note">Continue with this PDF</button>
            </div>
          </section>
        </div>
        <details class="compatibility-note">
          <summary>Before you begin: compatibility &amp; limits</summary>
          <p>Early compatibility prototype: simple PDFs only. Files with annotations,
            links, forms, bookmarks, layers, signatures, or encryption are rejected.
            Previews show source files, not exported results. Compatibility remains experimental.
            Use copies, not your only copy of an important document.</p>
          <p>Provisional limits: 20 files, 20 MiB combined, 200 output pages,
            30 seconds per PDF/image job, not counting the initial loading of chosen files;
            OCR allows 5 selected pages and 2 minutes.
            These are not guarantees against browser memory exhaustion.</p>
          <p>Documents are processed on your device and are not uploaded. The host can still
            log ordinary application requests. Browser storage can be evicted; clearing a session
            releases references but does not guarantee physical memory erasure.</p>
        </details>
      </section>
    </main>
    <footer class="app-footer">
      <p>Your paperwork has a place. Right here.</p>
      <span class="footer-links">
        <a href="https://github.com/adolfdaniel/paperstay" target="_blank" rel="noopener noreferrer">Source code</a>
        <a href="${import.meta.env.BASE_URL}notices/Paperstay-LICENSE.txt" target="_blank" rel="noopener noreferrer">MIT license</a>
        <a href="${import.meta.env.BASE_URL}notices/THIRD-PARTY-NOTICES.txt" target="_blank" rel="noopener noreferrer">Third-party notices</a>
      </span>
    </footer>
  </div>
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
const fileMessage = element<HTMLParagraphElement>('file-message')
const fileLoading = element<HTMLDivElement>('file-loading')
const fileLoadingName = element<HTMLParagraphElement>('file-loading-name')
const fileLoadingDetail = element<HTMLParagraphElement>('file-loading-detail')
const fileProgress = element<HTMLProgressElement>('file-progress')
const engineStatus = element<HTMLParagraphElement>('engine-status')
const download = element<HTMLAnchorElement>('download')
const appearance = element<HTMLSelectElement>('appearance')
appearance.value = document.documentElement.dataset.theme!
appearance.addEventListener('change', () => {
  applyAppearance(appearance.value)
  try {
    if (appearance.value === 'system') localStorage.removeItem(themeKey)
    else localStorage.setItem(themeKey, appearance.value)
  } catch { /* Appearance still works when browser storage is unavailable. */ }
})
const continueTool = element<HTMLSelectElement>('continue-tool')
const continueResult = element<HTMLButtonElement>('continue-result')
const backStep = element<HTMLButtonElement>('back-step')

type Input = { id: string; file: File; kind: 'pdf' | 'image'; pages: number; range: string;
  plan: { page: number; rotation: number }[]; previewError?: boolean; textPlanOpen?: boolean }
let inputs: Input[] = []
let processor: Processor | undefined
let previews: Previews | undefined
let operation: AbortController | undefined
let outputUrl: string | undefined
let outputBlob: Blob | undefined
let outputExtension = 'pdf'
let previousStep: { inputs: Input[]; tool: Tool; filename: string } | undefined
let previewAssets: Awaited<ReturnType<typeof preparePreviews>> | undefined
let ocrAssets: Awaited<ReturnType<typeof prepareOcr>> | undefined
let ocrFailure = ''
let dropRefused = false
let offline: { beforeJob(): Promise<void>; refresh(): void } | undefined

const JOB_TIMEOUT_MS = 30_000
const READ_TIMEOUT_MS = 300_000
const REVEAL_DELAY_MS = 200
const STALL_DELAY_MS = 1_500
const ENGINE_FAILED = 'The PDF tools could not start. Reload this page to add files.'
const PICKER_HINT = 'Files in iCloud Drive or another cloud folder may take a moment to download before they appear here.'
const CLOUD_RETRY = 'If it is in iCloud Drive or another cloud folder, download it to this device, then add it again.'

// Only #job-status is a live region; #file-message shows the same text beside the picker.
function report(text: string): void {
  status.textContent = text
  fileMessage.textContent = text
}

function formatBytes(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KiB` : `${(bytes / 1024 / 1024).toFixed(1)} MiB`
}

function current() { return tools[tool.value as Tool] }
function compatible(input: Input) { return input.kind === (tool.value === 'images' ? 'image' : 'pdf') }
function defaultName() { return `${current().base}.${current().ext}` }

function downloadName(): string {
  return outputName(filename.value.replace(/\.(pdf|zip|png|jpe?g|txt)$/i, ''), current().base)
    .replace(/\.pdf$/, `.${outputExtension}`)
}

function discardOutput(): void {
  if (outputUrl) URL.revokeObjectURL(outputUrl)
  outputUrl = undefined
  outputBlob = undefined
  download.hidden = true
  download.removeAttribute('href')
  element('result-next').hidden = true
  element('ocr-result').hidden = true
  element<HTMLTextAreaElement>('ocr-text').value = ''
}

function invalidate(): void {
  acknowledgment.checked = false
  fileMessage.textContent = ''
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
  document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((button) => {
    button.disabled = tool.disabled
    button.setAttribute('aria-pressed', String(button.dataset.tool === tool.value))
  })
  picker.multiple = !config.single
  picker.accept = tool.value === 'images' ? '.png,.jpg,.jpeg,image/png,image/jpeg' : '.pdf,application/pdf'
  document.querySelector<HTMLLabelElement>('label[for="files"]')!.textContent = tool.value === 'images'
    ? 'Add JPEG/PNG images (or drop them here)' : 'Add PDF files (or drop them here)'
  picker.disabled = busy || !processor
  acknowledgment.disabled = busy
  filename.disabled = busy
  merge.disabled = busy || !processor || !inputs.length || !acknowledgment.checked ||
    inputs.some((input) => input.previewError || !compatible(input)) || (config.single && inputs.length !== 1) ||
    (tool.value === 'ocr' && !ocrAssets) ||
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
            : tool.value === 'ocr'
              ? 'Turn scanned PDF pages into selectable text, without uploading them. Choose up to 5 pages.'
            : 'Choose one PDF and enter page ranges. Overlaps select each page once, in document order.'
  element('image-options').hidden = tool.value !== 'images'
  element('raster-options').hidden = tool.value !== 'raster'
  element('ocr-options').hidden = tool.value !== 'ocr'
  element('ocr-engine-status').textContent = ocrAssets
    ? 'Local English OCR engine ready. No language downloads are needed while processing.'
    : ocrFailure || 'Preparing the local English OCR engine...'
  for (const id of ['page-size', 'orientation', 'image-format', 'image-dpi', 'image-quality']) {
    element<HTMLInputElement | HTMLSelectElement>(id).disabled = busy
  }
  list.setAttribute('aria-label', tool.value === 'merge' ? 'PDF merge order' : 'Tool input order')
  cancel.disabled = !busy
  if (!busy) fileLoading.hidden = true
  clear.disabled = !inputs.length && !busy && !outputUrl && !previousStep
  element('previous-step').hidden = !previousStep
  backStep.disabled = busy
  element('result-next').hidden = !outputBlob || outputExtension !== 'pdf'
  const tooLarge = Boolean(outputBlob && outputBlob.size > MAX_INPUT_BYTES)
  continueResult.disabled = continueTool.disabled = busy || !outputBlob || tooLarge
  element('continue-note').textContent = tooLarge
    ? 'This result exceeds the 20 MiB input limit for another step. Download it instead; your current files are unchanged.'
    : 'Use this result as the only input for your next step, without downloading or adding it again. Your current workspace becomes the previous step. Download intermediate copies if you want to keep them.'
  element('file-drop').classList.toggle('has-files', inputs.length > 0)
  const bytes = inputs.reduce((total, input) => total + input.file.size, 0)
  element('session-summary').textContent = inputs.length
    ? `${inputs.length} ${inputs.length === 1 ? 'file' : 'files'} / ${formatBytes(bytes)} on your device`
    : 'A clean slate. Your originals stay untouched.'
  list.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input,button')
    .forEach((control) => { control.disabled = busy })
  list.querySelectorAll<HTMLButtonElement>('[data-edge="true"]')
    .forEach((button) => { button.disabled = true })
  const previewInput = inputs.find((input) => input.id === previews?.activeId)
  if (previewInput) previews?.sync(previewInput.id, previewEditing(previewInput))
  offline?.refresh()
}

function render(focusId?: string): void {
  list.querySelectorAll<HTMLDetailsElement>('.text-plan').forEach((details) => {
    const input = inputs.find((entry) => entry.id === details.dataset.inputId)
    if (input) input.textPlanOpen = details.open
  })
  list.replaceChildren()
  inputs.forEach((input, index) => {
    const item = document.createElement('li')
    const heading = document.createElement('div')
    heading.className = 'file-heading'
    const number = document.createElement('span')
    number.className = 'file-number'
    number.setAttribute('aria-hidden', 'true')
    number.textContent = String(index + 1).padStart(2, '0')
    const info = document.createElement('div')
    const title = document.createElement('strong')
    title.textContent = input.file.name
    const detail = document.createElement('p')
    detail.textContent = input.kind === 'image' ? 'Image' : `${input.pages} pages`
    if (input.previewError) detail.textContent += ' - Preview failed. Remove and add this file again to retry.'
    const label = document.createElement('label')
    label.htmlFor = `range-${input.id}`
    label.textContent = 'Pages (for example 1-3, 5)'
    const range = document.createElement('input')
    range.type = 'text'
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
    preview.className = 'preview-button'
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
    info.append(title, detail)
    heading.append(number, info)
    item.append(heading)
    if (input.kind === 'pdf' && tool.value !== 'organize') item.append(label, range)
    item.append(controls)
    if (tool.value === 'organize' && compatible(input)) {
      const pages = document.createElement('ol')
      pages.className = 'text-page-plan'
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
      const textPlan = document.createElement('details')
      textPlan.className = 'text-plan'
      textPlan.dataset.inputId = input.id
      textPlan.open = input.textPlanOpen ?? false
      const summary = document.createElement('summary')
      summary.textContent = 'Text page controls'
      textPlan.append(summary, pages)
      item.append(textPlan, reset)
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
      : 'This PDF contains features this tool cannot safely preserve.',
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
  if (operation || !files.length) return
  if (!processor) {
    const failed = engineStatus.dataset.state === 'error'
    dropRefused = !failed
    report(failed ? ENGINE_FAILED
      : 'Your files were not added because the PDF tools are still getting ready. Add them again in a moment.')
    return
  }
  if (current().single && inputs.length + files.length > 1) {
    report(`${tool.value === 'extract' ? 'Extract' : current().title} requires exactly one PDF. Remove the current file before adding another.`)
    return
  }
  if (inputs.some((input) => !compatible(input))) {
    report('Remove incompatible files before adding files for this tool.')
    return
  }
  invalidate()
  previews?.clear()
  const controller = new AbortController()
  let timedOut = '' as '' | 'read' | 'job'
  let deadline: number | undefined
  let stall: number | undefined
  let reading = -1
  let received = 0
  let hinted = false
  let readingDone = false
  let named = files
  const live = () => operation === controller && !controller.signal.aborted
  const arm = (kind: 'read' | 'job') => {
    window.clearTimeout(deadline)
    deadline = window.setTimeout(() => {
      if (controller.signal.aborted) return
      timedOut = kind
      controller.abort()
    }, kind === 'read' ? READ_TIMEOUT_MS : JOB_TIMEOUT_MS)
  }
  const showFile = (index: number) => {
    fileLoadingName.textContent = `Loading ${files[index].name} (${index + 1} of ${files.length})`
    fileLoadingDetail.textContent = 'Opening file...'
    fileProgress.removeAttribute('value')
  }
  const onRead = (index: number, loaded: number) => {
    if (!live() || index < reading || (index === reading && loaded <= received)) return
    if (index !== reading) showFile(index)
    reading = index
    received = loaded
    arm('read')
    const { size } = files[index]
    if (loaded > 0) {
      fileProgress.max = size
      fileProgress.value = loaded
      fileLoadingDetail.textContent = `${formatBytes(loaded)} of ${formatBytes(size)}`
    }
    window.clearTimeout(stall)
    if (loaded >= size) return
    stall = window.setTimeout(() => {
      if (!live()) return
      const text = 'Waiting for file data. If this file is in iCloud Drive or another cloud folder, it may still be downloading.'
      fileLoadingDetail.textContent = text
      if (!hinted) status.textContent = text
      hinted = true
    }, STALL_DELAY_MS)
  }
  operation = controller
  update()
  showFile(0)
  status.textContent = fileLoadingName.textContent
  arm('job')
  // Fast local files finish before this, so the panel does not flicker.
  const reveal = window.setTimeout(() => { if (live()) fileLoading.hidden = false }, REVEAL_DELAY_MS)
  try {
    await offline?.beforeJob()
    const all = [...inputs.map((input) => input.file), ...files]
    if (all.length > MAX_FILES || all.reduce((n, file) => n + file.size, 0) > MAX_INPUT_BYTES) {
      throw new ProcessingError('limit')
    }
    const bytes = await readInputs(files, controller.signal, onRead)
    readingDone = true
    window.clearTimeout(stall)
    arm('job')
    if (live()) {
      status.textContent = fileLoadingDetail.textContent = 'Checking your files locally...'
      fileProgress.removeAttribute('value')
    }
    let counts: number[]
    const imageInput = tool.value === 'images'
    if (imageInput) {
      named = all
      await inspectImages(all, controller.signal, new Map(files.map((file, index) => [file, bytes[index]])))
      counts = files.map(() => 1)
    } else {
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
    status.textContent = imageInput ? 'Images added. Choose their order and page size.' : tool.value === 'organize'
      ? 'File added. Open Preview pages to rearrange, rotate, or remove pages.'
      : tool.value === 'merge' ? 'Files added. Arrange your files and select pages in Preview pages or the range fields.'
        : 'File added. Select your pages in Preview pages, or enter a range.'
  } catch (error) {
    if (operation !== controller) return
    const unreadable = !readingDone && error instanceof ProcessingError && error.code === 'invalid' &&
      error.inputIndex !== undefined ? files[error.inputIndex] : undefined
    if (timedOut === 'read') {
      report(`${files[reading].name}: No file data arrived for 5 minutes. ${CLOUD_RETRY}`)
    } else if (timedOut) {
      report(explain(new ProcessingError('timeout')))
    } else if (controller.signal.aborted) {
      report(explain(new ProcessingError('cancelled')))
    } else if (unreadable?.size) {
      report(`${unreadable.name}: This file could not be read. ${CLOUD_RETRY}`)
    } else {
      report(explain(error, named))
    }
  } finally {
    window.clearTimeout(deadline)
    window.clearTimeout(stall)
    window.clearTimeout(reveal)
    if (operation === controller) {
      const refocus = fileLoading.contains(document.activeElement)
      operation = undefined
      render()
      if (refocus) picker.focus()
    }
  }
}

function clearPickerHint(): void {
  if (fileMessage.textContent === PICKER_HINT) fileMessage.textContent = ''
}
// Safari may download cloud files before it fires change, when no other feedback is possible.
picker.addEventListener('click', () => { fileMessage.textContent = PICKER_HINT })
picker.addEventListener('cancel', clearPickerHint)
picker.addEventListener('change', () => {
  clearPickerHint()
  void addFiles(Array.from(picker.files ?? []))
  picker.value = ''
})

document.querySelector('main')!.addEventListener('dragover', (event) => {
  event.preventDefault()
  if ((event as DragEvent).dataTransfer?.types.includes('Files')) element('file-drop').classList.add('is-dropping')
})
document.querySelector('main')!.addEventListener('dragleave', (event) => {
  if (!(event.relatedTarget instanceof Node) || !document.querySelector('main')!.contains(event.relatedTarget)) {
    element('file-drop').classList.remove('is-dropping')
  }
})
document.querySelector('main')!.addEventListener('drop', (event) => {
  event.preventDefault()
  element('file-drop').classList.remove('is-dropping')
  void addFiles(Array.from((event as DragEvent).dataTransfer?.files ?? []))
})
acknowledgment.addEventListener('change', update)
document.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((button) => {
  button.addEventListener('click', () => {
    if (button.disabled || button.dataset.tool === tool.value) return
    tool.value = button.dataset.tool!
    tool.dispatchEvent(new Event('change'))
  })
})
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
element('cancel-loading').addEventListener('click', () => operation?.abort())
clear.addEventListener('click', () => {
  previews?.clear()
  operation?.abort()
  operation = undefined
  inputs = []
  previousStep = undefined
  picker.value = ''
  outputExtension = current().ext
  filename.value = defaultName()
  invalidate()
  status.textContent = 'Session cleared. Your originals have not changed.'
  render()
  picker.focus()
})

backStep.addEventListener('click', () => {
  if (operation || !previousStep) return
  previews?.clear()
  inputs = previousStep.inputs
  tool.value = previousStep.tool
  filename.value = previousStep.filename
  previousStep = undefined
  outputExtension = current().ext
  invalidate()
  status.textContent = 'Previous step restored, including its page edits. Review and acknowledge before exporting again.'
  render()
  element('workspace').focus()
})

continueResult.addEventListener('click', async () => {
  if (!processor || operation || !outputBlob || outputExtension !== 'pdf' || outputBlob.size > MAX_INPUT_BYTES) return
  const target = continueTool.value as Tool
  if (!(target in tools) || target === 'images') return
  const file = new File([outputBlob], downloadName(), { type: 'application/pdf' })
  const controller = new AbortController()
  let timedOut = false
  const deadline = window.setTimeout(() => { timedOut = true; controller.abort() }, 30_000)
  operation = controller
  update()
  status.textContent = 'Checking this result locally before the next step...'
  let added: Input | undefined
  try {
    await offline?.beforeJob()
    const bytes = await readInputs([file], controller.signal)
    const result = await processor.run({ type: 'inspect', inputs: bytes }, controller.signal)
    if (operation !== controller) return
    if (controller.signal.aborted) throw new ProcessingError('cancelled')
    if (result.type !== 'inspect' || result.documents.length !== 1) throw new ProcessingError('engine')
    const pages = result.documents[0].pages
    added = {
      id: crypto.randomUUID(), file, kind: 'pdf', pages, range: `1-${pages}`,
      plan: Array.from({ length: pages }, (_, page) => ({ page: page + 1, rotation: 0 })),
    }
    previews?.clear()
    previousStep = { inputs, tool: tool.value as Tool, filename: filename.value }
    inputs = [added]
    tool.value = target
    outputExtension = current().ext
    filename.value = defaultName()
    invalidate()
    status.textContent = `Your result is ready in ${current().title}. Edits from the last export are now part of this PDF. Review and acknowledge before exporting again.`
  } catch (error) {
    if (operation === controller) status.textContent = `${explain(timedOut ? new ProcessingError('timeout') :
      controller.signal.aborted ? new ProcessingError('cancelled') : error)} Your previous workspace and download are unchanged.`
  } finally {
    window.clearTimeout(deadline)
    if (operation === controller) {
      operation = undefined
      render()
      if (added) {
        element('workspace').focus()
        element<HTMLButtonElement>(`preview-${added.id}`).click()
      }
    }
  }
})

merge.addEventListener('click', async () => {
  if (!processor || operation || !acknowledgment.checked || inputs.some((input) => input.previewError)) return
  const mode = tool.value as Tool
  if (!inputs.length || inputs.some((input) => !compatible(input)) ||
    (current().single && inputs.length !== 1) || (mode === 'organize' && !inputs[0].plan.length) ||
    (mode === 'ocr' && !ocrAssets)) return
  previews?.clear()
  fileMessage.textContent = ''
  discardOutput()
  const controller = new AbortController()
  let timedOut = false
  const deadline = window.setTimeout(() => { timedOut = true; controller.abort() }, mode === 'ocr' ? 120_000 : 30_000)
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
    let recognized: { text: string; emptyPages: number[] } | undefined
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
    } else if (mode === 'ocr') {
      if (!previewAssets || !ocrAssets) throw new ProcessingError('engine')
      recognized = await recognizePdf(inputs[0].file, inputs[0].pages, selections[0], previewAssets, ocrAssets,
        controller.signal, (page, fraction) => {
          if (operation === controller && !controller.signal.aborted) {
            status.textContent = `Recognizing English text: page ${page}, ${Math.round(fraction * 100)}%.`
          }
        })
      output = new TextEncoder().encode(recognized.text)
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
    const mime = outputExtension === 'txt' ? 'text/plain;charset=utf-8' : outputExtension === 'pdf' ? 'application/pdf' : outputExtension === 'zip'
      ? 'application/zip' : outputExtension === 'png' ? 'image/png' : 'image/jpeg'
    const blob = new Blob([output], { type: mime })
    const url = URL.createObjectURL(blob)
    outputBlob = blob
    outputUrl = url
    download.href = outputUrl
    download.download = downloadName()
    download.hidden = false
    continueTool.value = mode === 'organize' ? 'extract' : 'organize'
    if (recognized) {
      element<HTMLTextAreaElement>('ocr-text').value = recognized.text
      element('ocr-result').hidden = false
    }
    status.textContent = recognized
      ? `Complete. Review the recognized text for mistakes, then download it.${recognized.emptyPages.length
        ? ` No text recognized on ${recognized.emptyPages.length} selected page(s).` : ''}`
      : outputExtension === 'pdf'
      ? 'Complete. Download your result, or continue with this PDF in another tool.'
      : 'Complete. Download your result.'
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
  void prepareOcr().then((assets) => {
    ocrAssets = assets
    update()
  }, () => {
    ocrFailure = 'English OCR assets are unavailable. Reload to prepare them again; the other PDF tools still work.'
    update()
  })
  const offlineReady = initOffline(element('offline'), () => Boolean(operation || inputs.length || previousStep))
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
    engineStatus.dataset.state = 'ready'
    engineStatus.textContent = 'Local processing engine ready.'
    if (dropRefused) report('Ready. Add or drop your files again.')
    else fileMessage.textContent = ''
    update()
  } catch (error) {
    prepared?.dispose()
    processor = undefined
    engineStatus.dataset.state = 'error'
    engineStatus.textContent = error instanceof PreviewError
      ? error.message
      : 'The local processing engine could not start. Reload this page. If it keeps happening, the site may be missing application assets.'
    if (dropRefused) report(ENGINE_FAILED)
    else fileMessage.textContent = ENGINE_FAILED
  }
}

void start()
