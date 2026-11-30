import {
  AnnotationMode,
  getDocument,
  PDFWorker,
  version,
} from 'pdfjs-dist'
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  RenderTask,
} from 'pdfjs-dist'
import PdfJsWorker from 'pdfjs-dist/build/pdf.worker.mjs?worker&inline'
import { readInputs } from './processing'

const DEADLINE_MS = 30_000
const MAX_SCRATCH_PIXELS = 24_000_000
const MAX_SURFACE_PIXELS = 2_000_000
const MAX_IMAGE_PIXELS = 16_000_000

type Asset = { kind: string; filename: string; path: string }
type Assets = Map<string, Uint8Array<ArrayBuffer>>

export class PreviewError extends Error {
  constructor(message = 'This PDF could not be previewed. Remove it and add it again to retry.') {
    super(message)
  }
}

export async function preparePreviews(): Promise<Assets> {
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), DEADLINE_MS)
  const base = `${import.meta.env.BASE_URL}pdfjs/${version}/`
  const assets: Assets = new Map()
  try {
    const manifestResponse = await fetch(`${base}manifest.json`, { signal: controller.signal })
    if (!manifestResponse.ok) throw new PreviewError()
    const manifest = await manifestResponse.json() as { version: string; files: Asset[] }
    if (manifest.version !== version || !manifest.files.length) throw new PreviewError()
    let index = 0
    await Promise.all(Array.from({ length: 6 }, async () => {
      while (index < manifest.files.length) {
        const asset = manifest.files[index++]
        const response = await fetch(`${base}${asset.path}`, { signal: controller.signal })
        if (!response.ok) throw new PreviewError()
        const bytes = new Uint8Array(await response.arrayBuffer())
        if (!bytes.length) throw new PreviewError()
        if (asset.kind === 'wasmUrl' && !WebAssembly.validate(bytes)) throw new PreviewError()
        assets.set(`${asset.kind}/${asset.filename}`, bytes)
      }
    }))
    return assets
  } catch {
    throw new PreviewError('Preview assets unavailable. Reload the page to prepare them again.')
  } finally {
    controller.abort()
    window.clearTimeout(timeout)
  }
}

class BoundedCanvasFactory {
  private readonly surfaces = new Map<HTMLCanvasElement, number>()
  private disposed = false

  create(width: number, height: number) {
    const canvas = document.createElement('canvas')
    this.resize(canvas, width, height)
    return { canvas, context: canvas.getContext('2d')! }
  }

  reset({ canvas }: { canvas: HTMLCanvasElement }, width: number, height: number) {
    this.resize(canvas, width, height)
  }

  private resize(canvas: HTMLCanvasElement, width: number, height: number) {
    width = Math.ceil(width)
    height = Math.ceil(height)
    const pixels = width * height
    this.releaseUnused()
    const retained = [...this.surfaces.values()].reduce((sum, size) => sum + size, 0)
    if (
      this.disposed || !Number.isFinite(pixels) || width <= 0 || height <= 0 ||
      width > 8192 || height > 8192 || pixels > MAX_IMAGE_PIXELS ||
      retained - (this.surfaces.get(canvas) ?? 0) + pixels > MAX_SCRATCH_PIXELS
    ) {
      throw new PreviewError('Preview surface limit exceeded. Remove this PDF to continue merging.')
    }
    canvas.width = width
    canvas.height = height
    this.surfaces.set(canvas, pixels)
  }

  getNoAlphaContext(canvas: HTMLCanvasElement) {
    return canvas.getContext('2d', { alpha: false })
  }

  destroy(surface: { canvas: HTMLCanvasElement | null; context: CanvasRenderingContext2D | null }) {
    if (surface.canvas) {
      this.surfaces.delete(surface.canvas)
      surface.canvas.width = surface.canvas.height = 0
    }
    surface.canvas = surface.context = null
  }

  releaseUnused() {
    // PDF.js also releases cached mask canvases by zeroing them directly.
    for (const canvas of this.surfaces.keys()) {
      const pixels = canvas.width * canvas.height
      if (pixels === 0) this.surfaces.delete(canvas)
      else this.surfaces.set(canvas, pixels)
    }
  }

  clear() {
    this.disposed = true
    for (const canvas of this.surfaces.keys()) canvas.width = canvas.height = 0
    this.surfaces.clear()
  }
}

export class PreviewDocument {
  private readonly port = new PdfJsWorker()
  private readonly worker = PDFWorker.create({ port: this.port, verbosity: 0 })
  private readonly scratch = new BoundedCanvasFactory()
  private readonly controller = new AbortController()
  private loading?: PDFDocumentLoadingTask
  private document?: PDFDocumentProxy
  private renderTask?: RenderTask
  private assetFailure = false
  private streamFailure = false
  private closing?: Promise<void>

  private readonly captureStreamError = (event: MessageEvent) => {
    // Pinned PDF.js 6.5.438 can resolve a partial render after a StreamKind.ERROR (5).
    if (event.data?.stream === 5 && event.data.reason) this.streamFailure = true
  }

  constructor() {
    this.port.addEventListener('message', this.captureStreamError)
  }

