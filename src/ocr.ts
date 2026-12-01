import { encodeRaster, renderPages } from './image-tools'
import { PreviewError } from './preview-engine'
import type { preparePreviews } from './preview-engine'
import { ProcessingError } from './processing'

type Asset = 'worker' | 'core' | 'wasm' | 'english'
type Assets = Record<Asset, Uint8Array<ArrayBuffer>>
type PdfAssets = Awaited<ReturnType<typeof preparePreviews>>
const failure = () => new PreviewError('OCR could not finish. Try fewer pages or a clearer, upright scan.')

export async function prepareOcr(): Promise<Assets> {
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), 120_000)
  const base = `${import.meta.env.BASE_URL}ocr/7.0.0/`
  try {
    const paths = {
      worker: 'worker.min.js', core: 'tesseract-core-lstm.wasm.js',
      wasm: 'tesseract-core-lstm.wasm', english: 'eng.traineddata.bin',
    } as const
    const names = Object.keys(paths) as Asset[]
    const load = async (path: string) => {
      const response = await fetch(`${base}${path}`, { signal: controller.signal })
      if (!response.ok) throw failure()
      return response
    }
    // Issue every static request at startup, never in response to a document operation.
    const [response, ...responses] = await Promise.all([
      load('manifest.json'), ...names.map((name) => load(paths[name])),
    ])
    const manifest = await response.json() as {
      version: string; files: Record<Asset, { path: string; sha256: string }>
    }
    if (manifest.version !== '7.0.0') throw failure()
    const entries = await Promise.all(names.map(async (name, index) => {
      const entry = manifest.files[name]
      if (!entry || entry.path !== paths[name] || !/^[a-f0-9]{64}$/.test(entry.sha256)) throw failure()
      const bytes = new Uint8Array(await responses[index].arrayBuffer())
      if (!bytes.length || bytes.length > 12 * 1024 * 1024) throw failure()
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
      if (Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('') !== entry.sha256) throw failure()
      if (name === 'wasm' && !WebAssembly.validate(bytes)) throw failure()
      return [name, bytes] as const
    }))
    return Object.fromEntries(entries) as Assets
  } catch {
    throw new PreviewError('OCR assets unavailable or incomplete. Reload the page to prepare the local English OCR engine.')
  } finally {
    controller.abort()
    window.clearTimeout(timeout)
  }
}

// The pinned worker protocol keeps cancellation possible even during engine startup.
const bootstrap = `
self.onmessage = ({ data }) => {
  self.onmessage = null;
  try {
    importScripts(data.core);
    const factory = self.TesseractCore;
    self.TesseractCore = options => factory({
      ...options, wasmBinary: new Uint8Array(data.wasm), print: () => {}, printErr: () => {}
    });
    self.fetch = () => Promise.reject(new Error('OCR network access is disabled'));
    self.XMLHttpRequest = class { constructor() { throw new Error('OCR network access is disabled'); } };
    importScripts(data.worker);
    self.importScripts = () => { throw new Error('OCR imports are disabled after startup'); };
    postMessage({ type: 'ocr-ready' });
  } catch { postMessage({ type: 'ocr-failed' }); }
};`