  get signal() { return this.controller.signal }

  async open(file: File, expectedPages: number, assets: Assets): Promise<void> {
    await this.bounded(async () => {
      const [bytes] = await readInputs([file], this.signal)
      if (this.signal.aborted) throw new DOMException('Cancelled', 'AbortError')
      const owner = this
      class MemoryDataFactory {
        async fetch({ kind, filename }: { kind: string; filename: string }) {
          const bytes = assets.get(`${kind}/${filename}`)
          if (!bytes) {
            owner.assetFailure = true
            throw new PreviewError()
          }
          return bytes.slice()
        }
      }
      const scratch = this.scratch
      this.loading = getDocument({
        data: bytes,
        worker: this.worker,
        BinaryDataFactory: MemoryDataFactory,
        CanvasFactory: class { constructor() { return scratch } },
        useWorkerFetch: false,
        // Decoder fallback imports must never resolve to an HTTP location.
        wasmUrl: 'blob:paperstay-disabled/',
        disableFontFace: true,
        useSystemFonts: false,
        stopAtErrors: true,
        enableXfa: false,
        disableRange: true,
        disableStream: true,
        disableAutoFetch: true,
        disableWorkerRendering: true,
        isOffscreenCanvasSupported: false,
        isImageDecoderSupported: false,
        maxImageSize: MAX_IMAGE_PIXELS,
        verbosity: 0,
      })
      this.loading.onPassword = () => { void this.close() }
      this.document = await this.loading.promise
      if (this.signal.aborted) throw new DOMException('Cancelled', 'AbortError')
      if (this.document.numPages !== expectedPages || this.assetFailure) throw new PreviewError()
    })
  }

  async render(pageNumber: number, large: boolean | { dpi: 72 | 150 | 300 }, signal: AbortSignal): Promise<HTMLCanvasElement> {
    if (!this.document || signal.aborted) throw new DOMException('Cancelled', 'AbortError')
    const canvas = document.createElement('canvas')
    let task: RenderTask | undefined
    const cancel = () => task?.cancel()
    signal.addEventListener('abort', cancel, { once: true })
    try {
      return await this.bounded(async () => {
        const page = await this.document!.getPage(pageNumber)
        try {
          if (signal.aborted || this.signal.aborted) throw new DOMException('Cancelled', 'AbortError')
          const original = page.getViewport({ scale: 1 })
          if (!Number.isFinite(original.width * original.height) || original.width <= 0 || original.height <= 0) {
            throw new PreviewError()
          }
          const exporting = typeof large === 'object'
          const scale = exporting ? large.dpi / 72
            : (large ? 1400 : 160) / Math.max(original.width, original.height)
          const viewport = page.getViewport({ scale })
          const width = Math.ceil(viewport.width), height = Math.ceil(viewport.height)
          if (width * height > (exporting ? MAX_IMAGE_PIXELS : MAX_SURFACE_PIXELS) ||
            width > 8192 || height > 8192 || width < 1 || height < 1) {
            throw new PreviewError('Rendered page exceeds the pixel limit. Choose a lower DPI.')
          }
          canvas.width = width
          canvas.height = height
          task = this.renderTask = page.render({
            canvas,
            viewport,
            annotationMode: AnnotationMode.DISABLE,
            background: '#ffffff',
          })
          await task.promise
          if (signal.aborted || this.signal.aborted) throw new DOMException('Cancelled', 'AbortError')
          if (this.assetFailure || this.streamFailure) throw new PreviewError()
          return canvas
        } finally {
          page.cleanup()
        }
      })
    } catch (error) {
      canvas.width = canvas.height = 0
      throw error
    } finally {
      signal.removeEventListener('abort', cancel)
      this.renderTask = undefined
      this.scratch.releaseUnused()
    }
  }

  private async bounded<T>(work: () => Promise<T>): Promise<T> {
    let timeout: number | undefined
    let abort: (() => void) | undefined
    try {
      return await Promise.race([
        work(),
        new Promise<never>((_, reject) => {
          abort = () => reject(new DOMException('Cancelled', 'AbortError'))
          this.signal.addEventListener('abort', abort, { once: true })
          timeout = window.setTimeout(() => {
            reject(new PreviewError('Preview timed out. Remove this PDF or add it again to retry.'))
            void this.close()
          }, DEADLINE_MS)
          if (this.signal.aborted) abort()
        }),
      ])
    } finally {
      window.clearTimeout(timeout)
      if (abort) this.signal.removeEventListener('abort', abort)
    }
  }

  close(): Promise<void> {
    if (this.closing) return this.closing
    this.controller.abort()
    this.renderTask?.cancel()
    this.scratch.clear()
    ;(this.document?.filterFactory as { destroy(): void } | undefined)?.destroy()
    const loading = this.loading
    this.document = undefined
    this.closing = new Promise((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        window.clearTimeout(timeout)
        this.port.removeEventListener('message', this.captureStreamError)
        this.worker.destroy()
        this.port.terminate()
        resolve()
      }
      const timeout = window.setTimeout(finish, 250)
      void (loading?.destroy() ?? Promise.resolve()).then(finish, finish)
    })
    return this.closing
  }
}