export async function recognizePdf(
  file: File, count: number, pages: number[], pdfAssets: PdfAssets, assets: Assets,
  signal: AbortSignal, progress: (page: number, fraction: number) => void,
): Promise<{ text: string; emptyPages: number[] }> {
  if (!pages.length || pages.length > 5) throw new PreviewError('OCR supports up to 5 selected pages per job. Choose a smaller range.')
  if (signal.aborted) throw new ProcessingError('cancelled')
  const urls: string[] = []
  const url = (bytes: BlobPart) => {
    const address = URL.createObjectURL(new Blob([bytes], { type: 'text/javascript' }))
    urls.push(address)
    return address
  }
  let worker: Worker | undefined
  let pending: { id: string; resolve(data: unknown): void; reject(error: Error): void } | undefined
  let activePage = pages[0]
  let workerFailure: Error | undefined
  const reject = (error: Error) => {
    const job = pending
    pending = undefined
    job?.reject(error)
  }
  const abort = () => {
    worker?.terminate()
    reject(new ProcessingError('cancelled'))
  }
  signal.addEventListener('abort', abort, { once: true })
  try {
    const coreUrl = url(assets.core), workerUrl = url(assets.worker)
    worker = new Worker(url(bootstrap))
    const failed = () => { workerFailure = failure(); reject(workerFailure) }
    worker.onerror = (event) => { event.preventDefault(); failed() }
    worker.onmessageerror = failed
    worker.onmessage = ({ data }) => {
      if (data?.status === 'progress') {
        if (data.data?.status === 'recognizing text' && Number.isFinite(data.data.progress) && !signal.aborted) {
          progress(activePage, Math.max(0, Math.min(1, data.data.progress)))
        }
        return
      }
      if (data?.type === 'ocr-failed') { failed(); return }
      if (!pending || (data?.type !== 'ocr-ready' && data?.jobId !== pending.id)) return
      const job = pending
      pending = undefined
      if (data.type === 'ocr-ready' || data.status === 'resolve') job.resolve(data.data)
      else job.reject(failure())
    }
    const wasm = assets.wasm.slice().buffer
    await new Promise((resolve, reject) => {
      pending = { id: 'boot', resolve, reject }
      worker!.postMessage({ core: coreUrl, worker: workerUrl, wasm }, [wasm])
    })
    const request = (action: string, payload: Record<string, unknown>, transfer: Transferable[] = []) => {
      if (signal.aborted) throw new ProcessingError('cancelled')
      if (workerFailure) throw workerFailure
      return new Promise<unknown>((resolve, reject) => {
        const jobId = crypto.randomUUID()
        pending = { id: jobId, resolve, reject }
        worker!.postMessage({ workerId: 'paperstay-ocr', jobId, action, payload }, transfer)
      })
    }
    await request('load', { options: { lstmOnly: true, logging: false } })
    const english = assets.english.slice()
    await request('loadLanguage', {
      langs: [{ code: 'eng', data: english }],
      options: { cacheMethod: 'none', gzip: true, lstmOnly: true },
    }, [english.buffer])
    await request('initialize', { langs: 'eng', oem: 1, config: {} })
    await request('setParameters', { params: { user_defined_dpi: '150', tessedit_pageseg_mode: 3 } })
    const sections: string[] = [], emptyPages: number[] = []
    let size = 0
    await renderPages(file, count, pages, pdfAssets, 150, signal, async (canvas, page) => {
      activePage = page
      progress(page, 0)
      const image = await encodeRaster(canvas, 'image/png', 1, signal)
      if (image.size > 40 * 1024 * 1024) throw new ProcessingError('limit')
      const bytes = new Uint8Array(await image.arrayBuffer())
      canvas.width = canvas.height = 0
      const data = await request('recognize', { image: bytes, options: {}, output: { text: true } }, [bytes.buffer])
      if (!data || typeof (data as { text?: unknown }).text !== 'string') throw failure()
      const text = (data as { text: string }).text.trim()
      if (!text) emptyPages.push(page)
      size += new TextEncoder().encode(text).length + 64
      if (size > 2 * 1024 * 1024) throw new PreviewError('Recognized text exceeds the 2 MiB limit. Choose fewer pages.')
      sections.push(`--- Page ${page} ---\n${text}`)
      progress(page, 1)
    })
    if (signal.aborted) throw new ProcessingError('cancelled')
    if (emptyPages.length === pages.length) throw new PreviewError('No text was recognized. Try a clearer, upright English scan.')
    return { text: `${sections.join('\n\n')}\n`, emptyPages }
  } finally {
    signal.removeEventListener('abort', abort)
    worker?.terminate()
    urls.forEach((address) => URL.revokeObjectURL(address))
  }
}
